import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { SurgicalService } from './Surgical.service';
import { AuditService } from '../../common/audit/audit.service';
import {
  SurgicalCase,
  OperatingRoom,
  SurgicalTeamMember,
  SurgicalEquipment,
  OperativeNote,
  SurgicalOutcome,
  RoomBooking,
  SurgicalChecklist,
  SurgicalChecklistPhase,
  CaseStatus,
} from './entities';
import { SubmitSurgicalChecklistDto } from './dto';

// ─── Repository mock factory ──────────────────────────────────────────────────
function makeRepo(overrides: Partial<Record<string, jest.Mock>> = {}) {
  return {
    create: jest.fn((data) => data),
    save: jest.fn((data) => Promise.resolve({ id: 'generated-id', ...data })),
    find: jest.fn().mockResolvedValue([]),
    findOne: jest.fn().mockResolvedValue(null),
    update: jest.fn(),
    delete: jest.fn(),
    createQueryBuilder: jest.fn(),
    ...overrides,
  };
}

describe('SurgicalService — pre-operative checklist', () => {
  let service: SurgicalService;
  let surgicalCaseRepo: ReturnType<typeof makeRepo>;
  let checklistRepo: ReturnType<typeof makeRepo>;
  let operatingRoomRepo: ReturnType<typeof makeRepo>;
  let auditService: { log: jest.Mock };

  const surgicalCase: Partial<SurgicalCase> = {
    id: 'case-1',
    status: CaseStatus.SCHEDULED,
    operatingRoomId: null,
  };

  beforeEach(async () => {
    surgicalCaseRepo = makeRepo({
      findOne: jest.fn().mockResolvedValue({ ...surgicalCase }),
    });
    checklistRepo = makeRepo();
    operatingRoomRepo = makeRepo();
    auditService = { log: jest.fn().mockResolvedValue(undefined) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SurgicalService,
        { provide: getRepositoryToken(SurgicalCase), useValue: surgicalCaseRepo },
        { provide: getRepositoryToken(OperatingRoom), useValue: operatingRoomRepo },
        { provide: getRepositoryToken(RoomBooking), useValue: makeRepo() },
        { provide: getRepositoryToken(SurgicalTeamMember), useValue: makeRepo() },
        { provide: getRepositoryToken(SurgicalEquipment), useValue: makeRepo() },
        { provide: getRepositoryToken(OperativeNote), useValue: makeRepo() },
        { provide: getRepositoryToken(SurgicalOutcome), useValue: makeRepo() },
        { provide: getRepositoryToken(SurgicalChecklist), useValue: checklistRepo },
        { provide: AuditService, useValue: auditService },
      ],
    }).compile();

    service = module.get<SurgicalService>(SurgicalService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  // ─── submitChecklist ──────────────────────────────────────────────────────

  describe('submitChecklist', () => {
    it('throws NotFoundException when the surgical case does not exist', async () => {
      surgicalCaseRepo.findOne.mockResolvedValue(null);

      const dto: SubmitSurgicalChecklistDto = {
        phase: SurgicalChecklistPhase.SIGN_IN,
        items: [{ label: 'Site marked', completed: true }],
      };

      await expect(service.submitChecklist('missing-case', dto, 'nurse-1')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('creates a new checklist on first submission with item-level completedBy/completedAt', async () => {
      checklistRepo.findOne.mockResolvedValue(null);

      const dto: SubmitSurgicalChecklistDto = {
        phase: SurgicalChecklistPhase.SIGN_IN,
        items: [
          { label: 'Patient identity confirmed', completed: true },
          { label: 'Site marked and verified', completed: false },
        ],
      };

      const result = await service.submitChecklist('case-1', dto, 'nurse-1');

      expect(checklistRepo.create).toHaveBeenCalled();
      expect(result.items).toHaveLength(2);
      expect(result.items[0].completed).toBe(true);
      expect(result.items[0].completedBy).toBe('nurse-1');
      expect(result.items[0].completedAt).toBeInstanceOf(Date);
      expect(result.items[1].completed).toBe(false);
      expect(result.items[1].completedBy).toBeUndefined();
      expect(result.isComplete).toBe(false);
      expect(result.completedBy).toBeNull();
    });

    it('marks the checklist complete and stamps completedBy/completedAt once all items are completed', async () => {
      checklistRepo.findOne.mockResolvedValue(null);

      const dto: SubmitSurgicalChecklistDto = {
        phase: SurgicalChecklistPhase.SIGN_IN,
        items: [
          { label: 'Patient identity confirmed', completed: true },
          { label: 'Site marked and verified', completed: true },
        ],
      };

      const result = await service.submitChecklist('case-1', dto, 'surgeon-1');

      expect(result.isComplete).toBe(true);
      expect(result.completedBy).toBe('surgeon-1');
      expect(result.completedAt).toBeInstanceOf(Date);
    });

    it('emits an audit event only when the checklist transitions to 100% complete', async () => {
      checklistRepo.findOne.mockResolvedValue(null);

      const dto: SubmitSurgicalChecklistDto = {
        phase: SurgicalChecklistPhase.SIGN_IN,
        items: [{ label: 'Patient identity confirmed', completed: true }],
      };

      await service.submitChecklist('case-1', dto, 'nurse-1');

      expect(auditService.log).toHaveBeenCalledTimes(1);
      expect(auditService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: 'nurse-1',
          action: 'SURGICAL_CHECKLIST_COMPLETED',
          resourceType: 'SurgicalChecklist',
        }),
      );
    });

    it('does not emit a duplicate audit event when an already-complete checklist is resubmitted unchanged', async () => {
      const existingChecklist = {
        id: 'checklist-1',
        surgicalCaseId: 'case-1',
        phase: SurgicalChecklistPhase.SIGN_IN,
        items: [{ id: 'item-1', label: 'Patient identity confirmed', completed: true }],
        isComplete: true,
        completedBy: 'nurse-1',
        completedAt: new Date(),
      };
      checklistRepo.findOne.mockResolvedValue(existingChecklist);

      const dto: SubmitSurgicalChecklistDto = {
        phase: SurgicalChecklistPhase.SIGN_IN,
        items: [{ id: 'item-1', label: 'Patient identity confirmed', completed: true }],
      };

      await service.submitChecklist('case-1', dto, 'nurse-1');

      expect(auditService.log).not.toHaveBeenCalled();
    });

    it('looks up and creates the checklist for the submitted phase, stamping the tenant', async () => {
      checklistRepo.findOne.mockResolvedValue(null);

      const result = await service.submitChecklist(
        'case-1',
        { phase: SurgicalChecklistPhase.TIME_OUT, items: [{ label: 'Team introduced', completed: true }] },
        'surgeon-1',
        'tenant-a',
      );

      expect(checklistRepo.findOne).toHaveBeenCalledWith({
        where: { surgicalCaseId: 'case-1', phase: SurgicalChecklistPhase.TIME_OUT },
      });
      expect(result.phase).toBe(SurgicalChecklistPhase.TIME_OUT);
      expect(result.tenantId).toBe('tenant-a');
    });

    it('rejects an unknown phase', async () => {
      await expect(
        service.submitChecklist('case-1', { phase: 'INCISION' as any, items: [] }, 'nurse-1'),
      ).rejects.toThrow(BadRequestException);
      expect(checklistRepo.save).not.toHaveBeenCalled();
    });

    it('does not mark an empty checklist as complete', async () => {
      checklistRepo.findOne.mockResolvedValue(null);

      const dto: SubmitSurgicalChecklistDto = { phase: SurgicalChecklistPhase.SIGN_IN, items: [] };

      const result = await service.submitChecklist('case-1', dto, 'nurse-1');

      expect(result.isComplete).toBe(false);
      expect(auditService.log).not.toHaveBeenCalled();
    });
  });

  // ─── getChecklistForCase ──────────────────────────────────────────────────

  describe('getChecklistForCase', () => {
    it('throws NotFoundException when no checklist exists for the case', async () => {
      checklistRepo.find.mockResolvedValue([]);

      await expect(service.getChecklistForCase('case-1')).rejects.toThrow(NotFoundException);
    });

    it('returns every recorded phase in WHO order', async () => {
      checklistRepo.find.mockResolvedValue([
        { id: 'c3', phase: SurgicalChecklistPhase.SIGN_OUT, items: [] },
        { id: 'c1', phase: SurgicalChecklistPhase.SIGN_IN, items: [] },
        { id: 'c2', phase: SurgicalChecklistPhase.TIME_OUT, items: [] },
      ]);

      const result = await service.getChecklistForCase('case-1');

      expect(result.map((c) => c.id)).toEqual(['c1', 'c2', 'c3']);
    });

    it('returns a single phase when one is requested', async () => {
      const checklist = { id: 'c2', surgicalCaseId: 'case-1', phase: SurgicalChecklistPhase.TIME_OUT, items: [] };
      checklistRepo.findOne.mockResolvedValue(checklist);

      const result = await service.getChecklistForCase('case-1', SurgicalChecklistPhase.TIME_OUT);

      expect(checklistRepo.findOne).toHaveBeenCalledWith({
        where: { surgicalCaseId: 'case-1', phase: SurgicalChecklistPhase.TIME_OUT },
      });
      expect(result).toEqual(checklist);
    });

    it('throws NotFoundException when the requested phase has not been recorded', async () => {
      checklistRepo.findOne.mockResolvedValue(null);

      await expect(
        service.getChecklistForCase('case-1', SurgicalChecklistPhase.SIGN_OUT),
      ).rejects.toThrow(NotFoundException);
    });
  });

  // ─── startSurgery gating ──────────────────────────────────────────────────

  describe('startSurgery — checklist gating', () => {
    const startDto = { actualStartTime: new Date() };

    const phase = (p: SurgicalChecklistPhase, complete: boolean) => ({
      id: `checklist-${p}`,
      surgicalCaseId: 'case-1',
      phase: p,
      items: [
        { id: '1', label: 'A', completed: true },
        { id: '2', label: 'B', completed: complete },
      ],
      isComplete: complete,
    });

    it('throws BadRequestException when no checklist exists for the case', async () => {
      checklistRepo.find.mockResolvedValue([]);

      await expect(service.startSurgery('case-1', startDto as any)).rejects.toThrow(
        BadRequestException,
      );
      expect(surgicalCaseRepo.save).not.toHaveBeenCalled();
    });

    it('rejects a case whose sign-in is complete but time-out is missing', async () => {
      checklistRepo.find.mockResolvedValue([phase(SurgicalChecklistPhase.SIGN_IN, true)]);

      await expect(service.startSurgery('case-1', startDto as any)).rejects.toThrow(/TIME_OUT/);
      expect(surgicalCaseRepo.save).not.toHaveBeenCalled();
    });

    it('rejects a case whose time-out is complete but sign-in is missing', async () => {
      checklistRepo.find.mockResolvedValue([phase(SurgicalChecklistPhase.TIME_OUT, true)]);

      await expect(service.startSurgery('case-1', startDto as any)).rejects.toThrow(/SIGN_IN/);
    });

    it('rejects a case whose time-out is recorded but incomplete', async () => {
      checklistRepo.find.mockResolvedValue([
        phase(SurgicalChecklistPhase.SIGN_IN, true),
        phase(SurgicalChecklistPhase.TIME_OUT, false),
      ]);

      await expect(service.startSurgery('case-1', startDto as any)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('rejects a phase flagged complete whose items are not all completed', async () => {
      checklistRepo.find.mockResolvedValue([
        phase(SurgicalChecklistPhase.SIGN_IN, true),
        { ...phase(SurgicalChecklistPhase.TIME_OUT, false), isComplete: true },
      ]);

      await expect(service.startSurgery('case-1', startDto as any)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('only queries the pre-incision phases (sign-out is not required to start)', async () => {
      checklistRepo.find.mockResolvedValue([
        phase(SurgicalChecklistPhase.SIGN_IN, true),
        phase(SurgicalChecklistPhase.TIME_OUT, true),
      ]);

      const result = await service.startSurgery('case-1', startDto as any);

      expect(result.status).toBe(CaseStatus.IN_PROGRESS);
      const where = checklistRepo.find.mock.calls[0][0].where;
      expect(where.surgicalCaseId).toBe('case-1');
      expect(where.phase.value).toEqual([
        SurgicalChecklistPhase.SIGN_IN,
        SurgicalChecklistPhase.TIME_OUT,
      ]);
    });

    it('throws BadRequestException when the case is not in SCHEDULED status, before checking the checklist', async () => {
      surgicalCaseRepo.findOne.mockResolvedValue({
        ...surgicalCase,
        status: CaseStatus.IN_PROGRESS,
      });

      await expect(service.startSurgery('case-1', startDto as any)).rejects.toThrow(
        BadRequestException,
      );
      expect(checklistRepo.find).not.toHaveBeenCalled();
    });
  });
});
