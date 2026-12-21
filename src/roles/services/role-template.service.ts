import { Injectable, Logger, NotFoundException, ConflictException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  IsArray,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { RoleTemplate, RoleTemplateCategory } from '../entities/role-template.entity';
import {
  MedicalRole,
  MedicalPermission,
  MedicalDepartment,
} from '../medical-roles.enum';

export class PermissionOverridesDto {
  @IsOptional()
  @IsArray()
  @IsEnum(MedicalPermission, { each: true })
  add?: MedicalPermission[];

  @IsOptional()
  @IsArray()
  @IsEnum(MedicalPermission, { each: true })
  remove?: MedicalPermission[];
}

export class InstantiateRoleDto {
  @IsUUID()
  @IsNotEmpty()
  templateId: string;

  @IsUUID()
  @IsNotEmpty()
  tenantId: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  roleName?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => PermissionOverridesDto)
  permissionOverrides?: PermissionOverridesDto;
}

export interface RoleTemplateResponse {
  id: string;
  name: string;
  description: string;
  category: RoleTemplateCategory;
  version: number;
  permissions: MedicalPermission[];
  departmentAccess: string[];
  isActive: boolean;
}

@Injectable()
export class RoleTemplateService {
  private readonly logger = new Logger(RoleTemplateService.name);

  /** Predefined library of common hospital job function templates */
  private readonly predefinedTemplates: Array<{
    name: string;
    description: string;
    category: RoleTemplateCategory;
    permissions: MedicalPermission[];
    departmentAccess: string[];
    metadata?: Record<string, any>;
  }> = [
    {
      name: 'Ward Nurse',
      description: 'Standard ward nursing staff — patient care, medication administration, and documentation within assigned department.',
      category: RoleTemplateCategory.CLINICAL,
      permissions: [
        MedicalPermission.READ_PATIENT_BASIC,
        MedicalPermission.READ_PATIENT_FULL,
        MedicalPermission.WRITE_PATIENT_DATA,
        MedicalPermission.READ_MEDICAL_RECORDS,
        MedicalPermission.WRITE_MEDICAL_RECORDS,
        MedicalPermission.READ_LAB_RESULTS,
        MedicalPermission.READ_PRESCRIPTIONS,
        MedicalPermission.ACCESS_OWN_DEPARTMENT,
      ],
      departmentAccess: [],
      metadata: { mappedRole: MedicalRole.NURSE },
    },
    {
      name: 'Attending Physician',
      description: 'Attending physician with full patient record access, prescription writing, and cross-department consultation rights.',
      category: RoleTemplateCategory.CLINICAL,
      permissions: [
        MedicalPermission.READ_PATIENT_BASIC,
        MedicalPermission.READ_PATIENT_FULL,
        MedicalPermission.WRITE_PATIENT_DATA,
        MedicalPermission.READ_MEDICAL_RECORDS,
        MedicalPermission.WRITE_MEDICAL_RECORDS,
        MedicalPermission.READ_LAB_RESULTS,
        MedicalPermission.READ_PRESCRIPTIONS,
        MedicalPermission.WRITE_PRESCRIPTIONS,
        MedicalPermission.ACCESS_OWN_DEPARTMENT,
        MedicalPermission.EMERGENCY_OVERRIDE,
        MedicalPermission.RESEARCH_EXPORT,
      ],
      departmentAccess: [],
      metadata: { mappedRole: MedicalRole.DOCTOR },
    },
    {
      name: 'Lab Technician',
      description: 'Laboratory staff — processes lab requests, records results, and views patient basics for specimen identification.',
      category: RoleTemplateCategory.LABORATORY,
      permissions: [
        MedicalPermission.READ_PATIENT_BASIC,
        MedicalPermission.READ_LAB_RESULTS,
        MedicalPermission.WRITE_LAB_RESULTS,
        MedicalPermission.ACCESS_OWN_DEPARTMENT,
      ],
      departmentAccess: [MedicalDepartment.LABORATORY],
      metadata: { mappedRole: MedicalRole.LAB_TECHNICIAN },
    },
    {
      name: 'Billing Clerk',
      description: 'Billing and coding staff — views patient demographics and encounter data for insurance claims; no clinical write access.',
      category: RoleTemplateCategory.ADMINISTRATIVE,
      permissions: [
        MedicalPermission.READ_PATIENT_BASIC,
        MedicalPermission.ACCESS_OWN_DEPARTMENT,
      ],
      departmentAccess: [],
      metadata: { mappedRole: null, isBillingOnly: true },
    },
    {
      name: 'Pharmacist',
      description: 'Pharmacy staff — processes prescriptions, dispenses medications, and reviews patient medication history.',
      category: RoleTemplateCategory.PHARMACY,
      permissions: [
        MedicalPermission.READ_PATIENT_BASIC,
        MedicalPermission.READ_PRESCRIPTIONS,
        MedicalPermission.WRITE_PRESCRIPTIONS,
        MedicalPermission.DISPENSE_MEDICATIONS,
        MedicalPermission.ACCESS_OWN_DEPARTMENT,
      ],
      departmentAccess: [MedicalDepartment.PHARMACY],
      metadata: { mappedRole: MedicalRole.PHARMACIST },
    },
    {
      name: 'Emergency Department Physician',
      description: 'ED physician with elevated emergency override, cross-department access, and full clinical authority.',
      category: RoleTemplateCategory.EMERGENCY,
      permissions: [
        MedicalPermission.READ_PATIENT_BASIC,
        MedicalPermission.READ_PATIENT_FULL,
        MedicalPermission.WRITE_PATIENT_DATA,
        MedicalPermission.READ_MEDICAL_RECORDS,
        MedicalPermission.WRITE_MEDICAL_RECORDS,
        MedicalPermission.READ_LAB_RESULTS,
        MedicalPermission.WRITE_LAB_RESULTS,
        MedicalPermission.READ_PRESCRIPTIONS,
        MedicalPermission.WRITE_PRESCRIPTIONS,
        MedicalPermission.ACCESS_ANY_DEPARTMENT,
        MedicalPermission.EMERGENCY_OVERRIDE,
      ],
      departmentAccess: [MedicalDepartment.EMERGENCY],
      metadata: { mappedRole: MedicalRole.DOCTOR, isEmergency: true },
    },
    {
      name: 'System Administrator',
      description: 'Full system access — user management, audit log review, system configuration, and all clinical data.',
      category: RoleTemplateCategory.ADMINISTRATIVE,
      permissions: [
        MedicalPermission.READ_PATIENT_BASIC,
        MedicalPermission.READ_PATIENT_FULL,
        MedicalPermission.WRITE_PATIENT_DATA,
        MedicalPermission.DELETE_PATIENT_DATA,
        MedicalPermission.READ_MEDICAL_RECORDS,
        MedicalPermission.WRITE_MEDICAL_RECORDS,
        MedicalPermission.READ_LAB_RESULTS,
        MedicalPermission.WRITE_LAB_RESULTS,
        MedicalPermission.READ_PRESCRIPTIONS,
        MedicalPermission.WRITE_PRESCRIPTIONS,
        MedicalPermission.ACCESS_ANY_DEPARTMENT,
        MedicalPermission.MANAGE_STAFF,
        MedicalPermission.VIEW_AUDIT_LOGS,
        MedicalPermission.MANAGE_SYSTEM,
        MedicalPermission.EMERGENCY_OVERRIDE,
        MedicalPermission.RESEARCH_EXPORT,
      ],
      departmentAccess: [],
      metadata: { mappedRole: MedicalRole.ADMIN },
    },
    {
      name: 'Radiologist',
      description: 'Radiology specialist — views imaging orders and patient data within radiology, writes imaging reports.',
      category: RoleTemplateCategory.CLINICAL,
      permissions: [
        MedicalPermission.READ_PATIENT_BASIC,
        MedicalPermission.READ_PATIENT_FULL,
        MedicalPermission.READ_MEDICAL_RECORDS,
        MedicalPermission.WRITE_MEDICAL_RECORDS,
        MedicalPermission.READ_LAB_RESULTS,
        MedicalPermission.ACCESS_OWN_DEPARTMENT,
      ],
      departmentAccess: [MedicalDepartment.RADIOLOGY],
      metadata: { mappedRole: MedicalRole.DOCTOR, specialty: 'RADIOLOGIST' },
    },
  ];

  constructor(
    @InjectRepository(RoleTemplate)
    private readonly templateRepo: Repository<RoleTemplate>,
  ) {}

  // ── Seed templates on first use ────────────────────────────────────────────

  async seedTemplates(): Promise<void> {
    const count = await this.templateRepo.count();
    if (count === 0) {
      this.logger.log('Seeding predefined role templates…');
      for (const tpl of this.predefinedTemplates) {
        const existing = await this.templateRepo.findOne({
          where: { name: tpl.name, version: 1 },
        });
        if (!existing) {
          await this.templateRepo.save(
            this.templateRepo.create({ ...tpl, version: 1 }),
          );
        }
      }
      this.logger.log(`Seeded ${this.predefinedTemplates.length} role templates.`);
    }
  }

  // ── List templates ─────────────────────────────────────────────────────────

  async listTemplates(category?: RoleTemplateCategory): Promise<RoleTemplateResponse[]> {
    const whe

/* … truncated 4751 chars — edit only what you need near the top … */
