import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import * as request from 'supertest';
import {
  CdsClientAuthGuard,
  CdsClientRateLimitGuard,
  CdsHooksController,
} from '../../src/pharmacy/controllers/cds-hooks.controller';
import { DrugInteractionService } from '../../src/pharmacy/services/drug-interaction.service';

describe('CDS Hooks (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      controllers: [CdsHooksController],
      providers: [
        CdsClientAuthGuard,
        CdsClientRateLimitGuard,
        { provide: DrugInteractionService, useValue: { checkInteractions: jest.fn() } },
      ],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('returns 401 when a CDS client omits credentials', () =>
    request(app.getHttpServer())
      .post('/cds-hooks/drug-interaction-check')
      .send({ hookInstance: 'test', hook: 'medication-prescribe', medications: [] })
      .expect(401));
});
