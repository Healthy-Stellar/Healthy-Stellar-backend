import {
  IsString,
  IsEnum,
  IsOptional,
  IsBoolean,
  IsDateString,
  IsObject,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { ConsultationOutcome } from '../entities/consultation-note.entity';

/**
 * Clinical fields that a user is permitted to mutate on an existing
 * consultation note.
 *
 * Ownership/identity columns (id, tenantId, doctorId, appointmentId,
 * createdAt, updatedAt) are deliberately omitted so that the global
 * ValidationPipe whitelist strips them from the request body. This prevents
 * a caller from re-homing a note to another tenant, re-authoring a signed
 * clinical note, or re-pointing it at another patient's appointment.
 */
export class UpdateConsultationNoteDto {
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  symptoms?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  diagnosis?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  treatment?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  prescription?: string;

  @IsOptional()
  @IsEnum(ConsultationOutcome)
  outcome?: ConsultationOutcome;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  recommendations?: string;

  @IsOptional()
  @IsBoolean()
  followUpRequired?: boolean;

  @IsOptional()
  @IsDateString()
  followUpDate?: string;

  @IsOptional()
  @IsUUID()
  referredTo?: string;

  @IsOptional()
  @IsObject()
  vitals?: Record<string, number | string>;
}
