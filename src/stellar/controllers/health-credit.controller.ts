import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  UseGuards,
  ForbiddenException,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiParam, ApiBearerAuth } from '@nestjs/swagger';
import { API_BEARER_AUTH_SCHEME } from '../../common/constants/swagger.constants';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { Roles } from '../../auth/decorators/roles.decorator';
import { UserRole } from '../../auth/entities/user.entity';
import { HealthCreditContractService } from '../services/health-credit-contract.service';
import { Matches } from 'class-validator';
import { AuditLog } from '../../common/audit/audit-log.decorator';

class MintDto {
  @Matches(/^G[A-Z2-7]{55}$/)
  toAccountId: string;
  @Matches(/^[1-9]\d*$/)
  amount: string; // bigint as string to survive JSON serialisation
}

class TransferDto {
  @Matches(/^G[A-Z2-7]{55}$/)
  fromAccountId: string;
  @Matches(/^G[A-Z2-7]{55}$/)
  toAccountId: string;
  @Matches(/^[1-9]\d*$/)
  amount: string;
}

class BurnDto {
  @Matches(/^G[A-Z2-7]{55}$/)
  fromAccountId: string;
  @Matches(/^[1-9]\d*$/)
  amount: string;
}

@ApiTags('Stellar - Health Credits')
@ApiBearerAuth(API_BEARER_AUTH_SCHEME)
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('stellar/credits')
export class HealthCreditController {
  constructor(private readonly creditService: HealthCreditContractService) {}

  @Get(':accountId')
  @ApiParam({ name: 'accountId', description: 'Stellar public key of the account' })
  @ApiOperation({ summary: 'Get health credit token balance for an account' })
  getBalance(@Param('accountId') accountId: string) {
    return this.creditService.getBalance(accountId);
  }

  @Post('mint')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.SUPER_ADMIN)
  @AuditLog('WRITE', 'HealthCreditMint')
  @ApiOperation({ summary: 'Mint health credits to a recipient account' })
  mint(@Body() dto: MintDto) {
    return this.creditService.mint(dto.toAccountId, BigInt(dto.amount));
  }

  @Post('transfer')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @AuditLog('WRITE', 'HealthCreditTransfer')
  @ApiOperation({ summary: 'Transfer health credits between accounts' })
  transfer(@Req() req: { user: { accountId?: string } }, @Body() dto: TransferDto) {
    if (req.user.accountId !== dto.fromAccountId) {
      throw new ForbiddenException('Caller must own fromAccountId');
    }
    return this.creditService.transfer(dto.fromAccountId, dto.toAccountId, BigInt(dto.amount));
  }

  @Post('burn')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.SUPER_ADMIN)
  @AuditLog('WRITE', 'HealthCreditBurn')
  @ApiOperation({ summary: 'Burn (redeem) health credits from an account' })
  burn(@Body() dto: BurnDto) {
    return this.creditService.burn(dto.fromAccountId, BigInt(dto.amount));
  }
}
