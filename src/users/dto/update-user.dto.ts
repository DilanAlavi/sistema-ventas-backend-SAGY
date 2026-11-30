import { PartialType } from '@nestjs/mapped-types';
import { IsBoolean } from 'class-validator';
import { CreateUserDto } from './create-user.dto';

/**
 * Todos los campos son opcionales.
 * Si se envía `password`, se resetea la contraseña del usuario.
 */
export class UpdateUserDto extends PartialType(CreateUserDto) {}

export class UpdateUserStatusDto {
  @IsBoolean()
  isActive: boolean;
}
