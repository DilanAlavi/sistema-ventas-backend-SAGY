import { Module } from '@nestjs/common';
import { CashModule } from '../cash/cash.module';
import { PricesModule } from '../prices/prices.module';
import { CustomersService } from './customers.service';
import { CustomersController, SalesController } from './sales.controller';
import { ReturnsService } from './returns.service';
import { SalesService } from './sales.service';

@Module({
  imports: [PricesModule, CashModule],
  controllers: [CustomersController, SalesController],
  providers: [CustomersService, SalesService, ReturnsService],
})
export class SalesModule {}
