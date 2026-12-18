import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  DeleteDateColumn,
  ManyToOne,
  JoinColumn,
  Index,
} from 'typeorm';
import { User } from './user.entity';

export enum ApiKeyScope {
  READ_RECORDS = 'read:records',
  WRITE_RECORDS = 'write:records',
  READ_PATIENTS = 'read:patients',
}

@Entity('api_keys')
export class ApiKey {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 255, unique: true })
  name: string;

  @Column({ type: 'text' })
  description: string;

  @Column({ type: 'varchar', length: 64, unique: true, name: 'key_hash' })
  keyHash: string; // SHA-256 hash of the actual key

  @Column({
    type: 'simple-enum',
    enum: ApiKeyScope,
    array: true,
    default: [],
  })
  scopes: ApiKeyScope[];

  /**
   * Tenant (organization) the key belongs to. Requests authenticated with the
   * key act inside this tenant only. Nullable so keys created before tenant
   * scoping remain valid; such legacy keys are excluded from tenant-scoped
   * admin listings.
   */
  @Index('IDX_api_keys_tenant_id')
  @Column({ type: 'varchar', length: 255, nullable: true, name: 'tenant_id' })
  tenantId: string | null;

  @Column({ type: 'boolean', default: true, name: 'is_active' })
  isActive: boolean;

  @Column({ type: 'timestamp', nullable: true, name: 'expires_at' })
  expiresAt: Date | null;

  @Column({ type: 'boolean', default: false, name: 'expiry_notified_30d' })
  expiryNotified30d: boolean;

  @Column({ type: 'boolean', default: false, name: 'expiry_notified_14d' })
  expiryNotified14d: boolean;

  @Column({ type: 'boolean', default: false, name: 'expiry_notified_7d' })
  expiryNotified7d: boolean;

  @Column({ type: 'timestamp', nullable: true, name: 'last_used_at' })
  lastUsedAt: Date;

  @Column({ type: 'varchar', length: 45, nullable: true, name: 'last_used_by_ip' })
  lastUsedByIp: string;

  @ManyToOne(() => User)
  @JoinColumn({ name: 'created_by_id' })
  createdBy: User;

  @Column({ type: 'uuid', name: 'created_by_id' })
  createdById: string;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;

  @DeleteDateColumn({ name: 'deleted_at' })
  deletedAt: Date;
}