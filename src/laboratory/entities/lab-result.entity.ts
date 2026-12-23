import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  ManyToOne,
  JoinColumn,
  OneToMany,
} from 'typeorm';
import { LabOrderItem } from './lab-order-item.entity';
import { LabResultValue } from './lab-result-value.entity';

export enum ResultStatus {
  PRELIMINARY = 'preliminary',
  FINAL = 'final',
  CORRECTED = 'corrected',
  CANCELLED = 'cancelled',
}

@Entity('lab_results')
export class LabResult {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  orderItemId: string;

  @ManyToOne(() => LabOrderItem, (orderItem) => orderItem.labResults, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'orderItemId' })
  orderItem: LabOrderItem;

  @OneToMany(() => LabResultValue, (value) => value.labResult, {
    cascade: true,
  })
  values: LabResultValue[];

  @Column({ type: 'varchar', length: 100, nullable: true })
  testCode: string;

  @Column({ type: 'text', nullable: true })
  result: string;

  @Column({ type: 'varchar', length: 50, nullable: true })
  unit: string;

  @Column({ type: 'varchar', length: 50, nullable: true })
  flag: string;

  @Column({
    type: 'varchar',
    length: 50,
    default: ResultStatus.PRELIMINARY,
  })
  status: ResultStatus;

  @Column({ type: 'boolean', default: false })
  hasCriticalValues: boolean;

  @Column({ type: 'timestamp', nullable: true })
  performedDate: Date;

  @Column({ type: 'uuid', nullable: true })
  verifiedBy: string;

  @Column({ type: 'varchar', length: 255, nullable: true })
  verifiedByName: string;

  @Column({ type: 'timestamp', nullable: true })
  verifiedDate: Date;

  @Column({ type: 'text', nullable: true })
  correctionReason: string;

  @Column({ type: 'uuid', nullable: true })
  correctedBy: string;

  @Column({ type: 'timestamp', nullable: true })
  correctedDate: Date;

  @Column({ type: 'uuid', nullable: true })
  createdBy: string;

  @Column({ type: 'uuid', nullable: true })
  updatedBy: string;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
