import { Module } from '@nestjs/common';
import { PurchasesModule } from '../purchases/purchases.module';
import { SalesModule } from '../sales/sales.module';
import { DashboardController } from './dashboard.controller';
import { DashboardService } from './dashboard.service';

@Module({
  imports: [SalesModule, PurchasesModule],
  controllers: [DashboardController],
  providers: [DashboardService],
})
export class DashboardModule {}
