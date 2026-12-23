import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Post,
  Query,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { ConfigService } from '@nestjs/config';
import { QueryDto } from '../../common/dto';
import { Public } from '../../common/decorators';
import { LoginDto, RegisterTenantDto } from '../auth/dto';
import { AuthService } from '../auth/auth.service';
import { ListPublicBranchesDto } from '../branches/dto';
import { BranchesService } from '../branches/branches.service';
import { RestaurantsService } from '../restaurants/restaurants.service';
import {
  DevBootstrapStoreDto,
  DevTestingLookupAccountsByEmailDto,
  DevTestingUserIdentifierDto,
} from './dto';
import { DevTestingService } from './dev-testing.service';

@ApiTags('DEV_TESTING')
@Controller('dev-testing')
@Public()
export class DevTestingController {
  constructor(
    private readonly authService: AuthService,
    private readonly restaurantsService: RestaurantsService,
    private readonly branchesService: BranchesService,
    private readonly devTestingService: DevTestingService,
    private readonly configService: ConfigService = new ConfigService(),
  ) {}

  private assertDevMode(): void {
    if (this.configService.get<string>('NODE_ENV') === 'production') {
      throw new ForbiddenException(
        'DEV_TESTING endpoints are disabled in production',
      );
    }
  }

  @Post('register-tenant')
  registerTenant(@Body() dto: RegisterTenantDto) {
    this.assertDevMode();
    return this.authService.registerTenant(dto);
  }

  @Post('login')
  login(@Body() dto: LoginDto) {
    this.assertDevMode();
    return this.authService.login(dto);
  }

  @Get('restaurants')
  listPublicRestaurants(
    @Query('tenantId') tenantId: string,
    @Query() query: QueryDto,
  ) {
    this.assertDevMode();
    return this.restaurantsService.listPublic(tenantId, query);
  }

  @Get('branches')
  listPublicBranches(@Query() query: ListPublicBranchesDto) {
    this.assertDevMode();
    return this.branchesService.listPublic(query);
  }

  @Post('bootstrap-store')
  bootstrapStore(@Body() dto: DevBootstrapStoreDto) {
    this.assertDevMode();
    return this.devTestingService.bootstrapStore(dto);
  }

  @Post('users/approve')
  approveUser(@Body() dto: DevTestingUserIdentifierDto) {
    this.assertDevMode();
    return this.devTestingService.approveUser(dto);
  }

  @Post('users/delete')
  deleteUser(@Body() dto: DevTestingUserIdentifierDto) {
    this.assertDevMode();
    return this.devTestingService.deleteUser(dto);
  }

  @Get('accounts/by-email')
  lookupAccountsByEmail(@Query() query: DevTestingLookupAccountsByEmailDto) {
    this.assertDevMode();
    return this.devTestingService.lookupAccountsByEmail(query.email);
  }
}
