import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import { Type } from 'class-transformer';

import { CreateOrderLogoDto } from './create-order-logo.dto.js';

const MONEY_PATTERN = /^\d{1,10}(\.\d{1,2})?$/;

/**
 * Línea de bordado dentro de una prenda al editar un pedido.
 *
 * - `id` presente: se actualiza el bordado existente del pedido.
 * - `id` ausente: se agrega un bordado nuevo (logo existente o nuevo).
 * - Un bordado existente que no aparezca en la lista se elimina.
 */
export class UpdateOrderItemLogoDto {
  @IsOptional()
  @IsUUID()
  id?: string;

  @ValidateIf((object) => !object.id && !object.logo)
  @IsUUID()
  logoId?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => CreateOrderLogoDto)
  logo?: CreateOrderLogoDto;

  @IsInt()
  @Min(1)
  @Max(100000)
  quantity!: number;

  /**
   * Precio unitario acordado para este pedido.
   * Si se omite, se conserva el precio guardado (bordado existente)
   * o se usa el precio vigente del logo (bordado nuevo).
   */
  @IsOptional()
  @Matches(MONEY_PATTERN, {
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

export class UpdateOrderItemDto {
  @IsOptional()
  @IsUUID()
  id?: string;

  @IsUUID()
  garmentId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  description?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  size?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  color?: string;

  @IsInt()
  @Min(1)
  @Max(100000)
  quantity!: number;

  @IsArray()
  @ArrayMinSize(1, { message: 'Cada prenda debe tener al menos un bordado' })
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => UpdateOrderItemLogoDto)
  logos!: UpdateOrderItemLogoDto[];

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;
}

export class UpdateOrderItemsDto {
  @IsArray()
  @ArrayMinSize(1, { message: 'El pedido debe contener al menos una prenda' })
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => UpdateOrderItemDto)
  items!: UpdateOrderItemDto[];

  /**
   * Motivo del cambio. Obligatorio cuando la cotización ya fue aceptada,
   * para que la revisión comercial explique el ajuste.
   */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
