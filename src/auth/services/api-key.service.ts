import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, Repository } from 'typeorm';
import * as crypto from 'crypto';
import { ApiKey, ApiKeyScope } from '../entities/api-key.entity';
import {
  ApiKeyResponse,
  CreateApiKeyDto,
  CreateApiKeyResponse,
  ExpiringSoonApiKeyResponse,
} from '../dto/api-key.dto';
import { AuditService } from '../../common/audit/audit.service';
import { AuditAction } from '../../common/audit/audit-log.entity';

/** Prefix that identifies a Healthy-Stellar API key in logs and secret scanners. */
export const API_KEY_PREFIX = 'hsk_';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

@Injectable()
export class ApiKeyService {
  private readonly logger = new Logger(ApiKeyService.name);

  constructor(
    @InjectRepository(ApiKey)
    private readonly apiKeyRepo: Repository<ApiKey>,
    @Optional()
    private readonly auditService?: AuditService,
  ) {}

  /**
   * Creates an API key owned by `tenantId`. Only the SHA-256 hash is stored;
   * the plaintext key is returned in this response and never again.
   */
  async createApiKey(
    dto: CreateApiKeyDto,
    createdById: string,
    tenantId: string,
    ipAddress?: string,
    userAgent?: string,
  ): Promise<CreateApiKeyResponse> {
    this.requireTenantId(tenantId);

    const expiresAt = dto.expiresAt ? new Date(dto.expiresAt) : null;
    if (expiresAt && expiresAt.getTime() <= Date.now()) {
      throw new BadRequestException('expiresAt must be in the future');
    }

    // `name` is unique across the table (soft-deleted rows included), so check
    // every row; the message does not say which tenant holds the name.
    const existing = await this.apiKeyRepo.findOne({
      where: { name: dto.name },
      withDeleted: true,
    });
    if (existing) {
      throw new ConflictException('API key with this name already exists');
    }

    const rawKey = this.generateRawKey();
    const entity = this.apiKeyRepo.create({
      name: dto.name,
      description: dto.description,
      scopes: [...new Set(dto.scopes)],
      keyHash: this.hashKey(rawKey),
      isActive: true,
      expiresAt,
      tenantId,
      createdById,
    });
    const saved = await this.apiKeyRepo.save(entity);

    await this.audit(AuditAction.API_KEY_CREATED, createdById, saved.id, tenantId, ipAddress, userAgent);

    return { ...this.toResponse(saved), key: rawKey };
  }

  /** Lists the tenant's API keys, newest first. Secrets and hashes are never returned. */
  async listApiKeys(tenantId: string): Promise<ApiKeyResponse[]> {
    this.requireTenantId(tenantId);

    const keys = await this.apiKeyRepo.find({
      where: { tenantId },
      order: { createdAt: 'DESC' },
    });
    return keys.map((key) => this.toResponse(key));
  }

  /**
   * Lists the tenant's active keys that expire within the next `withinDays`
   * days, soonest first.
   */
  async getExpiringSoon(tenantId: string, withinDays = 30): Promise<ExpiringSoonApiKeyResponse[]> {
    this.requireTenantId(tenantId);

    const now = new Date();
    const until = new Date(now.getTime() + withinDays * MS_PER_DAY);

    const keys = await this.apiKeyRepo.find({
      where: { tenantId, isActive: true, expiresAt: Between(now, until) },
      order: { expiresAt: 'ASC' },
    });

    return keys.map((key) => ({
      ...this.toResponse(key),
      daysUntilExpiry: Math.max(
        0,
        Math.ceil((new Date(key.expiresAt).getTime() - now.getTime()) / MS_PER_DAY),
      ),
    }));
  }

  /**
   * Revokes one of the tenant's keys: it is deactivated (so validateApiKey
   * rejects it at once) and soft-deleted. Keys of other tenants are reported
   * as not found.
   */
  async revokeApiKey(
    apiKeyId: string,
    revokedById: string,
    tenantId: string,
    ipAddress?: string,
    userAgent?: string,
  ): Promise<void> {
    this.requireTenantId(tenantId);

    const key = await this.apiKeyRepo.findOne({ where: { id: apiKeyId, tenantId } });
    if (!key) {
      throw new NotFoundException('API key not found');
    }

    await this.apiKeyRepo.update(key.id, { isActive: false });
    await this.apiKeyRepo.softDelete(key.id);

    await this.audit(AuditAction.API_KEY_REVOKED, revokedById, key.id, tenantId, ipAddress, userAgent);
  }

  /**
   * Validates an API key by:
   *  1. Hashing the incoming raw key and looking it up.
   *  2. Checking isActive.
   *  3. Checking expiresAt — rejects keys whose expiry has passed.
   */
  async validateApiKey(rawKey: string): Promise<ApiKey> {
    const keyHash = this.hashKey(rawKey);

    const record = await this.apiKeyRepo.findOne({
      where: { keyHash, isActive: true },
    });

    if (!record) {
      throw new UnauthorizedException('Invalid or inactive API key');
    }

    if (record.expiresAt !== null && record.expiresAt <= new Date()) {
      throw new UnauthorizedException('API key has expired');
    }

    return record;
  }

  /**
   * Returns true if the given API key has at least one of the required scopes.
   */
  hasAnyScope(apiKey: ApiKey, requiredScopes: ApiKeyScope[]): boolean {
    return requiredScopes.some((scope) => apiKey.scopes?.includes(scope));
  }

  /**
   * Records the IP address that most recently used this API key.
   */
  async recordLastUsedIp(id: string, ip: string): Promise<void> {
    await this.apiKeyRepo.update(id, {
      lastUsedByIp: ip,
      lastUsedAt: new Date(),
    });
  }

  /**
   * Deactivates all keys whose expiresAt is in the past and isActive is still true.
   * Called by the expiry task on a schedule.
   * Returns the count of deactivated keys.
   */
  async deactivateExpiredKeys(): Promise<number> {
    const result = await this.apiKeyRepo
      .createQueryBuilder()
      .update()
      .set({ isActive: false })
      .where('isActive = :active AND expiresAt IS NOT NULL AND expiresAt <= :now', {
        active: true,
        now: new Date(),
      })
      .execute();

    return result.affected ?? 0;
  }

  private hashKey(rawKey: string): string {
    return crypto.createHash('sha256').update(rawKey).digest('hex');
  }

  private generateRawKey(): string {
    return `${API_KEY_PREFIX}${crypto.randomBytes(32).toString('hex')}`;
  }

  private requireTenantId(tenantId: string): void {
    if (!tenantId) {
      throw new ForbiddenException('Tenant context is required');
    }
  }

  private toResponse(key: ApiKey): ApiKeyResponse {
    return {
      id: key.id,
      name: key.name,
      description: key.description,
      scopes: key.scopes ?? [],
      isActive: key.isActive,
      expiresAt: key.expiresAt ?? null,
      lastUsedAt: key.lastUsedAt ?? null,
      lastUsedByIp: key.lastUsedByIp ?? null,
      createdById: key.createdById,
      createdAt: key.createdAt,
    };
  }

  /** Best-effort audit trail: a failed audit write must not undo the key change. */
  private async audit(
    action: AuditAction,
    actorId: string,
    apiKeyId: string,
    tenantId: string,
    ipAddress?: string,
    userAgent?: string,
  ): Promise<void> {
    if (!this.auditService) return;
    try {
      await this.auditService.log({
        actorId,
        action,
        resourceId: apiKeyId,
        resourceType: 'API_KEY',
        tenantId,
        ipAddress,
        userAgent,
      });
    } catch (error) {
      this.logger.warn(`Failed to audit ${action} for API key ${apiKeyId}: ${(error as Error).message}`);
    }
  }
}
