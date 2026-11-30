import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';

/** Marca o desmarca la boleta/factura del pedido como emitida en el SII. */
export class UpdateTaxDocumentDto {
  @IsBoolean()
  issued!: boolean;

  /** Folio del documento emitido. */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  number?: string;
}
