import { StockUnit } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { PaginationDto } from '../../common/dto/pagination.dto';
import { Trim, TrimUpper } from '../../common/transforms';

export const ADJUSTMENT_REASONS = [
  'CONTEO FÍSICO',
  'ROTURA O DAÑO',
  'PÉRDIDA O ROBO',
  'DEVOLUCIÓN',
  'VENCIMIENTO',
  'CORRECCIÓN DE ERROR',
  'OTRO',
] as const;

const qty = () => [
  IsOptional(),
  Type(() => Number),
  IsInt({ message: 'Las cantidades deben ser números enteros' }),
  Min(0, { message: 'Las cantidades no pueden ser negativas' }),
  Max(1_000_000),
];

function Qty(): PropertyDecorator {
  return (target, key) => qty().forEach((d) => d(target, key));
}

export class CreateMovementDto {
  @IsUUID()
  productId: string;

  @IsUUID()
  locationId: string;

  /** ENTRY = ingreso · ADJUSTMENT = ajuste con motivo */
  @IsIn(['ENTRY', 'ADJUSTMENT'])
  type: 'ENTRY' | 'ADJUSTMENT';

  /** Solo ajustes: sumar, restar o fijar la cantidad contada */
  @ValidateIf((o: CreateMovementDto) => o.type === 'ADJUSTMENT')
  @IsIn(['IN', 'OUT', 'SET'], {
    message: 'Indica si el ajuste suma, resta o fija la cantidad',
  })
  direction?: 'IN' | 'OUT' | 'SET';

  @Qty()
  boxes?: number;

  @Qty()
  packages?: number;

  @Qty()
  pieces?: number;

  @ValidateIf((o: CreateMovementDto) => o.type === 'ADJUSTMENT')
  @IsIn(ADJUSTMENT_REASONS, { message: 'Selecciona el motivo del ajuste' })
  reason?: string;

  @TrimUpper()
  @IsOptional()
  @IsString()
  @MaxLength(250)
  note?: string | null;
}

export class SetMinimumDto {
  @IsUUID()
  productId: string;

  @IsUUID()
  locationId: string;

  /** null = quitar el mínimo */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1, { message: 'El mínimo debe ser mayor a 0' })
  @Max(1_000_000)
  minQty?: number | null;

  @ValidateIf((o: SetMinimumDto) => o.minQty !== null && o.minQty !== undefined)
  @IsIn(Object.values(StockUnit), { message: 'Unidad no válida' })
  minUnit?: StockUnit;
}

export const STOCK_FILTERS = ['with', 'without', 'low'] as const;

export class QueryStockDto extends PaginationDto {
  @Trim()
  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsUUID()
  locationId?: string;

  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @IsOptional()
  @IsUUID()
  brandId?: string;

  @IsOptional()
  @IsIn(STOCK_FILTERS)
  stock?: (typeof STOCK_FILTERS)[number];
}

export class QueryLowStockDto extends PaginationDto {
  @Trim()
  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsUUID()
  locationId?: string;

  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @IsOptional()
  @IsIn(['OUT', 'LOW'])
  status?: 'OUT' | 'LOW';
}

export class QueryMovementsDto extends PaginationDto {
  @Trim()
  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsUUID()
  productId?: string;

  @IsOptional()
  @IsUUID()
  locationId?: string;

  @IsOptional()
  @IsIn([
    'INITIAL',
    'ENTRY',
    'ADJUSTMENT',
    'TRANSFER_OUT',
    'TRANSFER_IN',
    'TRANSFER_RETURN',
  ])
  type?:
    | 'INITIAL'
    | 'ENTRY'
    | 'ADJUSTMENT'
    | 'TRANSFER_OUT'
    | 'TRANSFER_IN'
    | 'TRANSFER_RETURN';

  @IsOptional()
  @IsISO8601()
  from?: string;

  @IsOptional()
  @IsISO8601()
  to?: string;
}

export class ExportInventoryDto {
  @IsIn(['stock', 'low'])
  view: 'stock' | 'low';

  @Trim()
  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsUUID()
  locationId?: string;

  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @IsOptional()
  @IsUUID()
  brandId?: string;

  @IsOptional()
  @IsIn(STOCK_FILTERS)
  stock?: (typeof STOCK_FILTERS)[number];

  @IsOptional()
  @IsIn(['OUT', 'LOW'])
  status?: 'OUT' | 'LOW';
}
