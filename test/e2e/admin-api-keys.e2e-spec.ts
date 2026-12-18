/**
 * #1513 — /admin/api-keys end to end: an admin creates a key, a machine client
 * uses it through the real ApiKeyGuard, and listing shows it without the secret.
 *
 * Runs the real AdminController, ApiKeyService and ApiKeyGuard over an
 * in-memory ApiKey repository. JWT auth is replaced by a token table, and the
 * IP allowlist / policy guards are allowed through (they are tested elsewhere).
 */
jest.mock('../../src/auth/guards/jwt-auth.guard', () => ({
  JwtAuthGuard: class JwtAuthGuard {},
}));
jest.mock('../../src/rbac/guards/policy.guard', () => ({
  POLICY_KEY: 'policy',
  RESOURCE_KEY: 'resource',
  ACTION_KEY: 'action',
  PolicyGuard: class PolicyGuard {},
}));
jest.mock('../../src/rbac/decorators/policy.decorator', () => ({
  RequireAdmin: () => () => undefined,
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
import { AdminController } from '../../src/admin/controllers/admin.controller';
import { ApiKeyService } from '../../src/auth/services/api-key.service';
import { ApiKeyGuard } from '../../src/auth/guards/api-key.guard';
import { ApiKeyScopes } from '../../src/auth/decorators/api-key-scopes.decorator';
import { ApiKey, ApiKeyScope } from '../../src/auth/entities/api-key.entity';
import { JwtAuthGuard } from '../../src/auth/guards/jwt-auth.guard';
import { PolicyGuard } from '../../src/rbac/guards/policy.guard';
import { IpAllowlistGuard } from '../../src/common/guards/ip-allowlist.guard';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';

const TOKEN_USERS: Record<string, { userId: string; organizationId?: string }> = {
  'admin-a': { userId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', organizationId: TENANT_A },
  'admin-b': { userId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', organizationId: TENANT_B },
  'tenantless-admin': { userId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' },
};

class TokenAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest();
    const token = (req.headers.authorization as string | undefined)?.replace(/^Bearer /, '');
    const user = token ? TOKEN_USERS[token] : undefined;
    if (!user) throw new UnauthorizedException('Invalid or expired authentication token');
    req.user = { ...user };
    return true;
  }
}

const allow: CanActivate = { canActivate: () => true };

/** Stand-in for a machine-client route protected by API keys. */
@Controller('machine')
@UseGuards(ApiKeyGuard)
class MachineController {
  @Get('records')
  @ApiKeyScopes(ApiKeyScope.READ_RECORDS)
  read(@Req() req: any) {
    return { apiKeyId: req.apiKey.id, tenantId: req.user.tenantId };
  }

  @Get('patients')
  @ApiKeyScopes(ApiKeyScope.READ_PATIENTS)
  patients() {
    return { ok: true };
  }
}

/** Minimal in-memory stand-in for Repository<ApiKey>. */
class InMemoryApiKeyRepo {
  rows: (ApiKey & { deletedAt: Date | null })[] = [];

  private matches(row: any, where: Record<string, any> = {}): boolean {
    return Object.entries(where).every(([key, expected]) => {
      const actual = row[key];
      if (expected && typeof expected === 'object' && 'type' in expected) {
        if (expected.type === 'between') {
          const [from, to] = expected.value;
          return actual != null && actual >= from && actual <= to;
        }
        throw new Error(`Unsupported operator ${expected.type}`);
      }
      return actual === expected;
    });
  }

  private visible(withDeleted?: boolean) {
    return this.rows.filter((r) => withDeleted || !r.deletedAt);
  }

  create(data: Partial<ApiKey>): ApiKey {
    return { ...data } as ApiKey;
  }

  async save(entity: ApiKey): Promise<ApiKey> {
    const row = {
      lastUsedAt: null,
      lastUsedByIp: null,
      deletedAt: null,
      createdAt: new Date(),
      ...entity,
      id: entity.id ?? randomUUID(),
    };
    this.rows.push(row as any);
    return { ...row } as ApiKey;
  }

  async findOne(opts: { where: Record<string, any>; withDeleted?: boolean }) {
    const row = this.visible(opts.withDeleted).find((r) => this.matches(r, opts.where));
    return row ? { ...row } : null;
  }

  async find(opts: { where: Record<string, any> }) {
    return this.visible().filter((r) => this.matches(r, opts.where)).map((r) => ({ ...r }));
  }

  async update(id: string, patch: Partial<ApiKey>) {
    const row = this.rows.find((r) => r.id === id);
    if (row) Object.assign(row, patch);
    return { affected: row ? 1 : 0 };
  }

  async softDelete(id: string) {
    return this.update(id, { deletedAt: new Date() } as any);
  }
}

describe('Admin API keys (e2e) — #1513', () => {
  let app: INestApplication;
  let repo: InMemoryApiKeyRepo;

  beforeEach(async () => {
    repo = new InMemoryApiKeyRepo();

    const moduleRef = await Test.createTestingModule({
      controllers: [AdminController, MachineController],
      providers: [
        ApiKeyService,
        ApiKeyGuard,
        { provide: getRepositoryToken(ApiKey), useValue: repo },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useClass(TokenAuthGuard)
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
    await app.close();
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
    expect(plaintext).toMatch(/^hsk_[0-9a-f]{64}$/);
    expect(created.body).not.toHaveProperty('keyHash');

    // Hashed at rest: the stored row never holds the plaintext.
    expect(repo.rows).toHaveLength(1);
    expect(repo.rows[0].keyHash).toHaveLength(64);
    expect(JSON.stringify(repo.rows)).not.toContain(plaintext);
    expect(repo.rows[0].tenantId).toBe(TENANT_A);

    // A machine client can use it, and inherits the key's tenant.
    const used = await request(app.getHttpServer())
      .get('/machine/records')
      .set('x-api-key', plaintext)
      .expect(200);
    expect(used.body).toEqual({ apiKeyId: created.body.id, tenantId: TENANT_A });

    // ...but only within its scopes.
    await request(app.getHttpServer())
      .get('/machine/patients')
      .set('x-api-key', plaintext)
      .expect(401);

    const listed = await request(app.getHttpServer())
      .get('/admin/api-keys')
      .set('Authorization', 'Bearer admin-a')
      .expect(200);

    expect(listed.body).toHaveLength(1);
    expect(listed.body[0]).toMatchObject({
      id: created.body.id,
      name: 'HIS integration',
      isActive: true,
      lastUsedAt: expect.any(String),
    });
    expect(listed.body[0]).not.toHaveProperty('key');
    expect(listed.body[0]).not.toHaveProperty('keyHash');
    expect(JSON.stringify(listed.body)).not.toContain(plaintext);
    expect(JSON.stringify(listed.body)).not.toContain(repo.rows[0].keyHash);
  });

  it('rejects a wrong key', async () => {
    await request(app.getHttpServer())
      .get('/machine/records')
      .set('x-api-key', 'hsk_not-a-real-key')
      .expect(401);
  });

  it("scopes list, expiring-soon and revoke to the caller's tenant", async () => {
    const inSevenDays = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    const inSixtyDays = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000).toISOString();

    const a = await createKey('admin-a', {
      name: 'tenant-a key',
      description: 'a',
      scopes: [ApiKeyScope.READ_RECORDS],
      expiresAt: inSevenDays,
    }).expect(201);
    await createKey('admin-a', {
      name: 'tenant-a long-lived',
      description: 'a',
      scopes: [ApiKeyScope.READ_RECORDS],
      expiresAt: inSixtyDays,
    }).expect(201);
    await createKey('admin-b', {
      name: 'tenant-b key',
      description: 'b',
      scopes: [ApiKeyScope.READ_RECORDS],
      expiresAt: inSevenDays,
    }).expect(201);

    const listB = await request(app.getHttpServer())
      .get('/admin/api-keys')
      .set('Authorization', 'Bearer admin-b')
      .expect(200);
    expect(listB.body.map((k: any) => k.name)).toEqual(['tenant-b key']);

    const expiringA = await request(app.getHttpServer())
      .get('/admin/api-keys/expiring-soon?days=30')
      .set('Authorization', 'Bearer admin-a')
      .expect(200);
    expect(expiringA.body).toHaveLength(1);
    expect(expiringA.body[0]).toMatchObject({ name: 'tenant-a key', daysUntilExpiry: 7 });
    expect(expiringA.body[0]).not.toHaveProperty('keyHash');

    // Tenant B cannot revoke tenant A's key.
    await request(app.getHttpServer())
      .delete(`/admin/api-keys/${a.body.id}`)
      .set('Authorization', 'Bearer admin-b')
      .expect(404);

    await request(app.getHttpServer())
      .delete(`/admin/api-keys/${a.body.id}`)
      .set('Authorization', 'Bearer admin-a')
      .expect(204);

    // A revoked key stops working at once.
    await request(app.getHttpServer())
      .get('/machine/records')
      .set('x-api-key', a.body.key)
      .expect(401);
  });

  it('rejects a duplicate name with 409', async () => {
    const body = { name: 'dup', description: 'd', scopes: [ApiKeyScope.READ_RECORDS] };
    await createKey('admin-a', body).expect(201);
    await createKey('admin-a', body).expect(409);
  });

  it('rejects invalid input with 400', async () => {
    await createKey('admin-a', { name: 'x', description: 'd', scopes: [] }).expect(400);
    await createKey('admin-a', { name: 'x', description: 'd', scopes: ['admin:all'] }).expect(400);
  });

  it('refuses an admin without a tenant', async () => {
    await createKey('tenantless-admin', {
      name: 'x',
      description: 'd',
      scopes: [ApiKeyScope.READ_RECORDS],
    }).expect(403);
    await request(app.getHttpServer())
      .get('/admin/api-keys')
      .set('Authorization', 'Bearer tenantless-admin')
      .expect(403);
  });
});
