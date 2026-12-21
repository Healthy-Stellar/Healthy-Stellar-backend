import { CallHandler, ExecutionContext, UnprocessableEntityException } from '@nestjs/common';
import { of, firstValueFrom } from 'rxjs';
import { TenantContext } from '../tenant/context/tenant.context';
import { IdempotencyInterceptor } from './idempotency.interceptor';

describe('IdempotencyInterceptor', () => {
  const tenant = { tenantId: 'tenant-a', tenantSlug: 'a', schemaName: 'tenant_a' };
  const headers = { 'idempotency-key': 'key' };

  function fixture(req: object, response?: object) {
    const manager = { findOne: jest.fn().mockResolvedValue(response ?? null), insert: jest.fn() };
    const runner = {
      manager, connect: jest.fn(), startTransaction: jest.fn(), query: jest.fn(),
      commitTransaction: jest.fn(), release: jest.fn(),
    };
    const repo = { upsert: jest.fn() };
    const service = new IdempotencyInterceptor(repo as any, { createQueryRunner: () => runner } as any);
    const res = { statusCode: 201, status: jest.fn(), getHeader: jest.fn(), setHeader: jest.fn() };
    const context = { switchToHttp: () => ({
      getRequest: () => ({ method: 'POST', path: '/payments', headers, ...req }),
      getResponse: () => res,
    }) } as unknown as ExecutionContext;
    const next: CallHandler = { handle: jest.fn(() => of({ id: 'payment' })) };
    return { service, context, next, manager, res };
  }

  it.each([
    [{ user: { userId: 'jwt-user' }, medicalUser: { id: 'medical' } }, 'jwt-user'],
    [{ medicalUser: { id: 'medical' } }, 'medical'],
  ])('claims the key under the verified principal', async (principal, userId) => {
    const { service, context, next, manager } = fixture(principal);
    await TenantContext.run(tenant, async () => firstValueFrom(await service.intercept(context, next)));
    expect(manager.insert).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      key: `tenant-a:${userId}:key`,
    }));
  });

  it('rejects a keyed mutation without an authenticated principal', async () => {
    const { service, context, next } = fixture({});
    await expect(TenantContext.run(tenant, () => service.intercept(context, next)))
      .rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(next.handle).not.toHaveBeenCalled();
  });
});
