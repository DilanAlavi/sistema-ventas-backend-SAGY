import {
  IsIn,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { GENERAL } from './sale-lines';

export const REPORT_SECTIONS = [
  'all',
  'summary',
  'days',
  'locations',
  'sellers',
  'products',
  'types',
] as const;
export type ReportSection = (typeof REPORT_SECTIONS)[number];

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export class QueryReportDto {
  /** Primer día (YYYY-MM-DD, hora de Bolivia) */
  @Matches(DAY, { message: 'Indica la fecha inicial (AAAA-MM-DD)' })
  @IsISO8601({ strict: true }, { message: 'La fecha inicial no existe' })
  from: string;

  /** Último día, incluido */
  @Matches(DAY, { message: 'Indica la fecha final (AAAA-MM-DD)' })
  @IsISO8601({ strict: true }, { message: 'La fecha final no existe' })
  to: string;

  @IsOptional()
  @IsUUID()
  locationId?: string;

  @IsOptional()
  @IsUUID()
  sellerId?: string;
}

export class ExportReportDto extends QueryReportDto {
  @IsIn(['xlsx', 'pdf'])
  format: 'xlsx' | 'pdf';

  @IsOptional()
  @IsIn(REPORT_SECTIONS)
  section: ReportSection = 'all';
}

/** Por qué se ordena: piezas, monto en Bs o número de ventas */
export const PRODUCT_SORTS = ['units', 'net', 'sales'] as const;
export type ProductSort = (typeof PRODUCT_SORTS)[number];

export const PRODUCT_VIEWS = [
  'general',
  'locations',
  'customer',
  'customer-locations',
  'unsold',
] as const;
export type ProductView = (typeof PRODUCT_VIEWS)[number];

export class QueryProductsDto extends QueryReportDto {
  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @IsOptional()
  @IsUUID()
  brandId?: string;

  /** Tipo de cliente al comprar, o PLUS */
  @IsOptional()
  @IsString()
  @MaxLength(60)
  type?: string;

  /** Un cliente, o `general` (ventas sin cliente registrado) */
  @ValidateIf(
    (q: QueryProductsDto) =>
      q.customerId !== undefined && q.customerId !== GENERAL,
  )
  @IsUUID()
  customerId?: string;
}

export class ExportProductsDto extends QueryProductsDto {
  @IsIn(['xlsx', 'pdf'])
  format: 'xlsx' | 'pdf';

  @IsOptional()
  @IsIn(PRODUCT_VIEWS)
  view: ProductView = 'general';

  @IsOptional()
  @IsIn(PRODUCT_SORTS)
  sort: ProductSort = 'units';

  @IsOptional()
  @IsString()
  @MaxLength(80)
  search?: string;
}
