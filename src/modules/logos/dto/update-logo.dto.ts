import {
  IsInt,
  Max,
  Min,
  IsDecimal,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
} from 'class-validator';

export class UpdateLogoDto {
  @IsOptional()
  @IsString()
  @MaxLength(150)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;

  @IsOptional()
  @IsUUID()
  customerId?: string | null;

  @IsOptional()
  @IsDecimal({ decimal_digits: '0,2' })
  @Matches(/^\d+(\.\d{1,2})?$/, {
    message:
      'currentPrice debe ser un valor monetario válido mayor o igual a 0',
  })
  currentPrice?: string;

  /** Puntadas del diseño (se guardan en la versión vigente). */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(2_000_000)
  stitchCount?: number;

  /** Cantidad de colores del diseño. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(60)
  colorCount?: number;
}
