import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  AuthUserContext,
  CurrentUser,
  PosPrinterAccess,
  Roles,
} from '../../common/decorators';
import { RolesEnum } from '../../common/enums';
import {
  JwtAuthGuard,
  RolesGuard,
  TenantAccessGuard as TenantGuard,
} from '../../common/guards';
import {
  AcceptOrdersBatchDto,
  CancelOrderDto,
  CreateOrderDto,
  ListOrdersDto,
  QuoteOrderDto,
  SubmitOrderReviewDto,
  UpdateOrderStatusDto,
} from './dto';
import { OrdersService } from './orders.service';

@ApiTags('Orders')
@Controller('orders')
export class OrdersController {
  constructor(private readonly ordersService: OrdersService) {}

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard, TenantGuard)
  @Roles(
    RolesEnum.SUPER_ADMIN,
    RolesEnum.BUSINESS_ADMIN,
    RolesEnum.BRANCH_ADMIN,
    RolesEnum.CUSTOMER,
  )
  @Post('quote')
  quote(@CurrentUser() user: AuthUserContext, @Body() dto: QuoteOrderDto) {
    return this.ordersService.quote(user, dto);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard, TenantGuard)
  @Roles(
    RolesEnum.SUPER_ADMIN,
    RolesEnum.BUSINESS_ADMIN,
    RolesEnum.BRANCH_ADMIN,
    RolesEnum.CUSTOMER,
  )
  @Post()
  create(@CurrentUser() user: AuthUserContext, @Body() dto: CreateOrderDto) {
    return this.ordersService.create(user, dto);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard, TenantGuard)
  @Roles(
    RolesEnum.SUPER_ADMIN,
    RolesEnum.BUSINESS_ADMIN,
    RolesEnum.BRANCH_ADMIN,
    RolesEnum.CUSTOMER,
    RolesEnum.DELIVERYMAN,
    RolesEnum.STAFF,
  )
  @Get()
  @PosPrinterAccess()
  list(@CurrentUser() user: AuthUserContext, @Query() query: ListOrdersDto) {
    return this.ordersService.list(user, query);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard, TenantGuard)
  @Roles(
    RolesEnum.SUPER_ADMIN,
    RolesEnum.BUSINESS_ADMIN,
    RolesEnum.BRANCH_ADMIN,
    RolesEnum.CUSTOMER,
    RolesEnum.DELIVERYMAN,
    RolesEnum.STAFF,
  )
  @Get(':id')
  @PosPrinterAccess()
  details(@CurrentUser() user: AuthUserContext, @Param('id') id: string) {
    return this.ordersService.details(user, id);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard, TenantGuard)
  @Roles(RolesEnum.CUSTOMER)
  @Post(':id/review')
  @ApiOperation({ summary: 'Submit a review for a completed order' })
  submitReview(
    @CurrentUser() user: AuthUserContext,
    @Param('id') id: string,
    @Body() dto: SubmitOrderReviewDto,
  ) {
    return this.ordersService.submitReview(user, id, dto);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard, TenantGuard)
  @Roles(
    RolesEnum.SUPER_ADMIN,
    RolesEnum.BUSINESS_ADMIN,
    RolesEnum.BRANCH_ADMIN,
    RolesEnum.CUSTOMER,
    RolesEnum.DELIVERYMAN,
  )
  @Get(':id/tracking')
  @ApiOperation({ summary: 'Fetch live tracking snapshot for an order' })
  tracking(@CurrentUser() user: AuthUserContext, @Param('id') id: string) {
    return this.ordersService.tracking(user, id);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard, TenantGuard)
  @Roles(
    RolesEnum.SUPER_ADMIN,
    RolesEnum.BUSINESS_ADMIN,
    RolesEnum.BRANCH_ADMIN,
    RolesEnum.STAFF,
  )
  @Patch('status/batch')
  @PosPrinterAccess()
  @ApiOperation({ summary: 'Atomically accept one or more placed orders' })
  acceptBatch(
    @CurrentUser() user: AuthUserContext,
    @Body() dto: AcceptOrdersBatchDto,
  ) {
    return this.ordersService.acceptBatch(user, dto);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard, TenantGuard)
  @Roles(
    RolesEnum.SUPER_ADMIN,
    RolesEnum.BUSINESS_ADMIN,
    RolesEnum.BRANCH_ADMIN,
    RolesEnum.DELIVERYMAN,
    RolesEnum.STAFF,
  )
  @Patch(':id/status')
  @PosPrinterAccess()
  updateStatus(
    @CurrentUser() user: AuthUserContext,
    @Param('id') id: string,
    @Body() dto: UpdateOrderStatusDto,
  ) {
    return this.ordersService.updateStatus(user, id, dto);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard, TenantGuard)
  @Roles(
    RolesEnum.SUPER_ADMIN,
    RolesEnum.BUSINESS_ADMIN,
    RolesEnum.BRANCH_ADMIN,
    RolesEnum.CUSTOMER,
  )
  @Post(':id/cancel')
  cancel(
    @CurrentUser() user: AuthUserContext,
    @Param('id') id: string,
    @Body() dto: CancelOrderDto,
  ) {
    return this.ordersService.cancel(user, id, dto);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard, TenantGuard)
  @Roles(RolesEnum.SUPER_ADMIN)
  @Post(':id/uncancel')
  @ApiOperation({ summary: 'Restore a cancelled order to its prior status' })
  uncancel(@CurrentUser() user: AuthUserContext, @Param('id') id: string) {
    return this.ordersService.uncancel(user, id);
  }
}
