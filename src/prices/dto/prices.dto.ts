import { PartialType } from '@nestjs/mapped-types';
import { PresentationKind, PriceMode } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { PaginationDto } from '../../common/dto/pagination.dto';
import { Trim, TrimUpper } from '../../common/transforms';

// ───────────────────────────── Configuración ─────────────────────────────

export class CreatePriceListDto {
  @TrimUpper()
  @IsString()
  @IsNotEmpty({ message: 'El nombre es obligatorio' })
  @MaxLength(40)
  name: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(999)
  sortOrder?: number;

  @IsOptional()
  @IsBoolean()
  isWholesale?: boolean;

  /** Precio Plus: solo el Admin lo asigna a clientes */
  @IsOptional()
  @IsBoolean()
  isSpecial?: boolean;

  /** Si no tiene precio, usar el de esta lista */
  @IsOptional()
  @IsUUID()
  fallbackListId?: string | null;
}

export class UpdatePriceListDto extends PartialType(CreatePriceListDto) {
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class CreateZoneDto {
  @TrimUpper()
  @IsString()
  @IsNotEmpty({ message: 'El nombre es obligatorio' })
  @MaxLength(40)
  name: string;

  /** Sedes que venden con los precios de esta zona */
  @IsOptional()
  @IsArray()
  @IsUUID('all', { each: true })
  locationIds?: string[];
}

export class UpdateZoneDto extends PartialType(CreateZoneDto) {
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

// ───────────────────────────── Precios de un producto ─────────────────────────────

export class PresentationDto {
  /** UUID (el frontend genera uno para las nuevas) */
  @IsUUID()
  id: string;

  @IsEnum(PresentationKind)
  kind: PresentationKind;

  @TrimUpper()
  @IsOptional()
  @IsString()
  @MaxLength(30)
  name?: string;

  /** Solo para JUEGO y OTRO */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  units?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsNumber(
    { maxDecimalPlaces: 2 },
    { message: 'El costo debe tener máximo 2 decimales' },
  )
  @Min(0)
  @Max(10_000_000)
  costPrice?: number | null;
}

export class PriceCellDto {
  @IsUUID()
  presentationId: string;

  @IsUUID()
  zoneId: string;

  @IsUUID()
  priceListId: string;

  @IsEnum(PriceMode)
  mode: PriceMode;

  @ValidateIf((o: PriceCellDto) => o.mode === 'FIXED')
  @Type(() => Number)
  @IsNumber(
    { maxDecimalPlaces: 2 },
    { message: 'Los precios deben tener máximo 2 decimales' },
  )
  @Min(0)
  @Max(10_000_000)
  amount?: number;

  @ValidateIf((o: PriceCellDto) => o.mode === 'DERIVED')
  @IsUUID()
  sourcePresentationId?: string;
}

/** Precio por cantidad: desde minUnits piezas del producto, esta presentación cuesta amount */
export class PriceTierDto {
  @IsUUID()
  presentationId: string;

  @IsUUID()
  zoneId: string;

  @IsUUID()
  priceListId: string;

  @Type(() => Number)
  @IsInt({ message: 'La cantidad mínima debe ser un número entero de piezas' })
  @Min(2, { message: 'El precio por cantidad empieza desde 2 piezas' })
  @Max(1_000_000)
  minUnits: number;

  @Type(() => Number)
  @IsNumber(
    { maxDecimalPlaces: 2 },
    { message: 'Los precios deben tener máximo 2 decimales' },
  )
  @Min(0)
  @Max(10_000_000)
  amount: number;
}

export class SaveProductPricesDto {
  /** 1 = suelto; 2 = siempre en pares… */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
  saleMultiple: number;

  @IsBoolean()
  wholesaleClosedOnly: boolean;

  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => PresentationDto)
  presentations: PresentationDto[];

  @IsArray()
  @ArrayMaxSize(2000)
  @ValidateNested({ each: true })
  @Type(() => PriceCellDto)
  prices: PriceCellDto[];

  /** Si no se envía, se conservan los precios por cantidad actuales */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => PriceTierDto)
  tiers?: PriceTierDto[];
}

export class QueryPricesDto extends PaginationDto {
  @Trim()
  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsUUID()
  zoneId?: string;

  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @IsOptional()
  @IsUUID()
  brandId?: string;

  /** con precio / sin precio en la zona */
  @IsOptional()
  @IsString()
  priced?: 'with' | 'without';
}
