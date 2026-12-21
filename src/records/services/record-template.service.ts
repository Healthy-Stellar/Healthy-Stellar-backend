import { Injectable, NotFoundException, ForbiddenException, BadRequestException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { RecordTemplate } from '../entities/record-template.entity';
import { Record } from '../entities/record.entity';
import { AccessControlService } from '../../access-control/access-control.service';
import { CreateRecordFromTemplateDto } from '../dto/create-record-from-template.dto';
import { CreateRecordTemplateDto } from '../dto/create-record-template.dto';

@Injectable()
export class RecordTemplateService {
  constructor(
    @InjectRepository(RecordTemplate)
    private readonly templateRepository: Repository<RecordTemplate>,
    @InjectRepository(Record)
    private readonly recordRepository: Repository<Record>,
    private readonly accessControlService: AccessControlService,
  ) {}

  async createTemplate(dto: CreateRecordTemplateDto): Promise<RecordTemplate> {
    const template = this.templateRepository.create(dto);
    return this.templateRepository.save(template);
  }

  async getTemplates(): Promise<RecordTemplate[]> {
    return this.templateRepository.find({ order: { createdAt: 'DESC' } });
  }

  async getTemplateById(id: string): Promise<RecordTemplate> {
    const template = await this.templateRepository.findOne({ where: { id } });
    if (!template) {
      throw new NotFoundException(`Record template ${id} not found`);
    }
    return template;
  }

  async createRecordFromTemplate(
    templateId: string,
    dto: CreateRecordFromTemplateDto,
    requesterId: string,
  ): Promise<Record> {
    const template = await this.getTemplateById(templateId);

    const hasAccess = await this.accessControlService.verifyAccess(
      requesterId,
      dto.patientId,
      'write',
    );
    if (!hasAccess) {
      throw new ForbiddenException(
        'You do not have access to create a record for this patient',
      );
    }

    if (!dto.patientId) {
      throw new BadRequestException('patientId is required');
    }

    const record = this.recordRepository.create({
      ...template.defaultData,
      ...dto.data,
      patientId: dto.patientId,
      templateId: template.id,
      createdBy: requesterId,
    });

    return this.recordRepository.save(record);
  }
}
