import { Args, ID, Mutation, Resolver } from '@nestjs/graphql';
import { UseGuards, Logger, ValidationPipe } from '@nestjs/common';

import {
  UploadRecordInput,
  GrantAccessInput,
  UpdateProfileInput,
} from '../inputs';
import {
  UploadRecordPayload,
  UploadRecordSuccess,
  AccessGrantPayload,
  AccessGrantSuccess,
  RevokeAccessPayload,
  RevokeAccessSuccess,
  UpdateProfilePayload,
  UpdateProfileSuccess,
  GdprRequestPayload,
  GdprRequestSuccess,
  ValidationError,
  UnauthorizedError,
  StellarTransactionError,
  NotFoundError,
} from '../types/payload.types';
import { GdprRequestType, JobStatus, UserRole } from '../enums';
import { GqlAuthGuard, CurrentUser, Roles, GqlRolesGuard } from '../guards/gql-auth.guard';
import { IdempotencyService } from '../services/idempotency.service';

import { RecordsService } from '../../records/services/records.service';
import { AccessControlService } from '../../access-control/services/access-control.service';
import { UsersService } from '../../users/users.service';
import { GdprService } from '../../gdpr/services/gdpr.service';
import { MedicalRole } from '../../users/enums/medical-role.enum';
import { AccessLevel } from '../../access-control/entities/access-grant.entity';
import { CreateRecordDto, RecordType as StoredRecordType } from '../../records/dto/create-record.dto';

type GqlUser = { sub: string; role: UserRole };

@Resolver()
@UseGuards(GqlAuthGuard)
export class MutationResolver {
  private readonly logger = new Logger(MutationResolver.name);

  constructor(
    private readonly recordsService: RecordsService,
    private readonly grantsService: AccessControlService,
    private readonly usersService: UsersService,
    private readonly gdprService: GdprService,
    private readonly idempotency: IdempotencyService,
  ) {}

  /* ═══════════════════════════════════════════════════════════ */
  /*                       uploadRecord                          */
  /* ═══════════════════════════════════════════════════════════ */

  @Mutation(() => UploadRecordPayload, {
    description: 'Upload a new medical record. Accepts an optional idempotencyKey for safe retries.',
  })
  async uploadRecord(
    @Args('input', { type: () => UploadRecordInput }, new ValidationPipe({ transform: true }))
    input: UploadRecordInput,
    @CurrentUser() user: GqlUser,
  ): Promise<UploadRecordSuccess | ValidationError | UnauthorizedError | StellarTransactionError> {
    try {
      // ── Idempotency check ──────────────────────────────────
      if (input.idempotencyKey) {
        const cached = await this.idempotency.get(
          `upload:${user.sub}:${input.idempotencyKey}`,
        );
        if (cached) {
          this.logger.debug(`Idempotent hit: ${input.idempotencyKey}`);
          return { ...cached, idempotent: true } as UploadRecordSuccess;
        }
      }

      // ── Resolve upload scalar ──────────────────────────────
      if (String(user.role).toLowerCase() !== 'admin' && input.patientId && input.patientId !== user.sub) {
        return { message: 'You can only upload records for yourself' } as UnauthorizedError;
      }
      const { createReadStream } = await input.file;
      const chunks: Buffer[] = [];
      for await (const chunk of createReadStream()) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      if (chunks.length === 0) {
        return {
          message: 'Uploaded file is empty',
          fieldErrors: [{ field: 'file', message: 'Uploaded file is empty' }],
        } as ValidationError;
      }

      const storedRecordType = Object.values(StoredRecordType).find(
        (recordType) => recordType === input.recordType,
      );
      if (!storedRecordType) {
        return {
          message: `Unsupported record type: ${input.recordType}`,
          fieldErrors: [{ field: 'recordType', message: 'Unsupported record type' }],
        } as ValidationError;
      }

      // ── Delegate to domain service ─────────────────────────
      const createRecordInput: CreateRecordDto = {
        patientId: input.patientId ?? user.sub,
        recordType: storedRecordType,
        description: input.description,
      };
      const { recordId } = await this.recordsService.uploadRecord(
        createRecordInput,
        Buffer.concat(chunks),
        user.sub,
      );
      const storedRecord = await this.recordsService.findOne(recordId);
      const record = {
        id: storedRecord.id,
        patientId: storedRecord.patientId,
        recordType: storedRecord.recordType,
        status: 'active',
        title: input.title,
        description: storedRecord.description,
        stellarTxHash: storedRecord.stellarTxHash,
        createdAt: storedRecord.createdAt,
        updatedAt: storedRecord.createdAt,
        uploadedBy: user.sub,
      };

      const result: UploadRecordSuccess = {
        record: record as any,
        status: JobStatus.COMPLETED,
        idempotent: false,
      };

      // ── Persist idempotency result ─────────────────────────
      if (input.idempotencyKey) {
        await this.idempotency.set(
          `upload:${user.sub}:${input.idempotencyKey}`,
          result as unknown as Record<string, any>,
        );
      }

      return result;
    } catch (err: any) {
      if (err.name === 'StellarError') {
        return { message: err.message, txHash: err.txHash, errorCode: err.code } as StellarTransactionError;
      }
      if (err.name === 'ValidationError') {
        return { message: err.message, fieldErrors: err.fieldErrors } as ValidationError;
      }
      if (err.status === 403) {
        return { message: err.message } as UnauthorizedError;
      }
      throw err;
    }
  }

  /* ═══════════════════════════════════════════════════════════ */
  /*                       grantAccess                           */
  /* ═══════════════════════════════════════════════════════════ */

  @Mutation(() => AccessGrantPayload, {
    description: 'Grant a provider access to a specific medical record',
  })
  @Roles(UserRole.PATIENT, UserRole.ADMIN)
  @UseGuards(GqlRolesGuard)
  async grantAccess(
    @Args('input', { type: () => GrantAccessInput }, new ValidationPipe({ transform: true }))
    input: GrantAccessInput,
    @CurrentUser() user: GqlUser,
  ): Promise<AccessGrantSuccess | ValidationError | UnauthorizedError | NotFoundError> {
    try {
      const grant = await this.grantsService.grantAccess(user.sub, {
        granteeId: input.providerId,
        recordIds: [input.recordId],
        accessLevel: AccessLevel.READ,
        expiresAt: input.expiresAt?.toISOString(),
      });
      return {
        grant: {
          ...grant,
          providerId: grant.granteeId,
          recordId: grant.recordIds[0] ?? '',
        },
      } as unknown as AccessGrantSuccess;
    } catch (err: any) {
      if (err.status === 404) return { message: err.message } as NotFoundError;
      if (err.status === 403) return { message: err.message } as UnauthorizedError;
      if (err.name === 'ValidationError')
        return { message: err.message, fieldErrors: err.fieldErrors } as ValidationError;
      throw err;
    }
  }

  /* ═══════════════════════════════════════════════════════════ */
  /*                       revokeAccess                          */
  /* ═══════════════════════════════════════════════════════════ */

  @Mutation(() => RevokeAccessPayload, {
    description: 'Revoke an existing access grant by its ID',
  })
  @Roles(UserRole.PATIENT, UserRole.ADMIN)
  @UseGuards(GqlRolesGuard)
  async revokeAccess(
    @Args('grantId', { type: () => ID }) grantId: string,
    @CurrentUser() user: GqlUser,
  ): Promise<RevokeAccessSuccess | UnauthorizedError | NotFoundError> {
    try {
      await this.grantsService.revokeAccess(grantId, user.sub);
      return { grantId, revoked: true } as RevokeAccessSuccess;
    } catch (err: any) {
      if (err.status === 404) return { message: err.message } as NotFoundError;
      if (err.status === 403) return { message: err.message } as UnauthorizedError;
      throw err;
    }
  }

  /* ═══════════════════════════════════════════════════════════ */
  /*                       updateProfile                         */
  /* ═══════════════════════════════════════════════════════════ */

  @Mutation(() => UpdateProfilePayload, {
    description: "Update the authenticated user's profile",
  })
  async updateProfile(
    @Args('input', { type: () => UpdateProfileInput }, new ValidationPipe({ transform: true }))
    input: UpdateProfileInput,
    @CurrentUser() user: GqlUser,
  ): Promise<UpdateProfileSuccess | ValidationError | UnauthorizedError> {
    try {
      const updated = await this.usersService.updateUser(user.sub, {
        firstName: input.firstName,
        lastName: input.lastName,
        specialization: input.specialty,
        medicalLicenseNumber: input.licenseNumber,
      }, {
        id: user.sub,
        role: user.role as unknown as MedicalRole,
      });

      return { user: updated } as UpdateProfileSuccess;
    } catch (err: any) {
      if (err.name === 'ValidationError')
        return { message: err.message, fieldErrors: err.fieldErrors } as ValidationError;
      if (err.status === 403) return { message: err.message } as UnauthorizedError;
      throw err;
    }
  }

  /* ═══════════════════════════════════════════════════════════ */
  /*                       submitGdprRequest                     */
  /* ═══════════════════════════════════════════════════════════ */

  @Mutation(() => GdprRequestPayload, {
    description: 'Submit a GDPR data request. Returns a job ID for async tracking.',
  })
  async submitGdprRequest(
    @Args('type', { type: () => GdprRequestType }) type: GdprRequestType,
    @CurrentUser() user: GqlUser,
  ): Promise<GdprRequestSuccess | ValidationError | UnauthorizedError> {
    try {
      const request = type === GdprRequestType.ERASURE
        ? await this.gdprService.createErasureRequest(user.sub, {
            userId: user.sub,
            patientId: String(user.role).toLowerCase() === 'patient' ? user.sub : undefined,
            identity: user.sub,
          })
        : await this.gdprService.createExportRequest(user.sub);
      return {
        jobId: request.id,
        status: JobStatus.QUEUED,
      } as GdprRequestSuccess;
    } catch (err: any) {
      if (err.status === 403) return { message: err.message } as UnauthorizedError;
      if (err.name === 'ValidationError')
        return { message: err.message, fieldErrors: err.fieldErrors } as ValidationError;
      throw err;
    }
  }
}
