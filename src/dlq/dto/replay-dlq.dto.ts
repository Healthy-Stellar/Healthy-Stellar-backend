import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsOptional } from 'class-validator';

export class ReplayDlqDto {
  @ApiPropertyOptional({
    description: 'Set to true to force replay of an already-replayed DLQ entry',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  force?: boolean;
}
