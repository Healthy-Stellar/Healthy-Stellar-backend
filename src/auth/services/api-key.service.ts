import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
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

/** Prefix that makes leaked keys easy to recognise in logs and secret scanners. */
export const API_KEY_PREFIX = 'hsk_';
const API_KEY_RANDOM_BYTES = 32;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const PG_UNIQUE_VIOLATION = '23505';

@Injectable()
export class ApiKeyService {
  private readonly logger = new Logger(ApiKeyService.name);

  constructor(
    @InjectRepository(ApiKey)
    private readonly apiKeyRepo: Repository<ApiKey>,
  ) {}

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

  /**
   * Creates an API key for the caller's tenant. Only the SHA-256 hash is
   * stored; the plaintext key is returned once in this response and can never
   * be retrieved again.
   */
  async createApiKey(
    dto: CreateApiKeyDto,
    createdById: string,
    tenantId: string,
    ipAddress?: string,
    userAgent?: string,
  ): Promise<CreateApiKeyResponse> {
    if (!tenantId) {
      throw new BadRequestException('Tenant context is required to create an API key');
    }

    let expiresAt: Date | null = null;
    if (dto.expiresAt) {
      expiresAt = new Date(dto.expiresAt);
      if (Number.isNaN(expiresAt.getTime()) || expiresAt <= new Date()) {
        throw new BadRequestException('expiresAt must be a valid date in the future');
      }
    }

    // `name` is unique across the table, so check globally.
    const existing = await this.apiKeyRepo.findOne({ where: { name: dto.name }, withDeleted: true });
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
      createdById,
      tenantId,
    });

    let saved: ApiKey;
    try {
      saved = await this.apiKeyRepo.save(entity);
    } catch (err) {
      if ((err as { code?: string })?.code === PG_UNIQUE_VIOLATION) {
        throw new ConflictException('API key with this name already exists');
      }
      throw err;
    }

    this.logger.log(
      `API key created id=${saved.id} tenant=${tenantId} by=${createdById} ip=${ipAddress ?? 'unknown'} ua=${userAgent ?? ''}`,
    );

    return { ...this.toResponse(saved), key: rawKey };
  }

  /** Lists the caller's tenant's API keys. Never includes key material. */
  async listApiKeys(tenantId: string): Promise<ApiKeyResponse[]> {
    const keys = await this.apiKeyRepo.find({
      where: { tenantId },
      order: { createdAt: 'DESC' },
    });
    return keys.map((k) => this.toResponse(k));
  }

  /** Active keys in the caller's tenant that expire within `withinDays` days. */
  async getExpiringSoon(
    tenantId: string,
    withinDays: number,
  ): Promise<ExpiringSoonApiKeyResponse[]> {
    const now = new Date();
    const until = new Date(now.getTime() + withinDays * MS_PER_DAY);

    const keys = await this.apiKeyRepo.find({
      where: { tenantId, isActive: true, expiresAt: Between(now, until) },
      order: { expiresAt: 'ASC' },
    });

    return keys.map((k) => ({
      ...this.toResponse(k),
      daysUntilExpiry: Math.ceil((new Date(k.expiresAt).getTime() - now.getTime()) / MS_PER_DAY),
    }));
  }

  /** Revokes (deactivates) a key in the caller's tenant. */
  async revokeApiKey(
    apiKeyId: string,
    tenantId: string,
    revokedById: string,
    ipAddress?: string,
    userAgent?: string,
  ): Promise<void> {
    // A key from another tenant is reported as not found, so ids can't be probed.
    const key = await this.apiKeyRepo.findOne({ where: { id: apiKeyId, tenantId } });
    if (!key) {
      throw new NotFoundException('API key not found');
    }
    if (!key.isActive) {
      throw new ConflictException('API key is already revoked');
    }

    await this.apiKeyRepo.update({ id: apiKeyId, tenantId }, { isActive: false });

    this.logger.log(
      `API key revoked id=${apiKeyId} tenant=${tenantId} by=${revokedById} ip=${ipAddress ?? 'unknown'} ua=${userAgent ?? ''}`,
    );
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

  private generateRawKey(): string {
    return API_KEY_PREFIX + crypto.randomBytes(API_KEY_RANDOM_BYTES).toString('base64url');
  }

  private hashKey(rawKey: string): string {
    return crypto.createHash('sha256').update(rawKey).digest('hex');
  }
}
