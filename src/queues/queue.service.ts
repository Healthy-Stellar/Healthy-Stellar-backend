import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue, Job } from 'bullmq';
import { Observable } from 'rxjs';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { context, propagation, trace } from '@opentelemetry/api';
import { ConfigService } from '@nestjs/config';
import { QUEUE_NAMES, JOB_STATUS } from './queue.constants';
import { StellarTransactionJobDto } from './dto/stellar-transaction-job.dto';
import { TracingService } from '../common/services/tracing.service';
import { signQueuePayload } from './queue-payload.util';

interface JobDispatchResult {
  jobId: string;
  correlationId: string;
}

/**
 * Identity of the caller on whose behalf a job is dispatched. Persisted on the
 * job payload so that status lookups can be scoped to the owner / tenant.
 */
export interface JobOwnerContext {
  initiatedBy?: string;
  tenantId?: string;
}

/**
 * Caller context used when reading job status. `isAdmin` indicates the caller
 * is an admin of `tenantId`.
 */
export interface JobAccessContext {
  userId?: string;
  tenantId?: string;
  isAdmin?: boolean;
}

@Injectable()
export class QueueService {
  private readonly logger = new Logger(QueueService.name);
  private readonly tracer = trace.getTracer('healthy-stellar-backend');

  constructor(
    @InjectQueue(QUEUE_NAMES.STELLAR_TRANSACTIONS)
    private stellarQueue: Queue,
    @InjectQueue(QUEUE_NAMES.CONTRACT_WRITES)
    private contractWritesQueue: Queue,
    @InjectQueue(QUEUE_NAMES.IPFS_UPLOADS)
    private ipfsQueue: Queue,
    @InjectQueue(QUEUE_NAMES.EVENT_INDEXING)
    private eventIndexingQueue: Queue,
    @InjectQueue(QUEUE_NAMES.EMAIL_NOTIFICATIONS)
    private emailQueue: Queue,
    @InjectQueue(QUEUE_NAMES.REPORTS)
    private reportsQueue: Queue,
    private readonly tracingService: TracingService,
    private readonly eventEmitter: EventEmitter2,
    private readonly configService: ConfigService,
  ) {}

  private signedPayload(data: Record<string, any>): Record<string, any> {
    const secret = this.configService.getOrThrow<string>('QUEUE_HMAC_SECRET');
    return { ...data, _sig: signQueuePayload(data, secret) };
  }

  /**
   * Merge ownership metadata into the job payload before signing.
   */
  private withOwner(
    data: Record<string, any>,
    owner?: JobOwnerContext,
  ): Record<string, any> {
    return {
      ...data,
      initiatedBy: owner?.initiatedBy ?? data.initiatedBy,
      tenantId: owner?.tenantId ?? data.tenantId,
    };
  }

  /**
   * Determine whether the caller may access the given job:
   *  - the owner: `job.data.initiatedBy === caller.userId` AND the job belongs
   *    to the caller's tenant (`job.data.tenantId === caller.tenantId`, where a
   *    job dispatched without a tenant is only visible to a caller without one);
   *  - an admin: only jobs of the admin's own tenant.
   * Everyone else — including other users of the same tenant — is denied.
   */
  private canAccessJob(job: Job, access?: JobAccessContext): boolean {
    const jobOwner = job.data?.initiatedBy;
    const jobTenant = job.data?.tenantId ?? null;
    const callerTenant = access?.tenantId ?? null;

    if (access?.isAdmin && callerTenant && jobTenant && callerTenant === jobTenant) {
      return true;
    }

    return (
      !!access?.userId && !!jobOwner && access.userId === jobOwner && jobTenant === callerTenant
    );
  }

  private isJobOwner(job: Job, access?: JobAccessContext): boolean {
    return !!access?.userId && access.userId === job.data?.initiatedBy;
  }

  /**
   * Dispatch Soroban contract write operation to background queue
   */
  async dispatchContractWrite(
    jobData: StellarTransactionJobDto,
    owner?: JobOwnerContext,
  ): Promise<JobDispatchResult> {
    return this.tracingService.withSpan('queue.dispatch.contractWrite', async (span) => {
      span.setAttribute('queue.name', QUEUE_NAMES.CONTRACT_WRITES);
      span.setAttribute('queue.operation_type', jobData.operationType);
      span.setAttribute('queue.correlation_id', jobData.correlationId);

      // Extract and enrich trace context
      const traceContext: Record<string, string> = {};
      propagation.inject(context.active(), traceContext);

      const enrichedJobData = this.signedPayload(
        this.withOwner(
          {
            ...jobData,
            traceContext,
            traceId: this.tracingService.getCurrentTraceId(),
          },
          owner,
        ),
      );

      const job = await this.contractWritesQueue.add(
        jobData.operationType,
        enrichedJobData,
        {
          jobId: jobData.correlationId,
          attempts: 3,
          backoff: {
            type: 'exponential',
            delay: 2000,
          },
          removeOnComplete: true,
          removeOnFail: true,
        },
      );

      span.setAttribute('queue.job_id', job.id || 'unknown');
      this.tracingService.addEvent('queue.job.dispatched', {
        'queue.job_id': job.id,
        'queue.queue_name': QUEUE_NAMES.CONTRACT_WRITES,
        'queue.correlation_id': jobData.correlationId,
      });

      this.logger.log(
        `Dispatched contract write job - jobId: ${job.id}, operationType: ${jobData.operationType}, correlation: ${jobData.correlationId}`,
      );

      return {
        jobId: job.id!,
        correlationId: jobData.correlationId,
      };
    });
  }

  /**
   * Dispatch Stellar transaction to background queue
   */
  async dispatchStellarTransaction(
    jobData: StellarTransactionJobDto,
    owner?: JobOwnerContext,
  ): Promise<JobDispatchResult> {
    return this.tracingService.withSpan(
      'queue.dispatch.stellarTransaction',
      async (span) => {
        span.setAttribute('queue.name', QUEUE_NAMES.STELLAR_TRANSACTIONS);
        span.setAttribute('queue.operation_type', jobData.operationType);
        span.setAttribute('queue.correlation_id', jobData.correlationId);

        // Extract trace context for propagation
        const traceContext: Record<string, string> = {};
        propagation.inject(context.active(), traceContext);

        // Add trace context to job data
        const enrichedJobData = this.signedPayload(
          this.withOwner(
            {
              ...jobData,
              traceContext,
              traceId: this.tracingService.getCurrentTraceId(),
            },
            owner,
          ),
        );

        const job = await this.stellarQueue.add(
          jobData.operationType,
          enrichedJobData,
          {
            jobId: jobData.correlationId,
            attempts: 3,
            backoff: {
              type: 'exponential',
              delay: 2000,
            },
            removeOnComplete: true,
            removeOnFail: true,
          },
        );

        span.setAttribute('queue.job_id', job.id || 'unknown');
        this.tracingService.addEvent('queue.job.dispatched', {
          'queue.job_id': job.id,
          'queue.correlation_id': jobData.correlationId,
        });

        this.logger.log(
          `Dispatched ${jobData.operationType} job ${job.id} (correlation: ${jobData.correlationId})`,
        );

        return {
          jobId: job.id!,
          correlationId: jobData.correlationId,
        };
      },
    );
  }

  /**
   * Dispatch IPFS upload to background queue
   */
  async dispatchIpfsUpload(
    jobData: any,
    owner?: JobOwnerContext,
  ): Promise<JobDispatchResult> {
    return this.tracingService.withSpan('queue.dispatch.ipfsUpload', async (span) => {
      span.setAttribute('queue.name', QUEUE_NAMES.IPFS_UPLOADS);
      span.setAttribute('queue.correlation_id', jobData.correlationId);

      const traceContext: Record<string, string> = {};
      propagation.inject(context.active(), traceContext);

      const enrichedJobData = this.signedPayload(
        this.withOwner(
          {
            ...jobData,
            traceContext,
            traceId: this.tracingService.getCurrentTraceId(),
          },
          owner,
        ),
      );

      const job = await this.ipfsQueue.add('upload', enrichedJobData, {
        jobId: jobData.correlationId,
        attempts: 3,
        backoff: {
          type: 'exponential',
          delay: 2000,
        },
        removeOnComplete: true,
        removeOnFail: true,
      });

      span.setAttribute('queue.job_id', job.id || 'unknown');
      this.logger.log(
        `Dispatched IPFS upload job ${job.id} (correlation: ${jobData.correlationId})`,
      );

      return {
        jobId: job.id!,
        correlationId: jobData.correlationId,
      };
    });
  }

  /**
   * Dispatch event indexing job to background queue
   */
  async dispatchEventIndexing(
    jobData: any,
    owner?: JobOwnerContext,
  ): Promise<JobDispatchResult> {
    return this.tracingService.withSpan(
      'queue.dispatch.eventIndexing',
      async (span) => {
        span.setAttribute('queue.name', QUEUE_NAMES.EVENT_INDEXING);
        span.setAttribute('queue.correlation_id', jobData.correlationId);

        const traceContext: Record<string, string> = {};
        propagation.inject(context.active(), traceContext);

        const enrichedJobData = this.signedPayload(
          this.withOwner(
            {
              ...jobData,
              traceContext,
              traceId: this.tracingService.getCurrentTraceId(),
            },
            owner,
          ),
        );

        const job = await this.eventIndexingQueue.add(
          'indexEvent',
          enrichedJobData,
          {
            jobId: jobData.correlationId,
            attempts: 3,
            backoff: {
              type: 'exponential',
              delay: 2000,
            },
            removeOnComplete: true,
            removeOnFail: true,
          },
        );

        span.setAttribute('queue.job_id', job.id || 'unknown');
        this.logger.log(
          `Dispatched event indexing job ${job.id} (correlation: ${jobData.correlationId})`,
        );

        return {
          jobId: job.id!,
          correlationId: jobData.correlationId,
        };
      },
    );
  }

  private get allQueues(): Queue[] {
    return [
      this.contractWritesQueue,
      this.stellarQueue,
      this.ipfsQueue,
      this.eventIndexingQueue,
      this.emailQueue,
      this.reportsQueue,
    ];
  }

  /** Load a job by ID from whichever queue holds it, or null. */
  private async findJobById(jobId: string): Promise<Job | null> {
    for (const queue of this.allQueues) {
      try {
        const job = await queue.getJob(jobId);
        if (job) return job;
      } catch (error) {
        this.logger.debug(
          `Error looking up job ${jobId} in queue ${queue.name}: ${(error as Error).message}`,
        );
      }
    }
    return null;
  }

  /** Load a job by the correlation ID it was dispatched with, or null. */
  private async findJobByCorrelationId(correlationId: string): Promise<Job | null> {
    for (const queue of this.allQueues) {
      try {
        const jobs = await queue.getJobs(['waiting', 'active', 'completed', 'failed']);
        const job = jobs.find((j) => j?.data?.correlationId === correlationId);
        if (job) return job;
      } catch (error) {
        this.logger.debug(
          `Error searching jobs in queue ${queue.name}: ${(error as Error).message}`,
        );
      }
    }
    return null;
  }

  /**
   * Load a job and authorize the caller for it. A job the caller may not see
   * is reported exactly like a missing one (404), so job IDs of other users
   * can't be probed.
   */
  private async loadAuthorizedJob(jobId: string, caller: JobAccessContext): Promise<Job> {
    const job = await this.findJobById(jobId);
    if (!job || !this.canAccessJob(job, caller)) {
      throw new NotFoundException(`Job with ID ${jobId} not found`);
    }
    return job;
  }

  /**
   * Status of a job by job ID, for the job's owner (or an admin of its tenant).
   * @throws NotFoundException when the job doesn't exist or the caller may not see it
   */
  async getAuthorizedJobStatusById(jobId: string, caller: JobAccessContext): Promise<any> {
    const job = await this.loadAuthorizedJob(jobId, caller);
    return this.buildJobStatusResponse(job, caller);
  }

  /**
   * Status of a job by correlation ID, for the job's owner (or an admin of its tenant).
   * @throws NotFoundException when the job doesn't exist or the caller may not see it
   */
  async getAuthorizedJobStatus(correlationId: string, caller: JobAccessContext): Promise<any> {
    const job = await this.findJobByCorrelationId(correlationId);
    if (!job || !this.canAccessJob(job, caller)) {
      throw new NotFoundException(`Job with correlation ID ${correlationId} not found`);
    }
    return this.buildJobStatusResponse(job, caller);
  }

  /**
   * Live status updates for a job the caller may see.
   *
   * Authorization happens before the stream is returned, so an unauthorized
   * caller gets a 404 rather than an open stream. The stream emits the
   * current status, then a status per job lifecycle event, and completes when
   * the job reaches COMPLETED or FAILED (or disappears from the queue).
   * Unsubscribing removes the event listener.
   */
  async subscribeToAuthorizedJob(
    jobId: string,
    caller: JobAccessContext,
  ): Promise<Observable<any>> {
    const job = await this.loadAuthorizedJob(jobId, caller);
    const initialStatus = await this.buildJobStatusResponse(job, caller);
    const isOwner = this.isJobOwner(job, caller);
    const eventName = `job.${jobId}.status`;

    return new Observable<any>((subscriber) => {
      let closed = false;
      let lastStatus = initialStatus;
      // Serialize refreshes so statuses are emitted in event order.
      let pending: Promise<void> = Promise.resolve();

      const stop = () => {
        closed = true;
        this.eventEmitter.removeListener(eventName, listener);
      };

      const emit = (status: any) => {
        if (closed) return;
        lastStatus = status;
        subscriber.next(status);
        if (this.isTerminalStatus(status?.status)) {
          stop();
          subscriber.complete();
        }
      };

      const refresh = async (event?: { status?: string; result?: unknown; error?: unknown }) => {
        if (closed) return;
        try {
          // Re-check access on every read: ownership is part of the job payload.
          emit(await this.getAuthorizedJobStatusById(jobId, caller));
        } catch (err) {
          if (closed) return;
          if (!(err instanceof NotFoundException)) {
            stop();
            subscriber.error(err);
            return;
          }
          // Jobs are removed on completion (removeOnComplete/removeOnFail), so
          // the terminal event may arrive after the job is gone: report it from
          // the event payload instead of leaving the client hanging.
          if (this.isTerminalStatus(event?.status)) {
            emit({
              ...lastStatus,
              status: event.status,
              completedAt: lastStatus?.completedAt ?? new Date().toISOString(),
              ...(isOwner ? { result: event.result ?? null, error: event.error ?? null } : {}),
            });
          } else {
            stop();
            subscriber.complete();
          }
        }
      };

      const listener = (event?: { status?: string }) => {
        pending = pending.then(() => refresh(event));
      };

      this.eventEmitter.on(eventName, listener);
      emit(initialStatus);
      // Catch any transition between the initial read and the listener registering.
      if (!closed) listener();

      return stop;
    });
  }

  /**
   * Get job status by job ID.
   * @deprecated Use getAuthorizedJobStatusById(); without an access context every job is reported as not found.
   */
  async getJobStatusById(jobId: string, access?: JobAccessContext): Promise<any> {
    return this.getAuthorizedJobStatusById(jobId, access ?? {});
  }

  /**
   * Get job status by correlation ID (legacy support).
   * @deprecated Use getAuthorizedJobStatus(); without an access context every job is reported as not found.
   */
  async getJobStatus(correlationId: string, access?: JobAccessContext): Promise<any> {
    return this.getAuthorizedJobStatus(correlationId, access ?? {});
  }

  private isTerminalStatus(status: unknown): boolean {
    return status === JOB_STATUS.COMPLETED || status === JOB_STATUS.FAILED;
  }

  /**
   * Build normalized job status response — params field is intentionally omitted
   * to prevent PHI/sensitive contract data from leaking via the status API.
   *
   * When the caller is not the job owner (e.g. a tenant admin viewing another
   * user's job), only status/progress metadata is returned; result and error
   * payloads are withheld.
   */
  private async buildJobStatusResponse(
    job: Job,
    access?: JobAccessContext,
  ): Promise<any> {
    const state = await job.getState();
    const progress = job.progress || 0;
    const failedReason = job.failedReason;
    const isOwner = !!access?.userId && access.userId === job.data?.initiatedBy;

    const base = {
      jobId: job.id,
      correlationId: job.data.correlationId,
      status: this.mapJobState(state),
      progress: typeof progress === 'number' ? progress : 0,
      attempts: job.attemptsMade,
      createdAt: new Date(job.timestamp).toISOString(),
      startedAt: job.processedOn ? new Date(job.processedOn).toISOString() : null,
      completedAt: job.finishedOn
        ? new Date(job.finishedOn).toISOString()
        : null,
    };

    if (!isOwner) {
      return base;
    }

    return {
      ...base,
      error: failedReason || null,
      result: job.returnvalue || null,
    };
  }

  /**
   * Map internal BullMQ job state to public status
   */
  private mapJobState(state: string): string {
    const stateMap: Record<string, string> = {
      waiting: JOB_STATUS.PENDING,
      paused: JOB_STATUS.PENDING,
      active: JOB_STATUS.PROCESSING,
      completed: JOB_STATUS.COMPLETED,
      failed: JOB_STATUS.FAILED,
      delayed: JOB_STATUS.PENDING,
    };
    return stateMap[state] || state.toUpperCase();
  }
}
