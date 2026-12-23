import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { PassportModule } from '@nestjs/passport';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { JwtStrategy } from './strategies/jwt.strategy';
import { MailerModule } from '../mailer/mailer.module';
import { TenantsModule } from '../tenants/tenants.module';
import { RestaurantsModule } from '../restaurants/restaurants.module';
import { BranchesModule } from '../branches/branches.module';
import { UsersModule } from '../users/users.module';
import { StaffManagementModule } from '../staff-management/staff-management.module';
import { StorageModule } from '../storage/storage.module';
import { getRequiredJwtAccessSecret } from '../../common/auth';
import { AuthRepository } from './auth.repository';

@Module({
  imports: [
    ConfigModule,
    PassportModule.register({ defaultStrategy: 'jwt' }),
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        secret: getRequiredJwtAccessSecret(configService),
        signOptions: {
          expiresIn: configService.get<string>(
            'JWT_ACCESS_EXPIRES_IN',
            '1d',
          ) as never,
        },
      }),
    }),
    MailerModule,
    TenantsModule,
    RestaurantsModule,
    BranchesModule,
    UsersModule,
    StaffManagementModule,
    StorageModule,
  ],
  controllers: [AuthController],
  providers: [AuthService, AuthRepository, JwtStrategy],
  exports: [AuthService],
})
export class AuthModule {}
