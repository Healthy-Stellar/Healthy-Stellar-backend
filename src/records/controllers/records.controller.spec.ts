// RecordsService is truncated in this tree (tracked separately), and the
// controller only needs its type as an injection token here.
jest.mock('../services/records.service', () => ({ RecordsService: class RecordsService {} }));
// Guards are not exercised by direct controller calls; jwt-auth.guard has an
// unrelated broken import, so stub it like the e2e suites do.
jest.mock('../../auth/guards/jwt-auth.guard', () => ({ JwtAuthGuard: class JwtAuthGuard {} }));

import { BadRequestException, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { Readable } from 'stream';
import { RecordsController } from './records.controller';
import { RecordType } from '../dto/create-record.dto';
import { UserRole } from '../../auth/entities/user.entity';

const OWNER_ID = 'patient-1';
const RECORD_ID = 'record-123';

const makeFile = (overrides: Partial<Express.Multer.File> = {}): Express.Multer.File =>
  ({
    fieldname: 'file',
    originalname: 'report.pdf',
    encoding: '7bit',
    mimetype: 'application/pdf',
    size: 1024,
    destination: '',
    filename: '',
    path: '',
    buffer: Buffer.from('%PDF-1.7 encrypted bytes'),
    stream: undefined as any,
    ...overrides,
  }) as Express.Multer.File;

describe('RecordsController', () => {
  let controller: RecordsController;

  const recordsService = {
    uploadRecord: jest.fn(),
    findAll: jest.fn(),
    generateQrCode: jest.fn(),
  };
  const recordDownloadService = { download: jest.fn() };
  const recordAttachmentUploadService = { uploadAttachment: jest.fn() };
  const relatedRecordsService = { findRelated: jest.fn() };
  const recordVersionService = {
    amend: jest.fn(),
    getVersions: jest.fn(),
    getVersion: jest.fn(),
  };
  const recordDiffService = { computeDiff: jest.fn() };

  beforeEach(() => {
    jest.clearAllMocks();
    controller = new RecordsController(
      recordsService as any,
      recordDownloadService as any,
      recordAttachmentUploadService as any,
      relatedRecordsService as any,
      recordVersionService as any,
      recordDiffService as any,
    );
  });

  describe('uploadRecord', () => {
    const dto = {
      patientId: OWNER_ID,
      recordType: RecordType.MEDICAL_REPORT,
      description: 'Test record',
    } as any;

    it('uploads with the authenticated user as provider', async () => {
      recordsService.uploadRecord.mockResolvedValue({ recordId: 'r1' });
      const file = makeFile();

      const result = await controller.uploadRecord(dto, file, {
        user: { userId: 'doc-1', role: UserRole.PHYSICIAN },
      });

      expect(result).toEqual({ recordId: 'r1' });
      expect(recordsService.uploadRecord).toHaveBeenCalledWith(dto, file.buffer, 'doc-1');
    });

    it('rejects a missing file', async () => {
      await expect(controller.uploadRecord(dto, undefined, { user: { userId: 'doc-1' } })).rejects.toThrow(
        'Encrypted record file is required',
      );
    });

    it("stops a patient uploading into another patient's chart", async () => {
      await expect(
        controller.uploadRecord(dto, makeFile(), { user: { userId: 'patient-2', role: UserRole.PATIENT } }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(recordsService.uploadRecord).not.toHaveBeenCalled();
    });
  });

  describe('findAll', () => {
    it('passes the query and caller to the service', async () => {
      recordsService.findAll.mockResolvedValue({ data: [], meta: {} });

      await controller.findAll({ page: 2 } as any, { user: { userId: OWNER_ID, role: UserRole.PATIENT } });

      expect(recordsService.findAll).toHaveBeenCalledWith(
        { page: 2 },
        { userId: OWNER_ID, role: UserRole.PATIENT },
      );
    });
  });

  describe('getQrCode', () => {
    it('returns the QR code for the caller', async () => {
      recordsService.generateQrCode.mockResolvedValue('data:image/png;base64,abc');

      const result = await controller.getQrCode(RECORD_ID, { user: { userId: OWNER_ID } });

      expect(result).toEqual({ qrCode: 'data:image/png;base64,abc' });
      expect(recordsService.generateQrCode).toHaveBeenCalledWith(RECORD_ID, OWNER_ID);
    });
  });

  // ── POST /records/:id/amend (HIPAA right to amend) ──────────────────────────
  describe('amendRecord', () => {
    const dto = { amendmentReason: 'Lab value corrected after recalibration' };

    it('creates a new version through RecordVersionService.amend as the caller', async () => {
      const response = { recordId: RECORD_ID, version: 2, cid: 'QmNew', stellarTxHash: 'tx' };
      recordVersionService.amend.mockResolvedValue(response);
      const file = makeFile();

      const result = await controller.amendRecord(RECORD_ID, dto, file, { user: { userId: OWNER_ID } });

      expect(result).toEqual(response);
      expect(recordVersionService.amend).toHaveBeenCalledWith(RECORD_ID, dto, file.buffer, OWNER_ID);
    });

    it('falls back to req.user.id', async () => {
      recordVersionService.amend.mockResolvedValue({});
      const file = makeFile();

      await controller.amendRecord(RECORD_ID, dto, file, { user: { id: OWNER_ID } });

      expect(recordVersionService.amend).toHaveBeenCalledWith(RECORD_ID, dto, file.buffer, OWNER_ID);
    });

    it('rejects a missing file', async () => {
      await expect(
        controller.amendRecord(RECORD_ID, dto, undefined, { user: { userId: OWNER_ID } }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(recordVersionService.amend).not.toHaveBeenCalled();
    });

    it('rejects an unresolved identity with 401 instead of amending as nobody', async () => {
      await expect(controller.amendRecord(RECORD_ID, dto, makeFile(), {})).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(recordVersionService.amend).not.toHaveBeenCalled();
    });

    it('propagates the owner check from the service', async () => {
      recordVersionService.amend.mockRejectedValue(
        new ForbiddenException('Only the record owner may amend this record'),
      );

      await expect(
        controller.amendRecord(RECORD_ID, dto, makeFile(), { user: { userId: 'someone-else' } }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  // ── GET /records/:id/download ──────────────────────────────────────────────
  describe('downloadRecord', () => {
    const makeRes = () => ({ setHeader: jest.fn() });

    const mockDownload = (contentType = 'application/pdf', filename = 'record-123.bin') => {
      const stream = Readable.from(Buffer.from('decrypted-content'));
      const pipe = jest.spyOn(stream, 'pipe').mockImplementation((dest: any) => dest);
      recordDownloadService.download.mockResolvedValue({ stream, contentType, filename });
      return { stream, pipe };
    };

    it('passes requester, IP and user agent, and sets content and no-cache headers', async () => {
      const { pipe } = mockDownload();
      const res = makeRes();

      await controller.downloadRecord(
        RECORD_ID,
        { user: { userId: 'user-456' }, ip: '192.168.1.1', headers: { 'user-agent': 'Mozilla/5.0' } },
        res as any,
      );

      expect(recordDownloadService.download).toHaveBeenCalledWith(
        RECORD_ID,
        'user-456',
        '192.168.1.1',
        'Mozilla/5.0',
      );
      expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'application/pdf');
      expect(res.setHeader).toHaveBeenCalledWith(
        'Content-Disposition',
        'attachment; filename="record-123.bin"',
      );
      expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store, no-cache, must-revalidate');
      expect(res.setHeader).toHaveBeenCalledWith('Pragma', 'no-cache');
      expect(pipe).toHaveBeenCalledWith(res);
    });

    it('uses the content type the download service inferred', async () => {
      mockDownload('application/dicom', 'record-imaging.bin');
      const res = makeRes();

      await controller.downloadRecord(RECORD_ID, { user: { userId: 'u' }, headers: {} }, res as any);

      expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'application/dicom');
    });

    it("defaults a missing IP and user agent to 'unknown'", async () => {
      mockDownload();

      await controller.downloadRecord(RECORD_ID, { user: { userId: 'requester' }, headers: {} }, makeRes() as any);

      expect(recordDownloadService.download).toHaveBeenCalledWith(
        RECORD_ID,
        'requester',
        'unknown',
        'unknown',
      );
    });

    it('rejects an unresolved identity with 401', async () => {
      await expect(
        controller.downloadRecord(RECORD_ID, { headers: {} }, makeRes() as any),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(recordDownloadService.download).not.toHaveBeenCalled();
    });
  });

  // ── POST /records/:id/attachments ──────────────────────────────────────────
  describe('addAttachment', () => {
    const dto = { description: 'Lab report', uploaderEmail: 'provider@hospital.com' };

    it.each([
      ['PDF', 'application/pdf'],
      ['JPEG', 'image/jpeg'],
      ['PNG', 'image/png'],
      ['DICOM', 'application/dicom'],
    ])('uploads a %s attachment as the caller', async (_label, mimetype) => {
      const created = { attachmentId: 'att-1', cid: 'QmAtt', fileSize: 1024 };
      recordAttachmentUploadService.uploadAttachment.mockResolvedValue(created);
      const file = makeFile({ mimetype });

      const result = await controller.addAttachment(RECORD_ID, dto, file, { user: { userId: 'doc-1' } });

      expect(result).toEqual(created);
      expect(recordAttachmentUploadService.uploadAttachment).toHaveBeenCalledWith(RECORD_ID, file, 'doc-1');
    });

    it('rejects a missing file', async () => {
      await expect(
        controller.addAttachment(RECORD_ID, dto, undefined, { user: { userId: 'doc-1' } }),
      ).rejects.toThrow('Attachment file is required');
      expect(recordAttachmentUploadService.uploadAttachment).not.toHaveBeenCalled();
    });

    it('rejects an unresolved identity with 401', async () => {
      await expect(controller.addAttachment(RECORD_ID, dto, makeFile(), { user: {} })).rejects.toThrow(
        new UnauthorizedException('Authenticated user identity could not be resolved'),
      );
      expect(recordAttachmentUploadService.uploadAttachment).not.toHaveBeenCalled();
    });
  });

  describe('versions, diff and related', () => {
    const req = { user: { userId: OWNER_ID } };

    it('lists versions for the caller', async () => {
      recordVersionService.getVersions.mockResolvedValue({ data: [] });
      await controller.listVersions(RECORD_ID, 2, 10, req);
      expect(recordVersionService.getVersions).toHaveBeenCalledWith(RECORD_ID, OWNER_ID, 2, 10);
    });

    it('gets one version for the caller', async () => {
      recordVersionService.getVersion.mockResolvedValue({ version: 3 });
      await controller.getVersion(RECORD_ID, 3, req);
      expect(recordVersionService.getVersion).toHaveBeenCalledWith(RECORD_ID, 3, OWNER_ID);
    });

    it('diffs two versions for the caller', async () => {
      recordDiffService.computeDiff.mockResolvedValue({});
      await controller.diffVersions(RECORD_ID, 1, 2, req);
      expect(recordDiffService.computeDiff).toHaveBeenCalledWith(RECORD_ID, 1, 2, OWNER_ID);
    });

    it('lists related records for the caller', async () => {
      relatedRecordsService.findRelated.mockResolvedValue([]);
      await controller.getRelated(RECORD_ID, req);
      expect(relatedRecordsService.findRelated).toHaveBeenCalledWith(RECORD_ID, OWNER_ID);
    });
  });
});
