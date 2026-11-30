import { Role } from '@prisma/client';
import { IsEnum, IsIn, IsOptional, IsString, IsUUID } from 'class-validator';
import { PaginationDto } from '../../common/dto/pagination.dto';
import { Trim } from '../../common/transforms';

export class QueryUsersDto extends PaginationDto {
  /** Busca por nombre, apellidos, usuario, correo o CI */
  @Trim()
  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsEnum(Role)
  role?: Role;

  @IsOptional()
  @IsUUID()
  locationId?: string;

  @IsOptional()
  @IsIn(['active', 'inactive'])
  status?: 'active' | 'inactive';

  @IsOptional()
  @IsIn(['name', 'username', 'createdAt', 'lastLoginAt'])
  sortBy: 'name' | 'username' | 'createdAt' | 'lastLoginAt' = 'name';

  @IsOptional()
  @IsIn(['asc', 'desc'])
  sortDir: 'asc' | 'desc' = 'asc';
}
