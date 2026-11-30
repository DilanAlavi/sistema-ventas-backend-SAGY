import { Module } from '@nestjs/common';
import { BrandsController, CategoriesController } from './catalogs.controller';
import { CatalogsService } from './catalogs.service';

@Module({
  controllers: [CategoriesController, BrandsController],
  providers: [CatalogsService],
})
export class CatalogsModule {}
