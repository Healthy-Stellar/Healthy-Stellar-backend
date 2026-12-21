import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { TransferService } from './transfer.service';
import {
  PatientTransfer,
  ReceiptStatus,
  TransferStatus,
} from '../entities/patient-transfer.entity';
import { HospitalRegistry } from '../entities/hospital-registry.entity';
import { MedicalRecordsService } from '../../medical-records/services/medical-records.service';
import { AccessControlService } from '../../access-control/services/access-control.service';
import { NotificationsService } from '../../notifications/services/notifications.service';
import { StellarContractService } from '../../blockchain/stellar-contract.service';

jest.mock('../../medical-records/services/medical-records.service', () => ({
  MedicalRecordsService: class MedicalRecordsService {},
}));

jest.mock('../../access-control/services/access-control.service', () => ({
  AccessControlService: class AccessControlService {},
}));

describe('TransferService', () => {
  let service: TransferService;
  let medicalRecordsService: { shareWithHospital: jest.Mock };
  let accessControlService: { revokeAccessByPatient: jest.Mock };
  let stellarContractService: { anchorRecord: jest.Mock };
  let mockManager: { save: jest.Mock };
  let mockTransferRepository: {
    findOne: jest.Mock;
    save: jest.Mock;
    manager: { transaction: jest.Mock };
  };
  let transactionCommitted: boolean;

  const pendingTransfer = () => ({
    id: 'transfer-1',
    patientId: 'patient-1',
    patientName: 'Jane Doe',
    fromHospitalId: 'hospital-from',
    toHospitalId: 'hospital-to',
    status: TransferStatus.PENDING,
    sharedRecordIds: ['record-1', 'record-2'],
    fromHospital: { email: 'from@hospital.test' },
    toHospital: { email: 'to@hospital.test' },
  });

  beforeEach(async () => {
    mockManager = {
      save: jest.fn((_entity, data) => Promise.resolve(data)),
    };

    mockTransferRepository = {
      findOne: jest.fn(),
      save: jest.fn((_data) => Promise.resolve(_data)),
      manager: {
        transaction: jest.fn(
          async (cb: (manager: { save: jest.Mock }) => Promise<unknown>): Promise<unknown> => {
            const result = await cb(mockManager);
            transactionCommitted = true;
            return result;
          },
        ),
      },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TransferService,
        { provide: getRepositoryToken(PatientTransfer), useValue: mockTransferRepository },
        { provide: getRepositoryToken(HospitalRegistry), useValue: { findOne: jest.fn() } },
        {
          provide: MedicalRecordsService,
          useValue: { shareWithHospital: jest.fn().mockResolvedValue(undefined) },
        },
        {
          provide: AccessControlService,
          useValue: { revokeAccessByPatient: jest.fn().mockResolvedValue(undefined) },
        },
        {
          provide: NotificationsService,
          useValue: { emitRecordUploaded: jest.fn() },
        },
        {
          provide: StellarContractService,
          useValue: {
            anchorRecord: jest.fn().mockResolvedValue({ txHash: 'stellar-tx-abc' }),
          },
        },
      ],
    }).compile();

    service = module.get(TransferService);
    medicalRecordsService = module.get(MedicalRecordsService);
    accessControlService = module.get(AccessControlService);
    stellarContractService = module.get(StellarContractService);
    transactionCommitted = false;
  });

  describe('acceptTransfer', () => {
    it('completes the transfer when sharing and revocation succeed', async () => {
      mockTransferRepository.findOne.mockResolvedValue(pendingTransfer());

      const result = await service.acceptTransfer('transfer-1', { acceptedBy: 'user-1' });

      expect(result.status).toBe(TransferStatus.COMPLETED);
      expect(medicalRecordsService.shareWithHospital).toHaveBeenCalledTimes(2);
      expect(accessControlService.revokeAccessByPatient).toHaveBeenCalledWith(
        'patient-1',
        'hospital-from',
        mockManager,
      );
      expect(mockTransferRepository.manager.transaction).toHaveBeenCalledTimes(1);
      expect(mockManager.save).toHaveBeenCalledTimes(1);
      expect(stellarContractService.anchorRecord).toHaveBeenCalledWith({
        patientId: 'patient-1',
        cid: 'transfer:transfer-1',
      });
      expect(transactionCommitted).toBe(true);
      expect(result.stellarTxHash).toBe('stellar-tx-abc');
      expect(result.receiptStatus).toBe(ReceiptStatus.ANCHORED);
      expect(mockTransferRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({
          stellarTxHash: 'stellar-tx-abc',
          receiptStatus: ReceiptStatus.ANCHORED,
        }),
      );
      expect(result.stellarTxHash).not.toMatch(/^sim-/);
    });

    it('keeps the receipt pending and never persists a simulated hash when anchoring fails', async () => {
      mockTransferRepository.findOne.mockResolvedValue(pendingTransfer());
      stellarContractService.anchorRecord.mockRejectedValue(new Error('Stellar unavailable'));

      const result = await service.acceptTransfer('transfer-1', { acceptedBy: 'user-1' });

      expect(result.status).toBe(TransferStatus.COMPLETED);
      expect(result.stellarTxHash).toBeNull();
      expect(result.receiptStatus).toBe(ReceiptStatus.PENDING);
      expect(mockManager.save).toHaveBeenCalledWith(
        PatientTransfer,
        expect.objectContaining({
          stellarTxHash: null,
          receiptStatus: ReceiptStatus.PENDING,
        }),
      );
      expect(mockTransferRepository.save).not.toHaveBeenCalled();
    });

    it('does not mark the transfer COMPLETED when record sharing fails', async () => {
      mockTransferRepository.findOne.mockResolvedValue(pendingTransfer());
      medicalRecordsService.shareWithHospital.mockRejectedValueOnce(new Error('IPFS unavailable'));

      await expect(service.acceptTransfer('transfer-1', { acceptedBy: 'user-1' })).rejects.toThrow(
        'IPFS unavailable',
      );

      expect(accessControlService.revokeAccessByPatient).not.toHaveBeenCalled();
      expect(mockManager.save).not.toHaveBeenCalled();
    });

    it('does not mark the transfer COMPLETED when access revocation fails', async () => {
      mockTransferRepository.findOne.mockResolvedValue(pendingTransfer());
      accessControlService.revokeAccessByPatient.mockRejectedValueOnce(
        new Error('access-control unavailable'),
      );

      await expect(service.acceptTransfer('transfer-1', { acceptedBy: 'user-1' })).rejects.toThrow(
        'access-control unavailable',
      );

      expect(mockManager.save).not.toHaveBeenCalled();
    });
  });
});
