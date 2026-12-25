import {
  IsIn,
  IsISO8601,
  IsNotEmpty,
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

const MAX_AMOUNT = 10_000_000;

export class OpenCashDto {
  /** Solo el Admin elige la sede; el resto abre en la suya */
  @IsOptional()
  @IsUUID()
  locationId?: string;

  /** Efectivo que hay en el cajón al abrir */
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'Monto inicial no válido' })
  @Min(0, { message: 'El monto inicial no puede ser negativo' })
  @Max(MAX_AMOUNT)
  openingAmount: number;
}

export class CashMovementDto {
  @IsIn(['INCOME', 'WITHDRAWAL'], { message: 'Elige entrada o retiro' })
  type: 'INCOME' | 'WITHDRAWAL';

  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'Monto no válido' })
  @Min(0.01, { message: 'El monto debe ser mayor a 0' })
  @Max(MAX_AMOUNT)
  amount: number;

  @TrimUpper()
  @IsString({ message: 'Indica el motivo' })
  @IsNotEmpty({ message: 'Indica el motivo' })
  @MaxLength(250)
  reason: string;
}

export class CloseCashDto {
  /** Efectivo contado en el cajón */
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'Monto contado no válido' })
  @Min(0, { message: 'El monto contado no puede ser negativo' })
  @Max(MAX_AMOUNT)
  countedAmount: number;

  @Trim()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string | null;
}

export class CashAdminNoteDto {
  @Trim()
  @IsString({ message: 'Escribe la nota' })
  @IsNotEmpty({ message: 'Escribe la nota' })
  @MaxLength(500)
  note: string;
}

export class QueryCashSessionsDto extends PaginationDto {
  @IsOptional()
  @IsISO8601()
  from?: string;

  @IsOptional()
  @IsISO8601()
  to?: string;

  @IsOptional()
  @IsUUID()
  locationId?: string;

  @IsOptional()
  @IsUUID()
  userId?: string;

  @IsOptional()
  @IsIn(['OPEN', 'CLOSED'])
  status?: 'OPEN' | 'CLOSED';
}
