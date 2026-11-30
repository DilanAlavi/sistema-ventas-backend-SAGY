import { StockUnit } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { PaginationDto } from '../../common/dto/pagination.dto';
import { Trim, TrimUpper } from '../../common/transforms';

/** Una línea: producto + cantidad en la unidad elegida (piezas, paquetes o cajas) */
export class StockLineDto {
  @IsUUID('all', { message: 'Producto no válido' })
  productId: string;

  @Type(() => Number)
  @IsInt({ message: 'La cantidad debe ser un número entero' })
  @Min(1, { message: 'La cantidad debe ser mayor a 0' })
  @Max(1_000_000)
  quantity: number;

  @IsEnum(StockUnit, { message: 'Unidad no válida' })
  unit: StockUnit;
}

/** Añadir stock: varios productos a la vez en una sede */
export class CreateEntryDto {
  @IsUUID('all', { message: 'Selecciona la sede' })
  locationId: string;

  @IsArray()
  @ArrayMinSize(1, { message: 'Agrega al menos un producto' })
  @ArrayMaxSize(200, { message: 'Máximo 200 productos por ingreso' })
  @ValidateNested({ each: true })
  @Type(() => StockLineDto)
  items: StockLineDto[];

  @TrimUpper()
  @IsOptional()
  @IsString()
  @MaxLength(250)
  note?: string | null;
}

export class CreateTransferDto {
  @IsUUID('all', { message: 'Selecciona la sede de origen' })
  originId: string;

  @IsUUID('all', { message: 'Selecciona la sede de destino' })
  destinationId: string;

  @IsArray()
  @ArrayMinSize(1, { message: 'Agrega al menos un producto' })
  @ArrayMaxSize(200, { message: 'Máximo 200 productos por envío' })
  @ValidateNested({ each: true })
  @Type(() => StockLineDto)
  items: StockLineDto[];

  @TrimUpper()
  @IsOptional()
  @IsString()
  @MaxLength(250)
  note?: string | null;
}

export class ReceiveItemDto {
  @IsUUID()
  itemId: string;

  /** Cantidad que realmente llegó, en unidad base (piezas/unidades) */
  @Type(() => Number)
  @IsInt()
  @Min(0)
  receivedQuantity: number;
}

export class ReceiveTransferDto {
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => ReceiveItemDto)
  items: ReceiveItemDto[];

  @TrimUpper()
  @IsOptional()
  @IsString()
  @MaxLength(250)
  note?: string | null;
}

export class RejectTransferDto {
  @TrimUpper()
  @IsString()
  @IsNotEmpty({ message: 'Indica el motivo del rechazo' })
  @MaxLength(250)
  note: string;
}

export class CancelTransferDto {
  @TrimUpper()
  @IsOptional()
  @IsString()
  @MaxLength(250)
  note?: string | null;
}

export class QueryTransfersDto extends PaginationDto {
  /** incoming = por recibir/recibidos en mi sede · outgoing = enviados · all */
  @IsOptional()
  @IsIn(['incoming', 'outgoing', 'all'])
  box: 'incoming' | 'outgoing' | 'all' = 'all';

  @IsOptional()
  @IsIn(['IN_TRANSIT', 'RECEIVED', 'REJECTED', 'CANCELLED'])
  status?: 'IN_TRANSIT' | 'RECEIVED' | 'REJECTED' | 'CANCELLED';

  /** Solo Admin: ver envíos de una sede */
  @IsOptional()
  @IsUUID()
  locationId?: string;

  /** Número de envío o producto */
  @Trim()
  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsISO8601()
  from?: string;

  @IsOptional()
  @IsISO8601()
  to?: string;
}

export class PickerQueryDto {
  @IsUUID()
  locationId: string;

  @Trim()
  @IsOptional()
  @IsString()
  search?: string;
}
