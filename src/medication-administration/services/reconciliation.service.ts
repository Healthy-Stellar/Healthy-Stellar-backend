import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  MedicationReconciliation,
  ReconciliationType,
  ReconciliationStatus,
  RenalFunctionMeasure,
} from '../entities/medication-reconciliation.entity';
import { CreateReconciliationDto } from '../dto/create-reconciliation.dto';
import { AlertService } from './alert.service';
import { DrugInteractionService } from '../../pharmacy/services/drug-interaction.service';
import { SafetyAlertService } from '../../pharmacy/services/safety-alert.service';

export interface ReconciliationStats {
  period: { startDate: string | null; endDate: string | null };
  total: number;
  byStatus: Record<ReconciliationStatus, number>;
  byType: Record<ReconciliationType, number>;
  /** Percentage of reconciliations in COMPLETED status (0-100, one decimal). */
  completionRate: number;
  /** Number of reconciliations on which each safety screen has been run. */
  safetyChecks: {
    allergiesReviewed: number;
    drugInteractionsChecked: number;
    duplicateTherapyChecked: number;
    renalDosingChecked: number;
    hepaticDosingChecked: number;
  };
  /** Mean creation-to-completion time of completed reconciliations, in minutes. */
  averageCompletionMinutes: number | null;
}

@Injectable()
export class ReconciliationService {
  constructor(
    @InjectRepository(MedicationReconciliation)
    private reconciliationRepository: Repository<MedicationReconciliation>,
    private alertService: AlertService,
    private drugInteractionService: DrugInteractionService,
    private safetyAlertService: SafetyAlertService,
  ) {}

  async create(
    createReconciliationDto: CreateReconciliationDto,
    tenantId: string | null = null,
  ): Promise<MedicationReconciliation> {
    const reconciliation = this.reconciliationRepository.create({
      ...createReconciliationDto,
      tenantId,
    });
    return await this.reconciliationRepository.save(reconciliation);
  }

  async findAll(): Promise<MedicationReconciliation[]> {
    return await this.reconciliationRepository.find({
      order: { createdAt: 'DESC' },
    });
  }

  async findByPatient(patientId: string): Promise<MedicationReconciliation[]> {
    return await this.reconciliationRepository.find({
      where: { patientId },
      order: { createdAt: 'DESC' },
    });
  }

  async findPending(): Promise<MedicationReconciliation[]> {
    return await this.reconciliationRepository.find({
      where: { status: ReconciliationStatus.PENDING },
      order: { createdAt: 'ASC' },
    });
  }

  async findByType(type: ReconciliationType): Promise<MedicationReconciliation[]> {
    return await this.reconciliationRepository.find({
      where: { reconciliationType: type },
      order: { createdAt: 'DESC' },
    });
  }

  async findOne(id: string): Promise<MedicationReconciliation> {
    const reconciliation = await this.reconciliationRepository.findOne({
      where: { id },
    });

    if (!reconciliation) {
      throw new NotFoundException('Medication reconciliation not found');
    }

    return reconciliation;
  }

  /**
   * Aggregate reconciliation metrics for one tenant, optionally limited to
   * reconciliations created within [startDate, endDate].
   */
  async getReconciliationStats(
    tenantId: string,
    startDate?: string,
    endDate?: string,
  ): Promise<ReconciliationStats> {
    if (!tenantId) {
      throw new BadRequestException('Tenant context is required');
    }
    const start = this.parseDate(startDate, 'startDate');
    const end = this.parseDate(endDate, 'endDate');
    if (start && end && start > end) {
      throw new BadRequestException('startDate must be before endDate');
    }

    const scoped = this.reconciliationRepository
      .createQueryBuilder('r')
      .where('r.tenantId = :tenantId', { tenantId });
    if (start) scoped.andWhere('r.createdAt >= :start', { start });
    if (end) scoped.andWhere('r.createdAt <= :end', { end });

    const [statusRows, typeRows, totals] = await Promise.all([
      scoped
        .clone()
        .select('r.status', 'status')
        .addSelect('COUNT(*)', 'count')
        .groupBy('r.status')
        .getRawMany<{ status: ReconciliationStatus; count: string }>(),
      scoped
        .clone()
        .select('r.reconciliationType', 'type')
        .addSelect('COUNT(*)', 'count')
        .groupBy('r.reconciliationType')
        .getRawMany<{ type: ReconciliationType; count: string }>(),
      scoped
        .clone()
        .select('COUNT(*)', 'total')
        .addSelect('SUM(CASE WHEN r.allergiesReviewed THEN 1 ELSE 0 END)', 'allergiesReviewed')
        .addSelect(
          'SUM(CASE WHEN r.drugInteractionsChecked THEN 1 ELSE 0 END)',
          'drugInteractionsChecked',
        )
        .addSelect(
          'SUM(CASE WHEN r.duplicateTherapyChecked THEN 1 ELSE 0 END)',
          'duplicateTherapyChecked',
        )
        .addSelect('SUM(CASE WHEN r.renalDosingChecked THEN 1 ELSE 0 END)', 'renalDosingChecked')
        .addSelect(
          'SUM(CASE WHEN r.hepaticDosingChecked THEN 1 ELSE 0 END)',
          'hepaticDosingChecked',
        )
        .addSelect(
          'AVG(EXTRACT(EPOCH FROM (r.completedAt - r.createdAt)) / 60)',
          'averageCompletionMinutes',
        )
        .getRawOne<Record<string, string | null>>(),
    ]);

    const byStatus = Object.fromEntries(
      Object.values(ReconciliationStatus).map((s) => [s, 0]),
    ) as Record<ReconciliationStatus, number>;
    for (const row of statusRows) {
      if (row.status in byStatus) byStatus[row.status] = Number(row.count) || 0;
    }

    const byType = Object.fromEntries(
      Object.values(ReconciliationType).map((t) => [t, 0]),
    ) as Record<ReconciliationType, number>;
    for (const row of typeRows) {
      if (row.type in byType) byType[row.type] = Number(row.count) || 0;
    }

    const total = Number(totals?.total) || 0;
    const avg = totals?.averageCompletionMinutes;

    return {
      period: {
        startDate: start ? start.toISOString() : null,
        endDate: end ? end.toISOString() : null,
      },
      total,
      byStatus,
      byType,
      completionRate:
        total > 0 ? Math.round((byStatus[ReconciliationStatus.COMPLETED] / total) * 1000) / 10 : 0,
      safetyChecks: {
        allergiesReviewed: Number(totals?.allergiesReviewed) || 0,
        drugInteractionsChecked: Number(totals?.drugInteractionsChecked) || 0,
        duplicateTherapyChecked: Number(totals?.duplicateTherapyChecked) || 0,
        renalDosingChecked: Number(totals?.renalDosingChecked) || 0,
        hepaticDosingChecked: Number(totals?.hepaticDosingChecked) || 0,
      },
      averageCompletionMinutes:
        avg === null || avg === undefined ? null : Math.round(Number(avg) * 10) / 10,
    };
  }

  async updateStatus(id: string, status: ReconciliationStatus): Promise<MedicationReconciliation> {
    await this.findOne(id);

    const updates: Partial<MedicationReconciliation> = { status };

    if (status === ReconciliationStatus.COMPLETED) {
      updates.completedAt = new Date();
    }

    await this.reconciliationRepository.update(id, updates);
    return await this.findOne(id);
  }

  async addHomeMedications(id: string, medications: any[]): Promise<MedicationReconciliation> {
    await this.findOne(id);

    await this.reconciliationRepository.update(id, {
      homeMedications: medications,
      status: ReconciliationStatus.IN_PROGRESS,
    });

    return await this.findOne(id);
  }

  async addCurrentMedications(id: string, medications: any[]): Promise<MedicationReconciliation> {
    await this.findOne(id);

    await this.reconciliationRepository.update(id, {
      currentMedications: medications,
      status: ReconciliationStatus.IN_PROGRESS,
    });

    return await this.findOne(id);
  }

  async performReconciliation(
    id: string,
    pharmacistId: string,
    pharmacistName: string,
  ): Promise<MedicationReconciliation> {
    const reconciliation = await this.findOne(id);

    if (!reconciliation.homeMedications || !reconciliation.currentMedications) {
      throw new BadRequestException(
        'Both home and current medications must be provided before reconciliation',
      );
    }

    const discrepancies = this.findDiscrepancies(
      reconciliation.homeMedications,
      reconciliation.currentMedications,
    );

    const reconciledMedications = this.createReconciledList(
      reconciliation.homeMedications,
      reconciliation.currentMedications,
      discrepancies,
    );

    const updates: Partial<MedicationReconciliation> = {
      pharmacistId,
      pharmacistName,
      discrepanciesFound: discrepancies,
      reconciledMedications,
      status:
        discrepancies.length > 0
          ? ReconciliationStatus.REQUIRES_REVIEW
          : ReconciliationStatus.COMPLETED,
      completedAt: discrepancies.length === 0 ? new Date() : null,
    };

    await this.reconciliationRepository.update(id, updates);

    // Send alert if discrepancies found
    if (discrepancies.length > 0) {
      await this.alertService.sendReconciliationAlert(
        reconciliation.patientId,
        discrepancies.length,
      );
    }

    return await this.findOne(id);
  }

  async reviewDiscrepancies(
    id: string,
    reviewerId: string,
    actions: any[],
    notes?: string,
  ): Promise<MedicationReconciliation> {
    await this.findOne(id);

    await this.reconciliationRepository.update(id, {
      reviewedBy: reviewerId,
      reviewedAt: new Date(),
      actionsTaken: actions,
      reconciliationNotes: notes,
      status: ReconciliationStatus.COMPLETED,
      completedAt: new Date(),
    });

    return await this.findOne(id);
  }

  /**
   * Screen the active medication list against the patient's documented
   * allergies. `allergies`, when given, is recorded on the reconciliation
   * first ([] = NKDA). Screening refuses to run when allergies have never been
   * recorded, so "not asked" can't be mistaken for "no allergies".
   */
  async checkAllergies(id: string, allergies?: string[]): Promise<MedicationReconciliation> {
    const reconciliation = await this.findOne(id);
    const patientAllergies = allergies ?? reconciliation.patientAllergies;

    if (!Array.isArray(patientAllergies)) {
      throw new BadRequestException(
        'Patient allergies have not been recorded. Provide "allergies" (use [] for no known drug allergies).',
      );
    }

    const medications = this.getActiveMedications(reconciliation);
    const findings = this.safetyAlertService.checkAllergies(patientAllergies, medications);

    await this.reconciliationRepository.update(id, {
      patientAllergies,
      allergiesReviewed: true,
      // Findings are stored as JSON; TypeORM's deep-partial typing rejects typed arrays.
      allergyFindings: findings as any[],
    });

    if (findings.length > 0) {
      await this.alertService.sendDrugInteractionAlert(reconciliation.patientId, findings);
    }

    return await this.findOne(id);
  }

  async checkDrugInteractions(id: string, interactions?: any[]): Promise<MedicationReconciliation> {
    const reconciliation = await this.findOne(id);
    const medications = this.getActiveMedications(reconciliation);

    let findings: any[] = interactions ?? [];
    if (!interactions) {
      // The interaction engine works on catalogue drug IDs; medications entered
      // without a drugId can't be screened here.
      const drugIds = [
        ...new Set(
          medications
            .map((medication) => medication.drugId)
            .filter((drugId): drugId is string => typeof drugId === 'string' && drugId.length > 0),
        ),
      ];
      const result = await this.drugInteractionService.checkInteractions(drugIds);
      findings = result.warnings;
    }

    await this.reconciliationRepository.update(id, {
      drugInteractionsChecked: true,
      drugInteractionFindings: findings,
    });

    // Send alert if interactions found
    if (findings && findings.length > 0) {
      await this.alertService.sendDrugInteractionAlert(reconciliation.patientId, findings);
    }

    return await this.findOne(id);
  }

  async checkDuplicateTherapy(id: string): Promise<MedicationReconciliation> {
    const reconciliation = await this.findOne(id);
    const medications = this.getActiveMedications(reconciliation);

    const findings = this.drugInteractionService.checkDuplicateTherapy(medications);

    await this.reconciliationRepository.update(id, {
      duplicateTherapyChecked: true,
      duplicateTherapyFindings: findings as any[],
    });

    if (findings.length > 0) {
      await this.alertService.sendDrugInteractionAlert(reconciliation.patientId, findings);
    }

    return await this.findOne(id);
  }

  async checkRenalDosing(
    id: string,
    renalInput?: { renalFunction?: number; renalFunctionMeasure?: RenalFunctionMeasure },
  ): Promise<MedicationReconciliation> {
    let reconciliation = await this.findOne(id);

    if (typeof renalInput?.renalFunction === 'number') {
      await this.reconciliationRepository.update(id, {
        renalFunction: renalInput.renalFunction,
        renalFunctionMeasure: renalInput.renalFunctionMeasure ?? RenalFunctionMeasure.EGFR,
      });
      reconciliation = await this.findOne(id);
    }

    const medications = this.getActiveMedications(reconciliation);

    const renalFunction = this.getRenalFunction(reconciliation);
    const findings: any[] = [];

    if (renalFunction !== null) {
      for (const medication of medications) {
        const threshold = this.getRenalDosingThreshold(medication);
        if (threshold !== null && renalFunction < threshold) {
          findings.push({
            type: 'RENAL_DOSING',
            medication: medication.name,
            renalFunction,
            renalFunctionMeasure: reconciliation.renalFunctionMeasure,
            threshold,
            description: `${medication.name} may require renal dose adjustment (renal function ${renalFunction} below threshold ${threshold})`,
          });
        }
      }
    }

    await this.reconciliationRepository.update(id, {
      renalDosingChecked: true,
      renalDosingFindings: findings,
    });

    if (findings.length > 0) {
      await this.alertService.sendDrugInteractionAlert(reconciliation.patientId, findings);
    }

    return await this.findOne(id);
  }

  async checkHepaticDosing(id: string): Promise<MedicationReconciliation> {
    const reconciliation = await this.findOne(id);
    const medications = this.getActiveMedications(reconciliation);

    const hepaticFunction = this.getHepaticFunction(reconciliation);
    const findings: any[] = [];

    if (hepaticFunction !== null) {
      for (const medication of medications) {
        const threshold = this.getHepaticDosingThreshold(medication);
        if (threshold !== null && hepaticFunction < threshold) {
          findings.push({
            type: 'HEPATIC_DOSING',
            medication: medication.name,
            hepaticFunction,
            threshold,
            description: `${medication.name} may require hepatic dose adjustment (hepatic function ${hepaticFunction} below threshold ${threshold})`,
          });
        }
      }
    }

    await this.reconciliationRepository.update(id, {
      hepaticDosingChecked: true,
      hepaticDosingFindings: findings,
    });

    if (findings.length > 0) {
      await this.alertService.sendDrugInteractionAlert(reconciliation.patientId, findings);
    }

    return await this.findOne(id);
  }

  async completePatientInterview(id: string): Promise<MedicationReconciliation> {
    await this.reconciliationRepository.update(id, {
      patientInterviewCompleted: true,
    });

    return await this.findOne(id);
  }

  async provideMedicationList(id: string): Promise<MedicationReconciliation> {
    await this.reconciliationRepository.update(id, {
      medicationListProvided: true,
    });

    return await this.findOne(id);
  }

  async completePatientEducation(id: string): Promise<MedicationReconciliation> {
    await this.reconciliationRepository.update(id, {
      patientEducationCompleted: true,
    });

    return await this.findOne(id);
  }

  private parseDate(value: string | undefined, field: string): Date | null {
    if (value === undefined || value === null || value === '') return null;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      throw new BadRequestException(`${field} must be a valid ISO-8601 date`);
    }
    return date;
  }

  private getActiveMedications(reconciliation: MedicationReconciliation): any[] {
    const current = reconciliation.currentMedications ?? [];
    const reconciled = reconciliation.reconciledMedications ?? [];
    const combined = [...current, ...reconciled];

    const seen = new Set<string>();
    return combined.filter((medication) => {
      if (!medication || !medication.name) {
        return false;
      }
      if (medication.active === false || medication.status === 'DISCONTINUED') {
        return false;
      }
      const key = medication.name.toLowerCase();
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    });
  }

  private getRenalFunction(reconciliation: MedicationReconciliation): number | null {
    const value = reconciliation.renalFunction;
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  }

  private getHepaticFunction(reconciliation: MedicationReconciliation): number | null {
    const value = reconciliation.hepaticFunction;
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  }

  private getRenalDosingThreshold(medication: any): number | null {
    const threshold = medication.renalThreshold ?? medication.minRenalFunction ?? null;
    return typeof threshold === 'number' ? threshold : null;
  }

  private getHepaticDosingThreshold(medication: any): number | null {
    const threshold = medication.hepaticThreshold ?? medication.minHepaticFunction ?? null;
    return typeof threshold === 'number' ? threshold : null;
  }

  private findDiscrepancies(homeMedications: any[], currentMedications: any[]): any[] {
    const discrepancies = [];

    // Check for medications in home list but not in current list
    homeMedications.forEach((homeMed) => {
      const currentMed = currentMedications.find(
        (curr) => curr.name.toLowerCase() === homeMed.name.toLowerCase(),
      );

      if (!currentMed) {
        discrepancies.push({
          type: 'MISSING_FROM_CURRENT',
          medication: homeMed,
          description: `${homeMed.name} is in home medications but not in current medications`,
        });
      } else {
        // Check for dosage differences
        if (homeMed.dosage !== currentMed.dosage) {
          discrepancies.push({
            type: 'DOSAGE_DIFFERENCE',
            medication: homeMed,
            currentMedication: currentMed,
            description: `Dosage difference for ${homeMed.name}: home ${homeMed.dosage} vs current ${currentMed.dosage}`,
          });
        }
      }
    });

    // Check for medications in current list but not in home list
    currentMedications.forEach((currentMed) => {
      const homeMed = homeMedications.find(
        (home) => home.name.toLowerCase() === currentMed.name.toLowerCase(),
      );

      if (!homeMed) {
        discrepancies.push({
          type: 'MISSING_FROM_HOME',
          medication: currentMed,
          description: `${currentMed.name} is in current medications but not in home medications`,
        });
      }
    });

    return discrepancies;
  }

  private createReconciledList(
    homeMedications: any[],
    currentMedications: any[],
    discrepancies: any[],
  ): any[] {
    const reconciled = [...currentMedications];

    discrepancies.forEach((discrepancy) => {
      if (discrepancy.type === 'MISSING_FROM_CURRENT') {
        reconciled.push({
          ...discrepancy.medication,
          source: 'HOME',
          requiresReview: true,
        });
      }
    });

    return reconciled;
  }
}
