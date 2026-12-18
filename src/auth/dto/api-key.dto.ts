import {
  IsString,
  IsArray,
  IsEnum,
  IsNotEmpty,
  ArrayMinSize,
  IsOptional,
  IsDateString,
  MaxLength,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ApiKeyScope } from '../entities/api-key.entity';

export class CreateApiKeyDto {
  @ApiProperty({
    description: 'Name of the API key',
    example: 'Hospital Integration Key',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  name: string;

  @ApiProperty({
    description: 'Description of the API key usage',
    example: 'For hospital information system integration',
  })
  @IsString()
  @IsNotEmpty()
  description: string;

  @ApiProperty({
    description: 'Scopes assigned to the API key',
    example: [ApiKeyScope.READ_RECORDS, ApiKeyScope.WRITE_RECORDS],
    enum: ApiKeyScope,
    isArray: true,
  })
  @IsArray()
  @ArrayMinSize(1)
  @IsEnum(ApiKeyScope, { each: true })
  scopes: ApiKeyScope[];

  @ApiPropertyOptional({
    description: 'Optional expiry (ISO-8601). Must be in the future. Omit for a non-expiring key.',
    example: '2027-01-01T00:00:00.000Z',
  })
  @IsOptional()
  @IsDateString()
  expiresAt?: string;
}

/** Public view of an API key. Never contains the key or its hash. */
export class ApiKeyResponse {
  @ApiProperty({ example: '3f1c2b9e-6a1d-4c8e-9f0a-1b2c3d4e5f60' })
  id: string;

  @ApiProperty({ example: 'Hospital Integration Key' })
  name: string;

  @ApiProperty({ example: 'For hospital information system integration' })
  description: string;

  @ApiProperty({ enum: ApiKeyScope, isArray: true })
  scopes: ApiKeyScope[];

  @ApiProperty()
  isActive: boolean;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  expiresAt: Date | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  lastUsedAt: Date | null;

  @ApiProperty({ type: String, nullable: true })
  lastUsedByIp: string | null;

  @ApiProperty()
  createdById: string;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt: Date;
}

/** Returned once, at creation time: the only response that carries the plaintext key. */
export class CreateApiKeyResponse extends ApiKeyResponse {
  @ApiProperty({
    description:
      'The plaintext API key. It is shown only in this response and cannot be retrieved again; store it securely.',
    example: 'hsk_5f0c…',
  })
  key: string;
}

export class ExpiringSoonApiKeyResponse extends ApiKeyResponse {
  @ApiProperty({ description: 'Days until the key expires, rounded up (1 = expires within the next 24 hours)' })
  daysUntilExpiry: number;
}
