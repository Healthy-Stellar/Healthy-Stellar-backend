import {
  Args,
  Context,
  ID,
  Parent,
  Query,
  ResolveField,
  Resolver,
} from '@nestjs/graphql';
import { ForbiddenException, NotFoundException, UseGuards } from '@nestjs/common';
import { Complexity } from 'graphql-query-complexity';

import { User } from '../types/user.type';
import { MedicalRecord, MedicalRecordConnection } from '../types/medical-record.type';
import { AccessGrant } from '../types/access-grant.type';
import { AuditLog, AuditLogConnection } from '../types/audit-log.type';
import { RecordFilterInput, PaginationInput } from '../inputs';
import { AuditAction, GrantStatus, UserRole } from '../enums';
import { GqlAuthGuard, GqlRolesGuard, CurrentUser, Roles } from '../guards/gql-auth.guard';
import { UserDataLoader } from '../dataloaders/user.dataloader';
import { RecordDataLoader } from '../dataloaders/record.dataloader';
import { buildConnection } from '../utils/pagination.util';

import { MedicalRecordsService } from '../../medical-records/services/medical-records.service';
import { AccessControlService } from '../../access-control/services/access-control.service';
import { AuditLogService } from '../../common/services/audit-log.service';
import { UsersService } from '../../users/users.service';
import { TenantContext } from '../../tenant/context/tenant.context';
import { UserRole as DomainUserRole } from '../../auth/entities/user.entity';

interface GqlContext {
  req: { user: { sub: string; role: UserRole } };
}

/* ═══════════════════════════════════════════════════════════ */
/*                     Root Query Resolver                      */
/* ═══════════════════════════════════════════════════════════ */

@Resolver()
@UseGuards(GqlAuthGuard)
export class QueryResolver {
  constructor(
    private readonly usersService: UsersService,
    private readonly recordsService: MedicalRecordsService,
    private readonly grantsService: AccessControlService,
    private readonly auditService: AuditLogService,
    private readonly userLoader: UserDataLoader,
  ) {}

  /* ────────────── me ────────────── */

  @Query(() => User, { description: "Returns the authenticated user's full profile" })
  async me(@CurrentUser() user: { sub: string }): Promise<User> {
    return this.mapUser(await this.usersService.findOne(user.sub));
  }

  /* ────────────── record(id) ────────────── */

  @Query(() => MedicalRecord, { description: 'Fetch a single record with access verification' })
  @Complexity(10)
  async record(
    @Args('id', { type: () => ID }) id: string,
    @CurrentUser() user: { sub: string; role: UserRole },
  ): Promise<MedicalRecord> {
    const record = await this.findAuthorizedRecord(id, user);
    return this.mapRecord(record);
  }

  /* ────────────── records(filter, pagination) ────────────── */

  @Query(() => MedicalRecordConnection, {
    description: 'Paginated list of records using Relay-style cursor pagination',
  })
  @Complexity(({ args, childComplexity }) => args.pagination?.first * childComplexity || 20 * childComplexity)
  async records(
    @Args('filter', { nullable: true, type: () => RecordFilterInput })
    filter: RecordFilterInput | undefined,
    @Args('pagination', { nullable: true, type: () => PaginationInput })
    pagination: PaginationInput = { first: 20 },
    @CurrentUser() user: { sub: string; role: UserRole },
  ): Promise<MedicalRecordConnection> {
    const organizationId = this.requireOrganizationId();
    const { data, total } = await this.recordsService.search(
      {
        patientId: this.isAdmin(user.role) ? undefined : user.sub,
        recordType: filter?.recordType as any,
        startDate: filter?.fromDate,
        endDate: filter?.toDate,
        page: 1,
        pageSize: pagination.first ?? 20,
      },
      organizationId,
    );
    return buildConnection(data.map((record) => this.mapRecord(record)), pagination, total) as MedicalRecordConnection;
  }

  /* ────────────── accessGrants ────────────── */

  @Query(() => [AccessGrant], { description: 'List access grants — filtered by patient and/or status' })
  @Roles(UserRole.PATIENT, UserRole.ADMIN)
  @UseGuards(GqlRolesGuard)
  async accessGrants(
    @Args('patientId', { type: () => ID, nullable: true }) patientId: string | undefined,
    @Args('status', { type: () => GrantStatus, nullable: true }) status: GrantStatus | undefined,
    @CurrentUser() user: { sub: string; role: UserRole },
  ): Promise<AccessGrant[]> {
    const targetPatientId =
      this.isAdmin(user.role) ? patientId ?? user.sub : user.sub;
    const grants = await this.grantsService.getPatientGrants(targetPatientId);
    return grants
      .filter((grant) => !status || grant.status === status)
      .map((grant) => ({
        ...grant,
        providerId: grant.granteeId,
        recordId: grant.recordIds[0] ?? '',
      })) as unknown as AccessGrant[];
  }

  /* ────────────── auditLog ────────────── */

  @Query(() => AuditLogConnection, { description: 'Paginated audit trail for a resource' })
  @Roles(UserRole.PATIENT, UserRole.ADMIN)
  @UseGuards(GqlRolesGuard)
  @Complexity(({ args, childComplexity }) => args.pagination?.first * childComplexity || 20 * childComplexity)
  async auditLog(
    @Args('resourceId', { type: () => ID }) resourceId: string,
    @Args('pagination', { nullable: true, type: () => PaginationInput })
    pagination: PaginationInput = { first: 20 },
    @CurrentUser() user: { sub: string; role: UserRole },
  ): Promise<AuditLogConnection> {
    await this.findAuthorizedRecord(resourceId, user);
    const logs = await this.auditService.findByEntity('medical_records', resourceId);
    const items = logs.map((log) => ({
      id: log.id,
      resourceId,
      action: this.toAuditAction(log.operation),
      actorId: log.userId,
      ipAddress: log.ipAddress,
      userAgent: log.userAgent,
      metadata: JSON.stringify(log.changes ?? log.newValues ?? {}),
      createdAt: log.timestamp,
    }));
    return buildConnection(items, pagination, logs.length) as AuditLogConnection;
  }

  /* ────────────── provider(id) ────────────── */

  @Query(() => User, { description: 'Public provider profile' })
  async provider(
    @Args('id', { type: () => ID }) id: string,
  ): Promise<User> {
    const provider = await this.usersService.findOne(id);
    const providerRoles: DomainUserRole[] = [DomainUserRole.PHYSICIAN, DomainUserRole.NURSE];
    if (!providerRoles.includes(provider.role)) {
      throw new NotFoundException(`Provider ${id} not found`);
    }
    return this.mapUser(provider);
  }

  /* ────────────── providers(search, specialty) ────────────── */

  @Query(() => [User], { description: 'Provider directory — searchable by name or specialty' })
  async providers(
    @Args('search', { nullable: true }) search: string | undefined,
    @Args('specialty', { nullable: true }) specialty: string | undefined,
  ): Promise<User[]> {
    const users = await this.usersService.findAll();
    const providerRoles: DomainUserRole[] = [DomainUserRole.PHYSICIAN, DomainUserRole.NURSE];
    return users
      .filter((candidate) => providerRoles.includes(candidate.role))
      .filter((candidate) => {
        const name = `${candidate.firstName ?? ''} ${candidate.lastName ?? ''}`.toLowerCase();
        return (!search || name.includes(search.toLowerCase())) &&
          (!specialty || candidate.specialization?.toLowerCase() === specialty.toLowerCase());
      })
      .map((candidate) => this.mapUser(candidate));
  }

  private requireOrganizationId(): string {
    const organizationId = TenantContext.getTenantId();
    if (!organizationId) throw new ForbiddenException('Tenant context not found');
    return organizationId;
  }

  private async findAuthorizedRecord(
    id: string,
    user: { sub: string; role: UserRole },
  ): Promise<Awaited<ReturnType<MedicalRecordsService['findOne']>>> {
    const record = await this.recordsService.findOne(id, undefined, this.requireOrganizationId());
    if (!this.isAdmin(user.role)) {
      const role = this.toDomainRole(user.role);
      const canAccess = await this.grantsService.canAccessRecord(
        record.patientId,
        user.sub,
        role,
        record.id,
      );
      if (!canAccess) throw new ForbiddenException('You do not have access to this record');
    }
    return record;
  }

  private mapRecord(record: Awaited<ReturnType<MedicalRecordsService['findOne']>>): MedicalRecord {
    return {
      id: record.id,
      patientId: record.patientId,
      recordType: record.recordType.toUpperCase() as MedicalRecord['recordType'],
      status: record.status as unknown as MedicalRecord['status'],
      title: record.title,
      description: record.description,
      stellarTxHash: record.stellarTxHash,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      uploadedBy: record.createdBy,
    };
  }

  private toAuditAction(operation: string): AuditAction {
    if (operation.includes('UPLOAD')) return AuditAction.UPLOAD;
    if (operation.includes('GRANT')) return AuditAction.GRANT_ACCESS;
    if (operation.includes('REVOKE')) return AuditAction.REVOKE_ACCESS;
    if (operation.includes('DOWNLOAD')) return AuditAction.DOWNLOAD;
    if (operation.includes('DELETE')) return AuditAction.DELETE;
    return AuditAction.VIEW;
  }

  private isAdmin(role: UserRole): boolean {
    return String(role).toLowerCase() === 'admin';
  }

  private toDomainRole(role: UserRole): DomainUserRole {
    const normalizedRole = String(role).toLowerCase();
    if (normalizedRole === 'provider' || normalizedRole === 'physician' || normalizedRole === 'doctor') {
      return DomainUserRole.PHYSICIAN;
    }
    if (normalizedRole === 'admin') return DomainUserRole.ADMIN;
    if (normalizedRole === 'nurse') return DomainUserRole.NURSE;
    return DomainUserRole.PATIENT;
  }

  private mapUser(user: Awaited<ReturnType<UsersService['findOne']>>): User {
    const normalizedRole = String(user.role).toLowerCase();
    const role = normalizedRole === 'admin'
      ? UserRole.ADMIN
      : normalizedRole === 'patient'
        ? UserRole.PATIENT
        : UserRole.PROVIDER;
    return {
      ...user,
      role,
      specialty: user.specialization,
      licenseNumber: user.licenseNumber,
    } as unknown as User;
  }
}

/* ═══════════════════════════════════════════════════════════ */
/*               MedicalRecord field resolvers                  */
/* ═══════════════════════════════════════════════════════════ */

@Resolver(() => MedicalRecord)
@UseGuards(GqlAuthGuard)
export class MedicalRecordFieldResolver {
  constructor(
    private readonly userLoader: UserDataLoader,
    private readonly recordLoader: RecordDataLoader,
    private readonly auditService: AuditLogService,
  ) {}

  @ResolveField(() => User)
  async patient(@Parent() record: MedicalRecord): Promise<User> {
    return this.userLoader.load(record.patientId) as unknown as User;
  }

  @ResolveField(() => User, { nullable: true })
  async uploadedBy(@Parent() record: MedicalRecord): Promise<User | null> {
    if (!record.uploadedBy) return null;
    return this.userLoader.load(record.uploadedBy) as unknown as User;
  }

  @ResolveField(() => [AccessGrant])
  async accessGrants(@Parent() record: MedicalRecord): Promise<AccessGrant[]> {
    return this.recordLoader.loadGrantsForRecord(record.id) as unknown as AccessGrant[];
  }

  /**
   * Field-level auth: only PATIENT (owner) or ADMIN may resolve auditLog.
   * Returns null silently for providers — field is nullable in schema.
   */
  @ResolveField(() => AuditLogConnection, { nullable: true })
  async auditLog(
    @Parent() record: MedicalRecord,
    @Context() ctx: GqlContext,
    @Args('pagination', { nullable: true, type: () => PaginationInput })
    pagination: PaginationInput = { first: 20 },
  ): Promise<AuditLogConnection | null> {
    const { sub, role } = ctx.req.user;
    if (record.patientId !== sub && String(role).toLowerCase() !== 'admin') return null;

    const logs = await this.auditService.findByEntity('medical_records', record.id);
    const items = logs.map((log) => ({
      id: log.id,
      resourceId: record.id,
      action: AuditAction.VIEW,
      actorId: log.userId,
      ipAddress: log.ipAddress,
      userAgent: log.userAgent,
      metadata: JSON.stringify(log.changes ?? log.newValues ?? {}),
      createdAt: log.timestamp,
    }));
    return buildConnection(items, pagination, logs.length) as AuditLogConnection;
  }
}

/* ═══════════════════════════════════════════════════════════ */
/*               AccessGrant field resolvers (DataLoader)       */
/* ═══════════════════════════════════════════════════════════ */

@Resolver(() => AccessGrant)
export class AccessGrantFieldResolver {
  constructor(private readonly userLoader: UserDataLoader) {}

  @ResolveField(() => String)
  providerId(@Parent() grant: AccessGrant): string {
    return (grant as unknown as { granteeId?: string }).granteeId ?? grant.providerId;
  }

  @ResolveField(() => String)
  recordId(@Parent() grant: AccessGrant): string {
    return (grant as unknown as { recordIds?: string[] }).recordIds?.[0] ?? grant.recordId;
  }

  @ResolveField(() => User)
  async patient(@Parent() grant: AccessGrant): Promise<User> {
    return this.userLoader.load(grant.patientId) as unknown as User;
  }

  @ResolveField(() => User)
  async provider(@Parent() grant: AccessGrant): Promise<User> {
    return this.userLoader.load(
      (grant as unknown as { granteeId?: string }).granteeId ?? grant.providerId,
    ) as unknown as User;
  }
}

/* ═══════════════════════════════════════════════════════════ */
/*               AuditLog field resolver (DataLoader)           */
/* ═══════════════════════════════════════════════════════════ */

@Resolver(() => AuditLog)
export class AuditLogFieldResolver {
  constructor(private readonly userLoader: UserDataLoader) {}

  @ResolveField(() => User, { nullable: true })
  async actor(@Parent() log: AuditLog): Promise<User | null> {
    if (!log.actorId) return null;
    return this.userLoader.load(log.actorId) as unknown as User;
  }
}
