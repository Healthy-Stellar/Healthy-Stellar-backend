import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Query,
  Req,
  UseGuards,
  ForbiddenException,
} from '@nestjs/common';
import { Request } from 'express';
import { ReconciliationService } from '../services/reconciliation.service';
import {
  CheckAllergiesDto,
  CheckRenalDosingDto,
  CreateReconciliationDto,
} from '../dto/create-reconciliation.dto';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { Roles } from '../../auth/decorators/roles.decorator';
import { UserRole } from '../../auth/entities/user.entity';
import {
  ReconciliationType,
  ReconciliationStatus,
} from '../entities/medication-reconciliation.entity';
import { ApiTags } from '@nestjs/swagger';

type TenantPrincipal = { organizationId?: string; tenantId?: string };

/** Tenant of the authenticated principal (never taken from the request body). */
function principalTenantId(req: Request): string | null {
  const user = (req as Request & { user?: TenantPrincipal }).user;
  const tenantId = user?.organizationId ?? user?.tenantId;
  return typeof tenantId === 'string' && tenantId.length > 0 ? tenantId : null;
}

@ApiTags('medication-reconciliation')
@Controller('medication-reconciliation')
@UseGuards(JwtAuthGuard, RolesGuard)
export class ReconciliationController {
  constructor(private readonly reconciliationService: ReconciliationService) {}

  @Post()
  @Roles(UserRole.NURSE, UserRole.PHYSICIAN)
  create(@Body() createReconciliationDto: CreateReconciliationDto, @Req() req: Request) {
    return this.reconciliationService.create(createReconciliationDto, principalTenantId(req));
  }

  @Get()
  @Roles(UserRole.NURSE, UserRole.PHYSICIAN, UserRole.ADMIN)
  findAll() {
    return this.reconciliationService.findAll();
  }

  @Get('patient/:patientId')
  @Roles(UserRole.NURSE, UserRole.PHYSICIAN)
  findByPatient(@Param('patientId') patientId: string) {
    return this.reconciliationService.findByPatient(patientId);
  }

  @Get('pending')
  @Roles(UserRole.NURSE, UserRole.PHYSICIAN)
  findPending() {
    return this.reconciliationService.findPending();
  }

  @Get('type/:type')
  @Roles(UserRole.NURSE, UserRole.PHYSICIAN, UserRole.ADMIN)
  findByType(@Param('type') type: ReconciliationType) {
    return this.reconciliationService.findByType(type);
  }

  @Get('stats')
  @Roles(UserRole.PHYSICIAN, UserRole.ADMIN)
  getReconciliationStats(
    @Req() req: Request,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
  ) {
    const tenantId = principalTenantId(req);
    if (!tenantId) {
      throw new ForbiddenException('Tenant context is required');
    }
    return this.reconciliationService.getReconciliationStats(tenantId, startDate, endDate);
  }

  @Get(':id')
  @Roles(UserRole.NURSE, UserRole.PHYSICIAN)
  findOne(@Param('id') id: string) {
    return this.reconciliationService.findOne(id);
  }

  @Patch(':id/status')
  @Roles(UserRole.NURSE, UserRole.PHYSICIAN)
  updateStatus(@Param('id') id: string, @Body() statusData: { status: ReconciliationStatus }) {
    return this.reconciliationService.updateStatus(id, statusData.status);
  }

  @Post(':id/home-medications')
  @Roles(UserRole.NURSE, UserRole.PHYSICIAN)
  addHomeMedications(@Param('id') id: string, @Body() medicationData: { medications: any[] }) {
    return this.reconciliationService.addHomeMedications(id, medicationData.medications);
  }

  @Post(':id/current-medications')
  @Roles(UserRole.NURSE, UserRole.PHYSICIAN)
  addCurrentMedications(@Param('id') id: string, @Body() medicationData: { medications: any[] }) {
    return this.reconciliationService.addCurrentMedications(id, medicationData.medications);
  }

  @Post(':id/perform-reconciliation')
  @Roles(UserRole.PHYSICIAN)
  performReconciliation(
    @Param('id') id: string,
    @Body() pharmacistData: { pharmacistId: string; pharmacistName: string },
  ) {
    return this.reconciliationService.performReconciliation(
      id,
      pharmacistData.pharmacistId,
      pharmacistData.pharmacistName,
    );
  }

  @Post(':id/review-discrepancies')
  @Roles(UserRole.PHYSICIAN)
  reviewDiscrepancies(
    @Param('id') id: string,
    @Body()
    reviewData: {
      reviewerId: string;
      actions: any[];
      notes?: string;
    },
  ) {
    return this.reconciliationService.reviewDiscrepancies(
      id,
      reviewData.reviewerId,
      reviewData.actions,
      reviewData.notes,
    );
  }

  @Post(':id/check-allergies')
  @Roles(UserRole.NURSE, UserRole.PHYSICIAN)
  checkAllergies(@Param('id') id: string, @Body() body: CheckAllergiesDto) {
    return this.reconciliationService.checkAllergies(id, body?.allergies);
  }

  @Post(':id/check-drug-interactions')
  @Roles(UserRole.PHYSICIAN)
  checkDrugInteractions(
    @Param('id') id: string,
    @Body() interactionData: { interactions?: any[] },
  ) {
    return this.reconciliationService.checkDrugInteractions(id, interactionData.interactions);
  }

  @Post(':id/check-duplicate-therapy')
  @Roles(UserRole.PHYSICIAN)
  checkDuplicateTherapy(@Param('id') id: string) {
    return this.reconciliationService.checkDuplicateTherapy(id);
  }

  @Post(':id/check-renal-dosing')
  @Roles(UserRole.PHYSICIAN)
  checkRenalDosing(@Param('id') id: string, @Body() body: CheckRenalDosingDto) {
    return this.reconciliationService.checkRenalDosing(id, body);
  }

  @Post(':id/check-hepatic-dosing')
  @Roles(UserRole.PHYSICIAN)
  checkHepaticDosing(@Param('id') id: string) {
    return this.reconciliationService.checkHepaticDosing(id);
  }

  @Post(':id/complete-patient-interview')
  @Roles(UserRole.NURSE, UserRole.PHYSICIAN)
  completePatientInterview(@Param('id') id: string) {
    return this.reconciliationService.completePatientInterview(id);
  }

  @Post(':id/provide-medication-list')
  @Roles(UserRole.NURSE, UserRole.PHYSICIAN)
  provideMedicationList(@Param('id') id: string) {
    return this.reconciliationService.provideMedicationList(id);
  }

  @Post(':id/complete-patient-education')
  @Roles(UserRole.NURSE, UserRole.PHYSICIAN)
  completePatientEducation(@Param('id') id: string) {
    return this.reconciliationService.completePatientEducation(id);
  }
}
