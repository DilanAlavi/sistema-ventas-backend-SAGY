import { PartialType } from '@nestjs/mapped-types';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { PaginationDto } from '../../common/dto/pagination.dto';
import { Trim, TrimUpper } from '../../common/transforms';

// ───────────────────────────── Clientes ─────────────────────────────

export class CreateCustomerDto {
  @TrimUpper()
  @IsString()
  @IsNotEmpty({ message: 'El nombre es obligatorio' })
  @MaxLength(120)
  name: string;

  /** CI o NIT */
  @TrimUpper()
  @IsOptional()
  @Matches(/^[0-9A-Z-]{4,20}$/, {
    message: 'CI/NIT no válido (solo números, letras y guion)',
  })
  documentNumber?: string | null;

  @Trim()
  @IsOptional()
  @Matches(/^\d{7,8}$/, { message: 'El celular debe tener 7 u 8 dígitos' })
  phone?: string | null;

  /** Tipo de cliente (lista de precios) */
  @IsUUID('all', { message: 'Selecciona el tipo de cliente' })
  priceListId: string;
}

export class UpdateCustomerDto extends PartialType(CreateCustomerDto) {
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class QueryCustomersDto extends PaginationDto {
  @Trim()
  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsUUID()
  priceListId?: string;

  /** Solo clientes mayoristas */
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  wholesale?: boolean;

  @IsOptional()
  @IsIn(['active', 'inactive'])
  status?: 'active' | 'inactive';
}

// ───────────────────────────── Ventas ─────────────────────────────

export class CatalogQueryDto {
  @IsOptional()
  @IsUUID()
  locationId?: string;

  @Trim()
  @IsString()
  @IsNotEmpty()
  search: string;
}

export class SaleItemDto {
  @IsUUID()
  productId: string;

  @IsUUID()
  presentationId: string;

  @Type(() => Number)
  @IsInt({ message: 'La cantidad debe ser un número entero' })
  @Min(1, { message: 'La cantidad debe ser mayor a 0' })
  @Max(100_000)
  quantity: number;
}

export class CreateSaleDto {
  /** Solo el Admin elige la sede; el resto vende en la suya */
  @IsOptional()
  @IsUUID()
  locationId?: string;

  /** Sin cliente → CLIENTE GENERAL */
  @IsOptional()
  @IsUUID()
  customerId?: string | null;

  @IsArray()
  @ArrayMinSize(1, { message: 'Agrega al menos un producto' })
  @ArrayMaxSize(300)
  @ValidateNested({ each: true })
  @Type(() => SaleItemDto)
  items: SaleItemDto[];

  /** Monto recibido en efectivo */
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'Monto recibido no válido' })
  @Min(0)
  @Max(10_000_000)
  paid: number;

  /** Parte a crédito (todo o una parte). Sin enviar: venta al contado */
  @Type(() => Number)
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'Monto a crédito no válido' })
  @Min(0)
  @Max(10_000_000)
  credit?: number;

  /** Nota del Admin para autorizar pese al límite o a deudas vencidas */
  @TrimUpper()
  @IsOptional()
  @IsString()
  @MaxLength(250)
  creditNote?: string | null;

  /** Cotización que se convierte en esta venta */
  @IsOptional()
  @IsUUID()
  quoteId?: string | null;

  /** Respetar los precios cotizados (solo si está vigente). Sin enviar: precios de hoy */
  @IsOptional()
  @IsBoolean()
  keepQuotedPrices?: boolean;
}

export class CancelSaleDto {
  @TrimUpper()
  @IsString()
  @IsNotEmpty({ message: 'Indica el motivo de la anulación' })
  @MaxLength(250)
  reason: string;
}

export class SaleReturnItemDto {
  /** Línea de la venta: se devuelve en la misma presentación en que se vendió */
  @IsUUID()
  saleItemId: string;

  @IsInt({ message: 'La cantidad debe ser un número entero' })
  @Min(1, { message: 'La cantidad debe ser mayor a 0' })
  @Max(100_000)
  quantity: number;
}

export class CreateSaleReturnDto {
  @TrimUpper()
  @IsString({ message: 'Indica el motivo de la devolución' })
  @IsNotEmpty({ message: 'Indica el motivo de la devolución' })
  @MaxLength(250)
  reason: string;

  @IsArray()
  @ArrayMinSize(1, { message: 'Elige al menos un producto para devolver' })
  @ArrayMaxSize(300)
  @ValidateNested({ each: true })
  @Type(() => SaleReturnItemDto)
  items: SaleReturnItemDto[];
}

export class QuerySalesDto extends PaginationDto {
  /** Día (YYYY-MM-DD, hora de Bolivia). Si no se envía: hoy */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date?: string;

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
  sellerId?: string;

  @IsOptional()
  @IsIn(['COMPLETED', 'CANCELLED'])
  status?: 'COMPLETED' | 'CANCELLED';

  /** Número de venta o cliente */
  @Trim()
  @IsOptional()
  @IsString()
  search?: string;
}
