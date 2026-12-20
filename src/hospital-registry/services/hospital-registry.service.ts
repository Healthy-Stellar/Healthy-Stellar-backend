import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { HospitalRegistry } from '../entities/hospital-registry.entity';
import { CreateHospitalRegistryDto, UpdateHospitalRegistryDto } from '../dto/hospital-registry.dto';
import { AuditLogService } from '../../common/services/audit-log.service';
import { UserRole } from '../../users/entities/user.entity';

export interface RegistryActor {
  id?: string;
  role?: UserRole | string;
  tenantId?: string | null;
}

const UPDATABLE_FIELDS: (keyof UpdateHospitalRegistryDto)[] = [
  'name',
  'address',
  'city',
  'state',
  'country',
  'postalCode',
  'phone',
  'email',
  'website',
  'contactPerson',
  'contactPhone',
  'status',
  'type',
  'bedCount',
  'specialties',
  'notes',
];

@Injectable()
export class HospitalRegistryService {
  constructor(
    @InjectRepository(HospitalRegistry)
    private readonly repo: Repository<HospitalRegistry>,
    private readonly auditLogService: AuditLogService,
  ) {}

  private isSuperAdmin(actor?: RegistryActor): boolean {
    return actor?.role === UserRole.SUPER_ADMIN;
  }

  private assertCanWrite(hospital: HospitalRegistry, actor?: RegistryActor): void {
    if (this.isSuperAdmin(actor)) {
      return;
    }
    const actorTenantId = actor?.tenantId ?? null;
    const ownerTenantId = (hospital as any).tenantId ?? null;
    if (!actorTenantId || !ownerTenantId || actorTenantId !== ownerTenantId) {
      throw new ForbiddenException(
        'You do not have permission to modify this hospital registry entry',
      );
    }
  }

  async create(
    dto: CreateHospitalRegistryDto,
    actorId = 'system',
    actor?: RegistryActor,
  ): Promise<HospitalRegistry> {
    const existing = await this.repo.findOne({ where: { licenseNumber: dto.licenseNumber } });
    if (existing) {
      throw new ConflictException(
        `Hospital with license number ${dto.licenseNumber} already registered`,
      );
    }
    const tenantId = this.isSuperAdmin(actor)
      ? (dto as any).tenantId ?? null
      : actor?.tenantId ?? null;
    const created = await this.repo.save(this.repo.create({ ...dto, tenantId } as any));
    await this.auditLogService.create({
      operation: 'hospital_registry.create',
      entityType: 'HospitalRegistry',
      entityId: created.id,
      userId: actorId,
      changes: { hospital: created },
      status: 'success',
    });
    return created;
  }

  async findAll(): Promise<HospitalRegistry[]> {
    return this.repo.find({ order: { name: 'ASC' } });
  }

  async findById(id: string): Promise<HospitalRegistry> {
    const hospital = await this.repo.findOne({ where: { id } });
    if (!hospital) {
      throw new NotFoundException(`Hospital ${id} not found`);
    }
    return hospital;
  }

  async findByLicense(licenseNumber: string): Promise<HospitalRegistry> {
    const hospital = await this.repo.findOne({ where: { licenseNumber } });
    if (!hospital) {
      throw new NotFoundException(`Hospital with license ${licenseNumber} not found`);
    }
    return hospital;
  }

  async update(
    id: string,
    dto: UpdateHospitalRegistryDto,
    actorId = 'system',
    actor?: RegistryActor,
  ): Promise<HospitalRegistry> {
    const hospital = await this.findById(id);
    this.assertCanWrite(hospital, actor);
    const previous = { ...hospital };
    for (const field of UPDATABLE_FIELDS) {
      if (dto[field] !== undefined) {
        (hospital as any)[field] = dto[field];
      }
    }
    const updated = await this.repo.save(hospital);
    await this.auditLogService.create({
      operation: 'hospital_registry.update',
      entityType: 'HospitalRegistry',
      entityId: id,
      userId: actorId,
      oldValues: previous,
      newValues: updated,
      status: 'success',
    });
    return updated;
  }

  async remove(id: string, actorId = 'system', actor?: RegistryActor): Promise<void> {
    const hospital = await this.findById(id);
    this.assertCanWrite(hospital, actor);
    const previous = { ...hospital };
    const referenced = await this.isReferencedByTransfers(id);
    if (referenced) {
      (hospital as any).status = 'inactive';
      await this.repo.save(hospital);
      await this.auditLogService.create({
        operation: 'hospital_registry.deactivate',
        entityType: 'HospitalRegistry',
        entityId: id,
        userId: actorId,
        oldValues: previous,
        newValues: { ...hospital },
        status: 'success',
      });
      return;
    }
    await this.repo.remove(hospital);
    await this.auditLogService.create({
      operation: 'hospital_registry.delete',
      entityType: 'HospitalRegistry',
      entityId: id,
      userId: actorId,
      oldValues: previous,
      status: 'success',
    });
  }

  private async isReferencedByTransfers(hospitalId: string): Promise<boolean> {
    try {
      const manager = this.repo.manager;
      const transferRepo = manager.getRepository('Transfer');
      const count = await transferRepo.count({
        where: [{ fromHospitalId: hospitalId }, { toHospitalId: hospitalId }] as any,
      });
      return count > 0;
    } catch {
      // If the Transfer entity is unavailable, fall back to soft-deactivation.
      return true;
    }
  }
}
