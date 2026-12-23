import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { BranchesModule } from '../branches/branches.module';
import { InventoryModule } from '../inventory/inventory.module';
import { MenuModule } from '../menu/menu.module';
import { RestaurantsModule } from '../restaurants/restaurants.module';
import { UsersModule } from '../users/users.module';
import { DevTestingController } from './dev-testing.controller';
import { DevTestingRepository } from './dev-testing.repository';
import { DevTestingService } from './dev-testing.service';

@Module({
  imports: [
    AuthModule,
    RestaurantsModule,
    BranchesModule,
    MenuModule,
    InventoryModule,
    UsersModule,
  ],
  controllers: [DevTestingController],
  providers: [DevTestingRepository, DevTestingService],
})
export class DevTestingModule {}
