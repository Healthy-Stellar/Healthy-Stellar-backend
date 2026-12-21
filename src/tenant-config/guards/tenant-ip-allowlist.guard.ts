import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { IS_PUBLIC_KEY } from '../../auth/decorators/public.decorator';
import { TenantConfigService } from '../tenant-config.service';

/**
 * Enforces per-tenant IP allowlists.
 *
 * Runs as a global guard after JwtAuthGuard, so `request.user` is populated
 * for authenticated requests. Public routes are skipped.
 */
@Injectable()
export class TenantIpAllowlistGuard implements CanActivate {
  private readonly logger = new Logger(TenantIpAllowlistGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly tenantConfigService: TenantConfigService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest();
    const tenantId: string | undefined =
      request.user?.tenantId ?? request.tenantId;

    if (!tenantId) {
      return true;
    }

    const allowlist = await this.tenantConfigService.getIpAllowlist(tenantId);
    if (!allowlist || allowlist.length === 0) {
      return true;
    }

    const clientIp = this.extractClientIp(request);
    if (!clientIp || !allowlist.includes(clientIp)) {
      this.logger.warn(
        `Blocked request from non-allowlisted IP ${clientIp ?? 'unknown'} for tenant ${tenantId}`,
      );
      throw new ForbiddenException(
        'Access denied: IP address is not allowlisted for this tenant',
      );
    }

    return true;
  }

  private extractClientIp(request: any): string | undefined {
    const forwarded = request.headers?.['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.length > 0) {
      return forwarded.split(',')[0].trim();
    }
    return request.ip ?? request.socket?.remoteAddress;
  }
}
