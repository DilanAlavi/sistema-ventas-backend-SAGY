import { Module } from '@nestjs/common';
import { ProductsModule } from '../products/products.module';
import { PricesExcelService } from './prices-excel.service';
import { PricesController } from './prices.controller';
import { PricesService } from './prices.service';
import { PlusController } from './plus.controller';
import { PlusService } from './plus.service';

@Module({
  imports: [ProductsModule],
  // PlusController antes: su ruta prices/plus no debe caer en prices/:algo
  controllers: [PlusController, PricesController],
  providers: [PricesService, PricesExcelService, PlusService],
  exports: [PricesService, PlusService],
})
export class PricesModule {}
