import { Controller, Get, Post, Put, Delete, Body, Param, Query, UseGuards, Request, HttpCode, HttpStatus } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth, ApiQuery } from '@nestjs/swagger';
import { ConsentService } from '../services/consent.service';
import { CreateConsentDto } from '../dto/create-consent.dto';
import { UpdateConsentDto } from '../dto/update-consent.dto';
import { ConsentQueryDto } from '../dto/consent-query.dto';
import { ConsentResponseDto } from '../dto/consent-response.dto';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { Roles } from '../../auth/decorators/roles.decorator';
import { UserRole } from '../../auth/enums/user-role.enum';
import type { JwtPayload } from '../../auth/services/auth-token.service';

@ApiTags('Medical Records - Consent')
@ApiBearerAuth()
@Controller('medical-records/consent')
@UseGuards(JwtAuthGuard, RolesGuard)
export class ConsentController {
  constructor(private readonly consentService: ConsentService) {}

  @Post()
  @Roles(UserRole.PATIENT, UserRole.PROVIDER, UserRole.ADMIN)
  @ApiOperation({ summary: 'Create a new consent record' })
  @ApiResponse({ status: HttpStatus.CREATED, type: ConsentResponseDto })
  async create(
    @Body() createConsentDto: CreateConsentDto,
    @Request() req: { user: JwtPayload },
  ): Promise<ConsentResponseDto> {
    return this.consentService.create(createConsentDto, req.user);
  }

  @Get()
  @Roles(UserRole.PATIENT, UserRole.PROVIDER, UserRole.ADMIN)
  @ApiOperation({ summary: 'List consent records' })
  @ApiQuery({ type: ConsentQueryDto })
  @ApiResponse({ status: HttpStatus.OK, type: [ConsentResponseDto] })
  async findAll(
    @Query() query: ConsentQueryDto,
    @Request() req: { user: JwtPayload },
  ): Promise<ConsentResponseDto[]> {
    return this.consentService.findAll(query, req.user);
  }

  @Get(':id')
  @Roles(UserRole.PATIENT, UserRole.PROVIDER, UserRole.ADMIN)
  @ApiOperation({ summary: 'Get a consent record by id' })
  @ApiResponse({ status: HttpStatus.OK, type: ConsentResponseDto })
  async findOne(
    @Param('id') id: string,
    @Request() req: { user: JwtPayload },
  ): Promise<ConsentResponseDto> {
    return this.consentService.findOne(id, req.user);
  }

  @Put(':id')
  @Roles(UserRole.PATIENT, UserRole.PROVIDER, UserRole.ADMIN)
  @ApiOperation({ summary: 'Update a consent record' })
  @ApiResponse({ status: HttpStatus.OK, type: ConsentResponseDto })
  async update(
    @Param('id') id: string,
    @Body() updateConsentDto: UpdateConsentDto,
    @Request() req: { user: JwtPayload },
  ): Promise<ConsentResponseDto> {
    return this.consentService.update(id, updateConsentDto, req.user);
  }

  @Delete(':id')
  @Roles(UserRole.PATIENT, UserRole.PROVIDER, UserRole.ADMIN)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Revoke a consent record' })
  @ApiResponse({ status: HttpStatus.NO_CONTENT })
  async remove(
    @Param('id') id: string,
    @Request() req: { user: JwtPayload },
  ): Promise<void> {
    return this.consentService.remove(id, req.user);
  }
}
