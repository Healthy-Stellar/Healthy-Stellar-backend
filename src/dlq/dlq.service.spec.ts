jest.mock('@nestjs/bullmq', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Inject } = require('@nestjs/common') as typeof import('@nestjs/common');
  const getQueueToken = (name: string) => `BullQueue_${name}`;
  return {
    getQueueToken,
    InjectQueue: (name: string) => Inject(getQueueToken(name)),
    Processor: () => (target: unknown) => target,
    WorkerHost: class {},
    BullModule: {
      registerQueue: () => ({ module: class BullQueueModule {}, imports: [], exports: [] }),
      forRoot: () => ({ module: class BullRootModule {}, imports: [], exports: [] }),
    },
  };
});

import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { getQueueToken } from '@nestjs/bullmq';
import { NotFoundException, BadRequestException, ConflictException } from '@nestjs/common';
import { Repository, UpdateQueryBuilder } from 'typeorm';
import { DlqService } from './dlq.service';
import { DlqJobEntity, DlqJobStatus } from './dlq-job.entity';
import { QUEUE_NAMES } from '../queues/queue.constants';
import {
  dlqBackoffStrategy,
  DLQ_MAX_ATTEMPTS,
  DLQ_BASE_DELAY_MS,
  DLQ_BACKOFF_TYPE,
} from './dlq-retry.strategy';

// ── Backoff strategy unit tests ───────────────────────────────────────────────

describe('dlqBackoffStrategy', () => {
  it('returns 1 s on the first retry (attemptsMade=1)', () => {
    expect(dlqBackoffStrategy(1)).toBe(1_000);
  });

  it('returns 4 s on the second retry (attemptsMade=2)', () => {
    expect(dlqBackoffStrategy(2)).toBe(4_000);
  });

  it('returns 16 s on the third retry (attemptsMade=3)', () => {
    expect(dlqBackoffStrategy(3)).toBe(16_000);
  });

  it('follows a 4× multiplier on each successive attempt', () => {
    const delay1 = dlqBackoffStrategy(1);
    const delay2 = dlqBackoffStrategy(2);
    const delay3 = dlqBackoffStrategy(3);
    expect(delay2 / delay1).toBe(4);
    expect(delay3 / delay2).toBe(4);
  });

  it('uses DLQ_BASE_DELAY_MS as the base', () => {
    expect(dlqBackoffStrategy(1)).toBe(DLQ_BASE_DELAY_MS);
  });
});

describe('DLQ retry constants', () => {
  it('DLQ_MAX_ATTEMPTS is 4 (1 initial + 3 retries)', () => {
    expect(DLQ_MAX_ATTEMPTS).toBe(4);
  });

  it('DLQ_BACKOFF_TYPE is a non-empty string', () => {
    expect(typeof DLQ_BACKOFF_TYPE).toBe('string');
    expect(DLQ_BACKOFF_TYPE.length).toBeGreaterThan(0);
  });
});

// ── DlqService unit tests ─────────────────────────────────────────────────────

const MOCK_ENTITY: DlqJobEntity = {
  id: 'uuid-1',
  jobId: 'job-123',
  queueName: QUEUE_NAMES.STELLAR_TRANSACTIONS,
  jobName: 'anchorRecord',
  data: { patientId: 'p1' },
  opts: {},
  failedReason: 'timeout',
  stackTrace: null,
  attemptsMade: DLQ_MAX_ATTEMPTS,
  status: DlqJobStatus.FAILED,
  replayCount: 0,
  replayedBy: null,
  failedAt: new Date('2026-01-01'),
  updatedAt: new Date('2026-01-01'),
};

interface StatefulRepoHelper {
  repo: jest.Mocked<Repository<DlqJobEntity>>;
  store: Map<string, DlqJobEntity>;
  createMock: jest.Mock;
  saveMock: jest.Mock;
  findAndCountMock: jest.Mock;
  seed: (entity: DlqJobEntity) => void;
}

/**
 * Creates a TypeORM Repository mock whose QueryBuilder update performs an atomic
 * compare-and-swap on `store`, mirroring `UPDATE dlq_jobs SET status='replaying'
 * WHERE id=$1 AND status IN (...) RETURNING *`.
 */
function makeStatefulRepo(): StatefulRepoHelper {
  const store = new Map<string, DlqJobEntity>();
  const createMock = jest.fn();
  const saveMock = jest.fn();
  const findAndCountMock = jest.fn(
    (options?: { where?: { queueName?: string; status?: DlqJobStatus } }) => {
      const rows = [...store.values()]
        .filter((item) => {
          if (options?.where?.queueName && item.queueName !== options.where.queueName) {
            return false;
          }
          if (options?.where?.status && item.status !== options.where.status) {
            return false;
          }
          return true;
        })
        .map((item) => ({ ...item }));
      return Promise.resolve([rows, rows.length] as [DlqJobEntity[], number]);
    },
  );

  const repo = {
    create: createMock,
    save: saveMock,
    findOne: jest.fn((options: { where?: { id?: string } }) => {
      const id = options?.where?.id;
      const found = id ? store.get(id) : undefined;
      return Promise.resolve(found ? { ...found } : null);
    }),
    findAndCount: findAndCountMock,
    update: jest.fn((id: string, partial: Partial<DlqJobEntity>) => {
      const existing = store.get(id);
      if (existing) {
        store.set(id, { ...existing, ...partial });
        return Promise.resolve({ affected: 1, raw: [], generatedMaps: [] });
      }
      return Promise.resolve({ affected: 0, raw: [], generatedMaps: [] });
    }),
    createQueryBuilder: jest.fn(() => {
      let updateValues: Partial<DlqJobEntity> = {};
      let targetId: string | undefined;
      let allowedStatuses: DlqJobStatus[] = [];

      const qb: {
        update: jest.Mock;
        set: jest.Mock;
        where: jest.Mock;
        andWhere: jest.Mock;
        returning: jest.Mock;
        execute: jest.Mock;
      } = {
        update: jest.fn(() => qb),
        set: jest.fn((values: Partial<DlqJobEntity>) => {
          updateValues = values;
          return qb;
        }),
        where: jest.fn((_clause: string, params?: { id?: string }) => {
          if (params?.id) targetId = params.id;
          return qb;
        }),
        andWhere: jest.fn((_clause: string, params?: { allowedStatuses?: DlqJobStatus[] }) => {
          if (params?.allowedStatuses) allowedStatuses = params.allowedStatuses;
          return qb;
        }),
        returning: jest.fn(() => qb),
        execute: jest.fn(() => {
          // Atomically evaluate precondition + mutate in the synchronous turn before returning.
          const row = targetId ? store.get(targetId) : undefined;
          if (!row || !allowedStatuses.includes(row.status)) {
            return Promise.resolve({ affected: 0, raw: [] });
          }
          const updated = { ...row, ...updateValues };
          store.set(row.id, updated);
          return Promise.resolve({ affected: 1, raw: [{ ...updated }] });
        }),
      };
      return qb as unknown as UpdateQueryBuilder<DlqJobEntity>;
    }),
  } as unknown as jest.Mocked<Repository<DlqJobEntity>>;

  return {
    repo,
    store,
    createMock,
    saveMock,
    findAndCountMock,
    seed: (entity: DlqJobEntity) => {
      store.set(entity.id, { ...entity });
    },
  };
}

function makeQueue() {
  return { add: jest.fn().mockResolvedValue({ id: 'new-bull-job-1' }) };
}

describe('DlqService', () => {
  let service: DlqService;
  let repoHelper: StatefulRepoHelper;
  let repo: jest.Mocked<Repository<DlqJobEntity>>;
  let stellarQueue: ReturnType<typeof makeQueue>;

  beforeEach(async () => {
    repoHelper = makeStatefulRepo();
    repo = repoHelper.repo;
    stellarQueue = makeQueue();

    const queueProviders = Object.values(QUEUE_NAMES).map((name) => ({
      provide: getQueueToken(name),
      useValue: name === QUEUE_NAMES.STELLAR_TRANSACTIONS ? stellarQueue : makeQueue(),
    }));

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DlqService,
        { provide: getRepositoryToken(DlqJobEntity), useValue: repo },
        ...queueProviders,
      ],
    }).compile();

    service = module.get(DlqService);
  });

  // ── capture ────────────────────────────────────────────────────────────────

  describe('capture', () => {
    it('persists the failed job to the repository', async () => {
      const created = { ...MOCK_ENTITY };
      repoHelper.createMock.mockReturnValue(created);
      repoHelper.saveMock.mockResolvedValue(created);

      const result = await service.capture({
        jobId: MOCK_ENTITY.jobId,
        queueName: MOCK_ENTITY.queueName,
        jobName: MOCK_ENTITY.jobName,
        data: MOCK_ENTITY.data,
        opts: {},
        failedReason: 'timeout',
        attemptsMade: DLQ_MAX_ATTEMPTS,
      });

      expect(repoHelper.createMock).toHaveBeenCalledWith(
        expect.objectContaining({
          jobId: 'job-123',
          status: DlqJobStatus.FAILED,
        }),
      );
      expect(repoHelper.saveMock).toHaveBeenCalledWith(created);
      expect(result).toEqual(created);
    });
  });

  // ── list ───────────────────────────────────────────────────────────────────

  describe('list', () => {
    it('returns paginated items and total count', async () => {
      repoHelper.seed(MOCK_ENTITY);
      const { items, total } = await service.list({ limit: 10, offset: 0 });
      expect(items).toHaveLength(1);
      expect(total).toBe(1);
      expect(items[0]).not.toHaveProperty('data');
    });

    it('defaults to limit=50 and offset=0', async () => {
      const { items, total } = await service.list();
      expect(items).toEqual([]);
      expect(total).toBe(0);
      expect(repoHelper.findAndCountMock).toHaveBeenCalledWith(
        expect.objectContaining({ take: 50, skip: 0 }),
      );
    });
  });

  // ── findOne ────────────────────────────────────────────────────────────────

  describe('findOne', () => {
    it('returns the entity when found', async () => {
      repoHelper.seed(MOCK_ENTITY);
      await expect(service.findOne('uuid-1')).resolves.toEqual(MOCK_ENTITY);
    });

    it('throws NotFoundException when entity is missing', async () => {
      await expect(service.findOne('missing-id')).rejects.toThrow(NotFoundException);
    });
  });

  // ── replay ─────────────────────────────────────────────────────────────────

  describe('replay', () => {
    it('re-enqueues with DLQ_MAX_ATTEMPTS, built-in exponential backoff, and deterministic jobId', async () => {
      repoHelper.seed(MOCK_ENTITY);

      await service.replay('uuid-1', 'admin@example.com');

      expect(stellarQueue.add).toHaveBeenCalledWith(
        MOCK_ENTITY.jobName,
        MOCK_ENTITY.data,
        expect.objectContaining({
          jobId: 'dlq:uuid-1:0',
          attempts: DLQ_MAX_ATTEMPTS,
          backoff: { type: 'exponential', delay: DLQ_BASE_DELAY_MS },
        }),
      );
    });

    it('marks the DLQ entity as REPLAYED and increments replayCount', async () => {
      repoHelper.seed({ ...MOCK_ENTITY, replayCount: 1 });

      await service.replay('uuid-1', 'admin@example.com');

      expect(stellarQueue.add).toHaveBeenCalledWith(
        MOCK_ENTITY.jobName,
        MOCK_ENTITY.data,
        expect.objectContaining({ jobId: 'dlq:uuid-1:1' }),
      );
      expect(repoHelper.store.get('uuid-1')).toMatchObject({
        status: DlqJobStatus.REPLAYED,
        replayCount: 2,
        replayedBy: 'admin@example.com',
      });
    });

    it('throws NotFoundException when the entry does not exist', async () => {
      await expect(service.replay('missing-id', 'admin')).rejects.toThrow(NotFoundException);
      expect(stellarQueue.add).not.toHaveBeenCalled();
    });

    it('throws BadRequestException when the entity is DISCARDED (even with force=true)', async () => {
      repoHelper.seed({ ...MOCK_ENTITY, status: DlqJobStatus.DISCARDED });
      await expect(service.replay('uuid-1', 'admin')).rejects.toThrow(BadRequestException);
      await expect(service.replay('uuid-1', 'admin', true)).rejects.toThrow(BadRequestException);
      expect(stellarQueue.add).not.toHaveBeenCalled();
    });

    it('refuses to replay an already REPLAYED entry without force=true', async () => {
      repoHelper.seed({ ...MOCK_ENTITY, status: DlqJobStatus.REPLAYED, replayCount: 1 });

      await expect(service.replay('uuid-1', 'admin@example.com')).rejects.toThrow(
        ConflictException,
      );
      expect(stellarQueue.add).not.toHaveBeenCalled();
    });

    it('replays a REPLAYED entry when force=true with incremented deterministic jobId', async () => {
      repoHelper.seed({ ...MOCK_ENTITY, status: DlqJobStatus.REPLAYED, replayCount: 1 });

      const result = await service.replay('uuid-1', 'admin@example.com', true);

      expect(stellarQueue.add).toHaveBeenCalledTimes(1);
      expect(stellarQueue.add).toHaveBeenCalledWith(
        MOCK_ENTITY.jobName,
        MOCK_ENTITY.data,
        expect.objectContaining({ jobId: 'dlq:uuid-1:1' }),
      );
      expect(repoHelper.store.get('uuid-1')).toMatchObject({
        status: DlqJobStatus.REPLAYED,
        replayCount: 2,
        replayedBy: 'admin@example.com',
      });
      expect(result.newBullJobId).toBe('new-bull-job-1');
    });

    it('rejects replay when entry is already REPLAYING (even with force=true)', async () => {
      repoHelper.seed({ ...MOCK_ENTITY, status: DlqJobStatus.REPLAYING });

      await expect(service.replay('uuid-1', 'admin@example.com', true)).rejects.toThrow(
        ConflictException,
      );
      expect(stellarQueue.add).not.toHaveBeenCalled();
    });

    it('allows only one queue.add when two concurrent replay() calls race on the same entry', async () => {
      repoHelper.seed(MOCK_ENTITY);
      stellarQueue.add.mockImplementation(
        () =>
          new Promise((resolve) => {
            setTimeout(() => resolve({ id: 'new-bull-job-1' }), 20);
          }),
      );

      const results = await Promise.allSettled([
        service.replay('uuid-1', 'admin-1@example.com'),
        service.replay('uuid-1', 'admin-2@example.com'),
      ]);

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');

      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0].reason).toBeInstanceOf(ConflictException);
      expect(stellarQueue.add).toHaveBeenCalledTimes(1);
      expect(repoHelper.store.get('uuid-1')).toMatchObject({
        status: DlqJobStatus.REPLAYED,
        replayCount: 1,
      });
    });

    it('allows only one queue.add when two concurrent forced replay() calls race on a REPLAYED entry', async () => {
      repoHelper.seed({ ...MOCK_ENTITY, status: DlqJobStatus.REPLAYED, replayCount: 1 });
      stellarQueue.add.mockImplementation(
        () =>
          new Promise((resolve) => {
            setTimeout(() => resolve({ id: 'new-bull-job-2' }), 20);
          }),
      );

      const results = await Promise.allSettled([
        service.replay('uuid-1', 'admin-1@example.com', true),
        service.replay('uuid-1', 'admin-2@example.com', true),
      ]);

      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
      expect(stellarQueue.add).toHaveBeenCalledTimes(1);
      expect(repoHelper.store.get('uuid-1')).toMatchObject({
        status: DlqJobStatus.REPLAYED,
        replayCount: 2,
      });
    });

    it('rolls status back from REPLAYING if queue.add rejects', async () => {
      repoHelper.seed(MOCK_ENTITY);
      stellarQueue.add.mockRejectedValueOnce(new Error('Redis connection lost'));

      await expect(service.replay('uuid-1', 'admin@example.com')).rejects.toThrow(
        'Redis connection lost',
      );
      expect(repoHelper.store.get('uuid-1')).toMatchObject({
        status: DlqJobStatus.FAILED,
        replayCount: 0,
      });
    });

    it('rolls status back to REPLAYED when forced replay fails on missing queue', async () => {
      repoHelper.seed({
        ...MOCK_ENTITY,
        queueName: 'unknown-queue',
        status: DlqJobStatus.REPLAYED,
        replayCount: 2,
      });

      await expect(service.replay('uuid-1', 'admin@example.com', true)).rejects.toThrow(
        BadRequestException,
      );
      expect(repoHelper.store.get('uuid-1')).toMatchObject({
        status: DlqJobStatus.REPLAYED,
        replayCount: 2,
      });
    });

    it('returns the replay result with new BullMQ job id', async () => {
      repoHelper.seed(MOCK_ENTITY);

      const result = await service.replay('uuid-1', 'admin@example.com');

      expect(result).toEqual({
        dlqId: 'uuid-1',
        jobId: MOCK_ENTITY.jobId,
        queueName: MOCK_ENTITY.queueName,
        newBullJobId: 'new-bull-job-1',
      });
    });
  });

  // ── replayAll ──────────────────────────────────────────────────────────────

  describe('replayAll', () => {
    it('enqueues each failed job exactly once across overlapping replayAll() calls', async () => {
      repoHelper.seed({ ...MOCK_ENTITY, id: 'uuid-1', jobId: 'job-1' });
      repoHelper.seed({ ...MOCK_ENTITY, id: 'uuid-2', jobId: 'job-2' });

      // Simulate both replayAll() calls reading the exact same FAILED snapshot
      // before either starts claiming rows.
      const snapshot: [DlqJobEntity[], number] = [
        [
          { ...MOCK_ENTITY, id: 'uuid-1', jobId: 'job-1' },
          { ...MOCK_ENTITY, id: 'uuid-2', jobId: 'job-2' },
        ],
        2,
      ];
      repo.findAndCount.mockResolvedValue(snapshot);

      let counter = 0;
      stellarQueue.add.mockImplementation(
        () =>
          new Promise((resolve) => {
            setTimeout(() => resolve({ id: `replayed-${++counter}` }), 10);
          }),
      );

      const [firstResults, secondResults] = await Promise.all([
        service.replayAll(undefined, 'admin-1@example.com'),
        service.replayAll(undefined, 'admin-2@example.com'),
      ]);

      expect(stellarQueue.add).toHaveBeenCalledTimes(2);
      const allReplayedIds = [...firstResults, ...secondResults].map((r) => r.dlqId).sort();
      expect(allReplayedIds).toEqual(['uuid-1', 'uuid-2']);
    });
  });

  // ── discard ────────────────────────────────────────────────────────────────

  describe('discard', () => {
    it('marks the entity as DISCARDED', async () => {
      repoHelper.seed(MOCK_ENTITY);

      const result = await service.discard('uuid-1', 'admin@example.com');

      expect(repoHelper.store.get('uuid-1')?.status).toBe(DlqJobStatus.DISCARDED);
      expect(result.status).toBe(DlqJobStatus.DISCARDED);
    });
  });

  // ── stats ──────────────────────────────────────────────────────────────────

  describe('stats', () => {
    it('aggregates counts including replaying status', async () => {
      const getRawMany = jest.fn().mockResolvedValue([
        { queueName: QUEUE_NAMES.STELLAR_TRANSACTIONS, status: DlqJobStatus.FAILED, count: '2' },
        { queueName: QUEUE_NAMES.STELLAR_TRANSACTIONS, status: DlqJobStatus.REPLAYING, count: '1' },
        { queueName: QUEUE_NAMES.STELLAR_TRANSACTIONS, status: DlqJobStatus.REPLAYED, count: '4' },
      ]);
      repo.createQueryBuilder.mockReturnValueOnce({
        select: jest.fn().mockReturnThis(),
        addSelect: jest.fn().mockReturnThis(),
        groupBy: jest.fn().mockReturnThis(),
        addGroupBy: jest.fn().mockReturnThis(),
        getRawMany,
      } as never);

      const result = await service.stats();

      expect(result[QUEUE_NAMES.STELLAR_TRANSACTIONS]).toEqual({
        failed: 2,
        replaying: 1,
        replayed: 4,
        discarded: 0,
      });
    });
  });
});
