import { IsBoolean, IsOptional, IsString, IsUUID } from 'class-validator';

export class CreateOrderProductionDto {
  @IsOptional()
  @IsUUID()
  machineId?: string;

  @IsOptional()
  @IsUUID()
  employeeId?: string;

  @IsOptional()
  @IsString()
  notes?: string;

  /** Crea los trabajos ya iniciados (en máquina) en vez de pendientes. */
  @IsOptional()
  @IsBoolean()
  start?: boolean;
}
