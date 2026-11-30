import { IsIn, IsISO8601, IsOptional, IsString, IsUUID } from 'class-validator';
import { PaginationDto } from '../../common/dto/pagination.dto';

class AuditFiltersDto extends PaginationDto {
  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsUUID()
  userId?: string;

  @IsOptional()
  @IsUUID()
  locationId?: string;

  /** Fecha/hora ISO, ej: 2026-11-30T00:00:00-04:00 */
  @IsOptional()
  @IsISO8601()
  from?: string;

  @IsOptional()
  @IsISO8601()
  to?: string;
}

export class QueryAuditLogsDto extends AuditFiltersDto {
  @IsOptional()
  @IsString()
  action?: string;
}

export class QuerySessionsDto extends AuditFiltersDto {
  @IsOptional()
  @IsIn(['open', 'closed'])
  status?: 'open' | 'closed';
}
