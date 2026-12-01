import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

export class PricingCostDto {
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  name!: string;

  @IsNumber()
  @Min(0)
  @Max(100_000_000)
  amount!: number;
}

/** Todos los campos son opcionales: se guardan solo los enviados. */
export class UpdatePricingSettingsDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => PricingCostDto)
  monthlyCosts?: PricingCostDto[];

  @IsOptional() @IsNumber() @Min(1) @Max(744) productiveHoursPerMonth?: number;

  @IsOptional() @IsNumber() @Min(50) @Max(3000) rpm?: number;
  @IsOptional() @IsNumber() @Min(10) @Max(100) efficiencyPercent?: number;
  @IsOptional() @IsNumber() @Min(1) @Max(50) heads?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(10) colorChangeMinutes?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(60) loadMinutesPerCycle?: number;

  @IsOptional() @IsBoolean() materialsIncludeVat?: boolean;
  @IsOptional() @IsNumber() @Min(0) @Max(10_000_000) threadConePrice?: number;
  @IsOptional() @IsNumber() @Min(1) @Max(1_000_000) threadConeMeters?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(10_000_000) bobbinConePrice?: number;
  @IsOptional() @IsNumber() @Min(1) @Max(1_000_000) bobbinConeMeters?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(100) threadMetersPer1000?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(100) bobbinMetersPer1000?: number;
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(10_000_000)
  stabilizerRollPrice?: number;
  @IsOptional() @IsNumber() @Min(1) @Max(1_000) stabilizerRollWidthCm?: number;
  @IsOptional() @IsNumber() @Min(1) @Max(10_000) stabilizerRollLengthM?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(200) stabilizerPieceCm?: number;

  @IsOptional() @IsNumber() @Min(0) @Max(10_000_000) basePrice?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(10_000_000) pricePer1000?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(60) includedColors?: number;
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(10_000_000)
  pricePerExtraColor?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(10_000_000) minimumPrice?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(10_000_000) setupFee?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(10_000_000) digitizingMinimum?: number;
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100_000_000)
  targetHourlyRevenue?: number;
  @IsOptional() @IsNumber() @Min(1) @Max(10_000) roundTo?: number;
}
