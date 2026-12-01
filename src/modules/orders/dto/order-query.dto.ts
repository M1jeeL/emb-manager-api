import {
  IsDateString,
  IsEnum,
  IsInt,
  IsOptional,
  IsPositive,
  IsUUID,
  Max,
  Min,
} from 'class-validator';

import { OrderStatus, PaymentStatus, TaxDocumentType } from '../../../generated/prisma/enums.js';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsIn, IsString, MaxLength } from 'class-validator';

export class OrderQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @IsPositive()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @IsPositive()
  @Max(100)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @IsPositive()
  orderNumber?: number;

  @IsOptional()
  @IsUUID()
  customerId?: string;

  @IsOptional()
  @IsEnum(OrderStatus)
  status?: OrderStatus;

  @IsOptional()
  @IsEnum(PaymentStatus)
  paymentStatus?: PaymentStatus;

  @IsOptional()
  @IsDateString()
  orderedFrom?: string;

  @IsOptional()
  @IsDateString()
  orderedTo?: string;

  @IsOptional()
  @IsDateString()
  promisedFrom?: string;

  @IsOptional()
  @IsDateString()
  promisedTo?: string;

  @IsOptional()
  @IsEnum(TaxDocumentType)
  taxDocumentType?: TaxDocumentType;

  /** Busca por número de pedido o por nombre/empresa del cliente. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  /** active = pendientes, en producción y listos (ordenados por fecha de entrega). */
  @IsOptional()
  @IsIn(['active'])
  statusGroup?: 'active';

  /** Plazo de entrega: atrasados, vencen hoy o en los próximos 3 días. */
  @IsOptional()
  @IsIn(['overdue', 'today', 'soon'])
  deadline?: 'overdue' | 'today' | 'soon';

  /** Solo pedidos con boleta/factura aún no emitida. */
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  taxPending?: boolean;

  /** Pedidos en curso registrados "sin detalle" (sin prendas todavía). */
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  missingDetail?: boolean;

  /** Pedidos en curso sin fecha de entrega. */
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  noDate?: boolean;
}
