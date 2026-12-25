import { Module } from '@nestjs/common';
import { FilesModule } from '../files/files.module';
import { ProductsModule } from '../products/products.module';
import { InventoryController } from './inventory.controller';
import { InventoryService } from './inventory.service';
import { TransfersController } from './transfers.controller';
import { TransfersService } from './transfers.service';

@Module({
  imports: [ProductsModule, FilesModule],
  controllers: [InventoryController, TransfersController],
  providers: [InventoryService, TransfersService],
})
export class InventoryModule {}
