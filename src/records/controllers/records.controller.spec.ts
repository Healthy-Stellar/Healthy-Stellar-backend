// RecordsService and the auth/access guards pull in modules that can't be
// loaded in isolation (RecordsService is truncated; JwtAuthGuard and
// RecordAccessGuard need the full auth/access-control graph). The controller
// only needs their classes as DI tokens / guard references, so stub them.
jest.mock('../services/records.service', () => ({ RecordsService: class RecordsService {} }));
jest.mock('../services/record-download.service', () => ({
  RecordDownloadService: class RecordDownloadService {},
}));
jest.mock('../services/record-attachment-upload.service', () => ({
  RecordAttachmentUploadService: class RecordAttachmentUploadService {},
}));
jest.mock('../services/related-records.service', () => ({
  RelatedRecordsService: class RelatedRecordsService {},
}));
jest.mock('../services/record-version.service', () => ({
  RecordVersionService: class RecordVersionService {},
}));
jest.mock('../services/record-diff.service', () => ({
  RecordDiffService: class RecordDiffService {},
}));
jest.mock('../../auth/guards/jwt-auth.guard', () => ({ JwtAuthGuard: class JwtAuthGuard {} }));
jest.mock('../guards/record-access.guard', () => ({
  RecordAccessGuard: class RecordAccessGuard {},
}));
jest.mock('../../roles/medical-rbac.guard', () => ({ MedicalRbacGuard: class MedicalRbacGuard {} }));

import {
  BadRequestException,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  INestApplication,
  NotFoundException,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Readable } from 'stream';
import * as request from 'supertest';
import { RecordsController } from './records.controller';
import { RecordsService } from '../services/records.service';
import { RecordDownloadService } from '../services/record-download.service';
import { RecordAttachmentUploadService } from '../services/record-attachment-upload.service';
import { RelatedRecordsService } from '../services/related-records.service';
import { RecordVersionService } from '../services/record-version.service';
import { RecordDiffService } from '../services/record-diff.service';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RecordAccessGuard } from '../guards/record-access.guard';
import { MedicalRbacGuard } from '../../roles/medical-rbac.guard';

const PATIENT_ID = '11111111-1111-4111-8111-111111111111';
const RECORD_ID = '22222222-2222-4222-8222-222222222222';
const AMEND_REASON = 'Lab value corrected after instrument recalibration';
const PDF_BYTES = Buffer.from('%PDF-1.4 test');

/** Bearer <userId> → req.user = { userId, role: 'patient' }; no header → 401. */
class StubJwtGuard implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest();
    const auth: string | undefined = req.headers.authorization;
    if (!auth?.startsWith('Bearer ')) throw new UnauthorizedException();
    const userId = auth.slice(7);
    // "anon" simulates a token whose payload carries no user id.
    req.user = userId === 'anon' ? { role: 'patient' } : { userId, role: 'patient' };
    return true;
  }
}

const allow: CanActivate = { canActivate: () => true };

describe('RecordsController', () => {
  let app: INestApplication;
  let controller: RecordsController;

  const recordsService = {
    uploadRecord: jest.fn(),
    findAll: jest.fn(),
    search: jest.fn(),
    findRecent: jest.fn(),
    generateQrCode: jest.fn(),
  };
  const downloadService = { download: jest.fn() };
  const attachmentService = { uploadAttachment: jest.fn() };
  const relatedService = { findRelated: jest.fn() };
  const versionService = { amend: jest.fn(), getVersions: jest.fn(), getVersion: jest.fn() };
  const diffService = { computeDiff: jest.fn() };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [RecordsController],
      providers: [
        { provide: RecordsService, useValue: recordsService },
        { provide: RecordDownloadService, useValue: downloadService },
        { provide: RecordAttachmentUploadService, useValue: attachmentService },
        { provide: RelatedRecordsService, useValue: relatedService },
        { provide: RecordVersionService, useValue: versionService },
        { provide: RecordDiffService, useValue: diffService },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(new StubJwtGuard())
      .overrideGuard(RecordAccessGuard)
      .useValue(allow)
      .overrideGuard(MedicalRbacGuard)
      .useValue(allow)
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();
    controller = moduleRef.get(RecordsController);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.resetAllMocks();
  });

  // ── POST /records/:id/amend ──────────────────────────────────────────────

  describe('POST /records/:id/amend', () => {
    it('calls RecordVersionService.amend with the file bytes and the caller as owner', async () => {
      const response = { recordId: RECORD_ID, version: 2, cid: 'cid-2', stellarTxHash: 'tx-2' };
      versionService.amend.mockResolvedValue(response);

      const res = await request(app.getHttpServer())
        .post(`/records/${RECORD_ID}/amend`)
        .set('Authorization', `Bearer ${PATIENT_ID}`)
        .field('amendmentReason', AMEND_REASON)
        .attach('file', PDF_BYTES, 'record.bin')
        .expect(201);

      expect(res.body).toEqual(response);
      expect(versionService.amend).toHaveBeenCalledWith(
        RECORD_ID,
        expect.objectContaining({ amendmentReason: AMEND_REASON }),
        PDF_BYTES,
        PATIENT_ID,
      );
    });

    it('400s without a file', async () => {
      await request(app.getHttpServer())
        .post(`/records/${RECORD_ID}/amend`)
        .set('Authorization', `Bearer ${PATIENT_ID}`)
        .field('amendmentReason', AMEND_REASON)
        .expect(400);
      expect(versionService.amend).not.toHaveBeenCalled();
    });

    it('400s when the amendment reason is shorter than 20 characters', async () => {
      await request(app.getHttpServer())
        .post(`/records/${RECORD_ID}/amend`)
        .set('Authorization', `Bearer ${PATIENT_ID}`)
        .field('amendmentReason', 'too short')
        .attach('file', PDF_BYTES, 'record.bin')
        .expect(400);
      expect(versionService.amend).not.toHaveBeenCalled();
    });

    it('propagates the owner check from the version service as 403', async () => {
      versionService.amend.mockRejectedValue(
        new ForbiddenException('Only the record owner may amend this record'),
      );

      await request(app.getHttpServer())
        .post(`/records/${RECORD_ID}/amend`)
        .set('Authorization', 'Bearer someone-else')
        .field('amendmentReason', AMEND_REASON)
        .attach('file', PDF_BYTES, 'record.bin')
        .expect(403);
    });

    it('401s when the caller identity cannot be resolved', async () => {
      await request(app.getHttpServer())
        .post(`/records/${RECORD_ID}/amend`)
        .set('Authorization', 'Bearer anon')
        .field('amendmentReason', AMEND_REASON)
        .attach('file', PDF_BYTES, 'record.bin')
        .expect(401);
      expect(versionService.amend).not.toHaveBeenCalled();
    });
  });

  // ── POST /records/:id/attachments ────────────────────────────────────────

  describe('POST /records/:id/attachments', () => {
    it('calls uploadAttachment with the multer file and the JWT user as uploader', async () => {
      const result = { attachmentId: 'att-1', cid: 'cid-att', fileSize: PDF_BYTES.length };
      attachmentService.uploadAttachment.mockResolvedValue(result);

      const res = await request(app.getHttpServer())
        .post(`/records/${RECORD_ID}/attachments`)
        .set('Authorization', `Bearer ${PATIENT_ID}`)
        .field('uploaderEmail', 'provider@hospital.com')
        .field('description', 'Lab results')
        .attach('file', PDF_BYTES, { filename: 'labs.pdf', contentType: 'application/pdf' })
        .expect(201);

      expect(res.body).toEqual(result);
      expect(attachmentService.uploadAttachment).toHaveBeenCalledTimes(1);
      const [recordId, file, uploader] = attachmentService.uploadAttachment.mock.calls[0];
      expect(recordId).toBe(RECORD_ID);
      expect(file.buffer).toEqual(PDF_BYTES);
      expect(file.originalname).toBe('labs.pdf');
      expect(file.mimetype).toBe('application/pdf');
      expect(uploader).toBe(PATIENT_ID);
    });

    it('400s without a file', async () => {
      await request(app.getHttpServer())
        .post(`/records/${RECORD_ID}/attachments`)
        .set('Authorization', `Bearer ${PATIENT_ID}`)
        .field('uploaderEmail', 'provider@hospital.com')
        .expect(400);
      expect(attachmentService.uploadAttachment).not.toHaveBeenCalled();
    });

    it('401s (not a ReferenceError 500) when the caller identity cannot be resolved', async () => {
      await request(app.getHttpServer())
        .post(`/records/${RECORD_ID}/attachments`)
        .set('Authorization', 'Bearer anon')
        .field('uploaderEmail', 'provider@hospital.com')
        .attach('file', PDF_BYTES, { filename: 'labs.pdf', contentType: 'application/pdf' })
        .expect(401);
    });

    it('propagates a missing record as 404', async () => {
      attachmentService.uploadAttachment.mockRejectedValue(new NotFoundException());

      await request(app.getHttpServer())
        .post(`/records/${RECORD_ID}/attachments`)
        .set('Authorization', `Bearer ${PATIENT_ID}`)
        .field('uploaderEmail', 'provider@hospital.com')
        .attach('file', PDF_BYTES, { filename: 'labs.pdf', contentType: 'application/pdf' })
        .expect(404);
    });
  });

  // ── GET /records/:id/download ────────────────────────────────────────────

  describe('GET /records/:id/download', () => {
    const asBuffer = (r: any, cb: (err: Error | null, body: Buffer) => void) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    };

    it('passes requester, IP and user agent and streams with the service content type', async () => {
      downloadService.download.mockResolvedValue({
        stream: Readable.from(Buffer.from('decrypted-bytes')),
        contentType: 'application/pdf',
        filename: `record-${RECORD_ID}.bin`,
      });

      const res = await request(app.getHttpServer())
        .get(`/records/${RECORD_ID}/download`)
        .set('Authorization', `Bearer ${PATIENT_ID}`)
        .set('User-Agent', 'jest-agent')
        .buffer(true)
        .parse(asBuffer)
        .expect(200);

      expect(downloadService.download).toHaveBeenCalledWith(
        RECORD_ID,
        PATIENT_ID,
        expect.any(String),
        'jest-agent',
      );
      expect(res.headers['content-type']).toBe('application/pdf');
      expect(res.headers['content-disposition']).toBe(
        `attachment; filename="record-${RECORD_ID}.bin"`,
      );
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.body.toString()).toBe('decrypted-bytes');
    });

    it('strips characters that could break the Content-Disposition header', async () => {
      downloadService.download.mockResolvedValue({
        stream: Readable.from(Buffer.from('x')),
        contentType: 'application/octet-stream',
        filename: 'record-a"; evil=1.bin',
      });

      const res = await request(app.getHttpServer())
        .get(`/records/${RECORD_ID}/download`)
        .set('Authorization', `Bearer ${PATIENT_ID}`)
        .buffer(true)
        .parse(asBuffer)
        .expect(200);

      expect(res.headers['content-disposition']).toBe('attachment; filename="record-a___evil_1.bin"');
    });

    it('propagates a denied download as 403', async () => {
      downloadService.download.mockRejectedValue(new ForbiddenException());

      await request(app.getHttpServer())
        .get(`/records/${RECORD_ID}/download`)
        .set('Authorization', 'Bearer stranger')
        .expect(403);
    });
  });

  // ── Remaining routes (handler level) ─────────────────────────────────────

  describe('uploadRecord', () => {
    const file = { buffer: PDF_BYTES } as Express.Multer.File;

    it('uploads with the caller as provider', async () => {
      recordsService.uploadRecord.mockResolvedValue({ recordId: RECORD_ID });
      const dto: any = { patientId: PATIENT_ID };

      await controller.uploadRecord(dto, file, { user: { userId: PATIENT_ID, role: 'patient' } });

      expect(recordsService.uploadRecord).toHaveBeenCalledWith(dto, PDF_BYTES, PATIENT_ID);
    });

    it('rejects a missing file', async () => {
      await expect(
        controller.uploadRecord({} as any, undefined, { user: { userId: PATIENT_ID } }),
      ).rejects.toThrow(BadRequestException);
    });

    it("forbids a patient uploading into another patient's chart", async () => {
      await expect(
        controller.uploadRecord({ patientId: 'other' } as any, file, {
          user: { userId: PATIENT_ID, role: 'patient' },
        }),
      ).rejects.toThrow(ForbiddenException);
      expect(recordsService.uploadRecord).not.toHaveBeenCalled();
    });
  });

  it('findAll scopes the query to the caller', async () => {
    recordsService.findAll.mockResolvedValue({ data: [], meta: {} });
    const query: any = { page: 1, pageSize: 20 };

    await controller.findAll(query, { user: { userId: PATIENT_ID, role: 'patient' } });

    expect(recordsService.findAll).toHaveBeenCalledWith(query, { userId: PATIENT_ID, role: 'patient' });
  });

  it('getQrCode wraps the service result', async () => {
    recordsService.generateQrCode.mockResolvedValue('data:image/png;base64,abc');

    await expect(controller.getQrCode(RECORD_ID, { user: { userId: PATIENT_ID } })).resolves.toEqual({
      qrCode: 'data:image/png;base64,abc',
    });
    expect(recordsService.generateQrCode).toHaveBeenCalledWith(RECORD_ID, PATIENT_ID);
  });

  it('getRecent populates medicalUser for the RBAC guard', async () => {
    recordsService.findRecent.mockResolvedValue([]);
    const req: any = { user: { userId: 'admin-1', role: 'admin' } };

    await controller.getRecent(req);

    expect(req.medicalUser).toEqual({ id: 'admin-1', role: 'admin' });
  });

  it('version, diff and related routes pass the authenticated requester', async () => {
    const req = { user: { userId: PATIENT_ID } };

    await controller.listVersions(RECORD_ID, 2, 10, req);
    await controller.getVersion(RECORD_ID, 3, req);
    await controller.diffVersions(RECORD_ID, 1, 2, req);
    await controller.getRelated(RECORD_ID, req);

    expect(versionService.getVersions).toHaveBeenCalledWith(RECORD_ID, PATIENT_ID, 2, 10);
    expect(versionService.getVersion).toHaveBeenCalledWith(RECORD_ID, 3, PATIENT_ID);
    expect(diffService.computeDiff).toHaveBeenCalledWith(RECORD_ID, 1, 2, PATIENT_ID);
    expect(relatedService.findRelated).toHaveBeenCalledWith(RECORD_ID, PATIENT_ID);
  });
});
