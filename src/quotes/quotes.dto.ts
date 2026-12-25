import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { PaginationDto } from '../common/dto/pagination.dto';
import { Trim, TrimUpper } from '../common/transforms';
import { SaleItemDto } from '../sales/dto/sales.dto';
import type { QuoteState } from './quote-math';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export class CreateQuoteDto {
  /** Solo el Admin elige la sede; el resto cotiza en la suya */
  @IsOptional()
  @IsUUID()
  locationId?: string;

  @IsOptional()
  @IsUUID()
  customerId?: string | null;

  /** Nombre escrito, cuando no es un cliente registrado */
  @TrimUpper()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  customerName?: string | null;

  /** Sin enviar: el celular del cliente */
  @Trim()
  @IsOptional()
  @Matches(/^\d{7,8}$/, { message: 'El celular debe tener 7 u 8 dígitos' })
  phone?: string | null;

  @IsOptional()
  @IsInt({ message: 'La vigencia debe ser un número de días' })
  @Min(1, { message: 'La vigencia mínima es 1 día' })
  @Max(90, { message: 'La vigencia máxima es 90 días' })
  validDays?: number;

  @TrimUpper()
  @IsOptional()
  @IsString()
  @MaxLength(250)
  note?: string | null;

  @IsArray()
  @ArrayMinSize(1, { message: 'Agrega al menos un producto' })
  @ArrayMaxSize(300)
  @ValidateNested({ each: true })
  @Type(() => SaleItemDto)
  items: SaleItemDto[];
}

export class CancelQuoteDto {
  @TrimUpper()
  @IsString({ message: 'Indica el motivo de la anulación' })
  @IsNotEmpty({ message: 'Indica el motivo de la anulación' })
  @MaxLength(250)
  reason: string;
}

export class QueryQuotesDto extends PaginationDto {
  @IsOptional()
  @IsIn(['VALID', 'EXPIRED', 'CONVERTED', 'CANCELLED'])
  status?: QuoteState;

  @IsOptional()
  @Matches(DAY)
  from?: string;

  @IsOptional()
  @Matches(DAY)
  to?: string;

  @IsOptional()
  @IsUUID()
  locationId?: string;

  @IsOptional()
  @IsUUID()
  userId?: string;

  /** Número, cliente, CI/NIT o celular */
  @Trim()
  @IsOptional()
  @IsString()
  search?: string;
}
