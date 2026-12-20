import {
  IsUUID,
  IsString,
  IsEnum,
  IsOptional,
  IsArray,
  IsBoolean,
  IsNumber,
  Min,
  Max,
} from 'class-validator';
import {
  ReconciliationType,
  RenalFunctionMeasure,
} from '../entities/medication-reconciliation.entity';

/** Body for POST /medication-reconciliation/:id/check-allergies */
export class CheckAllergiesDto {
  /**
   * Allergies to record before screening. Omit to screen against the
   * allergies already on the reconciliation; send [] for NKDA.
   */
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  allergies?: string[];
}

/** Body for POST /medication-reconciliation/:id/check-renal-dosing */
export class CheckRenalDosingDto {
  /** Renal function to record before screening (eGFR or CrCl). */
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(300)
  renalFunction?: number;

  @IsOptional()
  @IsEnum(RenalFunctionMeasure)
  renalFunctionMeasure?: RenalFunctionMeasure;
}

export class CreateReconciliationDto {
  @IsUUID()
  patientId: string;

  @IsEnum(ReconciliationType)
  reconciliationType: ReconciliationType;

  @IsUUID()
  initiatedBy: string;

  @IsString()
  initiatedByName: string;

  @IsString()
  initiatedByRole: string;

  @IsOptional()
  @IsUUID()
  pharmacistId?: string;

  @IsOptional()
  @IsString()
  pharmacistName?: string;

  @IsOptional()
  @IsUUID()
  physicianId?: string;

  @IsOptional()
  @IsString()
  physicianName?: string;

  @IsOptional()
  @IsArray()
  homeMedications?: any[];

  @IsOptional()
  @IsArray()
  currentMedications?: any[];

  @IsOptional()
  @IsString()
  reconciliationNotes?: string;

  @IsOptional()
  @IsBoolean()
  patientInterviewCompleted?: boolean;

  @IsOptional()
  @IsBoolean()
  familyInterviewCompleted?: boolean;

  @IsOptional()
  @IsBoolean()
  pharmacyContacted?: boolean;

  @IsOptional()
  @IsBoolean()
  primaryCareContacted?: boolean;

  /** Documented drug allergies; [] = no known drug allergies. */
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  patientAllergies?: string[];

  /** eGFR (mL/min/1.73m²) or CrCl (mL/min), per renalFunctionMeasure. */
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(300)
  renalFunction?: number;

  @IsOptional()
  @IsEnum(RenalFunctionMeasure)
  renalFunctionMeasure?: RenalFunctionMeasure;

  /** Hepatic function as a percentage of normal. */
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  hepaticFunction?: number;
}
