import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AuditModule } from './audit/audit.module';
import { AuthModule } from './auth/auth.module';
import { CashModule } from './cash/cash.module';
import { CatalogsModule } from './catalogs/catalogs.module';
import { CompanyModule } from './company/company.module';
import { ProductsModule } from './products/products.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { HealthController } from './health.controller';
import { FilesModule } from './files/files.module';
import { InventoryModule } from './inventory/inventory.module';
import { LocationsModule } from './locations/locations.module';
import { PricesModule } from './prices/prices.module';
import { PurchasesModule } from './purchases/purchases.module';
import { QuotesModule } from './quotes/quotes.module';
import { ReportsModule } from './reports/reports.module';
import { SalesModule } from './sales/sales.module';
import { SettingsModule } from './settings/settings.module';
import { PrismaModule } from './prisma/prisma.module';
import { UsersModule } from './users/users.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    PrismaModule,
    AuditModule,
    AuthModule,
    UsersModule,
    LocationsModule,
    CompanyModule,
    CatalogsModule,
    ProductsModule,
    InventoryModule,
    PricesModule,
    SettingsModule,
    CashModule,
    SalesModule,
    QuotesModule,
    ReportsModule,
    PurchasesModule,
    DashboardModule,
    FilesModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
