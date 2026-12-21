import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, QueryRunner } from 'typeorm';
import { TenantContext } from '../context/tenant.context';
import { TenantService } from '../services/tenant.service';
import { TenantDatabaseRoutingService } from '../../database/tenant-database-routing.service';
import { DataResidencyRegion } from '../../enums/data-residency.enum';
import { UserRole } from '../../auth/entities/user.entity';

@Injectable()
export class TenantInterceptor implements NestInterceptor {
  constructor(
    @InjectDataSource() private dataSource: DataSource,
    private tenantService: TenantService,
    private tenantDatabaseRoutingService: TenantDatabaseRoutingService,
  ) {}

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<any>> {
    const request = context.switchToHttp().getRequest();

    // Extract tenant hint from the X-Tenant-ID header (documented as a tenant
    // slug) or, failing that, from the subdomain.
    let tenantHint: string | undefined;

    // Try X-Tenant-ID header first
    tenantHint = request.headers['x-tenant-id'];

    // If not in header, try subdomain
    if (!tenantHint) {
      const host = request.headers.host || '';
      const subdomain = host.split('.')[0];
      if (subdomain && subdomain !== 'localhost' && subdomain !== 'api') {
        tenantHint = subdomain;
      }
    }

    // Resolve the tenant from the authenticated principal. The header/subdomain
    // is only a hint that must match the principal's tenant (SUPER_ADMIN may
    // target any tenant). This prevents a user from switching tenants by
    // spoofing the X-Tenant-ID header. The hint is resolved through the shared
    // TenantService.resolveHint() so the header format is consistent with
    // JwtAuthGuard and TenantGuard.
    const user = request.user;
    let tenant: any;

    if (user) {
      const isSuperAdmin = user.role === UserRole.SUPER_ADMIN;
      const principalTenantId = user.organizationId ?? user.tenantId;

      if (!isSuperAdmin) {
        if (!principalTenantId) {
          throw new ForbiddenException('Authenticated principal is not bound to a tenant');
        }

        if (tenantHint) {
          const hintedTenant = await this.tenantService.resolveHint(tenantHint);
          if (!hintedTenant || hintedTenant.id !== principalTenantId) {
            throw new ForbiddenException('Tenant does not match authenticated principal');
          }
          tenant = hintedTenant;
        } else {
          tenant = await this.tenantService.findById(principalTenantId);
          if (!tenant) {
            throw new ForbiddenException('Tenant does not match authenticated principal');
          }
        }
      } else if (tenantHint) {
        tenant = await this.tenantService.resolveHint(tenantHint);
      }
    } else if (tenantHint) {
      tenant = await this.tenantService.resolveHint(tenantHint);
    }

    if (!tenant) {
      throw new BadRequestException('Tenant identifier not found in request');
    }

    if (tenant.status !== 'active') {
      throw new BadRequestException('Invalid or inactive tenant');
    }

    // Enforce membership after authentication: the resolved tenant must match
    // the authenticated principal's tenant unless the principal is SUPER_ADMIN.
    if (user && user.role !== UserRole.SUPER_ADMIN) {
      const principalTenantId = user.organizationId ?? user.tenantId;
      if (!principalTenantId || principalTenantId !== tenant.id) {
        throw new ForbiddenException('Tenant does not match authenticated principal');
      }
    }

    const schemaName = `tenant_${tenant.slug}`;
    const routingDataSource = this.tenantDatabaseRoutingService.resolveDataSourceForTenant(
      tenant.region as DataResidencyRegion,
    );

    // Acquire a dedicated QueryRunner for this request so the tenant session
    // settings (search_path / app.current_tenant_id) are applied to the exact
    // connection the request's repositories will use, and are reset before the
    // connection is returned to the pool. Using DataSource.query() would borrow
    // an arbitrary pooled connection and leak the settings across tenants.
    const isSqlite = routingDataSource.options.type === 'sqlite';
    let queryRunner: QueryRunner | undefined;

    if (!isSqlite) {
      queryRunner = routingDataSource.createQueryRunner();
      await queryRunner.connect();
      try {
        await queryRunner.query(`SET search_path TO "${schemaName}", public`);
        await queryRunner.query(`SELECT set_config('app.current_tenant_id', $1, false)`, [tenant.id]);
      } catch (err) {
        await this.resetAndReleaseRunner(queryRunner);
        throw err;
      }
    }

    // Expose the dedicated runner to the request so repositories can be routed
    // through it (e.g. via request.queryRunner / TenantContext).
    request.queryRunner = queryRunner;

    // Store tenant context using AsyncLocalStorage
    return new Observable((observer) => {
      let finalized = false;
      const finalize = async () => {
        if (finalized) {
          return;
        }
        finalized = true;
        if (queryRunner) {
          await this.resetAndReleaseRunner(queryRunner);
        }
      };

      TenantContext.run(
        {
          tenantId: tenant.id,
          tenantSlug: tenant.slug,
          schemaName,
          region: tenant.region as DataResidencyRegion,
          strictDataResidency: tenant.strictDataResidency,
        },
        () => {
          next.handle().subscribe({
            next: (value) => observer.next(value),
            error: (err) => {
              finalize()
                .catch(() => undefined)
                .finally(() => observer.error(err));
            },
            complete: () => {
              finalize()
                .catch(() => undefined)
                .finally(() => observer.complete());
            },
          });
        },
      );
    });
  }

  private async resetAndReleaseRunner(queryRunner: QueryRunner): Promise<void> {
    try {
      await queryRunner.query(`RESET search_path`);
      await queryRunner.query(`SELECT set_config('app.current_tenant_id', '', false)`);
    } catch {
      // Best-effort reset; the connection is still released below.
    } finally {
      await queryRunner.release();
    }
  }
}
