import {
  PurchaseStatus,
  StockUnit,
  SupplierPaymentMethod,
} from '@prisma/client';
import { OmitType, PartialType } from '@nestjs/mapped-types';
import { Type } from 'class-transformer';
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
import { PaginationDto } from '../common/dto/pagination.dto';
import { ToBoolean, Trim, TrimUpper } from '../common/transforms';

/** Fecha de calendario AAAA-MM-DD que exista */
function IsDay(): PropertyDecorator {
  const message = 'Fecha no válida (AAAA-MM-DD)';
  return (target, key) => {
    IsISO8601({ strict: true }, { message })(target, key);
    Matches(/^\d{4}-\d{2}-\d{2}$/, { message })(target, key);
  };
}

/** Texto opcional en mayúsculas; vacío = sin dato */
function OptionalText(max: number): PropertyDecorator {
  return (target, key) => {
    TrimUpper()(target, key);
    IsOptional()(target, key);
    IsString()(target, key);
    MaxLength(max, { message: `Máximo ${max} caracteres` })(target, key);
  };
}

function Cost(): PropertyDecorator {
  return (target, key) => {
    IsOptional()(target, key);
    IsNumber(
      { maxDecimalPlaces: 2 },
      { message: 'El costo debe tener máximo 2 decimales' },
    )(target, key);
    Min(0, { message: 'El costo no puede ser negativo' })(target, key);
    Max(1_000_000, { message: 'El costo es demasiado grande' })(target, key);
  };
}

// ───────────────────────────── Proveedores ─────────────────────────────

export class CreateSupplierDto {
  @TrimUpper()
  @IsString({ message: 'El nombre es obligatorio' })
  @IsNotEmpty({ message: 'El nombre es obligatorio' })
  @MaxLength(120)
  name: string;

  @OptionalText(20)
  documentNumber?: string | null;

  /** Puede ser de otro país: admite +, espacios y guiones */
  @Trim()
  @IsOptional()
  @Matches(/^\+?[\d\s-]{7,20}$/, { message: 'El celular no es válido' })
  phone?: string | null;

  @OptionalText(80)
  city?: string | null;

  @OptionalText(200)
  address?: string | null;

  @OptionalText(120)
  contact?: string | null;

  @OptionalText(500)
  notes?: string | null;
}

export class UpdateSupplierDto extends PartialType(CreateSupplierDto) {}

export class SupplierStatusDto {
  @IsBoolean()
  isActive: boolean;
}

export class QuerySuppliersDto extends PaginationDto {
  @Trim()
  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsIn(['active', 'inactive'])
  status?: 'active' | 'inactive';
}

// ───────────────────────────── Compras ─────────────────────────────

export class PurchaseItemDto {
  @IsUUID()
  productId: string;

  @IsIn(Object.values(StockUnit), { message: 'Presentación no válida' })
  unit: StockUnit;

  @IsInt({ message: 'Las cantidades deben ser números enteros' })
  @Min(1, { message: 'La cantidad debe ser mayor a 0' })
  @Max(1_000_000)
  quantity: number;

  /** Costo de una presentación. Solo lo envía el Admin */
  @Cost()
  unitCost?: number | null;
}

export class CreatePurchaseDto {
  @IsUUID(undefined, { message: 'Elige el proveedor' })
  supplierId: string;

  @IsUUID(undefined, { message: 'Elige la sede de destino' })
  locationId: string;

  @IsDay()
  date: string;

  @OptionalText(60)
  invoiceNumber?: string | null;

  @OptionalText(500)
  notes?: string | null;

  /** La mercadería ya llegó completa: entra al stock al guardar */
  @IsOptional()
  @IsBoolean()
  received?: boolean;

  @IsArray()
  @ArrayMinSize(1, { message: 'Agrega al menos un producto' })
  @ArrayMaxSize(300, { message: 'Máximo 300 productos por compra' })
  @ValidateNested({ each: true })
  @Type(() => PurchaseItemDto)
  items: PurchaseItemDto[];
}

export class UpdatePurchaseDto extends PartialType(
  OmitType(CreatePurchaseDto, [
    'supplierId',
    'locationId',
    'received',
    'items',
  ] as const),
) {}

export class ItemCostDto {
  @IsUUID()
  itemId: string;

  @Cost()
  unitCost?: number | null;
}

export class UpdateCostsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(300)
  @ValidateNested({ each: true })
  @Type(() => ItemCostDto)
  items: ItemCostDto[];
}

export class ReceivedItemDto {
  @IsUUID()
  itemId: string;

  /** Lo que llegó, en piezas/unidades */
  @IsInt({ message: 'Las cantidades deben ser números enteros' })
  @Min(0, { message: 'Las cantidades no pueden ser negativas' })
  @Max(10_000_000)
  receivedQuantity: number;
}

export class ReceivePurchaseDto {
  @OptionalText(60)
  invoiceNumber?: string | null;

  @OptionalText(250)
  note?: string | null;

  @IsArray()
  @ArrayMaxSize(300)
  @ValidateNested({ each: true })
  @Type(() => ReceivedItemDto)
  items: ReceivedItemDto[];
}

export class CancelDto {
  @TrimUpper()
  @IsString({ message: 'Indica el motivo' })
  @IsNotEmpty({ message: 'Indica el motivo' })
  @MaxLength(250)
  reason: string;
}

export class ApplyCostsDto {
  @IsArray()
  @ArrayMinSize(1, { message: 'Elige al menos un producto' })
  @ArrayMaxSize(300)
  @IsUUID(undefined, { each: true })
  productIds: string[];
}

export class QueryPurchasesDto extends PaginationDto {
  /** Número COM, factura, proveedor o producto */
  @Trim()
  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsUUID()
  supplierId?: string;

  @IsOptional()
  @IsUUID()
  productId?: string;

  @IsOptional()
  @IsUUID()
  locationId?: string;

  @IsOptional()
  @IsIn(Object.values(PurchaseStatus))
  status?: PurchaseStatus;

  @IsOptional()
  @IsDay()
  from?: string;

  @IsOptional()
  @IsDay()
  to?: string;
}

// ───────────────────────────── Pagos ─────────────────────────────

export class CreateSupplierPaymentDto {
  @IsUUID()
  supplierId: string;

  /** Compra que se paga. Sin elegir: la deuda más antigua primero */
  @IsOptional()
  @IsUUID()
  purchaseId?: string | null;

  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'Monto no válido' })
  @Min(0.01, { message: 'El pago debe ser mayor a 0' })
  @Max(100_000_000)
  amount: number;

  @IsDay()
  date: string;

  @IsIn(Object.values(SupplierPaymentMethod), {
    message: 'Elige cómo se pagó',
  })
  method: SupplierPaymentMethod;

  @OptionalText(80)
  reference?: string | null;

  @OptionalText(250)
  note?: string | null;
}

export class QuerySupplierPaymentsDto extends PaginationDto {
  @IsOptional()
  @IsUUID()
  supplierId?: string;

  @IsOptional()
  @IsIn(Object.values(SupplierPaymentMethod))
  method?: SupplierPaymentMethod;

  @IsOptional()
  @IsDay()
  from?: string;

  @IsOptional()
  @IsDay()
  to?: string;

  /** Incluir también los anulados */
  @IsOptional()
  @ToBoolean()
  @IsBoolean()
  cancelled?: boolean;
}
