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
import { IsBoolean, IsIn } from 'class-validator';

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

  /** Plazo de entrega: atrasados, vencen hoy o en los próximos 3 días. */
  @IsOptional()
  @IsIn(['overdue', 'today', 'soon'])
  deadline?: 'overdue' | 'today' | 'soon';

  /** Solo pedidos con boleta/factura aún no emitida. */
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  taxPending?: boolean;
}
