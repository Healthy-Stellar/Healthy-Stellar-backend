import {
  IsString,
  IsEnum,
  IsOptional,
  IsBoolean,
  IsDateString,
  IsObject,
  IsUUID,
  IsNotEmpty,
  MaxLength,
} from 'class-validator';
import { ConsultationOutcome } from '../entities/consultation-note.entity';

export class CreateConsultationNoteDto {
  @IsUUID()
  @IsNotEmpty()
  appointmentId: string;

  // The note's author is derived from the authenticated caller in
  // ConsultationService.create(). A physician's value is ignored; only an
  // admin may author on another doctor's behalf by supplying it (audited).
  @IsOptional()
  @IsUUID()
  doctorId?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  symptoms: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  diagnosis: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  treatment?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  prescription?: string;

  @IsEnum(ConsultationOutcome)
  outcome: ConsultationOutcome;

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
