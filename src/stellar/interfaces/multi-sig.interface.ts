import { IsEnum, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export enum MultiSigTransactionStatus {
  PENDING_SIGNATURES = 'PENDING_SIGNATURES',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
  EXPIRED = 'EXPIRED',
  EXECUTED = 'EXECUTED',
  EXECUTION_FAILED = 'EXECUTION_FAILED',
}

export enum SignatureStatus {
  PENDING = 'PENDING',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
}

export interface SignerEntry {
  signerId: string;
  status: SignatureStatus;
  signedAt?: string;
  reason?: string;
}

export class CreateMultiSigPaymentDto {
  @IsString()
  @IsNotEmpty()
  destination: string;

  @IsString()
  @IsNotEmpty()
  amount: string;

  @IsOptional()
  @IsString()
  @MaxLength(12)
  asset?: string;

  @IsOptional()
  @IsString()
  @MaxLength(28)
  memo?: string;
}

export class ApproveRejectDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export interface MultiSigTransactionResponse {
  id: string;
  tenantId: string;
  destination: string;
  amount: string;
  asset: string;
  status: MultiSigTransactionStatus;
  threshold: number;
  totalSigners: number;
  signatures: SignerEntry[];
  stellarTxHash?: string;
  expiresAt: string;
  createdAt: string;
  memo?: string;
}