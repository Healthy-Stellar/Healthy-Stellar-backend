import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { HospitalConfigurationModule } from './hospital-config/src/hospital-configuration/hospital-configuration.module';
import { ConfigDriftService } from './config/config-drift.service';
import { envValidationSchema } from './config/env.validation';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ScheduleModule } from '@nestjs/schedule';
import { I18nModule, AcceptLanguageResolver, QueryResolver } from 'nestjs-i18n';
import * as path from 'path';
import { AuthModule } from './auth/auth.module';
import { OidcModule } from './OAuth2/oidc.module';
import { SecurityModule } from './security/security.module';
import { AdminModule } from './admin/admin.module';
import { BillingModule } from './billing/billing.module';
import { MedicalRecordsModule } from './medical-records/medical-records.module';
import { RecordsModule } from './records/records.module';
import { CommonModule } from './common/common.module';
import { PatientModule } from './patients/patients.module';
import { LaboratoryModule } from './laboratory/laboratory.module';
import { DiagnosisModule } from './diagnosis/diagnosis.module';
import { TreatmentPlanningModule } from './treatment-planning/treatment-planning.module';
import { PharmacyModule } from './pharmacy/pharmacy.module';
import { MedicationAdministrationModule } from './medication-administration/medication-administration.module';
import { InfectionControlModule } from './infection-control/infection-control.module';
import { EmergencyOperationsModule } from './emergency-operations/emergency-operations.module';
import { EmergencyMedicalInfoModule } from './emergency-medical-info/emergency-medical-info.module';
import { HospitalRegistryModule } from './hospital-registry/hospital-registry.module';
import { AccessControlModule } from './access-control/access-control.module';
import { TenantModule } from './tenant/tenant.module';
import { FhirModule } from './fhir/fhir.module';
import { AnalyticsModule } from './analytics/analytics.module';
import { NotificationsModule } from './notifications/notifications.module';
import { QueueModule } from './queues/queue.module';
import { StellarModule } from './stellar/stellar.module';
import { DatabaseConfig } from './config/database.config';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { HealthModule } from './health/health.module';
import { ClinicalMfaGuard } from './auth/guards/clinical-mfa.guard';
import { ValidationModule } from './common/validation/validation.module';
import { MedicalEmergencyErrorFilter } from './common/errors/medical-emergency-error.filter';
import { MedicalDataValidationPipe } from './common/validation/medical-data.validator.pipe';
import { TenantConfigModule } from './tenant-config/tenant-config.module';
import { TenantIpAllowlistGuard } from './tenant-config/guards/tenant-ip-allowlist.guard';
import { TracingInterceptor } from './common/interceptors/tracing.interceptor';
import { QueryPerformanceInterceptor } from './common/interceptors/query-performance.interceptor';
import { GdprModule } from './gdpr/gdpr.module';
import { ProviderPatientModule } from './provider-patient/provider-patient.module';
import { ConsistencyCheckerModule } from './consistency-checker/consistency-checker.module';
import { TenantInterceptor } from './tenant/interceptors/tenant.interceptor';
import { TenantGuard } from './tenant/guards/tenant.guard';
import { DataResidencyInterceptor } from './common/interceptors/data-residency.interceptor';
import { JobsModule } from './jobs/jobs.module';
import { IdempotencyModule } from './idempotency/idempotency.module';
import { DataRetentionModule } from './data-retention/data-retention.module';
import { DataResidencyModule } from './data-residency/data-residency.module';
import { ResearchExportModule } from './research-export/research-export.module';
import { ReconciliationModule } from './reconciliation/reconciliation.module';
import { GraphqlModule } from './graphql/graphql.module';
import { VersioningModule } from './versioning/versioning.module';
import { LedgerReconciliationModule } from './ledger-reconciliation/ledger-reconciliation.module';
import { StellarStreamModule } from './stellar-stream/stellar-stream.module';
import { EhrImportModule } from './ehr-import/ehr-import.module';
import { AuditModule } from './common/audit/audit.module';
import { CustomThrottlerGuard } from './common/throttler/custom-throttler.guard';
import { ThrottlerConfigService } from './common/throttler/throttler.config';
import { I18nAppModule } from './i18n/i18n.module';
import { I18nExceptionFilter } from './i18n/filters/i18n-exception.filter';
import { CircuitBreakerModule } from './common/circuit-breaker/circuit-breaker.module';
import { CircuitBreakerExceptionFilter } from './common/circuit-breaker/filters/circuit-breaker-exception.filter';
import { MetricsModule } from './metrics/metrics.module';
import { HttpMetricsInterceptor } from './metrics/interceptors/http-metrics.interceptor';
import { LoggerModule } from './common/logger/logger.module';
import { RequestContextMiddleware } from './common/middleware/request-context.middleware';
import { FeatureFlagModule } from './feature-flags/feature-flag.module';
import { ProjectionsModule } from './projections/projections.module';
import { CqrsModule } from '@nestjs/cqrs';
import { HealthcareMonitoringModule } from './healthcare-monitoring/healthcare-monitoring.module';
import { OperatorRunbookModule } from './operator-runbook/operator-runbook.module';
import { PaginationInterceptor } from './common/interceptors/pagination.interceptor';
import { RequestIdMiddleware } from './common/middleware/request-id.middleware';
import { EventStoreModule } from './event-store/event-store.module';
import { BullBoardAuthMiddleware } from './queues/middleware/bull-board-auth.middleware';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { WebhooksModule } from './webhooks/webhooks.module';
import { GovernanceAnalyticsModule } from './governance-analytics/governance-analytics.module';
import { IdempotencyInterceptor } from './idempotency/idempotency.interceptor';
import { DlqModule } from './dlq/dlq.module';
import { IncidentModule } from './incident/incident.module';
import { PiiRedactionInterceptor } from './common/interceptors/pii-redaction.interceptor';
import { BedOccupancyModule } from './bed-occupancy/bed-occupancy.module';
import { MedicalStaffModule } from './medical-staff/medical-staff.module';
import { AppointmentsModule } from './appointments/appointments.module';
import { SurgicalModule } from './surgical-management-system/surgical/Surgical.module';
import { TelemedicineModule } from './telemedicine-and-remote/src/telemedicine/Telemedicine.module';
import { User } from './auth/entities/user.entity';
import { MigrationCliModule } from './Migration-CLI/migration-cli.module';

/**
 * Schedulers must run in exactly one process. When `SCHEDULER_ENABLED` is
 * `false` (the default for API replicas), `ScheduleModule` is not registered
 * here so no `@Cron` job is scheduled in this process. The dedicated worker
 * process (see `WorkerModule`) sets `SCHEDULER_ENABLED=true` and is the only
 * process that runs cron jobs. See deployment docs for details.
 */
const schedulerEnabled = process.env.SCHEDULER_ENABLED === 'true';

@Module({
  imports: [
    LoggerModule,
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env.local', '.env'],
      cache: true,
      validationSchema: envValidationSchema,
      validationOptions: { abortEarly: false },
    }),
    TypeOrmModule.forRootAsync({
      useClass: DatabaseConfig,
    }),
    TypeOrmModule.forFeature([User]),
    ...(schedulerEnabled ? [ScheduleModule.forRoot()] : []),
    ThrottlerModule.forRootAsync({
      imports: [ConfigModule],
      useClass: ThrottlerConfigService,
    }),
    CircuitBreakerModule,
    I18nModule.forRoot({
      fallbackLanguage: 'en',
      loaderOptions: {
        path: path.join(__dirname, '/i18n/'),
        watch: true,
      },
      resolvers: [
        { use: QueryResolver, options: ['lang'] },
        AcceptLanguageResolver,
      ],
    }),
    // Application modules
    TenantModule,
    CommonModule,
    I18nAppModule,
    AuthModule,
    OidcModule,
    SecurityModule,
    AdminModule,
    BillingModule,
    MedicalRecordsModule,
    RecordsModule,
    PatientModule,
    LaboratoryModule,
    DiagnosisModule,
    TreatmentPlanningModule,
    PharmacyModule,
    MedicationAdministrationModule,
    EmergencyOperationsModule,
    EmergencyMedicalInfoModule,
    HospitalRegistryModule,
    ValidationModule,
    InfectionControlModule,
    HealthModule,
    MetricsModule,
    NotificationsModule,
    QueueModule.forRoot({ isWorker: false }),
    FhirModule,
    AccessControlModule,
    JobsModule,
    IdempotencyModule,
    DataRetentionModule,
    StellarModule,
    AuditModule,
    TenantConfigModule,
    AnalyticsModule,
    GdprModule,
    DataResidencyModule,
    ResearchExportModule,
    ReconciliationModule,
    GraphqlModule,
    HealthcareMonitoringModule,
    OperatorRunbookModule,
    VersioningModule,
    LedgerReconciliationModule,
    StellarStreamModule,
    EventStoreModule,
    FeatureFlagModule,
    ProjectionsModule,
    CqrsModule,
    ProviderPatientModule,
    ConsistencyCheckerModule,
    WebhooksModule,
    GovernanceAnalyticsModule,
    DlqModule,
    IncidentModule,
    BedOccupancyModule,
    MedicalStaffModule,
    EhrImportModule,
    AppointmentsModule,
    SurgicalModule,
    TelemedicineModule,
    HospitalConfigurationModule,
    EventEmitterModule.forRoot(),
  ],
  controllers: [AppController],
  providers: [
    AppService,
    ConfigDriftService,
    {
      provide: APP_INTERCEPTOR,
      useClass: PiiRedactionInterceptor,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: PaginationInterceptor,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: TracingInterceptor,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: QueryPerformanceInterceptor,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: HttpMetricsInterceptor,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: TenantInterceptor,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: DataResidencyInterceptor,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: IdempotencyInterceptor,
    },
    {
      provide: APP_FILTER,
      useClass: MedicalEmergencyErrorFilter,
    },
    {
      provide: APP_FILTER,
      useClass: CircuitBreakerExceptionFilter,
    },
    {
      provide: APP_FILTER,
      useClass: I18nExceptionFilter,
    },
    {
      provide: APP_PIPE,
      useClass: MedicalDataValidationPipe,
    },
    // CustomThrottlerGuard relies on Express `req.ip`, which is only trustworthy
    // when `trust proxy` is configured (see `resolveTrustProxy` in main.ts).
    {
      provide: APP_GUARD,
      useClass: CustomThrottlerGuard,
    },
    {
      provide: APP_GUARD,
      useClass: TenantGuard,
    },
    {
      provide: APP_GUARD,
      useClass: TenantIpAllowlistGuard,
    },
    {
      provide: APP_GUARD,
      useClass: ClinicalMfaGuard,
    },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    // RequestIdMiddleware runs first to ensure X-Request-Id is set before
    // RequestContextMiddleware stores it in AsyncLocalStorage
    consumer.apply(RequestIdMiddleware, RequestContextMiddleware).forRoutes('*');

    // Protect Bull Board dashboard with authentication
    consumer.apply(BullBoardAuthMiddleware).forRoutes('/admin/queues');
  }
}
