import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, Between, LessThan, MoreThanOrEqual } from 'typeorm';
import { RevenueReport } from '../entities/revenue-report.entity';
import { Billing } from '../entities/billing.entity';
import { InsuranceClaim } from '../entities/insurance-claim.entity';
import { Payment } from '../entities/payment.entity';
import { ClaimDenial } from '../entities/claim-denial.entity';
import {
  GenerateReportDto,
  ReportType,
  PeriodType,
  ARAgingReportDto,
  DenialAnalysisDto,
} from '../dto/report.dto';
import { ClaimStatus, PaymentStatus } from '../../common/enums';
import { v4 as uuidv4 } from 'uuid';

@Injectable()
export class ReportService {
  constructor(
    @InjectRepository(RevenueReport)
    private readonly reportRepository: Repository<RevenueReport>,
    @InjectRepository(Billing)
    private readonly billingRepository: Repository<Billing>,
    @InjectRepository(InsuranceClaim)
    private readonly claimRepository: Repository<InsuranceClaim>,
    @InjectRepository(Payment)
    private readonly paymentRepository: Repository<Payment>,
    @InjectRepository(ClaimDenial)
    private readonly denialRepository: Repository<ClaimDenial>,
  ) {}

  async generateReport(generateDto: GenerateReportDto): Promise<RevenueReport> {
    const startDate = new Date(generateDto.periodStart);
    const endDate = new Date(generateDto.periodEnd);

    const [billings, claims, payments, denials] = await Promise.all([
      this.billingRepository.find({
        where: { serviceDate: Between(startDate, endDate) },
        relations: ['lineItems', 'payments'],
      }),
      this.claimRepository.find({
        where: { serviceStartDate: Between(startDate, endDate) },
        relations: ['insurance'],
      }),
      this.paymentRepository.find({
        where: {
          paymentDate: Between(startDate, endDate),
          status: PaymentStatus.COMPLETED,
        },
      }),
      this.denialRepository.find({
        where: { denialDate: Between(startDate, endDate) },
      }),
    ]);

    const totalCharges = billings.reduce((sum, b) => sum + Number(b.totalCharges), 0);
    const totalPayments = payments.reduce((sum, p) => sum + Number(p.amount), 0);
    const totalAdjustments = billings.reduce((sum, b) => sum + Number(b.totalAdjustments), 0);
    const totalRefunds = payments
      .filter((p) => p.amount < 0)
      .reduce((sum, p) => sum + Math.abs(Number(p.amount)), 0);

    const outstandingAR = billings.reduce((sum, b) => sum + Number(b.balance), 0);

    const claimsSubmitted = claims.filter((c) => c.status !== ClaimStatus.DRAFT).length;
    const claimsPaid = claims.filter((c) => c.status === ClaimStatus.PAID).length;
    const claimsDenied = claims.filter((c) => c.status === ClaimStatus.DENIED).length;
    const claimsPending = claims.filter(
      (c) =>
        c.status === ClaimStatus.PENDING ||
        c.status === ClaimStatus.SUBMITTED ||
        c.status === ClaimStatus.ACCEPTED,
    ).length;

    const cleanClaimRate =
      claimsSubmitted > 0
        ? ((claimsSubmitted - claims.filter((c) => c.submissionAttempts > 1).length) /
            claimsSubmitted) *
          100
        : 0;

    const denialRate = claimsSubmitted > 0 ? (claimsDenied / claimsSubmitted) * 100 : 0;
    const collectionRate = totalCharges > 0 ? (totalPayments / totalCharges) * 100 : 0;

    const paidClaims = claims.filter((c) => c.adjudicatedAt);
    const totalDaysToPayment = paidClaims.reduce((sum, c) => {
      const days = Math.floor(
        (c.adjudicatedAt.getTime() - c.submittedAt.getTime()) / (1000 * 60 * 60 * 24),
      );
      return sum + days;
    }, 0);
    const averageDaysToPayment = paidClaims.length > 0 ? totalDaysToPayment / paidClaims.length : 0;

    const arAging = await this.calculateARAgingForPeriod(endDate);

    const payerMix = this.calculatePayerMix(claims, payments);
    const topDenialReasons = this.calculateTopDenialReasons(denials);
    const topProcedures = this.calculateTopProcedures(billings);
    const providerPerformance = this.calculateProviderPerformance(billings);
    const monthlyTrend = await this.calculateMonthlyTrend(startDate, endDate);

    const report = this.reportRepository.create({
      reportType: generateDto.reportType,
      periodType: generateDto.periodType,
      periodStart: startDate,
      periodEnd: endDate,
      generatedAt: new Date(),
      totalCharges,
      totalPayments,
      totalAdjustments,
      totalRefunds,
      netRevenue: totalPayments - totalRefunds,
      outstandingAR,
      arAging,
      claimsSubmitted,
      claimsPaid,
      claimsDenied,
      claimsPending,
      cleanClaimRate,
      denialRate,
      collectionRate,
      averageDaysToPayment,
      averageDaysInAR: 0,
      payerMix,
      topDenialReasons,
      topProcedures,
      providerPerformance,
      monthlyTrend,
      keyMetrics: {
        grossCollectionRate: collectionRate,
        netCollectionRate:
          totalCharges - totalAdjustments > 0
            ? (totalPayments / (totalCharges - totalAdjustments)) * 100
            : 0,
        adjustmentRate: totalCharges > 0 ? (totalAdjustments / totalCharges) * 100 : 0,
        badDebtRate: 0,
        costToCollect: 0,
      },
      notes: generateDto.notes,
    });

    return this.reportRepository.save(report);
  }

  async getRevenueCycleMetrics(
    tenantId: string,
    startDate?: Date,
    endDate?: Date,
  ): Promise<{
    totalCharges: number;
    totalPayments: number;
    totalAdjustments: number;
    outstandingAR: number;
    collectionRate: number;
    denialRate: number;
    cleanClaimRate: number;
    averageDaysToPayment: number;
    arAging: {
      current: number;
      days30: number;
      days60: number;
      days90: number;
      days120Plus: number;
    };
  }> {
    const periodEnd = endDate ?? new Date();
    const periodStart =
      startDate ?? new Date(periodEnd.getTime() - 365 * 24 * 60 * 60 * 1000);

    const [billings, claims, payments] = await Promise.all([
      this.billingRepository.find({
        where: { tenantId, serviceDate: Between(periodStart, periodEnd) },
      }),
      this.claimRepository.find({
        where: { tenantId, serviceStartDate: Between(periodStart, periodEnd) },
      }),
      this.paymentRepository.find({
        where: {
          tenantId,
          paymentDate: Between(periodStart, periodEnd),
          status: PaymentStatus.COMPLETED,
        },
      }),
    ]);

    const totalCharges = billings.reduce((sum, b) => sum + Number(b.totalCharges), 0);
    const totalPayments = payments.reduce((sum, p) => sum + Number(p.amount), 0);
    const totalAdjustments = billings.reduce((sum, b) => sum + Number(b.totalAdjustments), 0);
    const outstandingAR = billings.reduce((sum, b) => sum + Number(b.balance), 0);

    const claimsSubmitted = claims.filter((c) => c.status !== ClaimStatus.DRAFT).length;
    const claimsDenied = claims.filter((c) => c.status === ClaimStatus.DENIED).length;

    const cleanClaimRate =
      claimsSubmitted > 0
        ? ((claimsSubmitted - claims.filter((c) => c.submissionAttempts > 1).length) /
            claimsSubmitted) *
          100
        : 0;
    const denialRate = claimsSubmitted > 0 ? (claimsDenied / claimsSubmitted) * 100 : 0;
    const collectionRate = totalCharges > 0 ? (totalPayments / totalCharges) * 100 : 0;

    const paidClaims = claims.filter((c) => c.adjudicatedAt);
    const totalDaysToPayment = paidClaims.reduce((sum, c) => {
      const days = Math.floor(
        (c.adjudicatedAt.getTime() - c.submittedAt.getTime()) / (1000 * 60 * 60 * 24),
      );
      return sum + days;
    }, 0);
    const averageDaysToPayment = paidClaims.length > 0 ? totalDaysToPayment / paidClaims.length : 0;

    const arAging = await this.calculateARAgingForPeriod(periodEnd, tenantId);

    return {
      totalCharges,
      totalPayments,
      totalAdjustments,
      outstandingAR,
      collectionRate,
      denialRate,
      cleanClaimRate,
      averageDaysToPayment,
      arAging,
    };
  }

  async getProfitabilityAnalysis(
    tenantId: string,
    startDate?: Date,
    endDate?: Date,
  ): Promise<{
    totalRevenue: number;
    totalCosts: number;
    grossProfit: number;
    profitMargin: number;
    byProvider: Array<{
      providerId: string;
      revenue: number;
      costs: number;
      profit: number;
      margin: number;
    }>;
  }> {
    const periodEnd = endDate ?? new Date();
    const periodStart =
      startDate ?? new Date(periodEnd.getTime() - 365 * 24 * 60 * 60 * 1000);

    const billings = await this.billingRepository.find({
      where: { tenantId, serviceDate: Between(periodStart, periodEnd) },
    });

    const providerMap: Record<
      string,
      { providerId: string; revenue: number; costs: number }
    > = {};

    for (const billing of billings) {
      const providerId = billing.providerId || 'unassigned';
      if (!providerMap[providerId]) {
        providerMap[providerId] = { providerId, revenue: 0, costs: 0 };
      }
      providerMap[providerId].revenue += Number(billing.totalPayments || 0);
      providerMap[providerId].costs += Number(billing.totalAdjustments || 0);
    }

    const byProvider = Object.values(providerMap).map((p) => {
      const profit = p.revenue - p.costs;
      return {
        providerId: p.providerId,
        revenue: p.revenue,
        costs: p.costs,
        profit,
        margin: p.revenue > 0 ? (profit / p.revenue) * 100 : 0,
      };
    });

    const totalRevenue = byProvider.reduce((sum, p) => sum + p.revenue, 0);
    const totalCosts = byProvider.reduce((sum, p) => sum + p.costs, 0);
    const grossProfit = totalRevenue - totalCosts;

    return {
      totalRevenue,
      totalCosts,
      grossProfit,
      profitMargin: totalRevenue > 0 ? (grossProfit / totalRevenue) * 100 : 0,
      byProvider,
    };
  }

  async getPayerMixAnalysis(
    tenantId: string,
    startDate?: Date,
    endDate?: Date,
  ): Promise<{
    totalRevenue: number;
    payers: Array<{
      payerName: string;
      payerType: string;
      charges: number;
      payments: number;
      claimCount: number;
      percentageOfRevenue: number;
    }>;
  }> {
    const periodEnd = endDate ?? new Date();
    const periodStart =
      startDate ?? new Date(periodEnd.getTime() - 365 * 24 * 60 * 60 * 1000);

    const [claims, payments] = await Promise.all([
      this.claimRepository.find({
        where: { tenantId, serviceStartDate: Between(periodStart, periodEnd) },
        relations: ['insurance'],
      }),
      this.paymentRepository.find({
        where: {
          tenantId,
          paymentDate: Between(periodStart, periodEnd),
          status: PaymentStatus.COMPLETED,
        },
      }),
    ]);

    const payers = this.calculatePayerMix(claims, payments);
    const totalRevenue = payers.reduce((sum, p) => sum + p.payments, 0);

    return { totalRevenue, payers };
  }

  private async calculateARAgingForPeriod(
    asOfDate: Date,
    tenantId?: string,
  ): Promise<{
    current: number;
    days30: number;
    days60: number;
    days90: number;
    days120Plus: number;
  }> {
    const day30 = new Date(asOfDate.getTime() - 30 * 24 * 60 * 60 * 1000);
    const day60 = new Date(asOfDate.getTime() - 60 * 24 * 60 * 60 * 1000);
    const day90 = new Date(asOfDate.getTime() - 90 * 24 * 60 * 60 * 1000);
    const day120 = new Date(asOfDate.getTime() - 120 * 24 * 60 * 60 * 1000);

    const allBillings = await this.billingRepository.find({
      where: {
        balance: MoreThanOrEqual(0.01),
        ...(tenantId ? { tenantId } : {}),
      },
    });

    let current = 0;
    let days30 = 0;
    let days60 = 0;
    let days90 = 0;
    let days120Plus = 0;

    for (const billing of allBillings) {
      const serviceDate = new Date(billing.serviceDate);

      if (serviceDate >= day30) {
        current += Number(billing.balance);
      } else if (serviceDate >= day60) {
        days30 += Number(billing.balance);
      } else if (serviceDate >= day90) {
        days60 += Number(billing.balance);
      } else if (serviceDate >= day120) {
        days90 += Number(billing.balance);
      } else {
        days120Plus += Number(billing.balance);
      }
    }

    return { current, days30, days60, days90, days120Plus };
  }

  private calculatePayerMix(
    claims: InsuranceClaim[],
    payments: Payment[],
  ): Array<{
    payerName: string;
    payerType: string;
    charges: number;
    payments: number;
    claimCount: number;
    percentageOfRevenue: number;
  }> {
    const payerMap: Record<
      string,
      {
        payerName: string;
        payerType: string;
        charges: number;
        payments: number;
        claimCount: number;
      }
    > = {};

    for (const claim of claims) {
      const payerName = claim.insurance?.payerName || 'Unknown';
      const payerType = claim.insurance?.payerType || 'unknown';

      if (!payerMap[payerName]) {
        payerMap[payerName] = {
          payerName,
          payerType,
          charges: 0,
          payments: 0,
          claimCount: 0,
        };
      }

      payerMap[payerName].charges += Number(claim.billedAmount);
      payerMap[payerName].payments += Number(claim.paidAmount);
      payerMap[payerName].claimCount += 1;
    }

    const totalRevenue = Object.values(payerMap).reduce((sum, p) => sum + p.payments, 0);

    return Object.values(payerMap)
      .map((payer) => ({
        ...payer,
        percentageOfRevenue: totalRevenue > 0 ? (payer.payments / totalRevenue) * 100 : 0,
      }))
      .sort((a, b) => b.payments - a.payments);
  }

  private calculateTopDenialReasons(
    denials: ClaimDenial[],
  ): Array<{ reason: string; count: number; amount: number; percentage: number }> {
    const reasonMap: Record<string, { count: number; amount: number }> = {};

    for (const denial of denials) {
      const reason = denial.denialReason || 'Unknown';
      if (!reasonMap[reason]) {
        reasonMap[reason] = { count: 0, amount: 0 };
      }
      reasonMap[reason].count += 1;
      reasonMap[reason].amount += Number(denial.deniedAmount || 0);
    }

    const totalCount = denials.length;

    return Object.entries(reasonMap)
      .map(([reason, data]) => ({
        reason,
        count: data.count,
        amount: data.amount,
        percentage: totalCount > 0 ? (data.count / totalCount) * 100 : 0,
      }))
      .sort((a, b) => b.count - a.count);
  }

  private calculateTopProcedures(
    billings: Billing[],
  ): Array<{ procedureCode: string; count: number; charges: number; payments: number }> {
    const procedureMap: Record<string, { count: number; charges: number; payments: number }> = {};

    for (const billing of billings) {
      const items = billing.lineItems || [];
      for (const item of items) {
        const code = item.procedureCode || 'Unknown';
        if (!procedureMap[code]) {
          procedureMap[code] = { count: 0, charges: 0, payments: 0 };
        }
        procedureMap[code].count += 1;
        procedureMap[code].charges += Number(item.totalPrice || 0);
        procedureMap[code].payments += Number(item.paidAmount || 0);
      }
    }

    return Object.entries(procedureMap)
      .map(([procedureCode, data]) => ({ procedureCode, ...data }))
      .sort((a, b) => b.charges - a.charges)
      .slice(0, 10);
  }

  private calculateProviderPerformance(
    billings: Billing[],
  ): Array<{
    providerId: string;
    charges: number;
    payments: number;
    collectionRate: number;
    encounterCount: number;
  }> {
    const providerMap: Record<
      string,
      { charges: number; payments: number; encounterCount: number }
    > = {};

    for (const billing of billings) {
      const providerId = billing.providerId || 'unassigned';
      if (!providerMap[providerId]) {
        providerMap[providerId] = { charges: 0, payments: 0, encounterCount: 0 };
      }
      providerMap[providerId].charges += Number(billing.totalCharges || 0);
      providerMap[providerId].payments += Number(billing.totalPayments || 0);
      providerMap[providerId].encounterCount += 1;
    }

    return Object.entries(providerMap)
      .map(([providerId, data]) => ({
        providerId,
        ...data,
        collectionRate: data.charges > 0 ? (data.payments / data.charges) * 100 : 0,
      }))
      .sort((a, b) => b.charges - a.charges);
  }

  private async calculateMonthlyTrend(
    startDate: Date,
    endDate: Date,
  ): Promise<Array<{ month: string; charges: number; payments: number; netRevenue: number }>> {
    const billings = await this.billingRepository.find({
      where: { serviceDate: Between(startDate, endDate) },
    });

    const monthMap: Record<string, { charges: number; payments: number }> = {};

    for (const billing of billings) {
      const date = new Date(billing.serviceDate);
      const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
      if (!monthMap[key]) {
        monthMap[key] = { charges: 0, payments: 0 };
      }
      monthMap[key].charges += Number(billing.totalCharges || 0);
      monthMap[key].payments += Number(billing.totalPayments || 0);
    }

    return Object.entries(monthMap)
      .map(([month, data]) => ({
        month,
        charges: data.charges,
        payments: data.payments,
        netRevenue: data.payments - data.charges,
      }))
      .sort((a, b) => a.month.localeCompare(b.month));
  }
}
