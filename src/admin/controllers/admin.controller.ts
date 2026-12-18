import {
  Controller,
  Post,
  Delete,
  Get,
  Query,
  Body,
  Param,
  UseGuards,
  Req,
  HttpCode,
  HttpStatus,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { API_BEARER_AUTH_SCHEME } from '../../common/constants/swagger.constants';
import { Request } from 'express';
import { ApiKeyService } from '../../auth/services/api-key.service';
import {
  CreateApiKeyDto,
  CreateApiKeyResponse,
  ApiKeyResponse,
  ExpiringSoonApiKeyResponse,
} from '../../auth/dto/api-key.dto';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { PolicyGuard } from '../../rbac/guards/policy.guard';
import { RequireAdmin } from '../../rbac/decorators/policy.decorator';
import { IpAllowlistGuard } from '../../common/guards/ip-allowlist.guard';

@ApiTags('Admin - API Keys')
@Controller('admin/api-keys')
@UseGuards(IpAllowlistGuard, JwtAuthGuard, PolicyGuard)
@RequireAdmin()
@ApiBearerAuth(API_BEARER_AUTH_SCHEME)
export class AdminController {
  constructor(private apiKeyService: ApiKeyService) {}

  @Post()
  @ApiOperation({ summary: 'Create a new API key' })
  @ApiResponse({
    status: 201,
    description: 'API key created successfully',
    type: CreateApiKeyResponse,
  })
  @ApiResponse({ status: 400, description: 'Invalid input' })
  @ApiResponse({ status: 409, description: 'API key name already exists' })
  async createApiKey(
    @Body() createDto: CreateApiKeyDto,
    @Req() req: Request,
  ): Promise<CreateApiKeyResponse> {
    return this.apiKeyService.createApiKey(
      createDto,
      this.getActorId(req),
      this.getTenantId(req),
      this.getIpAddress(req),
      req.get('user-agent') || '',
    );
  }

  @Get()
  @ApiOperation({ summary: 'List all API keys' })
  @ApiResponse({
    status: 200,
    description: 'List of API keys',
    type: [ApiKeyResponse],
  })
  async listApiKeys(@Req() req: Request): Promise<ApiKeyResponse[]> {
    return this.apiKeyService.listApiKeys(this.getTenantId(req));
  }

  @Get('expiring-soon')
  @ApiOperation({ summary: 'List API keys expiring within the next N days (default 30)' })
  @ApiResponse({
    status: 200,
    description: 'List of expiring API keys',
    type: [ExpiringSoonApiKeyResponse],
  })
  async getExpiringSoon(
    @Req() req: Request,
    @Query('days') days = '30',
  ): Promise<ExpiringSoonApiKeyResponse[]> {
    const withinDays = Math.min(Math.max(parseInt(days, 10) || 30, 1), 365);
    return this.apiKeyService.getExpiringSoon(this.getTenantId(req), withinDays);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Revoke an API key' })
  @ApiResponse({ status: 204, description: 'API key revoked successfully' })
  @ApiResponse({ status: 404, description: 'API key not found' })
  async revokeApiKey(@Param('id') apiKeyId: string, @Req() req: Request): Promise<void> {
    await this.apiKeyService.revokeApiKey(
      apiKeyId,
      this.getTenantId(req),
      this.getActorId(req),
      this.getIpAddress(req),
      req.get('user-agent') || '',
    );
  }

  /** The authenticated admin's id (JwtAuthGuard puts the JWT payload on req.user). */
  private getActorId(req: Request): string {
    const user = req.user as { userId?: string; id?: string; sub?: string } | undefined;
    const actorId = user?.userId ?? user?.id ?? user?.sub;
    if (!actorId) {
      throw new UnauthorizedException('Authenticated user could not be resolved');
    }
    return actorId;
  }

  /** The tenant comes from the authenticated principal, never from the request body. */
  private getTenantId(req: Request): string {
    const user = req.user as { organizationId?: string; tenantId?: string } | undefined;
    const tenantId = user?.organizationId ?? user?.tenantId;
    if (!tenantId || typeof tenantId !== 'string') {
      throw new ForbiddenException('Tenant context is required');
    }
    return tenantId;
  }

  private getIpAddress(req: Request): string {
    const forwarded = req.get('x-forwarded-for');
    if (forwarded) {
      return forwarded.split(',')[0].trim();
    }
    return req.ip || req.connection.remoteAddress || 'unknown';
  }
}
