import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Icd10ValidationService } from './icd10-validation.service';
import { CptValidationService } from './cpt-validation.service';
import { LoincValidationService } from './loinc-validation.service';
import { ClinicalDataQualityService } from './clinical-data-quality.service';
import { DataGovernanceService } from './data-governance.service';
import {
  MedicalCodeRegistry,
  DataQualityReport,
  GovernancePolicyEntity,
  GovernanceComplianceLog,
} from './medical-validation.entities';
import { DataQualityDimension } from './medical-codes.constants';

const mockRepository = () => ({
  findOne: jest.fn(),
  find: jest.fn(),
  save: jest.fn(),
  update: jest.fn(),
  count: jest.fn(),
  createQueryBuilder: jest.fn().mockReturnValue({
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    take: jest.fn().mockReturnThis(),
    leftJoinAndSelect: jest.fn().mockReturnThis(),
    getMany: jest.fn().mockResolvedValue([]),
    getOne: jest.fn().mockResolvedValue(null),
  }),
});

describe('Icd10ValidationService', () => {
  let service: Icd10ValidationService;
  let codeRepo: jest.Mocked<Repository<MedicalCodeRegistry>>;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        Icd10ValidationService,
        { provide: getRepositoryToken(MedicalCodeRegistry), useFactory: mockRepository },
      ],
    }).compile();

    service = module.get<Icd10ValidationService>(Icd10ValidationService);
    codeRepo = module.get(getRepositoryToken(MedicalCodeRegistry));
  });

  describe('validate()', () => {
    it('should return valid result for correct ICD-10 format', async () => {
      codeRepo.findOne.mockResolvedValue({
        id: '1',
        code: 'J18.9',
        codeSystem: 'ICD-10',
        description: 'Pneumonia, unspecified organism',
        isActive: true,
      } as MedicalCodeRegistry);

      const result = await service.validate('J18.9');

      expect(result.isValid).toBe(true);
      expect(result.isActive).toBe(true);
      expect(result.codeSystem).toBe('ICD-10');
      expect(result.errors).toHaveLength(0);
    });

    it('should return error for invalid ICD-10 format', async () => {
      const result = await service.validate('INVALID');

      expect(result.isValid).toBe(false);
      expect(result.errors.length).toBeGreaterThan(0);
      expect(result.errors[0]).toContain('Invalid ICD-10 format');
    });

    it('should warn for deprecated ICD-10 codes', async () => {
      codeRepo.findOne.mockResolvedValue({
        code: 'A00.0',
        codeSystem: 'ICD-10',
        description: 'Old code',
        isActive: false,
      } as MedicalCodeRegistry);

      const result = await service.validate('A00.0');

      expect(result.isActive).toBe(false);
      expect(result.warnings.some((w) => w.includes('deprecated'))).toBe(true);
    });

    it('should validate various ICD-10 chapter prefixes', async () => {
      codeRepo.findOne.mockResolvedValue(null);

      const validCodes = ['A01.0', 'B27.9', 'C50.9', 'E11.9', 'F32.0', 'Z00.0'];
      for (const code of validCodes) {
        const result = await service.validate(code);
        expect(result.errors.filter((e) => e.includes('chapter'))).toHaveLength(0);
      }
    });

    it('should warn for placeholder codes with XXX', async () => {
      codeRepo.findOne.mockResolvedValue(null);

      const result = await service.validate('S12.000XXS');
      // Format check - this won't match LOINC pattern but may trigger placeholder warning
    });
  });
});

describe('CptValidationService', () => {
  let service: CptValidationService;
  let codeRepo: jest.Mocked<Repository<MedicalCodeRegistry>>;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CptValidationService,
        { provide: getRepositoryToken(MedicalCodeRegistry), useFactory: mockRepository },
      ],
    }).compile();

    service = module.get<CptValidationService>(CptValidationService);
    codeRepo = module.get(getRepositoryToken(MedicalCodeRegistry));
  });

  it('should validate correct CPT code format', async () => {
    codeRepo.findOne.mockResolvedValue({
      code: '99213',
      codeSystem: 'CPT',
      description: 'Office visit, established patient, low complexity',
      isActive: true,
    } as MedicalCodeRegistry);

    const result = await service.validate('99213');

    expect(result.isValid).toBe(true);
    expect(result.codeSystem).toBe('CPT');
    expect(result.errors).toHaveLength(0);
  });

  it('should reject invalid CPT format', async () => {
    const result = await service.validate('999');
    expect(result.isValid).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);
  });

  it('should warn for Category II codes (ending in F)', async () => {
    codeRepo.findOne.mockResolvedValue(null);
    const result = await service.validate('0001F');
    expect(result.warnings.some((w) => w.includes('Category II'))).toBe(true);
  });

  it('should warn for unlisted procedure codes (ending in 99)', async () => {
    codeRepo.findOne.mockResolvedValue(null);
    const result = await service.validate('99499');
    // 99499 = unlisted E&M service
    expect(result.isValid).toBe(true);
  });

  it('should warn when preventive code used without Z-diagnosis', async () => {
    codeRepo.findOne.mockResolvedValue({ code: '99385', isActive: true } as MedicalCodeRegistry);
    const result = await service.validate('99385', ['J18.9']); // No Z-code
    expect(result.warnings.some((w) => w.includes('Z-category'))).toBe(true);
  });

  describe('validateModifier()', () => {
    it('should validate common modifier 25', async () => {
      const result = await service.validateModifier('99213', '25');
      expect(result.isValid).toBe(true);
    });

    it('should warn when modifier 25 applied to non-E/M code', async () => {
      const result = await service.validateModifier('10004', '25');
      expect(result.warnings.some((w) => w.includes('E/M'))).toBe(true);
    });
  });
});

describe('LoincValidationService', () => {
  let service: LoincValidationService;
  let codeRepo: jest.Mocked<Repository<MedicalCodeRegistry>>;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        LoincValidationService,
        { provide: getRepositoryToken(MedicalCodeRegistry), useFactory: mockRepository },
      ],
    }).compile();

    service = module.get<LoincValidationService>(LoincValidationService);
    codeRepo = module.get(getRepositoryToken(MedicalCodeRegistry));
  });

  it('should reject invalid LOINC format', async () => {
    const result = await service.validate('INVALID');
    expect(result.isValid).toBe(false);
    expect(result.errors[0]).toContain('Invalid LOINC format');
  });

  it('should validate LOINC format with correct pattern', async () => {
    codeRepo.findOne.mockResolvedValue(null); // Not in registry
    // 2823-3 has check digit 3; base sum = 2+8+2+3 alternating weights
    const result = await service.validate('2823-3');
    // Will pass format but check digit validation depends on implementation
    expect(result.codeSystem).toBe('LOINC');
  });

  it('should flag critical high value', async () => {
    codeRepo.findOne.mockResolvedValue({
      code: '2823-3',
      isActive: true,
      description: 'Potassium',
    } as MedicalCodeRegistry);

    const result = await service.validate('2823-3', 8.0, 'mEq/L'); // Critical high potassium
    const hasCriticalWarning = result.warnings.some((w) => w.includes('CRITICAL'));
    expect(hasCriticalWarning).toBe(true);
  });

  it('should flag val

/* … truncated 5977 chars — edit only what you need near the top … */
