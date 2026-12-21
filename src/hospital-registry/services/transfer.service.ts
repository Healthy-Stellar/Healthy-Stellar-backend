import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import { PatientTransfer, TransferStatus, ReceiptStatus } from '../entities/patient-transfer.entity';
import { HospitalRegistry } from '../entities/hospital-registry.entity';
import { CreateTransferDto } from '../dto/create-transfer.dto';
import { AcceptTransferDto } from '../dto/accept-transfer.dto';
import { RejectTransferDto } from '../dto/reject-transfer.dto';
import { CancelTransferDto } from '../dto/cancel-transfer.dto';
import { MedicalRecordsService } from '../../medical-records/services/medical-records.service';
import { AccessControlService } from '../../access-control/services/access-control.service';
import { NotificationsService } from '../../notifications/services/notifications.service';
import { StellarService } from '../../stellar/services/stellar.service';

@Injectable()
export class TransferService {
  private readonly logger = new Logger(TransferService.name);

  constructor(
    @InjectRepository(PatientTransfer)
    private readonly transferRepo: Repository<PatientTransfer>,
    @InjectRepository(HospitalRegistry)
    private readonly hospitalRepo: Repository<HospitalRegistry>,
    private readonly medicalRecordsService: MedicalRecordsService,
    private readonly accessControlService: AccessControlService,
    private readonly notificationsService: NotificationsService,
    private readonly stellarService: StellarService,
    private readonly configService: ConfigService,
  ) {}

  async initiateTransfer(dto: CreateTransferDto, initiatedBy: string, fromHospitalId: string): Promise<PatientTransfer> {
    if (!fromHospitalId) {
      throw new ForbiddenException('Caller is not associated with a hospital');
    }

    const toHospital = await this.hospitalRepo.findOne({
      where: { id: dto.toHospitalId },
    });
    if (!toHospital) {
      throw new NotFoundException('Receiving hospital not found');
    }
    if (!this.isHospitalActive(toHospital)) {
      throw new BadRequestException('Receiving hospital is not active');
    }

    const existingPending = await this.transferRepo.findOne({
      where: {
        patientId: dto.patientId,
        status: TransferStatus.PENDING,
      },
    });
    if (existingPending) {
      throw new ConflictException('Patient already has a pending transfer');
    }

    const transfer = this.transferRepo.create({
      patientId: dto.patientId,
      patientName: dto.patientName,
      fromHospitalId,
      toHospitalId: dto.toHospitalId,
      transferReason: dto.transferReason,
      initiatedBy,
      sharedRecordIds: dto.recordIdsToShare ?? [],
      status: TransferStatus.PENDING,
    });

    const saved = await this.transferRepo.save(transfer);

    if (toHospital.email && this.isHospitalActive(toHospital)) {
      try {
        this.notificationsService.emitRecordUploaded(
          initiatedBy, saved.id, {
            targetUserId: toHospital.email,
            transferId: saved.id,
            patientName: dto.patientName,
            type: 'transfer_request',
          },
        );
      } catch (err) {
        this.logger.warn('Failed to send transfer notification: ' + (err instanceof Error ? err.message : String(err)));
      }
    }

    this.logger.log('Transfer ' + saved.id + ' initiated for patient ' + dto.patientId);
    return saved;
  }

  async acceptTransfer(
    transferId: string,
    dto: AcceptTransferDto,
    actorHospitalId: string,
    actorId: string,
  ): Promise<PatientTransfer> {
    const transfer = await this.transferRepo.findOne({
      where: { id: transferId },
      relations: ['fromHospital', 'toHospital'],
    });

    if (!transfer) {
      throw new NotFoundException('Transfer not found');
    }

    this.assertHospitalAccess(transfer, actorHospitalId, 'toHospitalId');

    if (transfer.status !== TransferStatus.PENDING) {
      throw new BadRequestException('Transfer is not in pending status');
    }

    transfer.status = TransferStatus.ACCEPTED;
    transfer.acceptedAt = new Date();
    transfer.acceptedBy = actorId;

    let saved: PatientTransfer;
    try {
      saved = await this.transferRepo.manager.transaction(async (manager) => {
        if (transfer.sharedRecordIds.length > 0) {
          for (const recordId of transfer.sharedRecordIds) {
            await this.medicalRecordsService.shareWithHospital(
              recordId,
              transfer.toHospitalId,
              manager,
            );
          }
        }

        await this.accessControlService.revokeAccessByPatient(
          transfer.patientId,
          transfer.fromHospitalId,
          manager,
        );

        transfer.status = TransferStatus.COMPLETED;
        transfer.completedAt = new Date();
        transfer.stellarTxHash = null;
        transfer.receiptStatus = ReceiptStatus.PENDING;

        return manager.save(PatientTransfer, transfer);
      });
    } catch (err) {
      this.logger.error(
        'Transfer ' +
          transferId +
          ' failed during acceptance, rolled back: ' +
          (err instanceof Error ? err.message : String(err)),
      );
      throw err;
    }

    let receipt: { txHash: string } | undefined;
    try {
      receipt = await this.anchorTransferReceipt(saved);
    } catch (err) {
      saved.stellarTxHash = null;
      saved.receiptStatus = ReceiptStatus.PENDING;
      this.logger.error(
        'Transfer ' +
          transferId +
          ' completed but its Stellar receipt remains pending after retrying: ' +
          (err instanceof Error ? err.message : String(err)),
      );
    }

    if (receipt) {
      saved.stellarTxHash = receipt.txHash;
      saved.receiptStatus = ReceiptStatus.ANCHORED;
      saved = await this.transferRepo.save(saved);
    }

    await this.sendTransferNotifications(saved);

    this.logger.log(
      'Transfer ' + transferId + ' completed. Receipt status: ' + transfer.receiptStatus +
      (transfer.stellarTxHash ? ', Stellar tx: ' + transfer.stellarTxHash : ''),
    );
    return saved;
  }

  async getTransfer(transferId: string, actorHospitalId: string): Promise<PatientTransfer> {
    const transfer = await this.transferRepo.findOne({
      where: { id: transferId },
      relations: ['fromHospital', 'toHospital'],
    });
    if (!transfer) {
      throw new NotFoundException('Transfer not found');
    }

    // Only the source or destination hospital may read a transfer.
    if (
      !actorHospitalId ||
      (transfer.fromHospitalId !== actorHospitalId && transfer.toHospitalId !== actorHospitalId)
    ) {
      throw new ForbiddenException('Caller is not authorized to act on this transfer');
    }
    return transfer;
  }

  async rejectTransfer(
    transferId: string,
    dto: RejectTransferDto,
    actorHospitalId: string,
    actorId: string,
  ): Promise<PatientTransfer> {
    const transfer = await this.transferRepo.findOne({
      where: { id: transferId },
      relations: ['fromHospital', 'toHospital'],
    });

    if (!transfer) {
      throw new NotFoundException('Transfer not found');
    }

    this.assertHospitalAccess(transfer, actorHospitalId, 'toHospitalId');

    if (transfer.status !== TransferStatus.PENDING) {
      throw new BadRequestException('Transfer is not in pending status');
    }

    transfer.status = TransferStatus.REJECTED;
    transfer.rejectedAt = new Date();
    transfer.rejectedBy = actorId;
    transfer.rejectionReason = dto.reason;

    const saved = await this.transferRepo.save(transfer);

    try {
      await this.sendRejectNotification(saved);
    } catch (err) {
      this.logger.warn('Failed to send rejection notification: ' + (err instanceof Error ? err.message : String(err)));
    }

    this.logger.log('Transfer ' + transferId + ' rejected by ' + actorId);
    return saved;
  }

  async cancelTransfer(
    transferId: string,
    dto: CancelTransferDto,
    actorHospitalId: string,
    actorId: string,
  ): Promise<PatientTransfer> {
    const transfer = await this.transferRepo.findOne({
      where: { id: transferId },
      relations: ['fromHospital', 'toHospital'],
    });

    if (!transfer) {
      throw new NotFoundException('Transfer not found');
    }

    this.assertHospitalAccess(transfer, actorHospitalId, 'fromHospitalId');

    if (transfer.status !== TransferStatus.PENDING) {
      throw new BadRequestException('Transfer is not in pending status');
    }

    transfer.status = TransferStatus.CANCELLED;
    transfer.cancelledAt = new Date();
    transfer.cancelledBy = actorId;
    transfer.cancellationReason = dto.reason;

    const saved = await this.transferRepo.save(transfer);

    try {
      await this.sendCancellationNotification(saved);
    } catch (err) {
      this.logger.warn('Failed to send cancellation notification: ' + (err instanceof Error ? err.message : String(err)));
    }

    this.logger.log('Transfer ' + transferId + ' cancelled by ' + actorId);
    return saved;
  }

  async listTransfers(
    tenantHospitalId: string,
    filters?: {
      patientId?: string;
      fromHospitalId?: string;
      toHospitalId?: string;
      status?: TransferStatus;
    },
  ): Promise<PatientTransfer[]> {
    if (!tenantHospitalId) {
      throw new ForbiddenException('Caller is not associated with a hospital');
    }

    const base = filters ?? {};

    // Tenant scope: the caller's hospital must be either the source or the
    // destination of every transfer returned.
    const scoped = await this.transferRepo.find({
      where: [
        { ...base, fromHospitalId: tenantHospitalId },
        { ...base, toHospitalId: tenantHospitalId },
      ],
      relations: ['fromHospital', 'toHospital'],
      order: { createdAt: 'DESC' },
    });

    // De-duplicate in case a transfer somehow matches both branches.
    const seen = new Set<string>();
    return scoped.filter((t) => {
      if (seen.has(t.id)) return false;
      seen.add(t.id);
      return true;
    });
  }

  private assertHospitalAccess(
    transfer: PatientTransfer,
    actorHospitalId: string,
    requiredSide: 'fromHospitalId' | 'toHospitalId',
  ): void {
    if (!actorHospitalId || transfer[requiredSide] !== actorHospitalId) {
      throw new ForbiddenException(
        'Caller is not authorized to act on this transfer',
      );
    }
  }

  /**
   * Anchor transfer receipt on Stellar ledger
   *
   * Invokes StellarService to write the transfer metadata on-chain.
   * This creates an immutable, verifiable proof of the transfer.
   *
   * @param transfer Patient transfer record
   * @returns Stellar transaction hash
   * @throws Error if Stellar anchoring fails
   */
  private async anchorTransferReceipt(transfer: PatientTransfer): Promise<string> {
    this.logger.log(
      `[anchorTransferReceipt] Anchoring transfer ${transfer.id} ` +
      `from ${transfer.fromHospitalId} to ${transfer.toHospitalId}`,
    );

    try {
      // Invoke Stellar contract to anchor transfer metadata
      // The contract records: transfer ID, patient ID, from/to hospitals, timestamp
      const result = await this.stellarService.invokeContract(
        this.configService.get<string>('STELLAR_CONTRACT_ID'),
        'anchor_transfer',
        [
          // Transfer ID
          (await import('@stellar/stellar-sdk')).nativeToScVal(transfer.id, { type: 'string' }),
          // Patient ID
          (await import('@stellar/stellar-sdk')).nativeToScVal(transfer.patientId, { type: 'string' }),
          // From Hospital ID
          (await import('@stellar/stellar-sdk')).nativeToScVal(transfer.fromHospitalId, { type: 'string' }),
          // To Hospital ID
          (await import('@stellar/stellar-sdk')).nativeToScVal(transfer.toHospitalId, { type: 'string' }),
          // Transfer timestamp
          (await import('@stellar/stellar-sdk')).nativeToScVal(transfer.completedAt.getTime(), { type: 'u64' }),
        ],
      );

      this.logger.log(
        `[anchorTransferReceipt] Successfully anchored transfer ${transfer.id} ` +
        `on Stellar. Tx hash: ${result.txHash}`,
      );

      return result.txHash;
    } catch (error) {
      this.logger.error(
        `[anchorTransferReceipt] Failed to anchor transfer ${transfer.id}: ` +
        (error instanceof Error ? error.message : String(error)),
      );
      throw error;
    }
  }

  private async anchorTransferReceipt(transfer: PatientTransfer): Promise<{ txHash: string }> {
    return this.stellarContractService.anchorRecord({
      patientId: transfer.patientId,
      cid: 'transfer:' + transfer.id,
    });
  }

  private isHospitalActive(hospital?: HospitalRegistry | null): boolean {
    if (!hospital) return false;
    const status = (hospital as any).status;
    if (status === undefined || status === null) return true;
    return String(status).toLowerCase() === 'active';
  }

  private async sendTransferNotifications(transfer: PatientTransfer): Promise<void> {
    const emails: string[] = [];
    if (transfer.fromHospital?.email && this.isHospitalActive(transfer.fromHospital)) {
      emails.push(transfer.fromHospital.email);
    }
    if (transfer.toHospital?.email && this.isHospitalActive(transfer.toHospital)) {
      emails.push(transfer.toHospital.email);
    }

    for (const email of emails) {
      try {
        this.notificationsService.emitRecordUploaded('system', transfer.id, {
          targetUserId: email,
          transferId: transfer.id,
          patientName: transfer.patientName,
          type: 'transfer_completed',
          stellarTxHash: transfer.stellarTxHash,
          receiptStatus: transfer.receiptStatus,
        });
      } catch (err) {
        this.logger.warn('Failed to send notification to ' + email + ': ' + (err instanceof Error ? err.message : String(err)));
      }
    }
  }

  private async sendRejectNotification(transfer: PatientTransfer): Promise<void> {
    if (transfer.fromHospital?.email && this.isHospitalActive(transfer.fromHospital)) {
      try {
        this.notificationsService.emitRecordUploaded(
          'system', transfer.id, {
            targetUserId: transfer.fromHospital.email,
            transferId: transfer.id,
            patientName: transfer.patientName,
            type: 'transfer_rejected',
            rejectionReason: transfer.rejectionReason,
          },
        );
      } catch (err) {
        this.logger.warn('Failed to send rejection notification to ' + transfer.fromHospital.email + ': ' + (err instanceof Error ? err.message : String(err)));
      }
    }
  }

  private async sendCancellationNotification(transfer: PatientTransfer): Promise<void> {
    if (transfer.toHospital?.email && this.isHospitalActive(transfer.toHospital)) {
      try {
        this.notificationsService.emitRecordUploaded(
          'system', transfer.id, {
            targetUserId: transfer.toHospital.email,
            transferId: transfer.id,
            patientName: transfer.patientName,
            type: 'transfer_cancelled',
            cancellationReason: transfer.cancellationReason,
          },
        );
      } catch (err) {
        this.logger.warn('Failed to send cancellation notification to ' + transfer.toHospital.email + ': ' + (err instanceof Error ? err.message : String(err)));
      }
    }
  }
}
