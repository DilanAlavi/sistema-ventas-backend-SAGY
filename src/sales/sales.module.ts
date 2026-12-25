import { Module } from '@nestjs/common';
import { CashModule } from '../cash/cash.module';
import { PricesModule } from '../prices/prices.module';
import { CreditService } from './credit.service';
import { CustomersService } from './customers.service';
import { CustomersController, SalesController } from './sales.controller';
import { ReceivablesController } from './receivables.controller';
import { ReturnsService } from './returns.service';
import { SalesService } from './sales.service';

@Module({
  imports: [PricesModule, CashModule],
  controllers: [CustomersController, SalesController, ReceivablesController],
  providers: [CustomersService, SalesService, ReturnsService, CreditService],
})
export class SalesModule {}
