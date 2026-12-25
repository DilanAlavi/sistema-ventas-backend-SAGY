import { Module } from '@nestjs/common';
import { FilesModule } from '../files/files.module';
import { PurchaseDebtsService } from './purchase-debts.service';
import {
  PurchasesController,
  SupplierPaymentsController,
  SuppliersController,
} from './purchases.controller';
import { PurchasesService } from './purchases.service';
import { SupplierPaymentsService } from './supplier-payments.service';
import { SuppliersService } from './suppliers.service';

@Module({
  imports: [FilesModule],
  controllers: [
    SuppliersController,
    PurchasesController,
    SupplierPaymentsController,
  ],
  providers: [
    PurchaseDebtsService,
    SuppliersService,
    PurchasesService,
    SupplierPaymentsService,
  ],
  exports: [PurchaseDebtsService],
})
export class PurchasesModule {}
