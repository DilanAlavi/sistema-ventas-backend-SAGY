import { Module } from '@nestjs/common';
import { FilesModule } from '../files/files.module';
import { ProductsExcelService } from './excel/products-excel.service';
import { ProductsImportService } from './excel/products-import.service';
import { ProductsController } from './products.controller';
import { ProductsService } from './products.service';

@Module({
  imports: [FilesModule],
  controllers: [ProductsController],
  providers: [ProductsService, ProductsExcelService, ProductsImportService],
  exports: [ProductsService],
})
export class ProductsModule {}
