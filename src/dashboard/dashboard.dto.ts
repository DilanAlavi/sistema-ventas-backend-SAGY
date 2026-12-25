import { IsOptional, IsUUID } from 'class-validator';

export class QueryDashboardDto {
  /** Solo el Admin elige sucursal; los demás ven siempre la suya */
  @IsOptional()
  @IsUUID()
  locationId?: string;
}
