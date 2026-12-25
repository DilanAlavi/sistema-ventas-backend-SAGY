import { Module } from '@nestjs/common';
import { CashModule } from '../cash/cash.module';
import { FilesModule } from '../files/files.module';
import { PricesModule } from '../prices/prices.module';
import { CreditService } from './credit.service';
import { CustomerHistoryService } from './customer-history.service';
import { CustomersService } from './customers.service';
import { CustomersController, SalesController } from './sales.controller';
import { ReceivablesController } from './receivables.controller';
import { ReturnsService } from './returns.service';
import { SalePricingService } from './sale-pricing.service';
import { SalesService } from './sales.service';

@Module({
  imports: [PricesModule, CashModule, FilesModule],
  controllers: [CustomersController, SalesController, ReceivablesController],
  providers: [
    CustomersService,
    CustomerHistoryService,
    SalesService,
    SalePricingService,
    ReturnsService,
    CreditService,
  ],
  exports: [SalePricingService, CreditService],
})
export class SalesModule {}
