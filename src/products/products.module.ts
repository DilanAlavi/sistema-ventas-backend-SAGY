import { Module } from '@nestjs/common';
import { ProductsExcelService } from './excel/products-excel.service';
import { ProductsImportService } from './excel/products-import.service';
import { ProductsController } from './products.controller';
import { ProductsService } from './products.service';

@Module({
  controllers: [ProductsController],
  providers: [ProductsService, ProductsExcelService, ProductsImportService],
  exports: [ProductsService],
})
export class ProductsModule {}
