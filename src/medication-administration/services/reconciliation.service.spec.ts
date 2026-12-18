import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { BadRequestException } from '@nestjs/common';
import { ReconciliationService } from './reconciliation.service';
import { AlertService } from './alert.service';
import {
  MedicationReconciliation,
  ReconciliationStatus,
  ReconciliationType,
  RenalFunctionMeasure,
} from '../entities/medication-reconciliation.entity';
import { DrugInteractionService } from '../../pharmacy/services/drug-interaction.service';
import { SafetyAlertService } from '../../pharmacy/services/safety-alert.service';

const makeReconciliation = (
  overrides: Partial<MedicationReconciliation> = {},
): MedicationReconciliation =>
  ({
    id: 'rec-1',
    tenantId: 'tenant-a',
    patientId: 'patient-1',
    reconciliationType: ReconciliationType.ADMISSION,
    status: ReconciliationStatus.IN_PROGRESS,
    currentMedications: [],
    reconciledMedications: [],
    patientAllergies: null,
    renalFunction: null,
    renalFunctionMeasure: null,
    hepaticFunction: null,
    ...overrides,
  }) as MedicationReconciliation;

describe('ReconciliationService', () => {
  let service: ReconciliationService;
  let stored: MedicationReconciliation;

  const repo = {
    create: jest.fn((d) => d),
    save: jest.fn(async (d) => d),
    findOne: jest.fn(async () => stored),
    update: jest.fn(async (_id: string, changes: Partial<MedicationReconciliation>) => {
      stored = { ...stored, ...changes } as MedicationReconciliation;
    }),
    createQueryBuilder: jest.fn(),
  };
  const alertService = {
    sendDrugInteractionAlert: jest.fn(async () => undefined),
    sendReconciliationAlert: jest.fn(async () => undefined),
  };
  const drugInteractionService = {
    checkInteractions: jest.fn(),
  } as any;

  beforeEach(async () => {
    jest.clearAllMocks();
    stored = makeReconciliation();

    // Real screening logic; the async interaction engine is mocked.
    const realInteractions = new DrugInteractionService({} as any, {} as any, {} as any);
    drugInteractionService.checkDuplicateTherapy =
      realInteractions.checkDuplicateTherapy.bind(realInteractions);
    const safetyAlertService = new SafetyAlertService({} as any, {} as any, realInteractions);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ReconciliationService,
        { provide: getRepositoryToken(MedicationReconciliation), useValue: repo },
        { provide: AlertService, useValue: alertService },
        { provide: DrugInteractionService, useValue: drugInteractionService },
        { provide: SafetyAlertService, useValue: safetyAlertService },
      ],
    }).compile();

    service = module.get(ReconciliationService);
  });

  describe('create', () => {
    it('stamps the caller tenant on the reconciliation', async () => {
      await service.create(
        {
          patientId: 'patient-1',
          reconciliationType: ReconciliationType.ADMISSION,
          initiatedBy: 'nurse-1',
          initiatedByName: 'N',
          initiatedByRole: 'nurse',
        },
        'tenant-a',
      );
      expect(repo.create).toHaveBeenCalledWith(expect.objectContaining({ tenantId: 'tenant-a' }));
    });
  });

  describe('checkAllergies', () => {
    it('raises an allergy alert for a penicillin-allergic patient prescribed amoxicillin', async () => {
      stored = makeReconciliation({
        patientAllergies: ['penicillin'],
        currentMedications: [{ name: 'Amoxicillin 500mg', dosage: '500mg TID' }],
      });

      const result = await service.checkAllergies('rec-1');

      expect(result.allergiesReviewed).toBe(true);
      expect(result.allergyFindings).toHaveLength(1);
      expect(result.allergyFindings[0]).toMatchObject({
        type: 'ALLERGY',
        severity: 'critical',
        allergen: 'penicillin',
        medication: 'Amoxicillin 500mg',
      });
      expect(alertService.sendDrugInteractionAlert).toHaveBeenCalledWith(
        'patient-1',
        result.allergyFindings,
      );
    });

    it('records allergies supplied with the request before screening', async () => {
      stored = makeReconciliation({ currentMedications: [{ name: 'Ampicillin' }] });

      const result = await service.checkAllergies('rec-1', ['PCN']);

      expect(result.patientAllergies).toEqual(['PCN']);
      expect(result.allergyFindings).toHaveLength(1);
    });

    it('accepts an empty list (NKDA) and raises nothing', async () => {
      stored = makeReconciliation({ currentMedications: [{ name: 'Amoxicillin' }] });

      const result = await service.checkAllergies('rec-1', []);

      expect(result.allergiesReviewed).toBe(true);
      expect(result.allergyFindings).toEqual([]);
      expect(alertService.sendDrugInteractionAlert).not.toHaveBeenCalled();
    });

    it('refuses to screen when allergies were never recorded', async () => {
      stored = makeReconciliation({ currentMedications: [{ name: 'Amoxicillin' }] });

      await expect(service.checkAllergies('rec-1')).rejects.toThrow(BadRequestException);
      expect(repo.update).not.toHaveBeenCalled();
    });

    it('ignores discontinued medications', async () => {
      stored = makeReconciliation({
        patientAllergies: ['penicillin'],
        currentMedications: [{ name: 'Amoxicillin', status: 'DISCONTINUED' }],
      });

      const result = await service.checkAllergies('rec-1');
      expect(result.allergyFindings).toEqual([]);
    });
  });

  describe('checkDuplicateTherapy', () => {
    it('stores therapeutic-class overlaps and alerts', async () => {
      stored = makeReconciliation({
        currentMedications: [{ name: 'Lisinopril' }, { name: 'Ramipril' }],
      });

      const result = await service.checkDuplicateTherapy('rec-1');

      expect(result.duplicateTherapyChecked).toBe(true);
      expect(result.duplicateTherapyFindings).toEqual([
        expect.objectContaining({ therapeuticClass: 'ace-inhibitors' }),
      ]);
      expect(alertService.sendDrugInteractionAlert).toHaveBeenCalled();
    });
  });

  describe('checkDrugInteractions', () => {
    it('screens the catalogue drug IDs and stores the warnings', async () => {
      stored = makeReconciliation({
        currentMedications: [
          { name: 'Warfarin', drugId: 'd-1' },
          { name: 'Aspirin', drugId: 'd-2' },
          { name: 'Home remedy' },
        ],
      });
      const warning = { drug1Id: 'd-1', drug2Id: 'd-2', severity: 'major' };
      drugInteractionService.checkInteractions.mockResolvedValue({
        hasInteractions: true,
        warnings: [warning],
        highestSeverity: 'major',
      });

      const result = await service.checkDrugInteractions('rec-1');

      expect(drugInteractionService.checkInteractions).toHaveBeenCalledWith(['d-1', 'd-2']);
      expect(result.drugInteractionFindings).toEqual([warning]);
    });
  });

  describe('checkRenalDosing', () => {
    it('uses the stored renal function', async () => {
      stored = makeReconciliation({
        renalFunction: 25,
        renalFunctionMeasure: RenalFunctionMeasure.CRCL,
        currentMedications: [{ name: 'Metformin', renalThreshold: 30 }, { name: 'Atorvastatin' }],
      });

      const result = await service.checkRenalDosing('rec-1');

      expect(result.renalDosingFindings).toEqual([
        expect.objectContaining({
          type: 'RENAL_DOSING',
          medication: 'Metformin',
          renalFunction: 25,
          renalFunctionMeasure: 'crcl',
          threshold: 30,
        }),
      ]);
    });

    it('records a supplied value (eGFR by default) before screening', async () => {
      stored = makeReconciliation({
        currentMedications: [{ name: 'Enoxaparin', renalThreshold: 30 }],
      });

      const result = await service.checkRenalDosing('rec-1', { renalFunction: 20 });

      expect(result.renalFunction).toBe(20);
      expect(result.renalFunctionMeasure).toBe(RenalFunctionMeasure.EGFR);
      expect(result.renalDosingFindings).toHaveLength(1);
    });

    it('raises nothing when renal function is unknown', async () => {
      stored = makeReconciliation({
        currentMedications: [{ name: 'Metformin', renalThreshold: 30 }],
      });

      const result = await service.checkRenalDosing('rec-1');
      expect(result.renalDosingChecked).toBe(true);
      expect(result.renalDosingFindings).toEqual([]);
    });
  });

  describe('getReconciliationStats', () => {
    const stubStats = (opts: {
      status?: Array<{ status: string; count: string }>;
      type?: Array<{ type: string; count: string }>;
      totals?: Record<string, string | null>;
    }) => {
      const scoped: any = {
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
      };
      const clones: any[] = [];
      scoped.clone = jest.fn(() => {
        const n = clones.length;
        const q: any = {
          select: jest.fn().mockReturnThis(),
          addSelect: jest.fn().mockReturnThis(),
          groupBy: jest.fn().mockReturnThis(),
          getRawMany: jest.fn(async () => (n === 0 ? (opts.status ?? []) : (opts.type ?? []))),
          getRawOne: jest.fn(async () => opts.totals ?? { total: '0' }),
        };
        clones.push(q);
        return q;
      });
      repo.createQueryBuilder.mockReturnValue(scoped);
      return scoped;
    };

    it('aggregates counts for the caller tenant only', async () => {
      const scoped = stubStats({
        status: [
          { status: 'completed', count: '3' },
          { status: 'requires_review', count: '1' },
        ],
        type: [
          { type: 'admission', count: '2' },
          { type: 'discharge', count: '2' },
        ],
        totals: {
          total: '4',
          allergiesReviewed: '4',
          drugInteractionsChecked: '3',
          duplicateTherapyChecked: '2',
          renalDosingChecked: '1',
          hepaticDosingChecked: '0',
          averageCompletionMinutes: '42.25',
        },
      });

      const stats = await service.getReconciliationStats('tenant-a');

      expect(scoped.where).toHaveBeenCalledWith('r.tenantId = :tenantId', { tenantId: 'tenant-a' });
      expect(stats).toEqual({
        period: { startDate: null, endDate: null },
        total: 4,
        byStatus: { pending: 0, in_progress: 0, completed: 3, requires_review: 1 },
        byType: { admission: 2, transfer: 0, discharge: 2, procedure: 0 },
        completionRate: 75,
        safetyChecks: {
          allergiesReviewed: 4,
          drugInteractionsChecked: 3,
          duplicateTherapyChecked: 2,
          renalDosingChecked: 1,
          hepaticDosingChecked: 0,
        },
        averageCompletionMinutes: 42.3,
      });
    });

    it('applies the date range', async () => {
      const scoped = stubStats({});

      const stats = await service.getReconciliationStats(
        'tenant-a',
        '2026-01-01T00:00:00.000Z',
        '2026-01-31T23:59:59.000Z',
      );

      expect(scoped.andWhere).toHaveBeenCalledWith('r.createdAt >= :start', {
        start: new Date('2026-01-01T00:00:00.000Z'),
      });
      expect(scoped.andWhere).toHaveBeenCalledWith('r.createdAt <= :end', {
        end: new Date('2026-01-31T23:59:59.000Z'),
      });
      expect(stats.total).toBe(0);
      expect(stats.completionRate).toBe(0);
      expect(stats.averageCompletionMinutes).toBeNull();
    });

    it('rejects a missing tenant, bad dates and inverted ranges', async () => {
      stubStats({});
      await expect(service.getReconciliationStats('')).rejects.toThrow(BadRequestException);
      await expect(service.getReconciliationStats('tenant-a', 'not-a-date')).rejects.toThrow(
        BadRequestException,
      );
      await expect(
        service.getReconciliationStats('tenant-a', '2026-02-01', '2026-01-01'),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('performReconciliation', () => {
    it('returns 400 (not 500) when medication lists are missing', async () => {
      stored = makeReconciliation({ homeMedications: null, currentMedications: null });
      await expect(service.performReconciliation('rec-1', 'ph-1', 'Ph')).rejects.toThrow(
        BadRequestException,
      );
    });
  });
});
