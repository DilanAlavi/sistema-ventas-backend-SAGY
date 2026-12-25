import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import {
  CurrentUser,
  ReqContext,
} from '../common/decorators/current-user.decorator';
import type { AuthUser, RequestContext } from '../common/types/auth-user';
import {
  CancelTransferDto,
  CreateEntryDto,
  CreateTransferDto,
  PickerQueryDto,
  QueryTransfersDto,
  ReceiveTransferDto,
  RejectTransferDto,
} from './dto/transfer.dto';
import { FilesService } from '../files/files.service';
import { TransfersService } from './transfers.service';

/**
 * Añadir stock y envíos entre sedes.
 * Los permisos dependen de la sede, por eso se validan en el servicio:
 *  - Añadir stock: Admin (cualquier sede) y Admin Sucursal (la suya).
 *  - Enviar / recibir: cualquier usuario en su sede; Admin en todas;
 *    Admin Sucursal también puede traer de un almacén a su sucursal.
 */
@Controller('inventory')
export class TransfersController {
  constructor(
    private readonly transfers: TransfersService,
    private readonly files: FilesService,
  ) {}

  /** Todas las sedes activas (para elegir destino u origen de un envío) */
  @Get('transfers/locations')
  locations() {
    return this.transfers.allLocations();
  }

  @Get('picker')
  async picker(@CurrentUser() user: AuthUser, @Query() q: PickerQueryDto) {
    return this.files.withImages(await this.transfers.picker(user, q));
  }

  @Post('entries')
  addEntries(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateEntryDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.transfers.addEntries(user, dto, ctx);
  }

  @Get('transfers')
  findAll(@CurrentUser() user: AuthUser, @Query() q: QueryTransfersDto) {
    return this.transfers.findAll(user, q);
  }

  @Get('transfers/:id')
  findOne(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.transfers.findOne(user, id);
  }

  @Post('transfers')
  create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateTransferDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.transfers.create(user, dto, ctx);
  }

  @Post('transfers/:id/receive')
  receive(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReceiveTransferDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.transfers.receive(user, id, dto, ctx);
  }

  @Post('transfers/:id/reject')
  reject(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RejectTransferDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.transfers.reject(user, id, dto, ctx);
  }

  @Post('transfers/:id/cancel')
  cancel(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CancelTransferDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.transfers.cancel(user, id, dto, ctx);
  }
}
