import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { FileKind } from '@prisma/client';
import { IsIn, IsUUID } from 'class-validator';
import {
  CurrentUser,
  ReqContext,
} from '../common/decorators/current-user.decorator';
import type { AuthUser, RequestContext } from '../common/types/auth-user';
import { PDF_MAX } from './file-type';
import { FilesService } from './files.service';

class FileOwnerDto {
  @IsIn(Object.values(FileKind), { message: 'Tipo de archivo no válido' })
  kind: FileKind;

  /** Producto, compra o pago al que pertenece */
  @IsUUID()
  ownerId: string;
}

/** Fotos y documentos. Los permisos dependen de a qué pertenece cada archivo */
@Controller('files')
export class FilesController {
  constructor(private readonly files: FilesService) {}

  @Get()
  list(@CurrentUser() user: AuthUser, @Query() q: FileOwnerDto) {
    return this.files.list(user, q.kind, q.ownerId);
  }

  @Post()
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: 'file', maxCount: 1 },
        { name: 'thumb', maxCount: 1 },
      ],
      { limits: { fileSize: PDF_MAX + 1024 } },
    ),
  )
  upload(
    @CurrentUser() user: AuthUser,
    @Body() dto: FileOwnerDto,
    @UploadedFiles()
    files: { file?: Express.Multer.File[]; thumb?: Express.Multer.File[] },
    @ReqContext() ctx: RequestContext,
  ) {
    return this.files.upload(
      user,
      dto.kind,
      dto.ownerId,
      files?.file?.[0],
      files?.thumb?.[0],
      ctx,
    );
  }

  /** Foto principal del producto */
  @Patch(':id/main')
  setMain(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.files.setMain(user, id);
  }

  @Delete(':id')
  remove(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.files.remove(user, id, ctx);
  }
}
