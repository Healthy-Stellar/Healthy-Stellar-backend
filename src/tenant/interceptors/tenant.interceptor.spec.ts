import { CallHandler, ExecutionContext } from '@nestjs/common';
import { of, lastValueFrom } from 'rxjs';
import { TenantInterceptor } from './tenant.interceptor';

/**
 * Regression test for #1491 (closed-but-unfixed #1342):
 * TenantInterceptor must bind search_path / app.current_tenant_id to a single
 * dedicated QueryRunner per request and release it in finalize(), so that
 * interleaved requests for tenants A and B never observe each other's rows.
 */
describe('TenantInterceptor tenant isolation (#1491)', () => {
  interface FakeConnection {
    id: number;
    searchPath: string | null;
    tenantId: string | null;
  }

  class FakeQueryRunner {
    public released = false;
    public readonly connection: FakeConnection;

    constructor(private readonly pool: FakeConnection[]) {
      this.connection = { id: Math.floor(Math.random() * 1e9), searchPath: null, tenantId: null };
    }

    async connect(): Promise<void> {
      this.pool.push(this.connection);
    }

    async query(sql: string, params: unknown[] = []): Promise<unknown> {
      if (sql.startsWith('SET search_path')) {
        const match = sql.match(/SET search_path TO "([^"]+)"/);
        this.connection.searchPath = match ? match[1] : null;
      } else if (sql.includes("set_config('app.current_tenant_id'")) {
        this.connection.tenantId = String(params[0]);
      } else if (sql.includes('RESET search_path')) {
        this.connection.searchPath = null;
      } else if (sql.includes("set_config('app.current_tenant_id', '', false)")) {
        this.connection.tenantId = null;
      }
      return [];
    }

    async release(): Promise<void> {
      this.released = true;
    }
  }

  const makeContext = (tenantId: string): ExecutionContext =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({ tenant: { id: tenantId, schemaName: `tenant_${tenantId}` } }),
      }),
    }) as unknown as ExecutionContext;

  it('routes each request through one dedicated QueryRunner and releases it in finalize()', async () => {
    const pool: FakeConnection[] = [];
    const runners: FakeQueryRunner[] = [];

    const routingDataSource = {
      createQueryRunner: () => {
        const runner = new FakeQueryRunner(pool);
        runners.push(runner);
        return runner;
      },
    };

    const interceptor = new TenantInterceptor(routingDataSource as never);

    const handler: CallHandler = {
      handle: () => of('ok'),
    };

    const result = await lastValueFrom(interceptor.intercept(makeContext('A'), handler));
    expect(result).toBe('ok');
    expect(runners).toHaveLength(1);
    expect(runners[0].released).toBe(true);
    expect(runners[0].connection.searchPath).toBeNull();
    expect(runners[0].connection.tenantId).toBeNull();
  });

  it('interleaved requests for tenants A and B never see each other\'s rows', async () => {
    const pool: FakeConnection[] = [];
    const runners: FakeQueryRunner[] = [];

    const routingDataSource = {
      createQueryRunner: () => {
        const runner = new FakeQueryRunner(pool);
        runners.push(runner);
        return runner;
      },
    };

    const interceptor = new TenantInterceptor(routingDataSource as never);

    const observed: Record<string, { searchPath: string | null; tenantId: string | null }> = {};

    const makeHandler = (label: string): CallHandler => ({
      handle: () =>
        new Promise((resolve) => {
          setTimeout(() => {
            const runner = runners.find((r) => !r.released && r.connection.tenantId !== null);
            observed[label] = {
              searchPath: runner?.connection.searchPath ?? null,
              tenantId: runner?.connection.tenantId ?? null,
            };
            resolve(label);
          }, 10);
        }),
    });

    await Promise.all([
      lastValueFrom(interceptor.intercept(makeContext('A'), makeHandler('A'))),
      lastValueFrom(interceptor.intercept(makeContext('B'), makeHandler('B'))),
    ]);

    expect(observed.A.tenantId).toBe('A');
    expect(observed.A.searchPath).toBe('tenant_A');
    expect(observed.B.tenantId).toBe('B');
    expect(observed.B.searchPath).toBe('tenant_B');

    // Every runner must be released and reset after the request completes.
    expect(runners).toHaveLength(2);
    for (const runner of runners) {
      expect(runner.released).toBe(true);
      expect(runner.connection.searchPath).toBeNull();
      expect(runner.connection.tenantId).toBeNull();
    }
  });
});
