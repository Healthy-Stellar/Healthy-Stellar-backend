/**
 * Authz e2e tests for QueueController (/jobs) — #1379 / #1528.
 *
 * Uses the real QueueController and QueueService; only the BullMQ queues are
 * in-memory fakes. A job is visible to its owner (same user and tenant) and to
 * admins of its tenant; everyone else gets 404, indistinguishable from a
 * missing job.
 */
import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { getQueueToken } from '@nestjs/bullmq';
import * as request from 'supertest';
import { QueueController } from '../src/queues/queue.controller';
import { QueueService } from '../src/queues/queue.service';
import { QUEUE_NAMES } from '../src/queues/queue.constants';
import { TracingService } from '../src/common/services/tracing.service';
import { UserRole } from '../src/auth/entities/user.entity';
import {
  asUser,
  createGuardedControllerApp,
  OTHER_TENANT,
  TEST_TENANT,
} from './utils/guarded-controller-app';

const owner = { userId: 'owner-1', role: UserRole.PATIENT };
const colleague = { userId: 'colleague-1', role: UserRole.PHYSICIAN };
const tenantAdmin = { userId: 'admin-1', role: UserRole.ADMIN };
const otherTenantAdmin = { userId: 'admin-2', role: UserRole.ADMIN, organizationId: OTHER_TENANT };

interface FakeJob {
  id: string;
  data: Record<string, unknown>;
  state: string;
  progress: number;
  attemptsMade: number;
  timestamp: number;
  processedOn: number | null;
  finishedOn: number | null;
  failedReason: string | null;
  returnvalue: unknown;
}

function fakeQueue(name: string, jobs: FakeJob[]) {
  const asBullJob = (job: FakeJob) => ({ ...job, getState: async () => job.state });
  return {
    name,
    getJob: async (id: string) => {
      const job = jobs.find((j) => j.id === id);
      return job ? asBullJob(job) : undefined;
    },
    getJobs: async () => jobs.map(asBullJob),
    add: async () => {
      throw new Error('not used in this test');
    },
  };
}

describe('Job status authorization (e2e)', () => {
  let app: INestApplication;

  const exportJob: FakeJob = {
    id: 'job-export-1',
    data: {
      correlationId: 'corr-export-1',
      initiatedBy: owner.userId,
      tenantId: TEST_TENANT,
      params: { patientId: 'phi-patient-id' },
    },
    state: 'completed',
    progress: 100,
    attemptsMade: 1,
    timestamp: Date.UTC(2026, 0, 1),
    processedOn: Date.UTC(2026, 0, 1, 0, 0, 1),
    finishedOn: Date.UTC(2026, 0, 1, 0, 0, 5),
    failedReason: null,
    returnvalue: { downloadUrl: 'https://example.invalid/export.zip' },
  };

  beforeAll(async () => {
    const queueProviders = Object.values(QUEUE_NAMES).map((name) => ({
      provide: getQueueToken(name),
      useValue: fakeQueue(name, name === QUEUE_NAMES.REPORTS ? [exportJob] : []),
    }));

    app = await createGuardedControllerApp(QueueController, [
      QueueService,
      ...queueProviders,
      { provide: EventEmitter2, useValue: new EventEmitter2() },
      { provide: ConfigService, useValue: { getOrThrow: () => 'test-secret' } },
      {
        provide: TracingService,
        useValue: { withSpan: (_n: string, fn: any) => fn({}), getCurrentTraceId: () => 't' },
      },
    ]);
  });

  afterAll(async () => {
    await app.close();
  });

  describe('GET /jobs/:jobId', () => {
    it('returns 401 without authentication', async () => {
      await request(app.getHttpServer()).get('/jobs/job-export-1').expect(401);
    });

    it('returns 200 with the result to the job owner', async () => {
      const res = await request(app.getHttpServer())
        .get('/jobs/job-export-1')
        .set(asUser(owner))
        .expect(200);

      expect(res.body).toMatchObject({
        jobId: 'job-export-1',
        correlationId: 'corr-export-1',
        status: 'COMPLETED',
        result: { downloadUrl: 'https://example.invalid/export.zip' },
      });
      expect(JSON.stringify(res.body)).not.toContain('phi-patient-id');
    });

    it('returns 404 to another user in the same tenant', async () => {
      const res = await request(app.getHttpServer())
        .get('/jobs/job-export-1')
        .set(asUser(colleague))
        .expect(404);

      expect(JSON.stringify(res.body)).not.toContain('export.zip');
    });

    it('returns status without the result to an admin of the job tenant', async () => {
      const res = await request(app.getHttpServer())
        .get('/jobs/job-export-1')
        .set(asUser(tenantAdmin))
        .expect(200);

      expect(res.body.status).toBe('COMPLETED');
      expect(res.body.result).toBeUndefined();
    });

    it('returns 404 to an admin of another tenant', async () => {
      await request(app.getHttpServer())
        .get('/jobs/job-export-1')
        .set(asUser(otherTenantAdmin, OTHER_TENANT))
        .expect(404);
    });

    it('returns 404 for a job that does not exist', async () => {
      await request(app.getHttpServer()).get('/jobs/nope').set(asUser(owner)).expect(404);
    });
  });

  describe('GET /jobs/correlation/:correlationId', () => {
    it('returns 200 to the job owner', async () => {
      const res = await request(app.getHttpServer())
        .get('/jobs/correlation/corr-export-1')
        .set(asUser(owner))
        .expect(200);

      expect(res.body.jobId).toBe('job-export-1');
    });

    it('returns 404 to another user in the same tenant', async () => {
      await request(app.getHttpServer())
        .get('/jobs/correlation/corr-export-1')
        .set(asUser(colleague))
        .expect(404);
    });
  });

  describe('GET /jobs/:jobId/stream (SSE)', () => {
    it('returns HTTP 404, not an open stream, to another user in the same tenant', async () => {
      const res = await request(app.getHttpServer())
        .get('/jobs/job-export-1/stream')
        .set(asUser(colleague))
        .expect(404);

      expect(res.headers['content-type']).not.toMatch(/text\/event-stream/);
    });

    it('streams the status to the owner and ends the stream once the job is finished', async () => {
      const res = await request(app.getHttpServer())
        .get('/jobs/job-export-1/stream')
        .set(asUser(owner))
        .buffer(true)
        .parse((response, callback) => {
          let body = '';
          response.on('data', (chunk: Buffer) => (body += chunk.toString()));
          response.on('end', () => callback(null, body));
        })
        .expect(200);

      expect(res.headers['content-type']).toMatch(/text\/event-stream/);
      expect(res.body).toContain('"status":"COMPLETED"');
    });
  });
});
