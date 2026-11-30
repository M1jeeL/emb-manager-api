import {
  IsDecimal,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

export class CreateOrderLogoDto {
  @IsString()
  @IsNotEmpty()
  @MinLength(2)
  @MaxLength(150)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;

  @IsDecimal(
    { decimal_digits: '0,2' },
    {
      message: 'El precio del logo debe ser un número decimal válido',
    },
  )
  currentPrice!: string;
}
