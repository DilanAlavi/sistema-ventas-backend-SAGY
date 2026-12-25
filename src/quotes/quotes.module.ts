import { Module } from '@nestjs/common';
import { FilesModule } from '../files/files.module';
import { SalesModule } from '../sales/sales.module';
import { QuotesController } from './quotes.controller';
import { QuotesService } from './quotes.service';

@Module({
  imports: [SalesModule, FilesModule],
  controllers: [QuotesController],
  providers: [QuotesService],
})
export class QuotesModule {}
