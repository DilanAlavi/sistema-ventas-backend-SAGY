import { PartialType } from '@nestjs/mapped-types';
import { BaseUnit } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { PaginationDto } from '../../common/dto/pagination.dto';
import { Trim, TrimUpper } from '../../common/transforms';

/** Código de producto: letras, números, espacio y . _ / - (MAYÚSCULAS) */
export const PRODUCT_CODE_REGEX =
  /^[A-Z0-9Ñ](?:[A-Z0-9Ñ ._/-]{0,38}[A-Z0-9Ñ])?$/;
export const PRODUCT_CODE_MESSAGE =
  'El código debe tener de 1 a 40 caracteres: letras, números, espacio, punto, guion o /';

const toUpperList = ({ value }: { value: unknown }) => {
  if (!Array.isArray(value)) return value;
  return value
    .filter((v): v is string => typeof v === 'string')
    .map((v) => v.trim().replace(/\s+/g, ' ').toUpperCase())
    .filter(Boolean);
};

const qty = () =>
  Transform(({ value }: { value: unknown }) =>
    value === '' || value === undefined ? null : value,
  );

export class CreateProductDto {
  @TrimUpper()
  @Matches(PRODUCT_CODE_REGEX, { message: PRODUCT_CODE_MESSAGE })
  code: string;

  @TrimUpper()
  @IsString()
  @IsNotEmpty({ message: 'El nombre es obligatorio' })
  @MaxLength(150)
  name: string;

  @IsOptional()
  @Transform(toUpperList)
  @IsArray()
  @ArrayMaxSize(15, { message: 'Máximo 15 nombres alternativos' })
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  alternativeNames?: string[];

  @TrimUpper()
  @IsString()
  @IsNotEmpty({ message: 'La marca es obligatoria' })
  @MaxLength(80)
  brandName: string;

  @IsUUID('all', { message: 'Selecciona una categoría' })
  categoryId: string;

  @IsEnum(BaseUnit, { message: 'La unidad base debe ser PIEZA o UNIDAD' })
  baseUnit: BaseUnit;

  @qty()
  @IsOptional()
  @IsInt({ message: 'Unidades por paquete debe ser un número entero' })
  @Min(1)
  @Max(1_000_000)
  unitsPerPackage?: number | null;

  @qty()
  @IsOptional()
  @IsInt({ message: 'Paquetes por caja debe ser un número entero' })
  @Min(1)
  @Max(1_000_000)
  packagesPerBox?: number | null;

  @qty()
  @IsOptional()
  @IsInt({ message: 'Unidades por caja debe ser un número entero' })
  @Min(1)
  @Max(1_000_000)
  unitsPerBox?: number | null;
}

export class UpdateProductDto extends PartialType(CreateProductDto) {}

export class UpdateProductStatusDto {
  @IsBoolean()
  isActive: boolean;
}

export const PACKAGING_FILTERS = [
  'BOX_PACKAGE',
  'BOX',
  'PACKAGE',
  'NONE',
] as const;
export type PackagingFilter = (typeof PACKAGING_FILTERS)[number];

export class QueryProductsDto extends PaginationDto {
  /** Busca por código, nombre, nombres alternativos, marca o código de barras */
  @Trim()
  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsUUID()
  brandId?: string;

  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @IsOptional()
  @IsIn(['active', 'inactive'])
  status?: 'active' | 'inactive';

  @IsOptional()
  @IsIn(PACKAGING_FILTERS)
  packaging?: PackagingFilter;

  @IsOptional()
  @IsIn(['code', 'name', 'createdAt'])
  sortBy: 'code' | 'name' | 'createdAt' = 'code';

  @IsOptional()
  @IsIn(['asc', 'desc'])
  sortDir: 'asc' | 'desc' = 'asc';
}

export class ExportProductsDto {
  @Trim()
  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsUUID()
  brandId?: string;

  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @IsOptional()
  @IsIn(['active', 'inactive'])
  status?: 'active' | 'inactive';

  @IsOptional()
  @IsIn(PACKAGING_FILTERS)
  packaging?: PackagingFilter;

  // Permite reutilizar los filtros de la tabla aunque traigan paginación
  @IsOptional()
  @Type(() => Number)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  pageSize?: number;

  @IsOptional()
  @IsString()
  sortBy?: string;

  @IsOptional()
  @IsString()
  sortDir?: string;
}
