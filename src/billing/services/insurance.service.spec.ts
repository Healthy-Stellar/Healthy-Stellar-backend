import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { NotFoundException } from '@nestjs/common';

import { InsuranceService } from './insurance.service';
import { Insurance, InsuranceVerification } from '../entities';

describe('InsuranceService', () => {
  let service: InsuranceService;
  let insuranceRepository: any;
  let verificationRepository: any;

  const tenantId = 'tenant-1';

  beforeEach(async () => {
    insuranceRepository = {
      create: jest.fn((data) => data),
      save: jest.fn((entity) => Promise.resolve({ id: 'ins-1', ...entity })),
      findOne: jest.fn(),
      find: jest.fn(),
      remove: jest.fn(),
    };

    verificationRepository = {
      create: jest.fn((data) => data),
      save: jest.fn((entity) => Promise.resolve({ id: 'ver-1', ...entity })),
      find: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        InsuranceService,
        {
          provide: getRepositoryToken(Insurance),
          useValue: insuranceRepository,
        },
        {
          provide: getRepositoryToken(InsuranceVerification),
          useValue: verificationRepository,
        },
      ],
    }).compile();

    service = module.get<InsuranceService>(InsuranceService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('createInsurance', () => {
    it('creates and saves insurance scoped to tenant', async () => {
      const dto = {
        tenantId,
        patientId: 'patient-1',
        providerName: 'Acme Health',
        policyNumber: 'POL-123',
      };

      const result = await service.createInsurance(dto);

      expect(insuranceRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({ tenantId, patientId: 'patient-1' }),
      );
      expect(insuranceRepository.save).toHaveBeenCalled();
      expect(result).toEqual(expect.objectContaining({ tenantId }));
    });
  });

  describe('getInsuranceById', () => {
    it('returns insurance scoped by tenantId', async () => {
      const insurance = { id: 'ins-1', tenantId };
      insuranceRepository.findOne.mockResolvedValue(insurance);

      const result = await service.getInsuranceById(tenantId, 'ins-1');

      expect(insuranceRepository.findOne).toHaveBeenCalledWith({
        where: { id: 'ins-1', tenantId },
      });
      expect(result).toEqual(insurance);
    });

    it('throws NotFoundException when not found', async () => {
      insuranceRepository.findOne.mockResolvedValue(null);

      await expect(
        service.getInsuranceById(tenantId, 'missing'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('getInsuranceByPatient', () => {
    it('finds insurance by tenantId and patientId', async () => {
      const list = [{ id: 'ins-1', tenantId, patientId: 'patient-1' }];
      insuranceRepository.find.mockResolvedValue(list);

      const result = await service.getInsuranceByPatient(tenantId, 'patient-1');

      expect(insuranceRepository.find).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { tenantId, patientId: 'patient-1' },
        }),
      );
      expect(result).toEqual(list);
    });
  });

  describe('updateInsurance', () => {
    it('updates insurance scoped by tenantId', async () => {
      const insurance = { id: 'ins-1', tenantId, providerName: 'Old' };
      insuranceRepository.findOne.mockResolvedValue(insurance);

      const result = await service.updateInsurance(tenantId, 'ins-1', {
        providerName: 'New',
      });

      expect(insuranceRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({ providerName: 'New', tenantId }),
      );
      expect(result.providerName).toBe('New');
    });
  });

  describe('deleteInsurance', () => {
    it('removes insurance scoped by tenantId', async () => {
      const insurance = { id: 'ins-1', tenantId };
      insuranceRepository.findOne.mockResolvedValue(insurance);

      await service.deleteInsurance(tenantId, 'ins-1');

      expect(insuranceRepository.remove).toHaveBeenCalledWith(insurance);
    });
  });

  describe('verifyInsurance', () => {
    it('creates a verification scoped by tenantId', async () => {
      insuranceRepository.findOne.mockResolvedValue({ id: 'ins-1', tenantId });

      const result = await service.verifyInsurance({
        tenantId,
        insuranceId: 'ins-1',
        verifiedBy: 'user-1',
        status: 'verified',
      });

      expect(verificationRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({ tenantId, insuranceId: 'ins-1' }),
      );
      expect(verificationRepository.save).toHaveBeenCalled();
      expect(result).toEqual(expect.objectContaining({ tenantId }));
    });
  });

  describe('getVerifications', () => {
    it('finds verifications scoped by tenantId', async () => {
      const list = [{ id: 'ver-1', tenantId, insuranceId: 'ins-1' }];
      verificationRepository.find.mockResolvedValue(list);

      const result = await service.getVerifications(tenantId, 'ins-1');

      expect(verificationRepository.find).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { tenantId, insuranceId: 'ins-1' },
        }),
      );
      expect(result).toEqual(list);
    });
  });
});
