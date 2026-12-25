import { Module } from '@nestjs/common';
import { ProductReportsService } from './product-reports.service';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';

@Module({
  controllers: [ReportsController],
  providers: [ReportsService, ProductReportsService],
})
export class ReportsModule {}
