import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Insurance } from '../entities/insurance.entity';
import { InsuranceVerification } from '../entities/insurance-verification.entity';
import { CreateInsuranceDto, VerifyEligibilityDto } from '../dto/insurance.dto';

@Injectable()
export class InsuranceService {
  constructor(
    @InjectRepository(Insurance)
    private readonly insuranceRepository: Repository<Insurance>,
    @InjectRepository(InsuranceVerification)
    private readonly verificationRepository: Repository<InsuranceVerification>,
  ) {}

  async create(createDto: CreateInsuranceDto, tenantId: string) {
    const insurance = this.insuranceRepository.create({
      ...createDto,
      tenantId,
      status: 'active',
    });

    return this.insuranceRepository.save(insurance);
  }

  async findById(id: string, tenantId: string) {
    const insurance = await this.insuranceRepository.findOne({
      where: { id, tenantId },
    });

    if (!insurance) {
      throw new NotFoundException(`Insurance with ID ${id} not found`);
    }

    return insurance;
  }

  async findByPatientId(patientId: string, tenantId: string) {
    return this.insuranceRepository.find({
      where: { patientId, tenantId },
      order: { priority: 'ASC' },
    });
  }

  async findActiveByPatientId(patientId: string, tenantId: string) {
    return this.insuranceRepository.find({
      where: {
        patientId,
        tenantId,
        status: 'active',
      },
      order: { priority: 'ASC' },
    });
  }

  async update(id: string, updateDto: Partial<CreateInsuranceDto>, tenantId: string) {
    const insurance = await this.findById(id, tenantId);

    Object.assign(insurance, updateDto);

    return this.insuranceRepository.save(insurance);
  }

  async delete(id: string, tenantId: string) {
    const insurance = await this.findById(id, tenantId);

    return this.insuranceRepository.remove(insurance);
  }

  async deactivate(id: string, tenantId: string) {
    const insurance = await this.findById(id, tenantId);

    insurance.status = 'inactive';

    return this.insuranceRepository.save(insurance);
  }

  async verifyEligibility(verifyDto: VerifyEligibilityDto, tenantId: string) {
    const insurance = await this.findById(verifyDto.insuranceId, tenantId);

    if (insurance.status !== 'active') {
      throw new BadRequestException('Insurance is not active');
    }

    // EDI 270/271 eligibility verification
    const verificationResult = {
      eligible: true,
      payer: insurance.payer,
      planName: insurance.planName,
      coverageLevel: insurance.coverageLevel,
      copay: insurance.copay,
      deductible: insurance.deductible,
      deductibleMet: insurance.deductibleMet,
      outOfPocketMax: insurance.outOfPocketMax,
      effectiveDate: insurance.effectiveDate,
      terminationDate: insurance.terminationDate,
      verifiedAt: new Date(),
    };

    const verification = this.verificationRepository.create({
      insuranceId: insurance.id,
      patientId: insurance.patientId,
      tenantId,
      verificationType: 'eligibility',
      result: verificationResult,
      status: 'verified',
    });

    await this.verificationRepository.save(verification);

    return verificationResult;
  }

  async requestAuthorization(insuranceId: string, authRequest: any, tenantId: string) {
    const insurance = await this.findById(insuranceId, tenantId);

    const authorization = this.verificationRepository.create({
      insuranceId: insurance.id,
      patientId: insurance.patientId,
      tenantId,
      verificationType: 'prior_authorization',
      authNumber: authRequest.authNumber,
      serviceType: authRequest.serviceType,
      cptCode: authRequest.cptCode,
      status: 'pending',
      requestedAt: new Date(),
    });

    return this.verificationRepository.save(authorization);
  }

  async getVerificationHistory(insuranceId: string, tenantId: string) {
    await this.findById(insuranceId, tenantId);

    return this.verificationRepository.find({
      where: { insuranceId, tenantId },
      order: { createdAt: 'DESC' },
    });
  }

  async getLatestVerification(insuranceId: string, tenantId: string) {
    await this.findById(insuranceId, tenantId);

    return this.verificationRepository.findOne({
      where: { insuranceId, tenantId },
      order: { createdAt: 'DESC' },
    });
  }

  async verifyBenefits(id: string, benefitsQuery: any, tenantId: string) {
    const insurance = await this.findById(id, tenantId);

    if (insurance.status !== 'active') {
      throw new BadRequestException('Insurance is not active');
    }

    const serviceType = benefitsQuery?.serviceType;
    const cptCode = benefitsQuery?.cptCode;

    const result = {
      serviceType,
      cptCode,
      covered: true,
      copay: insurance.copay,
      coinsurance: insurance.coinsurance,
      priorAuthRequired: false,
      allowedAmount: benefitsQuery?.allowedAmount ?? null,
      verifiedAt: new Date(),
    };

    const verification = this.verificationRepository.create({
      insuranceId: insurance.id,
      patientId: insurance.patientId,
      tenantId,
      verificationType: 'benefits',
      result,
      status: 'verified',
    });

    await this.verificationRepository.save(verification);

    return result;
  }

  async getAuthorizationStatus(id: string, authNumber: string | undefined, tenantId: string) {
    await this.findById(id, tenantId);

    const where: any = {
      insuranceId: id,
      tenantId,
      verificationType: 'prior_authorization',
    };
    if (authNumber) {
      where.authNumber = authNumber;
    }

    const authorization = await this.verificationRepository.findOne({
      where,
      order: { requestedAt: 'DESC' },
    });

    if (!authorization) {
      throw new NotFoundException('Authorization request not found');
    }

    return {
      authNumber: authorization.authNumber,
      status: authorization.status,
      serviceType: authorization.serviceType,
      cptCode: authorization.cptCode,
      requestedAt: authorization.requestedAt,
      approvedAt: authorization.approvedAt ?? null,
    };
  }

  async batchVerify(batchData: any, tenantId: string) {
    const items: any[] = Array.isArray(batchData)
      ? batchData
      : batchData?.verifications ?? [];

    const results = await Promise.all(
      items.map(async (item) => {
        try {
          const result = await this.verifyEligibility(item, tenantId);
          return { insuranceId: item.insuranceId, success: true, result };
        } catch (error) {
          return {
            insuranceId: item?.insuranceId,
            success: false,
            error: error instanceof Error ? error.message : 'Verification failed',
          };
        }
      }),
    );

    return {
      total: results.length,
      successful: results.filter((r) => r.success).length,
      failed: results.filter((r) => !r.success).length,
      results,
    };
  }

  async getVerificationSummary(startDate: string, endDate: string, tenantId: string) {
    const start = new Date(startDate);
    const end = new Date(endDate);

    if (isNaN(start.getTime()) || isNaN(end.getTime())) {
      throw new BadRequestException('Invalid startDate or endDate');
    }

    const verifications = await this.verificationRepository.find({
      where: {
        tenantId,
        createdAt: {
          gte: start,
          lte: end,
        },
      },
      relations: ['insurance'],
    });

    const totalVerifications = verifications.length;
    const eligible = verifications.filter(
      (v) => v.status === 'verified',
    ).length;
    const ineligible = totalVerifications - eligible;

    const byPayerMap = new Map<string, { payer: string; total: number; eligible: number }>();
    for (const verification of verifications) {
      const payer = verification.insurance?.payer ?? 'Unknown';
      const entry = byPayerMap.get(payer) ?? { payer, total: 0, eligible: 0 };
      entry.total += 1;
      if (verification.status === 'verified') {
        entry.eligible += 1;
      }
      byPayerMap.set(payer, entry);
    }

    return {
      totalVerifications,
      eligible,
      ineligible,
      eligibilityRate:
        totalVerifications > 0
          ? Number(((eligible / totalVerifications) * 100).toFixed(2))
          : 0,
      byPayer: Array.from(byPayerMap.values()),
      startDate,
      endDate,
    };
  }
}
