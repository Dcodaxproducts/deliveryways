import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

export const MAX_BRANCH_PRICE_VARIATIONS = 200;
const MONEY_PATTERN = /^(0|[1-9]\d{0,7})(\.\d{1,2})?$/;

export class UpsertBranchMenuItemOverrideDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiProperty()
  @IsString()
  menuItemId!: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isAvailable?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(({ value }) => Number(value))
  @IsNumber()
  priceOverride?: number;
}

export class GetBranchMenuItemPricesDto {
  @ApiPropertyOptional({
    description: 'Required unless the authenticated account is branch-scoped',
  })
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiPropertyOptional({ description: 'Opaque variation cursor' })
  @IsOptional()
  @IsString()
  cursor?: string;

  @ApiPropertyOptional({ default: 50, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 50;
}

export class BranchVariationPriceOverrideDto {
  @ApiProperty()
  @IsString()
  variationId!: string;

  @ApiProperty({
    nullable: true,
    example: '12.50',
    description:
      'Decimal string with at most two fraction digits; null inherits the base price',
  })
  @ValidateIf((_object, value: unknown) => value !== null)
  @IsString()
  @Matches(MONEY_PATTERN)
  priceOverride!: string | null;

  @ApiPropertyOptional({
    description: 'Whether this variation is available at the selected branch',
  })
  @IsOptional()
  @IsBoolean()
  availabilityOverride?: boolean;
}

export class ReplaceBranchMenuItemPricesDto {
  @ApiPropertyOptional({
    description: 'Required unless the authenticated account is branch-scoped',
  })
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiProperty({ minimum: 0 })
  @IsInt()
  @Min(0)
  expectedRevision!: number;

  @ApiProperty({
    nullable: true,
    example: '10.00',
    description:
      'Decimal string with at most two fraction digits; null inherits the restaurant price',
  })
  @ValidateIf((_object, value: unknown) => value !== null)
  @IsString()
  @Matches(MONEY_PATTERN)
  basePriceOverride!: string | null;

  @ApiPropertyOptional({
    description: 'Whether this item is available at the selected branch',
  })
  @IsOptional()
  @IsBoolean()
  itemAvailabilityOverride?: boolean;

  @ApiProperty({
    type: [BranchVariationPriceOverrideDto],
    maxItems: MAX_BRANCH_PRICE_VARIATIONS,
  })
  @IsArray()
  @ArrayMaxSize(MAX_BRANCH_PRICE_VARIATIONS)
  @ArrayUnique((entry: BranchVariationPriceOverrideDto) => entry.variationId)
  @ValidateNested({ each: true })
  @Type(() => BranchVariationPriceOverrideDto)
  variationOverrides!: BranchVariationPriceOverrideDto[];
}

export class UpsertBranchCategoryOverrideDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiProperty()
  @IsString()
  menuCategoryId!: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isVisible?: boolean;
}
