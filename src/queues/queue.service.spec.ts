import { Test, TestingModule } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import { QueueService } from './queue.service';
import { QUEUE_NAMES, JOB_TYPES, JOB_STATUS } from './queue.constants';
import { NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { firstValueFrom, toArray } from 'rxjs';
import { TracingService } from '../common/services/tracing.service';

describe('QueueService', () => {
  let service: QueueService;
  let mockStellarQueue: any;
  let mockContractWritesQueue: any;
  let mockIpfsQueue: any;
  let mockEventIndexingQueue: any;
  let mockEmailQueue: any;
  let mockReportsQueue: any;
  let mockTracingService: any;
  let eventEmitter: EventEmitter2;

  beforeEach(async () => {
    // Mock queues
    mockStellarQueue = {
      add: jest.fn(),
      getJobs: jest.fn(),
      getJob: jest.fn(),
    };

    mockContractWritesQueue = {
      add: jest.fn(),
      getJobs: jest.fn(),
      getJob: jest.fn(),
    };

    mockIpfsQueue = {
      add: jest.fn(),
      getJobs: jest.fn(),
      getJob: jest.fn(),
    };

    mockEventIndexingQueue = {
      add: jest.fn(),
      getJobs: jest.fn(),
      getJob: jest.fn(),
    };

    mockEmailQueue = {
      add: jest.fn(),
      getJobs: jest.fn(),
      getJob: jest.fn(),
    };

    mockReportsQueue = {
      add: jest.fn(),
      getJobs: jest.fn(),
      getJob: jest.fn(),
    };

    eventEmitter = new EventEmitter2();

    // Mock tracing service
    mockTracingService = {
      withSpan: jest.fn(async (name, fn) => {
        const mockSpan = {
          setAttribute: jest.fn(),
          addEvent: jest.fn(),
          end: jest.fn(),
        };
        return fn(mockSpan);
      }),
      getCurrentTraceId: jest.fn(() => 'trace-123'),
      addEvent: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        QueueService,
        {
          provide: getQueueToken(QUEUE_NAMES.STELLAR_TRANSACTIONS),
          useValue: mockStellarQueue,
        },
        {
          provide: getQueueToken(QUEUE_NAMES.CONTRACT_WRITES),
          useValue: mockContractWritesQueue,
        },
        {
          provide: getQueueToken(QUEUE_NAMES.IPFS_UPLOADS),
          useValue: mockIpfsQueue,
        },
        {
          provide: getQueueToken(QUEUE_NAMES.EVENT_INDEXING),
          useValue: mockEventIndexingQueue,
        },
        {
          provide: getQueueToken(QUEUE_NAMES.EMAIL_NOTIFICATIONS),
          useValue: mockEmailQueue,
        },
        {
          provide: getQueueToken(QUEUE_NAMES.REPORTS),
          useValue: mockReportsQueue,
        },
        {
          provide: TracingService,
          useValue: mockTracingService,
        },
        { provide: EventEmitter2, useValue: eventEmitter },
        {
          provide: ConfigService,
          useValue: { getOrThrow: jest.fn().mockReturnValue('test-queue-hmac-secret') },
        },
      ],
    }).compile();

    service = module.get<QueueService>(QueueService);
  });

  describe('dispatchContractWrite', () => {
    it('should dispatch contract write job successfully', async () => {
      const jobData = {
        operationType: JOB_TYPES.ANCHOR_RECORD,
        params: { patientId: '123', cid: 'QmHash' },
        initiatedBy: 'user-456',
        correlationId: 'corr-789',
      };

      const mockJob = {
        id: 'job-001',
        data: jobData,
      };

      mockContractWritesQueue.add.mockResolvedValue(mockJob);

      const result = await service.dispatchContractWrite(jobData);

      expect(result).toEqual({
        jobId: 'job-001',
        correlationId: 'corr-789',
      });

      expect(mockContractWritesQueue.add).toHaveBeenCalledWith(
        JOB_TYPES.ANCHOR_RECORD,
        expect.objectContaining({
          operationType: JOB_TYPES.ANCHOR_RECORD,
          correlationId: 'corr-789',
        }),
        expect.objectContaining({
          jobId: 'corr-789',
          attempts: 3,
          backoff: {
            type: 'exponential',
            delay: 2000,
          },
        }),
      );
    });

    it('should include trace context in job data', async () => {
      const jobData = {
        operationType: JOB_TYPES.GRANT_ACCESS,
        params: { patientId: '123', granteeId: '456', recordId: '789' },
        initiatedBy: 'user-001',
        correlationId: 'corr-001',
      };

      const mockJob = { id: 'job-002', data: jobData };
      mockContractWritesQueue.add.mockResolvedValue(mockJob);

      await service.dispatchContractWrite(jobData);

      const callArgs = mockContractWritesQueue.add.mock.calls[0];
      expect(callArgs[1]).toHaveProperty('traceContext');
      expect(callArgs[1]).toHaveProperty('traceId', 'trace-123');
    });
  });

  describe('dispatchStellarTransaction', () => {
    it('should dispatch Stellar transaction job', async () => {
      const jobData = {
        operationType: JOB_TYPES.REVOKE_ACCESS,
        params: { patientId: '123', granteeId: '456', recordId: '789' },
        initiatedBy: 'user-001',
        correlationId: 'corr-abc',
      };

      const mockJob = { id: 'job-003', data: jobData };
      mockStellarQueue.add.mockResolvedValue(mockJob);

      const result = await service.dispatchStellarTransaction(jobData);

      expect(result).toEqual({
        jobId: 'job-003',
        correlationId: 'corr-abc',
      });

      expect(mockStellarQueue.add).toHaveBeenCalled();
    });
  });

  describe('dispatchIpfsUpload', () => {
    it('should dispatch IPFS upload job', async () => {
      const jobData = {
        correlationId: 'corr-ipfs',
        data: Buffer.from('test data'),
        fileName: 'test.txt',
      };

      const mockJob = { id: 'job-ipfs-001', data: jobData };
      mockIpfsQueue.add.mockResolvedValue(mockJob);

      const result = await service.dispatchIpfsUpload(jobData);

      expect(result).toEqual({
        jobId: 'job-ipfs-001',
        correlationId: 'corr-ipfs',
      });
    });
  });

  describe('dispatchEventIndexing', () => {
    it('should dispatch event indexing job', async () => {
      const jobData = {
        correlationId: 'corr-event',
        eventType: 'ContractEventAnchorRecord',
        contractAddress: 'CAAAA',
        data: { blockHeight: 12345 },
      };

      const mockJob = { id: 'job-event-001', data: jobData };
      mockEventIndexingQueue.add.mockResolvedValue(mockJob);

      const result = await service.dispatchEventIndexing(jobData);

      expect(result).toEqual({
        jobId: 'job-event-001',
        correlationId: 'corr-event',
      });
    });
  });

  // ── Authorized status lookups (#1379 / #1528) ──────────────────────────────

  const OWNER = { userId: 'user-1', tenantId: 'tenant-a' };
  const SAME_TENANT_OTHER_USER = { userId: 'user-2', tenantId: 'tenant-a' };
  const TENANT_ADMIN = { userId: 'admin-1', tenantId: 'tenant-a', isAdmin: true };
  const OTHER_TENANT_ADMIN = { userId: 'admin-9', tenantId: 'tenant-b', isAdmin: true };

  const makeJob = (
    overrides: {
      id?: string;
      state?: string;
      data?: Record<string, any>;
      progress?: number;
      attemptsMade?: number;
      failedReason?: string | null;
      returnvalue?: any;
      timestamp?: number;
      processedOn?: number | null;
      finishedOn?: number | null;
    } = {},
  ): any => ({
    id: overrides.id ?? 'job-001',
    data: {
      correlationId: 'corr-789',
      initiatedBy: OWNER.userId,
      tenantId: OWNER.tenantId,
      ...overrides.data,
    },
    getState: jest.fn().mockResolvedValue(overrides.state ?? 'active'),
    progress: overrides.progress ?? 50,
    attemptsMade: overrides.attemptsMade ?? 0,
    timestamp: overrides.timestamp ?? 1_000_000,
    processedOn: overrides.processedOn ?? 1_000_005,
    finishedOn: overrides.finishedOn ?? null,
    failedReason: overrides.failedReason ?? null,
    returnvalue: overrides.returnvalue ?? null,
  });

  const allQueues = () => [
    mockContractWritesQueue,
    mockStellarQueue,
    mockIpfsQueue,
    mockEventIndexingQueue,
    mockEmailQueue,
    mockReportsQueue,
  ];

  /** Put `job` in the contract-writes queue and leave every other queue empty. */
  const holdJob = (job: any | null) => {
    for (const q of allQueues()) {
      q.getJob.mockResolvedValue(null);
      q.getJobs.mockResolvedValue([]);
    }
    if (job) {
      mockContractWritesQueue.getJob.mockImplementation(async (id: string) =>
        id === job.id ? job : null,
      );
      mockContractWritesQueue.getJobs.mockResolvedValue([job]);
    }
  };

  describe('getAuthorizedJobStatusById', () => {
    it('returns status, result and error to the job owner', async () => {
      holdJob(makeJob({ state: 'completed', progress: 100, returnvalue: { txHash: 'h' } }));

      const result = await service.getAuthorizedJobStatusById('job-001', OWNER);

      expect(result).toEqual(
        expect.objectContaining({
          jobId: 'job-001',
          correlationId: 'corr-789',
          status: JOB_STATUS.COMPLETED,
          progress: 100,
          result: { txHash: 'h' },
          error: null,
        }),
      );
    });

    it('404s for another user in the same tenant', async () => {
      holdJob(makeJob());
      await expect(
        service.getAuthorizedJobStatusById('job-001', SAME_TENANT_OTHER_USER),
      ).rejects.toThrow(NotFoundException);
    });

    it('404s for the owner id presented under a different tenant', async () => {
      holdJob(makeJob());
      await expect(
        service.getAuthorizedJobStatusById('job-001', {
          userId: OWNER.userId,
          tenantId: 'tenant-b',
        }),
      ).rejects.toThrow(NotFoundException);
    });

    it('lets an admin of the job tenant see status metadata only', async () => {
      holdJob(makeJob({ state: 'failed', failedReason: 'boom', returnvalue: { secret: 1 } }));

      const result = await service.getAuthorizedJobStatusById('job-001', TENANT_ADMIN);

      expect(result.status).toBe(JOB_STATUS.FAILED);
      expect(result).not.toHaveProperty('result');
      expect(result).not.toHaveProperty('error');
    });

    it('404s for an admin of another tenant', async () => {
      holdJob(makeJob());
      await expect(
        service.getAuthorizedJobStatusById('job-001', OTHER_TENANT_ADMIN),
      ).rejects.toThrow(NotFoundException);
    });

    it('404s for a caller without identity, and for jobs dispatched without an owner', async () => {
      holdJob(makeJob());
      await expect(service.getAuthorizedJobStatusById('job-001', {})).rejects.toThrow(
        NotFoundException,
      );

      holdJob(makeJob({ data: { initiatedBy: undefined } }));
      await expect(service.getAuthorizedJobStatusById('job-001', OWNER)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('404s when the job is in no queue, and tolerates a queue erroring', async () => {
      holdJob(null);
      mockStellarQueue.getJob.mockRejectedValue(new Error('redis down'));

      await expect(service.getAuthorizedJobStatusById('missing', OWNER)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('maps BullMQ states to public statuses', async () => {
      const cases = [
        ['waiting', JOB_STATUS.PENDING],
        ['delayed', JOB_STATUS.PENDING],
        ['active', JOB_STATUS.PROCESSING],
        ['completed', JOB_STATUS.COMPLETED],
        ['failed', JOB_STATUS.FAILED],
      ];
      for (const [state, expected] of cases) {
        holdJob(makeJob({ state }));
        const result = await service.getAuthorizedJobStatusById('job-001', OWNER);
        expect(result.status).toBe(expected);
      }
    });

    it('includes the failure reason for the owner of a failed job', async () => {
      holdJob(makeJob({ state: 'failed', failedReason: 'Contract call timeout', attemptsMade: 3 }));

      const result = await service.getAuthorizedJobStatusById('job-001', OWNER);

      expect(result.status).toBe(JOB_STATUS.FAILED);
      expect(result.error).toBe('Contract call timeout');
      expect(result.result).toBeNull();
      expect(result.attempts).toBe(3);
    });

    it('never exposes the job params', async () => {
      holdJob(makeJob({ data: { params: { patientId: 'p-1' } } }));
      const result = await service.getAuthorizedJobStatusById('job-001', OWNER);
      expect(result).not.toHaveProperty('params');
      expect(JSON.stringify(result)).not.toContain('p-1');
    });
  });

  describe('getAuthorizedJobStatus (by correlation ID)', () => {
    it("finds the owner's job in whichever queue holds it", async () => {
      holdJob(null);
      mockIpfsQueue.getJobs.mockResolvedValue([
        makeJob({ id: 'job-ipfs', data: { correlationId: 'corr-ipfs' }, state: 'completed' }),
      ]);

      const result = await service.getAuthorizedJobStatus('corr-ipfs', OWNER);

      expect(result).toEqual(
        expect.objectContaining({ jobId: 'job-ipfs', correlationId: 'corr-ipfs' }),
      );
    });

    it('404s for another user in the same tenant', async () => {
      holdJob(makeJob());
      await expect(
        service.getAuthorizedJobStatus('corr-789', SAME_TENANT_OTHER_USER),
      ).rejects.toThrow(NotFoundException);
    });

    it('404s when no job has the correlation ID', async () => {
      holdJob(makeJob());
      await expect(service.getAuthorizedJobStatus('corr-nope', OWNER)).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('deprecated unscoped lookups', () => {
    it('getJobStatusById / getJobStatus without a caller report every job as not found', async () => {
      holdJob(makeJob());
      await expect(service.getJobStatusById('job-001')).rejects.toThrow(NotFoundException);
      await expect(service.getJobStatus('corr-789')).rejects.toThrow(NotFoundException);
    });
  });

  describe('subscribeToAuthorizedJob', () => {
    const eventName = 'job.job-001.status';
    const flush = () => new Promise((resolve) => setImmediate(resolve));

    it('rejects before any stream exists when the caller may not see the job', async () => {
      holdJob(makeJob());

      await expect(
        service.subscribeToAuthorizedJob('job-001', SAME_TENANT_OTHER_USER),
      ).rejects.toThrow(NotFoundException);
      expect(eventEmitter.listenerCount(eventName)).toBe(0);
    });

    it('emits the current status and completes at once for a finished job', async () => {
      holdJob(makeJob({ state: 'completed' }));

      const stream = await service.subscribeToAuthorizedJob('job-001', OWNER);
      const statuses = await firstValueFrom(stream.pipe(toArray()));

      expect(statuses.map((s) => s.status)).toEqual([JOB_STATUS.COMPLETED]);
      expect(eventEmitter.listenerCount(eventName)).toBe(0);
    });

    it('streams lifecycle updates and completes when the job ends', async () => {
      const job = makeJob({ state: 'active' });
      holdJob(job);

      const stream = await service.subscribeToAuthorizedJob('job-001', OWNER);
      const seen: string[] = [];
      let completed = false;
      stream.subscribe({ next: (s) => seen.push(s.status), complete: () => (completed = true) });
      await flush();

      job.getState.mockResolvedValue('completed');
      eventEmitter.emit(eventName, { jobId: 'job-001', status: 'COMPLETED' });
      await flush();

      expect(seen[0]).toBe(JOB_STATUS.PROCESSING);
      expect(seen[seen.length - 1]).toBe(JOB_STATUS.COMPLETED);
      expect(completed).toBe(true);
      expect(eventEmitter.listenerCount(eventName)).toBe(0);
    });

    it('reports the terminal event even when the finished job was already removed', async () => {
      holdJob(makeJob({ state: 'active' }));

      const stream = await service.subscribeToAuthorizedJob('job-001', OWNER);
      const seen: any[] = [];
      let completed = false;
      stream.subscribe({ next: (s) => seen.push(s), complete: () => (completed = true) });
      await flush();

      holdJob(null); // removeOnComplete
      eventEmitter.emit(eventName, { status: 'COMPLETED', result: { ok: true } });
      await flush();

      const last = seen[seen.length - 1];
      expect(last.status).toBe(JOB_STATUS.COMPLETED);
      expect(last.result).toEqual({ ok: true });
      expect(completed).toBe(true);
    });

    it('does not leak the result to a tenant admin when the job was removed', async () => {
      holdJob(makeJob({ state: 'active' }));

      const stream = await service.subscribeToAuthorizedJob('job-001', TENANT_ADMIN);
      const seen: any[] = [];
      stream.subscribe({ next: (s) => seen.push(s) });
      await flush();

      holdJob(null);
      eventEmitter.emit(eventName, { status: 'COMPLETED', result: { secret: 1 } });
      await flush();

      expect(seen[seen.length - 1].status).toBe(JOB_STATUS.COMPLETED);
      expect(seen[seen.length - 1]).not.toHaveProperty('result');
    });

    it('removes its event listener when the client unsubscribes', async () => {
      holdJob(makeJob({ state: 'active' }));

      const stream = await service.subscribeToAuthorizedJob('job-001', OWNER);
      const subscription = stream.subscribe();
      await flush();
      expect(eventEmitter.listenerCount(eventName)).toBe(1);

      subscription.unsubscribe();
      expect(eventEmitter.listenerCount(eventName)).toBe(0);
    });
  });
});
