import { Type } from 'class-transformer';
import {
  IsDateString,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';

export class WinOrderTrackingStatusDto {
  @IsOptional()
  @IsString()
  @MaxLength(191)
  ordersid?: string;

  // WinOrder's published SOAP contract uses PascalCase. Some installations
  // retain these names when the REST transport is selected.
  @IsOptional()
  @IsString()
  @MaxLength(191)
  OrdersID?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  trackingstatus?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  TrackingStatus?: string;

  @IsOptional()
  @IsString()
  message?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  deliver_minutes?: number;

  @IsOptional()
  @IsDateString()
  deliver_eta?: string;

  @IsOptional()
  @IsString()
  reject_reason?: string;
}
