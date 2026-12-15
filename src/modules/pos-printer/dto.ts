import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class CreatePosPrinterAccountDto {
  @ApiPropertyOptional({
    description: 'Legacy email login (optional when username is supplied)',
  })
  @IsOptional()
  @IsEmail()
  email?: string;

  @ApiPropertyOptional({ description: 'Globally unique device username' })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9._-]{3,64}$/)
  username?: string;

  @ApiPropertyOptional({ description: 'Human-readable printer/device name' })
  @IsOptional()
  @IsString()
  @MaxLength(160)
  displayName?: string;

  @ApiProperty({ minLength: 12 })
  @IsString()
  @MinLength(12)
  password!: string;

  @ApiPropertyOptional({ description: 'Legacy name field' })
  @IsOptional()
  @IsString()
  firstName?: string;

  @ApiPropertyOptional({ description: 'Legacy name field' })
  @IsOptional()
  @IsString()
  lastName?: string;

  @ApiPropertyOptional({
    description: 'Required for business admins; inferred for branch admins',
  })
  @IsOptional()
  @IsString()
  branchId?: string;
}

export class UpdatePosPrinterStatusDto {
  @ApiProperty()
  @IsBoolean()
  isActive!: boolean;
}

export class ResetPosPrinterPasswordDto {
  @ApiProperty({ minLength: 12 })
  @IsString()
  @MinLength(12)
  newPassword!: string;
}

export class ListPosPrinterAccountsDto {
  @ApiProperty({ description: 'Currently selected restaurant' })
  @IsString()
  restaurantId!: string;

  @ApiPropertyOptional({ description: 'Opaque account cursor' })
  @IsOptional()
  @IsString()
  cursor?: string;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 20;
}

export class ListPosPrinterBranchesDto {
  @ApiProperty({ description: 'Currently selected restaurant' })
  @IsString()
  restaurantId!: string;
}
