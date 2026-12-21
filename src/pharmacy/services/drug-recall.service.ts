import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { DrugRecall, RecallStatus } from '../entities/drug-recall.entity';
import { RecallImpactReport, NotificationStatus } from '../entities/recall-impact-report.entity';
import { Prescription } from '../entities/prescription.entity';
import { PharmacyInventoryService } from './pharmacy-inventory.service';
import {
  INACTIVE_PRESCRIPTION_STATUSES,
  RecallNotificationService,
  prescriberOf,
} from './recall-notification.service';
import { PaginationDto } from '../../common/dto/pagination.dto';
import { PaginatedResponseDto } from '../../common/dto/paginated-response.dto';
import { PaginationUtil } from '../../common/utils/pagination.util';

/** Who is affected by a recall, computed from active prescriptions for the recalled drug. */
export interface RecallImpactSummary {
  recallId: string;
  affectedPrescriptionCount: number;
  affectedPrescriptionIds: string[];
  affectedPatientIds: string[];
  affectedPrescriberIds: string[];
  affectedPatientsCount: number;
  affectedPrescribersCount: number;
}

type NotificationTally = Record<NotificationStatus, number>;

/** Notification delivery state for a recall, aggregated from its RecallImpactReport rows. */
export interface RecallImpact {
  recallId: string;
  recallNumber: string;
  status: RecallStatus;
  affectedPrescriptionCount: number;
  affectedPatientsCount: number;
  affectedPrescribersCount: number;
  /** Per affected prescription. */
  patientNotifications: NotificationTally;
  /** Per affected prescription. */
  prescriberNotifications: NotificationTally;
}

const emptyTally = (): NotificationTally => ({
  [NotificationStatus.PENDING]: 0,
  [NotificationStatus.SENT]: 0,
  [NotificationStatus.FAILED]: 0,
  [NotificationStatus.SKIPPED]: 0,
});

@Injectable()
export class DrugRecallService {
  private readonly logger = new Logger(DrugRecallService.name);

  constructor(
    @InjectRepository(DrugRecall)
    private readonly recallRepository: Repository<DrugRecall>,

    @InjectRepository(RecallImpactReport)
    private readonly impactReportRepository: Repository<RecallImpactReport>,

    @InjectRepository(Prescription)
    private readonly prescriptionRepository: Repository<Prescription>,

    private readonly inventoryService: PharmacyInventoryService,
    private readonly recallNotificationService: RecallNotificationService,
  ) {}

  /**
   * Create a recall: quarantine the affected inventory lots immediately, then
   * notify prescribers (always) and patients (when requiresPatientNotification)
   * of active prescriptions for the drug in the background.
   */
  async create(createDto: Partial<DrugRecall>): Promise<DrugRecall> {
    const recallNumber = `REC-${Date.now()}-${Math.random().toString(36).substr(2, 4).toUpperCase()}`;
    const recall = this.recallRepository.create({
      ...createDto,
      recallNumber,
      status: RecallStatus.INITIATED,
      initiationDate: new Date(),
    });

    const saved = await this.recallRepository.save(recall);

    await this.quarantineAffectedInventory(saved);
    this.notifyInBackground(saved);

    return saved;
  }

  async findAll(pagination: PaginationDto): Promise<PaginatedResponseDto<DrugRecall>> {
    return PaginationUtil.paginate(this.recallRepository, pagination, {
      relations: ['drug'],
      order: { initiationDate: 'DESC' },
    });
  }

  async findOne(id: string): Promise<DrugRecall> {
    const recall = await this.recallRepository.findOne({
      where: { id },
      relations: ['drug'],
    });
    if (!recall) {
      throw new NotFoundException(`Drug recall with ID ${id} not found`);
    }
    return recall;
  }

  async update(id: string, updateDto: Partial<DrugRecall>): Promise<DrugRecall> {
    const recall = await this.findOne(id);
    Object.assign(recall, updateDto);
    return this.recallRepository.save(recall);
  }

  async initiateRecall(id: string): Promise<DrugRecall> {
    const recall = await this.findOne(id);
    recall.status = RecallStatus.ONGOING;

    await this.quarantineAffectedInventory(recall);

    const saved = await this.recallRepository.save(recall);
    this.notifyInBackground(saved);

    return saved;
  }

  async completeRecall(id: string): Promise<DrugRecall> {
    const recall = await this.findOne(id);
    recall.status = RecallStatus.COMPLETED;
    recall.completionDate = new Date();
    return this.recallRepository.save(recall);
  }

  async getActiveRecalls(pagination: PaginationDto): Promise<PaginatedResponseDto<DrugRecall>> {
    return PaginationUtil.paginate(this.recallRepository, pagination, {
      where: { status: RecallStatus.ONGOING },
      relations: ['drug'],
      order: { initiationDate: 'DESC' },
    });
  }

  async getRecallsByDrug(
    drugId: string,
    pagination: PaginationDto,
  ): Promise<PaginatedResponseDto<DrugRecall>> {
    return PaginationUtil.paginate(this.recallRepository, pagination, {
      where: { drugId },
      relations: ['drug'],
      order: { initiationDate: 'DESC' },
    });
  }

  /**
   * Mark the recalled drug's inventory lots as recalled. When the recall lists
   * affected lot numbers only those lots are quarantined; a recall without lot
   * numbers applies to every lot of the drug. Already-recalled lots are skipped.
   *
   * @returns the number of lots newly marked as recalled
   */
  async quarantineAffectedInventory(recall: DrugRecall): Promise<number> {
    const lots = await this.inventoryService.getInventoryByDrug(recall.drugId);
    const affectedLots = (recall.affectedLotNumbers ?? []).filter(Boolean);

    let quarantined = 0;
    for (const lot of lots) {
      if (lot.isRecalled) continue;
      if (affectedLots.length > 0 && !affectedLots.includes(lot.lotNumber)) continue;

      await this.inventoryService.markAsRecalled(lot.id, recall.reason);
      quarantined++;
    }

    if (quarantined > 0) {
      this.logger.log(`Recall ${recall.id}: quarantined ${quarantined} inventory lot(s)`);
    }
    return quarantined;
  }

  /** Active prescriptions for the recalled drug. */
  async findImpactedPrescriptions(recall: DrugRecall): Promise<Prescription[]> {
    return this.prescriptionRepository
      .createQueryBuilder('rx')
      .where('rx.drugId = :drugId', { drugId: recall.drugId })
      .andWhere('rx.status NOT IN (:...inactiveStatuses)', {
        inactiveStatuses: INACTIVE_PRESCRIPTION_STATUSES,
      })
      .getMany();
  }

  /**
   * Work out which prescriptions, patients and prescribers a recall affects,
   * and record the affected patient count on the recall.
   */
  async computeRecallImpact(id: string): Promise<RecallImpactSummary> {
    const recall = await this.findOne(id);
    const prescriptions = await this.findImpactedPrescriptions(recall);

    const affectedPatientIds = [...new Set(prescriptions.map((rx) => rx.patientId))];
    const affectedPrescriberIds = [
      ...new Set(prescriptions.map((rx) => prescriberOf(rx)).filter((p): p is string => !!p)),
    ];

    await this.recallRepository.update(recall.id, {
      affectedPatientsCount: affectedPatientIds.length,
    });

    return {
      recallId: recall.id,
      affectedPrescriptionCount: prescriptions.length,
      affectedPrescriptionIds: prescriptions.map((rx) => rx.id),
      affectedPatientIds,
      affectedPrescriberIds,
      affectedPatientsCount: affectedPatientIds.length,
      affectedPrescribersCount: affectedPrescriberIds.length,
    };
  }

  /**
   * Notify the prescribers (always) and patients (when the recall requires
   * it) of every affected prescription, recording delivery per prescription in
   * RecallImpactReport. Safe to repeat: already-sent notifications are not resent.
   *
   * @returns the resulting delivery summary
   */
  async notifyAffectedUsers(
    recall: DrugRecall,
    impact?: RecallImpactSummary,
  ): Promise<RecallImpact> {
    const prescriptions = await this.findImpactedPrescriptions(recall);
    if (impact && impact.affectedPrescriptionCount !== prescriptions.length) {
      this.logger.warn(
        `Recall ${recall.id}: affected prescriptions changed since impact was computed ` +
          `(${impact.affectedPrescriptionCount} -> ${prescriptions.length})`,
      );
    }

    await this.recallNotificationService.notifyAffectedParties(recall, {
      prescriptions,
      notifyPatients: recall.requiresPatientNotification,
    });

    return this.getRecallImpact(recall.id);
  }

  /** Notification delivery summary for a recall. */
  async getRecallImpact(recallId: string): Promise<RecallImpact> {
    const recall = await this.findOne(recallId);
    const reports = await this.impactReportRepository.find({
      where: { recallId },
      select: [
        'id',
        'patientId',
        'prescriberId',
        'patientNotificationStatus',
        'prescriberNotificationStatus',
      ],
    });

    const patientNotifications = emptyTally();
    const prescriberNotifications = emptyTally();
    for (const report of reports) {
      if (report.patientNotificationStatus in patientNotifications) {
        patientNotifications[report.patientNotificationStatus]++;
      }
      if (report.prescriberNotificationStatus in prescriberNotifications) {
        prescriberNotifications[report.prescriberNotificationStatus]++;
      }
    }

    return {
      recallId: recall.id,
      recallNumber: recall.recallNumber,
      status: recall.status,
      affectedPrescriptionCount: reports.length,
      affectedPatientsCount: new Set(reports.map((r) => r.patientId)).size,
      affectedPrescribersCount: new Set(reports.map((r) => r.prescriberId).filter(Boolean)).size,
      patientNotifications,
      prescriberNotifications,
    };
  }

  async addAffectedInventory(id: string, inventoryData: any[]): Promise<DrugRecall> {
    const recall = await this.findOne(id);
    recall.affectedInventory = inventoryData;
    return this.recallRepository.save(recall);
  }

  async addActionTaken(id: string, action: string, performedBy: string): Promise<DrugRecall> {
    const recall = await this.findOne(id);
    if (!recall.actionsTaken) recall.actionsTaken = [];
    recall.actionsTaken.push({ date: new Date().toISOString(), action, performedBy });
    return this.recallRepository.save(recall);
  }

  /**
   * GET /pharmacy/recalls/:id/impact
   * Returns paginated RecallImpactReport rows showing which patients and
   * prescribers were notified and whether delivery succeeded.
   */
  async getImpactReport(
    id: string,
    pagination: PaginationDto,
  ): Promise<PaginatedResponseDto<RecallImpactReport>> {
    await this.findOne(id); // throws NotFoundException if recall doesn't exist

    return PaginationUtil.paginate(this.impactReportRepository, pagination, {
      where: { recallId: id },
      order: { createdAt: 'ASC' },
    });
  }

  /** Fire-and-forget notification so recall creation isn't blocked on email delivery. */
  private notifyInBackground(recall: DrugRecall): void {
    this.recallNotificationService
      .notifyAffectedParties(recall, { notifyPatients: recall.requiresPatientNotification })
      .catch((err: unknown) => {
        this.logger.error(
          `Recall notification failed for ${recall.id}: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
  }
}
