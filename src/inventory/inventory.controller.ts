import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Res,
  StreamableFile,
} from '@nestjs/common';
import type { Response } from 'express';
import { AuditAction } from '../audit/audit-actions';
import { AuditService } from '../audit/audit.service';
import {
  CurrentUser,
  ReqContext,
} from '../common/decorators/current-user.decorator';
import type { AuthUser, RequestContext } from '../common/types/auth-user';
import {
  ADJUSTMENT_REASONS,
  CreateMovementDto,
  ExportInventoryDto,
  QueryLowStockDto,
  QueryMovementsDto,
  QueryStockDto,
  SetMinimumDto,
} from './dto/inventory.dto';
import { buildInventoryExcel, type ExportRow } from './inventory-excel';
import { InventoryService } from './inventory.service';
import { TransfersService } from './transfers.service';

/**
 * Inventario. Todos los roles pueden consultar (los que no son Admin, solo su sede).
 * Cargar stock y definir mínimos: Admin (cualquier sede) y Admin Sucursal (su sede);
 * esa regla se valida en el servicio según la sede.
 */
@Controller('inventory')
export class InventoryController {
  constructor(
    private readonly inventory: InventoryService,
    private readonly transfers: TransfersService,
    private readonly audit: AuditService,
  ) {}

  @Get('locations')
  locations(@CurrentUser() user: AuthUser) {
    return this.inventory.locations(user);
  }

  @Get('adjustment-reasons')
  reasons() {
    return ADJUSTMENT_REASONS;
  }

  @Get('stock')
  stock(@CurrentUser() user: AuthUser, @Query() q: QueryStockDto) {
    return this.inventory.stock(user, q);
  }

  @Get('products/:id')
  productDetail(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.inventory.productDetail(user, id);
  }

  @Get('low-stock')
  lowStock(@CurrentUser() user: AuthUser, @Query() q: QueryLowStockDto) {
    return this.inventory.lowStock(user, q);
  }

  /** Campanita de notificaciones */
  @Get('alerts')
  async alerts(@CurrentUser() user: AuthUser) {
    const [stock, incomingTransfers] = await Promise.all([
      this.inventory.alerts(user),
      this.transfers.incomingCount(user),
    ]);
    return { ...stock, incomingTransfers };
  }

  @Get('movements')
  movements(@CurrentUser() user: AuthUser, @Query() q: QueryMovementsDto) {
    return this.inventory.movements(user, q);
  }

  @Post('movements')
  createMovement(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateMovementDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.inventory.createMovement(user, dto, ctx);
  }

  @Put('minimum')
  setMinimum(
    @CurrentUser() user: AuthUser,
    @Body() dto: SetMinimumDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.inventory.setMinimum(user, dto, ctx);
  }

  @Get('export')
  async export(
    @CurrentUser() user: AuthUser,
    @Query() q: ExportInventoryDto,
    @ReqContext() ctx: RequestContext,
    @Res({ passthrough: true }) res: Response,
  ) {
    let rows: ExportRow[];
    if (q.view === 'low') {
      rows = await this.inventory.lowRowsForExport(user, q);
    } else {
      // Existencias: una fila por producto y sede (incluye las que están en 0)
      const locationId = this.inventory.scopeLocationId(user, q.locationId);
      const locations = (await this.inventory.locations(user)).filter(
        (l) => !locationId || l.id === locationId,
      );
      const { data } = await this.inventory.stock(user, {
        ...q,
        page: 1,
        pageSize: 100_000,
      });
      rows = data.flatMap((p) =>
        locations.map((location) => {
          const level = p.stockLevels.find((s) => s.locationId === location.id);
          return {
            product: p,
            location,
            quantity: level?.quantity ?? 0,
            minQty: level?.minQty ?? null,
            minUnit: level?.minUnit ?? null,
            minBase: level?.minBase ?? null,
          };
        }),
      );
    }

    const buffer = await buildInventoryExcel(
      rows,
      q.view === 'low' ? 'BAJO STOCK' : 'EXISTENCIAS',
    );
    await this.audit.logFor(user, ctx, {
      action: AuditAction.INVENTORY_EXPORTED,
      entity: 'Inventory',
      details: { view: q.view, rows: rows.length },
    });

    const date = new Date().toISOString().slice(0, 10);
    const name = q.view === 'low' ? 'bajo-stock' : 'existencias';
    res.set({
      'Content-Type':
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${name}-${date}.xlsx"`,
      'Access-Control-Expose-Headers': 'Content-Disposition',
    });
    return new StreamableFile(buffer);
  }
}
