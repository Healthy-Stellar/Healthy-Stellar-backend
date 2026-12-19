import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { KeyManagementModule } from '../key-management.module';
import { KeyManagementService } from '../key-management.service';
import { KeyManagementController } from '../key-management.controller';

describe('Key Management Integration', () => {
  let app: INestApplication;
  let keyManagementService: KeyManagementService;
  let keyManagementController: KeyManagementController;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [KeyManagementModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();

    keyManagementService = moduleFixture.get<KeyManagementService>(KeyManagementService);
    keyManagementController = moduleFixture.get<KeyManagementController>(KeyManagementController);
  });

  afterAll(async () => {
    await app.close();
  });

  it('should be defined', () => {
    expect(keyManagementService).toBeDefined();
    expect(keyManagementController).toBeDefined();
  });
});
