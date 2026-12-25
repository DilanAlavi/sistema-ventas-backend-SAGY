import { IsIn, IsISO8601, IsOptional, IsUUID, Matches } from 'class-validator';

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
