import { PartialType } from '@nestjs/mapped-types';
import { LocationType } from '@prisma/client';
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import { Trim, TrimUpper } from '../../common/transforms';

export class CreateLocationDto {
  @TrimUpper()
  @Matches(/^[A-Z0-9-]{2,15}$/, {
    message:
      'El código debe tener de 2 a 15 caracteres (letras, números o guion). Ej: SUC-C',
  })
  code: string;

  @Trim()
  @IsString()
  @IsNotEmpty({ message: 'El nombre es obligatorio' })
  @MaxLength(80)
  name: string;

  @IsEnum(LocationType, { message: 'Tipo de sede no válido' })
  type: LocationType;

  @Trim()
  @IsOptional()
  @IsString()
  @MaxLength(250)
  address?: string | null;

  @Trim()
  @IsOptional()
  @Matches(/^\d{7,8}$/, { message: 'El teléfono debe tener 7 u 8 dígitos' })
  phone?: string | null;
}

export class UpdateLocationDto extends PartialType(CreateLocationDto) {
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class QueryLocationsDto {
  @Trim()
  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsEnum(LocationType)
  type?: LocationType;

  @IsOptional()
  @IsIn(['active', 'inactive'])
  status?: 'active' | 'inactive';
}
