jest.mock('../auth/guards/jwt-auth.guard', () => ({
  JwtAuthGuard: class MockJwtAuthGuard {},
}));

import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';
import { DlqController } from './dlq.controller';
import { DlqJobsController } from './dlq-jobs.controller';
import { DlqService } from './dlq.service';
import { RolesGuard } from '../auth/guards/roles.guard';
import { UserRole } from '../auth/entities/user.entity';

describe('DLQ controller authorization', () => {
  const guard = new RolesGuard(new Reflector());
  const controllers = [DlqController, DlqJobsController];

  function contextFor(controller: object, role: UserRole): ExecutionContext {
    return {
      getClass: () => controller,
      getHandler: () => () => undefined,
      switchToHttp: () => ({
        getRequest: () => ({ user: { role } }),
      }),
    } as ExecutionContext;
  }

  it.each(controllers)('%p denies tenant admins', (controller) => {
    expect(() => guard.canActivate(contextFor(controller, UserRole.ADMIN))).toThrow(
      ForbiddenException,
    );
  });

  it.each(controllers)('%p allows platform super admins', (controller) => {
    expect(guard.canActivate(contextFor(controller, UserRole.SUPER_ADMIN))).toBe(true);
  });
});

describe('DLQ controller replay force flag forwarding', () => {
  let replayMock: jest.Mock;
  let dlqController: DlqController;
  let dlqJobsController: DlqJobsController;
  const req = { user: { email: 'superadmin@example.com' } } as unknown as Request;

  beforeEach(() => {
    replayMock = jest.fn().mockResolvedValue({
      dlqId: 'uuid-1',
      jobId: 'job-1',
      queueName: 'stellar-transactions',
      newBullJobId: 'dlq:uuid-1:0',
    });
    const dlqService = { replay: replayMock } as unknown as DlqService;
    dlqController = new DlqController(dlqService);
    dlqJobsController = new DlqJobsController(dlqService);
  });

  it('DlqController.replay defaults force to false', async () => {
    await dlqController.replay('uuid-1', false, undefined, req);
    expect(replayMock).toHaveBeenCalledWith('uuid-1', 'superadmin@example.com', false);
  });

  it('DlqController.replay forwards force=true from query param', async () => {
    await dlqController.replay('uuid-1', true, undefined, req);
    expect(replayMock).toHaveBeenCalledWith('uuid-1', 'superadmin@example.com', true);
  });

  it('DlqController.replay forwards force=true from request body', async () => {
    await dlqController.replay('uuid-1', false, { force: true }, req);
    expect(replayMock).toHaveBeenCalledWith('uuid-1', 'superadmin@example.com', true);
  });

  it('DlqJobsController.replayJob defaults force to false', async () => {
    await dlqJobsController.replayJob('uuid-1', false, undefined, req);
    expect(replayMock).toHaveBeenCalledWith('uuid-1', 'superadmin@example.com', false);
  });

  it('DlqJobsController.replayJob forwards force=true from query or body', async () => {
    await dlqJobsController.replayJob('uuid-1', true, undefined, req);
    await dlqJobsController.replayJob('uuid-1', false, { force: true }, req);
    expect(replayMock).toHaveBeenNthCalledWith(1, 'uuid-1', 'superadmin@example.com', true);
    expect(replayMock).toHaveBeenNthCalledWith(2, 'uuid-1', 'superadmin@example.com', true);
  });

  it('falls back to req.user.userId when email is not present', async () => {
    const userIdReq = { user: { userId: 'superadmin-uuid' } } as unknown as Request;
    await dlqController.replay('uuid-1', false, undefined, userIdReq);
    await dlqJobsController.replayJob('uuid-1', false, undefined, userIdReq);
    expect(replayMock).toHaveBeenNthCalledWith(1, 'uuid-1', 'superadmin-uuid', false);
    expect(replayMock).toHaveBeenNthCalledWith(2, 'uuid-1', 'superadmin-uuid', false);
  });
});
