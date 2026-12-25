import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { PaginationDto } from '../../common/dto/pagination.dto';
import { Trim, TrimUpper } from '../../common/transforms';

export class UpdateCreditDto {
  @IsBoolean()
  creditEnabled: boolean;

  /** Lo máximo que puede deber, en Bs */
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'Límite no válido' })
  @Min(0)
  @Max(10_000_000)
  creditLimit: number;

  /** Días de plazo para pagar cada venta */
  @Type(() => Number)
  @IsInt({ message: 'Los días de plazo deben ser un número entero' })
  @Min(0)
  @Max(365, { message: 'El plazo máximo es de 365 días' })
  creditDays: number;
}

export class CreatePaymentDto {
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'Monto no válido' })
  @Min(0.01, { message: 'El abono debe ser mayor a 0' })
  @Max(10_000_000)
  amount: number;

  /** Venta que se paga. Sin elegir: la deuda más antigua primero */
  @IsOptional()
  @IsUUID()
  saleId?: string | null;

  @TrimUpper()
  @IsOptional()
  @IsString()
  @MaxLength(250)
  note?: string | null;
}

export class QueryReceivablesDto extends PaginationDto {
  @Trim()
  @IsOptional()
  @IsString()
  search?: string;

  /** Solo la deuda de ventas de esa sede */
  @IsOptional()
  @IsUUID()
  locationId?: string;

  /** Solo clientes con deuda vencida */
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  overdue?: boolean;
}
