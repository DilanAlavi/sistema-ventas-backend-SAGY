import {
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import { Trim } from '../common/transforms';

/** ~500 KB de imagen en base64 */
const MAX_LOGO_LENGTH = 700_000;

export class UpdateCompanyDto {
  @Trim()
  @IsString()
  @IsNotEmpty({ message: 'El nombre de la empresa es obligatorio' })
  @MaxLength(120)
  name: string;

  @Trim()
  @IsOptional()
  @IsString()
  @MaxLength(250)
  address?: string | null;

  @Trim()
  @IsOptional()
  @Matches(/^\d{7,8}$/, { message: 'El teléfono debe tener 7 u 8 dígitos' })
  phone?: string | null;

  /** Imagen como data URL: data:image/png;base64,... */
  @IsOptional()
  @Matches(/^data:image\/(png|jpeg|webp|svg\+xml);base64,/, {
    message: 'El logo debe ser una imagen PNG, JPG, WEBP o SVG',
  })
  @MaxLength(MAX_LOGO_LENGTH, { message: 'El logo no debe superar los 500 KB' })
  logo?: string | null;
}
