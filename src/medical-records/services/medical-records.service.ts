import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { MedicalRecord } from '../entities/medical-record.entity';
import { CreateMedicalRecordDto } from '../dto/create-medical-record.dto';
import { UpdateMedicalRecordDto } from '../dto/update-medical-record.dto';

@Injectable()
export class MedicalRecordsService {
  constructor(
    @InjectRepository(MedicalRecord)
    private readonly medicalRecordRepository: Repository<MedicalRecord>,
  ) {}

  async create(
    createDto: CreateMedicalRecordDto,
    userId: string,
    tenantId: string,
  ): Promise<MedicalRecord> {
    const record = this.medicalRecordRepository.create({
      ...createDto,
      createdBy: userId,
      tenantId,
    });
    return this.medicalRecordRepository.save(record);
  }

  async findAll(query: any, userId: string, tenantId: string): Promise<MedicalRecord[]> {
    return this.medicalRecordRepository.find({
      where: { tenantId },
      order: { createdAt: 'DESC' },
    });
  }

  async findOne(id: string, userId: string, tenantId: string): Promise<MedicalRecord> {
    const record = await this.medicalRecordRepository.findOne({
      where: { id, tenantId },
    });
    if (!record) {
      throw new NotFoundException(`Medical record ${id} not found`);
    }
    return record;
  }

  async update(
    id: string,
    updateDto: UpdateMedicalRecordDto,
    userId: string,
    tenantId: string,
  ): Promise<MedicalRecord> {
    const record = await this.findOne(id, userId, tenantId);
    Object.assign(record, updateDto);
    record.updatedBy = userId;
    return this.medicalRecordRepository.save(record);
  }

  async remove(id: string, userId: string, tenantId: string): Promise<void> {
    const record = await this.findOne(id, userId, tenantId);
    await this.medicalRecordRepository.remove(record);
  }
}
