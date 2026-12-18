import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
  ValueTransformer,
} from 'typeorm';
import { BaseAuditEntity } from '../../common/entities/base-audit.entity';

/** Postgres returns numeric columns as strings; expose them as numbers. */
const numericTransformer: ValueTransformer = {
  to: (value?: number | null) => value,
  from: (value?: string | number | null) =>
    value === null || value === undefined ? null : Number(value),
};

/** How the stored renal function value was measured. */
export enum RenalFunctionMeasure {
  /** Estimated GFR, mL/min/1.73m² */
  EGFR = 'egfr',
  /** Creatinine clearance (Cockcroft-Gault), mL/min */
  CRCL = 'crcl',
}

export enum ReconciliationType {
  ADMISSION = 'admission',
  TRANSFER = 'transfer',
  DISCHARGE = 'discharge',
  PROCEDURE = 'procedure',
}

export enum ReconciliationStatus {
  PENDING = 'pending',
  IN_PROGRESS = 'in_progress',
  COMPLETED = 'completed',
  REQUIRES_REVIEW = 'requires_review',
}

export enum MedicationAction {
  CONTINUE = 'continue',
  DISCONTINUE = 'discontinue',
  MODIFY = 'modify',
  ADD = 'add',
  HOLD = 'hold',
}

@Entity('medication_reconciliations')
@Index(['patientId', 'reconciliationType'])
@Index(['status', 'createdAt'])
@Index(['pharmacistId'])
export class MedicationReconciliation extends BaseAuditEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  /** Owning tenant (organization). Rows with NULL tenant are legacy and excluded from tenant-scoped stats. */
  @Column({ name: 'tenant_id', type: 'varchar', nullable: true })
  @Index('IDX_medication_reconciliations_tenant_id')
  tenantId: string | null;

  @Column({ name: 'patient_id', type: 'uuid' })
  @Index()
  patientId: string;

  @Column({
    name: 'reconciliation_type',
    type: 'enum',
    enum: ReconciliationType,
  })
  @Index()
  reconciliationType: ReconciliationType;

  @Column({
    name: 'status',
    type: 'enum',
    enum: ReconciliationStatus,
    default: ReconciliationStatus.PENDING,
  })
  @Index()
  status: ReconciliationStatus;

  @Column({ name: 'initiated_by', type: 'uuid' })
  initiatedBy: string;

  @Column({ name: 'initiated_by_name', length: 255 })
  initiatedByName: string;

  @Column({ name: 'initiated_by_role', length: 100 })
  initiatedByRole: string;

  @Column({ name: 'pharmacist_id', type: 'uuid', nullable: true })
  @Index()
  pharmacistId: string;

  @Column({ name: 'pharmacist_name', length: 255, nullable: true })
  pharmacistName: string;

  @Column({ name: 'physician_id', type: 'uuid', nullable: true })
  physicianId: string;

  @Column({ name: 'physician_name', length: 255, nullable: true })
  physicianName: string;

  @Column({ name: 'home_medications', type: 'json', nullable: true })
  homeMedications: any[];

  @Column({ name: 'current_medications', type: 'json', nullable: true })
  currentMedications: any[];

  @Column({ name: 'reconciled_medications', type: 'json', nullable: true })
  reconciledMedications: any[];

  @Column({ name: 'discrepancies_found', type: 'json', nullable: true })
  discrepanciesFound: any[];

  @Column({ name: 'actions_taken', type: 'json', nullable: true })
  actionsTaken: any[];

  @Column({ name: 'allergies_reviewed', type: 'boolean', default: false })
  allergiesReviewed: boolean;

  @Column({ name: 'drug_interactions_checked', type: 'boolean', default: false })
  drugInteractionsChecked: boolean;

  @Column({ name: 'duplicate_therapy_checked', type: 'boolean', default: false })
  duplicateTherapyChecked: boolean;

  @Column({ name: 'renal_dosing_checked', type: 'boolean', default: false })
  renalDosingChecked: boolean;

  @Column({ name: 'hepatic_dosing_checked', type: 'boolean', default: false })
  hepaticDosingChecked: boolean;

  /**
   * Allergies documented during reconciliation. NULL = not yet recorded;
   * an empty array = no known drug allergies (NKDA).
   */
  @Column({ name: 'patient_allergies', type: 'json', nullable: true })
  patientAllergies: string[] | null;

  @Column({ name: 'allergy_findings', type: 'json', nullable: true })
  allergyFindings: any[] | null;

  @Column({ name: 'drug_interaction_findings', type: 'json', nullable: true })
  drugInteractionFindings: any[] | null;

  @Column({ name: 'duplicate_therapy_findings', type: 'json', nullable: true })
  duplicateTherapyFindings: any[] | null;

  @Column({ name: 'renal_dosing_findings', type: 'json', nullable: true })
  renalDosingFindings: any[] | null;

  @Column({ name: 'hepatic_dosing_findings', type: 'json', nullable: true })
  hepaticDosingFindings: any[] | null;

  /** Renal function (eGFR in mL/min/1.73m² or CrCl in mL/min, see renalFunctionMeasure). */
  @Column({
    name: 'renal_function',
    type: 'decimal',
    precision: 6,
    scale: 2,
    nullable: true,
    transformer: numericTransformer,
  })
  renalFunction: number | null;

  @Column({
    name: 'renal_function_measure',
    type: 'varchar',
    length: 10,
    nullable: true,
  })
  renalFunctionMeasure: RenalFunctionMeasure | null;

  /**
   * Hepatic function as a percentage of normal (lower = more impaired),
   * compared against each medication's `hepaticThreshold`.
   */
  @Column({
    name: 'hepatic_function',
    type: 'decimal',
    precision: 6,
    scale: 2,
    nullable: true,
    transformer: numericTransformer,
  })
  hepaticFunction: number | null;

  @Column({ name: 'reconciliation_notes', type: 'text', nullable: true })
  reconciliationNotes: string;

  @Column({ name: 'patient_interview_completed', type: 'boolean', default: false })
  patientInterviewCompleted: boolean;

  @Column({ name: 'family_interview_completed', type: 'boolean', default: false })
  familyInterviewCompleted: boolean;

  @Column({ name: 'pharmacy_contacted', type: 'boolean', default: false })
  pharmacyContacted: boolean;

  @Column({ name: 'primary_care_contacted', type: 'boolean', default: false })
  primaryCareContacted: boolean;

  @Column({ name: 'medication_list_provided', type: 'boolean', default: false })
  medicationListProvided: boolean;

  @Column({ name: 'patient_education_completed', type: 'boolean', default: false })
  patientEducationCompleted: boolean;

  @Column({ name: 'completed_at', type: 'timestamp', nullable: true })
  completedAt: Date;

  @Column({ name: 'completed_by', type: 'uuid', nullable: true })
  completedBy: string;

  @Column({ name: 'review_required_reason', type: 'text', nullable: true })
  reviewRequiredReason: string;

  @Column({ name: 'reviewed_by', type: 'uuid', nullable: true })
  reviewedBy: string;

  @Column({ name: 'reviewed_at', type: 'timestamp', nullable: true })
  reviewedAt: Date;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}
