import {
  Controller,
  Get,
  Post,
  Delete,
  Param,
  Query,
  Body,
  UseGuards,
  Req,
  ParseUUIDPipe,
  ParseIntPipe,
  ParseBoolPipe,
  DefaultValuePipe,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiQuery, ApiParam, ApiBody } from '@nestjs/swagger';
import { API_BEARER_AUTH_SCHEME } from '../common/constants/swagger.constants';
import { Request } from 'express';
import { DlqService, DlqListOptions } from './dlq.service';
import { DlqJobStatus } from './dlq-job.entity';
import { ReplayDlqDto } from './dto/replay-dlq.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { UserRole } from '../auth/entities/user.entity';

type DlqActorRequest = Request & {
  user?: { email?: string; userId?: string; id?: string };
};

@ApiTags('admin/dlq')
@ApiBearerAuth(API_BEARER_AUTH_SCHEME)
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.SUPER_ADMIN)
@Controller('admin/dlq')
export class DlqController {
  constructor(private readonly dlqService: DlqService) {}

  // ── Stats ─────────────────────────────────────────────────────────────────

  @Get('stats')
  @ApiOperation({ summary: 'DLQ stats grouped by queue and status' })
  stats() {
    return this.dlqService.stats();
  }

  // ── List ──────────────────────────────────────────────────────────────────

  @Get()
  @ApiOperation({ summary: 'List DLQ entries with optional filters' })
  @ApiQuery({ name: 'queueName', required: false })
  @ApiQuery({ name: 'status', required: false, enum: DlqJobStatus })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({ name: 'offset', required: false, type: Number })
  list(
    @Query('queueName') queueName?: string,
    @Query('status') status?: DlqJobStatus,
    @Query('limit', new DefaultValuePipe(50), ParseIntPipe) limit = 50,
    @Query('offset', new DefaultValuePipe(0), ParseIntPipe) offset = 0,
  ) {
    const opts: DlqListOptions = {
      queueName,
      status,
      limit,
      offset,
    };
    return this.dlqService.list(opts);
  }

  // ── Single entry ──────────────────────────────────────────────────────────

  @Get(':id')
  @ApiOperation({ summary: 'Get a single DLQ entry by UUID' })
  @ApiParam({ name: 'id', type: String })
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.dlqService.findOne(id);
  }

  // ── Replay single ─────────────────────────────────────────────────────────

  @Post(':id/replay')
  @ApiOperation({ summary: 'Replay a single DLQ entry back into its queue' })
  @ApiParam({ name: 'id', type: String })
  @ApiQuery({
    name: 'force',
    required: false,
    type: Boolean,
    description: 'Set to true to force replay of an already-replayed entry',
  })
  @ApiBody({ type: ReplayDlqDto, required: false })
  replay(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('force', new DefaultValuePipe(false), ParseBoolPipe) forceQuery = false,
    @Body() body?: ReplayDlqDto,
    @Req() req?: DlqActorRequest,
  ) {
    const user = req?.user;
    const actor = user?.email ?? user?.userId ?? user?.id ?? 'unknown';
    const force = forceQuery || Boolean(body?.force);
    return this.dlqService.replay(id, actor, force);
  }

  // ── Replay all ────────────────────────────────────────────────────────────

  @Post('replay-all')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Replay all failed DLQ entries (optionally filtered by queue)' })
  @ApiQuery({ name: 'queueName', required: false })
  replayAll(@Query('queueName') queueName?: string, @Req() req?: DlqActorRequest) {
    const user = req?.user;
    const actor = user?.email ?? user?.userId ?? user?.id ?? 'system';
    return this.dlqService.replayAll(queueName, actor);
  }

  // ── Discard ───────────────────────────────────────────────────────────────

  @Delete(':id')
  @ApiOperation({ summary: 'Discard a DLQ entry (marks as discarded, no replay)' })
  @ApiParam({ name: 'id', type: String })
  discard(@Param('id', ParseUUIDPipe) id: string, @Req() req: DlqActorRequest) {
    const user = req?.user;
    const actor = user?.email ?? user?.userId ?? user?.id ?? 'unknown';
    return this.dlqService.discard(id, actor);
  }
}
