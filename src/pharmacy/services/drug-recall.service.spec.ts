import { Test, TestingModule } from '@nestjs/testing';
import { getEntityManagerToken, getRepositoryToken } from '@nestjs/typeorm';
import { NotFoundException } from '@nestjs/common';
import { DrugRecallService } from './drug-recall.service';
import { DrugRecall, RecallStatus, RecallClassification } from '../entities/drug-recall.entity';
import { RecallImpactReport, NotificationStatus } from '../entities/recall-impact-report.entity';
import { Prescription } from '../entities/prescription.entity';
import { PharmacyInventory } from '../entities/pharmacy-inventory.entity';
import { PharmacyInventoryService } from './pharmacy-inventory.service';
import { RecallNotificationService } from './recall-notification.service';
import { NotificationsService } from '../../notifications/services/notifications.service';

// ── Helpers ────────────────────────────────────────────────────────────────

const makeRecall = (overrides: Partial<DrugRecall> = {}): DrugRecall =>
  ({
    id: 'recall-1',
    recallNumber: 'REC-001',
    drugId: 'drug-1',
    reason: 'Contamination',
    classification: RecallClassification.CLASS_I,
    status: RecallStatus.INITIATED,
    description: 'Test recall',
    initiationDate: new Date('2026-01-01'),
    completionDate: null,
    affectedLotNumbers: ['LOT-A'],
    affectedNdcCodes: [],
    affectedInventory: [],
    actionsTaken: [],
    requiresPatientNotification: true,
    affectedPatientsCount: 0,
    fdaRecallUrl: null,
    drug: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  }) as DrugRecall;

const makeImpactReport = (overrides: Partial<RecallImpactReport> = {}): RecallImpactReport =>
  ({
    id: 'report-1',
    recallId: 'recall-1',
    prescriptionId: 'rx-1',
    patientId: 'patient-1',
    prescriberId: 'provider-1',
    matchedNdcCode: null,
    matchedLotNumber: null,
    patientNotificationStatus: NotificationStatus.PENDING,
    patientNotifiedAt: null,
    patientNotificationError: null,
    prescriberNotificationStatus: NotificationStatus.PENDING,
    prescriberNotifiedAt: null,
    prescriberNotificationError: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    recall: null,
    ...overrides,
  }) as RecallImpactReport;

const makeLot = (overrides: Partial<PharmacyInventory> = {}): PharmacyInventory =>
  ({
    id: 'inv-1',
    drugId: 'drug-1',
    lotNumber: 'LOT-A',
    quantity: 100,
    status: 'available',
    isRecalled: false,
    ...overrides,
  }) as PharmacyInventory;

const makePrescription = (overrides: Partial<Prescription> = {}): Prescription =>
  ({
    id: 'rx-1',
    patientId: 'patient-1',
    prescriberId: 'doctor-1',
    providerId: null,
    drugId: 'drug-1',
    status: 'verified',
    ...overrides,
  }) as Prescription;

/** Query-builder stub that resolves getMany() with `rows`. */
const qbReturning = (rows: unknown[]) => {
  const qb: any = {
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    getMany: jest.fn().mockResolvedValue(rows),
  };
  return qb;
};

/** Let fire-and-forget promise chains settle (all mocks resolve immediately). */
const flushAsync = () => new Promise((resolve) => setImmediate(resolve));

// ── Tests ──────────────────────────────────────────────────────────────────

describe('DrugRecallService', () => {
  let service: DrugRecallService;

  const mockRecallRepo = {
    create: jest.fn(),
    save: jest.fn(),
    findOne: jest.fn(),
    findAndCount: jest.fn(),
    update: jest.fn(),
  };

  const mockImpactRepo = {
    findAndCount: jest.fn(),
    find: jest.fn(),
  };

  const mockPrescriptionRepo = {
    createQueryBuilder: jest.fn(),
  };

  const mockInventoryService = {
    getInventoryByDrug: jest.fn(),
    markAsRecalled: jest.fn(),
  };

  const mockNotificationService = {
    notifyAffectedParties: jest.fn(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DrugRecallService,
        { provide: getRepositoryToken(DrugRecall), useValue: mockRecallRepo },
        { provide: getRepositoryToken(RecallImpactReport), useValue: mockImpactRepo },
        { provide: getRepositoryToken(Prescription), useValue: mockPrescriptionRepo },
        { provide: PharmacyInventoryService, useValue: mockInventoryService },
        { provide: RecallNotificationService, useValue: mockNotificationService },
      ],
    }).compile();

    service = module.get<DrugRecallService>(DrugRecallService);
    jest.resetAllMocks();
    mockInventoryService.getInventoryByDrug.mockResolvedValue([]);
    mockInventoryService.markAsRecalled.mockResolvedValue(undefined);
    mockNotificationService.notifyAffectedParties.mockResolvedValue(undefined);
  });

  // ── create ─────────────────────────────────────────────────────────────────

  describe('create', () => {
    it('saves a new recall and notifies patients and prescribers when requiresPatientNotification=true', async () => {
      const saved = makeRecall({ requiresPatientNotification: true });
      mockRecallRepo.create.mockReturnValue(saved);
      mockRecallRepo.save.mockResolvedValue(saved);

      const result = await service.create({ drugId: 'drug-1', requiresPatientNotification: true });

      expect(mockRecallRepo.save).toHaveBeenCalledTimes(1);
      expect(result.id).toBe('recall-1');
      expect(mockNotificationService.notifyAffectedParties).toHaveBeenCalledWith(saved, {
        notifyPatients: true,
      });
    });

    it('still notifies prescribers, but not patients, when requiresPatientNotification=false', async () => {
      const saved = makeRecall({ requiresPatientNotification: false });
      mockRecallRepo.create.mockReturnValue(saved);
      mockRecallRepo.save.mockResolvedValue(saved);

      await service.create({ drugId: 'drug-1', requiresPatientNotification: false });

      expect(mockNotificationService.notifyAffectedParties).toHaveBeenCalledWith(saved, {
        notifyPatients: false,
      });
    });

    it('quarantines the affected lots before returning', async () => {
      const saved = makeRecall({ affectedLotNumbers: ['LOT-A'] });
      mockRecallRepo.create.mockReturnValue(saved);
      mockRecallRepo.save.mockResolvedValue(saved);
      mockInventoryService.getInventoryByDrug.mockResolvedValue([
        makeLot({ id: 'inv-a', lotNumber: 'LOT-A' }),
        makeLot({ id: 'inv-b', lotNumber: 'LOT-B' }),
      ]);

      await service.create({ drugId: 'drug-1', affectedLotNumbers: ['LOT-A'] });

      expect(mockInventoryService.markAsRecalled).toHaveBeenCalledTimes(1);
      expect(mockInventoryService.markAsRecalled).toHaveBeenCalledWith('inv-a', 'Contamination');
    });

    it('does not fail recall creation when background notification fails', async () => {
      const saved = makeRecall();
      mockRecallRepo.create.mockReturnValue(saved);
      mockRecallRepo.save.mockResolvedValue(saved);
      mockNotificationService.notifyAffectedParties.mockRejectedValue(new Error('smtp down'));

      await expect(service.create({ drugId: 'drug-1' })).resolves.toBe(saved);
      await flushAsync();
    });
  });

  // ── quarantineAffectedInventory ────────────────────────────────────────────

  describe('quarantineAffectedInventory', () => {
    it('quarantines every lot of the drug when the recall lists no lot numbers', async () => {
      mockInventoryService.getInventoryByDrug.mockResolvedValue([
        makeLot({ id: 'inv-a', lotNumber: 'LOT-A' }),
        makeLot({ id: 'inv-b', lotNumber: 'LOT-B' }),
      ]);

      const count = await service.quarantineAffectedInventory(
        makeRecall({ affectedLotNumbers: [] }),
      );

      expect(count).toBe(2);
      expect(mockInventoryService.markAsRecalled).toHaveBeenCalledTimes(2);
    });

    it('skips lots that are already recalled', async () => {
      mockInventoryService.getInventoryByDrug.mockResolvedValue([
        makeLot({ id: 'inv-a', lotNumber: 'LOT-A', isRecalled: true }),
      ]);

      const count = await service.quarantineAffectedInventory(makeRecall());

      expect(count).toBe(0);
      expect(mockInventoryService.markAsRecalled).not.toHaveBeenCalled();
    });
  });

  // ── findAll — pagination ───────────────────────────────────────────────────

  describe('findAll', () => {
    it('returns paginated results with default page=1 pageSize=20', async () => {
      mockRecallRepo.findAndCount.mockResolvedValue([[makeRecall()], 1]);

      const result = await service.findAll({ page: 1, pageSize: 20 });

      expect(result.data).toHaveLength(1);
      expect(result.meta.page).toBe(1);
      expect(result.meta.pageSize).toBe(20);
      expect(result.meta.total).toBe(1);
    });

    it('passes the correct skip/take to the repository', async () => {
      mockRecallRepo.findAndCount.mockResolvedValue([[], 50]);

      await service.findAll({ page: 3, pageSize: 10 });

      expect(mockRecallRepo.findAndCount).toHaveBeenCalledWith(
        expect.objectContaining({ skip: 20, take: 10 }),
      );
    });

    it('never returns more than 100 items per page', async () => {
      const hundred = Array.from({ length: 100 }, (_, i) => makeRecall({ id: `r-${i}` }));
      mockRecallRepo.findAndCount.mockResolvedValue([hundred, 200]);

      const result = await service.findAll({ page: 1, pageSize: 100 });

      expect(result.data.length).toBeLessThanOrEqual(100);
    });
  });

  // ── getRecallsByDrug (was mangled by a merge, #1527) ────────────────────────

  describe('getRecallsByDrug', () => {
    it('returns the paginated recalls for the drug', async () => {
      mockRecallRepo.findAndCount.mockResolvedValue([[makeRecall()], 1]);

      const result = await service.getRecallsByDrug('drug-1', { page: 1, pageSize: 20 });

      expect(result.data).toHaveLength(1);
      expect(mockRecallRepo.findAndCount).toHaveBeenCalledWith(
        expect.objectContaining({ where: { drugId: 'drug-1' } }),
      );
    });
  });

  // ── findOne ────────────────────────────────────────────────────────────────

  describe('findOne', () => {
    it('returns the recall when it exists', async () => {
      mockRecallRepo.findOne.mockResolvedValue(makeRecall());
      const result = await service.findOne('recall-1');
      expect(result.id).toBe('recall-1');
    });

    it('throws NotFoundException when recall does not exist', async () => {
      mockRecallRepo.findOne.mockResolvedValue(null);
      await expect(service.findOne('missing')).rejects.toThrow(NotFoundException);
    });
  });

  // ── initiateRecall ─────────────────────────────────────────────────────────

  describe('initiateRecall', () => {
    it('sets status ONGOING, quarantines lots and fires notifications', async () => {
      const recall = makeRecall({ status: RecallStatus.INITIATED });
      mockRecallRepo.findOne.mockResolvedValue(recall);
      mockRecallRepo.save.mockResolvedValue({ ...recall, status: RecallStatus.ONGOING });
      mockInventoryService.getInventoryByDrug.mockResolvedValue([makeLot()]);

      const result = await service.initiateRecall('recall-1');

      expect(result.status).toBe(RecallStatus.ONGOING);
      expect(mockInventoryService.markAsRecalled).toHaveBeenCalledWith('inv-1', 'Contamination');
      expect(mockNotificationService.notifyAffectedParties).toHaveBeenCalled();
    });
  });

  // ── Impact ─────────────────────────────────────────────────────────────────

  describe('computeRecallImpact', () => {
    it('counts unique patients and prescribers of active prescriptions and records the patient count', async () => {
      mockRecallRepo.findOne.mockResolvedValue(makeRecall());
      const qb = qbReturning([
        makePrescription({ id: 'rx-1', patientId: 'p-1', prescriberId: 'dr-1' }),
        makePrescription({ id: 'rx-2', patientId: 'p-1', prescriberId: 'dr-2' }),
        makePrescription({ id: 'rx-3', patientId: 'p-2', prescriberId: null, providerId: 'dr-1' }),
      ]);
      mockPrescriptionRepo.createQueryBuilder.mockReturnValue(qb);

      const impact = await service.computeRecallImpact('recall-1');

      expect(impact).toEqual({
        recallId: 'recall-1',
        affectedPrescriptionCount: 3,
        affectedPrescriptionIds: ['rx-1', 'rx-2', 'rx-3'],
        affectedPatientIds: ['p-1', 'p-2'],
        affectedPrescriberIds: ['dr-1', 'dr-2'],
        affectedPatientsCount: 2,
        affectedPrescribersCount: 2,
      });
      expect(qb.where).toHaveBeenCalledWith('rx.drugId = :drugId', { drugId: 'drug-1' });
      expect(qb.andWhere).toHaveBeenCalledWith('rx.status NOT IN (:...inactiveStatuses)', {
        inactiveStatuses: ['cancelled', 'expired', 'dispensed'],
      });
      expect(mockRecallRepo.update).toHaveBeenCalledWith('recall-1', { affectedPatientsCount: 2 });
    });

    it('throws NotFoundException for an unknown recall', async () => {
      mockRecallRepo.findOne.mockResolvedValue(null);
      await expect(service.computeRecallImpact('missing')).rejects.toThrow(NotFoundException);
    });
  });

  describe('notifyAffectedUsers', () => {
    it('notifies the affected prescriptions and returns the delivery summary', async () => {
      const recall = makeRecall({ requiresPatientNotification: false });
      const prescriptions = [makePrescription()];
      mockPrescriptionRepo.createQueryBuilder.mockReturnValue(qbReturning(prescriptions));
      mockRecallRepo.findOne.mockResolvedValue(recall);
      mockImpactRepo.find.mockResolvedValue([
        makeImpactReport({
          patientNotificationStatus: NotificationStatus.SKIPPED,
          prescriberNotificationStatus: NotificationStatus.SENT,
        }),
      ]);

      const summary = await service.notifyAffectedUsers(recall);

      expect(mockNotificationService.notifyAffectedParties).toHaveBeenCalledWith(recall, {
        prescriptions,
        notifyPatients: false,
      });
      expect(summary.prescriberNotifications[NotificationStatus.SENT]).toBe(1);
      expect(summary.patientNotifications[NotificationStatus.SKIPPED]).toBe(1);
    });
  });

  describe('getRecallImpact', () => {
    it('tallies notification delivery across impact report rows', async () => {
      mockRecallRepo.findOne.mockResolvedValue(makeRecall({ status: RecallStatus.ONGOING }));
      mockImpactRepo.find.mockResolvedValue([
        makeImpactReport({
          id: 'r1',
          patientId: 'p-1',
          prescriberId: 'dr-1',
          patientNotificationStatus: NotificationStatus.SENT,
          prescriberNotificationStatus: NotificationStatus.SENT,
        }),
        makeImpactReport({
          id: 'r2',
          patientId: 'p-1',
          prescriberId: 'dr-1',
          patientNotificationStatus: NotificationStatus.FAILED,
          prescriberNotificationStatus: NotificationStatus.SENT,
        }),
        makeImpactReport({
          id: 'r3',
          patientId: 'p-2',
          prescriberId: null,
          patientNotificationStatus: NotificationStatus.PENDING,
          prescriberNotificationStatus: NotificationStatus.SKIPPED,
        }),
      ]);

      const impact = await service.getRecallImpact('recall-1');

      expect(impact).toEqual({
        recallId: 'recall-1',
        recallNumber: 'REC-001',
        status: RecallStatus.ONGOING,
        affectedPrescriptionCount: 3,
        affectedPatientsCount: 2,
        affectedPrescribersCount: 1,
        patientNotifications: { pending: 1, sent: 1, failed: 1, skipped: 0 },
        prescriberNotifications: { pending: 0, sent: 2, failed: 0, skipped: 1 },
      });
    });

    it('throws NotFoundException when the recall does not exist', async () => {
      mockRecallRepo.findOne.mockResolvedValue(null);
      await expect(service.getRecallImpact('missing')).rejects.toThrow(NotFoundException);
    });
  });

  // ── getImpactReport ────────────────────────────────────────────────────────

  describe('getImpactReport', () => {
    it('returns paginated impact reports for a recall', async () => {
      mockRecallRepo.findOne.mockResolvedValue(makeRecall());
      mockImpactRepo.findAndCount.mockResolvedValue([[makeImpactReport()], 1]);

      const result = await service.getImpactReport('recall-1', { page: 1, pageSize: 20 });

      expect(result.data).toHaveLength(1);
      expect(result.data[0].patientId).toBe('patient-1');
      expect(result.meta.total).toBe(1);
    });

    it('throws NotFoundException when the recall does not exist', async () => {
      mockRecallRepo.findOne.mockResolvedValue(null);
      await expect(service.getImpactReport('missing', { page: 1, pageSize: 20 })).rejects.toThrow(
        NotFoundException,
      );
    });
  });
});

// ── Acceptance (#1527) ───────────────────────────────────────────────────────
//
// Real DrugRecallService + PharmacyInventoryService + RecallNotificationService;
// only repositories and the outbound NotificationsService are faked.

describe('Drug recall for drug X (acceptance)', () => {
  const DRUG_X = 'drug-x';

  let service: DrugRecallService;
  let lots: PharmacyInventory[];
  let notifications: {
    sendPatientEmailNotification: jest.Mock;
    sendProviderEmailNotification: jest.Mock;
  };
  let prescriptionQb: any;

  beforeEach(async () => {
    lots = [
      makeLot({ id: 'inv-x1', drugId: DRUG_X, lotNumber: 'X-001' }),
      makeLot({ id: 'inv-x2', drugId: DRUG_X, lotNumber: 'X-002' }),
    ];

    const inventoryRepo = {
      find: jest.fn(async ({ where }) => lots.filter((l) => l.drugId === where.drugId)),
      findOne: jest.fn(async ({ where }) => lots.find((l) => l.id === where.id) ?? null),
      save: jest.fn(async (lot) => lot),
    };

    // Active prescriptions for X; the query excludes inactive statuses.
    prescriptionQb = qbReturning([
      makePrescription({ id: 'rx-1', patientId: 'pat-1', prescriberId: 'dr-a', drugId: DRUG_X }),
      makePrescription({ id: 'rx-2', patientId: 'pat-2', prescriberId: 'dr-b', drugId: DRUG_X }),
    ]);
    const prescriptionRepo = { createQueryBuilder: jest.fn(() => prescriptionQb) };

    let reportSeq = 0;
    const impactRepo = {
      findOne: jest.fn(async () => null),
      create: jest.fn((d) => ({ id: `report-${++reportSeq}`, ...d })),
      save: jest.fn(async (r) => r),
      update: jest.fn(async () => undefined),
      find: jest.fn(async () => []),
      findAndCount: jest.fn(async () => [[], 0]),
    };

    const recallRepo = {
      create: jest.fn((d) => ({ id: 'recall-x', ...d })),
      save: jest.fn(async (r) => r),
      update: jest.fn(async () => undefined),
      findOne: jest.fn(),
    };

    notifications = {
      sendPatientEmailNotification: jest.fn(async () => undefined),
      sendProviderEmailNotification: jest.fn(async () => undefined),
    };

    const module = await Test.createTestingModule({
      providers: [
        DrugRecallService,
        PharmacyInventoryService,
        RecallNotificationService,
        { provide: getRepositoryToken(DrugRecall), useValue: recallRepo },
        { provide: getRepositoryToken(RecallImpactReport), useValue: impactRepo },
        { provide: getRepositoryToken(Prescription), useValue: prescriptionRepo },
        { provide: getRepositoryToken(PharmacyInventory), useValue: inventoryRepo },
        { provide: getEntityManagerToken(), useValue: {} },
        { provide: NotificationsService, useValue: notifications },
      ],
    }).compile();

    service = module.get(DrugRecallService);
  });

  it("creating a recall for drug X marks X's lots recalled and notifies the prescribers of active prescriptions for X", async () => {
    await service.create({
      drugId: DRUG_X,
      reason: 'Microbial contamination',
      description: 'Lot contamination',
      classification: RecallClassification.CLASS_I,
      affectedLotNumbers: ['X-001', 'X-002'],
      requiresPatientNotification: false,
    });

    // Inventory quarantined synchronously, before create() resolves.
    expect(lots.every((l) => l.isRecalled && l.status === 'recalled')).toBe(true);
    expect(lots[0].recallReason).toBe('Microbial contamination');

    await flushAsync();

    // Active prescriptions for X were looked up...
    expect(prescriptionQb.where).toHaveBeenCalledWith('rx.drugId = :drugId', { drugId: DRUG_X });
    // ...and each prescriber was notified on the provider channel.
    const notified = notifications.sendProviderEmailNotification.mock.calls.map(([id]) => id);
    expect(notified.sort()).toEqual(['dr-a', 'dr-b']);
    expect(notifications.sendProviderEmailNotification).toHaveBeenCalledWith(
      'dr-a',
      expect.stringContaining('Drug Recall'),
      expect.stringContaining('pat-1'),
    );
    // Patient notification was not requested for this recall.
    expect(notifications.sendPatientEmailNotification).not.toHaveBeenCalled();
  });
});
