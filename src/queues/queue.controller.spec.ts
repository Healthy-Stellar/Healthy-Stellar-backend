import { Test, TestingModule } from '@nestjs/testing';
import { QueueController } from './queue.controller';
import { QueueService } from './queue.service';
import { NotFoundException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { JOB_STATUS } from './queue.constants';
import { firstValueFrom, of, toArray } from 'rxjs';

/** Authenticated request as JwtAuthGuard leaves it. */
const REQ = { user: { id: 'user-1', organizationId: 'tenant-a', role: 'physician' } };
/** Caller context the controller derives from REQ. */
const CALLER = { userId: 'user-1', tenantId: 'tenant-a', isAdmin: false };

describe('QueueController', () => {
  let controller: QueueController;
  let mockQueueService: any;
  let mockJwtService: any;

  beforeEach(async () => {
    mockQueueService = {
      getAuthorizedJobStatusById: jest.fn(),
      getAuthorizedJobStatus: jest.fn(),
      subscribeToAuthorizedJob: jest.fn(),
    };

    mockJwtService = {
      verify: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [QueueController],
      providers: [
        {
          provide: QueueService,
          useValue: mockQueueService,
        },
        {
          provide: JwtService,
          useValue: mockJwtService,
        },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: jest.fn(() => true) })
      .compile();

    controller = module.get<QueueController>(QueueController);
  });

  describe('getJobStatus', () => {
    it('should return job status by ID', async () => {
      const mockStatus = {
        jobId: 'job-123',
        correlationId: 'corr-456',
        status: JOB_STATUS.PROCESSING,
        progress: 50,
        attempts: 1,
        error: null,
        result: null,
        createdAt: '2026-03-28T10:00:00Z',
        startedAt: '2026-03-28T10:00:05Z',
        completedAt: null,
      };

      mockQueueService.getAuthorizedJobStatusById.mockResolvedValue(mockStatus);

      const result = await controller.getJobStatus('job-123', REQ);

      expect(result).toEqual(mockStatus);
      expect(mockQueueService.getAuthorizedJobStatusById).toHaveBeenCalledWith('job-123', CALLER);
    });

    it('should return formatted response with all fields', async () => {
      const rawStatus = {
        jobId: 'job-001',
        correlationId: 'corr-001',
        status: JOB_STATUS.COMPLETED,
        progress: 100,
        attempts: 1,
        error: null,
        result: { status: 'success', txHash: 'hash123' },
        createdAt: '2026-03-28T10:00:00Z',
        startedAt: '2026-03-28T10:00:05Z',
        completedAt: '2026-03-28T10:00:15Z',
      };

      mockQueueService.getAuthorizedJobStatusById.mockResolvedValue(rawStatus);

      const result = await controller.getJobStatus('job-001', REQ);

      expect(result.jobId).toBe('job-001');
      expect(result.status).toBe(JOB_STATUS.COMPLETED);
      expect(result.progress).toBe(100);
      expect(result.result).toEqual({ status: 'success', txHash: 'hash123' });
    });

    it('should throw NotFoundException when job not found', async () => {
      mockQueueService.getAuthorizedJobStatusById.mockRejectedValue(
        new NotFoundException('Job not found'),
      );

      await expect(controller.getJobStatus('non-existent', REQ)).rejects.toThrow(NotFoundException);
    });

    it('should handle job in PENDING state', async () => {
      const pendingStatus = {
        jobId: 'job-pending',
        correlationId: 'corr-pending',
        status: JOB_STATUS.PENDING,
        progress: 0,
        attempts: 0,
        error: null,
        result: null,
        createdAt: '2026-03-28T10:00:00Z',
        startedAt: null,
        completedAt: null,
      };

      mockQueueService.getAuthorizedJobStatusById.mockResolvedValue(pendingStatus);

      const result = await controller.getJobStatus('job-pending', REQ);

      expect(result.status).toBe(JOB_STATUS.PENDING);
      expect(result.progress).toBe(0);
      expect(result.startedAt).toBeNull();
    });

    it('should handle failed jobs with error message', async () => {
      const failedStatus = {
        jobId: 'job-failed',
        correlationId: 'corr-failed',
        status: JOB_STATUS.FAILED,
        progress: 45,
        attempts: 3,
        error: 'Contract simulation failed',
        result: null,
        createdAt: '2026-03-28T10:00:00Z',
        startedAt: '2026-03-28T10:00:05Z',
        completedAt: '2026-03-28T10:01:00Z',
      };

      mockQueueService.getAuthorizedJobStatusById.mockResolvedValue(failedStatus);

      const result = await controller.getJobStatus('job-failed', REQ);

      expect(result.status).toBe(JOB_STATUS.FAILED);
      expect(result.error).toBe('Contract simulation failed');
      expect(result.attempts).toBe(3);
      expect(result.result).toBeNull();
    });
  });

  describe('getJobStatusByCorrelationId', () => {
    it('should return job status by correlation ID', async () => {
      const mockStatus = {
        jobId: 'job-789',
        correlationId: 'corr-456',
        status: JOB_STATUS.COMPLETED,
        progress: 100,
        attempts: 1,
        error: null,
        result: { txHash: 'hash-abc' },
        createdAt: '2026-03-28T10:00:00Z',
        startedAt: '2026-03-28T10:00:05Z',
        completedAt: '2026-03-28T10:00:15Z',
      };

      mockQueueService.getAuthorizedJobStatus.mockResolvedValue(mockStatus);

      const result = await controller.getJobStatusByCorrelationId('corr-456', REQ);

      expect(result).toEqual(mockStatus);
      expect(mockQueueService.getAuthorizedJobStatus).toHaveBeenCalledWith('corr-456', CALLER);
    });

    it('should throw NotFoundException for non-existent correlation ID', async () => {
      mockQueueService.getAuthorizedJobStatus.mockRejectedValue(
        new NotFoundException('Job not found'),
      );

      await expect(controller.getJobStatusByCorrelationId('non-existent', REQ)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('should search across all queues', async () => {
      const mockStatus = {
        jobId: 'job-multi-queue',
        correlationId: 'corr-multi',
        status: JOB_STATUS.PROCESSING,
        progress: 60,
        attempts: 1,
        error: null,
        result: null,
        createdAt: '2026-03-28T10:00:00Z',
        startedAt: '2026-03-28T10:00:05Z',
        completedAt: null,
      };

      mockQueueService.getAuthorizedJobStatus.mockResolvedValue(mockStatus);

      const result = await controller.getJobStatusByCorrelationId('corr-multi', REQ);

      expect(result.jobId).toBe('job-multi-queue');
      expect(mockQueueService.getAuthorizedJobStatus).toHaveBeenCalledWith('corr-multi', CALLER);
    });
  });

  describe('Response formatting', () => {
    it('should format status response with correct types', async () => {
      const mockStatus = {
        jobId: 'job-fmt',
        correlationId: 'corr-fmt',
        status: JOB_STATUS.PROCESSING,
        progress: 75,
        attempts: 2,
        error: null,
        result: { key: 'value' },
        createdAt: '2026-03-28T10:00:00Z',
        startedAt: '2026-03-28T10:00:05Z',
        completedAt: null,
      };

      mockQueueService.getAuthorizedJobStatusById.mockResolvedValue(mockStatus);

      const result = await controller.getJobStatus('job-fmt', REQ);

      expect(typeof result.jobId).toBe('string');
      expect(typeof result.correlationId).toBe('string');
      expect(typeof result.status).toBe('string');
      expect(typeof result.progress).toBe('number');
      expect(typeof result.attempts).toBe('number');
      expect(result.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    });

    it('should preserve result data structure', async () => {
      const complexResult = {
        status: 'success',
        operation: 'anchorRecord',
        patientId: 'pat-123',
        cid: 'Qm...',
        txHash: 'hash-123',
        timestamp: '2026-03-28T10:00:15Z',
        blockHeight: 12345,
      };

      const mockStatus = {
        jobId: 'job-complex',
        correlationId: 'corr-complex',
        status: JOB_STATUS.COMPLETED,
        progress: 100,
        attempts: 1,
        error: null,
        result: complexResult,
        createdAt: '2026-03-28T10:00:00Z',
        startedAt: '2026-03-28T10:00:05Z',
        completedAt: '2026-03-28T10:00:15Z',
      };

      mockQueueService.getAuthorizedJobStatusById.mockResolvedValue(mockStatus);

      const result = await controller.getJobStatus('job-complex', REQ);

      expect(result.result).toEqual(complexResult);
      expect(result.result.blockHeight).toBe(12345);
    });

    it('should handle null/undefined fields in result', async () => {
      const mockStatus = {
        jobId: 'job-null',
        correlationId: 'corr-null',
        status: JOB_STATUS.PENDING,
        progress: 0,
        attempts: 0,
        error: null,
        result: null,
        createdAt: '2026-03-28T10:00:00Z',
        startedAt: null,
        completedAt: null,
      };

      mockQueueService.getAuthorizedJobStatusById.mockResolvedValue(mockStatus);

      const result = await controller.getJobStatus('job-null', REQ);

      expect(result.error).toBeNull();
      expect(result.result).toBeNull();
      expect(result.startedAt).toBeNull();
      expect(result.completedAt).toBeNull();
    });
  });

  describe('Error handling', () => {
    it('should provide helpful error message for missing jobs', async () => {
      mockQueueService.getAuthorizedJobStatusById.mockRejectedValue(
        new NotFoundException(
          `Job with ID 'missing-job' not found. Job may have completed and been removed from queue.`,
        ),
      );

      try {
        await controller.getJobStatus('missing-job', REQ);
        fail('Should have thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(NotFoundException);
        expect((error as NotFoundException).message).toContain('may have completed');
      }
    });

    it('should handle service errors gracefully', async () => {
      const serviceError = new Error('Redis connection failed');
      mockQueueService.getAuthorizedJobStatusById.mockRejectedValue(serviceError);

      await expect(controller.getJobStatus('job-123', REQ)).rejects.toThrow(
        'Redis connection failed',
      );
    });
  });

  describe('HTTP Response Codes', () => {
    it('should return 200 OK for successful status query', async () => {
      const mockStatus = {
        jobId: 'job-ok',
        correlationId: 'corr-ok',
        status: JOB_STATUS.COMPLETED,
        progress: 100,
        attempts: 1,
        error: null,
        result: { txHash: 'hash' },
        createdAt: '2026-03-28T10:00:00Z',
        startedAt: '2026-03-28T10:00:05Z',
        completedAt: '2026-03-28T10:00:15Z',
      };

      mockQueueService.getAuthorizedJobStatusById.mockResolvedValue(mockStatus);

      // Controller uses @HttpCode(HttpStatus.OK) by default
      const result = await controller.getJobStatus('job-ok', REQ);
      expect(result).toBeDefined();
    });

    it('should eventually return 404 when job not found', async () => {
      mockQueueService.getAuthorizedJobStatusById.mockRejectedValue(
        new NotFoundException('Job not found'),
      );

      await expect(controller.getJobStatus('not-found', REQ)).rejects.toThrow(NotFoundException);
    });
  });
  describe('caller context', () => {
    it('uses the principal tenant (organizationId) and flags admins', async () => {
      mockQueueService.getAuthorizedJobStatusById.mockResolvedValue({ jobId: 'job-1' });

      await controller.getJobStatus('job-1', {
        user: { sub: 'admin-1', organizationId: 'tenant-a', tenantId: 'ignored', role: 'ADMIN' },
      });

      expect(mockQueueService.getAuthorizedJobStatusById).toHaveBeenCalledWith('job-1', {
        userId: 'admin-1',
        tenantId: 'tenant-a',
        isAdmin: true,
      });
    });

    it('falls back to tenantId when organizationId is absent', async () => {
      mockQueueService.getAuthorizedJobStatus.mockResolvedValue({ jobId: 'job-1' });

      await controller.getJobStatusByCorrelationId('corr-1', {
        user: { userId: 'user-9', tenantId: 'tenant-z', roles: ['patient'] },
      });

      expect(mockQueueService.getAuthorizedJobStatus).toHaveBeenCalledWith('corr-1', {
        userId: 'user-9',
        tenantId: 'tenant-z',
        isAdmin: false,
      });
    });
  });

  describe('streamJobStatus', () => {
    it('authorizes via the service and maps statuses to SSE messages', async () => {
      mockQueueService.subscribeToAuthorizedJob.mockResolvedValue(
        of(
          { jobId: 'job-1', status: JOB_STATUS.PROCESSING, progress: 10 },
          { jobId: 'job-1', status: JOB_STATUS.COMPLETED, progress: 100, result: { ok: true } },
        ),
      );

      const stream = await controller.streamJobStatus('job-1', REQ);
      const messages = await firstValueFrom(stream.pipe(toArray()));

      expect(mockQueueService.subscribeToAuthorizedJob).toHaveBeenCalledWith('job-1', CALLER);
      expect(messages.map((m: any) => m.data.status)).toEqual([
        JOB_STATUS.PROCESSING,
        JOB_STATUS.COMPLETED,
      ]);
      expect((messages[1] as any).data.result).toEqual({ ok: true });
    });

    it('rejects (HTTP 404) instead of opening a stream for an unauthorized caller', async () => {
      mockQueueService.subscribeToAuthorizedJob.mockRejectedValue(
        new NotFoundException('Job with ID job-1 not found'),
      );

      await expect(controller.streamJobStatus('job-1', REQ)).rejects.toThrow(NotFoundException);
    });
  });
});
