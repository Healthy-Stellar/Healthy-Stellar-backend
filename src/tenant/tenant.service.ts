import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Tenant } from './entities/tenant.entity';

@Injectable()
export class TenantService {
  constructor(
    @InjectRepository(Tenant)
    private readonly tenantRepository: Repository<Tenant>,
  ) {}

  async findById(id: string): Promise<Tenant | null> {
    return this.tenantRepository.findOne({ where: { id } });
  }

  async findBySlug(slug: string): Promise<Tenant | null> {
    return this.tenantRepository.findOne({ where: { slug } });
  }

  async findByIdOrFail(id: string): Promise<Tenant> {
    const tenant = await this.findById(id);
    if (!tenant) {
      throw new NotFoundException(`Tenant ${id} not found`);
    }
    return tenant;
  }

  /**
   * Resolve the `X-Tenant-ID` hint header to a tenant.
   *
   * The documented format for `X-Tenant-ID` is the tenant **slug**.
   * For backwards compatibility, a tenant UUID is also accepted and
   * resolved by ID. Returns `null` when the hint does not match any tenant.
   */
  async resolveHint(hint: string | undefined | null): Promise<Tenant | null> {
    if (!hint) {
      return null;
    }
    const trimmed = hint.trim();
    if (!trimmed) {
      return null;
    }
    const bySlug = await this.findBySlug(trimmed);
    if (bySlug) {
      return bySlug;
    }
    return this.findById(trimmed);
  }
}
