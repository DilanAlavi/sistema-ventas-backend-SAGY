import { Type } from 'class-transformer';
import {
  IsInt,
  IsISO8601,
  IsOptional,
  IsUUID,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { PaginationDto } from '../../common/dto/pagination.dto';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Sin fechas: toda la historia del cliente */
export class CustomerHistoryDto extends PaginationDto {
  /** Primer día (YYYY-MM-DD, hora de Bolivia) */
  @IsOptional()
  @Matches(DAY, { message: 'Fecha inicial no válida (AAAA-MM-DD)' })
  @IsISO8601({ strict: true }, { message: 'La fecha inicial no existe' })
  from?: string;

  /** Último día, incluido */
  @IsOptional()
  @Matches(DAY, { message: 'Fecha final no válida (AAAA-MM-DD)' })
  @IsISO8601({ strict: true }, { message: 'La fecha final no existe' })
  to?: string;

  @IsOptional()
  @IsUUID()
  locationId?: string;
}

export class ExportCustomerHistoryDto extends CustomerHistoryDto {
  /** Días sin llevar un producto para marcarlo como "dejó de comprar" */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3650)
  stoppedDays: number = 30;
}
