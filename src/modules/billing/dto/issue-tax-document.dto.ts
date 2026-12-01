import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

/** Registra una boleta/factura emitida en el SII que agrupa uno o más pedidos. */
export class IssueTaxDocumentDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(60)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  orderIds!: string[];

  @IsIn(['BOLETA', 'FACTURA'])
  type!: 'BOLETA' | 'FACTURA';

  /** Folio asignado por el SII. */
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  number!: string;

  /** Fecha de emisión (YYYY-MM-DD). Por defecto, hoy. */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  issuedAt?: string;
}

export class VoidTaxDocumentDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(60)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  orderIds!: string[];
}
