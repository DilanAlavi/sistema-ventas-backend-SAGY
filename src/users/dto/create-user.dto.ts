import { CiExtension, Role } from '@prisma/client';
import {
  IsEmail,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
} from 'class-validator';
import { Trim, TrimLower, TrimUpper } from '../../common/transforms';

export class CreateUserDto {
  @TrimLower()
  @Matches(/^[a-z0-9._-]{3,30}$/, {
    message:
      'El usuario debe tener de 3 a 30 caracteres: letras, números, punto, guion o guion bajo',
  })
  username: string;

  @IsString()
  @Length(8, 72, {
    message: 'La contraseña debe tener entre 8 y 72 caracteres',
  })
  password: string;

  @Trim()
  @IsString()
  @IsNotEmpty({ message: 'El nombre es obligatorio' })
  @MaxLength(80)
  firstName: string;

  @Trim()
  @IsString()
  @IsNotEmpty({ message: 'El primer apellido es obligatorio' })
  @MaxLength(80)
  lastName: string;

  @Trim()
  @IsOptional()
  @IsString()
  @MaxLength(80)
  secondLastName?: string | null;

  @Trim()
  @Matches(/^\d{5,10}$/, {
    message: 'El CI debe tener entre 5 y 10 dígitos',
  })
  ciNumber: string;

  @TrimUpper()
  @IsOptional()
  @Matches(/^[0-9A-Z]{1,2}$/, {
    message: 'El complemento debe tener 1 o 2 caracteres (ej: 1A)',
  })
  ciComplement?: string | null;

  @IsEnum(CiExtension, { message: 'Lugar de expedición del CI no válido' })
  ciExtension: CiExtension;

  @TrimLower()
  @IsEmail({}, { message: 'Correo electrónico no válido' })
  @MaxLength(120)
  email: string;

  @Trim()
  @Matches(/^[67]\d{7}$/, {
    message: 'El celular debe tener 8 dígitos y empezar con 6 o 7',
  })
  phone: string;

  @Trim()
  @IsString()
  @IsNotEmpty({ message: 'La dirección es obligatoria' })
  @MaxLength(250)
  address: string;

  @IsEnum(Role, { message: 'Rol no válido' })
  role: Role;

  @IsUUID('all', { message: 'Sede no válida' })
  locationId: string;
}
