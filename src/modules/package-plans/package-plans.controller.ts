import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  Param,
  Patch,
  Post,
  Query,
  Res,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import {
  AuthUserContext,
  CurrentUser,
  Public,
  Roles,
} from '../../common/decorators';
import { RolesEnum } from '../../common/enums';
import {
  JwtAuthGuard,
  RolesGuard,
  TenantAccessGuard,
} from '../../common/guards';
import {
  AssignTenantSubscriptionDto,
  CreateSubscriptionDeductionDto,
  CreatePackagePlanDto,
  GenerateManualPayoutInvoiceDto,
  GeneratePayoutInvoiceDto,
  ListPackagePlansDto,
  ListSubscriptionDeductionsDto,
  ListTenantSubscriptionsDto,
  MonthlyInvoiceDatevExportQueryDto,
  ReconcilePayoutInvoiceEmailDto,
  SendTenantSubscriptionInvoiceDto,
  SendWeeklyRestaurantPayoutInvoiceDto,
  UpdatePackagePlanDto,
  UpdateSubscriptionDeductionDto,
  UpdateTenantSubscriptionDto,
  WeeklyRestaurantPayoutInvoiceQueryDto,
} from './dto';
import { PackagePlansService } from './package-plans.service';

@ApiTags('Package Plans')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard, TenantAccessGuard)
@Roles(RolesEnum.SUPER_ADMIN)
@Controller('admin/package-plans')
export class PackagePlansController {
  constructor(private readonly packagePlansService: PackagePlansService) {}

  @Post()
  @ApiOperation({ summary: 'Create package plan' })
  createPlan(
    @CurrentUser() user: AuthUserContext,
    @Body() dto: CreatePackagePlanDto,
  ) {
    return this.packagePlansService.createPlan(user, dto);
  }

  @Get()
  @ApiOperation({ summary: 'List package plans' })
  listPlans(
    @CurrentUser() user: AuthUserContext,
    @Query() query: ListPackagePlansDto,
  ) {
    return this.packagePlansService.listPlans(user, query);
  }

  @Get('subscriptions')
  @ApiOperation({ summary: 'List tenant subscriptions' })
  listSubscriptions(
    @CurrentUser() user: AuthUserContext,
    @Query() query: ListTenantSubscriptionsDto,
  ) {
    return this.packagePlansService.listSubscriptions(user, query);
  }

  @Get('features/catalog')
  @ApiOperation({ summary: 'List available package plan feature modules' })
  getFeatureCatalog(@CurrentUser() user: AuthUserContext) {
    return this.packagePlansService.getFeatureCatalog(user);
  }

  @Post('subscriptions')
  @ApiOperation({ summary: 'Assign package plan to tenant or restaurant' })
  assignSubscription(
    @CurrentUser() user: AuthUserContext,
    @Body() dto: AssignTenantSubscriptionDto,
  ) {
    return this.packagePlansService.assignSubscription(user, dto);
  }

  @Patch('subscriptions/:id')
  @ApiOperation({ summary: 'Update tenant subscription' })
  updateSubscription(
    @CurrentUser() user: AuthUserContext,
    @Param('id') id: string,
    @Body() dto: UpdateTenantSubscriptionDto,
  ) {
    return this.packagePlansService.updateSubscription(user, id, dto);
  }

  @Get('subscriptions/:id/invoice')
  @ApiOperation({ summary: 'Get restaurant subscription invoice details' })
  getSubscriptionInvoice(
    @CurrentUser() user: AuthUserContext,
    @Param('id') id: string,
  ) {
    return this.packagePlansService.getSubscriptionInvoice(user, id);
  }

  @Get('subscriptions/:id/invoice/pdf')
  @ApiOperation({ summary: 'Download restaurant subscription invoice PDF' })
  async downloadSubscriptionInvoicePdf(
    @CurrentUser() user: AuthUserContext,
    @Param('id') id: string,
    @Res({ passthrough: true }) response: Response,
  ) {
    const file = await this.packagePlansService.downloadSubscriptionInvoicePdf(
      user,
      id,
    );

    response.set({
      'Content-Type': file.mimeType,
      'Content-Disposition': `attachment; filename="${file.fileName}"`,
    });

    return new StreamableFile(file.content);
  }

  @Post('subscriptions/:id/invoice/send-email')
  @ApiOperation({ summary: 'Send restaurant subscription invoice by email' })
  sendSubscriptionInvoiceEmail(
    @CurrentUser() user: AuthUserContext,
    @Param('id') id: string,
    @Body() dto: SendTenantSubscriptionInvoiceDto,
  ) {
    return this.packagePlansService.sendSubscriptionInvoiceEmail(user, id, dto);
  }

  @Get('payouts/weekly-invoice')
  @ApiOperation({ summary: 'Get weekly restaurant payout invoice details' })
  getWeeklyPayoutInvoice(
    @CurrentUser() user: AuthUserContext,
    @Query() query: WeeklyRestaurantPayoutInvoiceQueryDto,
  ) {
    return this.packagePlansService.getWeeklyPayoutInvoice(user, query);
  }

  @Get('payouts/invoice')
  @ApiOperation({ summary: 'Get restaurant payout invoice details' })
  getPayoutInvoice(
    @CurrentUser() user: AuthUserContext,
    @Query() query: WeeklyRestaurantPayoutInvoiceQueryDto,
  ) {
    return this.packagePlansService.getWeeklyPayoutInvoice(user, query);
  }

  @Get('payouts/invoice/preview')
  @ApiOperation({
    summary: 'Preview a restaurant payout invoice without persisting it',
  })
  previewPayoutInvoice(
    @CurrentUser() user: AuthUserContext,
    @Query() query: WeeklyRestaurantPayoutInvoiceQueryDto,
  ) {
    return this.packagePlansService.getWeeklyPayoutInvoice(user, query);
  }

  @Get('payouts/weekly-invoice/pdf')
  @ApiOperation({ summary: 'Download weekly restaurant payout invoice PDF' })
  async downloadWeeklyPayoutInvoicePdf(
    @CurrentUser() user: AuthUserContext,
    @Query() query: WeeklyRestaurantPayoutInvoiceQueryDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    const file = await this.packagePlansService.downloadWeeklyPayoutInvoicePdf(
      user,
      query,
    );

    response.set({
      'Content-Type': file.mimeType,
      'Content-Disposition': `attachment; filename="${file.fileName}"`,
    });

    return new StreamableFile(file.content);
  }

  @Get('payouts/invoice/pdf')
  @ApiOperation({ summary: 'Download restaurant payout invoice PDF' })
  async downloadPayoutInvoicePdf(
    @CurrentUser() user: AuthUserContext,
    @Query() query: WeeklyRestaurantPayoutInvoiceQueryDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    const file = await this.packagePlansService.downloadWeeklyPayoutInvoicePdf(
      user,
      query,
    );

    response.set({
      'Content-Type': file.mimeType,
      'Content-Disposition': `attachment; filename="${file.fileName}"`,
    });

    return new StreamableFile(file.content);
  }

  @Post('payouts/weekly-invoice/send-email')
  @ApiOperation({ summary: 'Send weekly restaurant payout invoice by email' })
  sendWeeklyPayoutInvoiceEmail(
    @CurrentUser() user: AuthUserContext,
    @Body() dto: SendWeeklyRestaurantPayoutInvoiceDto,
  ) {
    return this.packagePlansService.sendWeeklyPayoutInvoiceEmail(user, dto);
  }

  @Post('payouts/invoice/send-email')
  @ApiOperation({ summary: 'Send restaurant payout invoice by email' })
  sendPayoutInvoiceEmail(
    @CurrentUser() user: AuthUserContext,
    @Body() dto: SendWeeklyRestaurantPayoutInvoiceDto,
  ) {
    return this.packagePlansService.sendWeeklyPayoutInvoiceEmail(user, dto);
  }

  @Post('payouts/invoices/manual')
  @ApiOperation({
    summary: 'Preview or finalize an audited manual restaurant payout invoice',
  })
  generateManualPayoutInvoice(
    @CurrentUser() user: AuthUserContext,
    @Body() dto: GenerateManualPayoutInvoiceDto,
  ) {
    return this.packagePlansService.generateManualPayoutInvoice(user, dto);
  }

  @Post('payouts/invoice/generate')
  @ApiOperation({
    summary: 'Generate an idempotent manual restaurant payout invoice',
  })
  generatePayoutInvoice(
    @CurrentUser() user: AuthUserContext,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() dto: GeneratePayoutInvoiceDto,
  ) {
    return this.packagePlansService.generatePayoutInvoice(
      user,
      dto,
      idempotencyKey,
    );
  }

  @Get('payouts/email-deliveries/reconciliation')
  @ApiOperation({
    summary: 'List payout emails with an unknown SMTP delivery outcome',
  })
  listPayoutInvoiceEmailReconciliations(@CurrentUser() user: AuthUserContext) {
    return this.packagePlansService.listPayoutInvoiceEmailReconciliations(user);
  }

  @Post('payouts/email-deliveries/:generatedInvoiceId/reconcile')
  @ApiOperation({
    summary: 'Reconcile or explicitly resend an unknown payout email',
  })
  reconcilePayoutInvoiceEmail(
    @CurrentUser() user: AuthUserContext,
    @Param('generatedInvoiceId') generatedInvoiceId: string,
    @Body() dto: ReconcilePayoutInvoiceEmailDto,
  ) {
    return this.packagePlansService.reconcilePayoutInvoiceEmail(
      user,
      generatedInvoiceId,
      dto,
    );
  }

  @Get('deductions')
  @ApiOperation({ summary: 'List subscription deductible items' })
  listDeductions(
    @CurrentUser() user: AuthUserContext,
    @Query() query: ListSubscriptionDeductionsDto,
  ) {
    return this.packagePlansService.listDeductions(user, query);
  }

  @Post('deductions')
  @ApiOperation({ summary: 'Create subscription deductible item' })
  createDeduction(
    @CurrentUser() user: AuthUserContext,
    @Body() dto: CreateSubscriptionDeductionDto,
  ) {
    return this.packagePlansService.createDeduction(user, dto);
  }

  @Patch('deductions/:id')
  @ApiOperation({ summary: 'Update subscription deductible item' })
  updateDeduction(
    @CurrentUser() user: AuthUserContext,
    @Param('id') id: string,
    @Body() dto: UpdateSubscriptionDeductionDto,
  ) {
    return this.packagePlansService.updateDeduction(user, id, dto);
  }

  @Get('charges')
  @ApiOperation({ summary: 'List subscription charges and credits' })
  listCharges(
    @CurrentUser() user: AuthUserContext,
    @Query() query: ListSubscriptionDeductionsDto,
  ) {
    return this.packagePlansService.listDeductions(user, query);
  }

  @Post('charges')
  @ApiOperation({ summary: 'Create subscription charge or credit' })
  createCharge(
    @CurrentUser() user: AuthUserContext,
    @Body() dto: CreateSubscriptionDeductionDto,
  ) {
    return this.packagePlansService.createDeduction(user, dto);
  }

  @Patch('charges/:id')
  @ApiOperation({ summary: 'Update subscription charge or credit' })
  updateCharge(
    @CurrentUser() user: AuthUserContext,
    @Param('id') id: string,
    @Body() dto: UpdateSubscriptionDeductionDto,
  ) {
    return this.packagePlansService.updateDeduction(user, id, dto);
  }

  @Get('invoices/datev-export')
  @ApiOperation({ summary: 'Export monthly invoice DATEV CSV' })
  async exportMonthlyInvoicesDatevCsv(
    @CurrentUser() user: AuthUserContext,
    @Query() query: MonthlyInvoiceDatevExportQueryDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    const file = await this.packagePlansService.exportMonthlyInvoicesDatevCsv(
      user,
      query,
    );

    response.set({
      'Content-Type': file.mimeType,
      'Content-Disposition': `attachment; filename="${file.fileName}"`,
    });

    return new StreamableFile(file.content);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get package plan detail' })
  planDetails(@CurrentUser() user: AuthUserContext, @Param('id') id: string) {
    return this.packagePlansService.planDetails(user, id);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update package plan' })
  updatePlan(
    @CurrentUser() user: AuthUserContext,
    @Param('id') id: string,
    @Body() dto: UpdatePackagePlanDto,
  ) {
    return this.packagePlansService.updatePlan(user, id, dto);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete package plan' })
  removePlan(@CurrentUser() user: AuthUserContext, @Param('id') id: string) {
    return this.packagePlansService.removePlan(user, id);
  }
}

@ApiTags('Package Plans')
@Controller('package-plans')
export class PublicPackagePlansController {
  constructor(private readonly packagePlansService: PackagePlansService) {}

  @Public()
  @Get()
  @Header('Cache-Control', 'no-store, max-age=0')
  @ApiOperation({ summary: 'List public package plans for landing pages' })
  listPublicPlans(@Query() query: ListPackagePlansDto) {
    return this.packagePlansService.listPublicPlans(query);
  }
}
