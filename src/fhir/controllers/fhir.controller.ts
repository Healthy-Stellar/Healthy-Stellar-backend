import {
  Controller,
  Get,
  Put,
  Patch,
  Post,
  Delete,
  Param,
  Query,
  Body,
  UseFilters,
  UseGuards,
  Req,
  Res,
  HttpStatus,
  Headers,
  ConflictException,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth, ApiHeader } from '@nestjs/swagger';
import { API_BEARER_AUTH_SCHEME } from '../../common/constants/swagger.constants';
import { Response } from 'express';
import { FhirService } from '../services/fhir.service';
import { BulkExportService } from '../services/bulk-export.service';
import { FhirExceptionFilter } from '../filters/fhir-exception.filter';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { FhirAuthorizationGuard } from '../guards/fhir-authorization.guard';
import { BulkExportQueryDto } from '../dto/bulk-export.dto';
import { FhirOperationOutcome } from '../dto/fhir-resources.dto';
import { ExportScope } from '../entities/bulk-export-job.entity';

@ApiTags('FHIR R4')
@ApiBearerAuth(API_BEARER_AUTH_SCHEME)
@Controller('fhir/r4')
@UseFilters(FhirExceptionFilter)
@UseGuards(JwtAuthGuard, FhirAuthorizationGuard)
export class FhirController {
  constructor(
    private readonly fhirService: FhirService,
    private readonly bulkExportService: BulkExportService,
  ) {}

  /**
   * Resolve the tenant id from the authenticated user context.
   * JwtPayload carries `organizationId`; `tenantId` is accepted as a
   * fallback for callers that already populate it.
   */
  private resolveTenantId(req: any): string | undefined {
    return req?.user?.tenantId ?? req?.user?.organizationId;
  }

  // ── Metadata & Capability ─────────────────────────────────────────────────

  @Get('metadata')
  @ApiOperation({ summary: 'Get FHIR capability statement' })
  getCapabilityStatement() {
    return this.fhirService.getCapabilityStatement();
  }

  // ── Patient Resource ──────────────────────────────────────────────────────

  /**
   * Patient-level export — must be declared before Patient/:id so that
   * the literal "$export" segment is not captured by the :id wildcard.
   * FHIR R4: GET [base]/Patient/$export
   */
  @Get('Patient/$export')
  @ApiOperation({ summary: 'Initiate patient-level bulk export' })
  @ApiResponse({ status: 202, description: 'Export job accepted' })
  async initiateExport(
    @Query() query: BulkExportQueryDto,
    @Req() req: any,
    @Res() res: Response,
  ) {
    const jobId = await this.bulkExportService.initiateExport(
      req.user.userId,
      req.user.role,
      this.resolveTenantId(req),
      query._type,
      query._since,
      query._outputFormat,
      ExportScope.PATIENT,
      undefined,
    );

    res
      .status(HttpStatus.ACCEPTED)
      .header('Content-Location', `/fhir/r4/$export-status/${jobId}`)
      .send();
  }

  @Get('Patient/:id')
  @ApiOperation({ summary: 'Get a patient resource' })
  @ApiResponse({ status: 200, description: 'Patient resource' })
  @ApiResponse({ status: 403, description: 'Forbidden - not in patient compartment' })
  @ApiResponse({ status: 404, description: 'Patient not found' })
  getPatient(@Param('id') id: string, @Req() req: any) {
    return this.fhirService.getPatient(id, req.user);
  }

  @Put('Patient/:id')
  @ApiOperation({ summary: 'Update a patient resource (create or update with optimistic locking)' })
  @ApiHeader({ name: 'If-Match', description: 'ETag for optimistic locking', required: false })
  @ApiResponse({ status: 200, description: 'Patient updated' })
  @ApiResponse({ status: 201, description: 'Patient created' })
  @ApiResponse({ status: 409, description: 'Version conflict - resource was modified' })
  @ApiResponse({ status: 400, description: 'Validation failed' })
  async updatePatient(
    @Param('id') id: string,
    @Body() resource: any,
    @Headers('if-match') ifMatch?: string,
    @Req() req?: any,
  ) {
    return this.fhirService.updatePatient(id, resource, ifMatch, req?.user?.userId, req?.user);
  }

  @Patch('Patient/:id')
  @ApiOperation({ summary: 'Patch a patient resource (JSON patch)' })
  @ApiHeader({ name: 'If-Match', description: 'ETag for optimistic locking', required: false })
  @ApiResponse({ status: 200, description: 'Patient patched' })
  @ApiResponse({ status: 409, description: 'Version conflict - resource was modified' })
  @ApiResponse({ status: 400, description: 'Validation failed' })
  async patchPatient(
    @Param('id') id: string,
    @Body() patches: any[],
    @Headers('if-match') ifMatch?: string,
    @Req() req?: any,
  ) {
    return this.fhirService.patchPatient(id, patches, ifMatch, req?.user?.userId, req?.user);
  }

  @Get('Patient/:id/DocumentReference')
  @ApiOperation({ summary: 'Get patient documents' })
  @ApiResponse({ status: 403, description: 'Forbidden - not in patient compartment' })
  getPatientDocuments(@Param('id') id: string, @Req() req: any) {
    return this.fhirService.getPatientDocuments(id, req.user);
  }

  // ── DocumentReference Resource ────────────────────────────────────────────

  @Get('DocumentReference/:id')
  @ApiOperation({ summary: 'Get a document reference' })
  @ApiResponse({ status: 200, description: 'DocumentReference resource' })
  @ApiResponse({ status: 403, description: 'Forbidden - not in patient compartment' })
  @ApiResponse({ status: 404, description: 'DocumentReference not found' })
  getDocumentReference(@Param('id') id: string, @Req() req: any) {
    return this.fhirService.getDocumentReference(id, req.user);
  }

  @Put('DocumentReference/:id')
  @ApiOperation({ summary: 'Update a document reference' })
  @ApiHeader({ name: 'If-Match', description: 'ETag for optimistic locking', required: false })
  @ApiResponse({ status: 200, description: 'DocumentReference updated' })
  @ApiResponse({ status: 409, description: 'Version conflict' })
  async updateDocumentReference(
    @Param('id') id: string,
    @Body() resource: any,
    @Headers('if-match') ifMatch?: string,
    @Req() req?: any,
  ) {
    return this.fhirService.updateDocumentReference(id, resource, ifMatch, req?.user?.userId, req?.user);
  }

  // ── Consent Resource ──────────────────────────────────────────────────────

  @Get('Consent/:id')
  @ApiOperation({ summary: 'Get a consent resource' })
  @ApiResponse({ status: 403, description: 'Forbidden - not in patient compartment' })
  getConsent(@Param('id') id: string, @Req() req: any) {
    return this.fhirService.getConsent(id, req.user);
  }

  @Put('Consent/:id')
  @ApiOperation({ summary: 'Update a consent resource' })
  @ApiHeader({ name: 'If-Match', description: 'ETag for optimistic locking', required: false })
  async updateConsent(
    @Param('id') id: string,
    @Body() resource: any,
    @Headers('if-match') ifMatch?: string,
    @Req() req?: any,
  ) {
    return this.fhirService.updateConsent(id, resource, ifMatch, req?.user?.userId, req?.user);
  }

  // ── Provenance Resource ───────────────────────────────────────────────────

  @Get('Provenance')
  @ApiOperation({ summary: 'Get provenance records' })
  @ApiResponse({ status: 403, description: 'Forbidden - not in patient compartment' })
  getProvenance(@Query('target') target: string | undefined, @Req() req: any) {
    return this.fhirService.getProvenance(target || '', req.user);
  }

  // ── Bulk Export (Async Operation) ─────────────────────────────────────────

  /**
   * System-level export — exports ALL resources (admin only).
   * FHIR R4: GET [base]/$export
   */
  @Get('$export')
  @ApiOperation({ summary: 'Initiate system-level FHIR R4 bulk export (admin only)' })
  @ApiResponse({ status: 202, description: 'Export job accepted' })
  async initiateSystemExport(
    @Query() query: BulkExportQueryDto,
    @Req() req: any,
    @Res() res: Response,
  ) {
    const jobId = await this.bulkExportService.initiateExport(
      req.user.userId,
      req.user.role,
      this.resolveTenantId(req),
      query._type,
      query._since,
      query._outputFormat,
      ExportScope.SYSTEM,
      undefined,
    );

    res
      .status(HttpStatus.ACCEPTED)
      .header('Content-Location', `/fhir/r4/$export-status/${jobId}`)
      .send();
  }

  /**
   * Group-level export — exports resources for a specific FHIR Group.
   * FHIR R4: GET [base]/Group/[id]/$export
   */
  @Get('Group/:groupId/$export')
  @ApiOperation({ summary: 'Initiate group-level bulk export' })
  @ApiResponse({ status: 202, description: 'Export job accepted' })
  async initiateGroupExport(
    @Param('groupId') groupId: string,
    @Query() query: BulkExportQueryDto,
    @Req() req: any,
    @Res() res: Response,
  ) {
    const jobId = await this.bulkExportService.initiateExport(
      req.user.userId,
      req.user.role,
      this.resolveTenantId(req),
      query._type,
      query._since,
      query._outputFormat,
      ExportScope.GROUP,
      groupId,
    );

    res
      .status(HttpStatus.ACCEPTED)
      .header('Content-Location', `/fhir/r4/$export-status/${jobId}`)
      .send();
  }

  /**
   * Export status — poll the status of a bulk export job.
   * FHIR R4: GET [base]/$export-status/[id]
   */
  @Get('$export-status/:jobId')
  @ApiOperation({ summary: 'Get bulk export job status' })
  @ApiResponse({ status: 200, description: 'Export job status' })
  @ApiResponse({ status: 404, description: 'Export job not found' })
  async getExportStatus(@Param('jobId') jobId: string, @Req() req: any) {
    return this.bulkExportService.getJobStatus(jobId, this.resolveTenantId(req));
  }

  /**
   * Cancel an in-progress bulk export job.
   * FHIR R4: DELETE [base]/$export-status/[id]
   */
  @Delete('$export-status/:jobId')
  @ApiOperation({ summary: 'Cancel a bulk export job' })
  @ApiResponse({ status: 202, description: 'Export job cancellation accepted' })
  @ApiResponse({ status: 404, description: 'Export job not found' })
  async cancelExport(@Param('jobId') jobId: string, @Req() req: any) {
    return this.bulkExportService.cancelJob(jobId, this.resolveTenantId(req));
  }
}
