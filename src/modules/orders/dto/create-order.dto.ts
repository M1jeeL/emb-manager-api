import {
  ArrayMaxSize,
  IsArray,
  MaxLength,
  IsDateString,
  IsDecimal,
  IsEnum,
  IsOptional,
  IsString,
  IsUUID,
  ValidateNested,
} from 'class-validator';

import { Type } from 'class-transformer';

import { OrderStatus, TaxDocumentType } from '../../../generated/prisma/enums.js';

import { CreateCustomerDto } from '../../customers/dto/create-customer.dto.js';
import { CreateOrderItemDto } from './create-order-item.dto.js';

export class CreateOrderDto {
  @IsOptional()
  @IsUUID()
  customerId?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => CreateCustomerDto)
  customer?: CreateCustomerDto;

  @IsOptional()
  @IsEnum(OrderStatus)
  status?: OrderStatus;

  @IsOptional()
  @IsDateString()
  promisedAt?: string;

  /** Sin documento (por defecto), boleta (IVA incluido) o factura (IVA aparte). */
  @IsOptional()
  @IsEnum(TaxDocumentType)
  taxDocumentType?: TaxDocumentType;

  @IsOptional()
  @IsDecimal(
    { decimal_digits: '0,2' },
    {
      message: 'El descuento debe ser un número decimal válido',
    },
  )
  discount?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;

  /**
   * Prendas del pedido. Un pedido PENDING puede crearse sin prendas
   * ("sin detalle") y completarse después con PUT /orders/:id/items.
   * Una cotización siempre necesita al menos una prenda.
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => CreateOrderItemDto)
  items?: CreateOrderItemDto[];
}
