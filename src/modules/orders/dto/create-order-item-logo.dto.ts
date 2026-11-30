import {
  IsInt,
  MaxLength,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import { Type } from 'class-transformer';

import { CreateOrderLogoDto } from './create-order-logo.dto.js';

export class CreateOrderItemLogoDto {
  @IsOptional()
  @IsUUID()
  @ValidateIf((object) => !object.logo)
  logoId?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => CreateOrderLogoDto)
  @ValidateIf((object) => !object.logoId)
  logo?: CreateOrderLogoDto;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100000)
  quantity?: number;

  /**
   * Precio unitario acordado para este pedido. Si se omite se usa
   * el precio vigente del logo.
   */
  @IsOptional()
  @Matches(/^\d{1,10}(\.\d{1,2})?$/, {
    message: 'El precio debe ser un monto no negativo con máximo 2 decimales',
  })
  unitPrice?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  placement?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;
}
