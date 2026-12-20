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
    description: 'When the key stops working (ISO-8601). Omit for a key that does not expire.',
    example: '2027-12-31T23:59:59.000Z',
  })
  @IsOptional()
  @IsDateString()
  expiresAt?: string;
}

/** Public view of an API key. Never carries the key or its hash. */
export class ApiKeyResponse {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty()
  name: string;

  @ApiProperty()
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

  @ApiProperty({ format: 'uuid' })
  createdById: string;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt: Date;
}

/** Returned once, on creation. `key` is never stored or shown again. */
export class CreateApiKeyResponse extends ApiKeyResponse {
  @ApiProperty({
    description: 'The plaintext API key. It is shown only once: store it securely.',
    example: 'hsk_3f1c…',
  })
  key: string;
}

export class ExpiringSoonApiKeyResponse extends ApiKeyResponse {
  @ApiProperty({ description: 'Whole days left until the key expires', example: 12 })
  daysUntilExpiry: number;
}
