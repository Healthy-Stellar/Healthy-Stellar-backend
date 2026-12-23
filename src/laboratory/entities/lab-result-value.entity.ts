import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  ManyToOne,
  JoinColumn,
} from 'typeorm';
import { LabResult } from './lab-result.entity';
import { LabTestParameter } from './lab-test-parameter.entity';

export enum AbnormalFlag {
  NORMAL = 'normal',
  LOW = 'low',
  HIGH = 'high',
  CRITICAL_LOW = 'critical_low',
  CRITICAL_HIGH = 'critical_high',
}

@Entity('lab_result_values')
export class LabResultValue {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  labResultId: string;

  @ManyToOne(() => LabResult, (labResult) => labResult.values, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'labResultId' })
  labResult: LabResult;

  @Column({ type: 'uuid' })
  parameterId: string;

  @ManyToOne(() => LabTestParameter)
  @JoinColumn({ name: 'parameterId' })
  parameter: LabTestParameter;

  @Column({ type: 'decimal', precision: 12, scale: 4, nullable: true })
  numericValue: number;

  @Column({ type: 'text', nullable: true })
  textValue: string;

  @Column({ type: 'varchar', length: 50, nullable: true })
  abnormalFlag: AbnormalFlag;

  @Column({ type: 'varchar', length: 255, nullable: true })
  referenceRange: string;

  @Column({ type: 'uuid', nullable: true })
  createdBy: string;

  @Column({ type: 'uuid', nullable: true })
  updatedBy: string;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
