import { createHash, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import {
  BillingInterval,
  PackageBillingModel,
  PackageCommissionType,
  PackagePayoutCycle,
  GeneratedInvoiceEventType,
  GeneratedInvoiceKind,
  GeneratedInvoiceStatus,
  PaymentFeePayer,
  PaymentMethod,
  PaymentStatus,
  PaymentTransactionType,
  Prisma,
  SubscriptionAdjustmentDirection,
  SubscriptionAdjustmentSource,
  SubscriptionDeductionType,
  SubscriptionStatus,
} from '@prisma/client';
import { AuthUserContext } from '../../common/decorators';
import { UserRoleEnum } from '../../common/enums';
import { buildPaginationMeta } from '../../common/utils';
import {
  InvoicePdfBuilder,
  type InvoicePdfSection,
} from '../../common/pdf/invoice-pdf.builder';
import { MailerService } from '../mailer/mailer.service';
import { GlobalSettingsService } from '../global-settings/global-settings.service';
import { InvoiceRecordsService } from '../invoices/invoice-records.service';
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
  PayoutInvoiceEmailReconciliationAction,
  ReconcilePayoutInvoiceEmailDto,
  SendTenantSubscriptionInvoiceDto,
  SendWeeklyRestaurantPayoutInvoiceDto,
  UpdatePackagePlanDto,
  UpdateSubscriptionDeductionDto,
  UpdateTenantSubscriptionDto,
  WeeklyRestaurantPayoutInvoiceQueryDto,
} from './dto';
import {
  type MonthlyPayoutAllocationInput,
  PackagePlansRepository,
} from './package-plans.repository';
import {
  calculateCanonicalServiceFee,
  lastCompletedRestaurantPayoutPeriod,
  listRestaurantLocalMonths,
  nextRestaurantPayoutAt,
  payoutOpportunitiesInLocalMonth,
  previousRestaurantPayoutAt,
  restaurantLocalMonthPeriod,
} from './payout-accounting';
import { formatInvoiceAddress } from './invoice-address';

type TenantSubscriptionDetails = NonNullable<
  Awaited<ReturnType<PackagePlansRepository['findSubscriptionById']>>
>;
type RestaurantPayoutScope = NonNullable<
  Awaited<ReturnType<PackagePlansRepository['findRestaurantPayoutScope']>>
>;
type RestaurantPayoutOrder = Awaited<
  ReturnType<PackagePlansRepository['listPaidRestaurantOrders']>
>[number];
type SubscriptionDeduction = Awaited<
  ReturnType<PackagePlansRepository['listApplicableDeductions']>
>[number];
type SubscriptionPayoutActivity = Awaited<
  ReturnType<PackagePlansRepository['listSubscriptionPayoutActivity']>
>[number];

const WALLET_PAYOUT_ORDER_BATCH_SIZE = 500;
const WALLET_PAYOUT_ORDER_MAX_BATCHES = 100;
const WALLET_PAYOUT_TRANSACTION_MAX_PER_ORDER = 100;
const WALLET_PAYOUT_INVOICE_MAX = 10_000;
const PAYOUT_RENDER_ORDER_TIMESTAMP_BATCH_SIZE = 500;

interface MonthlyBillingHistory {
  commissionDeductedAmount: Prisma.Decimal;
  monthlyFeeDeductedAmount: Prisma.Decimal;
  feePayoutCount: number;
}

interface SubscriptionPlanSnapshot {
  id?: string;
  name?: string;
  billingModel?: PackageBillingModel;
  billingInterval?: BillingInterval;
  planPrice?: number;
  commissionType?: PackageCommissionType;
  commissionPercentage?: number;
  commissionFixedAmount?: number;
  commissionCapAmount?: number | null;
  vatPercentage?: number;
  payoutCycle?: PackagePayoutCycle;
  payoutCycleOverride?: PackagePayoutCycle | null;
  currency?: string;
}

interface NormalizedPlanInput {
  name?: string;
  description?: string | null;
  billingModel?: PackageBillingModel;
  billingInterval?: BillingInterval;
  planPrice?: Prisma.Decimal;
  commissionType?: PackageCommissionType;
  commissionPercentage?: Prisma.Decimal;
  commissionFixedAmount?: Prisma.Decimal;
  commissionCapAmount?: Prisma.Decimal | null;
  vatPercentage?: Prisma.Decimal;
  payoutCycle?: PackagePayoutCycle;
  termsDocumentUrl?: string | null;
  currency?: string;
  trialDays?: number;
  features?: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
  isActive?: boolean;
  isDefault?: boolean;
  showOnLanding?: boolean;
}

@Injectable()
export class PackagePlansService {
  constructor(
    private readonly packagePlansRepository: PackagePlansRepository,
    private readonly mailerService?: MailerService,
    private readonly globalSettingsService?: GlobalSettingsService,
    private readonly invoiceRecordsService?: InvoiceRecordsService,
  ) {}

  async createPlan(user: AuthUserContext, dto: CreatePackagePlanDto) {
    this.ensureSuperAdmin(user);
    const input = this.normalizePlanInput(dto);
    this.assertBillingModelAmounts(input);

    if (input.isDefault) {
      await this.packagePlansRepository.clearDefaultPlans();
    }

    const data = await this.packagePlansRepository.createPlan({
      name: this.requireString(input.name, 'Plan name is required'),
      description: input.description,
      billingModel: this.requireBillingModel(input.billingModel),
      billingInterval: input.billingInterval ?? BillingInterval.MONTHLY,
      planPrice: input.planPrice ?? new Prisma.Decimal(0),
      commissionType: input.commissionType ?? PackageCommissionType.PERCENTAGE,
      commissionPercentage: input.commissionPercentage ?? new Prisma.Decimal(0),
      commissionFixedAmount:
        input.commissionFixedAmount ?? new Prisma.Decimal(0),
      commissionCapAmount: input.commissionCapAmount,
      vatPercentage: input.vatPercentage ?? new Prisma.Decimal(0),
      payoutCycle: input.payoutCycle ?? PackagePayoutCycle.WEEKLY,
      termsDocumentUrl: input.termsDocumentUrl,
      currency: input.currency ?? (await this.resolveDefaultCurrency()),
      trialDays: input.trialDays ?? 0,
      features: input.features,
      isActive: input.isActive ?? true,
      isDefault: input.isDefault ?? false,
      showOnLanding: input.showOnLanding ?? false,
    });

    return {
      data,
      message: 'Package plan created successfully',
    };
  }

  async listPlans(user: AuthUserContext, query: ListPackagePlansDto) {
    this.ensureSuperAdmin(user);
    const { items, total } = await this.packagePlansRepository.listPlans(query);

    return {
      data: items,
      message: 'Package plans fetched successfully',
      meta: buildPaginationMeta(query, total),
    };
  }

  async listPublicPlans(query: ListPackagePlansDto) {
    const selectedPlanIds = query.landingOnly
      ? ((await this.globalSettingsService?.getLandingPackagePlanIds()) ?? null)
      : null;
    const { items: fetchedItems, total } =
      await this.packagePlansRepository.listPublicPlans(query, selectedPlanIds);
    const items =
      query.landingOnly && selectedPlanIds !== null
        ? selectedPlanIds
            .flatMap((id) => {
              const plan = fetchedItems.find((item) => item.id === id);
              return plan ? [plan] : [];
            })
            .slice((query.page - 1) * query.limit, query.page * query.limit)
        : fetchedItems;

    return {
      data: items,
      message: 'Package plans fetched successfully',
      meta: buildPaginationMeta(query, total),
    };
  }

  getFeatureCatalog(user: AuthUserContext) {
    this.ensureSuperAdmin(user);

    return {
      data: [
        {
          code: 'ORDER_MANAGEMENT',
          key: 'orderManagement',
          name: 'Order Management',
          description: 'Create, manage, track, and update orders',
        },
        {
          code: 'MENU_MANAGEMENT',
          key: 'menuManagement',
          name: 'Menu Management',
          description:
            'Create menus, items, categories, modifiers, and pricing',
        },
        {
          code: 'BRANCH_MANAGEMENT',
          key: 'multiBranches',
          name: 'Branch Management',
          description: 'Manage branches and branch settings',
          supportsLimit: true,
        },
        {
          code: 'REPORTS_ANALYTICS',
          key: 'customerAnalytics',
          name: 'Reports & Analytics',
          description: 'Dashboard, sales reports, and performance analytics',
        },
        {
          code: 'PRIORITY_SUPPORT',
          key: 'prioritySupport',
          name: 'Priority Support',
          description: 'Priority support access for the restaurant',
        },
        {
          code: 'PROMOTIONS_COUPONS',
          key: 'promotionsCoupons',
          name: 'Promotions & Coupons',
          description: 'Coupons, campaigns, and promotions',
        },
        {
          code: 'POS',
          key: 'posCashRegister',
          name: 'POS',
          description: 'Point-of-sale ordering and operational tools',
        },
        {
          code: 'LOYALTY_WALLET',
          key: 'loyaltyWallet',
          name: 'Loyalty & Wallet',
          description: 'Customer loyalty, wallet, and reward features',
        },
        {
          code: 'TABLE_BOOKING',
          key: 'tableBooking',
          name: 'Table Booking',
          description: 'Create and manage restaurant table reservations',
        },
        {
          code: 'SELF_DELIVERY',
          key: 'selfDelivery',
          name: 'Self Delivery',
          description: 'Manage restaurant-operated delivery workflows',
        },
        {
          code: 'CHAT',
          key: 'chat',
          name: 'Chat',
          description: 'Use customer and restaurant chat workflows',
        },
      ],
      message: 'Package plan feature catalog fetched successfully',
    };
  }

  async planDetails(user: AuthUserContext, id: string) {
    this.ensureSuperAdmin(user);
    const plan = await this.packagePlansRepository.findPlanById(id);
    if (!plan) {
      throw new NotFoundException('Package plan not found');
    }

    return {
      data: plan,
      message: 'Package plan fetched successfully',
    };
  }

  async updatePlan(
    user: AuthUserContext,
    id: string,
    dto: UpdatePackagePlanDto,
  ) {
    this.ensureSuperAdmin(user);
    const existing = await this.packagePlansRepository.findPlanById(id);
    if (!existing) {
      throw new NotFoundException('Package plan not found');
    }

    const input = this.normalizePlanInput(dto);
    this.assertBillingModelAmounts({
      billingModel: input.billingModel ?? existing.billingModel,
      planPrice: input.planPrice ?? existing.planPrice,
      commissionType: input.commissionType ?? existing.commissionType,
      commissionPercentage:
        input.commissionPercentage ?? existing.commissionPercentage,
      commissionFixedAmount:
        input.commissionFixedAmount ?? existing.commissionFixedAmount,
      commissionCapAmount:
        input.commissionCapAmount ?? existing.commissionCapAmount,
    });

    if (input.isDefault) {
      await this.packagePlansRepository.clearDefaultPlans(id);
    }

    const data = await this.packagePlansRepository.updatePlan(id, input);

    return {
      data,
      message: 'Package plan updated successfully',
    };
  }

  async removePlan(user: AuthUserContext, id: string) {
    this.ensureSuperAdmin(user);
    const existing = await this.packagePlansRepository.findPlanById(id);
    if (!existing) {
      throw new NotFoundException('Package plan not found');
    }

    const activeSubscriptions =
      await this.packagePlansRepository.countActiveSubscriptionsByPlan(id);
    if (activeSubscriptions > 0) {
      throw new BadRequestException(
        'Package plan has active subscriptions and cannot be deleted',
      );
    }

    await this.packagePlansRepository.updatePlan(id, {
      deletedAt: new Date(),
      isActive: false,
      isDefault: false,
    });

    return {
      data: { id },
      message: 'Package plan deleted successfully',
    };
  }

  async assignSubscription(
    user: AuthUserContext,
    dto: AssignTenantSubscriptionDto,
  ) {
    this.ensureSuperAdmin(user);
    await this.assertTenantAndRestaurant(dto.tenantId, dto.restaurantId);
    const plan = await this.packagePlansRepository.findPlanById(
      dto.packagePlanId,
    );
    if (!plan || !plan.isActive) {
      throw new BadRequestException('Active package plan is required');
    }

    const startsAt = dto.startsAt ? new Date(dto.startsAt) : new Date();
    const endsAt = dto.endsAt ? new Date(dto.endsAt) : null;
    const nextBillingAt = dto.nextBillingAt
      ? new Date(dto.nextBillingAt)
      : this.resolveInitialBillingAt(plan.billingInterval, startsAt, endsAt);

    this.assertBillingSchedule(startsAt, endsAt, nextBillingAt);

    const existing = await this.packagePlansRepository.findActiveSubscription(
      dto.tenantId,
      dto.restaurantId ?? null,
    );
    if (existing) {
      await this.packagePlansRepository.updateSubscription(existing.id, {
        status: SubscriptionStatus.CANCELLED,
        endsAt: new Date(),
        updatedBy: user.uid,
      });
    }

    const data = await this.packagePlansRepository.createSubscription({
      tenant: { connect: { id: dto.tenantId } },
      restaurant: dto.restaurantId
        ? { connect: { id: dto.restaurantId } }
        : undefined,
      packagePlan: { connect: { id: dto.packagePlanId } },
      status: dto.status ?? SubscriptionStatus.ACTIVE,
      paymentStatus: dto.paymentStatus ?? PaymentStatus.PENDING,
      payoutCycleOverride: dto.payoutCycleOverride,
      startsAt,
      endsAt: endsAt ?? undefined,
      nextBillingAt,
      planSnapshot: this.buildPlanSnapshot(plan),
      note: dto.note,
      createdBy: user.uid,
      updatedBy: user.uid,
    });

    return {
      data: this.toSubscriptionScheduleResponse(data),
      message: 'Tenant subscription assigned successfully',
    };
  }

  async listSubscriptions(
    user: AuthUserContext,
    query: ListTenantSubscriptionsDto,
  ) {
    this.ensureSuperAdmin(user);
    const { items, total } =
      await this.packagePlansRepository.listSubscriptions(query);

    return {
      data: items.map((item) => this.toSubscriptionScheduleResponse(item)),
      message: 'Tenant subscriptions fetched successfully',
      meta: buildPaginationMeta(query, total),
    };
  }

  async updateSubscription(
    user: AuthUserContext,
    id: string,
    dto: UpdateTenantSubscriptionDto,
  ) {
    this.ensureSuperAdmin(user);
    const existing = await this.packagePlansRepository.findSubscriptionById(id);
    if (!existing) {
      throw new NotFoundException('Tenant subscription not found');
    }

    const nextPlan = dto.packagePlanId
      ? await this.packagePlansRepository.findPlanById(dto.packagePlanId)
      : null;
    if (dto.packagePlanId) {
      if (!nextPlan || !nextPlan.isActive) {
        throw new BadRequestException('Active package plan is required');
      }
    }

    const startsAt = dto.startsAt ? new Date(dto.startsAt) : existing.startsAt;
    const endsAt = dto.endsAt ? new Date(dto.endsAt) : existing.endsAt;
    const billingInterval =
      nextPlan?.billingInterval ??
      this.resolveSubscriptionInvoicePlan(existing).billingInterval;
    const scheduleChanged = Boolean(
      dto.startsAt || dto.endsAt || dto.packagePlanId,
    );
    const nextBillingAt = dto.nextBillingAt
      ? new Date(dto.nextBillingAt)
      : scheduleChanged || !existing.nextBillingAt
        ? this.resolveInitialBillingAt(billingInterval, startsAt, endsAt)
        : existing.nextBillingAt;

    this.assertBillingSchedule(startsAt, endsAt, nextBillingAt);

    const data = await this.packagePlansRepository.updateSubscription(id, {
      packagePlan: dto.packagePlanId
        ? { connect: { id: dto.packagePlanId } }
        : undefined,
      planSnapshot: nextPlan ? this.buildPlanSnapshot(nextPlan) : undefined,
      status: dto.status,
      paymentStatus: dto.paymentStatus,
      payoutCycleOverride: dto.payoutCycleOverride,
      startsAt: dto.startsAt ? new Date(dto.startsAt) : undefined,
      endsAt: dto.endsAt ? new Date(dto.endsAt) : undefined,
      nextBillingAt:
        dto.nextBillingAt || scheduleChanged ? nextBillingAt : undefined,
      note: dto.note,
      updatedBy: user.uid,
    });

    return {
      data: this.toSubscriptionScheduleResponse(data),
      message: 'Tenant subscription updated successfully',
    };
  }

  async listDeductions(
    user: AuthUserContext,
    query: ListSubscriptionDeductionsDto,
  ) {
    this.ensureSuperAdmin(user);
    const { items, total } =
      await this.packagePlansRepository.listDeductions(query);

    return {
      data: items,
      message: 'Subscription deductions fetched successfully',
      meta: buildPaginationMeta(query, total),
    };
  }

  async createDeduction(
    user: AuthUserContext,
    dto: CreateSubscriptionDeductionDto,
  ) {
    this.ensureSuperAdmin(user);
    await this.assertTenantAndRestaurant(dto.tenantId, dto.restaurantId);
    const adjustment = this.normalizeAdjustmentMetadata(dto);
    if (dto.subscriptionId) {
      const subscription = await this.getSubscriptionOrThrow(
        dto.subscriptionId,
      );
      if (
        subscription.tenantId !== dto.tenantId ||
        (dto.restaurantId && subscription.restaurantId !== dto.restaurantId)
      ) {
        throw new BadRequestException(
          'Deduction subscription must belong to the selected tenant/restaurant',
        );
      }
    }

    const data = await this.packagePlansRepository.createDeduction({
      tenant: { connect: { id: dto.tenantId } },
      restaurant: dto.restaurantId
        ? { connect: { id: dto.restaurantId } }
        : undefined,
      subscription: dto.subscriptionId
        ? { connect: { id: dto.subscriptionId } }
        : undefined,
      type: dto.type ?? SubscriptionDeductionType.ONE_TIME,
      direction: adjustment.direction,
      source: adjustment.source,
      moduleCode: adjustment.moduleCode,
      title: dto.title.trim(),
      description: dto.description?.trim() || null,
      amount: new Prisma.Decimal(dto.amount).toDecimalPlaces(2),
      currency: dto.currency?.trim().toUpperCase() ?? 'PKR',
      appliesFrom: dto.appliesFrom ? new Date(dto.appliesFrom) : undefined,
      createdBy: user.uid,
      updatedBy: user.uid,
    });

    return {
      data,
      message: 'Subscription deduction created successfully',
    };
  }

  async updateDeduction(
    user: AuthUserContext,
    id: string,
    dto: UpdateSubscriptionDeductionDto,
  ) {
    this.ensureSuperAdmin(user);
    const existing = await this.packagePlansRepository.findDeductionById(id);
    if (!existing) {
      throw new NotFoundException('Subscription deduction not found');
    }
    const adjustment = this.normalizeAdjustmentMetadata(dto, existing);

    const data = await this.packagePlansRepository.updateDeduction(id, {
      status: dto.status,
      direction: adjustment.direction,
      source: adjustment.source,
      moduleCode: adjustment.moduleCode,
      title: dto.title?.trim(),
      description:
        dto.description !== undefined
          ? dto.description.trim() || null
          : undefined,
      amount:
        dto.amount !== undefined
          ? new Prisma.Decimal(dto.amount).toDecimalPlaces(2)
          : undefined,
      currency: dto.currency?.trim().toUpperCase(),
      appliesFrom: dto.appliesFrom ? new Date(dto.appliesFrom) : undefined,
      updatedBy: user.uid,
    });

    return {
      data,
      message: 'Subscription deduction updated successfully',
    };
  }

  async exportMonthlyInvoicesDatevCsv(
    user: AuthUserContext,
    query: MonthlyInvoiceDatevExportQueryDto,
  ) {
    this.ensureSuperAdmin(user);
    const invoices =
      await this.packagePlansRepository.listMonthlyGeneratedInvoices(query);
    const content = this.buildDatevCsv(invoices, query);
    const month = String(query.month).padStart(2, '0');

    return {
      fileName: `datev-invoices-${query.year}-${month}.csv`,
      mimeType: 'text/csv; charset=utf-8',
      content: Buffer.from(content, 'utf8'),
    };
  }

  async getSubscriptionInvoice(user: AuthUserContext, id: string) {
    this.ensureSuperAdmin(user);
    const invoice = await this.buildSubscriptionInvoice(id);
    this.assertSubscriptionInvoicePeriodClosed(invoice);

    return {
      data: invoice,
      message: 'Subscription invoice fetched successfully',
    };
  }

  async downloadSubscriptionInvoicePdf(user: AuthUserContext, id: string) {
    this.ensureSuperAdmin(user);
    const invoice = await this.buildSubscriptionInvoice(id);
    this.assertSubscriptionInvoicePeriodClosed(invoice);
    const content = this.generateSubscriptionInvoicePdf(invoice);
    await this.persistSubscriptionInvoice(user, invoice, {
      eventType: GeneratedInvoiceEventType.DOWNLOADED,
    });

    return {
      fileName: `${invoice.invoiceNumber}.pdf`,
      mimeType: 'application/pdf',
      content,
    };
  }

  async sendSubscriptionInvoiceEmail(
    user: AuthUserContext,
    id: string,
    dto: SendTenantSubscriptionInvoiceDto,
  ) {
    this.ensureSuperAdmin(user);
    const invoice = await this.buildSubscriptionInvoice(id);
    this.assertSubscriptionInvoicePeriodClosed(invoice);
    const recipientEmail = invoice.restaurant?.billingEmail;

    if (!recipientEmail) {
      throw new BadRequestException(
        'Approved primary Business Owner info email is required to send invoice',
      );
    }
    this.assertCanonicalRecipientOverride(dto.email, recipientEmail);

    const sourceKey = this.buildSubscriptionInvoiceSourceKey(invoice);
    if (
      await this.invoiceRecordsService?.hasEmailed?.(
        GeneratedInvoiceKind.SUBSCRIPTION,
        sourceKey,
      )
    ) {
      return {
        data: {
          invoiceNumber: invoice.invoiceNumber,
          subscriptionId: invoice.subscriptionId,
          restaurantId: invoice.restaurant?.id ?? null,
          sentTo: recipientEmail,
          fileName: `${invoice.invoiceNumber}.pdf`,
          mimeType: 'application/pdf',
          emailDeliveryState: 'ALREADY_SENT',
        },
        message: 'Subscription invoice was already sent',
      };
    }

    if (!this.mailerService) {
      throw new InternalServerErrorException(
        'Mailer service is not configured',
      );
    }

    const fileName = `${invoice.invoiceNumber}.pdf`;
    await this.deliverSubscriptionInvoice(user, invoice, recipientEmail);
    await this.advanceSubscriptionBillingCursor(invoice);

    return {
      data: {
        invoiceNumber: invoice.invoiceNumber,
        subscriptionId: invoice.subscriptionId,
        restaurantId: invoice.restaurant?.id ?? null,
        sentTo: recipientEmail,
        fileName,
        mimeType: 'application/pdf',
      },
      message: 'Subscription invoice generated and sent successfully',
    };
  }

  async resolveRestaurantInvoiceRecipient(restaurantId: string) {
    const restaurant =
      await this.packagePlansRepository.findRestaurantPayoutScope(restaurantId);
    return restaurant ? this.resolveRestaurantPayoutEmail(restaurant) : null;
  }

  async getWeeklyPayoutInvoice(
    user: AuthUserContext,
    query: WeeklyRestaurantPayoutInvoiceQueryDto,
  ) {
    this.ensureSuperAdmin(user);
    const stored = await this.findStoredPayoutInvoice(query);
    const invoice = stored
      ? this.hydrateStoredPayoutInvoiceSnapshot(stored.snapshot)
      : await this.buildWeeklyPayoutInvoice(query);

    return {
      data: invoice,
      message: 'Payout invoice fetched successfully',
    };
  }

  async getRestaurantPayoutBalanceSummary(
    restaurantId: string,
    now = new Date(),
  ) {
    const restaurant =
      await this.packagePlansRepository.findRestaurantPayoutScope(restaurantId);
    if (!restaurant) {
      throw new NotFoundException('Restaurant not found');
    }
    const payoutTimezone = this.resolveRestaurantPayoutTimezone(restaurant);
    const subscription =
      await this.packagePlansRepository.findActiveRestaurantSubscription(
        restaurant.id,
      );
    const plan = subscription
      ? this.resolveSubscriptionInvoicePlan(subscription)
      : null;
    const billingPeriod =
      subscription && plan
        ? this.resolveOpenSubscriptionBillingPeriod(subscription, plan, now)
        : this.resolveBillingMonthPeriod(
            this.toBillingMonth(now, payoutTimezone),
            payoutTimezone,
          );
    const [currency, walletAccount, payoutSchedule] = await Promise.all([
      this.resolveDefaultCurrency(),
      this.packagePlansRepository.findRestaurantWalletAccount?.(
        restaurant.id,
      ) ?? Promise.resolve(null),
      this.packagePlansRepository.findRestaurantPayoutSchedule?.(
        restaurant.id,
      ) ?? Promise.resolve(null),
    ]);
    const unsettledFrom =
      payoutSchedule?.eligibleFromAt ??
      payoutSchedule?.lastFinalizedAt ??
      new Date(0);
    const [orders, specialPayouts] = await Promise.all([
      this.listBoundedRestaurantWalletPayoutOrders(
        restaurant.id,
        unsettledFrom,
      ),
      this.listSpecialPayoutSummary(restaurant.id, unsettledFrom),
    ]);
    const currentBillingMonth = this.toBillingMonth(now, payoutTimezone);
    const billingMonths = [
      ...new Set([
        currentBillingMonth,
        ...orders.map((order) =>
          this.toBillingMonth(order.paidAt ?? order.createdAt, payoutTimezone),
        ),
      ]),
    ].sort();
    const payoutHistoryInvoices =
      await this.listBoundedRestaurantPayoutHistoryInvoices(
        restaurant.id,
        unsettledFrom,
        billingMonths,
        payoutTimezone,
      );
    if (payoutHistoryInvoices.length > WALLET_PAYOUT_INVOICE_MAX) {
      throw new InternalServerErrorException(
        'Payout invoice history exceeds the safe processing limit',
      );
    }
    const monthlyHistory = await this.listMonthlyBillingHistory(
      restaurant.id,
      billingMonths,
      undefined,
      payoutTimezone,
      payoutHistoryInvoices,
    );
    const remainingCommissionCaps = new Map<string, Prisma.Decimal | null>();
    for (const month of billingMonths) {
      const history = this.getMonthlyBillingHistory(monthlyHistory, month);
      remainingCommissionCaps.set(
        month,
        plan?.commissionCapAmount !== null &&
          plan?.commissionCapAmount !== undefined
          ? Prisma.Decimal.max(
              new Prisma.Decimal(plan.commissionCapAmount).minus(
                history.commissionDeductedAmount,
              ),
              new Prisma.Decimal(0),
            )
          : null,
      );
    }
    const lineItems = orders.map((order) => {
      const billingMonth = this.toBillingMonth(
        order.paidAt ?? order.createdAt,
        payoutTimezone,
      );
      const netCollectedAmount = order.transactions.reduce(
        (sum, transaction) =>
          transaction.type === PaymentTransactionType.REFUND
            ? sum.minus(transaction.amount)
            : sum.plus(transaction.amount),
        new Prisma.Decimal(0),
      );

      const orderAmount = new Prisma.Decimal(order.totalAmount).toDecimalPlaces(
        2,
      );
      const isPlatformCollected = this.isPlatformCollectedPayoutOrder(order);
      const commissionableAmount = isPlatformCollected
        ? Prisma.Decimal.max(
            Prisma.Decimal.min(orderAmount, netCollectedAmount),
            new Prisma.Decimal(0),
          ).toDecimalPlaces(2)
        : orderAmount;

      const line = this.toWeeklyPayoutOrderLine(
        { ...order, totalAmount: commissionableAmount },
        plan,
        currency,
        specialPayouts.payoutAmountsByOrder.get(order.id) ??
          new Prisma.Decimal(0),
        remainingCommissionCaps.get(billingMonth) ?? null,
      );

      const remainingCommissionCap = remainingCommissionCaps.get(billingMonth);
      if (
        remainingCommissionCap !== null &&
        remainingCommissionCap !== undefined
      ) {
        remainingCommissionCaps.set(
          billingMonth,
          Prisma.Decimal.max(
            remainingCommissionCap.minus(line.platformCommissionAmount),
            new Prisma.Decimal(0),
          ),
        );
      }

      const transactionFeeAmount =
        order.transactionFeePayer === PaymentFeePayer.RESTAURANT
          ? new Prisma.Decimal(order.transactionFeeAmount).toDecimalPlaces(2)
          : new Prisma.Decimal(0);

      return {
        ...line,
        occurredAt: order.paidAt ?? order.createdAt,
        billingMonth,
        totalOrderAmount: commissionableAmount,
        platformCollectedAmount: isPlatformCollected
          ? Prisma.Decimal.max(
              netCollectedAmount,
              new Prisma.Decimal(0),
            ).toDecimalPlaces(2)
          : new Prisma.Decimal(0),
        transactionFeeAmount,
      };
    });
    const totalOrderAmount = lineItems.reduce(
      (sum, item) => sum.plus(item.totalOrderAmount),
      new Prisma.Decimal(0),
    );
    const platformCollectedAmount = lineItems.reduce(
      (sum, item) => sum.plus(item.platformCollectedAmount),
      new Prisma.Decimal(0),
    );
    const restaurantTransactionFeeAmount = lineItems.reduce(
      (sum, item) => sum.plus(item.transactionFeeAmount),
      new Prisma.Decimal(0),
    );
    const vatPercentage = new Prisma.Decimal(plan?.vatPercentage ?? 0);
    const transactionFeeTaxAmount = new Prisma.Decimal(0);
    const previousPayoutAmount = [
      ...specialPayouts.payoutAmountsByOrder.values(),
    ]
      .reduce((sum, amount) => sum.plus(amount), new Prisma.Decimal(0))
      .toDecimalPlaces(2);
    const deductionsBeforeMonthlyFee = restaurantTransactionFeeAmount
      .plus(transactionFeeTaxAmount)
      .plus(previousPayoutAmount)
      .toDecimalPlaces(2);
    const payoutBeforeMonthlyFee = Prisma.Decimal.max(
      platformCollectedAmount.minus(deductionsBeforeMonthlyFee),
      new Prisma.Decimal(0),
    ).toDecimalPlaces(2);
    const ledgerBalance = Prisma.Decimal.max(
      new Prisma.Decimal(walletAccount?.balance ?? 0).toDecimalPlaces(2),
      new Prisma.Decimal(0),
    );
    const availablePayoutBeforeMonthlyFee = Prisma.Decimal.min(
      ledgerBalance,
      payoutBeforeMonthlyFee,
    ).toDecimalPlaces(2);
    const currentMonthHistory = this.getMonthlyBillingHistory(
      monthlyHistory,
      currentBillingMonth,
    );
    const monthlyFeeAmount = this.resolveMonthlyPayoutFee(plan);
    const serviceFeeNetAmount = this.sumDecimalValues(
      lineItems.map((item) => item.platformCommissionAmount),
    );
    const deductedServiceFee = calculateCanonicalServiceFee({
      accruedNetAmount: serviceFeeNetAmount,
      availableAmount: availablePayoutBeforeMonthlyFee,
      taxRatePercentage: vatPercentage,
    });
    const serviceFeeDeductedNetAmount = deductedServiceFee.netAmount;
    const serviceFeeVatAmount = deductedServiceFee.taxAmount;
    const grossServiceFeeAmount = deductedServiceFee.grossAmount;
    const grossAccruedServiceFeeAmount = calculateCanonicalServiceFee({
      accruedNetAmount: serviceFeeNetAmount,
      availableAmount: serviceFeeNetAmount.mul(
        new Prisma.Decimal(1).plus(vatPercentage.div(100)),
      ),
      taxRatePercentage: vatPercentage,
    }).grossAmount;
    const totalDeductionsAmount = deductionsBeforeMonthlyFee
      .plus(grossServiceFeeAmount)
      .toDecimalPlaces(2);
    const calculatedRestaurantPayoutAmount = this.calculateSettlementPayout({
      grossAmount: platformCollectedAmount,
      transactionFeeAmount: restaurantTransactionFeeAmount,
      transactionFeeTaxAmount,
      previousPayoutAmount,
      serviceFeeAmount: serviceFeeDeductedNetAmount,
      serviceFeeTaxAmount: serviceFeeVatAmount,
    });
    const restaurantPayoutAmount = Prisma.Decimal.min(
      ledgerBalance,
      calculatedRestaurantPayoutAmount,
    ).toDecimalPlaces(2);
    const billingPeriodLineItems = lineItems.filter(
      (item) =>
        item.occurredAt >= billingPeriod.from &&
        item.occurredAt < billingPeriod.to,
    );
    const billingPeriodOrderAmount = this.sumDecimalValues(
      billingPeriodLineItems.map((item) => item.totalOrderAmount),
    ).toDecimalPlaces(2);
    const billingPeriodPlatformCollectedAmount = this.sumDecimalValues(
      billingPeriodLineItems.map((item) => item.platformCollectedAmount),
    ).toDecimalPlaces(2);
    const billingPeriodTransactionFeeAmount = this.sumDecimalValues(
      billingPeriodLineItems.map((item) => item.transactionFeeAmount),
    ).toDecimalPlaces(2);
    const billingPeriodPreviousPayoutAmount = this.sumDecimalValues(
      billingPeriodLineItems.map((item) => item.previousPayoutAmount),
    ).toDecimalPlaces(2);
    const billingPeriodServiceFeeNetAmount = this.sumDecimalValues(
      billingPeriodLineItems.map((item) => item.platformCommissionAmount),
    );
    const billingPeriodAvailableBeforeServiceFee = Prisma.Decimal.max(
      billingPeriodPlatformCollectedAmount
        .minus(billingPeriodTransactionFeeAmount)
        .minus(billingPeriodPreviousPayoutAmount),
      new Prisma.Decimal(0),
    ).toDecimalPlaces(2);
    const billingPeriodServiceFee = calculateCanonicalServiceFee({
      accruedNetAmount: billingPeriodServiceFeeNetAmount,
      availableAmount: billingPeriodAvailableBeforeServiceFee,
      taxRatePercentage: vatPercentage,
    });
    const billingPeriodTotalDeductionsAmount = billingPeriodTransactionFeeAmount
      .plus(billingPeriodPreviousPayoutAmount)
      .plus(billingPeriodServiceFee.grossAmount)
      .toDecimalPlaces(2);
    const billingPeriodNetAmount = this.calculateSettlementPayout({
      grossAmount: billingPeriodPlatformCollectedAmount,
      transactionFeeAmount: billingPeriodTransactionFeeAmount,
      transactionFeeTaxAmount: new Prisma.Decimal(0),
      previousPayoutAmount: billingPeriodPreviousPayoutAmount,
      serviceFeeAmount: billingPeriodServiceFee.netAmount,
      serviceFeeTaxAmount: billingPeriodServiceFee.taxAmount,
    });
    const billingPeriodReconciliationDifferenceAmount =
      billingPeriodPlatformCollectedAmount
        .minus(billingPeriodTotalDeductionsAmount)
        .minus(billingPeriodNetAmount)
        .toDecimalPlaces(2);
    const currentPeriodEligiblePayoutAmount = Prisma.Decimal.max(
      billingPeriodPlatformCollectedAmount
        .minus(billingPeriodTransactionFeeAmount)
        .minus(billingPeriodPreviousPayoutAmount),
      new Prisma.Decimal(0),
    ).toDecimalPlaces(2);
    const priorPeriodEligiblePayoutAmount = Prisma.Decimal.max(
      platformCollectedAmount
        .minus(billingPeriodPlatformCollectedAmount)
        .minus(
          restaurantTransactionFeeAmount.minus(
            billingPeriodTransactionFeeAmount,
          ),
        )
        .minus(previousPayoutAmount.minus(billingPeriodPreviousPayoutAmount)),
      new Prisma.Decimal(0),
    ).toDecimalPlaces(2);
    const availabilityAdjustmentAmount = restaurantPayoutAmount
      .minus(currentPeriodEligiblePayoutAmount)
      .minus(priorPeriodEligiblePayoutAmount)
      .toDecimalPlaces(2);
    const availabilityLimitingReason = ledgerBalance.lessThan(
      calculatedRestaurantPayoutAmount,
    )
      ? 'LEDGER_BALANCE_LIMIT'
      : grossServiceFeeAmount.greaterThan(0)
        ? 'SERVICE_FEE_DEDUCTION'
        : availabilityAdjustmentAmount.equals(0)
          ? null
          : 'CROSS_PERIOD_NETTING';
    const successfulOnlineOrders = lineItems.filter((item) =>
      item.platformCollectedAmount.greaterThan(0),
    );
    const successfulRestaurantCollectedOrders = lineItems.filter((item) =>
      item.platformCollectedAmount.equals(0),
    );
    const restaurantCollectedAmount = this.sumDecimalValues(
      successfulRestaurantCollectedOrders.map((item) => item.totalOrderAmount),
    );

    return {
      ordersCount: lineItems.length,
      totalOrderAmount: Number(totalOrderAmount.toDecimalPlaces(2)),
      platformCollectedAmount: Number(
        platformCollectedAmount.toDecimalPlaces(2),
      ),
      platformHeldAmount: Number(platformCollectedAmount.toDecimalPlaces(2)),
      restaurantCollectedAmount: Number(restaurantCollectedAmount),
      successfulOrders: {
        online: {
          count: successfulOnlineOrders.length,
          amount: Number(platformCollectedAmount.toDecimalPlaces(2)),
        },
        restaurantCollected: {
          count: successfulRestaurantCollectedOrders.length,
          amount: Number(restaurantCollectedAmount),
        },
        count: lineItems.length,
        amount: Number(totalOrderAmount.toDecimalPlaces(2)),
      },
      grossAmount: Number(platformCollectedAmount.toDecimalPlaces(2)),
      restaurantTransactionFeeAmount: Number(
        restaurantTransactionFeeAmount.toDecimalPlaces(2),
      ),
      restaurantTransactionFeesTaxIncluded: true,
      /** @deprecated Use serviceFeeDeductedAmount. */
      platformCommissionAmount: Number(grossAccruedServiceFeeAmount),
      platformCommissionDeductedAmount: Number(grossServiceFeeAmount),
      platformCommissionTreatment: 'DEDUCTED_AS_SERVICE_FEE',
      /** @deprecated VAT is included in serviceFeeDeductedAmount. */
      vatPercentage: Number(vatPercentage),
      /** @deprecated VAT is no longer deducted as a separate line item. */
      vatAmount: 0,
      previousPayoutAmount: Number(previousPayoutAmount),
      billingMonth: currentBillingMonth,
      payoutPeriod: billingPeriod,
      /** @deprecated Use payoutPeriod. */
      billingPeriod,
      priorPeriodEligiblePayoutAmount: Number(priorPeriodEligiblePayoutAmount),
      currentPeriodEligiblePayoutAmount: Number(
        currentPeriodEligiblePayoutAmount,
      ),
      availabilityAdjustmentAmount: Number(availabilityAdjustmentAmount),
      availabilityLimitingReason,
      unsettledFrom,
      processingBounds: {
        orderBatchSize: WALLET_PAYOUT_ORDER_BATCH_SIZE,
        maximumOrderBatches: WALLET_PAYOUT_ORDER_MAX_BATCHES,
        maximumOrders:
          WALLET_PAYOUT_ORDER_BATCH_SIZE * WALLET_PAYOUT_ORDER_MAX_BATCHES,
        maximumTransactionsPerOrder: WALLET_PAYOUT_TRANSACTION_MAX_PER_ORDER,
      },
      payoutPeriodSummary: {
        ordersCount: billingPeriodLineItems.length,
        totalOrderAmount: Number(billingPeriodOrderAmount),
        platformCollectedAmount: Number(billingPeriodPlatformCollectedAmount),
        platformHeldAmount: Number(billingPeriodPlatformCollectedAmount),
        restaurantTransactionFeeAmount: Number(
          billingPeriodTransactionFeeAmount,
        ),
        restaurantTransactionFeesTaxIncluded: true,
        platformCommissionAmount: Number(billingPeriodServiceFee.grossAmount),
        /** @deprecated VAT is included in the service fee. */
        vatAmount: 0,
        previousPayoutAmount: Number(billingPeriodPreviousPayoutAmount),
        serviceFeeNetAmount: Number(billingPeriodServiceFeeNetAmount),
        serviceFeeAmount: Number(billingPeriodServiceFee.grossAmount),
        serviceFeeDeductedNetAmount: Number(billingPeriodServiceFee.netAmount),
        serviceFeeDeductedAmount: Number(billingPeriodServiceFee.grossAmount),
        serviceFeeTaxIncluded: true,
        serviceFeeTaxRatePercentage: Number(vatPercentage),
        totalDeductionsAmount: Number(billingPeriodTotalDeductionsAmount),
        currentNetAmount: Number(billingPeriodNetAmount),
        reconciliationDifferenceAmount: Number(
          billingPeriodReconciliationDifferenceAmount,
        ),
      },
      /** @deprecated Use payoutPeriodSummary. */
      billingPeriodSummary: {
        ordersCount: billingPeriodLineItems.length,
        totalOrderAmount: Number(billingPeriodOrderAmount),
        platformCollectedAmount: Number(billingPeriodPlatformCollectedAmount),
        platformCommissionAmount: Number(grossServiceFeeAmount),
        restaurantTransactionFeeAmount: Number(
          billingPeriodTransactionFeeAmount,
        ),
        vatAmount: 0,
        previousPayoutAmount: Number(billingPeriodPreviousPayoutAmount),
      },
      monthlyFeeAmount: Number(monthlyFeeAmount),
      monthlyFeeDeductedBefore: Number(
        currentMonthHistory.monthlyFeeDeductedAmount,
      ),
      serviceFeeNetAmount: Number(serviceFeeNetAmount),
      serviceFeeAmount: Number(grossAccruedServiceFeeAmount),
      serviceFeeDeductedNetAmount: Number(serviceFeeDeductedNetAmount),
      serviceFeeDeductedAmount: Number(grossServiceFeeAmount),
      serviceFeeTaxIncluded: true,
      serviceFeeTaxRatePercentage: Number(vatPercentage),
      monthlyFeeDeductedThisMonth: Number(
        currentMonthHistory.monthlyFeeDeductedAmount,
      ),
      /** @deprecated Subscription plan fees are not payout deductions. */
      monthlyFeeScheduledToDate: Number(monthlyFeeAmount),
      /** @deprecated Use serviceFeeDeductedAmount. */
      monthlyFeeDeductedAmount: 0,
      /** @deprecated VAT is included in the service fee. */
      monthlyFeeVatAmount: 0,
      /** @deprecated Subscription plan fees are billed outside payout settlement. */
      monthlyFeeOutstandingAmount: 0,
      /** @deprecated No fee is deferred to a future payout. */
      monthlyFeeDueNextPayoutAmount: 0,
      /** @deprecated No fee is deferred to a future payout. */
      monthlyFee: { dueNextPayoutAmount: 0 },
      totalDeductionsAmount: Number(totalDeductionsAmount),
      ledgerBalance: Number(ledgerBalance),
      calculatedRestaurantPayoutAmount: Number(
        calculatedRestaurantPayoutAmount,
      ),
      currentNetAmount: Number(calculatedRestaurantPayoutAmount),
      /** @deprecated Use currentNetAmount. */
      currentPeriodNetContributionAmount: Number(
        calculatedRestaurantPayoutAmount,
      ),
      reconciliationDifferenceAmount: 0,
      restaurantPayoutAmount: Number(restaurantPayoutAmount.toDecimalPlaces(2)),
      payoutCycle: plan?.payoutCycle ?? null,
      payoutTimezone,
      nextPayoutAt: plan
        ? (payoutSchedule?.automaticAnchorAt ?? payoutSchedule?.lastFinalizedAt)
          ? nextRestaurantPayoutAt(
              payoutSchedule.automaticAnchorAt ??
                payoutSchedule.lastFinalizedAt!,
              plan.payoutCycle,
              payoutTimezone,
            )
          : this.resolveLastCompletedPayoutPeriod(
              plan.payoutCycle,
              now,
              payoutTimezone,
            ).to
        : null,
      currency,
      activePlan:
        subscription && plan
          ? {
              subscriptionId: subscription.id,
              id: plan.id,
              name: plan.name,
              billingModel: plan.billingModel,
              commissionType: plan.commissionType,
              commissionPercentage: Number(plan.commissionPercentage),
              commissionFixedAmount: Number(plan.commissionFixedAmount),
              commissionCapAmount:
                plan.commissionCapAmount === null
                  ? null
                  : Number(plan.commissionCapAmount),
              vatPercentage: Number(plan.vatPercentage),
              payoutCycle: plan.payoutCycle,
            }
          : null,
    };
  }

  async downloadWeeklyPayoutInvoicePdf(
    user: AuthUserContext,
    query: WeeklyRestaurantPayoutInvoiceQueryDto,
  ) {
    this.ensureSuperAdmin(user);
    const stored = await this.findStoredPayoutInvoice(query);
    let invoice = stored
      ? this.hydrateStoredPayoutInvoiceSnapshot(stored.snapshot)
      : await this.buildWeeklyPayoutInvoice(query);
    if (stored) {
      invoice = await this.enrichStoredPayoutInvoiceForRendering(invoice);
    }
    const content = this.generateWeeklyPayoutInvoicePdf(
      invoice,
      query.locale ??
        (('locale' in invoice ? invoice.locale : undefined) as
          | 'en'
          | 'de'
          | undefined) ??
        'en',
    );
    if (stored) {
      await this.invoiceRecordsService?.recordDownload(stored.id, user.uid);
    }

    return {
      fileName: this.buildPayoutExportFileName(invoice),
      mimeType: 'application/pdf',
      metadata: {
        shopId: invoice.shopId ?? invoice.restaurant.id,
        periodFrom: this.formatPayoutExportDate(
          invoice.period.from,
          invoice.restaurant.timezone,
        ),
        periodTo: this.formatPayoutExportDate(
          new Date(invoice.period.to.getTime() - 1),
          invoice.restaurant.timezone,
        ),
      },
      content,
    };
  }

  generateStoredInvoicePdf(
    kind: GeneratedInvoiceKind,
    snapshot: Prisma.JsonValue,
    requestedLocale?: 'en' | 'de',
  ) {
    if (kind === GeneratedInvoiceKind.SUBSCRIPTION) {
      const invoice = snapshot as unknown as Awaited<
        ReturnType<PackagePlansService['buildSubscriptionInvoice']>
      >;
      const payoutActivity = invoice.payoutActivity ?? {
        currency: invoice.totals.currency,
        summary: {
          requestedCount: 0,
          requestedAmount: 0,
          approvedCount: 0,
          approvedAmount: 0,
          rejectedCount: 0,
          rejectedAmount: 0,
          paidCount: 0,
          paidAmount: 0,
        },
        requests: [],
      };
      const hydratedInvoice = {
        ...invoice,
        issuedAt: this.parseStoredInvoiceDate(invoice.issuedAt),
        dueAt: this.parseStoredInvoiceDate(invoice.dueAt),
        servicePeriod: {
          from: this.parseStoredInvoiceDate(invoice.servicePeriod.from),
          to: this.parseStoredInvoiceDate(invoice.servicePeriod.to),
        },
        orderBreakdown: {
          ...invoice.orderBreakdown,
          orders: invoice.orderBreakdown.orders.map((order) => ({
            ...order,
            date: this.parseStoredInvoiceDate(order.date),
          })),
        },
        payoutActivity: {
          ...payoutActivity,
          requests: payoutActivity.requests.map((request) => ({
            ...request,
            requestedAt: this.parseStoredInvoiceDate(request.requestedAt),
            approvedAt: request.approvedAt
              ? this.parseStoredInvoiceDate(request.approvedAt)
              : null,
            rejectedAt: request.rejectedAt
              ? this.parseStoredInvoiceDate(request.rejectedAt)
              : null,
            paidAt: request.paidAt
              ? this.parseStoredInvoiceDate(request.paidAt)
              : null,
          })),
        },
      };

      return Promise.resolve(
        this.generateSubscriptionInvoicePdf(hydratedInvoice),
      );
    }

    if (kind === GeneratedInvoiceKind.WEEKLY_PAYOUT) {
      const hydratedInvoice = this.hydrateStoredPayoutInvoiceSnapshot(
        snapshot,
        true,
      );

      const persistedLocale =
        'locale' in hydratedInvoice &&
        (hydratedInvoice.locale === 'en' || hydratedInvoice.locale === 'de')
          ? hydratedInvoice.locale
          : undefined;
      return Promise.resolve(
        this.generateWeeklyPayoutInvoicePdf(
          hydratedInvoice,
          requestedLocale ?? persistedLocale ?? 'en',
        ),
      );
    }

    throw new BadRequestException('Stored invoice kind is not supported');
  }

  async generateManualPayoutInvoice(
    user: AuthUserContext,
    dto: GenerateManualPayoutInvoiceDto,
  ) {
    this.ensureSuperAdmin(user);
    const periodFrom = new Date(dto.periodStart);
    const periodTo = new Date(dto.periodEnd);
    if (
      Number.isNaN(periodFrom.getTime()) ||
      Number.isNaN(periodTo.getTime()) ||
      periodFrom >= periodTo
    ) {
      throw new BadRequestException(
        'MANUAL_PAYOUT_PERIOD_INVALID: periodStart must precede periodEnd',
      );
    }
    if (periodTo.getTime() - periodFrom.getTime() > 31 * 24 * 60 * 60 * 1000) {
      throw new BadRequestException(
        'MANUAL_PAYOUT_PERIOD_TOO_LARGE: maximum period is 31 days',
      );
    }
    if (!dto.reason.trim()) {
      throw new BadRequestException('MANUAL_PAYOUT_REASON_REQUIRED');
    }
    if (dto.overrideDuplicateWindow && !dto.overrideReason?.trim()) {
      throw new BadRequestException('MANUAL_PAYOUT_OVERRIDE_REASON_REQUIRED');
    }

    const sourceKey = [
      'payout',
      'manual',
      dto.restaurantId,
      dto.idempotencyKey,
    ].join(':');
    const existing =
      await this.packagePlansRepository.findFinalizedPayoutInvoice(sourceKey);
    if (existing) {
      this.assertManualPayoutReplayMatches(
        existing,
        periodFrom,
        periodTo,
        dto.locale,
      );
      return {
        data: {
          invoiceId: existing.id,
          id: existing.id,
          invoiceNumber: existing.invoiceNumber,
          status: existing.status,
          createdAt: existing.createdAt.toISOString(),
          replayed: true,
          dryRun: false,
        },
        message: 'Manual payout invoice idempotent replay',
      };
    }

    const overlap =
      await this.packagePlansRepository.findOverlappingFinalizedPayoutInvoice({
        restaurantId: dto.restaurantId,
        periodFrom,
        periodTo,
        excludeSourceKey: sourceKey,
      });
    if (overlap && !(dto.dryRun && dto.overrideDuplicateWindow)) {
      throw new ConflictException(
        'MANUAL_PAYOUT_WINDOW_CONFLICT: finalized payout window overlaps existing invoice',
      );
    }
    if (dto.overrideDuplicateWindow && !dto.dryRun) {
      throw new ConflictException(
        'MANUAL_PAYOUT_OVERRIDE_PREVIEW_ONLY: finalized payout windows are immutable',
      );
    }

    const buildSnapshot = async () => {
      const invoice = await this.buildWeeklyPayoutInvoice({
        restaurantId: dto.restaurantId,
        fromDate: periodFrom.toISOString(),
        toDate: periodTo.toISOString(),
      });
      return {
        ...invoice,
        sourceKey,
        locale: dto.locale,
        generation: {
          source: 'MANUAL' as const,
          actorId: user.uid,
          idempotencyKey: dto.idempotencyKey,
          reason: dto.reason.trim(),
          overrideDuplicateWindow: Boolean(dto.overrideDuplicateWindow),
          overrideReason: dto.overrideReason?.trim() ?? null,
        },
      };
    };

    if (dto.dryRun) {
      const invoice = await buildSnapshot();
      return {
        data: {
          dryRun: true,
          replayed: false,
          overlap: overlap ?? null,
          invoice,
        },
        message: 'Manual payout invoice preview generated',
      };
    }

    const lockToken = randomUUID();
    const schedule =
      await this.packagePlansRepository.acquireRestaurantPayoutSchedule({
        restaurantId: dto.restaurantId,
        lockToken,
        now: new Date(),
        lockExpiresAt: new Date(Date.now() + 15 * 60 * 1000),
      });
    if (!schedule) {
      throw new ConflictException(
        'MANUAL_PAYOUT_FINALIZATION_CONFLICT: restaurant payout is locked',
      );
    }

    try {
      const replay =
        await this.packagePlansRepository.findFinalizedPayoutInvoice(sourceKey);
      if (replay) {
        this.assertManualPayoutReplayMatches(
          replay,
          periodFrom,
          periodTo,
          dto.locale,
        );
        await this.packagePlansRepository.releaseRestaurantPayoutSchedule(
          dto.restaurantId,
          lockToken,
        );
        return {
          data: {
            invoiceId: replay.id,
            id: replay.id,
            invoiceNumber: replay.invoiceNumber,
            status: replay.status,
            createdAt: replay.createdAt.toISOString(),
            replayed: true,
            dryRun: false,
          },
          message: 'Manual payout invoice idempotent replay',
        };
      }
      if (
        schedule.lastFinalizedAt &&
        schedule.lastFinalizedAt.getTime() !== periodFrom.getTime()
      ) {
        throw new ConflictException(
          'MANUAL_PAYOUT_NON_CONTIGUOUS_PERIOD: periodStart must equal the last finalized payout boundary',
        );
      }
      const lockedOverlap =
        await this.packagePlansRepository.findOverlappingFinalizedPayoutInvoice(
          {
            restaurantId: dto.restaurantId,
            periodFrom,
            periodTo,
            excludeSourceKey: sourceKey,
          },
        );
      if (lockedOverlap) {
        throw new ConflictException(
          'MANUAL_PAYOUT_WINDOW_CONFLICT: finalized payout window overlaps existing invoice',
        );
      }

      const invoice = await buildSnapshot();
      const finalized = await this.persistWeeklyPayoutInvoice(user, invoice, {
        status: GeneratedInvoiceStatus.SENT,
        lockToken,
        finalizedAt: periodTo,
        automaticPayoutEligible: false,
        auditMetadata: invoice.generation,
      });
      if (!finalized) {
        throw new InternalServerErrorException(
          'Payout invoice persistence is not configured',
        );
      }
      return {
        data: {
          invoiceId: finalized.invoice.id,
          id: finalized.invoice.id,
          invoiceNumber: invoice.invoiceNumber,
          status: finalized.invoice.status,
          createdAt: finalized.invoice.createdAt.toISOString(),
          replayed: !finalized.created,
          dryRun: false,
          locale: dto.locale,
        },
        message: 'Manual payout invoice finalized',
      };
    } catch (error) {
      await this.packagePlansRepository.releaseRestaurantPayoutSchedule(
        dto.restaurantId,
        lockToken,
      );
      throw error;
    }
  }

  async generatePayoutInvoice(
    user: AuthUserContext,
    dto: GeneratePayoutInvoiceDto,
    headerIdempotencyKey?: string,
  ) {
    this.ensureSuperAdmin(user);
    if (!headerIdempotencyKey) {
      throw new BadRequestException('IDEMPOTENCY_KEY_HEADER_REQUIRED');
    }
    if (headerIdempotencyKey !== dto.idempotencyKey) {
      throw new BadRequestException('IDEMPOTENCY_KEY_MISMATCH');
    }
    if (
      !dto.period ||
      typeof dto.period.from !== 'string' ||
      typeof dto.period.to !== 'string'
    ) {
      throw new BadRequestException('MANUAL_PAYOUT_PERIOD_INVALID');
    }

    const result = await this.generateManualPayoutInvoice(user, {
      restaurantId: dto.restaurantId,
      periodStart: dto.period.from,
      periodEnd: dto.period.to,
      locale: dto.locale,
      idempotencyKey: dto.idempotencyKey,
      reason: 'Superadmin manual invoice generation',
    });
    return {
      data: {
        id: result.data.id,
        invoiceNumber: result.data.invoiceNumber,
        status: result.data.status,
        createdAt: result.data.createdAt,
      },
    };
  }

  private assertManualPayoutReplayMatches(
    invoice: {
      periodFrom: Date | null;
      periodTo: Date | null;
      snapshot: Prisma.JsonValue;
    },
    periodFrom: Date,
    periodTo: Date,
    locale: 'en' | 'de',
  ) {
    const snapshot = invoice.snapshot;
    const persistedLocale =
      snapshot &&
      typeof snapshot === 'object' &&
      !Array.isArray(snapshot) &&
      'locale' in snapshot
        ? snapshot.locale
        : undefined;
    if (
      invoice.periodFrom?.getTime() !== periodFrom.getTime() ||
      invoice.periodTo?.getTime() !== periodTo.getTime() ||
      (persistedLocale !== undefined && persistedLocale !== locale)
    ) {
      throw new ConflictException('IDEMPOTENCY_KEY_PAYLOAD_CONFLICT');
    }
  }

  async sendWeeklyPayoutInvoiceEmail(
    user: AuthUserContext,
    dto: SendWeeklyRestaurantPayoutInvoiceDto,
  ) {
    this.ensureSuperAdmin(user);
    const boundaryTo = dto.toDate ? new Date(dto.toDate) : new Date();
    const supportsScheduleLock =
      typeof this.packagePlansRepository.acquireRestaurantPayoutSchedule ===
      'function';
    const lockToken = randomUUID();
    const schedule = supportsScheduleLock
      ? await this.packagePlansRepository.acquireRestaurantPayoutSchedule({
          restaurantId: dto.restaurantId,
          lockToken,
          now: boundaryTo,
          lockExpiresAt: new Date(boundaryTo.getTime() + 15 * 60 * 1000),
        })
      : null;
    if (supportsScheduleLock && !schedule) {
      throw new BadRequestException(
        'A payout is already being finalized for this restaurant',
      );
    }
    const periodFrom =
      (dto.fromDate
        ? new Date(dto.fromDate)
        : (schedule?.eligibleFromAt ?? schedule?.lastFinalizedAt)) ??
      (await this.resolveInitialManualPayoutStart(
        dto.restaurantId,
        boundaryTo,
      ));
    const legacySourceKey = this.buildRegularPayoutSourceKey(
      dto.restaurantId,
      periodFrom,
      boundaryTo,
    );
    const overlap =
      await this.packagePlansRepository.findOverlappingFinalizedPayoutInvoice({
        restaurantId: dto.restaurantId,
        periodFrom,
        periodTo: boundaryTo,
        excludeSourceKey: legacySourceKey,
      });
    if (
      overlap ||
      (schedule?.lastFinalizedAt &&
        schedule.lastFinalizedAt.getTime() !== periodFrom.getTime())
    ) {
      if (supportsScheduleLock) {
        await this.packagePlansRepository.releaseRestaurantPayoutSchedule(
          dto.restaurantId,
          lockToken,
        );
      }
      throw new ConflictException(
        'MANUAL_PAYOUT_WINDOW_CONFLICT: payout periods must be contiguous and non-overlapping',
      );
    }
    const invoice = await this.buildWeeklyPayoutInvoice({
      ...dto,
      fromDate: periodFrom.toISOString(),
      toDate: boundaryTo.toISOString(),
    });
    const recipientEmail = invoice.restaurant.billingEmail;

    if (!recipientEmail) {
      if (supportsScheduleLock) {
        await this.packagePlansRepository.releaseRestaurantPayoutSchedule(
          dto.restaurantId,
          lockToken,
        );
      }
      throw new BadRequestException(
        'Approved primary Business Owner info email is required to send payout invoice',
      );
    }
    this.assertCanonicalRecipientOverride(dto.email, recipientEmail);

    const fileName = `${invoice.invoiceNumber}.pdf`;
    let finalized: Awaited<
      ReturnType<PackagePlansService['persistWeeklyPayoutInvoice']>
    >;
    try {
      finalized = await this.persistWeeklyPayoutInvoice(user, invoice, {
        status: GeneratedInvoiceStatus.SENT,
        recipientEmail,
        lockToken: supportsScheduleLock ? lockToken : undefined,
        finalizedAt: boundaryTo,
      });
      if (!finalized) {
        throw new InternalServerErrorException(
          'Payout invoice persistence is not configured',
        );
      }
    } catch (error) {
      if (supportsScheduleLock) {
        await this.packagePlansRepository.releaseRestaurantPayoutSchedule(
          dto.restaurantId,
          lockToken,
        );
      }
      throw error;
    }

    const finalizedInvoice = this.hydrateStoredPayoutInvoiceSnapshot(
      finalized.invoice.snapshot,
    );
    let emailDeliveryState = this.mailerService ? 'SENT' : 'PENDING';
    if (this.mailerService) {
      try {
        await this.deliverWeeklyPayoutInvoice(
          user,
          finalizedInvoice,
          recipientEmail,
          finalized.invoice.id,
        );
      } catch {
        emailDeliveryState = 'UNKNOWN';
      }
    }

    return {
      data: {
        invoiceNumber: invoice.invoiceNumber,
        restaurantId: invoice.restaurant.id,
        sentTo: recipientEmail,
        fileName,
        mimeType: 'application/pdf',
        emailDeliveryState,
      },
      message:
        emailDeliveryState === 'SENT'
          ? 'Payout invoice finalized and sent successfully'
          : emailDeliveryState === 'PENDING'
            ? 'Payout invoice finalized; email delivery remains pending'
            : 'Payout invoice finalized; email delivery requires reconciliation',
    };
  }

  async persistSpecialPayoutInvoiceForPaidRequest(input: {
    payoutRequestId: string;
    tenantId: string;
    restaurantId: string;
    amount: Prisma.Decimal;
    currency: string;
    paidBy: string;
    paidAt: Date;
    scheduleLock?: {
      lockToken: string;
      eligibleFromAt: Date | null;
      lastFinalizedAt: Date | null;
    };
  }) {
    if (!this.invoiceRecordsService) return null;

    const supportsScheduleLock =
      typeof this.packagePlansRepository.acquireRestaurantPayoutSchedule ===
      'function';
    const lockToken = input.scheduleLock?.lockToken ?? randomUUID();
    const schedule =
      input.scheduleLock ??
      (supportsScheduleLock
        ? await this.packagePlansRepository.acquireRestaurantPayoutSchedule({
            restaurantId: input.restaurantId,
            lockToken,
            now: input.paidAt,
            lockExpiresAt: new Date(input.paidAt.getTime() + 15 * 60 * 1000),
          })
        : null);
    if (supportsScheduleLock && !schedule) return null;

    const periodTo = new Date(input.paidAt.getTime() + 1);
    const periodFrom =
      schedule?.eligibleFromAt ??
      schedule?.lastFinalizedAt ??
      (await this.resolveInitialManualPayoutStart(
        input.restaurantId,
        periodTo,
      ));
    const sourceKey = [
      'payout',
      'special',
      input.restaurantId,
      input.payoutRequestId,
    ].join(':');
    if (
      await this.invoiceRecordsService.hasRecord?.(
        GeneratedInvoiceKind.WEEKLY_PAYOUT,
        sourceKey,
      )
    ) {
      if (supportsScheduleLock) {
        await this.packagePlansRepository.releaseRestaurantPayoutSchedule(
          input.restaurantId,
          lockToken,
        );
      }
      return null;
    }
    const invoice = await this.buildWeeklyPayoutInvoice({
      restaurantId: input.restaurantId,
      fromDate: periodFrom.toISOString(),
      toDate: periodTo.toISOString(),
    });
    let remaining = input.amount.toDecimalPlaces(2);
    const lineItems = [];

    for (const lineItem of invoice.lineItems) {
      if (remaining.lessThanOrEqualTo(0)) break;

      const available = new Prisma.Decimal(
        lineItem.restaurantPayoutAmount,
      ).toDecimalPlaces(2);
      const payoutAmount = Prisma.Decimal.min(available, remaining);
      if (payoutAmount.lessThanOrEqualTo(0)) continue;

      lineItems.push({
        ...lineItem,
        grossAmount: Number(payoutAmount),
        platformCommissionAmount: 0,
        platformCommissionDeductedAmount: 0,
        transactionFeeAmount: 0,
        vatAmount: 0,
        previousPayoutAmount: 0,
        monthlyFeeAmount: 0,
        monthlyFeeVatAmount: 0,
        serviceFeeDeductedNetAmount: 0,
        serviceFeeDeductedAmount: 0,
        totalDeductionsAmount: 0,
        reconciliationDifferenceAmount: 0,
        restaurantPayoutAmount: Number(payoutAmount),
      });
      remaining = remaining.minus(payoutAmount);
    }

    if (lineItems.length === 0) {
      if (supportsScheduleLock) {
        await this.packagePlansRepository.releaseRestaurantPayoutSchedule(
          input.restaurantId,
          lockToken,
        );
      }
      return null;
    }

    const specialInvoice = {
      ...invoice,
      invoiceNumber: this.buildSpecialPayoutInvoiceNumber(
        input.restaurantId,
        input.payoutRequestId,
        input.paidAt,
      ),
      issuedAt: input.paidAt,
      period: {
        from:
          schedule?.eligibleFromAt ??
          schedule?.lastFinalizedAt ??
          invoice.period.from,
        to: input.paidAt,
      },
      lineItems,
      monthlyBilling: {
        months: invoice.monthlyBilling.months.map((rawMonth) => {
          const month = rawMonth as Record<string, number | string | null>;
          const commissionBefore = Number(month.commissionDeductedBefore ?? 0);
          const monthlyFeeBefore = Number(month.monthlyFeeDeductedBefore ?? 0);
          const monthlyFeeAmount = Number(month.monthlyFeeAmount ?? 0);
          const commissionCap =
            month.commissionCapAmount === null
              ? null
              : Number(month.commissionCapAmount ?? 0);
          return {
            ...month,
            commissionDeductedThisPayout: 0,
            commissionDeductedThisMonth: commissionBefore,
            commissionCapRemaining:
              commissionCap === null
                ? null
                : Math.max(commissionCap - commissionBefore, 0),
            monthlyFeeScheduledToDate: monthlyFeeBefore,
            monthlyFeeDeductedThisPayout: 0,
            monthlyFeeDeductedThisMonth: monthlyFeeBefore,
            monthlyFeeOutstandingAmount: Math.max(
              monthlyFeeAmount - monthlyFeeBefore,
              0,
            ),
          };
        }),
      },
      sourceKey,
      payoutRequestId: input.payoutRequestId,
      totals: {
        ordersCount: lineItems.length,
        totalOrderAmount: lineItems.reduce(
          (sum, item) => sum + Number(item.totalOrderAmount),
          0,
        ),
        grossAmount: lineItems.reduce(
          (sum, item) => sum + Number(item.grossAmount),
          0,
        ),
        platformCollectedAmount: lineItems.reduce(
          (sum, item) => sum + Number(item.grossAmount),
          0,
        ),
        platformCommissionNetAmount: 0,
        platformCommissionAmount: 0,
        platformCommissionDeductedAmount: 0,
        platformCommissionTreatment: 'BILLED_SEPARATELY_NOT_DEDUCTED' as const,
        platformCommissionTaxIncluded: true,
        restaurantTransactionFeeNetAmount: 0,
        restaurantTransactionFeeAmount: 0,
        restaurantTransactionFeesTaxIncluded: true,
        taxRatePercentage: invoice.totals.taxRatePercentage,
        previousPayoutAmount: lineItems.reduce(
          (sum, item) => sum + Number(item.previousPayoutAmount),
          0,
        ),
        serviceFeeNetAmount: 0,
        serviceFeeAmount: 0,
        serviceFeeDeductedNetAmount: 0,
        serviceFeeDeductedAmount: 0,
        serviceFeeTaxIncluded: true,
        totalDeductionsAmount: 0,
        restaurantPayoutAmount: lineItems.reduce(
          (sum, item) => sum + Number(item.restaurantPayoutAmount),
          0,
        ),
        reconciliationDifferenceAmount: lineItems.reduce(
          (sum, item) => sum + Number(item.reconciliationDifferenceAmount),
          0,
        ),
        currency: input.currency,
      },
      note: 'Special restaurant payout completed before the normal scheduled payout. These paid amounts remain excluded from the next scheduled payout invoice.',
    };

    await this.persistWeeklyPayoutInvoice(
      { uid: input.paidBy, role: UserRoleEnum.SUPER_ADMIN } as AuthUserContext,
      specialInvoice,
      {
        status: GeneratedInvoiceStatus.SENT,
        lockToken: supportsScheduleLock ? lockToken : undefined,
        finalizedAt: input.paidAt,
        automaticPayoutEligible: false,
      },
    );

    return specialInvoice;
  }

  async acquireRestaurantPayoutCompletionLock(
    restaurantId: string,
    now = new Date(),
  ) {
    const lockToken = randomUUID();
    const schedule =
      await this.packagePlansRepository.acquireRestaurantPayoutSchedule({
        restaurantId,
        lockToken,
        now,
        lockExpiresAt: new Date(now.getTime() + 15 * 60 * 1000),
      });
    return schedule ? { ...schedule, lockToken } : null;
  }

  async releaseRestaurantPayoutCompletionLock(
    restaurantId: string,
    lockToken: string,
  ) {
    await this.packagePlansRepository.releaseRestaurantPayoutSchedule(
      restaurantId,
      lockToken,
    );
  }

  async emailDueSubscriptionInvoices(now = new Date()) {
    this.ensureInvoiceAutomationConfigured();
    const systemUser = this.systemInvoiceUser();
    const subscriptions =
      await this.packagePlansRepository.listDueSubscriptions(now);
    const results = { sent: 0, skipped: 0 };

    for (const subscription of subscriptions) {
      const invoice = await this.buildSubscriptionInvoice(subscription.id);
      const sourceKey = this.buildSubscriptionInvoiceSourceKey(invoice);

      if (
        await this.invoiceRecordsService?.hasEmailed?.(
          GeneratedInvoiceKind.SUBSCRIPTION,
          sourceKey,
        )
      ) {
        await this.advanceSubscriptionBillingCursor(invoice);
        await this.markInvoiceOneTimeDeductionsApplied(invoice, now);
        results.skipped += 1;
        continue;
      }

      const settledInvoice = await this.settleSubscriptionInvoiceFromWallet(
        systemUser,
        invoice,
      );
      const recipientEmail = settledInvoice.restaurant?.billingEmail;

      if (settledInvoice.totals.amountDue <= 0) {
        await this.persistSubscriptionInvoice(systemUser, settledInvoice);
        await this.advanceSubscriptionBillingCursor(
          settledInvoice,
          PaymentStatus.PAID,
        );
        await this.markInvoiceOneTimeDeductionsApplied(settledInvoice, now);
        continue;
      }

      if (!recipientEmail) {
        await this.persistSubscriptionInvoice(systemUser, settledInvoice);
        await this.advanceSubscriptionBillingCursor(settledInvoice);
        await this.markInvoiceOneTimeDeductionsApplied(settledInvoice, now);
        results.skipped += 1;
        continue;
      }

      await this.deliverSubscriptionInvoice(
        systemUser,
        settledInvoice,
        recipientEmail,
      );
      await this.advanceSubscriptionBillingCursor(settledInvoice);
      await this.markInvoiceOneTimeDeductionsApplied(settledInvoice, now);
      results.sent += 1;
    }

    return results;
  }

  private async settleSubscriptionInvoiceFromWallet(
    user: AuthUserContext,
    invoice: Awaited<
      ReturnType<PackagePlansService['buildSubscriptionInvoice']>
    >,
  ) {
    if (!invoice.restaurant || invoice.totals.amountDue <= 0) {
      return invoice;
    }

    if (
      typeof this.packagePlansRepository.settleSubscriptionInvoiceFromWallet !==
      'function'
    ) {
      return invoice;
    }

    const settlement =
      await this.packagePlansRepository.settleSubscriptionInvoiceFromWallet({
        tenantId: invoice.tenant.id,
        restaurantId: invoice.restaurant.id,
        subscriptionId: invoice.subscriptionId,
        settlementKey: this.buildSubscriptionInvoiceSourceKey(invoice),
        invoiceNumber: invoice.invoiceNumber,
        amountDue: new Prisma.Decimal(invoice.totals.amountDue).toDecimalPlaces(
          2,
        ),
        currency: invoice.totals.currency,
        periodFrom: invoice.servicePeriod.from,
        periodTo: invoice.servicePeriod.to,
        createdBy: user.uid,
      });
    const walletSettlementAmount = settlement.appliedAmount
      .toDecimalPlaces(2)
      .toNumber();

    if (walletSettlementAmount <= 0) {
      return invoice;
    }

    const amountDue = Number(
      (invoice.totals.amountDue - walletSettlementAmount).toFixed(2),
    );

    return {
      ...invoice,
      lineItems: [
        ...invoice.lineItems,
        {
          description: 'Restaurant wallet settlement applied',
          quantity: 1,
          unitPrice: -walletSettlementAmount,
          amount: -walletSettlementAmount,
        },
      ],
      totals: {
        ...invoice.totals,
        walletSettlementAmount,
        amountDue,
        totalAmount: amountDue,
      },
      settlement: {
        walletAppliedAmount: walletSettlementAmount,
        remainingDueAmount: amountDue,
        walletAccountId: settlement.walletAccountId,
        walletTransactionId: settlement.walletTransactionId,
        balanceAfter:
          settlement.balanceAfter?.toDecimalPlaces(2).toNumber() ?? null,
        settledAt: new Date().toISOString(),
      },
    };
  }

  private async markInvoiceOneTimeDeductionsApplied(
    invoice: Awaited<
      ReturnType<PackagePlansService['buildSubscriptionInvoice']>
    >,
    appliedAt: Date,
  ) {
    const deductionIds = invoice.deductions
      .filter((item) => item.type === SubscriptionDeductionType.ONE_TIME)
      .map((item) => item.id);

    if (deductionIds.length) {
      await this.packagePlansRepository.markOneTimeDeductionsApplied(
        deductionIds,
        appliedAt,
      );
    }
  }

  async listPayoutInvoiceEmailReconciliations(user: AuthUserContext) {
    this.ensureSuperAdmin(user);
    const items =
      await this.packagePlansRepository.listPayoutInvoiceEmailsRequiringReconciliation(
        100,
      );
    return { data: items, meta: { limit: 100 } };
  }

  async reconcilePayoutInvoiceEmail(
    user: AuthUserContext,
    generatedInvoiceId: string,
    dto: ReconcilePayoutInvoiceEmailDto,
  ) {
    this.ensureSuperAdmin(user);
    const reconciled =
      await this.packagePlansRepository.reconcilePayoutInvoiceEmail({
        generatedInvoiceId,
        action: dto.action,
        actorId: user.uid,
        reconciledAt: new Date(),
        note: dto.note,
      });
    if (!reconciled) {
      throw new BadRequestException(
        'Payout email is not awaiting reconciliation or was already reconciled',
      );
    }

    if (dto.action === PayoutInvoiceEmailReconciliationAction.RESEND) {
      const invoice = this.hydrateStoredPayoutInvoiceSnapshot(
        reconciled.generatedInvoice.snapshot,
      );
      const restaurant =
        await this.packagePlansRepository.findRestaurantPayoutScope(
          invoice.restaurant.id,
        );
      const recipientEmail = restaurant
        ? this.resolveRestaurantPayoutEmail(restaurant)
        : null;
      if (!recipientEmail) {
        throw new BadRequestException(
          'Approved primary Business Owner info email is required to resend payout invoice',
        );
      }
      const sent = await this.deliverWeeklyPayoutInvoice(
        user,
        invoice,
        recipientEmail,
        generatedInvoiceId,
      );
      if (!sent) {
        throw new BadRequestException(
          'Payout email resend was claimed by another worker',
        );
      }
    }

    return {
      data: {
        generatedInvoiceId,
        action: dto.action,
        deliveryState:
          dto.action === PayoutInvoiceEmailReconciliationAction.DELIVERED ||
          dto.action === PayoutInvoiceEmailReconciliationAction.RESEND
            ? 'SENT'
            : 'RETRY_WAIT',
        providerMessageKey: reconciled.providerMessageKey,
      },
    };
  }

  async retryDuePayoutInvoiceEmails(now = new Date()) {
    this.ensureInvoiceAutomationConfigured();
    const reconciled =
      await this.packagePlansRepository.reconcileExpiredPayoutInvoiceEmailClaims(
        now,
        100,
      );
    const due = await this.packagePlansRepository.listDuePayoutInvoiceEmails(
      now,
      100,
    );
    const results = {
      sent: 0,
      failed: 0,
      skipped: 0,
      unknown: reconciled.unknown,
      recovered: reconciled.retryable,
    };
    const systemUser = this.systemInvoiceUser();

    for (const item of due) {
      try {
        const invoice = this.hydrateStoredPayoutInvoiceSnapshot(
          item.generatedInvoice.snapshot,
        );
        const sent = await this.deliverWeeklyPayoutInvoice(
          systemUser,
          invoice,
          item.recipientEmail,
          item.generatedInvoiceId,
        );
        if (sent) results.sent += 1;
        else results.skipped += 1;
      } catch {
        results.failed += 1;
      }
    }

    return results;
  }

  async emailDuePayoutInvoices(now = new Date()) {
    this.ensureInvoiceAutomationConfigured();
    const systemUser = this.systemInvoiceUser();
    const results = { sent: 0, skipped: 0 };
    let cursor: string | undefined;

    while (true) {
      const subscriptions =
        await this.packagePlansRepository.listActiveRestaurantSubscriptionsForPayouts(
          cursor,
          100,
        );
      if (subscriptions.length === 0) break;
      for (const subscription of subscriptions) {
        if (!subscription.restaurantId) {
          results.skipped += 1;
          continue;
        }

        const plan = this.resolveSubscriptionInvoicePlan(subscription);
        const restaurant =
          await this.packagePlansRepository.findRestaurantPayoutScope(
            subscription.restaurantId,
          );
        if (!restaurant) {
          results.skipped += 1;
          continue;
        }
        const supportsScheduleLock =
          typeof this.packagePlansRepository.acquireRestaurantPayoutSchedule ===
          'function';
        const lockToken = randomUUID();
        const schedule = supportsScheduleLock
          ? await this.packagePlansRepository.acquireRestaurantPayoutSchedule({
              restaurantId: subscription.restaurantId,
              lockToken,
              now,
              lockExpiresAt: new Date(now.getTime() + 15 * 60 * 1000),
            })
          : null;
        if (supportsScheduleLock && !schedule) {
          results.skipped += 1;
          continue;
        }

        const timezone = this.resolveRestaurantPayoutTimezone(restaurant);
        const fallbackPeriod = this.resolveLastCompletedPayoutPeriod(
          plan.payoutCycle,
          now,
          timezone,
        );
        const automaticAnchorAt =
          schedule?.automaticAnchorAt ?? schedule?.lastFinalizedAt;
        const nextAutomaticAt = automaticAnchorAt
          ? nextRestaurantPayoutAt(
              automaticAnchorAt,
              plan.payoutCycle,
              timezone,
            )
          : fallbackPeriod.to;
        if (automaticAnchorAt && now < nextAutomaticAt) {
          await this.packagePlansRepository.releaseRestaurantPayoutSchedule(
            subscription.restaurantId,
            lockToken,
          );
          results.skipped += 1;
          continue;
        }
        const automaticPeriodFrom = automaticAnchorAt
          ? automaticAnchorAt
          : fallbackPeriod.from;
        const period = {
          from:
            schedule?.eligibleFromAt &&
            schedule.eligibleFromAt > automaticPeriodFrom
              ? schedule.eligibleFromAt
              : automaticPeriodFrom,
          to: nextAutomaticAt,
        };

        try {
          const invoice = await this.buildWeeklyPayoutInvoice({
            restaurantId: subscription.restaurantId,
            fromDate: period.from.toISOString(),
            toDate: period.to.toISOString(),
          });
          const recipientEmail = invoice.restaurant.billingEmail;
          const sourceKey = this.buildWeeklyPayoutInvoiceSourceKey(invoice);
          const hasPayoutActivity =
            invoice.lineItems.length > 0 ||
            invoice.totals.platformCommissionAmount > 0 ||
            invoice.totals.restaurantTransactionFeeAmount > 0 ||
            invoice.totals.previousPayoutAmount > 0 ||
            invoice.totals.serviceFeeAmount > 0;

          if (!hasPayoutActivity) {
            if (supportsScheduleLock) {
              await this.packagePlansRepository.finalizeRestaurantPayoutSchedule(
                {
                  restaurantId: subscription.restaurantId,
                  lockToken,
                  finalizedAt: period.to,
                },
              );
            }
            results.skipped += 1;
            continue;
          }
          const legacyHasRecord =
            typeof this.packagePlansRepository.findFinalizedPayoutInvoice !==
              'function' &&
            Boolean(
              await this.invoiceRecordsService?.hasRecord?.(
                GeneratedInvoiceKind.WEEKLY_PAYOUT,
                sourceKey,
              ),
            );
          if (legacyHasRecord) {
            if (supportsScheduleLock) {
              await this.packagePlansRepository.releaseRestaurantPayoutSchedule(
                subscription.restaurantId,
                lockToken,
              );
            }
            results.skipped += 1;
            continue;
          }
          const stored =
            typeof this.packagePlansRepository.findFinalizedPayoutInvoice ===
            'function'
              ? await this.packagePlansRepository.findFinalizedPayoutInvoice(
                  sourceKey,
                )
              : null;
          if (stored) {
            if (supportsScheduleLock) {
              await this.packagePlansRepository.releaseRestaurantPayoutSchedule(
                subscription.restaurantId,
                lockToken,
              );
            }
            const storedInvoice = this.hydrateStoredPayoutInvoiceSnapshot(
              stored.snapshot,
            );
            const sent = await this.deliverWeeklyPayoutInvoice(
              systemUser,
              storedInvoice,
              storedInvoice.restaurant.billingEmail ?? '',
              stored.id,
            );
            if (sent) results.sent += 1;
            else results.skipped += 1;
            continue;
          }

          if (!recipientEmail) {
            await this.persistWeeklyPayoutInvoice(systemUser, invoice, {
              status: GeneratedInvoiceStatus.SENT,
              lockToken: supportsScheduleLock ? lockToken : undefined,
              finalizedAt: period.to,
              automaticPayoutEligible: true,
            });
            results.skipped += 1;
            continue;
          }

          const finalized = await this.persistWeeklyPayoutInvoice(
            systemUser,
            invoice,
            {
              status: GeneratedInvoiceStatus.SENT,
              recipientEmail,
              lockToken: supportsScheduleLock ? lockToken : undefined,
              finalizedAt: period.to,
              automaticPayoutEligible: true,
            },
          );
          if (!finalized) {
            throw new InternalServerErrorException(
              'Payout invoice persistence is not configured',
            );
          }
          await this.deliverWeeklyPayoutInvoice(
            systemUser,
            this.hydrateStoredPayoutInvoiceSnapshot(finalized.invoice.snapshot),
            recipientEmail,
            finalized.invoice.id,
          );
          results.sent += 1;
        } catch (error) {
          if (supportsScheduleLock) {
            await this.packagePlansRepository.releaseRestaurantPayoutSchedule(
              subscription.restaurantId,
              lockToken,
            );
          }
          throw error;
        }
      }
      if (subscriptions.length < 100) break;
      cursor = subscriptions.at(-1)?.id;
    }

    return results;
  }

  private async findStoredPayoutInvoice(
    query: WeeklyRestaurantPayoutInvoiceQueryDto,
  ) {
    if (
      typeof this.packagePlansRepository.findFinalizedPayoutInvoice !==
      'function'
    ) {
      return null;
    }
    const restaurant =
      await this.packagePlansRepository.findRestaurantPayoutScope(
        query.restaurantId,
      );
    if (!restaurant) throw new NotFoundException('Restaurant not found');
    const subscription =
      await this.packagePlansRepository.findActiveRestaurantSubscription(
        restaurant.id,
      );
    const plan = subscription
      ? this.resolveSubscriptionInvoicePlan(subscription)
      : null;
    const period = this.resolvePayoutInvoicePeriod(
      query,
      plan?.payoutCycle,
      this.resolveRestaurantPayoutTimezone(restaurant),
    );
    return this.packagePlansRepository.findFinalizedPayoutInvoice(
      this.buildRegularPayoutSourceKey(restaurant.id, period.from, period.to),
    );
  }

  private async buildWeeklyPayoutInvoice(
    query: WeeklyRestaurantPayoutInvoiceQueryDto,
  ) {
    const restaurant =
      await this.packagePlansRepository.findRestaurantPayoutScope(
        query.restaurantId,
      );

    if (!restaurant) {
      throw new NotFoundException('Restaurant not found');
    }

    const subscription =
      await this.packagePlansRepository.findActiveRestaurantSubscription(
        restaurant.id,
      );
    const plan = subscription
      ? this.resolveSubscriptionInvoicePlan(subscription)
      : null;
    const payoutTimezone = this.resolveRestaurantPayoutTimezone(restaurant);
    const period = this.resolvePayoutInvoicePeriod(
      query,
      plan?.payoutCycle,
      payoutTimezone,
    );
    const sourceKey = this.buildRegularPayoutSourceKey(
      restaurant.id,
      period.from,
      period.to,
    );
    const orders = await this.packagePlansRepository.listPaidRestaurantOrders(
      restaurant.id,
      period.from,
      period.to,
      true,
    );
    const specialPayouts = await this.listSpecialPayoutSummary(restaurant.id);
    const [defaultCurrency, platformLegalAddress] = await Promise.all([
      this.resolveDefaultCurrency(),
      this.resolveDeliveryWayLegalAddress(),
    ]);
    const billingMonths = this.listPayoutBillingMonths(
      period,
      orders,
      payoutTimezone,
    );
    const monthlyHistory = await this.listMonthlyBillingHistory(
      restaurant.id,
      billingMonths,
      sourceKey,
      payoutTimezone,
    );
    const remainingCommissionCaps = new Map<string, Prisma.Decimal | null>();
    const commissionCapsBefore = new Map<string, Prisma.Decimal | null>();

    for (const month of billingMonths) {
      const history = this.getMonthlyBillingHistory(monthlyHistory, month);
      remainingCommissionCaps.set(
        month,
        plan?.commissionCapAmount !== null &&
          plan?.commissionCapAmount !== undefined
          ? Prisma.Decimal.max(
              new Prisma.Decimal(plan.commissionCapAmount).minus(
                history.commissionDeductedAmount,
              ),
              new Prisma.Decimal(0),
            )
          : null,
      );
      commissionCapsBefore.set(
        month,
        remainingCommissionCaps.get(month) ?? null,
      );
    }
    const lineItems = orders.map((order) => {
      const billingMonth = this.toBillingMonth(
        order.paidAt ?? order.createdAt,
        payoutTimezone,
      );
      const orderAmount = new Prisma.Decimal(order.totalAmount).toDecimalPlaces(
        2,
      );
      const netCollectedAmount = order.transactions.reduce(
        (sum, transaction) =>
          transaction.type === PaymentTransactionType.REFUND
            ? sum.minus(transaction.amount)
            : sum.plus(transaction.amount),
        new Prisma.Decimal(0),
      );
      const isPlatformCollected = this.isPlatformCollectedPayoutOrder(order);
      const commissionableAmount = isPlatformCollected
        ? Prisma.Decimal.max(
            Prisma.Decimal.min(orderAmount, netCollectedAmount),
            new Prisma.Decimal(0),
          ).toDecimalPlaces(2)
        : orderAmount;
      const previousPayoutAmount =
        specialPayouts.payoutAmountsByOrder.get(order.id) ??
        new Prisma.Decimal(0);
      const line = this.toWeeklyPayoutOrderLine(
        { ...order, totalAmount: commissionableAmount },
        plan,
        defaultCurrency,
        previousPayoutAmount,
        remainingCommissionCaps.get(billingMonth) ?? null,
      );

      const remainingCommissionCap = remainingCommissionCaps.get(billingMonth);
      if (
        remainingCommissionCap !== null &&
        remainingCommissionCap !== undefined
      ) {
        remainingCommissionCaps.set(
          billingMonth,
          Prisma.Decimal.max(
            remainingCommissionCap.minus(line.platformCommissionAmount),
            new Prisma.Decimal(0),
          ),
        );
      }

      const transactionFeeAmount =
        order.transactionFeePayer === PaymentFeePayer.RESTAURANT
          ? new Prisma.Decimal(order.transactionFeeAmount).toDecimalPlaces(2)
          : new Prisma.Decimal(0);
      const platformCommissionVatAmount = line.platformCommissionAmount
        .mul(plan?.vatPercentage ?? 0)
        .div(100)
        .toDecimalPlaces(2);
      // The persisted transaction fee is the actual tax-inclusive component.
      // Do not derive a second tax amount from an aggregate rate.
      const transactionFeeVatAmount = new Prisma.Decimal(0);
      const vatAmount = platformCommissionVatAmount
        .plus(transactionFeeVatAmount)
        .toDecimalPlaces(2);
      const platformCollectedAmount = isPlatformCollected
        ? Prisma.Decimal.max(
            netCollectedAmount,
            new Prisma.Decimal(0),
          ).toDecimalPlaces(2)
        : new Prisma.Decimal(0);

      return {
        ...line,
        billingMonth,
        totalOrderAmount: commissionableAmount,
        grossAmount: platformCollectedAmount,
        transactionFeeAmount,
        platformCommissionVatAmount,
        transactionFeeVatAmount,
        vatAmount,
        restaurantPayoutAmount: Prisma.Decimal.max(
          platformCollectedAmount
            .minus(transactionFeeAmount)
            .minus(transactionFeeVatAmount)
            .minus(previousPayoutAmount),
          new Prisma.Decimal(0),
        ).toDecimalPlaces(2),
        monthlyFeeAmount: new Prisma.Decimal(0),
        monthlyFeeVatAmount: new Prisma.Decimal(0),
      };
    });
    for (const month of billingMonths) {
      const monthLineItems = lineItems.filter(
        (item) => item.billingMonth === month,
      );
      if (monthLineItems.length === 0) continue;

      const normalizedCommission = this.calculatePayoutSummaryCommission(
        monthLineItems,
        plan,
        commissionCapsBefore.get(month) ?? null,
      );
      const currentCommission = this.sumDecimalValues(
        monthLineItems.map((item) => item.platformCommissionAmount),
      );
      const adjustment = normalizedCommission.minus(currentCommission);
      if (adjustment.equals(0)) continue;

      const lineItem = monthLineItems.at(-1);
      if (!lineItem) continue;
      lineItem.platformCommissionAmount = Prisma.Decimal.max(
        lineItem.platformCommissionAmount.plus(adjustment),
        new Prisma.Decimal(0),
      ).toDecimalPlaces(2);
      lineItem.platformCommissionVatAmount = lineItem.platformCommissionAmount
        .mul(plan?.vatPercentage ?? 0)
        .div(100)
        .toDecimalPlaces(2);
      lineItem.vatAmount = lineItem.platformCommissionVatAmount
        .plus(lineItem.transactionFeeVatAmount)
        .toDecimalPlaces(2);
    }
    const monthlyBilling = billingMonths.map((month) => {
      const history = this.getMonthlyBillingHistory(monthlyHistory, month);
      const monthLineItems = lineItems.filter(
        (item) => item.billingMonth === month,
      );
      const commissionAccruedThisPayout = this.sumDecimalValues(
        monthLineItems.map((item) => item.platformCommissionAmount),
      );
      const monthlyFeeAmount = this.resolveMonthlyPayoutFee(plan);
      const monthlyFeeScheduledToDate = monthlyFeeAmount;
      const availablePayout = this.sumDecimalValues(
        monthLineItems.map((item) => item.restaurantPayoutAmount),
      );
      const taxRatePercentage = new Prisma.Decimal(plan?.vatPercentage ?? 0);
      const monthlyFeeVatMultiplier = new Prisma.Decimal(1).plus(
        taxRatePercentage.div(100),
      );
      const canonicalServiceFee = calculateCanonicalServiceFee({
        accruedNetAmount: commissionAccruedThisPayout,
        availableAmount: availablePayout,
        taxRatePercentage,
      });
      let serviceFeeDeductedThisPayout = canonicalServiceFee.netAmount;

      for (const item of monthLineItems) {
        if (serviceFeeDeductedThisPayout.lessThanOrEqualTo(0)) break;
        const lineFee = Prisma.Decimal.min(
          item.restaurantPayoutAmount.div(monthlyFeeVatMultiplier),
          serviceFeeDeductedThisPayout,
        ).toDecimalPlaces(2, Prisma.Decimal.ROUND_DOWN);
        item.monthlyFeeAmount = lineFee;
        item.restaurantPayoutAmount = item.restaurantPayoutAmount
          .minus(lineFee)
          .toDecimalPlaces(2);
        serviceFeeDeductedThisPayout =
          serviceFeeDeductedThisPayout.minus(lineFee);
      }
      for (const item of monthLineItems) {
        if (serviceFeeDeductedThisPayout.lessThanOrEqualTo(0)) break;
        const roundingRemainder = Prisma.Decimal.min(
          item.restaurantPayoutAmount,
          serviceFeeDeductedThisPayout,
        ).toDecimalPlaces(2, Prisma.Decimal.ROUND_DOWN);
        item.monthlyFeeAmount = item.monthlyFeeAmount
          .plus(roundingRemainder)
          .toDecimalPlaces(2);
        item.restaurantPayoutAmount = item.restaurantPayoutAmount
          .minus(roundingRemainder)
          .toDecimalPlaces(2);
        serviceFeeDeductedThisPayout =
          serviceFeeDeductedThisPayout.minus(roundingRemainder);
      }

      let serviceFeeTaxToAllocate = canonicalServiceFee.taxAmount;
      for (const item of monthLineItems) {
        if (serviceFeeTaxToAllocate.lessThanOrEqualTo(0)) break;
        const lineFeeVat = Prisma.Decimal.min(
          item.monthlyFeeAmount
            .mul(taxRatePercentage)
            .div(100)
            .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP),
          item.restaurantPayoutAmount,
          serviceFeeTaxToAllocate,
        );
        item.monthlyFeeVatAmount = lineFeeVat;
        item.vatAmount = item.vatAmount.plus(lineFeeVat).toDecimalPlaces(2);
        item.restaurantPayoutAmount = item.restaurantPayoutAmount
          .minus(lineFeeVat)
          .toDecimalPlaces(2);
        serviceFeeTaxToAllocate = serviceFeeTaxToAllocate.minus(lineFeeVat);
      }
      for (const item of monthLineItems) {
        if (serviceFeeTaxToAllocate.lessThanOrEqualTo(0)) break;
        const roundingRemainder = Prisma.Decimal.min(
          item.restaurantPayoutAmount,
          serviceFeeTaxToAllocate,
        ).toDecimalPlaces(2, Prisma.Decimal.ROUND_DOWN);
        item.monthlyFeeVatAmount = item.monthlyFeeVatAmount
          .plus(roundingRemainder)
          .toDecimalPlaces(2);
        item.vatAmount = item.vatAmount
          .plus(roundingRemainder)
          .toDecimalPlaces(2);
        item.restaurantPayoutAmount = item.restaurantPayoutAmount
          .minus(roundingRemainder)
          .toDecimalPlaces(2);
        serviceFeeTaxToAllocate =
          serviceFeeTaxToAllocate.minus(roundingRemainder);
      }

      const deductedThisPayout = this.sumDecimalValues(
        monthLineItems.map((item) => item.monthlyFeeAmount),
      );
      const commissionDeductedThisMonth = history.commissionDeductedAmount
        .plus(commissionAccruedThisPayout)
        .toDecimalPlaces(2);
      const commissionCapAmount =
        plan?.commissionCapAmount !== null &&
        plan?.commissionCapAmount !== undefined
          ? new Prisma.Decimal(plan.commissionCapAmount)
          : null;

      return {
        month,
        commissionCapAmount,
        commissionDeductedBefore: history.commissionDeductedAmount,
        commissionAccruedThisPayout,
        commissionDeductedThisPayout: deductedThisPayout,
        commissionDeductedThisMonth,
        commissionCapRemaining:
          commissionCapAmount === null
            ? null
            : Prisma.Decimal.max(
                commissionCapAmount.minus(commissionDeductedThisMonth),
                new Prisma.Decimal(0),
              ).toDecimalPlaces(2),
        monthlyFeeAmount,
        monthlyFeeScheduledToDate,
        monthlyFeeDeductedBefore: history.monthlyFeeDeductedAmount,
        monthlyFeeDeductedThisPayout: new Prisma.Decimal(0),
        monthlyFeeDeductedThisMonth: history.monthlyFeeDeductedAmount,
        monthlyFeeOutstandingAmount: Prisma.Decimal.max(
          monthlyFeeAmount.minus(history.monthlyFeeDeductedAmount),
          new Prisma.Decimal(0),
        ).toDecimalPlaces(2),
      };
    });
    const totalOrderAmount = lineItems.reduce(
      (sum, item) => sum.plus(item.totalOrderAmount),
      new Prisma.Decimal(0),
    );
    const grossAmount = lineItems.reduce(
      (sum, item) => sum.plus(item.grossAmount),
      new Prisma.Decimal(0),
    );
    const platformCommissionAmount = lineItems.reduce(
      (sum, item) => sum.plus(item.platformCommissionAmount),
      new Prisma.Decimal(0),
    );
    const restaurantTransactionFeeAmount = lineItems.reduce(
      (sum, item) => sum.plus(item.transactionFeeAmount),
      new Prisma.Decimal(0),
    );
    const previousPayoutAmount = lineItems.reduce(
      (sum, item) => sum.plus(item.previousPayoutAmount),
      new Prisma.Decimal(0),
    );
    const serviceFeeDeductedNetAmount = this.sumDecimalValues(
      lineItems.map((item) => item.monthlyFeeAmount),
    );
    const serviceFeeTaxAmount = this.sumDecimalValues(
      lineItems.map((item) => item.monthlyFeeVatAmount),
    );
    const serviceFeeAmount = serviceFeeDeductedNetAmount
      .plus(serviceFeeTaxAmount)
      .toDecimalPlaces(2);
    const platformCommissionTaxAmount = this.sumDecimalValues(
      lineItems.map((item) => item.platformCommissionVatAmount),
    );
    const restaurantTransactionFeeTaxAmount = this.sumDecimalValues(
      lineItems.map((item) => item.transactionFeeVatAmount),
    );
    const grossPlatformCommissionAmount = platformCommissionAmount
      .plus(platformCommissionTaxAmount)
      .toDecimalPlaces(2);
    const grossRestaurantTransactionFeeAmount = restaurantTransactionFeeAmount
      .plus(restaurantTransactionFeeTaxAmount)
      .toDecimalPlaces(2);
    // Use the same aggregate calculator as wallet eligibility and the transfer.
    const restaurantPayoutAmount = this.calculateSettlementPayout({
      grossAmount,
      transactionFeeAmount: restaurantTransactionFeeAmount,
      transactionFeeTaxAmount: restaurantTransactionFeeTaxAmount,
      previousPayoutAmount,
      serviceFeeAmount: serviceFeeDeductedNetAmount,
      serviceFeeTaxAmount,
    });
    const totalDeductionsAmount = grossRestaurantTransactionFeeAmount
      .plus(previousPayoutAmount)
      .plus(serviceFeeAmount)
      .toDecimalPlaces(2);
    const reconciliationDifferenceAmount = grossAmount
      .minus(totalDeductionsAmount)
      .minus(restaurantPayoutAmount)
      .toDecimalPlaces(2);
    const currency = defaultCurrency;

    return {
      invoiceNumber: this.buildWeeklyPayoutInvoiceNumber(
        restaurant.id,
        period.from,
        period.to,
      ),
      shopId: restaurant.id,
      platformLegalAddress,
      restaurant: {
        id: restaurant.id,
        name: restaurant.name,
        timezone: payoutTimezone,
        slug: restaurant.slug,
        billingEmail: this.resolveRestaurantPayoutEmail(restaurant),
        address: this.resolveRestaurantPayoutAddress(restaurant),
        taxNumber: this.resolveRestaurantPayoutTaxNumber(restaurant),
      },
      tenant: restaurant.tenant,
      subscription: subscription
        ? {
            id: subscription.id,
            packagePlanId: plan?.id ?? subscription.packagePlanId,
            billingModel: plan?.billingModel ?? PackageBillingModel.PLAN,
            billingInterval: plan?.billingInterval ?? BillingInterval.MONTHLY,
            payoutCycle: plan?.payoutCycle ?? PackagePayoutCycle.WEEKLY,
            commissionType:
              plan?.commissionType ?? PackageCommissionType.PERCENTAGE,
            commissionPercentage: Number(plan?.commissionPercentage ?? 0),
            commissionFixedAmount: Number(plan?.commissionFixedAmount ?? 0),
            commissionCapAmount:
              plan?.commissionCapAmount === null ||
              plan?.commissionCapAmount === undefined
                ? null
                : Number(plan.commissionCapAmount),
            vatPercentage: Number(plan?.vatPercentage ?? 0),
            monthlyFeeAmount: Number(this.resolveMonthlyPayoutFee(plan)),
          }
        : null,
      issuedAt: new Date(),
      period,
      lineItems: lineItems.map((item) => {
        const itemTotalDeductionsAmount = item.transactionFeeAmount
          .plus(item.transactionFeeVatAmount)
          .plus(item.previousPayoutAmount)
          .plus(item.monthlyFeeAmount)
          .plus(item.monthlyFeeVatAmount)
          .toDecimalPlaces(2);

        return {
          ...item,
          branch: item.branch
            ? {
                id: item.branch.id,
                name: item.branch.name,
                ownerName: this.resolveBranchOwnerName(item.branch),
                address: this.resolveCompactBranchAddress(item.branch.settings),
              }
            : null,
          grossAmount: Number(item.grossAmount),
          totalOrderAmount: Number(item.totalOrderAmount),
          platformCommissionAmount: Number(item.platformCommissionAmount),
          platformCommissionDeductedAmount: Number(
            item.monthlyFeeAmount
              .plus(item.monthlyFeeVatAmount)
              .toDecimalPlaces(2),
          ),
          transactionFeeAmount: Number(item.transactionFeeAmount),
          platformCommissionVatAmount: Number(item.platformCommissionVatAmount),
          transactionFeeVatAmount: Number(item.transactionFeeVatAmount),
          vatAmount: Number(item.vatAmount),
          restaurantPayoutAmount: Number(item.restaurantPayoutAmount),
          previousPayoutAmount: Number(item.previousPayoutAmount),
          monthlyFeeAmount: Number(item.monthlyFeeAmount),
          monthlyFeeVatAmount: Number(item.monthlyFeeVatAmount),
          serviceFeeDeductedNetAmount: Number(item.monthlyFeeAmount),
          serviceFeeDeductedAmount: Number(
            item.monthlyFeeAmount
              .plus(item.monthlyFeeVatAmount)
              .toDecimalPlaces(2),
          ),
          totalDeductionsAmount: Number(itemTotalDeductionsAmount),
          reconciliationDifferenceAmount: Number(
            item.grossAmount
              .minus(itemTotalDeductionsAmount)
              .minus(item.restaurantPayoutAmount)
              .toDecimalPlaces(2),
          ),
        };
      }),
      monthlyBilling: {
        months: monthlyBilling.map((item) => {
          const { monthlyFeeOutstandingAmount, ...visibleItem } = item;
          void monthlyFeeOutstandingAmount;
          return Object.fromEntries(
            Object.entries(visibleItem).map(([key, value]) => [
              key,
              value instanceof Prisma.Decimal ? Number(value) : value,
            ]),
          );
        }),
      },
      totals: {
        ordersCount: lineItems.length,
        totalOrderAmount: Number(totalOrderAmount.toDecimalPlaces(2)),
        grossAmount: Number(grossAmount.toDecimalPlaces(2)),
        platformCollectedAmount: Number(grossAmount.toDecimalPlaces(2)),
        platformCommissionNetAmount: Number(
          platformCommissionAmount.toDecimalPlaces(2),
        ),
        platformCommissionAmount: Number(grossPlatformCommissionAmount),
        platformCommissionDeductedAmount: Number(serviceFeeAmount),
        platformCommissionTreatment: 'DEDUCTED_AS_SERVICE_FEE',
        platformCommissionTaxIncluded: true,
        restaurantTransactionFeeNetAmount: Number(
          restaurantTransactionFeeAmount.toDecimalPlaces(2),
        ),
        restaurantTransactionFeeAmount: Number(
          grossRestaurantTransactionFeeAmount,
        ),
        restaurantTransactionFeesTaxIncluded: true,
        taxRatePercentage: Number(plan?.vatPercentage ?? 0),
        previousPayoutAmount: Number(previousPayoutAmount.toDecimalPlaces(2)),
        serviceFeeNetAmount: Number(serviceFeeDeductedNetAmount),
        serviceFeeAmount: Number(serviceFeeAmount),
        serviceFeeDeductedNetAmount: Number(serviceFeeDeductedNetAmount),
        serviceFeeDeductedAmount: Number(serviceFeeAmount),
        serviceFeeTaxIncluded: true,
        totalDeductionsAmount: Number(totalDeductionsAmount),
        restaurantPayoutAmount: Number(restaurantPayoutAmount),
        reconciliationDifferenceAmount: Number(reconciliationDifferenceAmount),
        currency,
      },
      note: 'Customer order payments are collected by super admin first; this weekly invoice summarizes the net payout due to the restaurant.',
    };
  }

  private toWeeklyPayoutOrderLine(
    order: RestaurantPayoutOrder,
    plan: ReturnType<
      PackagePlansService['resolveSubscriptionInvoicePlan']
    > | null,
    defaultCurrency: string,
    previouslyPaidAmount = new Prisma.Decimal(0),
    remainingCommissionCap: Prisma.Decimal | null = null,
  ) {
    const grossAmount = new Prisma.Decimal(order.totalAmount).toDecimalPlaces(
      2,
    );
    const platformCommissionAmount = this.calculateOrderCommission(
      grossAmount,
      plan,
      remainingCommissionCap,
    );
    const calculatedRestaurantPayoutAmount = Prisma.Decimal.max(
      grossAmount.minus(platformCommissionAmount),
      new Prisma.Decimal(0),
    ).toDecimalPlaces(2);
    const priorPayoutAmount = Prisma.Decimal.min(
      previouslyPaidAmount.toDecimalPlaces(2),
      calculatedRestaurantPayoutAmount,
    );
    const restaurantPayoutAmount = Prisma.Decimal.max(
      calculatedRestaurantPayoutAmount.minus(priorPayoutAmount),
      new Prisma.Decimal(0),
    ).toDecimalPlaces(2);

    return {
      orderId: order.id,
      branch: order.branch,
      orderType: order.orderType,
      paymentMethod: order.paymentMethod,
      paidAt: order.paidAt,
      occurredAt: this.resolvePayoutOrderOccurredAt(order),
      grossAmount,
      platformCommissionAmount,
      restaurantPayoutAmount,
      previousPayoutAmount: priorPayoutAmount,
      currency: defaultCurrency,
      providerReference: order.transactions[0]?.providerRef ?? null,
    };
  }

  private async listBoundedRestaurantPayoutHistoryInvoices(
    restaurantId: string,
    from: Date,
    billingMonths: string[],
    timezone: string,
  ) {
    if (
      typeof this.packagePlansRepository.listRestaurantPayoutInvoicesSince ===
      'function'
    ) {
      return this.packagePlansRepository.listRestaurantPayoutInvoicesSince(
        restaurantId,
        from,
        WALLET_PAYOUT_INVOICE_MAX + 1,
      );
    }

    const sortedMonths = [...billingMonths].sort();
    const lastMonth = sortedMonths.at(-1);
    const to = lastMonth
      ? this.resolveBillingMonthPeriod(lastMonth, timezone).to
      : new Date();
    return (
      (await this.packagePlansRepository.listRestaurantMonthlyPayoutInvoices?.(
        restaurantId,
        from,
        to,
      )) ?? []
    );
  }

  private async listBoundedRestaurantWalletPayoutOrders(
    restaurantId: string,
    from: Date,
  ): Promise<RestaurantPayoutOrder[]> {
    const orders: RestaurantPayoutOrder[] = [];
    let cursor: string | undefined;

    for (let batch = 0; batch < WALLET_PAYOUT_ORDER_MAX_BATCHES; batch += 1) {
      const page =
        await this.packagePlansRepository.listRestaurantWalletPayoutOrders(
          restaurantId,
          {
            from,
            cursor,
            take: WALLET_PAYOUT_ORDER_BATCH_SIZE + 1,
          },
        );
      const hasMore = page.length > WALLET_PAYOUT_ORDER_BATCH_SIZE;
      const boundedPage = page.slice(0, WALLET_PAYOUT_ORDER_BATCH_SIZE);
      if (
        boundedPage.some(
          (order) =>
            order.transactions.length > WALLET_PAYOUT_TRANSACTION_MAX_PER_ORDER,
        )
      ) {
        throw new InternalServerErrorException(
          'An order transaction history exceeds the safe processing limit',
        );
      }
      orders.push(...boundedPage);
      if (!hasMore) return orders;
      cursor = boundedPage.at(-1)?.id;
      if (!cursor) break;
    }

    throw new InternalServerErrorException(
      'Unsettled payout history exceeds the safe processing limit',
    );
  }

  private async listSpecialPayoutSummary(
    restaurantId: string,
    from = new Date(0),
  ) {
    const invoices =
      await this.packagePlansRepository.listRestaurantSpecialPayoutInvoices?.(
        restaurantId,
        from,
        WALLET_PAYOUT_INVOICE_MAX + 1,
      );
    if ((invoices?.length ?? 0) > WALLET_PAYOUT_INVOICE_MAX) {
      throw new InternalServerErrorException(
        'Payout invoice history exceeds the safe processing limit',
      );
    }
    const payoutAmountsByOrder = new Map<string, Prisma.Decimal>();
    let commissionAmount = new Prisma.Decimal(0);

    for (const invoice of invoices ?? []) {
      const snapshot = this.asJsonObject(invoice.snapshot);
      const lineItems = Array.isArray(snapshot.lineItems)
        ? snapshot.lineItems
        : [];

      for (const item of lineItems) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          continue;
        }
        const line = item as Record<string, Prisma.JsonValue>;
        const orderId = this.readString(line.orderId);
        if (!orderId) {
          continue;
        }
        const amount = this.readDecimal(line.restaurantPayoutAmount);
        payoutAmountsByOrder.set(
          orderId,
          (payoutAmountsByOrder.get(orderId) ?? new Prisma.Decimal(0)).plus(
            amount,
          ),
        );
        commissionAmount = commissionAmount.plus(
          this.readDecimal(line.platformCommissionAmount),
        );
      }
    }

    return {
      payoutAmountsByOrder,
      commissionAmount: commissionAmount.toDecimalPlaces(2),
    };
  }

  private async listMonthlyBillingHistory(
    restaurantId: string,
    billingMonths: string[],
    excludeSourceKey?: string,
    timezone = 'UTC',
    prefetchedInvoices?: Awaited<
      ReturnType<PackagePlansRepository['listRestaurantPayoutInvoicesSince']>
    >,
  ) {
    const history = new Map<string, MonthlyBillingHistory>();

    if (
      !prefetchedInvoices &&
      typeof this.packagePlansRepository.listRestaurantMonthlyPayoutInvoices !==
        'function'
    ) {
      return history;
    }

    for (const month of billingMonths) {
      const { from, to } = this.resolveBillingMonthPeriod(month, timezone);
      const invoices = prefetchedInvoices
        ? prefetchedInvoices.filter(
            (invoice) =>
              (!excludeSourceKey || invoice.sourceKey !== excludeSourceKey) &&
              (!invoice.periodFrom || invoice.periodFrom < to) &&
              (!invoice.periodTo || invoice.periodTo > from),
          )
        : await this.packagePlansRepository.listRestaurantMonthlyPayoutInvoices(
            restaurantId,
            from,
            to,
            excludeSourceKey,
          );
      let commissionDeductedAmount = new Prisma.Decimal(0);
      let monthlyFeeDeductedAmount = new Prisma.Decimal(0);
      let feePayoutCount = 0;

      for (const invoice of invoices) {
        const snapshot = this.asJsonObject(invoice.snapshot);
        const monthlyBilling = this.asJsonObject(snapshot.monthlyBilling);
        const months = Array.isArray(monthlyBilling.months)
          ? monthlyBilling.months
          : [];
        const storedMonth = months.find((item) => {
          const record = this.asJsonObject(item);
          return this.readString(record.month) === month;
        });

        if (storedMonth) {
          const record = this.asJsonObject(storedMonth);
          const commissionAccruedThisPayout =
            Object.prototype.hasOwnProperty.call(
              record,
              'commissionAccruedThisPayout',
            )
              ? this.readDecimal(record.commissionAccruedThisPayout)
              : this.readDecimal(record.commissionDeductedThisPayout);
          commissionDeductedAmount = commissionDeductedAmount.plus(
            commissionAccruedThisPayout,
          );
          const feeAllocated = this.readDecimal(
            record.monthlyFeeDeductedThisPayout,
          );
          monthlyFeeDeductedAmount =
            monthlyFeeDeductedAmount.plus(feeAllocated);
          if (!invoice.sourceKey?.includes(':special:')) feePayoutCount += 1;
          continue;
        }

        const lineItems = Array.isArray(snapshot.lineItems)
          ? snapshot.lineItems
          : [];
        for (const item of lineItems) {
          const line = this.asJsonObject(item);
          const paidAt = this.readString(line.paidAt);
          if (
            paidAt &&
            this.toBillingMonth(new Date(paidAt), timezone) === month
          ) {
            commissionDeductedAmount = commissionDeductedAmount.plus(
              this.readDecimal(line.platformCommissionAmount),
            );
          }
        }
      }

      history.set(month, {
        commissionDeductedAmount: commissionDeductedAmount.toDecimalPlaces(2),
        monthlyFeeDeductedAmount: monthlyFeeDeductedAmount.toDecimalPlaces(2),
        feePayoutCount,
      });
    }

    return history;
  }

  private getMonthlyBillingHistory(
    history: Map<string, MonthlyBillingHistory>,
    month: string,
  ) {
    return (
      history.get(month) ?? {
        commissionDeductedAmount: new Prisma.Decimal(0),
        monthlyFeeDeductedAmount: new Prisma.Decimal(0),
        feePayoutCount: 0,
      }
    );
  }

  private listPayoutBillingMonths(
    period: { from: Date; to: Date },
    orders: RestaurantPayoutOrder[],
    timezone = 'UTC',
  ) {
    const months = new Set<string>(listRestaurantLocalMonths(period, timezone));
    for (const order of orders) {
      months.add(
        this.toBillingMonth(order.paidAt ?? order.createdAt, timezone),
      );
    }

    return [...months].sort();
  }

  private resolveBillingMonthPeriod(month: string, timezone = 'UTC') {
    return restaurantLocalMonthPeriod(month, timezone);
  }

  private toBillingMonth(date: Date, timezone = 'UTC') {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
    }).formatToParts(date);
    const year = parts.find((part) => part.type === 'year')?.value;
    const month = parts.find((part) => part.type === 'month')?.value;
    if (!year || !month) {
      throw new BadRequestException('Unable to resolve payout billing month');
    }
    return `${year}-${month}`;
  }

  private resolveMonthlyPayoutFee(
    plan: ReturnType<
      PackagePlansService['resolveSubscriptionInvoicePlan']
    > | null,
  ) {
    if (
      !plan ||
      plan.billingInterval !== BillingInterval.MONTHLY ||
      new Prisma.Decimal(plan.planPrice).lessThanOrEqualTo(0)
    ) {
      return new Prisma.Decimal(0);
    }

    return new Prisma.Decimal(plan.planPrice).toDecimalPlaces(2);
  }

  private sumDecimalValues(values: Prisma.Decimal[]) {
    return values
      .reduce((sum, value) => sum.plus(value), new Prisma.Decimal(0))
      .toDecimalPlaces(2);
  }

  private calculateSettlementPayout(input: {
    grossAmount: Prisma.Decimal;
    transactionFeeAmount: Prisma.Decimal;
    transactionFeeTaxAmount: Prisma.Decimal;
    previousPayoutAmount: Prisma.Decimal;
    serviceFeeAmount: Prisma.Decimal;
    serviceFeeTaxAmount: Prisma.Decimal;
  }) {
    return Prisma.Decimal.max(
      input.grossAmount
        .minus(input.transactionFeeAmount)
        .minus(input.transactionFeeTaxAmount)
        .minus(input.previousPayoutAmount)
        .minus(input.serviceFeeAmount)
        .minus(input.serviceFeeTaxAmount),
      new Prisma.Decimal(0),
    ).toDecimalPlaces(2);
  }

  private calculateOrderCommission(
    grossAmount: Prisma.Decimal,
    plan: ReturnType<
      PackagePlansService['resolveSubscriptionInvoicePlan']
    > | null,
    remainingCommissionCap: Prisma.Decimal | null = null,
  ) {
    if (!plan) {
      return new Prisma.Decimal(0);
    }

    let commission =
      plan.commissionType === PackageCommissionType.FIXED
        ? new Prisma.Decimal(plan.commissionFixedAmount)
        : grossAmount.mul(plan.commissionPercentage).div(100);

    const cap =
      remainingCommissionCap ??
      (plan.commissionCapAmount !== null
        ? new Prisma.Decimal(plan.commissionCapAmount)
        : null);

    if (cap !== null) {
      commission = Prisma.Decimal.min(commission, cap);
    }

    return Prisma.Decimal.min(commission, grossAmount).toDecimalPlaces(2);
  }

  private calculatePayoutSummaryCommission(
    lineItems: Array<{
      totalOrderAmount: Prisma.Decimal;
      platformCommissionAmount: Prisma.Decimal;
    }>,
    plan: ReturnType<
      PackagePlansService['resolveSubscriptionInvoicePlan']
    > | null,
    remainingCommissionCap: Prisma.Decimal | null,
  ) {
    if (!plan || plan.commissionType === PackageCommissionType.FIXED) {
      return lineItems.reduce(
        (sum, item) => sum.plus(item.platformCommissionAmount),
        new Prisma.Decimal(0),
      );
    }

    const totalOrderAmount = lineItems.reduce(
      (sum, item) => sum.plus(item.totalOrderAmount),
      new Prisma.Decimal(0),
    );
    let commission = totalOrderAmount.mul(plan.commissionPercentage).div(100);

    if (remainingCommissionCap !== null) {
      commission = Prisma.Decimal.min(commission, remainingCommissionCap);
    }

    return Prisma.Decimal.min(commission, totalOrderAmount).toDecimalPlaces(2);
  }

  private resolvePayoutInvoicePeriod(
    query: WeeklyRestaurantPayoutInvoiceQueryDto,
    payoutCycle: PackagePayoutCycle = PackagePayoutCycle.WEEKLY,
    timezone = 'Europe/Berlin',
  ) {
    const to = query.toDate ? new Date(query.toDate) : new Date();
    const from = query.fromDate
      ? new Date(query.fromDate)
      : this.resolveLastCompletedPayoutPeriod(payoutCycle, to, timezone).from;

    if (from >= to) {
      throw new BadRequestException('toDate must be after fromDate');
    }
    const maximumPeriodMilliseconds = 35 * 24 * 60 * 60 * 1000;
    if (to.getTime() - from.getTime() > maximumPeriodMilliseconds) {
      throw new BadRequestException(
        'Payout invoice periods cannot exceed 35 days',
      );
    }

    return { from, to };
  }

  private async resolveInitialManualPayoutStart(
    restaurantId: string,
    boundaryTo: Date,
  ) {
    const restaurant =
      await this.packagePlansRepository.findRestaurantPayoutScope(restaurantId);
    if (!restaurant) throw new NotFoundException('Restaurant not found');
    const subscription =
      await this.packagePlansRepository.findActiveRestaurantSubscription(
        restaurantId,
      );
    const plan = subscription
      ? this.resolveSubscriptionInvoicePlan(subscription)
      : null;
    return previousRestaurantPayoutAt(
      boundaryTo,
      plan?.payoutCycle ?? PackagePayoutCycle.WEEKLY,
      this.resolveRestaurantPayoutTimezone(restaurant),
    );
  }

  private buildWeeklyPayoutInvoiceNumber(
    restaurantId: string,
    from: Date,
    to: Date,
  ) {
    const fromStamp = from.toISOString().replace(/[-:.]/g, '').slice(0, 15);
    const toStamp = to.toISOString().replace(/[-:.]/g, '').slice(0, 15);
    const sourceHash = createHash('sha256')
      .update(this.buildRegularPayoutSourceKey(restaurantId, from, to))
      .digest('hex')
      .slice(0, 10)
      .toUpperCase();
    return `PAYOUT-${restaurantId.slice(-6).toUpperCase()}-${fromStamp}-${toStamp}-${sourceHash}`;
  }

  private buildSpecialPayoutInvoiceNumber(
    restaurantId: string,
    payoutRequestId: string,
    paidAt: Date,
  ) {
    const paidStamp = paidAt.toISOString().replace(/[-:.]/g, '').slice(0, 15);
    const sourceHash = createHash('sha256')
      .update(`${restaurantId}:${payoutRequestId}:${paidAt.toISOString()}`)
      .digest('hex')
      .slice(0, 10)
      .toUpperCase();
    return `PAYOUT-${restaurantId.slice(-6).toUpperCase()}-SPECIAL-${paidStamp}-${sourceHash}`;
  }

  private resolveRestaurantPayoutTimezone(restaurant: RestaurantPayoutScope) {
    const settings = this.asJsonObject(restaurant.settings);
    const timezone =
      this.readNestedString(settings, ['timezone']) ??
      this.readNestedString(settings, ['localization', 'timezone']) ??
      this.readNestedString(settings, ['businessHours', 'timezone']) ??
      'Europe/Berlin';
    try {
      new Intl.DateTimeFormat('en', { timeZone: timezone }).format(new Date());
      return timezone;
    } catch {
      return 'Europe/Berlin';
    }
  }

  private resolveRestaurantPayoutEmail(restaurant: RestaurantPayoutScope) {
    return this.resolveApprovedBusinessOwnerEmail(restaurant.tenant);
  }

  private async resolveDefaultCurrency() {
    return (
      (await this.globalSettingsService?.getDefaultCurrencyCode()) ?? 'PKR'
    );
  }

  private normalizePlanInput(
    dto: CreatePackagePlanDto | UpdatePackagePlanDto,
  ): NormalizedPlanInput {
    return {
      name: dto.name?.trim(),
      description:
        dto.description !== undefined
          ? dto.description?.trim() || null
          : undefined,
      billingModel: dto.billingModel,
      billingInterval: dto.billingInterval,
      planPrice:
        dto.planPrice !== undefined
          ? new Prisma.Decimal(dto.planPrice)
          : undefined,
      commissionType: dto.commissionType,
      commissionPercentage:
        dto.commissionPercentage !== undefined
          ? new Prisma.Decimal(dto.commissionPercentage)
          : undefined,
      commissionFixedAmount:
        dto.commissionFixedAmount !== undefined
          ? new Prisma.Decimal(dto.commissionFixedAmount)
          : undefined,
      commissionCapAmount:
        dto.commissionCapAmount !== undefined
          ? new Prisma.Decimal(dto.commissionCapAmount)
          : undefined,
      vatPercentage:
        dto.vatPercentage !== undefined
          ? new Prisma.Decimal(dto.vatPercentage)
          : undefined,
      payoutCycle: dto.payoutCycle,
      termsDocumentUrl:
        dto.termsDocumentUrl !== undefined
          ? dto.termsDocumentUrl.trim() || null
          : undefined,
      currency: dto.currency?.trim().toUpperCase(),
      trialDays: dto.trialDays,
      features:
        dto.features !== undefined
          ? Object.keys(dto.features).length > 0
            ? (dto.features as Prisma.InputJsonValue)
            : Prisma.JsonNull
          : undefined,
      isActive: dto.isActive,
      isDefault: dto.isDefault,
      showOnLanding: dto.showOnLanding,
    };
  }

  private async getSubscriptionOrThrow(id: string) {
    const subscription =
      await this.packagePlansRepository.findSubscriptionById(id);
    if (!subscription) {
      throw new NotFoundException('Tenant subscription not found');
    }

    return subscription;
  }

  private normalizeAdjustmentMetadata(
    dto: Pick<
      CreateSubscriptionDeductionDto | UpdateSubscriptionDeductionDto,
      'direction' | 'source' | 'moduleCode'
    >,
    existing?: {
      direction?: SubscriptionAdjustmentDirection | null;
      source?: SubscriptionAdjustmentSource | null;
      moduleCode?: string | null;
    },
  ) {
    const direction =
      dto.direction ??
      existing?.direction ??
      SubscriptionAdjustmentDirection.CREDIT;
    const source =
      dto.source ?? existing?.source ?? SubscriptionAdjustmentSource.CUSTOM;
    const moduleCode =
      dto.moduleCode !== undefined
        ? dto.moduleCode.trim().toUpperCase() || null
        : source === SubscriptionAdjustmentSource.MODULE
          ? (existing?.moduleCode ?? null)
          : null;

    if (source === SubscriptionAdjustmentSource.MODULE) {
      if (!moduleCode) {
        throw new BadRequestException('moduleCode is required for module fees');
      }
      if (direction !== SubscriptionAdjustmentDirection.CHARGE) {
        throw new BadRequestException('Module fees must be charges');
      }
    }

    if (source === SubscriptionAdjustmentSource.CUSTOM && moduleCode) {
      throw new BadRequestException(
        'moduleCode is only allowed for module fees',
      );
    }

    return { direction, source, moduleCode };
  }

  private async buildSubscriptionInvoice(id: string) {
    const subscription = await this.getSubscriptionOrThrow(id);
    const plan = this.resolveSubscriptionInvoicePlan(subscription);
    const servicePeriod = this.resolveSubscriptionInvoicePeriod(
      subscription,
      plan.billingInterval,
    );
    const commissionOrders = subscription.restaurantId
      ? await this.packagePlansRepository.listPaidRestaurantOrders(
          subscription.restaurantId,
          servicePeriod.from,
          servicePeriod.to,
          true,
        )
      : [];
    const deductions = this.packagePlansRepository.listApplicableDeductions
      ? await this.packagePlansRepository.listApplicableDeductions(
          {
            id: subscription.id,
            tenantId: subscription.tenantId,
            restaurantId: subscription.restaurantId,
          },
          servicePeriod.to,
        )
      : [];
    const payoutActivity =
      subscription.restaurantId &&
      this.packagePlansRepository.listSubscriptionPayoutActivity
        ? await this.packagePlansRepository.listSubscriptionPayoutActivity(
            subscription.tenantId,
            subscription.restaurantId,
            servicePeriod.from,
            servicePeriod.to,
          )
        : [];
    const billingMonths = this.listPayoutBillingMonths(
      servicePeriod,
      commissionOrders,
    );
    const [monthlyBillingHistory, billingAddresses] = await Promise.all([
      subscription.restaurantId
        ? this.listMonthlyBillingHistory(
            subscription.restaurantId,
            billingMonths,
          )
        : Promise.resolve(new Map<string, MonthlyBillingHistory>()),
      subscription.restaurantId &&
      typeof this.packagePlansRepository.findSubscriptionInvoiceAddress ===
        'function'
        ? this.packagePlansRepository.findSubscriptionInvoiceAddress(
            subscription.tenantId,
            subscription.restaurantId,
            subscription.restaurant?.branches?.[0]?.id,
          )
        : Promise.resolve([]),
    ]);

    return this.toSubscriptionInvoice(
      subscription,
      plan,
      servicePeriod,
      commissionOrders,
      deductions,
      payoutActivity,
      monthlyBillingHistory,
      billingAddresses,
    );
  }

  private toSubscriptionInvoice(
    subscription: TenantSubscriptionDetails,
    plan: ReturnType<PackagePlansService['resolveSubscriptionInvoicePlan']>,
    servicePeriod: { from: Date; to: Date },
    commissionOrders: RestaurantPayoutOrder[],
    deductions: SubscriptionDeduction[],
    payoutActivity: SubscriptionPayoutActivity[],
    monthlyBillingHistory: Map<string, MonthlyBillingHistory>,
    billingAddresses: Awaited<
      ReturnType<PackagePlansRepository['findSubscriptionInvoiceAddress']>
    >,
  ) {
    const subscriptionFeeAmount = new Prisma.Decimal(plan.planPrice)
      .toDecimalPlaces(2)
      .toNumber();
    const onlineOrders = commissionOrders.filter((order) =>
      this.isOnlinePaymentOrder(order),
    );
    const onlinePaidOrders = onlineOrders.filter(
      (order) => order.paymentStatus === PaymentStatus.PAID,
    );
    const offlineOrders = commissionOrders.filter(
      (order) => !this.isOnlinePaymentOrder(order),
    );
    const transactionFeeAmount = this.calculateOrdersCommission(
      commissionOrders,
      plan,
    )
      .toDecimalPlaces(2)
      .toNumber();
    const onlinePaymentCollectedAmount = onlinePaidOrders
      .reduce(
        (sum, order) =>
          sum.plus(new Prisma.Decimal(order.totalAmount).toDecimalPlaces(2)),
        new Prisma.Decimal(0),
      )
      .toDecimalPlaces(2)
      .toNumber();
    const weeklyCommissionDeductedAmount = Prisma.Decimal.min(
      this.sumDecimalValues(
        [...monthlyBillingHistory.values()].map(
          (history) => history.commissionDeductedAmount,
        ),
      ),
      new Prisma.Decimal(transactionFeeAmount),
    )
      .toDecimalPlaces(2)
      .toNumber();
    const weeklyMonthlyFeeDeductedAmount = Prisma.Decimal.min(
      this.sumDecimalValues(
        [...monthlyBillingHistory.values()].map(
          (history) => history.monthlyFeeDeductedAmount,
        ),
      ),
      new Prisma.Decimal(subscriptionFeeAmount),
    )
      .toDecimalPlaces(2)
      .toNumber();
    const onlinePaymentCreditAmount = onlinePaymentCollectedAmount;
    const adjustmentItems = this.toInvoiceDeductionItems(
      deductions,
      plan.currency,
    );
    const additionalChargeAmount = adjustmentItems
      .filter(
        (item) => item.direction === SubscriptionAdjustmentDirection.CHARGE,
      )
      .reduce((sum, item) => sum.plus(item.amount), new Prisma.Decimal(0))
      .toDecimalPlaces(2)
      .toNumber();
    const deductionAmount = adjustmentItems
      .filter(
        (item) => item.direction === SubscriptionAdjustmentDirection.CREDIT,
      )
      .reduce((sum, item) => sum.plus(item.amount), new Prisma.Decimal(0))
      .toDecimalPlaces(2)
      .toNumber();
    const subtotal = Number(
      (
        subscriptionFeeAmount +
        transactionFeeAmount +
        additionalChargeAmount -
        deductionAmount
      ).toFixed(2),
    );
    const vatAmount = Number(
      ((subtotal * plan.vatPercentage) / 100).toFixed(2),
    );
    const totalFeesAmount = Number((subtotal + vatAmount).toFixed(2));
    const settlementBalanceAmount = Number(
      (totalFeesAmount - onlinePaymentCreditAmount).toFixed(2),
    );
    const amountDue = Math.max(settlementBalanceAmount, 0);
    const creditAmount = Math.max(-settlementBalanceAmount, 0);
    const documentType = creditAmount > 0 ? 'CREDIT_NOTE' : 'INVOICE';
    const issuedAt = new Date();
    const lineItems = [
      {
        description: `${plan.name} ${plan.billingInterval.toLowerCase()} subscription`,
        quantity: 1,
        unitPrice: subscriptionFeeAmount,
        amount: subscriptionFeeAmount,
      },
    ];

    if (transactionFeeAmount > 0 || this.isTransactionFeePlan(plan)) {
      lineItems.push({
        description: `Order commission for ${commissionOrders.length} confirmed order${commissionOrders.length === 1 ? '' : 's'}`,
        quantity: commissionOrders.length,
        unitPrice: transactionFeeAmount,
        amount: transactionFeeAmount,
      });
    }

    if (onlinePaymentCreditAmount > 0) {
      lineItems.push({
        description: `Online payment credit from ${onlinePaidOrders.length} paid order${onlinePaidOrders.length === 1 ? '' : 's'}`,
        quantity: 1,
        unitPrice: -onlinePaymentCreditAmount,
        amount: -onlinePaymentCreditAmount,
      });
    }

    for (const item of adjustmentItems) {
      const isCharge =
        item.direction === SubscriptionAdjustmentDirection.CHARGE;
      lineItems.push({
        description: this.formatAdjustmentLineDescription(item),
        quantity: 1,
        unitPrice: isCharge ? item.amount : -item.amount,
        amount: isCharge ? item.amount : -item.amount,
      });
    }

    return {
      documentType,
      invoiceNumber: this.buildSubscriptionInvoiceNumber(
        subscription.id,
        servicePeriod.to,
        documentType,
      ),
      subscriptionId: subscription.id,
      tenant: subscription.tenant,
      restaurant: subscription.restaurant
        ? {
            id: subscription.restaurant.id,
            name: subscription.restaurant.name,
            slug: subscription.restaurant.slug,
            billingEmail: this.resolveRestaurantBillingEmail(subscription),
            ownerName: this.resolveRestaurantOwnerName(subscription),
            address: this.resolveRestaurantBillingAddress(
              subscription,
              billingAddresses,
            ),
            taxNumber: this.resolveRestaurantTaxNumber(subscription),
          }
        : null,
      packagePlan: {
        id: plan.id,
        name: plan.name,
        billingModel: plan.billingModel,
        billingInterval: plan.billingInterval,
        planPrice: plan.planPrice,
        commissionType: plan.commissionType,
        commissionPercentage: plan.commissionPercentage,
        commissionFixedAmount: plan.commissionFixedAmount,
        commissionCapAmount: plan.commissionCapAmount,
        vatPercentage: plan.vatPercentage,
        payoutCycle: plan.payoutCycle,
        payoutCycleOverride: plan.payoutCycleOverride,
        currency: plan.currency,
      },
      status: subscription.status,
      paymentStatus: subscription.paymentStatus,
      issuedAt,
      dueAt: subscription.nextBillingAt,
      servicePeriod,
      lineItems,
      transactionFee: {
        ordersCount: commissionOrders.length,
        amount: transactionFeeAmount,
      },
      weeklyPayoutDeductions: {
        commissionAmount: weeklyCommissionDeductedAmount,
        monthlyFeeAmount: weeklyMonthlyFeeDeductedAmount,
        totalAmount: Number(
          (
            weeklyCommissionDeductedAmount + weeklyMonthlyFeeDeductedAmount
          ).toFixed(2),
        ),
      },
      adjustments: adjustmentItems,
      additionalCharges: adjustmentItems.filter(
        (item) => item.direction === SubscriptionAdjustmentDirection.CHARGE,
      ),
      deductions: adjustmentItems.filter(
        (item) => item.direction === SubscriptionAdjustmentDirection.CREDIT,
      ),
      orderBreakdown: this.buildSubscriptionOrderBreakdown(
        commissionOrders,
        onlineOrders,
        offlineOrders,
        plan.currency,
      ),
      payoutActivity: this.buildSubscriptionPayoutActivity(
        payoutActivity,
        servicePeriod,
        plan.currency,
      ),
      totals: {
        subscriptionFeeAmount,
        transactionFeeAmount,
        weeklyCommissionDeductedAmount,
        weeklyMonthlyFeeDeductedAmount,
        additionalChargeAmount,
        deductionAmount,
        subtotal,
        vatPercentage: plan.vatPercentage,
        vatAmount,
        totalFeesAmount,
        onlinePaymentCreditAmount,
        onlinePaymentCollectedAmount,
        settlementBalanceAmount,
        amountDue,
        creditAmount,
        totalAmount: amountDue,
        currency: plan.currency,
      },
      note: subscription.note,
    };
  }

  private buildSubscriptionPayoutActivity(
    requests: SubscriptionPayoutActivity[],
    servicePeriod: { from: Date; to: Date },
    currency: string,
  ) {
    const isInPeriod = (date: Date | null) =>
      date !== null && date >= servicePeriod.from && date < servicePeriod.to;
    const sum = (dates: (request: SubscriptionPayoutActivity) => Date | null) =>
      requests
        .filter((request) => isInPeriod(dates(request)))
        .reduce(
          (total, request) => total.plus(request.amount),
          new Prisma.Decimal(0),
        )
        .toDecimalPlaces(2)
        .toNumber();

    return {
      currency,
      summary: {
        requestedCount: requests.filter((request) =>
          isInPeriod(request.createdAt),
        ).length,
        requestedAmount: sum((request) => request.createdAt),
        approvedCount: requests.filter((request) =>
          isInPeriod(request.approvedAt),
        ).length,
        approvedAmount: sum((request) => request.approvedAt),
        rejectedCount: requests.filter((request) =>
          isInPeriod(request.rejectedAt),
        ).length,
        rejectedAmount: sum((request) => request.rejectedAt),
        paidCount: requests.filter((request) => isInPeriod(request.paidAt))
          .length,
        paidAmount: sum((request) => request.paidAt),
      },
      requests: requests.map((request) => ({
        id: request.id,
        branchId: request.branchId,
        status: request.status,
        amount: new Prisma.Decimal(request.amount)
          .toDecimalPlaces(2)
          .toNumber(),
        currency: request.currency,
        note: request.note,
        rejectionReason: request.rejectionReason,
        approvalNote: request.approvalNote,
        paymentReference: request.paymentReference,
        paidNote: request.paidNote,
        requestedAt: request.createdAt,
        approvedAt: request.approvedAt,
        rejectedAt: request.rejectedAt,
        paidAt: request.paidAt,
      })),
    };
  }

  private calculateOrdersCommission(
    orders: RestaurantPayoutOrder[],
    plan: ReturnType<PackagePlansService['resolveSubscriptionInvoicePlan']>,
  ) {
    const grossAmount = orders.reduce(
      (sum, order) => sum.plus(order.totalAmount),
      new Prisma.Decimal(0),
    );
    let commission =
      plan.commissionType === PackageCommissionType.FIXED
        ? new Prisma.Decimal(plan.commissionFixedAmount).mul(orders.length)
        : grossAmount.mul(plan.commissionPercentage).div(100);

    if (plan.commissionCapAmount !== null) {
      commission = Prisma.Decimal.min(
        commission,
        new Prisma.Decimal(plan.commissionCapAmount),
      );
    }

    return Prisma.Decimal.min(commission, grossAmount).toDecimalPlaces(2);
  }

  private buildSubscriptionOrderBreakdown(
    paidOrders: RestaurantPayoutOrder[],
    onlinePaidOrders: RestaurantPayoutOrder[],
    offlinePaidOrders: RestaurantPayoutOrder[],
    currency: string,
  ) {
    return {
      currency,
      orders: paidOrders.map((order) => ({
        id: order.id,
        date: order.paidAt ?? order.createdAt,
        paidBy: order.paymentMethod,
        status: order.paymentStatus ?? PaymentStatus.PAID,
        total: new Prisma.Decimal(order.totalAmount)
          .toDecimalPlaces(2)
          .toNumber(),
      })),
      summary: {
        offlineOrdersCount: offlinePaidOrders.length,
        offlineTotalAmount: this.sumOrderTotals(offlinePaidOrders),
        onlineOrdersCount: onlinePaidOrders.length,
        onlineTotalAmount: this.sumOrderTotals(onlinePaidOrders),
        totalOrdersCount: paidOrders.length,
        totalOrdersAmount: this.sumOrderTotals(paidOrders),
      },
    };
  }

  private sumOrderTotals(orders: RestaurantPayoutOrder[]) {
    return orders
      .reduce(
        (sum, order) =>
          sum.plus(new Prisma.Decimal(order.totalAmount).toDecimalPlaces(2)),
        new Prisma.Decimal(0),
      )
      .toDecimalPlaces(2)
      .toNumber();
  }

  private isOnlinePaymentOrder(order: RestaurantPayoutOrder) {
    const offlinePaymentMethods = new Set<PaymentMethod>([
      PaymentMethod.COD,
      PaymentMethod.CARD_ON_DELIVERY,
    ]);

    return !offlinePaymentMethods.has(order.paymentMethod);
  }

  private isPlatformCollectedPayoutOrder(order: RestaurantPayoutOrder) {
    const nonPlatformCollectedMethods = new Set<PaymentMethod>([
      PaymentMethod.COD,
      PaymentMethod.CARD_ON_DELIVERY,
      PaymentMethod.WALLET,
    ]);

    return !nonPlatformCollectedMethods.has(order.paymentMethod);
  }

  private resolveSubscriptionInvoicePeriod(
    subscription: TenantSubscriptionDetails,
    billingInterval: BillingInterval,
  ) {
    if (subscription.nextBillingAt) {
      return {
        from: this.resolveBillingPeriodStart(
          subscription.startsAt,
          billingInterval,
          subscription.nextBillingAt,
        ),
        to: subscription.nextBillingAt,
      };
    }

    return {
      from: subscription.startsAt,
      to: subscription.endsAt ?? subscription.startsAt,
    };
  }

  private isTransactionFeePlan(
    plan: ReturnType<PackagePlansService['resolveSubscriptionInvoicePlan']>,
  ) {
    return plan.billingModel !== PackageBillingModel.PLAN;
  }

  private resolveSubscriptionInvoicePlan(
    subscription: TenantSubscriptionDetails,
  ) {
    const snapshot = this.asSubscriptionPlanSnapshot(subscription.planSnapshot);
    const packagePlan = subscription.packagePlan;

    return {
      id: snapshot.id ?? packagePlan.id,
      name: snapshot.name ?? packagePlan.name,
      billingModel: snapshot.billingModel ?? packagePlan.billingModel,
      billingInterval: snapshot.billingInterval ?? packagePlan.billingInterval,
      planPrice: snapshot.planPrice ?? packagePlan.planPrice.toNumber(),
      commissionType:
        snapshot.commissionType ??
        packagePlan.commissionType ??
        PackageCommissionType.PERCENTAGE,
      commissionPercentage:
        snapshot.commissionPercentage ??
        packagePlan.commissionPercentage.toNumber(),
      commissionFixedAmount:
        snapshot.commissionFixedAmount ??
        packagePlan.commissionFixedAmount.toNumber(),
      commissionCapAmount:
        snapshot.commissionCapAmount ??
        packagePlan.commissionCapAmount?.toNumber() ??
        null,
      vatPercentage:
        snapshot.vatPercentage ?? packagePlan.vatPercentage.toNumber(),
      payoutCycle:
        subscription.payoutCycleOverride ??
        snapshot.payoutCycle ??
        packagePlan.payoutCycle ??
        PackagePayoutCycle.WEEKLY,
      payoutCycleOverride: subscription.payoutCycleOverride ?? null,
      currency: packagePlan.currency,
    };
  }

  private asSubscriptionPlanSnapshot(
    value: Prisma.JsonValue | null,
  ): SubscriptionPlanSnapshot {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return {};
    }

    return value as SubscriptionPlanSnapshot;
  }

  private resolveRestaurantBillingEmail(
    subscription: TenantSubscriptionDetails,
  ) {
    return this.resolveApprovedBusinessOwnerEmail(subscription.tenant);
  }

  private resolveRestaurantOwnerName(subscription: TenantSubscriptionDetails) {
    const profiles = [
      subscription.tenant.owner?.profile,
      subscription.restaurant?.branches?.[0]?.manager?.profile,
      subscription.restaurant?.branches?.[0]?.users?.[0]?.profile,
    ];

    for (const profile of profiles) {
      const name = [profile?.firstName, profile?.lastName]
        .filter((part): part is string => Boolean(part?.trim()))
        .join(' ')
        .trim();
      if (name) return name;
    }

    return null;
  }

  private resolveRestaurantBillingAddress(
    subscription: TenantSubscriptionDetails,
    addresses: Awaited<
      ReturnType<PackagePlansRepository['findSubscriptionInvoiceAddress']>
    >,
  ) {
    if (!subscription.restaurant) return null;
    const mainBranch = subscription.restaurant.branches?.[0];
    const address =
      addresses.find((item) => item.referenceId === mainBranch?.id) ??
      addresses.find(
        (item) => item.referenceId === subscription.restaurant?.id,
      );
    if (address) {
      const houseNumber = this.resolveAddressHouseNumber(address.area);
      return formatInvoiceAddress(
        {
          ...address,
          houseNumber,
          area: houseNumber ? null : address.area,
        },
        'de',
      );
    }

    return (
      this.resolveRestaurantAddressFromSettings(mainBranch?.settings ?? null) ??
      this.resolveRestaurantAddressFromSettings(
        subscription.restaurant.settings,
      )
    );
  }

  private resolveAddressHouseNumber(area: string | null) {
    const value = area?.trim();
    return value && /^\d+[a-zA-Z]?(?:[-/]\d+[a-zA-Z]?)?$/.test(value)
      ? value
      : null;
  }

  private resolveRestaurantTaxNumber(subscription: TenantSubscriptionDetails) {
    if (!subscription.restaurant) return null;
    return this.resolveRestaurantTaxNumberFromSettings(
      subscription.restaurant.settings,
    );
  }

  private resolveRestaurantPayoutAddress(restaurant: RestaurantPayoutScope) {
    return this.resolveCompactBranchAddress(restaurant.settings);
  }

  private resolveRestaurantPayoutTaxNumber(restaurant: RestaurantPayoutScope) {
    return this.resolveRestaurantTaxNumberFromSettings(restaurant.settings);
  }

  private resolveRestaurantAddressFromSettings(
    settings: Prisma.JsonValue | null,
  ) {
    const root = this.asJsonObject(settings);
    const address = this.asJsonObject(
      this.readFirstPath(root, [
        ['legalProfile', 'businessAddress'],
        ['invoice', 'businessAddress'],
        ['invoice', 'billingAddress'],
        ['billing', 'businessAddress'],
        ['billing', 'address'],
        ['businessAddress'],
        ['address'],
      ]),
    );
    return formatInvoiceAddress(address);
  }

  private resolveRestaurantTaxNumberFromSettings(
    settings: Prisma.JsonValue | null,
  ) {
    const root = this.asJsonObject(settings);

    return this.readSettingsString(
      [root],
      [
        ['legalProfile', 'taxNumber'],
        ['billing', 'taxNumber'],
        ['billing', 'vatNumber'],
        ['invoice', 'taxNumber'],
        ['invoice', 'vatNumber'],
        ['taxNumber'],
        ['vatNumber'],
      ],
    );
  }

  private toInvoiceDeductionItems(
    deductions: SubscriptionDeduction[],
    invoiceCurrency: string,
  ) {
    return deductions
      .filter((item) => item.currency === invoiceCurrency)
      .map((item) => ({
        id: item.id,
        title: item.title,
        description: item.description,
        type: item.type,
        direction: item.direction ?? SubscriptionAdjustmentDirection.CREDIT,
        source: item.source ?? SubscriptionAdjustmentSource.CUSTOM,
        moduleCode: item.moduleCode,
        amount: new Prisma.Decimal(item.amount).toDecimalPlaces(2).toNumber(),
        currency: item.currency,
      }));
  }

  private formatAdjustmentLineDescription(item: {
    title: string;
    type: SubscriptionDeductionType;
    direction: SubscriptionAdjustmentDirection;
    source: SubscriptionAdjustmentSource;
    moduleCode: string | null;
  }) {
    const cadence =
      item.type === SubscriptionDeductionType.RECURRING
        ? 'recurring'
        : 'one-time';
    if (item.source === SubscriptionAdjustmentSource.MODULE) {
      return `${item.title} (${item.moduleCode ?? 'module'} module fee, ${cadence})`;
    }

    return `${item.title} (${cadence} ${item.direction === SubscriptionAdjustmentDirection.CHARGE ? 'charge' : 'credit'})`;
  }

  private buildSubscriptionSettlementRows(
    invoice: Awaited<
      ReturnType<PackagePlansService['buildSubscriptionInvoice']>
    >,
  ) {
    const rows = [
      [
        'Abonnementgebühr',
        this.formatInvoiceMoney(invoice.totals.subscriptionFeeAmount, 'de'),
      ],
      [
        'Provisionsgebühr',
        this.formatInvoiceMoney(invoice.totals.transactionFeeAmount, 'de'),
      ],
    ];

    for (const item of invoice.additionalCharges) {
      rows.push([
        item.source === SubscriptionAdjustmentSource.MODULE
          ? `Modulgebühr: ${item.title}`
          : `Zusätzliche Gebühr: ${item.title}`,
        this.formatInvoiceMoney(item.amount, 'de'),
      ]);
    }

    for (const item of invoice.deductions) {
      rows.push([
        `Gutschrift: ${item.title}`,
        `-${this.formatInvoiceMoney(item.amount, 'de')}`,
      ]);
    }

    rows.push(
      ['Zwischensumme', this.formatInvoiceMoney(invoice.totals.subtotal, 'de')],
      [
        `MwSt. (${invoice.totals.vatPercentage}%)`,
        this.formatInvoiceMoney(invoice.totals.vatAmount, 'de'),
      ],
      [
        'Gebühren gesamt',
        this.formatInvoiceMoney(invoice.totals.totalFeesAmount, 'de'),
      ],
      [
        'Gutschrift aus Online-Zahlungen',
        invoice.totals.onlinePaymentCreditAmount === 0
          ? this.formatInvoiceMoney(0, 'de')
          : `-${this.formatInvoiceMoney(
              invoice.totals.onlinePaymentCreditAmount,
              'de',
            )}`,
      ],
      [
        invoice.documentType === 'CREDIT_NOTE'
          ? 'Gutschriftsbetrag'
          : 'Fälliger Rechnungsbetrag',
        this.formatInvoiceMoney(
          invoice.documentType === 'CREDIT_NOTE'
            ? invoice.totals.creditAmount
            : invoice.totals.amountDue,
          'de',
        ),
      ],
    );

    return rows;
  }

  private buildSubscriptionInvoiceNumber(
    subscriptionId: string,
    periodTo: Date,
    documentType: string,
  ) {
    const periodStamp = periodTo.toISOString().slice(0, 10).replace(/-/g, '');
    const prefix = documentType === 'CREDIT_NOTE' ? 'CRN' : 'SUB-INV';

    return `${prefix}-${subscriptionId.slice(-8).toUpperCase()}-${periodStamp}`;
  }

  private generateSubscriptionInvoicePdf(
    invoice: Awaited<
      ReturnType<PackagePlansService['buildSubscriptionInvoice']>
    >,
  ) {
    const documentLabel =
      invoice.documentType === 'CREDIT_NOTE' ? 'Gutschrift' : 'Rechnung';
    return InvoicePdfBuilder.build({
      title: `DeliveryWay ${documentLabel} ${invoice.invoiceNumber}`,
      subtitle: invoice.packagePlan.name,
      invoiceNumber: invoice.invoiceNumber,
      issuedAt: invoice.issuedAt,
      brandName: invoice.restaurant?.name ?? invoice.tenant.name,
      headerLines: this.deliveryWaysCompanyHeaderLines(),
      labels: {
        invoiceNumber: 'Rechnungsnummer',
        issued: 'Ausgestellt',
        footer: 'Erstellt von DeliveryWay',
        page: 'Seite',
        of: 'von',
      },
      meta: [
        {
          label: 'Fälligkeitsdatum',
          value: this.formatInvoiceDate(invoice.dueAt, 'UTC', 'de'),
        },
        {
          label: 'Leistungszeitraum von',
          value: this.formatInvoiceDate(
            invoice.servicePeriod.from,
            'UTC',
            'de',
          ),
        },
        {
          label: 'Leistungszeitraum bis',
          value: this.formatInvoiceDate(invoice.servicePeriod.to, 'UTC', 'de'),
        },
        {
          label: 'Abrechnungszyklus',
          value: this.formatGermanInvoiceStatus(
            invoice.packagePlan.billingInterval,
          ),
        },
        {
          label: 'Zahlungsstatus der Rechnung',
          value: this.formatGermanInvoiceStatus(invoice.paymentStatus),
        },
        { label: 'Währung', value: invoice.totals.currency },
      ],
      sections: [
        {
          title: 'Rechnungsempfänger',
          rows: [
            `Restaurant: ${invoice.restaurant?.name ?? 'k. A.'}`,
            `Mandant: ${invoice.tenant.name}`,
            `Inhaber: ${invoice.restaurant?.ownerName ?? 'k. A.'}`,
            `E-Mail: ${invoice.restaurant?.billingEmail ?? 'k. A.'}`,
            `Adresse: ${invoice.restaurant?.address ?? 'k. A.'}`,
            `Steuernummer: ${invoice.restaurant?.taxNumber ?? 'k. A.'}`,
          ],
        },
        {
          title: 'Abrechnung',
          tables: [
            {
              columns: [
                { header: 'Beschreibung', width: 320 },
                {
                  header: `Betrag (${invoice.totals.currency})`,
                  width: 140,
                },
              ],
              rows: this.buildSubscriptionSettlementRows(invoice),
            },
          ],
          rows: [
            invoice.documentType === 'CREDIT_NOTE'
              ? `Gutschriftsbetrag: ${this.formatInvoiceMoney(invoice.totals.creditAmount, 'de')} ${invoice.totals.currency}`
              : `Fälliger Rechnungsbetrag: ${this.formatInvoiceMoney(invoice.totals.amountDue, 'de')} ${invoice.totals.currency}`,
            ...(invoice.documentType === 'CREDIT_NOTE'
              ? ['Guthaben nach Abzug der DeliveryWay-Gebühren.']
              : []),
            invoice.note ? `Hinweis: ${invoice.note}` : 'Hinweis: k. A.',
          ],
        },
        this.buildSubscriptionOrderBreakdownSection(invoice),
        this.buildSubscriptionPayoutActivitySection(invoice),
      ],
    });
  }

  private buildSubscriptionPayoutActivitySection(
    invoice: Awaited<
      ReturnType<PackagePlansService['buildSubscriptionInvoice']>
    >,
  ): InvoicePdfSection {
    const activity = invoice.payoutActivity;
    if (activity.requests.length === 0) {
      return {
        title: 'Auszahlungsaktivität',
        rows: [
          'Keine Auszahlungsanfragen für diesen Leistungszeitraum vorhanden.',
        ],
      };
    }

    return {
      title: 'Auszahlungsaktivität',
      pageBreakBefore: true,
      rows: [
        `Angefragt: ${activity.summary.requestedCount} (${this.formatInvoiceMoney(activity.summary.requestedAmount, 'de')} ${activity.currency})`,
        `Genehmigt: ${activity.summary.approvedCount} (${this.formatInvoiceMoney(activity.summary.approvedAmount, 'de')} ${activity.currency})`,
        `Abgelehnt: ${activity.summary.rejectedCount} (${this.formatInvoiceMoney(activity.summary.rejectedAmount, 'de')} ${activity.currency})`,
        `Ausgezahlt: ${activity.summary.paidCount} (${this.formatInvoiceMoney(activity.summary.paidAmount, 'de')} ${activity.currency})`,
        'Die Auszahlungsaktivität dient nur zur Information und ändert den fälligen Rechnungsbetrag nicht.',
      ],
      tables: [
        {
          columns: [
            { header: 'Anfrage', width: 90 },
            { header: 'Angefragt', width: 80 },
            { header: 'Status', width: 65 },
            { header: 'Ausgezahlt', width: 80 },
            { header: `Betrag (${activity.currency})`, width: 85 },
            { header: 'Referenz', width: 100 },
          ],
          rows: activity.requests.map((request) => [
            request.id,
            this.formatInvoiceDate(request.requestedAt, 'UTC', 'de'),
            this.formatGermanInvoiceStatus(request.status),
            request.paidAt
              ? this.formatInvoiceDate(request.paidAt, 'UTC', 'de')
              : 'k. A.',
            this.formatInvoiceMoney(request.amount, 'de'),
            request.paymentReference ?? 'k. A.',
          ]),
        },
      ],
    };
  }

  private buildWeeklyPayoutOrderBreakdownSection(
    invoice: Awaited<
      ReturnType<PackagePlansService['buildWeeklyPayoutInvoice']>
    >,
    locale: 'en' | 'de' = 'en',
  ): InvoicePdfSection {
    const t = (en: string, de: string) => (locale === 'de' ? de : en);
    const usesExplicitReconciliation =
      invoice.totals.platformCommissionTreatment ===
      'BILLED_SEPARATELY_NOT_DEDUCTED';
    if (!invoice.lineItems.length) {
      return {
        title: t('Order Payout Details', 'Details zur Bestellauszahlung'),
        pageBreakBefore: true,
        rows: [
          t(
            'No paid orders found for this payout period.',
            'Keine bezahlten Bestellungen in diesem Auszahlungszeitraum gefunden.',
          ),
        ],
      };
    }

    return {
      title: t('Order Payout Details', 'Details zur Bestellauszahlung'),
      pageBreakBefore: true,
      tables: [
        {
          columns: [
            { header: t('Order Number', 'Bestellnummer'), width: 150 },
            {
              header: t('Order Date and Time', 'Bestelldatum und -zeit'),
              width: 140,
            },
            { header: t('Paid With', 'Bezahlt mit'), width: 100 },
            {
              header: `${t('Total', 'Gesamt')} (${invoice.totals.currency})`,
              width: 109,
            },
          ],
          rows: invoice.lineItems.map((item) => [
            item.orderId,
            item.occurredAt
              ? this.formatInvoiceDateTime(
                  item.occurredAt,
                  invoice.restaurant.timezone,
                  locale,
                )
              : t('Not recorded', 'Nicht erfasst'),
            this.formatPayoutPaymentMethod(item.paymentMethod, locale),
            this.formatInvoiceMoney(item.totalOrderAmount, locale),
          ]),
        },
      ],
      rows: [
        ...[
          ...new Map(
            invoice.lineItems
              .filter((item) => item.branch)
              .map((item) => [
                item.branch?.id,
                [
                  item.branch?.name,
                  item.branch?.ownerName,
                  item.branch?.address,
                ]
                  .filter(Boolean)
                  .join(' · '),
              ]),
          ).values(),
        ].map((branch) => `${t('Branch', 'Filiale')}: ${branch}`),
        `${t('Total Orders', 'Bestellungen gesamt')}: ${invoice.totals.ordersCount}`,
        `${t('Total Successful Order Amount', 'Gesamtbetrag erfolgreicher Bestellungen')}: ${this.formatInvoiceMoney(invoice.totals.totalOrderAmount, locale)} ${invoice.totals.currency}`,
        `${t('Gross Collected', 'Brutto vereinnahmt')}: ${this.formatInvoiceMoney(invoice.totals.grossAmount, locale)} ${invoice.totals.currency}`,
        `${usesExplicitReconciliation ? t('Platform Commission Accrued - billed separately, not deducted', 'Angefallene Plattformprovision - separat abgerechnet, nicht abgezogen') : t('Platform Commission - tax included', 'Plattformprovision - einschließlich Steuern')}: ${this.formatInvoiceMoney(invoice.totals.platformCommissionAmount, locale)} ${invoice.totals.currency}`,
        `${t('Restaurant-paid Transaction Fees - tax included', 'Vom Restaurant getragene Transaktionsgebühren - einschließlich Steuern')}: ${this.formatInvoiceMoney(invoice.totals.restaurantTransactionFeeAmount, locale)} ${invoice.totals.currency}`,
        `${t('Service Fee - tax included', 'Servicegebühr - einschließlich Steuern')}: ${this.formatInvoiceMoney(invoice.totals.serviceFeeAmount, locale)} ${invoice.totals.currency}`,
        ...(usesExplicitReconciliation
          ? [
              `${t('Previous Payouts Deducted', 'Abgezogene frühere Auszahlungen')}: ${this.formatInvoiceMoney(invoice.totals.previousPayoutAmount, locale)} ${invoice.totals.currency}`,
              `${t('Total Payout Deductions', 'Auszahlungsabzüge gesamt')}: ${this.formatInvoiceMoney(invoice.totals.totalDeductionsAmount, locale)} ${invoice.totals.currency}`,
              `${t('Reconciliation Difference', 'Abstimmungsdifferenz')}: ${this.formatInvoiceMoney(invoice.totals.reconciliationDifferenceAmount, locale)} ${invoice.totals.currency}`,
            ]
          : []),
        `${t('Restaurant Payout Due', 'Auszahlung an Restaurant')}: ${this.formatInvoiceMoney(invoice.totals.restaurantPayoutAmount, locale)} ${invoice.totals.currency}`,
      ],
    };
  }

  private buildSubscriptionOrderBreakdownSection(
    invoice: Awaited<
      ReturnType<PackagePlansService['buildSubscriptionInvoice']>
    >,
  ): InvoicePdfSection {
    const { orderBreakdown } = invoice;
    const rows = [
      `Offline-/Barbestellungen: ${orderBreakdown.summary.offlineOrdersCount}`,
      `Offline-/Barzahlung gesamt: ${this.formatInvoiceMoney(orderBreakdown.summary.offlineTotalAmount, 'de')} ${orderBreakdown.currency}`,
      `Online-Zahlungsbestellungen: ${orderBreakdown.summary.onlineOrdersCount}`,
      `Online-Zahlungen gesamt: ${this.formatInvoiceMoney(orderBreakdown.summary.onlineTotalAmount, 'de')} ${orderBreakdown.currency}`,
      `Bestellungen gesamt: ${orderBreakdown.summary.totalOrdersCount}`,
      `Umsatz gesamt: ${this.formatInvoiceMoney(orderBreakdown.summary.totalOrdersAmount, 'de')} ${orderBreakdown.currency}`,
    ];

    if (!orderBreakdown.orders.length) {
      return {
        title: 'Zahlungsdetails der Bestellungen',
        pageBreakBefore: true,
        rows: [
          'Keine bezahlten Bestellungen in diesem Leistungszeitraum gefunden.',
          ...rows,
        ],
      };
    }

    return {
      title: 'Zahlungsdetails der Bestellungen',
      pageBreakBefore: true,
      tables: [
        {
          columns: [
            { header: 'Bestell-ID', width: 180 },
            { header: 'Datum', width: 100 },
            { header: 'Bezahlt mit', width: 110 },
            {
              header: `Gesamt (${orderBreakdown.currency})`,
              width: 109,
            },
          ],
          rows: orderBreakdown.orders.map((order) => [
            order.id,
            this.formatInvoiceDate(order.date, 'UTC', 'de'),
            this.formatPayoutPaymentMethod(order.paidBy, 'de'),
            this.formatInvoiceMoney(order.total, 'de'),
          ]),
        },
      ],
      rows,
    };
  }

  private buildSubscriptionInvoiceEmailBody(
    invoice: Awaited<
      ReturnType<PackagePlansService['buildSubscriptionInvoice']>
    >,
  ) {
    return [
      `Hi ${invoice.restaurant?.name ?? invoice.tenant.name},`,
      '',
      `Please find attached DeliveryWay ${this.formatSubscriptionDocumentType(invoice.documentType).toLowerCase()} ${invoice.invoiceNumber}.`,
      '',
      `Package: ${invoice.packagePlan.name}`,
      `Service Period: ${this.formatInvoiceDate(invoice.servicePeriod.from)} - ${this.formatInvoiceDate(invoice.servicePeriod.to)}`,
      `Subscription Fee: ${this.formatInvoiceMoney(invoice.totals.subscriptionFeeAmount)} ${invoice.totals.currency}`,
      `Commission Fee: ${this.formatInvoiceMoney(invoice.totals.transactionFeeAmount)} ${invoice.totals.currency}`,
      `Commission Withheld From Weekly Payouts: -${this.formatInvoiceMoney(invoice.totals.weeklyCommissionDeductedAmount)} ${invoice.totals.currency}`,
      `Monthly Fee Withheld From Weekly Payouts: -${this.formatInvoiceMoney(invoice.totals.weeklyMonthlyFeeDeductedAmount)} ${invoice.totals.currency}`,
      `Additional Charges: ${this.formatInvoiceMoney(invoice.totals.additionalChargeAmount)} ${invoice.totals.currency}`,
      `Credits: -${this.formatInvoiceMoney(invoice.totals.deductionAmount)} ${invoice.totals.currency}`,
      `Fees Total: ${this.formatInvoiceMoney(invoice.totals.totalFeesAmount)} ${invoice.totals.currency}`,
      `Online Payment Credit: -${this.formatInvoiceMoney(invoice.totals.onlinePaymentCreditAmount)} ${invoice.totals.currency}`,
      invoice.documentType === 'CREDIT_NOTE'
        ? `Credit Note Amount: ${this.formatInvoiceMoney(invoice.totals.creditAmount)} ${invoice.totals.currency} remaining credit owed to the restaurant after DeliveryWay fees are deducted.`
        : `Invoice Amount Due: ${this.formatInvoiceMoney(invoice.totals.amountDue)} ${invoice.totals.currency}`,
      `Payment Status: ${invoice.paymentStatus}`,
      '',
      'DeliveryWay',
    ].join('\n');
  }

  private generateWeeklyPayoutInvoicePdf(
    invoice: Awaited<
      ReturnType<PackagePlansService['buildWeeklyPayoutInvoice']>
    >,
    locale: 'en' | 'de' = 'en',
  ) {
    const t = (en: string, de: string) => (locale === 'de' ? de : en);
    const usesExplicitReconciliation =
      invoice.totals.platformCommissionTreatment ===
      'BILLED_SEPARATELY_NOT_DEDUCTED';
    const payoutCycle =
      invoice.subscription?.payoutCycle ?? PackagePayoutCycle.WEEKLY;
    const payoutCycleLabel =
      locale === 'de'
        ? {
            [PackagePayoutCycle.DAILY]: 'Täglich',
            [PackagePayoutCycle.WEEKLY]: 'Wöchentlich',
            [PackagePayoutCycle.BIWEEKLY]: 'Zweiwöchentlich',
            [PackagePayoutCycle.MONTHLY]: 'Monatlich',
          }[payoutCycle]
        : this.formatInvoiceLabel(payoutCycle);
    return InvoicePdfBuilder.build({
      title:
        locale === 'de'
          ? `DeliveryWay Auszahlung (${payoutCycleLabel})`
          : `DeliveryWay ${this.formatInvoiceLabel(invoice.subscription?.payoutCycle ?? PackagePayoutCycle.WEEKLY)} Payout`,
      subtitle: t('Payout Statement', 'Auszahlungsabrechnung'),
      invoiceNumber: invoice.invoiceNumber,
      issuedAt: invoice.issuedAt,
      brandName: t(
        'Restaurant Commerce Platform',
        'Plattform für Restaurant-Handel',
      ),
      headerLines: this.deliveryWaysCompanyHeaderLines(
        invoice.platformLegalAddress,
      ),
      labels:
        locale === 'de'
          ? {
              invoiceNumber: 'Rechnungsnummer',
              issued: 'Ausgestellt',
              footer: 'Erstellt von DeliveryWay',
              page: 'Seite',
              of: 'von',
            }
          : undefined,
      meta: [
        {
          label: t('Shop ID', 'Shop-ID'),
          value: invoice.shopId ?? invoice.restaurant.id,
        },
        {
          label: t('Payout Cycle', 'Auszahlungszyklus'),
          value: payoutCycleLabel,
        },
        {
          label: t('Payout From', 'Auszahlung von'),
          value: this.formatInvoiceDate(
            invoice.period.from,
            invoice.restaurant.timezone,
            locale,
          ),
        },
        {
          label: t('Payout To', 'Auszahlung bis'),
          value: this.formatPayoutPeriodEnd(
            invoice.period.to,
            invoice.restaurant.timezone,
            locale,
          ),
        },
        {
          label: t('Orders Count', 'Anzahl Bestellungen'),
          value: invoice.totals.ordersCount,
        },
        { label: t('Currency', 'Währung'), value: invoice.totals.currency },
      ],
      sections: [
        {
          title: t('Restaurant', 'Restaurant'),
          rows: [
            `Restaurant: ${invoice.restaurant.name}`,
            `${t('Tenant', 'Mandant')}: ${invoice.tenant.name}`,
            `E-Mail: ${invoice.restaurant.billingEmail ?? t('N/A', 'k. A.')}`,
            `${t('Branch Owner', 'Filialinhaber')}: ${
              invoice.lineItems.find((item) => item.branch?.ownerName)?.branch
                ?.ownerName ?? t('N/A', 'k. A.')
            }`,
            `${t('Address', 'Adresse')}: ${invoice.restaurant.address ?? t('N/A', 'k. A.')}`,
            `${t('Tax ID', 'Steuernummer')}: ${invoice.restaurant.taxNumber ?? t('N/A', 'k. A.')}`,
          ],
        },
        {
          title: t('Settlement', 'Abrechnung'),
          tables: [
            {
              columns: [
                { header: t('Description', 'Beschreibung'), width: 320 },
                {
                  header: `${t('Amount', 'Betrag')} (${invoice.totals.currency})`,
                  width: 140,
                },
              ],
              rows: [
                [
                  t(
                    'Total Successful Order Amount',
                    'Gesamtbetrag erfolgreicher Bestellungen',
                  ),
                  this.formatInvoiceMoney(
                    invoice.totals.totalOrderAmount,
                    locale,
                  ),
                ],
                [
                  t(
                    'Gross Collected By Super Admin',
                    'Vom Superadmin brutto vereinnahmt',
                  ),
                  this.formatInvoiceMoney(invoice.totals.grossAmount, locale),
                ],
                [
                  usesExplicitReconciliation
                    ? t(
                        'Platform Commission Accrued - billed separately, not deducted',
                        'Angefallene Plattformprovision - separat abgerechnet, nicht abgezogen',
                      )
                    : t('Platform Commission', 'Plattformprovision'),
                  this.formatInvoiceMoney(
                    invoice.totals.platformCommissionAmount,
                    locale,
                  ),
                ],
                [
                  t(
                    'Restaurant-paid Transaction Fees',
                    'Vom Restaurant getragene Transaktionsgebühren',
                  ),
                  this.formatInvoiceMoney(
                    invoice.totals.restaurantTransactionFeeAmount,
                    locale,
                  ),
                ],
                [
                  t(
                    'Service Fee - tax included',
                    'Servicegebühr - einschließlich Steuern',
                  ),
                  this.formatInvoiceMoney(
                    invoice.totals.serviceFeeAmount,
                    locale,
                  ),
                ],
                ...(usesExplicitReconciliation
                  ? [
                      [
                        t(
                          'Previous Payouts Deducted',
                          'Abgezogene frühere Auszahlungen',
                        ),
                        this.formatInvoiceMoney(
                          invoice.totals.previousPayoutAmount,
                          locale,
                        ),
                      ],
                      [
                        t(
                          'Total Payout Deductions',
                          'Auszahlungsabzüge gesamt',
                        ),
                        this.formatInvoiceMoney(
                          invoice.totals.totalDeductionsAmount,
                          locale,
                        ),
                      ],
                      [
                        t('Reconciliation Difference', 'Abstimmungsdifferenz'),
                        this.formatInvoiceMoney(
                          invoice.totals.reconciliationDifferenceAmount,
                          locale,
                        ),
                      ],
                    ]
                  : []),
                [
                  t('Restaurant Payout Due', 'Auszahlung an Restaurant'),
                  this.formatInvoiceMoney(
                    invoice.totals.restaurantPayoutAmount,
                    locale,
                  ),
                ],
              ],
            },
          ],
          rows: [
            locale === 'de'
              ? 'Diese Abrechnung fasst die Nettoauszahlung an das Restaurant zusammen.'
              : invoice.note,
            usesExplicitReconciliation
              ? t(
                  'Accounting invariant: payout due equals gross collected minus the restaurant-paid transaction fees, service fee, and previous payouts shown above. Commission is billed separately and is not deducted here.',
                  'Abrechnungsregel: Die Auszahlung entspricht den Bruttoeinnahmen abzüglich der oben ausgewiesenen, vom Restaurant getragenen Transaktionsgebühren, Servicegebühr und früheren Auszahlungen. Die Provision wird separat abgerechnet und hier nicht abgezogen.',
                )
              : t(
                  'Accounting invariant: payout due equals gross collected minus the tax-inclusive commission, restaurant-paid transaction fees, service fee, and prior payouts shown above.',
                  'Abrechnungsregel: Die Auszahlung entspricht den Bruttoeinnahmen abzüglich der steuerinkludierten Provision, der vom Restaurant getragenen Transaktionsgebühren, der Servicegebühr und der oben ausgewiesenen vorherigen Auszahlungen.',
                ),
          ],
        },
        {
          title: t('Monthly Billing Status', 'Monatlicher Abrechnungsstatus'),
          tables: [
            {
              columns: [
                { header: t('Month', 'Monat'), width: 60 },
                {
                  header: t(
                    'Commission This Payout',
                    'Provision dieser Auszahlung',
                  ),
                  width: 150,
                },
                {
                  header: t('Commission Month Total', 'Provision im Monat'),
                  width: 150,
                },
                {
                  header: t(
                    'Commission Cap Left',
                    'Verbleibendes Provisionslimit',
                  ),
                  width: 139,
                },
              ],
              rows: invoice.monthlyBilling.months.map((month) => [
                String(month.month),
                this.formatInvoiceMoney(
                  Number(month.commissionDeductedThisPayout),
                  locale,
                ),
                this.formatInvoiceMoney(
                  Number(month.commissionDeductedThisMonth),
                  locale,
                ),
                month.commissionCapRemaining === null
                  ? t('N/A', 'k. A.')
                  : this.formatInvoiceMoney(
                      Number(month.commissionCapRemaining),
                      locale,
                    ),
              ]),
            },
            {
              columns: [
                { header: t('Month', 'Monat'), width: 60 },
                {
                  header: t('Monthly Fee Deducted', 'Abgezogene Monatsgebühr'),
                  width: 210,
                },
                {
                  header: t('Monthly Fee Outstanding', 'Offene Monatsgebühr'),
                  width: 229,
                },
              ],
              rows: invoice.monthlyBilling.months.map((month) => [
                String(month.month),
                this.formatInvoiceMoney(
                  Number(month.monthlyFeeDeductedThisMonth),
                  locale,
                ),
                this.formatInvoiceMoney(
                  Number(month.monthlyFeeOutstandingAmount),
                  locale,
                ),
              ]),
            },
          ],
        },
        this.buildWeeklyPayoutOrderBreakdownSection(invoice, locale),
      ],
    });
  }

  private buildWeeklyPayoutInvoiceEmailBody(
    invoice: Awaited<
      ReturnType<PackagePlansService['buildWeeklyPayoutInvoice']>
    >,
    locale: 'en' | 'de',
  ) {
    const t = (en: string, de: string) => (locale === 'de' ? de : en);
    const usesExplicitReconciliation =
      invoice.totals.platformCommissionTreatment ===
      'BILLED_SEPARATELY_NOT_DEDUCTED';
    const money = (value: number) =>
      `${this.formatInvoiceMoney(value, locale)} ${invoice.totals.currency}`;
    return [
      `${t('Hello', 'Guten Tag')} ${invoice.restaurant.name},`,
      '',
      `${t('Please find attached DeliveryWay payout invoice', 'Anbei erhalten Sie die DeliveryWay-Auszahlungsabrechnung')} ${invoice.invoiceNumber}.`,
      '',
      `${t('Payout Period', 'Auszahlungszeitraum')}: ${this.formatInvoiceDate(invoice.period.from, invoice.restaurant.timezone, locale)} - ${this.formatPayoutPeriodEnd(invoice.period.to, invoice.restaurant.timezone, locale)}`,
      `${t('Gross Collected', 'Brutto vereinnahmt')}: ${money(invoice.totals.grossAmount)}`,
      `${usesExplicitReconciliation ? t('Platform Commission Accrued - billed separately, not deducted', 'Angefallene Plattformprovision - separat abgerechnet, nicht abgezogen') : t('Platform Commission - tax included', 'Plattformprovision - einschließlich Steuern')}: ${money(invoice.totals.platformCommissionAmount)}`,
      `${t('Restaurant-paid Transaction Fees - tax included', 'Vom Restaurant getragene Transaktionsgebühren - einschließlich Steuern')}: ${money(invoice.totals.restaurantTransactionFeeAmount)}`,
      `${t('Service Fee - tax included', 'Servicegebühr - einschließlich Steuern')}: ${money(invoice.totals.serviceFeeAmount)}`,
      ...(usesExplicitReconciliation
        ? [
            `${t('Previous Payouts Deducted', 'Abgezogene frühere Auszahlungen')}: ${money(invoice.totals.previousPayoutAmount)}`,
            `${t('Total Payout Deductions', 'Auszahlungsabzüge gesamt')}: ${money(invoice.totals.totalDeductionsAmount)}`,
            `${t('Reconciliation Difference', 'Abstimmungsdifferenz')}: ${money(invoice.totals.reconciliationDifferenceAmount)}`,
          ]
        : []),
      `${t('Restaurant Payout Due', 'Auszahlung an Restaurant')}: ${money(invoice.totals.restaurantPayoutAmount)}`,
      '',
      'DeliveryWay',
    ].join('\n');
  }

  private async advanceSubscriptionBillingCursor(
    invoice: Awaited<
      ReturnType<PackagePlansService['buildSubscriptionInvoice']>
    >,
    paymentStatus?: PaymentStatus,
  ) {
    const subscription = await this.getSubscriptionOrThrow(
      invoice.subscriptionId,
    );
    if (
      subscription.endsAt &&
      invoice.servicePeriod.to >= subscription.endsAt
    ) {
      await this.packagePlansRepository.updateSubscription(
        invoice.subscriptionId,
        {
          nextBillingAt: null,
          status: SubscriptionStatus.EXPIRED,
          ...(paymentStatus ? { paymentStatus } : {}),
        },
      );
      return;
    }

    const nextBillingAt = this.resolveInitialBillingAt(
      invoice.packagePlan.billingInterval,
      invoice.servicePeriod.to,
      subscription.endsAt,
      subscription.startsAt,
    );
    await this.packagePlansRepository.updateSubscription(
      invoice.subscriptionId,
      {
        nextBillingAt,
        ...(paymentStatus ? { paymentStatus } : {}),
      },
    );
  }

  private async deliverSubscriptionInvoice(
    user: AuthUserContext,
    invoice: Awaited<
      ReturnType<PackagePlansService['buildSubscriptionInvoice']>
    >,
    recipientEmail: string,
  ) {
    if (!this.mailerService) {
      throw new InternalServerErrorException(
        'Mailer service is not configured',
      );
    }

    const fileName = `${invoice.invoiceNumber}.pdf`;
    const content = this.generateSubscriptionInvoicePdf(invoice);
    await this.mailerService.sendEmail(
      recipientEmail,
      `DeliveryWay ${this.formatSubscriptionDocumentType(
        invoice.documentType,
      ).toLowerCase()} ${invoice.invoiceNumber}`,
      this.buildSubscriptionInvoiceEmailBody(invoice),
      {
        attachments: [
          {
            filename: fileName,
            content,
            contentType: 'application/pdf',
          },
        ],
      },
    );

    await this.persistSubscriptionInvoice(user, invoice, {
      eventType: GeneratedInvoiceEventType.EMAILED,
      recipientEmail,
      status: GeneratedInvoiceStatus.SENT,
    });
  }

  private async deliverWeeklyPayoutInvoice(
    user: AuthUserContext,
    invoice: Awaited<
      ReturnType<PackagePlansService['buildWeeklyPayoutInvoice']>
    >,
    recipientEmail: string,
    generatedInvoiceId: string,
  ) {
    if (!this.mailerService) {
      throw new InternalServerErrorException(
        'Mailer service is not configured',
      );
    }
    const renderInvoice = invoice.lineItems.some((item) => !item.occurredAt)
      ? await this.enrichStoredPayoutInvoiceForRendering(invoice)
      : invoice;
    const locale = this.readPayoutInvoiceLocale(invoice);
    if (
      typeof this.packagePlansRepository.claimPayoutInvoiceEmail !== 'function'
    ) {
      await this.mailerService.sendEmail(
        recipientEmail,
        locale === 'de'
          ? `DeliveryWay Auszahlungsabrechnung ${invoice.invoiceNumber}`
          : `DeliveryWay payout invoice ${invoice.invoiceNumber}`,
        this.buildWeeklyPayoutInvoiceEmailBody(invoice, locale),
        {
          attachments: [
            {
              filename: `${invoice.invoiceNumber}.pdf`,
              content: this.generateWeeklyPayoutInvoicePdf(
                renderInvoice,
                locale,
              ),
              contentType: 'application/pdf',
            },
          ],
        },
      );
      return true;
    }

    const claimed = await this.packagePlansRepository.claimPayoutInvoiceEmail(
      generatedInvoiceId,
      new Date(),
    );
    if (!claimed || !claimed.claimToken) return false;
    const deliveryRecipient = claimed.recipientEmail;
    let fileName: string;
    let content: Buffer;

    try {
      fileName = `${invoice.invoiceNumber}.pdf`;
      content = this.generateWeeklyPayoutInvoicePdf(renderInvoice, locale);
    } catch (error) {
      await this.packagePlansRepository.markPayoutInvoiceEmailFailed({
        outboxId: claimed.id,
        claimToken: claimed.claimToken,
        attempts: claimed.attempts,
        failedAt: new Date(),
        error:
          error instanceof Error
            ? error.message
            : 'Email preparation failed before SMTP send',
      });
      throw error;
    }

    const startedAt = new Date();
    const sending =
      await this.packagePlansRepository.markPayoutInvoiceEmailSending({
        outboxId: claimed.id,
        claimToken: claimed.claimToken,
        startedAt,
      });
    if (sending.count !== 1) {
      throw new Error(
        'Payout email preparation lease expired before SMTP send',
      );
    }

    try {
      await this.mailerService.sendEmail(
        deliveryRecipient,
        locale === 'de'
          ? `DeliveryWay Auszahlungsabrechnung ${invoice.invoiceNumber}`
          : `DeliveryWay payout invoice ${invoice.invoiceNumber}`,
        this.buildWeeklyPayoutInvoiceEmailBody(invoice, locale),
        {
          attachments: [
            {
              filename: fileName,
              content,
              contentType: 'application/pdf',
            },
          ],
          messageId: `<${claimed.providerMessageKey}>`,
        },
      );
      const sentAt = new Date();
      const markedSent =
        await this.packagePlansRepository.markPayoutInvoiceEmailSent({
          outboxId: claimed.id,
          generatedInvoiceId,
          recipientEmail: deliveryRecipient,
          actorId: user.uid,
          claimToken: claimed.claimToken,
          providerMessageKey: claimed.providerMessageKey,
          sentAt,
        });
      if (!markedSent) {
        await this.packagePlansRepository.markPayoutInvoiceEmailUnknown({
          outboxId: claimed.id,
          claimToken: claimed.claimToken,
          detectedAt: sentAt,
          error:
            'SMTP accepted the message but the accepted outcome could not be recorded',
        });
        throw new Error(
          'Payout email delivery requires reconciliation before any resend',
        );
      }
      return true;
    } catch (error) {
      await this.packagePlansRepository.markPayoutInvoiceEmailUnknown({
        outboxId: claimed.id,
        claimToken: claimed.claimToken,
        detectedAt: new Date(),
        error:
          error instanceof Error
            ? error.message
            : 'SMTP delivery outcome is unknown',
      });
      throw error;
    }
  }

  private ensureInvoiceAutomationConfigured() {
    if (!this.mailerService || !this.invoiceRecordsService) {
      throw new InternalServerErrorException(
        'Invoice automation is not configured',
      );
    }
  }

  private systemInvoiceUser() {
    return {
      uid: 'system:invoice-automation',
      role: UserRoleEnum.SUPER_ADMIN,
    } as AuthUserContext;
  }

  private async persistSubscriptionInvoice(
    user: AuthUserContext,
    invoice: Awaited<
      ReturnType<PackagePlansService['buildSubscriptionInvoice']>
    >,
    options: {
      eventType?: GeneratedInvoiceEventType;
      recipientEmail?: string;
      status?: GeneratedInvoiceStatus;
    } = {},
  ) {
    if (!this.invoiceRecordsService) return;

    await this.invoiceRecordsService.persist({
      invoiceNumber: invoice.invoiceNumber,
      kind: GeneratedInvoiceKind.SUBSCRIPTION,
      status: options.status,
      sourceKey: this.buildSubscriptionInvoiceSourceKey(invoice),
      tenantId: invoice.tenant.id,
      restaurantId: invoice.restaurant?.id,
      subscriptionId: invoice.subscriptionId,
      periodFrom: invoice.servicePeriod.from,
      periodTo: invoice.servicePeriod.to,
      currency: invoice.totals.currency,
      totalAmount: invoice.totals.totalAmount,
      snapshot: invoice as unknown as Prisma.InputJsonValue,
      actorId: user.uid,
      eventType: options.eventType,
      recipientEmail: options.recipientEmail,
    });
  }

  private buildWeeklyPayoutAllocations(
    invoice: Awaited<
      ReturnType<PackagePlansService['buildWeeklyPayoutInvoice']>
    >,
  ) {
    if (!invoice.subscription) return [];
    const allocations: MonthlyPayoutAllocationInput[] = [];
    const sourceKey = this.buildWeeklyPayoutInvoiceSourceKey(invoice);
    const isSpecialPayout = sourceKey.includes(':special:');
    for (const rawMonth of invoice.monthlyBilling.months) {
      const month = rawMonth as {
        month: string;
        commissionDeductedThisPayout: number;
        monthlyFeeDeductedThisPayout: number;
      };
      const monthLines = invoice.lineItems.filter(
        (line) => line.billingMonth === month.month,
      );
      const grossCommissionableAmount = this.sumDecimalValues(
        monthLines.map((line) => new Prisma.Decimal(line.totalOrderAmount)),
      );
      const availablePayoutAmount = this.sumDecimalValues(
        monthLines.map((line) =>
          new Prisma.Decimal(line.restaurantPayoutAmount).plus(
            line.monthlyFeeAmount,
          ),
        ),
      );
      const monthlyFeeVatMultiplier = new Prisma.Decimal(1).plus(
        new Prisma.Decimal(invoice.subscription.vatPercentage).div(100),
      );
      const availableForMonthlyFeeAmount = this.sumDecimalValues(
        monthLines.map((line) =>
          new Prisma.Decimal(line.restaurantPayoutAmount)
            .plus(line.monthlyFeeAmount)
            .plus(line.monthlyFeeVatAmount),
        ),
      )
        .div(monthlyFeeVatMultiplier)
        .toDecimalPlaces(2);
      const allocationSourceKey = [sourceKey, month.month].join(':');
      const snapshotHash = createHash('sha256')
        .update(
          JSON.stringify({
            allocationSourceKey,
            commission: month.commissionDeductedThisPayout,
            monthlyFee: month.monthlyFeeDeductedThisPayout,
            payoutCycle: invoice.subscription.payoutCycle,
            payoutOpportunities: payoutOpportunitiesInLocalMonth(
              invoice.subscription.payoutCycle,
              month.month,
            ),
            payout: availablePayoutAmount.toString(),
          }),
        )
        .digest('hex');
      allocations.push({
        tenantId: invoice.tenant.id,
        restaurantId: invoice.restaurant.id,
        subscriptionId: invoice.subscription.id,
        localMonth: month.month,
        timezone: invoice.restaurant.timezone,
        currency: invoice.totals.currency,
        sourceKey: allocationSourceKey,
        grossCommissionableAmount,
        commissionableOrderCount: monthLines.length,
        availablePayoutAmount,
        availableForMonthlyFeeAmount,
        packagePlanId: invoice.subscription.packagePlanId,
        billingModel: invoice.subscription.billingModel,
        commissionType: invoice.subscription.commissionType,
        commissionCapAmount:
          invoice.subscription.commissionCapAmount === null
            ? null
            : new Prisma.Decimal(invoice.subscription.commissionCapAmount),
        commissionPercentage: new Prisma.Decimal(
          invoice.subscription.commissionPercentage,
        ),
        commissionFixedAmount: new Prisma.Decimal(
          invoice.subscription.commissionFixedAmount,
        ),
        vatPercentage: new Prisma.Decimal(invoice.subscription.vatPercentage),
        monthlyFeeAmount: new Prisma.Decimal(
          invoice.subscription.monthlyFeeAmount,
        ),
        payoutCycle: invoice.subscription.payoutCycle,
        payoutOpportunities: payoutOpportunitiesInLocalMonth(
          invoice.subscription.payoutCycle,
          month.month,
        ),
        snapshotHash,
        expectedCommissionAmount: new Prisma.Decimal(
          month.commissionDeductedThisPayout,
        ),
        expectedMonthlyFeeAmount: new Prisma.Decimal(
          month.monthlyFeeDeductedThisPayout,
        ),
        isSpecialPayout,
      });
    }
    return allocations;
  }

  private async persistWeeklyPayoutInvoice(
    user: AuthUserContext,
    invoice: Awaited<
      ReturnType<PackagePlansService['buildWeeklyPayoutInvoice']>
    >,
    options: {
      eventType?: GeneratedInvoiceEventType;
      recipientEmail?: string;
      status?: GeneratedInvoiceStatus;
      lockToken?: string;
      finalizedAt?: Date;
      automaticPayoutEligible?: boolean;
      auditMetadata?: Prisma.InputJsonObject;
    } = {},
  ) {
    if (!this.invoiceRecordsService) return;

    if (options.status === GeneratedInvoiceStatus.SENT) {
      return this.packagePlansRepository.finalizePayoutInvoice({
        invoiceNumber: invoice.invoiceNumber,
        sourceKey: this.buildWeeklyPayoutInvoiceSourceKey(invoice),
        tenantId: invoice.tenant.id,
        restaurantId: invoice.restaurant.id,
        subscriptionId: invoice.subscription?.id ?? null,
        periodFrom: invoice.period.from,
        periodTo: invoice.period.to,
        currency: invoice.totals.currency,
        totalAmount: new Prisma.Decimal(invoice.totals.restaurantPayoutAmount),
        snapshot: invoice as unknown as Prisma.InputJsonValue,
        actorId: user.uid,
        lockToken: options.lockToken,
        finalizedAt: options.finalizedAt ?? invoice.period.to,
        recipientEmail: options.recipientEmail,
        automaticPayoutEligible: options.automaticPayoutEligible ?? false,
        allocations: this.buildWeeklyPayoutAllocations(invoice),
        auditMetadata: options.auditMetadata,
      });
    }

    await this.invoiceRecordsService.persist({
      invoiceNumber: invoice.invoiceNumber,
      kind: GeneratedInvoiceKind.WEEKLY_PAYOUT,
      status: options.status,
      sourceKey: this.buildWeeklyPayoutInvoiceSourceKey(invoice),
      tenantId: invoice.tenant.id,
      restaurantId: invoice.restaurant.id,
      periodFrom: invoice.period.from,
      periodTo: invoice.period.to,
      currency: invoice.totals.currency,
      totalAmount: invoice.totals.restaurantPayoutAmount,
      snapshot: invoice as unknown as Prisma.InputJsonValue,
      actorId: user.uid,
      eventType: options.eventType,
      recipientEmail: options.recipientEmail,
    });
  }

  private buildSubscriptionInvoiceSourceKey(
    invoice: Awaited<
      ReturnType<PackagePlansService['buildSubscriptionInvoice']>
    >,
  ) {
    return `${invoice.subscriptionId}:${invoice.servicePeriod.from.toISOString()}:${invoice.servicePeriod.to.toISOString()}`;
  }

  private buildWeeklyPayoutInvoiceSourceKey(
    invoice: Awaited<
      ReturnType<PackagePlansService['buildWeeklyPayoutInvoice']>
    > & { sourceKey?: string },
  ) {
    return (
      invoice.sourceKey ??
      this.buildRegularPayoutSourceKey(
        invoice.restaurant.id,
        invoice.period.from,
        invoice.period.to,
      )
    );
  }

  private buildRegularPayoutSourceKey(
    restaurantId: string,
    from: Date,
    to: Date,
  ) {
    return `payout:regular:${restaurantId}:${from.toISOString()}:${to.toISOString()}`;
  }

  private resolveLastCompletedPayoutPeriod(
    payoutCycle: PackagePayoutCycle,
    now: Date,
    timezone = 'Europe/Berlin',
  ) {
    return lastCompletedRestaurantPayoutPeriod(payoutCycle, now, timezone);
  }

  private asJsonObject(value: Prisma.JsonValue | null) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return {};
    }

    return value as Record<string, Prisma.JsonValue>;
  }

  private readString(value: Prisma.JsonValue | undefined) {
    return typeof value === 'string' && value.trim() ? value.trim() : null;
  }

  private readDecimal(value: Prisma.JsonValue | undefined) {
    if (typeof value === 'number' || typeof value === 'string') {
      return new Prisma.Decimal(value).toDecimalPlaces(2);
    }

    return new Prisma.Decimal(0);
  }

  private readNestedString(
    object: Record<string, Prisma.JsonValue>,
    path: string[],
  ) {
    let current: Prisma.JsonValue | undefined = object;
    for (const key of path) {
      if (!current || typeof current !== 'object' || Array.isArray(current)) {
        return null;
      }

      current = (current as Record<string, Prisma.JsonValue>)[key];
    }

    return typeof current === 'string' && current.trim()
      ? current.trim()
      : null;
  }

  private readFirstPath(
    object: Record<string, Prisma.JsonValue>,
    paths: string[][],
  ) {
    for (const path of paths) {
      let current: Prisma.JsonValue | undefined = object;
      for (const key of path) {
        if (!current || typeof current !== 'object' || Array.isArray(current)) {
          current = undefined;
          break;
        }
        current = (current as Record<string, Prisma.JsonValue>)[key];
      }
      if (current !== undefined && current !== null) {
        return current;
      }
    }

    return null;
  }

  private readStringValue(value: unknown) {
    return typeof value === 'string' && value.trim() ? value.trim() : null;
  }

  private readSettingsString(
    sources: Record<string, Prisma.JsonValue>[],
    paths: string[][],
  ) {
    for (const source of sources) {
      const value = this.readFirstPath(source, paths);
      const text = this.readStringValue(value);
      if (text) return text;
    }

    return null;
  }

  private deliveryWaysCompanyHeaderLines(legalAddress?: string | null) {
    return legalAddress ? [legalAddress] : [];
  }

  private async resolveDeliveryWayLegalAddress() {
    const settings = await this.globalSettingsService?.getSettings();
    const landing = settings?.data?.landingPageSettings;
    const profile = landing?.legalProfile;
    const address = profile?.businessAddress;
    if (!address) return landing?.address?.trim() || null;

    const parts = [
      [address.street, address.shopNumber].filter(Boolean).join(' '),
      [address.postalCode, address.city].filter(Boolean).join(' '),
      address.country,
    ].filter((part): part is string => Boolean(part));
    return parts.join(', ') || landing?.address?.trim() || null;
  }

  private resolveBranchOwnerName(
    branch:
      | {
          manager?: {
            profile?: {
              firstName?: string | null;
              lastName?: string | null;
            } | null;
          } | null;
          users?: Array<{
            profile?: {
              firstName?: string | null;
              lastName?: string | null;
            } | null;
          }>;
        }
      | null
      | undefined,
  ) {
    const profile = branch?.manager?.profile ?? branch?.users?.[0]?.profile;
    const name = [profile?.firstName, profile?.lastName]
      .map((part) => part?.trim())
      .filter(Boolean)
      .join(' ');
    return name || null;
  }

  private resolveBranchAddressRecord(
    address:
      | {
          street?: string | null;
          area?: string | null;
          postalCode?: string | null;
          city?: string | null;
        }
      | null
      | undefined,
  ) {
    if (!address) return null;
    const street = [address.street, address.area]
      .map((value) => value?.trim())
      .filter(Boolean)
      .join(' ');
    const city = [address.postalCode, address.city]
      .map((value) => value?.trim())
      .filter(Boolean)
      .join(' ');
    return [street, city].filter(Boolean).join(', ') || null;
  }

  private resolveCompactBranchAddress(settings: Prisma.JsonValue | null) {
    const root = this.asJsonObject(settings);
    const address = this.asJsonObject(
      this.readFirstPath(root, [
        ['legalProfile', 'businessAddress'],
        ['businessAddress'],
        ['address'],
      ]),
    );
    return formatInvoiceAddress(address);
  }

  private resolveApprovedBusinessOwnerEmail(tenant: {
    id: string;
    owner?: {
      email?: string | null;
      role?: string;
      tenantId?: string | null;
      isApproved?: boolean;
      isActive?: boolean;
      deletedAt?: Date | null;
    } | null;
  }) {
    const owner = tenant.owner;
    if (
      !owner ||
      owner.role !== UserRoleEnum.BUSINESS_ADMIN ||
      owner.tenantId !== tenant.id ||
      owner.isApproved !== true ||
      owner.isActive !== true ||
      owner.deletedAt
    ) {
      return null;
    }
    return owner.email?.trim().toLowerCase() || null;
  }

  private assertCanonicalRecipientOverride(
    requestedEmail: string | undefined,
    canonicalEmail: string,
  ) {
    if (
      requestedEmail &&
      requestedEmail.trim().toLowerCase() !== canonicalEmail.toLowerCase()
    ) {
      throw new BadRequestException(
        'Invoice delivery recipient must match the approved primary Business Owner info email',
      );
    }
  }

  private formatPayoutPeriodEnd(
    value: Date,
    timeZone = 'UTC',
    locale: 'en' | 'de' = 'en',
  ) {
    return this.formatInvoiceDate(
      new Date(value.getTime() - 1),
      timeZone,
      locale,
    );
  }

  private buildPayoutExportFileName(
    invoice: Awaited<
      ReturnType<PackagePlansService['buildWeeklyPayoutInvoice']>
    >,
  ) {
    const periodFrom = this.formatPayoutExportDate(
      invoice.period.from,
      invoice.restaurant.timezone,
    );
    const periodTo = this.formatPayoutExportDate(
      new Date(invoice.period.to.getTime() - 1),
      invoice.restaurant.timezone,
    );
    return (
      [
        'deliveryway-payout',
        `shop-${invoice.shopId ?? invoice.restaurant.id}`,
        `${periodFrom}_to_${periodTo}`,
      ].join('_') + '.pdf'
    );
  }

  private buildDatevCsv(
    invoices: Awaited<
      ReturnType<PackagePlansRepository['listMonthlyGeneratedInvoices']>
    >,
    query: MonthlyInvoiceDatevExportQueryDto,
  ) {
    const revenueAccount = query.revenueAccount ?? 'TODO_REVENUE_ACCOUNT';
    const debtorAccount = query.debtorAccount ?? 'TODO_DEBTOR_ACCOUNT';
    const taxAccount = query.taxAccount ?? 'TODO_TAX_ACCOUNT';
    const header = [
      'Belegdatum',
      'Belegnummer',
      'Dokumenttyp',
      'Rechnungstyp',
      'Soll/Haben',
      'Betrag',
      'Waehrung',
      'Debitorenkonto',
      'Erloeskonto',
      'Steuerkonto',
      'BU-Schluessel',
      'RestaurantId',
      'SubscriptionId',
      'OrderId',
      'Buchungstext',
      'MappingHinweis',
    ];
    const rows = invoices.map((invoice) => {
      const snapshot = this.asJsonObject(invoice.snapshot);
      const documentType =
        this.readStringValue(snapshot.documentType) ??
        (invoice.invoiceNumber.startsWith('CRN-') ? 'CREDIT_NOTE' : 'INVOICE');
      const amount = new Prisma.Decimal(invoice.totalAmount)
        .toDecimalPlaces(2)
        .toNumber();
      const isCreditNote = documentType === 'CREDIT_NOTE';

      return [
        this.formatInvoiceDate(invoice.createdAt),
        invoice.invoiceNumber,
        invoice.kind,
        documentType,
        isCreditNote ? 'H' : 'S',
        this.formatInvoiceMoney(amount),
        invoice.currency,
        debtorAccount,
        revenueAccount,
        taxAccount,
        'TODO_BU_KEY',
        invoice.restaurantId ?? '',
        invoice.subscriptionId ?? '',
        invoice.orderId ?? '',
        this.buildDatevBookingText(snapshot, invoice.invoiceNumber),
        'DATEV account numbers are placeholders; configure debtor/revenue/tax/BU mapping with accountant before import.',
      ];
    });

    return [header, ...rows]
      .map((row) => row.map((value) => this.csvEscape(String(value))).join(','))
      .join('\n');
  }

  private buildDatevBookingText(
    snapshot: Record<string, Prisma.JsonValue>,
    invoiceNumber: string,
  ) {
    const restaurant = this.asJsonObject(snapshot.restaurant ?? null);
    const restaurantName = this.readStringValue(restaurant.name);
    return restaurantName
      ? `DeliveryWay ${invoiceNumber} ${restaurantName}`
      : `DeliveryWay ${invoiceNumber}`;
  }

  private csvEscape(value: string) {
    if (/[",\n\r]/.test(value)) {
      return `"${value.replace(/"/g, '""')}"`;
    }

    return value;
  }

  private formatSubscriptionDocumentType(documentType: string) {
    return documentType === 'CREDIT_NOTE' ? 'Credit Note' : 'Invoice';
  }

  private readPayoutInvoiceLocale(invoice: unknown): 'en' | 'de' {
    if (!invoice || typeof invoice !== 'object' || Array.isArray(invoice)) {
      return 'en';
    }
    return (invoice as { locale?: unknown }).locale === 'de' ? 'de' : 'en';
  }

  private formatInvoiceMoney(
    value: number | string | null | undefined,
    locale: 'en' | 'de' = 'en',
  ) {
    if (locale === 'en') return Number(value ?? 0).toFixed(2);
    return new Intl.NumberFormat('de-DE', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(Number(value ?? 0));
  }

  private formatInvoiceLabel(value: string) {
    return value
      .toLowerCase()
      .split('_')
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(' ');
  }

  private formatGermanInvoiceStatus(value: string) {
    const labels: Record<string, string> = {
      DAILY: 'Täglich',
      WEEKLY: 'Wöchentlich',
      BIWEEKLY: 'Zweiwöchentlich',
      MONTHLY: 'Monatlich',
      YEARLY: 'Jährlich',
      PENDING: 'Ausstehend',
      PAID: 'Bezahlt',
      REQUESTED: 'Angefragt',
      APPROVED: 'Genehmigt',
      REJECTED: 'Abgelehnt',
      FAILED: 'Fehlgeschlagen',
      COMPLETED: 'Abgeschlossen',
      CANCELLED: 'Storniert',
      PROCESSING: 'In Bearbeitung',
    };
    const normalized = value.trim().toUpperCase();
    return labels[normalized] ?? this.formatInvoiceLabel(value);
  }

  private formatPayoutPaymentMethod(
    value: string | null | undefined,
    locale: 'en' | 'de',
  ) {
    const normalized = value?.trim().toUpperCase() ?? 'N/A';
    if (locale === 'en') return this.formatInvoiceLabel(normalized);

    const germanLabels: Record<string, string> = {
      CARD: 'Karte',
      CASH: 'Barzahlung',
      CASH_ON_DELIVERY: 'Barzahlung bei Lieferung',
      COD: 'Barzahlung bei Lieferung',
      CARD_ON_DELIVERY: 'Karte bei Lieferung',
      ONLINE: 'Online-Zahlung',
      BANK_TRANSFER: 'Banküberweisung',
      STRIPE: 'Stripe',
      PAYPAL: 'PayPal',
      EASYPAISA: 'Easypaisa',
      JAZZCASH: 'JazzCash',
      WALLET: 'Guthaben',
      'N/A': 'k. A.',
    };
    return germanLabels[normalized] ?? this.formatInvoiceLabel(normalized);
  }

  private formatInvoiceDate(
    value: Date | null | undefined,
    timeZone = 'UTC',
    locale: 'en' | 'de' = 'en',
  ) {
    if (!value) return locale === 'de' ? 'k. A.' : 'N/A';
    return new Intl.DateTimeFormat('de-DE', {
      timeZone,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    }).format(value);
  }

  private formatPayoutExportDate(value: Date, timeZone: string) {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    }).formatToParts(value);
    const part = (type: Intl.DateTimeFormatPartTypes) =>
      parts.find((item) => item.type === type)?.value ?? '';
    return `${part('year')}-${part('month')}-${part('day')}`;
  }

  private formatInvoiceDateTime(
    value: Date | null | undefined,
    timeZone: string,
    locale: 'en' | 'de' = 'en',
  ) {
    if (!value) return locale === 'de' ? 'k. A.' : 'N/A';
    return new Intl.DateTimeFormat('de-DE', {
      timeZone,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(value);
  }

  private parseStoredInvoiceDate(value: unknown) {
    const date = value instanceof Date ? value : new Date(String(value));
    if (Number.isNaN(date.getTime())) {
      throw new InternalServerErrorException(
        'Stored invoice snapshot contains an invalid date',
      );
    }

    return date;
  }

  private hydrateStoredPayoutInvoiceSnapshot(
    snapshot: Prisma.JsonValue,
    preserveStoredPayoutAmount = false,
  ) {
    const invoice = snapshot as unknown as Awaited<
      ReturnType<PackagePlansService['buildWeeklyPayoutInvoice']>
    >;
    const legacyTotals = invoice.totals as unknown as {
      vatAmount?: number;
      monthlyFeeDeductedAmount?: number;
      monthlyFeeOutstandingAmount?: number;
      platformCommissionDeductedAmount?: number;
      platformCommissionTreatment?: string;
      totalDeductionsAmount?: number;
      serviceFeeDeductedNetAmount?: number;
      serviceFeeDeductedAmount?: number;
    };
    const monthlyFeeDeductedAmount = legacyTotals.monthlyFeeDeductedAmount ?? 0;
    const usesTaxInclusiveTotals =
      typeof invoice.totals.serviceFeeAmount === 'number';
    const usesExplicitReconciliation =
      (legacyTotals.platformCommissionTreatment ===
        'BILLED_SEPARATELY_NOT_DEDUCTED' ||
        legacyTotals.platformCommissionTreatment ===
          'DEDUCTED_AS_SERVICE_FEE') &&
      typeof legacyTotals.totalDeductionsAmount === 'number';
    const deductsCommissionAsServiceFee =
      legacyTotals.platformCommissionTreatment === 'DEDUCTED_AS_SERVICE_FEE';
    const serviceFeeDeductedNetAmount =
      legacyTotals.serviceFeeDeductedNetAmount ??
      (deductsCommissionAsServiceFee &&
      typeof invoice.totals.serviceFeeNetAmount === 'number'
        ? invoice.totals.serviceFeeNetAmount
        : 0);
    const serviceFeeDeductedAmount =
      legacyTotals.serviceFeeDeductedAmount ??
      (deductsCommissionAsServiceFee &&
      typeof invoice.totals.serviceFeeAmount === 'number'
        ? invoice.totals.serviceFeeAmount
        : 0);
    const calculatedRestaurantPayoutAmount = Number(
      Prisma.Decimal.max(
        new Prisma.Decimal(invoice.totals.grossAmount).minus(
          usesExplicitReconciliation
            ? (legacyTotals.totalDeductionsAmount ?? 0)
            : new Prisma.Decimal(invoice.totals.platformCommissionAmount)
                .plus(invoice.totals.restaurantTransactionFeeAmount)
                .plus(invoice.totals.previousPayoutAmount ?? 0)
                .plus(
                  usesTaxInclusiveTotals
                    ? invoice.totals.serviceFeeAmount
                    : (legacyTotals.vatAmount ?? 0) + monthlyFeeDeductedAmount,
                ),
        ),
        new Prisma.Decimal(0),
      ).toDecimalPlaces(2),
    );
    const storedRestaurantPayoutAmount = invoice.totals.restaurantPayoutAmount;
    const restaurantPayoutAmount =
      preserveStoredPayoutAmount &&
      storedRestaurantPayoutAmount !== null &&
      storedRestaurantPayoutAmount !== undefined
        ? Number(storedRestaurantPayoutAmount)
        : calculatedRestaurantPayoutAmount;

    return {
      ...invoice,
      monthlyBilling: invoice.monthlyBilling ?? { months: [] },
      totals: {
        ...invoice.totals,
        monthlyFeeDeductedAmount,
        monthlyFeeOutstandingAmount:
          legacyTotals.monthlyFeeOutstandingAmount ?? 0,
        serviceFeeDeductedNetAmount,
        serviceFeeDeductedAmount,
        restaurantPayoutAmount,
      },
      issuedAt: this.parseStoredInvoiceDate(invoice.issuedAt),
      period: {
        from: this.parseStoredInvoiceDate(invoice.period.from),
        to: this.parseStoredInvoiceDate(invoice.period.to),
      },
      lineItems: invoice.lineItems.map((item) => ({
        ...item,
        paidAt: item.paidAt ? this.parseStoredInvoiceDate(item.paidAt) : null,
        occurredAt: item.occurredAt
          ? this.parseStoredInvoiceDate(item.occurredAt)
          : null,
      })),
    };
  }

  private async enrichStoredPayoutInvoiceForRendering(
    invoice: Awaited<
      ReturnType<PackagePlansService['buildWeeklyPayoutInvoice']>
    >,
    preserveSnapshotIdentity = false,
  ) {
    const tenantId = invoice.tenant?.id;
    const branchIds = [
      ...new Set(
        invoice.lineItems
          .map((item) => item.branch?.id)
          .filter((id): id is string => Boolean(id)),
      ),
    ].slice(0, 500);
    const orderIds = [
      ...new Set(
        invoice.lineItems
          .filter((item) => !item.occurredAt)
          .map((item) => item.orderId),
      ),
    ];
    const [displayScope, platformLegalAddress, orderTimestamps] =
      await Promise.all([
        !preserveSnapshotIdentity &&
        tenantId &&
        typeof this.packagePlansRepository.findPayoutInvoiceDisplayScope ===
          'function'
          ? this.packagePlansRepository.findPayoutInvoiceDisplayScope(
              invoice.restaurant.id,
              tenantId,
              branchIds,
            )
          : Promise.resolve(null),
        invoice.platformLegalAddress
          ? Promise.resolve(invoice.platformLegalAddress)
          : this.resolveDeliveryWayLegalAddress(),
        this.findPayoutInvoiceOrderTimestamps(
          invoice.restaurant.id,
          tenantId,
          orderIds,
        ),
      ]);
    const orderTimestampsById = new Map(
      orderTimestamps.map((order) => [order.id, order]),
    );

    if (!displayScope) {
      return {
        ...invoice,
        platformLegalAddress,
        lineItems: invoice.lineItems.map((item) => ({
          ...item,
          occurredAt:
            item.occurredAt ??
            this.resolvePayoutOrderOccurredAt(
              orderTimestampsById.get(item.orderId),
            ),
        })),
      };
    }

    const branchesById = new Map(
      displayScope.branches.map((branch) => [branch.id, branch]),
    );
    const primaryBranch =
      displayScope.branches.find((branch) => branch.isMain) ??
      displayScope.branches[0];
    const currentRestaurantAddress =
      (primaryBranch
        ? (this.resolveBranchAddressRecord(primaryBranch.address) ??
          this.resolveCompactBranchAddress(primaryBranch.settings))
        : null) ??
      this.resolveCompactBranchAddress(displayScope.settings) ??
      invoice.restaurant.address;

    return {
      ...invoice,
      platformLegalAddress,
      restaurant: {
        ...invoice.restaurant,
        address: currentRestaurantAddress,
      },
      lineItems: invoice.lineItems.map((item) => {
        const occurredAt =
          item.occurredAt ??
          this.resolvePayoutOrderOccurredAt(
            orderTimestampsById.get(item.orderId),
          );
        const currentBranch = item.branch
          ? branchesById.get(item.branch.id)
          : undefined;
        if (!item.branch || !currentBranch) return { ...item, occurredAt };

        return {
          ...item,
          occurredAt,
          branch: {
            ...item.branch,
            name: currentBranch.name,
            ownerName:
              this.resolveBranchOwnerName(currentBranch) ??
              (currentBranch.id === primaryBranch?.id
                ? this.resolveBranchOwnerName({ users: displayScope.users })
                : null),
            address:
              this.resolveBranchAddressRecord(currentBranch.address) ??
              this.resolveCompactBranchAddress(currentBranch.settings) ??
              item.branch.address,
          },
        };
      }),
    };
  }

  private async findPayoutInvoiceOrderTimestamps(
    restaurantId: string,
    tenantId: string | undefined,
    orderIds: string[],
  ) {
    if (
      !tenantId ||
      typeof this.packagePlansRepository.findPayoutInvoiceOrderTimestamps !==
        'function'
    ) {
      return [];
    }

    const timestamps: Awaited<
      ReturnType<PackagePlansRepository['findPayoutInvoiceOrderTimestamps']>
    > = [];
    for (
      let offset = 0;
      offset < orderIds.length;
      offset += PAYOUT_RENDER_ORDER_TIMESTAMP_BATCH_SIZE
    ) {
      timestamps.push(
        ...(await this.packagePlansRepository.findPayoutInvoiceOrderTimestamps(
          restaurantId,
          tenantId,
          orderIds.slice(
            offset,
            offset + PAYOUT_RENDER_ORDER_TIMESTAMP_BATCH_SIZE,
          ),
        )),
      );
    }
    return timestamps;
  }

  private resolvePayoutOrderOccurredAt(
    order:
      | {
          paidAt: Date | null;
          deliveredAt: Date | null;
          orderTime: Date | null;
          createdAt: Date;
        }
      | undefined,
  ): Date | null {
    return (
      order?.paidAt ??
      order?.deliveredAt ??
      order?.orderTime ??
      order?.createdAt ??
      null
    );
  }

  private formatCommissionSummary(
    commissionType: string,
    commissionPercentage: number,
    commissionFixedAmount: number,
  ) {
    if (commissionType === 'PERCENTAGE') {
      return `${commissionPercentage}%`;
    }

    if (commissionType === 'FIXED') {
      return this.formatInvoiceMoney(commissionFixedAmount);
    }

    const parts: string[] = [];
    if (commissionPercentage > 0) parts.push(`${commissionPercentage}%`);
    if (commissionFixedAmount > 0) {
      parts.push(this.formatInvoiceMoney(commissionFixedAmount));
    }

    return parts.length ? parts.join(' + ') : '0.00';
  }

  private assertBillingModelAmounts(input: {
    billingModel?: PackageBillingModel;
    planPrice?: Prisma.Decimal;
    commissionType?: PackageCommissionType;
    commissionPercentage?: Prisma.Decimal;
    commissionFixedAmount?: Prisma.Decimal;
    commissionCapAmount?: Prisma.Decimal | null;
  }): void {
    const planPrice = input.planPrice ?? new Prisma.Decimal(0);
    const commissionType =
      input.commissionType ?? PackageCommissionType.PERCENTAGE;
    const commissionPercentage =
      input.commissionPercentage ?? new Prisma.Decimal(0);
    const commissionFixedAmount =
      input.commissionFixedAmount ?? new Prisma.Decimal(0);
    const commissionCapAmount = input.commissionCapAmount;

    if (!input.billingModel) {
      throw new BadRequestException('Billing model is required');
    }

    if (input.billingModel === PackageBillingModel.COMMISSION) {
      if (planPrice.greaterThan(0)) {
        throw new BadRequestException(
          'Commission based plans cannot have a fixed plan price',
        );
      }

      this.assertCommissionAmount(
        commissionType,
        commissionPercentage,
        commissionFixedAmount,
        'Commission based plans',
      );
    }

    if (input.billingModel === PackageBillingModel.PLAN) {
      if (planPrice.lessThanOrEqualTo(0)) {
        throw new BadRequestException(
          'Plan based packages require a fixed plan price',
        );
      }

      if (
        commissionPercentage.greaterThan(0) ||
        commissionFixedAmount.greaterThan(0)
      ) {
        throw new BadRequestException(
          'Plan based packages cannot have commission charges',
        );
      }

      if (commissionCapAmount?.greaterThan(0)) {
        throw new BadRequestException(
          'Plan based packages cannot have a commission cap amount',
        );
      }
    }

    if (
      input.billingModel === PackageBillingModel.HYBRID &&
      planPrice.lessThanOrEqualTo(0)
    ) {
      throw new BadRequestException(
        'Hybrid packages require a fixed plan price',
      );
    }

    if (input.billingModel === PackageBillingModel.HYBRID) {
      this.assertCommissionAmount(
        commissionType,
        commissionPercentage,
        commissionFixedAmount,
        'Hybrid packages',
      );
    }
  }

  private assertCommissionAmount(
    commissionType: PackageCommissionType,
    commissionPercentage: Prisma.Decimal,
    commissionFixedAmount: Prisma.Decimal,
    label: string,
  ) {
    if (commissionType === PackageCommissionType.PERCENTAGE) {
      if (commissionPercentage.lessThanOrEqualTo(0)) {
        throw new BadRequestException(
          `${label} require a commission percentage`,
        );
      }

      return;
    }

    if (commissionFixedAmount.lessThanOrEqualTo(0)) {
      throw new BadRequestException(
        `${label} require a fixed commission amount`,
      );
    }
  }

  private async assertTenantAndRestaurant(
    tenantId: string,
    restaurantId?: string,
  ) {
    const tenant = await this.packagePlansRepository.findTenantById(tenantId);
    if (!tenant) {
      throw new NotFoundException('Tenant not found');
    }

    if (!restaurantId) {
      return;
    }

    const restaurant = await this.packagePlansRepository.findRestaurantById(
      restaurantId,
      tenantId,
    );
    if (!restaurant) {
      throw new NotFoundException('Restaurant not found for tenant');
    }
  }

  private assertBillingSchedule(
    startsAt: Date,
    endsAt: Date | null,
    nextBillingAt: Date,
  ): void {
    if (endsAt && startsAt >= endsAt) {
      throw new BadRequestException(
        'Subscription end date must be after start date',
      );
    }

    if (nextBillingAt <= startsAt) {
      throw new BadRequestException(
        'Next billing date must be after subscription start date',
      );
    }

    if (endsAt && nextBillingAt > endsAt) {
      throw new BadRequestException(
        'Next billing date cannot be after subscription end date',
      );
    }
  }

  private assertSubscriptionInvoicePeriodClosed(
    invoice: Awaited<
      ReturnType<PackagePlansService['buildSubscriptionInvoice']>
    >,
    now = new Date(),
  ) {
    if (invoice.servicePeriod.to > now) {
      throw new BadRequestException(
        `Invoice will be generated after the billing period closes at ${invoice.servicePeriod.to.toISOString()}`,
      );
    }
  }

  private resolveOpenSubscriptionBillingPeriod(
    subscription: TenantSubscriptionDetails,
    plan: ReturnType<PackagePlansService['resolveSubscriptionInvoicePlan']>,
    now: Date,
  ) {
    if (!subscription.nextBillingAt) {
      return this.resolveBillingMonthPeriod(this.toBillingMonth(now));
    }

    return this.resolveSubscriptionInvoicePeriod(
      subscription,
      plan.billingInterval,
    );
  }

  private resolveInitialBillingAt(
    billingInterval: BillingInterval,
    startsAt: Date,
    endsAt: Date | null,
    billingAnchor = startsAt,
  ) {
    const nextBillingAt = this.addBillingInterval(
      startsAt,
      billingInterval,
      billingAnchor,
    );
    return endsAt && endsAt < nextBillingAt ? new Date(endsAt) : nextBillingAt;
  }

  private resolveBillingPeriodStart(
    startsAt: Date,
    billingInterval: BillingInterval,
    periodTo: Date,
  ) {
    let periodFrom = new Date(startsAt);
    let nextBoundary = this.addBillingInterval(
      periodFrom,
      billingInterval,
      startsAt,
    );

    while (nextBoundary < periodTo) {
      periodFrom = nextBoundary;
      nextBoundary = this.addBillingInterval(
        periodFrom,
        billingInterval,
        startsAt,
      );
    }

    return periodFrom;
  }

  private addBillingInterval(
    date: Date,
    billingInterval: BillingInterval,
    billingAnchor = date,
  ) {
    const boundary = new Date(date);

    switch (billingInterval) {
      case BillingInterval.DAILY:
        boundary.setUTCDate(boundary.getUTCDate() + 1);
        break;
      case BillingInterval.WEEKLY:
        boundary.setUTCDate(boundary.getUTCDate() + 7);
        break;
      case BillingInterval.BIWEEKLY:
        boundary.setUTCDate(boundary.getUTCDate() + 14);
        break;
      case BillingInterval.YEARLY:
        boundary.setUTCFullYear(boundary.getUTCFullYear() + 1);
        break;
      case BillingInterval.MONTHLY:
      default:
        boundary.setUTCDate(1);
        boundary.setUTCMonth(boundary.getUTCMonth() + 1);
        boundary.setUTCDate(
          Math.min(
            billingAnchor.getUTCDate(),
            new Date(
              Date.UTC(
                boundary.getUTCFullYear(),
                boundary.getUTCMonth() + 1,
                0,
              ),
            ).getUTCDate(),
          ),
        );
        break;
    }

    return boundary;
  }

  private toSubscriptionScheduleResponse(
    subscription: TenantSubscriptionDetails,
  ) {
    const snapshot = this.asSubscriptionPlanSnapshot(subscription.planSnapshot);
    return {
      ...subscription,
      billingCycle:
        snapshot.billingInterval ??
        subscription.packagePlan?.billingInterval ??
        BillingInterval.MONTHLY,
      nextInvoiceAt: subscription.nextBillingAt,
    };
  }

  private buildPlanSnapshot(plan: {
    id: string;
    name: string;
    description?: string | null;
    billingModel: PackageBillingModel;
    billingInterval: BillingInterval;
    planPrice: Prisma.Decimal;
    commissionType?: PackageCommissionType;
    commissionPercentage: Prisma.Decimal;
    commissionFixedAmount?: Prisma.Decimal;
    commissionCapAmount?: Prisma.Decimal | null;
    vatPercentage?: Prisma.Decimal;
    payoutCycle?: PackagePayoutCycle;
    currency: string;
    trialDays: number;
    features?: Prisma.JsonValue | null;
    termsDocumentUrl?: string | null;
  }): Prisma.InputJsonValue {
    return {
      id: plan.id,
      name: plan.name,
      description: plan.description ?? null,
      billingModel: plan.billingModel,
      billingInterval: plan.billingInterval,
      planPrice: plan.planPrice.toNumber(),
      commissionType: plan.commissionType ?? PackageCommissionType.PERCENTAGE,
      commissionPercentage: plan.commissionPercentage.toNumber(),
      commissionFixedAmount: plan.commissionFixedAmount?.toNumber() ?? 0,
      commissionCapAmount: plan.commissionCapAmount?.toNumber() ?? null,
      vatPercentage: plan.vatPercentage?.toNumber() ?? 0,
      payoutCycle: plan.payoutCycle ?? PackagePayoutCycle.WEEKLY,
      currency: plan.currency,
      trialDays: plan.trialDays,
      features: plan.features ?? null,
      termsDocumentUrl: plan.termsDocumentUrl ?? null,
    };
  }

  private ensureSuperAdmin(user: AuthUserContext): void {
    if (user.role !== UserRoleEnum.SUPER_ADMIN) {
      throw new ForbiddenException('Only super admin can manage package plans');
    }
  }

  private requireString(value: string | undefined, message: string): string {
    if (!value) {
      throw new BadRequestException(message);
    }

    return value;
  }

  private requireBillingModel(
    value: PackageBillingModel | undefined,
  ): PackageBillingModel {
    if (!value) {
      throw new BadRequestException('Billing model is required');
    }

    return value;
  }
}
