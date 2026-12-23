import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { UsersModule } from '../users/users.module';
import { SystemHealthModule } from '../system-health/system-health.module';
import { MailerModule } from '../mailer/mailer.module';
import { StorageModule } from '../storage/storage.module';
import { CouponsModule } from '../coupons/coupons.module';
import { DeliverymenModule } from '../deliverymen/deliverymen.module';
import { MenuModule } from '../menu/menu.module';
import { GlobalSettingsModule } from '../global-settings/global-settings.module';
import { InvoicesModule } from '../invoices/invoices.module';
import { PaymentsModule } from '../payments/payments.module';
import { PackagePlansModule } from '../package-plans/package-plans.module';
import { AdminDealsController } from './admin-deals.controller';
import { AdminPromotionsController } from './admin-promotions.controller';
import { AdminPromotionsRepository } from './admin-promotions.repository';
import { AdminPromotionsService } from './admin-promotions.service';
import { AdminReportsController } from './admin-reports.controller';
import { AdminReportsRepository } from './admin-reports.repository';
import { AdminReportsService } from './admin-reports.service';
import { AdminPrintingController } from './admin-printing.controller';
import { AdminPrintingRepository } from './admin-printing.repository';
import { AdminPrintingService } from './admin-printing.service';
import { QzSigningService } from './qz-signing.service';
import { AdminDashboardController } from './admin-dashboard.controller';
import { AdminDashboardRepository } from './admin-dashboard.repository';
import { AdminDashboardService } from './admin-dashboard.service';
import { AdminUsersController } from './admin-users.controller';
import { AdminUsersService } from './admin-users.service';
import { AdminUsersRepository } from './admin-users.repository';
import { AdminImportSamplesController } from './admin-import-samples.controller';
import { AdminImportSamplesService } from './admin-import-samples.service';
import { AdminImportsController } from './admin-imports.controller';
import { AdminImportsService } from './admin-imports.service';

@Module({
  imports: [
    UsersModule,
    DatabaseModule,
    SystemHealthModule,
    MailerModule,
    StorageModule,
    CouponsModule,
    DeliverymenModule,
    MenuModule,
    GlobalSettingsModule,
    InvoicesModule,
    PaymentsModule,
    PackagePlansModule,
  ],
  controllers: [
    AdminUsersController,
    AdminDashboardController,
    AdminReportsController,
    AdminDealsController,
    AdminPromotionsController,
    AdminPrintingController,
    AdminImportSamplesController,
    AdminImportsController,
  ],
  providers: [
    AdminUsersService,
    AdminUsersRepository,
    AdminDashboardService,
    AdminDashboardRepository,
    AdminReportsService,
    AdminReportsRepository,
    AdminPromotionsService,
    AdminPromotionsRepository,
    AdminPrintingService,
    QzSigningService,
    AdminPrintingRepository,
    AdminImportSamplesService,
    AdminImportsService,
  ],
})
export class AdminModule {}
