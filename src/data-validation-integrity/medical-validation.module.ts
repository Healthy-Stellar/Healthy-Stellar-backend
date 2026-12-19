import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { MedicalValidationController } from './medical-validation.controller';
import { MedicalValidationService } from './medical-validation.service';
import { Icd10ValidationService } from './icd10-validation.service';
import { CptValidationService } from './cpt-validation.service';
import { LoincValidationService } from './loinc-validation.service';
import { ClinicalDataQualityService } from './clinical-data-quality.service';
import { ClinicalDecisionSupportService } from './clinical-decision-support.service';
import { ReferenceDataService } from './reference-data.service';
import { DataGovernanceService } from './data-governance.service';
import { MedicalMonitoringService } from './medical-monitoring.service';
import { TenantFieldValidationService } from './services/tenant-field-validation.service';
import { TenantFieldValidationRule } from './entities/tenant-field-validation-rule.entity';
import {
  MedicalValidation,
  ValidationRule,
  ValidationResult,
  ClinicalDataQuality,
  ClinicalDecisionSupport,
  ReferenceData,
  DataGovernance,
} from './medical-validation.entities';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      MedicalValidation,
      ValidationRule,
      ValidationResult,
      ClinicalDataQuality,
      ClinicalDecisionSupport,
      ReferenceData,
      DataGovernance,
      TenantFieldValidationRule,
    ]),
  ],
  controllers: [MedicalValidationController],
  providers: [
    MedicalValidationService,
    Icd10ValidationService,
    CptValidationService,
    LoincValidationService,
    ClinicalDataQualityService,
    ClinicalDecisionSupportService,
    ReferenceDataService,
    DataGovernanceService,
    MedicalMonitoringService,
    TenantFieldValidationService,
  ],
  exports: [
    MedicalValidationService,
    Icd10ValidationService,
    CptValidationService,
    LoincValidationService,
    ClinicalDataQualityService,
    ClinicalDecisionSupportService,
    ReferenceDataService,
    DataGovernanceService,
    MedicalMonitoringService,
    TenantFieldValidationService,
  ],
})
export class MedicalValidationModule {}
