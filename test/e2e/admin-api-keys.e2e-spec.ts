/**
 * E2E: /admin/api-keys lifecycle (#1513)
 *
 * create → authenticate a machine client with ApiKeyGuard → list shows the key
 * without any secret material. Runs against the real AdminController,
 * ApiKeyService and ApiKeyGuard with an in-memory ApiKey repository; only the
 * admin auth guards are replaced with a token → principal stub.
 */
jest.mock('../../src/auth/guards/jwt-auth.guard', () => ({
  JwtAuthGuard: class JwtAuthGuard {},
}));

import {
  CanActivate,
  Controller,
  ExecutionContext,
  Get,
  INestApplication,
  Req,
  UnauthorizedException,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import * as request from 'supertest';
import { randomUUID } from 'crypto';
import { FindOperator } from 'typeorm';
import { AdminController } from '../../src/admin/controllers/admin.controller';
import { ApiKeyService } from '../../src/auth/services/api-key.service';
import { ApiKeyGuard } from '../../src/auth/guards/api-key.guard';
import { ApiKey, ApiKeyScope } from '../../src/auth/entities/api-key.entity';
import { JwtAuthGuard } from '../../src/auth/guards/jwt-auth.guard';
import { PolicyGuard } from '../../src/rbac/guards/policy.guard';
import { IpAllowlistGuard } from '../../src/common/guards/ip-allowlist.guard';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';

const TOKEN_USERS: Record<string, { userId: string; role: string; organizationId?: string }> = {
  'admin-a': { userId: 'aaaaaaaa-0000-4000-8000-000000000001', role: 'admin', organizationId: TENANT_A },
  'admin-b': { userId: 'bbbbbbbb-0000-4000-8000-000000000001', role: 'admin', organizationId: TENANT_B },
  'tenantless-admin': { userId: 'cccccccc-0000-4000-8000-000000000001', role: 'admin' },
};

class TokenAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest();
    const auth = req.headers.authorization as string | undefined;
    const user = auth?.startsWith('Bearer ') ? TOKEN_USERS[auth.slice(7)] : undefined;
    if (!user) throw new UnauthorizedException();
    req.user = { ...user };
    return true;
  }
}

const allow: CanActivate = { canActivate: () => true };

/** A machine-client route protected only by ApiKeyGuard. */
@Controller('machine')
@UseGuards(ApiKeyGuard)
class MachineController {
  @Get('whoami')
  whoami(@Req() req: any) {
    return { apiKeyId: req.apiKey.id, tenantId: req.user.tenantId };
  }
}

function matches(row: any, where: any): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, expected]) => {
    const actual = row[key];
    if (expected instanceof FindOperator) {
      if (expected.type === 'between') {
        const [from, to] = expected.value as unknown as [Date, Date];
        return actual instanceof Date && actual >= from && actual <= to;
      }
      throw new Error(`Unsupported operator ${expected.type}`);
    }
    return actual === expected;
  });
}

class InMemoryApiKeyRepo {
  rows: ApiKey[] = [];

  create(data: Partial<ApiKey>): ApiKey {
    return { ...(data as ApiKey) };
  }

  async save(entity: ApiKey): Promise<ApiKey> {
    const row = { ...entity, id: entity.id ?? randomUUID(), createdAt: entity.createdAt ?? new Date() };
    this.rows.push(row);
    return { ...row };
  }

  async find(opts: { where?: any } = {}): Promise<ApiKey[]> {
    return this.rows.filter((r) => matches(r, opts.where)).map((r) => ({ ...r }));
  }

  async findOne(opts: { where?: any } = {}): Promise<ApiKey | null> {
    const row = this.rows.find((r) => matches(r, opts.where));
    return row ? { ...row } : null;
  }

  async update(criteria: any, patch: Partial<ApiKey>) {
    const where = typeof criteria === 'string' ? { id: criteria } : criteria;
    const hits = this.rows.filter((r) => matches(r, where));
    hits.forEach((r) => Object.assign(r, patch));
    return { affected: hits.length };
  }
}

describe('Admin API keys (e2e)', () => {
  let app: INestApplication;
  let repo: InMemoryApiKeyRepo;

  beforeEach(async () => {
    repo = new InMemoryApiKeyRepo();

    const moduleRef = await Test.createTestingModule({
      controllers: [AdminController, MachineController],
      providers: [ApiKeyService, ApiKeyGuard, { provide: getRepositoryToken(ApiKey), useValue: repo }],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(new TokenAuthGuard())
      .overrideGuard(PolicyGuard)
      .useValue(allow)
      .overrideGuard(IpAllowlistGuard)
      .useValue(allow)
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
  });

  afterEach(async () => {
    await app?.close();
  });

  const createKey = (token: string, body: Record<string, unknown>) =>
    request(app.getHttpServer())
      .post('/admin/api-keys')
      .set('Authorization', `Bearer ${token}`)
      .send(body);

  it('create → use with ApiKeyGuard → list shows it without the secret', async () => {
    const created = await createKey('admin-a', {
      name: 'HIS integration',
      description: 'Hospital information system',
      scopes: [ApiKeyScope.READ_RECORDS],
    }).expect(201);

    const plaintext: string = created.body.key;
    expect(plaintext).toMatch(/^hsk_[A-Za-z0-9_-]{40,}$/);
    expect(created.body).not.toHaveProperty('keyHash');
    expect(created.body.createdById).toBe(TOKEN_USERS['admin-a'].userId);

    // Stored hashed, never in plaintext, and bound to the creator's tenant.
    expect(repo.rows).toHaveLength(1);
    expect(repo.rows[0].keyHash).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(repo.rows[0])).not.toContain(plaintext);
    expect(repo.rows[0].tenantId).toBe(TENANT_A);

    const used = await request(app.getHttpServer())
      .get('/machine/whoami')
      .set('x-api-key', plaintext)
      .expect(200);
    expect(used.body).toEqual({ apiKeyId: created.body.id, tenantId: TENANT_A });

    const listed = await request(app.getHttpServer())
      .get('/admin/api-keys')
      .set('Authorization', 'Bearer admin-a')
      .expect(200);
    expect(listed.body).toHaveLength(1);
    expect(listed.body[0]).toMatchObject({
      id: created.body.id,
      name: 'HIS integration',
      scopes: [ApiKeyScope.READ_RECORDS],
      isActive: true,
    });
    expect(listed.body[0].lastUsedAt).not.toBeNull();
    expect(listed.body[0]).not.toHaveProperty('key');
    expect(listed.body[0]).not.toHaveProperty('keyHash');
    expect(JSON.stringify(listed.body)).not.toContain(plaintext);
  });

  it('rejects a wrong key at ApiKeyGuard', async () => {
    await request(app.getHttpServer()).get('/machine/whoami').set('x-api-key', 'hsk_nope').expect(401);
  });

  it("does not list or revoke another tenant's keys", async () => {
    const created = await createKey('admin-a', {
      name: 'tenant-a key',
      description: 'a',
      scopes: [ApiKeyScope.READ_PATIENTS],
    }).expect(201);

    const listedB = await request(app.getHttpServer())
      .get('/admin/api-keys')
      .set('Authorization', 'Bearer admin-b')
      .expect(200);
    expect(listedB.body).toEqual([]);

    await request(app.getHttpServer())
      .delete(`/admin/api-keys/${created.body.id}`)
      .set('Authorization', 'Bearer admin-b')
      .expect(404);
    expect(repo.rows[0].isActive).toBe(true);
  });

  it('revoked keys no longer pass ApiKeyGuard', async () => {
    const created = await createKey('admin-a', {
      name: 'to revoke',
      description: 'x',
      scopes: [ApiKeyScope.READ_RECORDS],
    }).expect(201);

    await request(app.getHttpServer())
      .delete(`/admin/api-keys/${created.body.id}`)
      .set('Authorization', 'Bearer admin-a')
      .expect(204);

    await request(app.getHttpServer())
      .get('/machine/whoami')
      .set('x-api-key', created.body.key)
      .expect(401);
  });

  it('lists keys expiring within the window', async () => {
    const soon = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString();
    const later = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString();
    await createKey('admin-a', { name: 'soon', description: 's', scopes: ['read:records'], expiresAt: soon }).expect(201);
    await createKey('admin-a', { name: 'later', description: 'l', scopes: ['read:records'], expiresAt: later }).expect(201);
    await createKey('admin-a', { name: 'never', description: 'n', scopes: ['read:records'] }).expect(201);

    const res = await request(app.getHttpServer())
      .get('/admin/api-keys/expiring-soon?days=30')
      .set('Authorization', 'Bearer admin-a')
      .expect(200);
    expect(res.body.map((k: any) => k.name)).toEqual(['soon']);
    expect(res.body[0].daysUntilExpiry).toBe(5);
    expect(res.body[0]).not.toHaveProperty('key');
  });

  it('rejects duplicate names, past expiry, and tenantless callers', async () => {
    const body = { name: 'dup', description: 'd', scopes: [ApiKeyScope.READ_RECORDS] };
    await createKey('admin-a', body).expect(201);
    await createKey('admin-b', body).expect(409);
    await createKey('admin-a', { ...body, name: 'past', expiresAt: '2000-01-01T00:00:00Z' }).expect(400);
    await createKey('tenantless-admin', { ...body, name: 'other' }).expect(403);
  });
});
