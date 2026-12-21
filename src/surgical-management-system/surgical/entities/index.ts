import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  ManyToOne,
  OneToMany,
  JoinColumn,
  Index,
} from 'typeorm';

export enum SurgeryType {
  ELECTIVE = 'ELECTIVE',
  EMERGENCY = 'EMERGENCY',
  URGENT = 'URGENT',
}

export enum CaseStatus {
  SCHEDULED = 'SCHEDULED',
  IN_PROGRESS = 'IN_PROGRESS',
  COMPLETED = 'COMPLETED',
  CANCELLED = 'CANCELLED',
  DELAYED = 'DELAYED',
}

export enum RoomStatus {
  AVAILABLE = 'AVAILABLE',
  OCCUPIED = 'OCCUPIED',
  CLEANING = 'CLEANING',
  MAINTENANCE = 'MAINTENANCE',
}

export enum TeamRole {
  SURGEON = 'SURGEON',
  ANESTHESIOLOGIST = 'ANESTHESIOLOGIST',
  NURSE = 'NURSE',
  SURGICAL_TECH = 'SURGICAL_TECH',
  ASSISTANT = 'ASSISTANT',
}

export enum EquipmentStatus {
  AVAILABLE = 'AVAILABLE',
  IN_USE = 'IN_USE',
  STERILIZING = 'STERILIZING',
  MAINTENANCE = 'MAINTENANCE',
  OUT_OF_SERVICE = 'OUT_OF_SERVICE',
}

@Entity('operating_rooms')
export class OperatingRoom {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ unique: true })
  roomNumber: string;

  @Column()
  roomName: string;

  @Column({
    type: 'enum',
    enum: RoomStatus,
    default: RoomStatus.AVAILABLE,
  })
  status: RoomStatus;

  @Column('simple-array', { nullable: true })
  capabilities: string[]; // e.g., ['cardiac', 'neurosurgery', 'orthopedic']

  @Column('simple-json', { nullable: true })
  equipment: Record<string, any>;

  @Column('int', { default: 0 })
  capacity: number;

  @Column({ default: true })
  isActive: boolean;

  @Column('text', { nullable: true })
  notes: string;

  @OneToMany(() => RoomBooking, (booking) => booking.operatingRoom)
  bookings: RoomBooking[];

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}

@Entity('surgical_cases')
@Index(['scheduledDate', 'status'])
@Index(['patientId'])
export class SurgicalCase {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  patientId: string;

  @Column()
  patientName: string;

  @Column()
  procedureName: string;

  @Column('text', { nullable: true })
  procedureDescription: string;

  @Column({
    type: 'enum',
    enum: SurgeryType,
    default: SurgeryType.ELECTIVE,
  })
  surgeryType: SurgeryType;

  @Column({
    type: 'enum',
    enum: CaseStatus,
    default: CaseStatus.SCHEDULED,
  })
  status: CaseStatus;

  @Column('timestamp')
  scheduledDate: Date;

  @Column('int')
  estimatedDuration: number; // in minutes

  @Column('timestamp', { nullable: true })
  actualStartTime: Date;

  @Column('timestamp', { nullable: true })
  actualEndTime: Date;

  @Column('int', { nullable: true })
  actualDuration: number;

  @Column({ nullable: true })
  operatingRoomId: string;

  @ManyToOne(() => OperatingRoom, { nullable: true })
  @JoinColumn({ name: 'operatingRoomId' })
  operatingRoom: OperatingRoom;

  @Column({ nullable: true })
  primarySurgeonId: string;

  @Column('text', { nullable: true })
  preOpNotes: string;

  @Column('text', { nullable: true })
  specialRequirements: string;

  @Column('simple-array', { nullable: true })
  requiredEquipment: string[];

  @OneToMany(() => SurgicalTeamMember, (member) => member.surgicalCase)
  teamMembers: SurgicalTeamMember[];

  @OneToMany(() => OperativeNote, (note) => note.surgicalCase)
  operativeNotes: OperativeNote[];

  @OneToMany(() => SurgicalOutcome, (outcome) => outcome.surgicalCase)
  outcomes: SurgicalOutcome[];

  @OneToMany(() => SurgicalChecklist, (checklist) => checklist.surgicalCase)
  checklists: SurgicalChecklist[];

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}

@Entity('room_bookings')
@Index(['operatingRoomId', 'startTime', 'endTime'])
export class RoomBooking {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  operatingRoomId: string;

  @ManyToOne(() => OperatingRoom, (room) => room.bookings)
  @JoinColumn({ name: 'operatingRoomId' })
  operatingRoom: OperatingRoom;

  @Column({ nullable: true })
  surgicalCaseId: string;

  @ManyToOne(() => SurgicalCase)
  @JoinColumn({ name: 'surgicalCaseId' })
  surgicalCase: SurgicalCase;

  @Column('timestamp')
  startTime: Date;

  @Column('timestamp')
  endTime: Date;

  @Column({ default: false })
  isBlocked: boolean; // for maintenance or cleaning

  @Column('text', { nullable: true })
  blockingReason: string;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}

@Entity('surgical_team_members')
@Index(['surgicalCaseId', 'role'])
export class SurgicalTeamMember {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  surgicalCaseId: string;

  @ManyToOne(() => SurgicalCase, (surgicalCase) => surgicalCase.teamMembers)
  @JoinColumn({ name: 'surgicalCaseId' })
  surgicalCase: SurgicalCase;

  @Column()
  staffId: string;

  @Column()
  staffName: string;

  @Column({
    type: 'enum',
    enum: TeamRole,
  })
  role: TeamRole;

  @Column({ default: false })
  isPrimary: boolean;

  @Column('timestamp', { nullable: true })
  assignedAt: Date;

  @Column({ default: true })
  isConfirmed: boolean;

  @Column('text', { nullable: true })
  notes: string;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}

@Entity('surgical_equipment')
@Index(['equipmentType', 'status'])
export class SurgicalEquipment {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ unique: true })
  equipmentCode: string;

  @Column()
  equipmentName: string;

  @Column()
  equipmentType: string;

  @Column({
    type: 'enum',
    enum: EquipmentStatus,
    default: EquipmentStatus.AVAILABLE,
  })
  status: EquipmentStatus;

  @Column({ nullable: true })
  currentLocationId: string;

  @Column({ nullable: true })
  assignedCaseId: string;

  @Column('timestamp', { nullable: true })
  lastSterilizedAt: Date;

  @Column('timestamp', { nullable: true })
  nextMaintenanceDate: Date;

  @Column('simple-json', { nullable: true })
  maintenanceHistory: Array<{
    date: Date;
    type: string;
    notes: string;
  }>;

  @Column('simple-json', { nullable: true })
  usageHistory: Array<{
    caseId: string;
    date: Date;
    duration: number;
  }>;

  @Column('text', { nullable: true })
  notes: string;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}

@Entity('operative_notes')
export class OperativeNote {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  surgicalCaseId: string;

  @ManyToOne(() => SurgicalCase, (surgicalCase) => surgicalCase.operativeNotes)
  @JoinColumn({ name: 'surgicalCaseId' })
  surgicalCase: SurgicalCase;

  @Column()
  surgeonId: string;

  @Column()
  surgeonName: string;

  @Column('text')
  preOpDiagnosis: string;

  @Column('text')
  postOpDiagnosis: string;

  @Column('text')
  procedurePerformed: string;

  @Column('text')
  findingsAndTechnique: string;

  @Column('text', { nullable: true })
  complications: string;

  @Column('text', { nullable: true })
  specimensSent: string;

  @Column('int', { nullable: true })
  estimatedBloodLoss: number; // in mL

  @Column('simple-array', { nullable: true })
  antibioticsGiven: string[];

  @Column('text')
  postOpInstructions: string;

  @Column('text', { nullable: true })
  additionalNotes: string;

  @Column('timestamp')
  dictatedAt: Date;

  @Column({ default: false })
  isSigned: boolean;

  @Column('timestamp', { nullable: true })
  signedAt: Date;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}

@Entity('surgical_outcomes')
@Index(['surgicalCaseId'])
export class SurgicalOutcome {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  surgicalCaseId: string;

  @ManyToOne(() => SurgicalCase, (surgicalCase) => surgicalCase.outcomes)
  @JoinColumn({ name: 'surgicalCaseId' })
  surgicalCase: SurgicalCase;

  // Quality Metrics
  @Column('decimal', { precision: 5, scale: 2, nullable: true })
  patientSatisfactionScore: number;

  @Column({ default: false })
  hadComplications: boolean;

  @Column('text', { nullable: true })
  complicationDetails: string;

  @Column({ default: false })
  hadReadmission: boolean;

  @Column('int', { nullable: true })
  readmissionDays: number;

  @Column({ default: false })
  hadInfection: boolean;

  @Column({ default: false })
  hadMortality: boolean;

  @Column('int', { nullable: true })
  lengthOfStay: number; // in days

  @Column('decimal', { precision: 10, scale: 2, nullable: true })
  estimatedCost: number;

  @Column('decimal', { precision: 10, scale: 2, nullable: true })
  actualCost: number;

  // Time Metrics
  @Column('int', { nullable: true })
  timeFromIncisionToClosure: number; // in minutes

  @Column('int', { nullable: true })
  anesthesiaTime: number; // in minutes

  @Column('int', { nullable: true })
  turnoverTime: number; // time between cases in minutes

  // Quality Indicators
  @Column({ default: false })
  prophylacticAntibioticsGiven: boolean;

  @Column({ default: false })
  dvtProphylaxisGiven: boolean;

  @Column({ default: false })
  normothermiaMaintained: boolean;

  @Column('text', { nullable: true })
  qualityNotes: string;

  @Column('simple-json', { nullable: true })
  customMetrics: Record<string, any>;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}

// ==================== WHO SURGICAL SAFETY CHECKLIST ====================

/**
 * The three pauses of the WHO Surgical Safety Checklist. Each surgical case
 * has at most one checklist per phase.
 */
export enum SurgicalChecklistPhase {
  /** Before induction of anaesthesia. */
  SIGN_IN = 'SIGN_IN',
  /** Before skin incision. */
  TIME_OUT = 'TIME_OUT',
  /** Before the patient leaves the operating room. */
  SIGN_OUT = 'SIGN_OUT',
}

/** Checklist phases in the order they are performed. */
export const SURGICAL_CHECKLIST_PHASE_ORDER: readonly SurgicalChecklistPhase[] = [
  SurgicalChecklistPhase.SIGN_IN,
  SurgicalChecklistPhase.TIME_OUT,
  SurgicalChecklistPhase.SIGN_OUT,
];

/** Phases that must be complete before incision, i.e. before startSurgery. */
export const PRE_INCISION_CHECKLIST_PHASES: readonly SurgicalChecklistPhase[] = [
  SurgicalChecklistPhase.SIGN_IN,
  SurgicalChecklistPhase.TIME_OUT,
];

/** One line item of a checklist phase, stored in SurgicalChecklist.items (jsonb). */
export interface SurgicalChecklistItem {
  id: string;
  label: string;
  description?: string;
  completed: boolean;
  completedBy?: string;
  completedAt?: Date;
}

@Entity('surgical_checklists')
@Index('IDX_surgical_checklists_case_phase', ['surgicalCaseId', 'phase'], { unique: true })
export class SurgicalChecklist {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column('uuid')
  surgicalCaseId: string;

  @ManyToOne(() => SurgicalCase, (surgicalCase) => surgicalCase.checklists, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'surgicalCaseId' })
  surgicalCase: SurgicalCase;

  @Column({ type: 'varchar', length: 16 })
  phase: SurgicalChecklistPhase;

  @Column({ type: 'jsonb', default: () => "'[]'" })
  items: SurgicalChecklistItem[];

  @Column({ default: false })
  isComplete: boolean;

  /** Who completed the last outstanding item of this phase. */
  @Column({ type: 'varchar', nullable: true })
  completedBy: string | null;

  @Column({ type: 'timestamp', nullable: true })
  completedAt: Date | null;

  @Index('IDX_surgical_checklists_tenantId')
  @Column({ type: 'varchar', nullable: true })
  tenantId: string | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}

export {
  SurgicalInstrument,
  InstrumentSet,
  InstrumentSetItem,
  SterilisationRecord,
  InstrumentStatus,
} from './surgical-instrument.entity';
