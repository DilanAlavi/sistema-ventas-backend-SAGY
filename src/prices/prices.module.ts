import { Module } from '@nestjs/common';
import { ProductsModule } from '../products/products.module';
import { PricesExcelService } from './prices-excel.service';
import { PricesController } from './prices.controller';
import { PricesService } from './prices.service';

@Module({
  imports: [ProductsModule],
  controllers: [PricesController],
  providers: [PricesService, PricesExcelService],
  exports: [PricesService],
})
export class PricesModule {}
