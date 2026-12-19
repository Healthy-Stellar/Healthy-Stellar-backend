import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ForbiddenException } from '@nestjs/common';
import { RecordTemplateService } from './record-template.service';
import { RecordTemplate } from '../entities/record-template.entity';
import { Record } from '../entities/record.entity';
import { AccessControlService } from '../../access-control/access-control.service';

describe('RecordTemplateService', () => {
  let service: RecordTemplateService;
  let templateRepository: { find: jest.Mock; findOne: jest.Mock };
  let recordRepository: { create: jest.Mock; save: jest.Mock };
  let accessControlService: { verifyAccess: jest.Mock };

  beforeEach(async () => {
    templateRepository = {
      find: jest.fn(),
      findOne: jest.fn(),
    };
    recordRepository = {
      create: jest.fn(),
      save: jest.fn(),
    };
    accessControlService = {
      verifyAccess: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RecordTemplateService,
        {
          provide: getRepositoryToken(RecordTemplate),
          useValue: templateRepository,
        },
        {
          provide: getRepositoryToken(Record),
          useValue: recordRepository,
        },
        {
          provide: AccessControlService,
          useValue: accessControlService,
        },
      ],
    }).compile();

    service = module.get<RecordTemplateService>(RecordTemplateService);
  });

  describe('createFromTemplate', () => {
    it('throws ForbiddenException when provider has no access grant for the patient', async () => {
      templateRepository.findOne.mockResolvedValue({
        id: 'template-1',
        type: 'note',
        defaultData: {},
      });
      accessControlService.verifyAccess.mockResolvedValue(false);

      await expect(
        service.createFromTemplate('template-1', 'patient-1', 'provider-1'),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expect(accessControlService.verifyAccess).toHaveBeenCalledWith(
        'provider-1',
        'patient-1',
      );
      expect(recordRepository.save).not.toHaveBeenCalled();
    });

    it('creates a record when provider has access', async () => {
      templateRepository.findOne.mockResolvedValue({
        id: 'template-1',
        type: 'note',
        defaultData: { foo: 'bar' },
      });
      accessControlService.verifyAccess.mockResolvedValue(true);
      recordRepository.create.mockReturnValue({ id: 'record-1' });
      recordRepository.save.mockResolvedValue({ id: 'record-1' });

      const result = await service.createFromTemplate(
        'template-1',
        'patient-1',
        'provider-1',
      );

      expect(result).toEqual({ id: 'record-1' });
      expect(recordRepository.save).toHaveBeenCalled();
    });
  });
});
