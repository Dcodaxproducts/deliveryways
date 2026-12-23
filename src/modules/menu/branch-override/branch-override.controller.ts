import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  CurrentUser,
  PosPrinterAccess,
  Roles,
} from '../../../common/decorators';
import { AuthUserContext } from '../../../common/decorators';
import { RolesEnum } from '../../../common/enums';
import {
  JwtAuthGuard,
  RolesGuard,
  TenantAccessGuard,
} from '../../../common/guards';
import {
  GetBranchMenuItemPricesDto,
  ReplaceBranchMenuItemPricesDto,
  UpsertBranchCategoryOverrideDto,
  UpsertBranchMenuItemOverrideDto,
} from './dto';
import { BranchOverrideService } from './branch-override.service';

@ApiTags('Branch Overrides')
@Controller('menu/branch-overrides')
export class BranchOverrideController {
  constructor(private readonly branchOverrideService: BranchOverrideService) {}

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard, TenantAccessGuard)
  @Roles(
    RolesEnum.SUPER_ADMIN,
    RolesEnum.BUSINESS_ADMIN,
    RolesEnum.BRANCH_ADMIN,
    RolesEnum.STAFF,
  )
  @Get('items/:menuItemId/prices')
  @PosPrinterAccess()
  getItemPrices(
    @CurrentUser() user: AuthUserContext,
    @Param('menuItemId') menuItemId: string,
    @Query() query: GetBranchMenuItemPricesDto,
  ) {
    return this.branchOverrideService.getItemPrices(user, menuItemId, query);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard, TenantAccessGuard)
  @Roles(
    RolesEnum.SUPER_ADMIN,
    RolesEnum.BUSINESS_ADMIN,
    RolesEnum.BRANCH_ADMIN,
    RolesEnum.STAFF,
  )
  @Put('items/:menuItemId/prices')
  @PosPrinterAccess()
  replaceItemPrices(
    @CurrentUser() user: AuthUserContext,
    @Param('menuItemId') menuItemId: string,
    @Body() dto: ReplaceBranchMenuItemPricesDto,
  ) {
    return this.branchOverrideService.replaceItemPrices(user, menuItemId, dto);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard, TenantAccessGuard)
  @Roles(
    RolesEnum.SUPER_ADMIN,
    RolesEnum.BUSINESS_ADMIN,
    RolesEnum.BRANCH_ADMIN,
    RolesEnum.STAFF,
  )
  @Post('items')
  upsertItemOverride(
    @CurrentUser() user: AuthUserContext,
    @Body() dto: UpsertBranchMenuItemOverrideDto,
  ) {
    return this.branchOverrideService.upsertItemOverride(user, dto);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard, TenantAccessGuard)
  @Roles(
    RolesEnum.SUPER_ADMIN,
    RolesEnum.BUSINESS_ADMIN,
    RolesEnum.BRANCH_ADMIN,
    RolesEnum.STAFF,
  )
  @Post('categories')
  upsertCategoryOverride(
    @CurrentUser() user: AuthUserContext,
    @Body() dto: UpsertBranchCategoryOverrideDto,
  ) {
    return this.branchOverrideService.upsertCategoryOverride(user, dto);
  }
}
