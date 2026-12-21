import { createHash } from 'crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ApiKeyService, API_KEY_PREFIX } from './api-key.service';
import { ApiKey, ApiKeyScope } from '../entities/api-key.entity';
import { AuditAction } from '../../common/audit/audit-log.entity';

const TENANT_A = 'tenant-a';
const ADMIN_ID = 'admin-1';

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

function makeRepo() {
  return {
    findOne: jest.fn().mockResolvedValue(null),
    find: jest.fn().mockResolvedValue([]),
    create: jest.fn((data: Partial<ApiKey>) => ({ ...data })),
    save: jest.fn(async (entity: Partial<ApiKey>) => ({
      id: 'key-1',
      createdAt: new Date('2026-01-01T00:00:00Z'),
      lastUsedAt: null,
      lastUsedByIp: null,
      ...entity,
    })),
    update: jest.fn().mockResolvedValue({ affected: 1 }),
    softDelete: jest.fn().mockResolvedValue({ affected: 1 }),
  };
}

describe('ApiKeyService — admin management', () => {
  let repo: ReturnType<typeof makeRepo>;
  let audit: { log: jest.Mock };
  let service: ApiKeyService;

  beforeEach(() => {
    repo = makeRepo();
    audit = { log: jest.fn().mockResolvedValue(undefined) };
    service = new ApiKeyService(repo as any, audit as any);
  });

  describe('createApiKey', () => {
    const dto = {
      name: 'HIS integration',
      description: 'Hospital information system',
      scopes: [ApiKeyScope.READ_RECORDS, ApiKeyScope.READ_RECORDS],
    };

    it('stores only the hash, returns the plaintext once and scopes the key to the tenant', async () => {
      const result = await service.createApiKey(dto, ADMIN_ID, TENANT_A, '10.0.0.1', 'jest');

      expect(result.key).toMatch(new RegExp(`^${API_KEY_PREFIX}[0-9a-f]{64}$`));

      const stored = repo.create.mock.calls[0][0];
      expect(stored.keyHash).toBe(sha256(result.key));
      expect(JSON.stringify(stored)).not.toContain(result.key);
      expect(stored).toMatchObject({
        tenantId: TENANT_A,
        createdById: ADMIN_ID,
        isActive: true,
        expiresAt: null,
        scopes: [ApiKeyScope.READ_RECORDS],
      });

      expect(result).not.toHaveProperty('keyHash');
      expect(result).toMatchObject({ id: 'key-1', name: dto.name, isActive: true });
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.API_KEY_CREATED,
          actorId: ADMIN_ID,
          resourceId: 'key-1',
          tenantId: TENANT_A,
          ipAddress: '10.0.0.1',
        }),
      );
    });

    it('generates a different key each time', async () => {
      const a = await service.createApiKey({ ...dto, name: 'a' }, ADMIN_ID, TENANT_A);
      const b = await service.createApiKey({ ...dto, name: 'b' }, ADMIN_ID, TENANT_A);
      expect(a.key).not.toBe(b.key);
    });

    it('rejects a name that is already taken, including by a revoked key', async () => {
      repo.findOne.mockResolvedValue({ id: 'existing' });

      await expect(service.createApiKey(dto, ADMIN_ID, TENANT_A)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(repo.findOne).toHaveBeenCalledWith({ where: { name: dto.name }, withDeleted: true });
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('rejects an expiry in the past', async () => {
      await expect(
        service.createApiKey({ ...dto, expiresAt: '2000-01-01T00:00:00Z' }, ADMIN_ID, TENANT_A),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('requires a tenant', async () => {
      await expect(service.createApiKey(dto, ADMIN_ID, undefined as any)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('still returns the key when the audit write fails', async () => {
      audit.log.mockRejectedValue(new Error('audit down'));
      await expect(service.createApiKey(dto, ADMIN_ID, TENANT_A)).resolves.toHaveProperty('key');
    });

    it('works without an AuditService', async () => {
      const bare = new ApiKeyService(repo as any);
      await expect(bare.createApiKey(dto, ADMIN_ID, TENANT_A)).resolves.toHaveProperty('key');
    });
  });

  describe('listApiKeys', () => {
    it("queries only the caller's tenant and never returns the hash", async () => {
      repo.find.mockResolvedValue([
        { id: 'k1', name: 'one', keyHash: 'secret-hash', tenantId: TENANT_A, scopes: [] },
      ]);

      const result = await service.listApiKeys(TENANT_A);

      expect(repo.find).toHaveBeenCalledWith({
        where: { tenantId: TENANT_A },
        order: { createdAt: 'DESC' },
      });
      expect(result).toHaveLength(1);
      expect(result[0]).not.toHaveProperty('keyHash');
      expect(result[0]).not.toHaveProperty('tenantId');
      expect(JSON.stringify(result)).not.toContain('secret-hash');
    });

    it('requires a tenant', async () => {
      await expect(service.listApiKeys('')).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('getExpiringSoon', () => {
    it('returns active tenant keys expiring within the window with days remaining', async () => {
      const expiresAt = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000 - 60_000);
      repo.find.mockResolvedValue([{ id: 'k1', name: 'one', expiresAt, scopes: [] }]);

      const result = await service.getExpiringSoon(TENANT_A, 14);

      const query = repo.find.mock.calls[0][0];
      expect(query.where).toMatchObject({ tenantId: TENANT_A, isActive: true });
      const [from, to] = query.where.expiresAt.value;
      expect(to.getTime() - from.getTime()).toBe(14 * 24 * 60 * 60 * 1000);
      expect(query.order).toEqual({ expiresAt: 'ASC' });
      expect(result[0]).toMatchObject({ id: 'k1', daysUntilExpiry: 5 });
    });
  });

  describe('revokeApiKey', () => {
    it("deactivates and soft-deletes a key of the caller's tenant", async () => {
      repo.findOne.mockResolvedValue({ id: 'k1', tenantId: TENANT_A });

      await service.revokeApiKey('k1', ADMIN_ID, TENANT_A, '10.0.0.1', 'jest');

      expect(repo.findOne).toHaveBeenCalledWith({ where: { id: 'k1', tenantId: TENANT_A } });
      expect(repo.update).toHaveBeenCalledWith('k1', { isActive: false });
      expect(repo.softDelete).toHaveBeenCalledWith('k1');
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: AuditAction.API_KEY_REVOKED, resourceId: 'k1' }),
      );
    });

    it("reports another tenant's key as not found", async () => {
      repo.findOne.mockResolvedValue(null);

      await expect(service.revokeApiKey('k-other', ADMIN_ID, TENANT_A)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(repo.update).not.toHaveBeenCalled();
    });
  });
});
