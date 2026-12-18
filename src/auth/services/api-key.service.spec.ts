import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { createHash } from 'crypto';
import { ApiKeyService } from './api-key.service';
import { ApiKey, ApiKeyScope } from '../entities/api-key.entity';

const TENANT = 'tenant-a';

function makeRepo() {
  return {
    findOne: jest.fn().mockResolvedValue(null),
    find: jest.fn().mockResolvedValue([]),
    create: jest.fn((data) => ({ ...data })),
    save: jest.fn(async (e) => ({ ...e, id: 'key-1', createdAt: new Date('2026-01-01') })),
    update: jest.fn().mockResolvedValue({ affected: 1 }),
  };
}

describe('ApiKeyService admin operations', () => {
  let repo: ReturnType<typeof makeRepo>;
  let service: ApiKeyService;

  beforeEach(() => {
    repo = makeRepo();
    service = new ApiKeyService(repo as any);
  });

  describe('createApiKey', () => {
    const dto = { name: 'HIS', description: 'integration', scopes: [ApiKeyScope.READ_RECORDS] };

    it('stores only the SHA-256 hash, scoped to the tenant, and returns the plaintext once', async () => {
      const res = await service.createApiKey(dto, 'admin-1', TENANT, '127.0.0.1', 'jest');

      const stored = repo.save.mock.calls[0][0] as ApiKey;
      expect(stored.tenantId).toBe(TENANT);
      expect(stored.createdById).toBe('admin-1');
      expect(stored.keyHash).toBe(createHash('sha256').update(res.key).digest('hex'));
      expect(Object.values(stored)).not.toContain(res.key);
      expect(res).not.toHaveProperty('keyHash');
      expect(res.key.startsWith('hsk_')).toBe(true);
    });

    it('generates a distinct key every time', async () => {
      const a = await service.createApiKey(dto, 'admin-1', TENANT);
      repo.findOne.mockResolvedValue(null);
      const b = await service.createApiKey({ ...dto, name: 'other' }, 'admin-1', TENANT);
      expect(a.key).not.toBe(b.key);
    });

    it('rejects a duplicate name', async () => {
      repo.findOne.mockResolvedValue({ id: 'existing' });
      await expect(service.createApiKey(dto, 'admin-1', TENANT)).rejects.toBeInstanceOf(ConflictException);
    });

    it('maps a unique-constraint race to 409', async () => {
      repo.save.mockRejectedValue(Object.assign(new Error('dup'), { code: '23505' }));
      await expect(service.createApiKey(dto, 'admin-1', TENANT)).rejects.toBeInstanceOf(ConflictException);
    });

    it('rejects an expiry in the past and a missing tenant', async () => {
      await expect(
        service.createApiKey({ ...dto, expiresAt: '2000-01-01T00:00:00Z' }, 'admin-1', TENANT),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.createApiKey(dto, 'admin-1', undefined as any)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });
  });

  it('listApiKeys filters by tenant and strips key material', async () => {
    repo.find.mockResolvedValue([
      { id: 'k1', name: 'n', keyHash: 'secret-hash', tenantId: TENANT, scopes: [], isActive: true },
    ]);
    const res = await service.listApiKeys(TENANT);
    expect(repo.find).toHaveBeenCalledWith(expect.objectContaining({ where: { tenantId: TENANT } }));
    expect(res[0]).not.toHaveProperty('keyHash');
    expect(res[0]).not.toHaveProperty('tenantId');
  });

  it('getExpiringSoon only queries active keys in the tenant within the window', async () => {
    const expiresAt = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
    repo.find.mockResolvedValue([{ id: 'k1', expiresAt, scopes: [], keyHash: 'h' }]);
    const res = await service.getExpiringSoon(TENANT, 7);
    const where = repo.find.mock.calls[0][0].where;
    expect(where).toMatchObject({ tenantId: TENANT, isActive: true });
    expect(where.expiresAt.type).toBe('between');
    expect(res[0].daysUntilExpiry).toBe(2);
    expect(res[0]).not.toHaveProperty('keyHash');
  });

  describe('revokeApiKey', () => {
    it('deactivates a key in the tenant', async () => {
      repo.findOne.mockResolvedValue({ id: 'k1', isActive: true, tenantId: TENANT });
      await service.revokeApiKey('k1', TENANT, 'admin-1');
      expect(repo.findOne).toHaveBeenCalledWith({ where: { id: 'k1', tenantId: TENANT } });
      expect(repo.update).toHaveBeenCalledWith({ id: 'k1', tenantId: TENANT }, { isActive: false });
    });

    it("404s for another tenant's key", async () => {
      repo.findOne.mockResolvedValue(null);
      await expect(service.revokeApiKey('k1', TENANT, 'admin-1')).rejects.toBeInstanceOf(NotFoundException);
      expect(repo.update).not.toHaveBeenCalled();
    });

    it('409s for an already revoked key', async () => {
      repo.findOne.mockResolvedValue({ id: 'k1', isActive: false, tenantId: TENANT });
      await expect(service.revokeApiKey('k1', TENANT, 'admin-1')).rejects.toBeInstanceOf(ConflictException);
    });
  });
});
