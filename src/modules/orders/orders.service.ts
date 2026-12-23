import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomInt } from 'crypto';
import {
  AddressRefType,
  OrderStatus,
  OrderType,
  PaymentFeePayer,
  PaymentMethod,
  PaymentStatus,
  PaymentTransactionType,
  Prisma,
  StaffAccountType,
  ServiceChargeType,
  CouponDealSelectionMode,
  CouponCampaignKind,
} from '@prisma/client';
import { AuthUserContext } from '../../common/decorators';
import {
  OrderTypeEnum,
  PaymentMethodEnum,
  UserRoleEnum,
} from '../../common/enums';
import { PrismaTx } from '../../common/types';
import {
  allocateIncludedModifierQuantities,
  buildPaginationMeta,
  type ModifierQuantityAllocation,
  resolveAvailablePaymentMethods,
} from '../../common/utils';
import { isRestaurantMenuAvailableAt } from '../../common/utils';
import { ChatService } from '../chat/chat.service';
import { CouponsService } from '../coupons/coupons.service';
import { NotificationsService } from '../notifications/notifications.service';
import type {
  OrderCreatedRealtimePayload,
  OrderStatusRealtimePayload,
  OrderUpdatedRealtimePayload,
} from '../notifications/notifications-realtime.service';
import { LoyaltyWalletService } from '../loyalty-wallet/loyalty-wallet.service';
import {
  GlobalSettingsService,
  ServiceChargeSettingsShape,
} from '../global-settings/global-settings.service';
import { OrderTrackingRealtimeService } from './order-tracking.realtime.service';
import { StorageService } from '../storage/storage.service';
import {
  AcceptOrdersBatchDto,
  CancelOrderDto,
  CreateOrderDto,
  GuestOrderContactDto,
  GuestOrderDeliveryAddressDto,
  ListOrdersDto,
  OrderItemModifierDto,
  OrderItemModifierSelectionDto,
  QuoteOrderDto,
  SubmitOrderReviewDto,
  UpdateOrderStatusDto,
} from './dto';
import { BatchOrderAccessScope, OrdersRepository } from './orders.repository';
import { extractRestaurantOrderingSettings } from '../../common/utils/restaurant-ordering-settings.util';

const DEFAULT_SCHEDULE_TIMEZONE = 'Asia/Karachi';

interface OrderModifierLink {
  selectionType?: 'SINGLE' | 'MULTIPLE';
  minSelect?: number;
  maxSelect?: number;
  modifierGroup: {
    id: string;
    name: string;
    minSelect: number;
    maxSelect: number;
    includedSelect: number;
    isRequired: boolean;
    modifierLinks: Array<{
      modifier: {
        id: string;
        name: string;
        priceDelta: Prisma.Decimal;
        itemPriceOverrides?: Array<{
          menuItemId: string;
          priceDelta: Prisma.Decimal;
        }>;
        variationPriceOverrides?: Array<{
          menuItemId: string | null;
          variationId: string;
          priceDelta: Prisma.Decimal;
        }>;
      };
    }>;
  };
}

interface OrderDirectModifierOverride {
  modifierId?: string;
  priceDelta: Prisma.Decimal;
  isRequired?: boolean;
  modifier: {
    id: string;
    name: string;
    priceDelta: Prisma.Decimal;
    itemPriceOverrides?: Array<{
      menuItemId: string;
      priceDelta: Prisma.Decimal;
    }>;
    variationPriceOverrides?: Array<{
      menuItemId: string | null;
      variationId: string;
      priceDelta: Prisma.Decimal;
    }>;
  };
}

interface OrderVariationModifierOverride {
  modifierId: string;
  priceDelta: Prisma.Decimal;
  modifier: OrderDirectModifierOverride['modifier'];
}

interface OrderModifierSource {
  id: string;
  name?: string;
  isRequired?: boolean;
  minSelect?: number;
  maxSelect?: number | null;
  minQuantity?: number;
  maxQuantity?: number | null;
  modifierLinks: OrderModifierLink[];
  modifierPriceOverrides?: OrderDirectModifierOverride[];
  variations?: Array<{
    id: string;
    modifierPriceOverrides?: OrderVariationModifierOverride[];
  }>;
  category?: {
    modifierLinks?: OrderModifierLink[];
  };
}

type QuoteLine = {
  menuItemId: string;
  categoryId: string;
  categoryIds: string[];
  menuItemName: string;
  dealId?: string;
  dealName?: string;
  dealQuantity?: number;
  dealUnitPrice?: Prisma.Decimal;
  dealTotal?: Prisma.Decimal;
  variationId?: string;
  variationName?: string;
  quantity: number;
  depositAmount: Prisma.Decimal;
  unitPrice: Prisma.Decimal;
  lineTotal: Prisma.Decimal;
  taxTypeCode?: string | null;
  taxPercentage?: Prisma.Decimal | null;
  note?: string;
  snapshotModifiers?: {
    modifierId: string;
    name: string;
    quantity: number;
    unitPrice: number;
    includedQuantity?: number;
    chargedQuantity?: number;
  }[];
  snapshotSections?: {
    slot: 'LEFT' | 'RIGHT';
    menuItemId: string;
    menuItemName: string;
    unitPrice: number;
  }[];
};

type OrderDisplayItemSource = {
  id: string;
  menuItemId: string;
  menuItemName: string;
  variationId: string | null;
  variationName: string | null;
  unitPrice: Prisma.Decimal;
  depositAmount: Prisma.Decimal;
  quantity: number;
  lineTotal: Prisma.Decimal;
  note: string | null;
  snapshotModifiers: Prisma.JsonValue | null;
  menuItem?: {
    imageUrl: string | null;
    category?: {
      id: string;
      name: string;
      imageUrl: string | null;
    } | null;
  } | null;
};

type OrderDisplayItemResponse = {
  id: string;
  menuItemId: string;
  menuItemName: string;
  imageUrl: string | null;
  menuItem: {
    category: {
      id: string;
      name: string;
      imageUrl: string | null;
    } | null;
  } | null;
  variationId: string | null;
  variationName: string | null;
  quantity: number;
  unitPrice: number;
  depositAmount: number;
  lineTotal: number;
  note: string | null;
  snapshotModifiers: unknown[];
  snapshotSections: unknown[];
};

type AppliedPromotionQuoteMetadata = {
  id: string;
  title: string;
  applyMode: string;
  autoApply: boolean;
  discountType: string;
  discountValue: number;
  discountAmount: number;
  kind?: string;
  scopeMenuItemId?: string | null;
  scopeCategoryId?: string | null;
  scopeMenuItems?: Array<{ menuItem?: { id?: string } }>;
  scopeCategories?: Array<{ menuCategory?: { id?: string } }>;
};

type QuoteCustomerContext = {
  customerId: string;
  isGuest: boolean;
};

type QuoteBranchContext = {
  id: string;
  tenantId: string;
  restaurantId: string;
  settings: unknown;
  restaurant?: { settings: unknown } | null;
};

type DeliveryAddressContext = {
  id: string;
  lat: Prisma.Decimal | null;
  lng: Prisma.Decimal | null;
  postalCode: string | null;
};

type BranchLocationContext = {
  lat: Prisma.Decimal | null;
  lng: Prisma.Decimal | null;
};

type DeliveryPolicySummary = {
  fee: Prisma.Decimal;
  minOrderAmount: number;
  freeDeliveryThreshold: number | null;
};

type BuildQuoteOptions = {
  skipDeliveryAddressValidation?: boolean;
  enforceMinimumOrderAmount?: boolean;
  skipOrderTimeAvailabilityValidation?: boolean;
};

export type OrderRealtimeEventName =
  | 'order.created'
  | 'order.status.updated'
  | 'order.updated'
  | 'order.tracking.updated';
export type OrderRealtimeEventPayload =
  | OrderCreatedRealtimePayload
  | OrderStatusRealtimePayload
  | OrderUpdatedRealtimePayload
  | Awaited<ReturnType<OrdersService['getTrackingSnapshotForRealtime']>>;

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);
  private readonly ordersDataRepository: OrdersRepository;

  constructor(
    ordersDataRepository: OrdersRepository,
    private readonly ordersRepository: OrdersRepository,
    private readonly couponsService: CouponsService,
    private readonly notificationsService: NotificationsService,
    private readonly chatService: ChatService,
    private readonly orderTrackingRealtimeService: OrderTrackingRealtimeService,
    private readonly storageService?: StorageService,
    private readonly loyaltyWalletService?: LoyaltyWalletService,
    private readonly globalSettingsService?: GlobalSettingsService,
  ) {
    this.ordersDataRepository = OrdersRepository.adapt(ordersDataRepository);
  }

  async quote(user: AuthUserContext, dto: QuoteOrderDto) {
    const quote = await this.buildQuote(user, dto, {
      skipDeliveryAddressValidation: Boolean(dto.couponCode),
      enforceMinimumOrderAmount: false,
    });

    return {
      data: this.toQuoteResponseData(quote, dto),
      message: 'Order quote generated successfully',
    };
  }

  async quoteForCouponValidation(user: AuthUserContext, dto: QuoteOrderDto) {
    const quote = await this.buildQuote(user, dto, {
      skipDeliveryAddressValidation: true,
      enforceMinimumOrderAmount: false,
      skipOrderTimeAvailabilityValidation: true,
    });

    return {
      data: this.toQuoteResponseData(quote, dto),
      message: 'Order quote generated successfully',
    };
  }

  async assertDeliveryAddressCoverage(
    user: AuthUserContext,
    dto: {
      branchId: string;
      customerId?: string;
      deliveryAddressId: string;
    },
  ) {
    const branch = await this.ordersDataRepository.findBranch({
      where: { id: dto.branchId, deletedAt: null, isActive: true },
      select: {
        id: true,
        tenantId: true,
        restaurantId: true,
        settings: true,
        restaurant: {
          select: { settings: true },
        },
      },
    });

    if (!branch) {
      throw new BadRequestException('Branch not found or inactive');
    }

    await this.ensureBranchAccess(user, branch.restaurantId, branch.id);
    const customer = await this.resolveQuoteCustomer(
      user,
      branch,
      dto.customerId,
    );
    const settings = this.readBranchSettings(
      branch.settings,
      branch.restaurant?.settings,
    );

    await this.assertDeliveryAddressInCoverage(
      customer.customerId,
      dto.deliveryAddressId,
      branch.id,
      settings.deliveryConfig,
    );
  }

  async create(user: AuthUserContext, dto: CreateOrderDto) {
    const quote = await this.buildQuote(user, dto);
    const currency = await this.resolveRestaurantCurrency(
      quote.branch.restaurantId,
    );
    this.assertGuestContactForOrder(
      user,
      quote.customer,
      dto.guestContact,
      dto.orderType,
    );

    const branchSettings = this.readBranchSettings(quote.branch.settings);
    const activeGlobalPaymentMethods =
      await this.resolveActiveGlobalPaymentMethods();
    const availablePaymentMethods = resolveAvailablePaymentMethods({
      platformMethods: activeGlobalPaymentMethods,
      restaurantSettings: quote.branch.restaurant?.settings,
      branchSettings: quote.branch.settings,
    });
    if (!availablePaymentMethods.includes(dto.paymentMethod as PaymentMethod)) {
      throw new BadRequestException(
        'Payment method is not allowed for this restaurant and branch',
      );
    }

    this.assertWalletPaymentCoverage(dto.paymentMethod, quote);

    const customerId = quote.customer.customerId;
    const initialPaymentStatus = this.resolveInitialPaymentStatus(
      dto.paymentMethod ?? PaymentMethodEnum.COD,
      quote,
    );
    await this.assertCheckoutProviderConfigured(dto.paymentMethod);

    const data = await this.ordersDataRepository.transaction(async (tx) => {
      const processedAt =
        initialPaymentStatus === PaymentStatus.PAID ? new Date() : undefined;
      await this.assertDineInTableCapacity(
        tx,
        dto.orderType,
        quote.branch.id,
        quote.orderTime,
        branchSettings,
      );
      const guestDeliveryAddress = dto.guestDeliveryAddress
        ? await this.createGuestDeliveryAddress(
            tx,
            quote.branch.tenantId,
            customerId,
            dto.guestDeliveryAddress,
          )
        : null;

      if (quote.customer.isGuest && dto.guestContact) {
        await this.updateGuestContact(
          tx,
          customerId,
          dto.guestContact,
          quote.branch.restaurantId,
        );
      }
      const deliveryAddressId =
        dto.deliveryAddressId ?? guestDeliveryAddress?.id;

      const order = await this.ordersRepository.create(
        {
          tenant: { connect: { id: quote.branch.tenantId } },
          restaurant: { connect: { id: quote.branch.restaurantId } },
          branch: { connect: { id: quote.branch.id } },
          customer: { connect: { id: customerId } },
          coupon: quote.couponId
            ? { connect: { id: quote.couponId } }
            : undefined,
          deliveryAddress: deliveryAddressId
            ? { connect: { id: deliveryAddressId } }
            : undefined,
          orderType: dto.orderType,
          paymentMethod: dto.paymentMethod,
          orderTime: quote.orderTime ? new Date(quote.orderTime) : null,
          isScheduled: dto.isScheduled === true,
          status: this.resolveInitialOrderStatus(dto.paymentMethod),
          subtotal: quote.subtotal,
          taxAmount: quote.taxAmount,
          deliveryFee: quote.deliveryFee,
          serviceChargeType: quote.serviceChargeType,
          serviceChargeValue: quote.serviceChargeValue,
          serviceChargeAmount: quote.serviceChargeAmount,
          transactionFeeType: quote.transactionFeeType,
          transactionFeeValue: quote.transactionFeeValue,
          transactionFeeAmount: quote.transactionFeeAmount,
          transactionFeePayer: quote.transactionFeePayer,
          tipAmount: quote.tipAmount,
          discountAmount: quote.discountAmount,
          walletAppliedAmount: quote.walletAppliedAmount,
          loyaltyDiscountAmount: quote.loyaltyDiscountAmount,
          loyaltyPointsRedeemed: quote.loyaltyPointsRedeemed,
          totalAmount: quote.totalAmount,
          paymentStatus: initialPaymentStatus,
          paidAt: processedAt,
          deliveryOtp:
            dto.orderType === OrderTypeEnum.DELIVERY
              ? this.generateDeliveryOtp()
              : undefined,
          customerNote: dto.customerNote,
          items: {
            create: quote.lines.map((line) => ({
              menuItem: { connect: { id: line.menuItemId } },
              menuItemName: line.menuItemName,
              variationId: line.variationId,
              variationName: line.variationName,
              unitPrice: line.unitPrice,
              depositAmount: line.depositAmount,
              quantity: line.quantity,
              lineTotal: line.lineTotal,
              note: line.note,
              snapshotModifiers: this.packOrderSelections(
                line.snapshotModifiers,
                line.snapshotSections,
                line.dealId,
                line.dealName,
                line.dealQuantity,
                line.dealUnitPrice,
                line.dealTotal,
              ) as unknown as Prisma.InputJsonValue,
            })),
          },
        },
        tx,
      );

      await this.loyaltyWalletService!.applyOrderBenefits(
        tx,
        {
          customerId,
          tenantId: quote.branch.tenantId,
          restaurantId: quote.branch.restaurantId,
          branchId: quote.branch.id,
        },
        {
          id: order.id,
          walletAppliedAmount: quote.walletAppliedAmount,
          loyaltyDiscountAmount: quote.loyaltyDiscountAmount,
          loyaltyPointsRedeemed: quote.loyaltyPointsRedeemed,
        },
        user.uid,
      );

      await this.ordersDataRepository.createPaymentTransaction(tx, {
        data: {
          orderId: order.id,
          tenantId: quote.branch.tenantId,
          restaurantId: quote.branch.restaurantId,
          branchId: quote.branch.id,
          paymentMethod: dto.paymentMethod,
          type: PaymentTransactionType.CHARGE,
          status: initialPaymentStatus,
          amount: this.resolvePaymentTransactionAmount(
            dto.paymentMethod,
            quote,
          ),
          currency,
          processedAt,
          note:
            dto.paymentMethod === PaymentMethodEnum.WALLET
              ? 'Order paid fully via wallet balance'
              : undefined,
        },
      });

      if (quote.couponId) {
        await this.couponsService.registerUsage(
          quote.couponId,
          customerId,
          order.id,
          tx,
        );
      }

      return order;
    });

    try {
      if (initialPaymentStatus === PaymentStatus.PAID) {
        await this.loyaltyWalletService!.awardPointsForPaidOrder(
          data.id,
          undefined,
          user.uid,
        );
      } else if (data.status === OrderStatus.PLACED) {
        await this.loyaltyWalletService!.awardPointsForPaidOrder(
          data.id,
          undefined,
          user.uid,
          { allowUnpaid: true },
        );
      }
    } catch (error: unknown) {
      this.logger.error(
        `Order ${data.id} was created, but loyalty processing failed`,
        error instanceof Error ? error.stack : String(error),
      );
    }

    let responseData = data;

    if (data.status === OrderStatus.PLACED) {
      const placedFromPos = user.role !== UserRoleEnum.CUSTOMER;

      try {
        await this.notificationsService.notifyOrderPlaced(data.id, {
          source: placedFromPos ? 'POS' : 'STOREFRONT',
          notifyRestaurant: !placedFromPos,
        });
      } catch (error: unknown) {
        this.logger.error(
          `Order ${data.id} was created, but notifications failed`,
          error instanceof Error ? error.stack : String(error),
        );
      }

      try {
        await this.emitTrackingUpdate(data.id);
      } catch (error: unknown) {
        this.logger.error(
          `Order ${data.id} was created, but tracking update failed`,
          error instanceof Error ? error.stack : String(error),
        );
      }

      const autoAcceptedOrder = await this.autoAcceptPlacedOrder(data.id);
      if (autoAcceptedOrder) {
        responseData = {
          ...data,
          status: autoAcceptedOrder.status,
          orderTime: autoAcceptedOrder.orderTime,
        };
      }
    }

    return {
      data: this.toOrderMutationResponse(responseData),
      message: 'Order created successfully',
    };
  }

  async list(user: AuthUserContext, query: ListOrdersDto) {
    const isDeliveryman = user.role === 'DELIVERYMAN';
    const isRestaurantOperator = [
      UserRoleEnum.BUSINESS_ADMIN,
      UserRoleEnum.BRANCH_ADMIN,
      UserRoleEnum.STAFF,
    ].includes(user.role as UserRoleEnum);
    const excludeUnpaidOnlineOrders =
      isRestaurantOperator && query.status !== OrderStatus.PAYMENT_PENDING;
    const restaurantId =
      isDeliveryman || user.role === UserRoleEnum.CUSTOMER
        ? undefined
        : await this.resolveRestaurantId(user, query.restaurantId);
    const customerId =
      user.role === UserRoleEnum.CUSTOMER ? user.uid : undefined;
    const deliverymanId = isDeliveryman ? user.uid : undefined;
    if (
      user.accountType === StaffAccountType.POS_PRINTER &&
      query.branchId &&
      query.branchId !== user.bid
    ) {
      throw new ForbiddenException(
        'POS printer accounts can only access their assigned branch',
      );
    }
    const scopedQuery: ListOrdersDto =
      user.accountType === StaffAccountType.POS_PRINTER
        ? { ...query, branchId: user.bid }
        : query;
    const { items, total } = await this.ordersRepository.list(
      restaurantId,
      scopedQuery,
      customerId,
      deliverymanId,
      excludeUnpaidOnlineOrders,
    );

    return {
      data: await this.resolveMediaResponse(
        await Promise.all(items.map((item) => this.toOrderListResponse(item))),
      ),
      message: 'Orders fetched successfully',
      meta: buildPaginationMeta(query, total),
    };
  }

  async resolveRealtimeAdminOrderScope(
    user: AuthUserContext,
    requestedRestaurantId?: string,
    requestedBranchId?: string,
  ): Promise<{ restaurantId: string; branchId?: string } | null> {
    if (user.role === UserRoleEnum.BUSINESS_ADMIN) {
      if (!requestedRestaurantId) {
        throw new ForbiddenException('Restaurant context is required');
      }

      await this.resolveRestaurantId(user, requestedRestaurantId);

      return { restaurantId: requestedRestaurantId };
    }

    if (user.role === UserRoleEnum.BRANCH_ADMIN) {
      const restaurantId = requestedRestaurantId ?? user.rid;
      const branchId = requestedBranchId ?? user.bid;

      if (!restaurantId || !branchId) {
        throw new ForbiddenException(
          'Restaurant and branch context are required',
        );
      }

      await this.ensureBranchAccess(user, restaurantId, branchId);

      return { restaurantId, branchId };
    }

    if (this.isStaffActor(user)) {
      const restaurantId = await this.resolveRestaurantId(
        user,
        requestedRestaurantId,
      );
      if (!restaurantId) {
        throw new ForbiddenException('Restaurant context is required');
      }

      if (requestedBranchId) {
        await this.ensureBranchAccess(user, restaurantId, requestedBranchId);
      }

      return {
        restaurantId,
        ...(requestedBranchId ? { branchId: requestedBranchId } : {}),
      };
    }

    return null;
  }

  async details(user: AuthUserContext, id: string) {
    const order = await this.ordersRepository.findById(id);

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    if (user.role === 'DELIVERYMAN') {
      this.assertDeliverymanOrderAccess(user, order.deliverymanId);
    } else {
      await this.assertOrderAccess(
        user,
        order.restaurantId,
        order.customerId,
        order.branchId,
      );
    }

    return {
      data: await this.resolveMediaResponse(
        await this.toOrderDetailsResponse(order, user.role !== 'DELIVERYMAN'),
      ),
      message: 'Order fetched successfully',
    };
  }

  async submitReview(
    user: AuthUserContext,
    id: string,
    dto: SubmitOrderReviewDto,
  ) {
    if (user.role !== UserRoleEnum.CUSTOMER) {
      throw new ForbiddenException('Only customers can review orders');
    }

    const order = await this.ordersRepository.findReviewContextById(id);

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    if (order.customerId !== user.uid) {
      throw new ForbiddenException('You cannot review this order');
    }

    if (!this.isCompletedOrder(order.orderType, order.status)) {
      throw new BadRequestException('Only completed orders can be reviewed');
    }

    if (order.review) {
      throw new BadRequestException('Order has already been reviewed');
    }

    const comment = dto.comment?.trim();
    const data = await this.ordersRepository.createReview({
      tenant: { connect: { id: order.tenantId } },
      restaurant: { connect: { id: order.restaurantId } },
      branch: { connect: { id: order.branchId } },
      order: { connect: { id: order.id } },
      customer: { connect: { id: order.customerId } },
      rating: dto.rating,
      comment: comment ? comment : undefined,
    });

    return {
      data,
      message: 'Order review submitted successfully',
    };
  }

  async tracking(user: AuthUserContext, id: string) {
    const data = await this.getTrackingSnapshot(user, id);

    return {
      data: await this.resolveMediaResponse(data),
      message: 'Order tracking fetched successfully',
    };
  }

  private async resolveMediaResponse<T>(data: T) {
    return (await this.storageService?.resolveMediaUrlsDeep(data)) ?? data;
  }

  async acceptBatch(user: AuthUserContext, dto: AcceptOrdersBatchDto) {
    const inputs = dto.orders.map((order) => {
      this.assertValidOrderTime(order.orderTime);
      return {
        orderId: order.orderId,
        orderTime: new Date(order.orderTime),
      };
    });
    const result = await this.ordersRepository.acceptPlacedOrdersAtomically(
      inputs,
      this.resolveBatchOrderAccessScope(user),
    );

    if (!result.committed) {
      throw new ConflictException({
        code: 'BATCH_ORDER_ACCEPTANCE_FAILED',
        message: 'No orders were accepted because the batch could not commit',
        details: {
          atomic: true,
          results: result.results,
        },
      });
    }

    const changedOrderIds = result.results
      .filter((item) => item.outcome === 'UPDATED')
      .map((item) => item.orderId);
    const notificationConcurrency = 5;
    for (
      let index = 0;
      index < changedOrderIds.length;
      index += notificationConcurrency
    ) {
      const orderIds = changedOrderIds.slice(
        index,
        index + notificationConcurrency,
      );
      const notificationResults = await Promise.allSettled(
        orderIds.map((orderId) =>
          this.notificationsService.notifyOrderStatusChanged(orderId),
        ),
      );
      notificationResults.forEach((notificationResult, resultIndex) => {
        if (notificationResult.status === 'rejected') {
          this.logger.error(
            `Order ${orderIds[resultIndex]} acceptance notification failed`,
            notificationResult.reason instanceof Error
              ? notificationResult.reason.stack
              : String(notificationResult.reason),
          );
        }
      });
    }

    return {
      data: {
        atomic: true,
        committed: true,
        results: result.results,
      },
      message: 'Orders accepted successfully',
    };
  }

  async updateStatus(
    user: AuthUserContext,
    id: string,
    dto: UpdateOrderStatusDto,
  ) {
    const order = await this.ordersRepository.findById(id);

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    if (user.role === 'DELIVERYMAN') {
      this.assertDeliverymanOrderAccess(user, order.deliverymanId);

      if (!this.isValidDeliverymanStatusTransition(order, dto.status)) {
        throw new ForbiddenException(
          'Deliveryman cannot update this order to the requested status',
        );
      }
    } else {
      await this.ensureBranchAccess(user, order.restaurantId, order.branchId);
    }

    const isExternalDeliveryDispatch = this.isExternalDeliveryDispatch(
      order,
      dto,
    );

    if (
      !isExternalDeliveryDispatch &&
      !this.isValidStatusTransition(order.orderType, order.status, dto.status)
    ) {
      throw new BadRequestException('Invalid order status transition');
    }

    const acceptedOrderTime = this.resolveAcceptedOrderTime(order, dto);
    this.assertDeliveryOtpForCompletion(order, dto);

    const shouldSettlePendingPayment =
      this.isCompletedOrder(order.orderType, dto.status) &&
      order.paymentStatus === PaymentStatus.PENDING;
    const data = shouldSettlePendingPayment
      ? await this.ordersRepository.completeStatusAndSettlePendingPayment(
          id,
          dto.status,
          acceptedOrderTime,
        )
      : await this.ordersRepository.updateStatus(
          id,
          dto.status,
          acceptedOrderTime,
        );

    await this.notificationsService.notifyOrderStatusChanged(data.id);
    await this.chatService.syncDeliveryThreadForOrderLifecycle(
      data.id,
      dto.status,
    );
    await this.emitTrackingUpdate(data.id);

    return {
      data: this.toOrderMutationResponse(data),
      message: 'Order status updated successfully',
    };
  }

  async autoAcceptPlacedOrder(id: string) {
    const order = await this.ordersRepository.findById(id);

    if (!order || order.status !== OrderStatus.PLACED) {
      return null;
    }

    const settings = this.asRecord(order.branch.settings);
    const automation = this.asRecord(settings.automation);
    if (automation.autoAcceptOrders !== true) {
      return null;
    }

    const configuredMinutes = Number(automation.estimatedPrepTime);
    const estimatedPrepTime =
      Number.isFinite(configuredMinutes) && configuredMinutes >= 0
        ? Math.trunc(configuredMinutes)
        : 30;
    const acceptedOrderTime =
      order.isScheduled && order.orderTime
        ? order.orderTime
        : new Date(Date.now() + estimatedPrepTime * 60_000);
    const confirmed = await this.ordersRepository.confirmPlacedOrder(
      id,
      acceptedOrderTime,
    );

    if (!confirmed) {
      return null;
    }

    await this.notificationsService.notifyOrderStatusChanged(id);
    await this.chatService.syncDeliveryThreadForOrderLifecycle(
      id,
      OrderStatus.CONFIRMED,
    );
    await this.emitTrackingUpdate(id);

    return confirmed;
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  async cancel(user: AuthUserContext, id: string, _dto: CancelOrderDto) {
    const order = await this.ordersRepository.findById(id);

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    await this.assertOrderAccess(
      user,
      order.restaurantId,
      order.customerId,
      order.branchId,
    );

    const data = await this.ordersDataRepository.transaction(async (tx) => {
      const current = await this.ordersRepository.lockForCancellation(id, tx);
      if (!current) {
        throw new NotFoundException('Order not found');
      }

      this.assertOrderCanBeCancelled(user, current);

      const cancelled = await this.ordersRepository.cancel(
        id,
        user.uid,
        current.status,
        tx,
      );
      if (!cancelled) {
        throw new ConflictException(
          'Order status changed while cancellation was being processed',
        );
      }

      await this.loyaltyWalletService!.restoreOrderBenefits(
        id,
        'PAYMENT_REVERSAL',
        user.uid,
        tx,
      );

      return cancelled;
    });

    await this.notificationsService.notifyOrderStatusChanged(data.id);
    await this.chatService.syncDeliveryThreadForOrderLifecycle(
      data.id,
      OrderStatus.CANCELLED,
    );
    await this.emitTrackingUpdate(data.id);

    return {
      data: this.toOrderMutationResponse(data),
      message: 'Order cancelled successfully',
    };
  }

  private assertOrderCanBeCancelled(
    user: AuthUserContext,
    order: { orderType: OrderType; status: OrderStatus },
  ) {
    const terminalStatuses: OrderStatus[] = [
      OrderStatus.DELIVERED,
      OrderStatus.PICKED_UP,
      OrderStatus.SERVED,
      OrderStatus.CANCELLED,
      OrderStatus.REJECTED,
    ];
    const canSuperAdminCancelCompletedOrder =
      user.role === UserRoleEnum.SUPER_ADMIN &&
      this.isCompletedOrder(order.orderType, order.status);
    if (
      terminalStatuses.includes(order.status) &&
      !canSuperAdminCancelCompletedOrder
    ) {
      throw new BadRequestException(
        'Order cannot be cancelled in current state',
      );
    }
  }

  async uncancel(user: AuthUserContext, id: string) {
    if (user.role !== UserRoleEnum.SUPER_ADMIN) {
      throw new ForbiddenException('Only super admin can uncancel orders');
    }

    const order = await this.ordersRepository.findById(id);

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    if (order.status !== OrderStatus.CANCELLED) {
      throw new BadRequestException('Only cancelled orders can be restored');
    }

    if (
      order.paymentStatus === PaymentStatus.REFUNDED ||
      order.paymentStatus === PaymentStatus.CANCELLED
    ) {
      throw new BadRequestException(
        'Orders with refunded or cancelled payments cannot be uncancelled',
      );
    }

    const restoredStatus = order.statusBeforeCancellation ?? OrderStatus.PLACED;
    const data = await this.ordersRepository.uncancel(id, restoredStatus);

    await this.notificationsService.notifyOrderStatusChanged(data.id);
    await this.chatService.syncDeliveryThreadForOrderLifecycle(
      data.id,
      restoredStatus,
    );
    await this.emitTrackingUpdate(data.id);

    return {
      data: this.toOrderMutationResponse(data),
      message: 'Order uncancelled successfully',
    };
  }

  async assignDeliveryman(
    user: AuthUserContext,
    orderId: string,
    deliverymanId: string,
    deliverymanBranchId: string,
    deliverymanRestaurantId: string,
  ) {
    const order = await this.ordersRepository.findById(orderId);

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    await this.assertOrderAccess(
      user,
      order.restaurantId,
      order.customerId,
      order.branchId,
      true,
    );

    return this.assignDeliverymanToOrder(
      order,
      deliverymanId,
      deliverymanBranchId,
      deliverymanRestaurantId,
    );
  }

  async acceptDeliverymanOrder(
    user: AuthUserContext,
    orderId: string,
    deliverymanBranchId: string,
    deliverymanRestaurantId: string,
  ) {
    if (user.role !== 'DELIVERYMAN') {
      throw new ForbiddenException('Only deliverymen can accept orders');
    }

    const order = await this.ordersRepository.findById(orderId);

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    if (order.deliverymanId) {
      throw new BadRequestException(
        'Order is already assigned to a deliveryman',
      );
    }

    return this.assignDeliverymanToOrder(
      order,
      user.uid,
      deliverymanBranchId,
      deliverymanRestaurantId,
    );
  }

  async getTrackingSnapshot(user: AuthUserContext, id: string) {
    const order = await this.ordersRepository.findTrackingById(id);

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    await this.assertTrackingAccess(user, {
      restaurantId: order.restaurantId,
      branchId: order.branchId,
      customerId: order.customerId,
      deliverymanId: order.deliverymanId,
    });

    return this.toOrderTrackingResponse(order);
  }

  async getTrackingSnapshotForRealtime(id: string) {
    const order = await this.ordersRepository.findTrackingById(id);

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    return this.toOrderTrackingResponse(order);
  }

  /**
   * Rebuilds the exact socket payload for an outbox intent from current state.
   * Returns null when the order no longer exists so callers can drop the event.
   */
  async getRealtimeEventPayload(
    event: OrderRealtimeEventName,
    id: string,
  ): Promise<OrderRealtimeEventPayload | null> {
    if (event === 'order.tracking.updated') {
      try {
        return await this.getTrackingSnapshotForRealtime(id);
      } catch (error) {
        if (error instanceof NotFoundException) return null;
        throw error;
      }
    }

    const order = await this.ordersRepository.findRealtimeSummaryById(id);
    if (!order) return null;

    if (event === 'order.created') {
      const payload: OrderCreatedRealtimePayload = {
        id: order.id,
        status: order.status,
        tenantId: order.tenantId,
        restaurantId: order.restaurantId,
        branchId: order.branchId,
        orderType: order.orderType,
        paymentStatus: order.paymentStatus,
        totalAmount: Number(order.totalAmount),
        createdAt: order.createdAt,
      };
      return payload;
    }

    if (event === 'order.status.updated') {
      const payload: OrderStatusRealtimePayload = {
        id: order.id,
        status: order.status,
        tenantId: order.tenantId,
        restaurantId: order.restaurantId,
        branchId: order.branchId,
        updatedAt: order.updatedAt,
      };
      return payload;
    }

    const payload: OrderUpdatedRealtimePayload = {
      id: order.id,
      status: order.status,
      tenantId: order.tenantId,
      restaurantId: order.restaurantId,
      branchId: order.branchId,
      paymentStatus: order.paymentStatus,
      updatedAt: order.updatedAt,
    };
    return payload;
  }

  private async buildQuote(
    user: AuthUserContext,
    dto: QuoteOrderDto,
    options: BuildQuoteOptions = {},
  ) {
    if (!dto.items.length) {
      throw new BadRequestException('At least one item is required');
    }

    const orderTime = this.resolveQuoteOrderTime(dto);

    const branch = await this.ordersDataRepository.findBranch({
      where: { id: dto.branchId, deletedAt: null, isActive: true },
      select: {
        id: true,
        tenantId: true,
        restaurantId: true,
        settings: true,
        restaurant: {
          select: { settings: true },
        },
      },
    });

    if (!branch) {
      throw new BadRequestException('Branch not found or inactive');
    }

    await this.ensureBranchAccess(user, branch.restaurantId, branch.id);
    this.assertRestaurantOrderingSettings(
      branch.restaurant?.settings,
      dto,
      orderTime,
    );

    const settings = this.readBranchSettings(
      branch.settings,
      branch.restaurant?.settings,
    );
    const enforceMinimumOrderAmount = options.enforceMinimumOrderAmount ?? true;
    const scheduleTimeZone = await this.resolveScheduleTimeZone();

    if (!options.skipOrderTimeAvailabilityValidation) {
      this.assertBranchAcceptingOrders(settings, orderTime, scheduleTimeZone);
    }
    const customer = await this.resolveQuoteCustomer(
      user,
      branch,
      dto.customerId,
    );
    this.assertGuestCheckoutAddressRules(customer, dto);

    if (!settings.allowedOrderTypes.includes(dto.orderType)) {
      throw new BadRequestException(
        'Order type is not supported by this branch',
      );
    }

    if (!options.skipOrderTimeAvailabilityValidation) {
      this.assertDeliveryOrderWithinHours(
        settings,
        dto.orderType,
        orderTime,
        scheduleTimeZone,
      );
    }

    const selectedMenu = dto.restaurantMenuId
      ? await this.resolveSelectedRestaurantMenu(
          branch.restaurantId,
          dto.restaurantMenuId,
          orderTime ?? new Date().toISOString(),
        )
      : null;

    const menuItemsById = await this.loadQuoteMenuItems(
      dto.items.map((item) => item.menuItemId),
      branch.restaurantId,
      branch.id,
    );
    const readyMadeDealIds = await Promise.all(
      dto.items.map(async (requestedItem) => {
        const explicitDealId = this.resolveOptionalString(requestedItem.dealId);

        return explicitDealId
          ? (await this.isReadyMadeDealItem(
              branch.restaurantId,
              branch.id,
              explicitDealId,
              requestedItem.menuItemId,
            ))
            ? explicitDealId
            : null
          : null;
      }),
    );
    const uniqueReadyMadeDealIds = [
      ...new Set(
        readyMadeDealIds.filter(
          (dealId): dealId is string => typeof dealId === 'string',
        ),
      ),
    ];
    const readyMadeDealNames =
      typeof this.couponsService.getDealDisplayNames === 'function'
        ? await this.couponsService.getDealDisplayNames(
            branch.restaurantId,
            uniqueReadyMadeDealIds,
          )
        : new Map<string, string>();
    const lines: QuoteLine[] = [];

    for (const [itemIndex, requestedItem] of dto.items.entries()) {
      const menuItem = menuItemsById.get(requestedItem.menuItemId);

      if (!menuItem) {
        throw new BadRequestException(
          `Menu item not found: ${requestedItem.menuItemId}`,
        );
      }

      const branchOverride = menuItem.branchOverrides[0];
      if (branchOverride && !branchOverride.isAvailable) {
        throw new BadRequestException(
          `Menu item unavailable at branch: ${menuItem.name}`,
        );
      }

      if (
        selectedMenu &&
        !selectedMenu.directItemIds.has(menuItem.id) &&
        !this.itemMatchesMenuCategories(menuItem, selectedMenu.categoryIds)
      ) {
        throw new BadRequestException(
          `Menu item is not available in selected menu: ${menuItem.name}`,
        );
      }

      const hasSplitSections = !!requestedItem.sections?.length;
      const menuItemVariations = this.resolveItemVariations(menuItem);
      const parentVariation = requestedItem.variationId
        ? menuItemVariations.find((v) => v.id === requestedItem.variationId)
        : undefined;
      let unitPrice = this.resolveOrderItemBasePrice(
        {
          ...menuItem,
          variations: menuItemVariations,
        },
        branchOverride?.priceOverride,
        hasSplitSections ? undefined : requestedItem.variationId,
      ).plus(this.resolveOrderTypePriceAdjustment(menuItem, dto.orderType));
      const depositAmount = menuItem.depositAmount ?? new Prisma.Decimal(0);
      const explicitDealId = this.resolveOptionalString(requestedItem.dealId);
      const readyMadeDealId = readyMadeDealIds[itemIndex];

      if (explicitDealId && !readyMadeDealId) {
        throw new BadRequestException(
          `Deal not found for item: ${menuItem.name}`,
        );
      }

      if (readyMadeDealId) {
        this.assertNoDealCustomizations(requestedItem, menuItem.name, {
          allowModifiers: true,
          allowVariation: true,
        });
      }
      const requestedModifiers =
        this.resolveRequestedOrderItemModifiers(requestedItem);

      let variationName: string | undefined;

      if (requestedItem.variationId) {
        if (!parentVariation && !hasSplitSections) {
          throw new BadRequestException(
            `Variation not found for item: ${menuItem.name}`,
          );
        }

        if (parentVariation) {
          variationName = parentVariation.name;
          unitPrice = this.resolveVariationPrice(
            menuItemVariations,
            requestedItem.variationId,
            branchOverride?.priceOverride ?? menuItem.basePrice,
            menuItem.id,
            dto.orderType,
          ).plus(
            this.variationHasPickupPrice(
              parentVariation,
              menuItem.id,
              dto.orderType,
            )
              ? new Prisma.Decimal(0)
              : this.resolveOrderTypePriceAdjustment(menuItem, dto.orderType),
          );
        }
      }

      const snapshotModifiers: QuoteLine['snapshotModifiers'] = [];
      const snapshotSections: QuoteLine['snapshotSections'] = [];
      const modifierAllocationQueues = this.buildModifierAllocationQueues(
        menuItem,
        requestedItem.modifierSelections ?? [],
      );

      if (requestedModifiers.length) {
        for (const requestedModifier of requestedModifiers) {
          const found = this.findModifier(
            {
              ...menuItem,
              variations: this.resolveItemVariations(
                menuItem,
              ) as OrderModifierSource['variations'],
            },
            requestedModifier.modifierId,
            menuItem.id,
            requestedItem.variationId,
          );

          if (!found) {
            throw new BadRequestException(
              `Modifier not found for item: ${menuItem.name}`,
            );
          }

          const modifierQty = requestedModifier.quantity ?? 1;
          const allocation = modifierAllocationQueues
            .get(requestedModifier.modifierId)
            ?.shift();
          const includedQuantity = allocation?.includedQuantity ?? 0;
          const chargedQuantity = allocation?.chargedQuantity ?? modifierQty;
          unitPrice = unitPrice.plus(found.priceDelta.mul(chargedQuantity));

          snapshotModifiers.push({
            modifierId: found.id,
            name: found.name,
            quantity: modifierQty,
            unitPrice: Number(found.priceDelta),
            ...(includedQuantity > 0
              ? { includedQuantity, chargedQuantity }
              : {}),
          });
        }
      }

      if (!readyMadeDealId || requestedModifiers.length) {
        this.assertModifierSelectionLimits(
          menuItem,
          requestedModifiers,
          requestedItem.modifierSelections ?? [],
        );
      }
      this.assertItemQuantityLimits(menuItem, requestedItem.quantity);

      if (requestedItem.sections?.length) {
        if (!this.supportsSplitPizza(menuItem)) {
          throw new BadRequestException(
            `Split pizza is not enabled for item: ${menuItem.name}`,
          );
        }

        if (requestedItem.sections.length !== 2) {
          throw new BadRequestException(
            'Split pizza requires exactly 2 sections',
          );
        }

        const slots = new Set(
          requestedItem.sections.map((section) => section.slot),
        );
        if (!slots.has('LEFT') || !slots.has('RIGHT') || slots.size !== 2) {
          throw new BadRequestException(
            'Split pizza sections must include one LEFT and one RIGHT section',
          );
        }

        const splitItems = await this.ordersDataRepository.findMenuItems({
          where: {
            id: {
              in: [
                ...new Set(
                  requestedItem.sections.map((section) => section.menuItemId),
                ),
              ],
            },
            restaurantId: branch.restaurantId,
            deletedAt: null,
            isActive: true,
          },
          include: {
            modifierLinks: {
              include: {
                modifierGroup: {
                  include: {
                    modifierLinks: {
                      where: {
                        modifier: { deletedAt: null, isActive: true },
                      },
                      include: {
                        modifier: {
                          include: {
                            itemPriceOverrides: true,
                            variationPriceOverrides: true,
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
            branchOverrides: {
              where: {
                branchId: branch.id,
              },
            },
            branchVariationOverrides: {
              where: { branchId: branch.id },
              select: { variationId: true, priceOverride: true },
            },
            branchVariationAvailabilityOverrides: {
              where: { branchId: branch.id },
              select: { variationId: true, isAvailable: true },
            },
            categoryLinks: { select: { menuCategoryId: true } },
            category: {
              select: {
                id: true,
                variations: {
                  where: { deletedAt: null, isActive: true },
                  include: {
                    itemPriceOverrides: true,
                  },
                },
                variationLinks: {
                  where: {
                    isActive: true,
                    variation: { deletedAt: null, isActive: true },
                  },
                  include: {
                    variation: { include: { itemPriceOverrides: true } },
                  },
                  orderBy: [{ sortOrder: 'asc' }],
                },
                modifierLinks: {
                  orderBy: [{ sortOrder: 'asc' }],
                  include: {
                    modifierGroup: {
                      include: {
                        modifierLinks: {
                          where: {
                            modifier: { deletedAt: null, isActive: true },
                          },
                          include: {
                            modifier: {
                              include: {
                                itemPriceOverrides: true,
                                variationPriceOverrides: true,
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        });
        const splitItemMap = new Map(splitItems.map((item) => [item.id, item]));
        const sectionUnitPrices: Prisma.Decimal[] = [];

        for (const section of requestedItem.sections) {
          const sectionItem = splitItemMap.get(section.menuItemId);
          if (!sectionItem) {
            throw new BadRequestException(
              `Split section flavor not found for item: ${menuItem.name}`,
            );
          }

          const sectionBranchOverride = sectionItem.branchOverrides[0];
          if (sectionBranchOverride && !sectionBranchOverride.isAvailable) {
            throw new BadRequestException(
              `Split section flavor unavailable at branch: ${sectionItem.name}`,
            );
          }

          if (
            selectedMenu &&
            !selectedMenu.directItemIds.has(sectionItem.id) &&
            !this.itemMatchesMenuCategories(
              sectionItem,
              selectedMenu.categoryIds,
            )
          ) {
            throw new BadRequestException(
              `Split section flavor is not available in selected menu: ${sectionItem.name}`,
            );
          }

          const sectionVariations = this.resolveItemVariations(sectionItem);
          const sectionVariationAvailability = requestedItem.variationId
            ? sectionItem.branchVariationAvailabilityOverrides?.find(
                (override) =>
                  override.variationId === requestedItem.variationId,
              )
            : undefined;
          if (sectionVariationAvailability?.isAvailable === false) {
            throw new BadRequestException(
              `Split section variation unavailable at branch: ${sectionItem.name}`,
            );
          }
          const sectionVariation = requestedItem.variationId
            ? sectionVariations.find(
                (item) => item.id === requestedItem.variationId,
              )
            : undefined;

          variationName ??= sectionVariation?.name;

          const sectionPrice = this.resolveOrderItemBasePrice(
            {
              ...sectionItem,
              variations: sectionVariations,
            },
            sectionBranchOverride?.priceOverride,
            sectionVariation ? requestedItem.variationId : undefined,
          ).plus(
            this.resolveOrderTypePriceAdjustment(sectionItem, dto.orderType),
          );

          sectionUnitPrices.push(sectionPrice);

          snapshotSections.push({
            slot: section.slot,
            menuItemId: sectionItem.id,
            menuItemName: sectionItem.name,
            unitPrice: Number(sectionPrice.toDecimalPlaces(2)),
          });
        }

        unitPrice = Prisma.Decimal.max(...sectionUnitPrices).plus(
          snapshotModifiers.reduce(
            (sum, modifier) =>
              sum.plus(
                modifier.unitPrice *
                  (modifier.chargedQuantity ?? modifier.quantity),
              ),
            new Prisma.Decimal(0),
          ),
        );
      }

      const lineTotal = unitPrice
        .plus(depositAmount)
        .mul(requestedItem.quantity);

      lines.push({
        menuItemId: menuItem.id,
        categoryId: menuItem.category.id,
        categoryIds: this.itemCategoryIds(menuItem),
        menuItemName: menuItem.name,
        dealId: readyMadeDealId ?? requestedItem.dealId,
        dealName: readyMadeDealId
          ? (readyMadeDealNames.get(readyMadeDealId) ??
            this.legacyDealDisplayName(readyMadeDealId))
          : undefined,
        variationId: requestedItem.variationId,
        variationName,
        quantity: requestedItem.quantity,
        depositAmount: depositAmount.toDecimalPlaces(2),
        unitPrice: unitPrice.toDecimalPlaces(2),
        lineTotal: lineTotal.toDecimalPlaces(2),
        taxTypeCode: menuItem.taxTypeCode ?? null,
        taxPercentage:
          menuItem.taxPercentage !== undefined &&
          menuItem.taxPercentage !== null
            ? new Prisma.Decimal(menuItem.taxPercentage)
            : null,
        note: requestedItem.note,
        snapshotModifiers,
        snapshotSections,
      });
    }

    const pricedLines = await this.applyFixedDealPricingToQuoteLines(
      lines,
      branch.restaurantId,
      branch.id,
      customer.isGuest,
    );
    const subtotal = pricedLines.reduce(
      (sum, line) => sum.plus(line.lineTotal),
      new Prisma.Decimal(0),
    );

    let deliveryFee = new Prisma.Decimal(0);
    let deliveryPolicy: DeliveryPolicySummary | null = null;
    const branchMinOrderAmount = new Prisma.Decimal(
      settings.deliveryConfig.minOrderAmount,
    );
    if (dto.orderType === OrderTypeEnum.DELIVERY) {
      if (
        !options.skipDeliveryAddressValidation &&
        !dto.deliveryAddressId &&
        !dto.guestDeliveryAddress
      ) {
        throw new BadRequestException(
          'deliveryAddressId or guestDeliveryAddress is required for delivery orders',
        );
      }

      if (!options.skipDeliveryAddressValidation) {
        if (dto.deliveryAddressId) {
          deliveryPolicy = await this.resolveDeliveryFeeForAddress(
            customer.customerId,
            dto.deliveryAddressId,
            branch.id,
            settings.deliveryConfig,
            subtotal,
            enforceMinimumOrderAmount,
          );
          deliveryFee = deliveryPolicy.fee;
        } else if (dto.guestDeliveryAddress) {
          deliveryPolicy = await this.resolveDeliveryFeeForGuestAddress(
            dto.guestDeliveryAddress,
            branch.id,
            settings.deliveryConfig,
            subtotal,
            enforceMinimumOrderAmount,
          );
          deliveryFee = deliveryPolicy.fee;
        }
      }

      if (options.skipDeliveryAddressValidation) {
        if (enforceMinimumOrderAmount) {
          this.assertMinimumOrderAmount(
            subtotal,
            branchMinOrderAmount,
            'branch',
          );
        }
        deliveryFee = new Prisma.Decimal(settings.deliveryConfig.deliveryFee);
        deliveryPolicy = {
          fee: deliveryFee,
          minOrderAmount: settings.deliveryConfig.minOrderAmount,
          freeDeliveryThreshold: null,
        };
      }

      if (
        settings.deliveryConfig.isFreeDelivery &&
        settings.deliveryConfig.freeDeliveryThreshold > 0 &&
        subtotal.greaterThanOrEqualTo(
          settings.deliveryConfig.freeDeliveryThreshold,
        )
      ) {
        deliveryFee = new Prisma.Decimal(0);
      }

      const branchFreeDeliveryThreshold =
        settings.deliveryConfig.isFreeDelivery &&
        settings.deliveryConfig.freeDeliveryThreshold > 0
          ? settings.deliveryConfig.freeDeliveryThreshold
          : null;
      if (deliveryPolicy) {
        deliveryPolicy = {
          ...deliveryPolicy,
          fee: deliveryFee,
          freeDeliveryThreshold:
            branchFreeDeliveryThreshold && deliveryPolicy.freeDeliveryThreshold
              ? Math.min(
                  branchFreeDeliveryThreshold,
                  deliveryPolicy.freeDeliveryThreshold,
                )
              : (branchFreeDeliveryThreshold ??
                deliveryPolicy.freeDeliveryThreshold),
        };
      }
    }

    const taxAmount = this.resolveQuoteTaxAmount(
      pricedLines,
      settings.taxation.taxPercentage,
    );
    const restaurantServiceChargeConfig = this.resolveRestaurantServiceCharge(
      branch.restaurant?.settings,
      settings.serviceCharge,
    );
    const serviceCharge = this.resolveServiceCharge(
      restaurantServiceChargeConfig,
      subtotal,
    );
    const tipAmount = this.resolveTipAmount(dto.tipAmount);
    const paymentProcessingFeeConfig =
      this.resolveRestaurantPaymentProcessingFee(branch.restaurant?.settings);

    let discountAmount = new Prisma.Decimal(0);
    let couponId: string | undefined;
    let appliedCouponCode: string | undefined;
    let appliedPromotion: AppliedPromotionQuoteMetadata | undefined;

    const promotionInput = {
      restaurantId: branch.restaurantId,
      branchId: branch.id,
      customerId: customer.customerId,
      customerIsGuest: customer.isGuest,
      isScheduledOrder: dto.isScheduled === true,
      orderType: dto.orderType as OrderType,
      subtotal: Number(subtotal),
      menuItemIds: pricedLines.map((line) => line.menuItemId),
      categoryIds: [
        ...new Set(pricedLines.flatMap((line) => line.categoryIds)),
      ],
      lineItems: pricedLines.map((line) => ({
        menuItemId: line.menuItemId,
        categoryId: line.categoryId,
        categoryIds: line.categoryIds,
        dealId: line.dealId,
        quantity: line.quantity,
        unitPrice: Number(line.unitPrice),
        lineTotal: Number(line.lineTotal),
      })),
    };

    if (dto.couponCode) {
      const couponValidation = await this.couponsService.validateForCheckout({
        ...promotionInput,
        code: dto.couponCode,
      });

      discountAmount = couponValidation.discountAmount;
      couponId = couponValidation.coupon.id;
      appliedCouponCode = couponValidation.coupon.code;
      appliedPromotion = {
        id: couponValidation.coupon.id,
        title: couponValidation.coupon.title,
        applyMode: couponValidation.coupon.applyMode,
        autoApply: couponValidation.coupon.autoApply,
        discountType: couponValidation.coupon.discountType,
        discountValue: Number(couponValidation.coupon.discountValue),
        discountAmount: Number(discountAmount.toDecimalPlaces(2)),
        kind: couponValidation.coupon.kind,
        scopeMenuItemId: couponValidation.coupon.scopeMenuItemId,
        scopeCategoryId: couponValidation.coupon.scopeCategoryId,
        scopeMenuItems: couponValidation.coupon.scopeMenuItems,
        scopeCategories: couponValidation.coupon.scopeCategories,
      };
    } else {
      const autoPromotion =
        typeof this.couponsService.findBestAutoApplyPromotion === 'function'
          ? await this.couponsService.findBestAutoApplyPromotion(promotionInput)
          : null;

      if (autoPromotion) {
        discountAmount = autoPromotion.discountAmount;
        couponId = autoPromotion.coupon.id;
        appliedPromotion = {
          id: autoPromotion.coupon.id,
          title: autoPromotion.coupon.title,
          applyMode: autoPromotion.coupon.applyMode,
          autoApply: autoPromotion.coupon.autoApply,
          discountType: autoPromotion.coupon.discountType,
          discountValue: Number(autoPromotion.coupon.discountValue),
          discountAmount: Number(discountAmount.toDecimalPlaces(2)),
          kind: autoPromotion.coupon.kind,
          scopeMenuItemId: autoPromotion.coupon.scopeMenuItemId,
          scopeCategoryId: autoPromotion.coupon.scopeCategoryId,
          scopeMenuItems: autoPromotion.coupon.scopeMenuItems,
          scopeCategories: autoPromotion.coupon.scopeCategories,
        };
      }
    }

    const paymentProcessingFee = this.resolvePaymentProcessingFee(
      paymentProcessingFeeConfig,
      subtotal
        .plus(deliveryFee)
        .plus(serviceCharge.amount)
        .plus(tipAmount)
        .minus(discountAmount),
      dto.paymentMethod ?? PaymentMethodEnum.COD,
    );
    let totalBeforeBenefits = subtotal
      .plus(deliveryFee)
      .plus(serviceCharge.amount)
      .plus(paymentProcessingFee.customerAmount)
      .plus(tipAmount)
      .minus(discountAmount);

    if (totalBeforeBenefits.lessThan(new Prisma.Decimal(0))) {
      totalBeforeBenefits = new Prisma.Decimal(0);
    }

    const benefits = await this.loyaltyWalletService!.calculateQuoteBenefits({
      customerId: customer.customerId,
      tenantId: branch.tenantId,
      restaurantId: branch.restaurantId,
      branchId: branch.id,
      subtotal,
      totalBeforeBenefits,
      requestedWalletAmount: this.resolveRequestedWalletAmount(
        dto,
        totalBeforeBenefits,
      ),
      requestedLoyaltyPoints: dto.loyaltyPoints,
    });

    return {
      branch,
      customer,
      lines: pricedLines,
      subtotal: subtotal.toDecimalPlaces(2),
      taxAmount,
      deliveryFee: deliveryFee.toDecimalPlaces(2),
      deliveryPolicy,
      serviceChargeType: serviceCharge.type,
      serviceChargeValue: serviceCharge.value,
      serviceChargeAmount: serviceCharge.amount,
      transactionFeeType: paymentProcessingFee.type,
      transactionFeeValue: paymentProcessingFee.value,
      transactionFeeAmount: paymentProcessingFee.amount,
      transactionFeePayer: paymentProcessingFee.payer,
      chargeBreakdown: await this.buildChargeBreakdown(
        pricedLines,
        settings.taxation.taxPercentage,
        taxAmount,
        serviceCharge,
        paymentProcessingFee,
      ),
      tipAmount,
      discountAmount: discountAmount.toDecimalPlaces(2),
      walletAppliedAmount: benefits.walletAppliedAmount,
      loyaltyDiscountAmount: benefits.loyaltyDiscountAmount,
      loyaltyPointsRedeemed: benefits.loyaltyPointsRedeemed,
      totalAmount: benefits.totalAmount,
      couponId,
      appliedCouponCode,
      appliedPromotion,
      orderTime,
    };
  }

  private async applyFixedDealPricingToQuoteLines(
    lines: QuoteLine[],
    restaurantId: string,
    branchId: string,
    customerIsGuest: boolean,
  ): Promise<QuoteLine[]> {
    const dealIds = [
      ...new Set(
        lines
          .map((line) => line.dealId)
          .filter((dealId): dealId is string => typeof dealId === 'string'),
      ),
    ];

    let pricedLines = lines;

    for (const dealId of dealIds) {
      const pricing =
        typeof this.couponsService.getActiveFixedPriceDealPricing === 'function'
          ? await this.couponsService.getActiveFixedPriceDealPricing(
              restaurantId,
              branchId,
              dealId,
              customerIsGuest,
            )
          : null;

      if (!pricing) {
        continue;
      }

      pricedLines = this.applyFixedDealPricingForDeal(
        pricedLines,
        dealId,
        pricing,
      );
    }

    return pricedLines;
  }

  private async loadQuoteMenuItems(
    menuItemIds: string[],
    restaurantId: string,
    branchId: string,
  ) {
    const uniqueMenuItemIds = [...new Set(menuItemIds)];
    // These relations are restaurant-wide. Quote pricing only needs overrides
    // for the requested items, plus global variation overrides.
    const scopedItemPriceOverrides = {
      where: { menuItemId: { in: uniqueMenuItemIds } },
    };
    const scopedVariationPriceOverrides = {
      where: {
        OR: [{ menuItemId: { in: uniqueMenuItemIds } }, { menuItemId: null }],
      },
    };
    const include = {
      category: {
        select: {
          id: true,
          variations: {
            where: { deletedAt: null, isActive: true },
            include: {
              modifierPriceOverrides: {
                ...scopedVariationPriceOverrides,
                include: {
                  modifier: {
                    include: {
                      itemPriceOverrides: scopedItemPriceOverrides,
                      variationPriceOverrides: scopedVariationPriceOverrides,
                    },
                  },
                },
              },
              itemPriceOverrides: scopedItemPriceOverrides,
            },
          },
          variationLinks: {
            where: {
              isActive: true,
              variation: { deletedAt: null, isActive: true },
            },
            include: {
              variation: {
                include: {
                  modifierPriceOverrides: {
                    ...scopedVariationPriceOverrides,
                    include: {
                      modifier: {
                        include: {
                          itemPriceOverrides: scopedItemPriceOverrides,
                          variationPriceOverrides:
                            scopedVariationPriceOverrides,
                        },
                      },
                    },
                  },
                  itemPriceOverrides: scopedItemPriceOverrides,
                },
              },
            },
            orderBy: [{ sortOrder: 'asc' as const }],
          },
          modifierLinks: {
            orderBy: [{ sortOrder: 'asc' as const }],
            include: {
              modifierGroup: {
                include: {
                  modifierLinks: {
                    where: {
                      modifier: { deletedAt: null, isActive: true },
                    },
                    include: {
                      modifier: {
                        include: {
                          itemPriceOverrides: scopedItemPriceOverrides,
                          variationPriceOverrides:
                            scopedVariationPriceOverrides,
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      modifierLinks: {
        include: {
          modifierGroup: {
            include: {
              modifierLinks: {
                where: {
                  modifier: { deletedAt: null, isActive: true },
                },
                include: {
                  modifier: {
                    include: {
                      itemPriceOverrides: scopedItemPriceOverrides,
                      variationPriceOverrides: scopedVariationPriceOverrides,
                    },
                  },
                },
              },
            },
          },
        },
      },
      modifierPriceOverrides: {
        include: {
          modifier: {
            include: {
              itemPriceOverrides: scopedItemPriceOverrides,
              variationPriceOverrides: scopedVariationPriceOverrides,
            },
          },
        },
      },
      variationPriceOverrides: {
        include: {
          variation: {
            include: {
              modifierPriceOverrides: {
                ...scopedVariationPriceOverrides,
                include: {
                  modifier: {
                    include: {
                      itemPriceOverrides: scopedItemPriceOverrides,
                      variationPriceOverrides: scopedVariationPriceOverrides,
                    },
                  },
                },
              },
              itemPriceOverrides: scopedItemPriceOverrides,
            },
          },
        },
      },
      categoryLinks: { select: { menuCategoryId: true } },
      branchOverrides: {
        where: { branchId },
      },
      branchVariationOverrides: {
        where: { branchId },
        select: { variationId: true, priceOverride: true },
      },
      branchVariationAvailabilityOverrides: {
        where: { branchId },
        select: { variationId: true, isAvailable: true },
      },
    } satisfies Prisma.MenuItemInclude;

    const bulkItems = this.ordersDataRepository.supportsBulkMenuItemLookup()
      ? await this.ordersDataRepository.findMenuItems({
          where: {
            id: { in: uniqueMenuItemIds },
            restaurantId,
            deletedAt: null,
            isActive: true,
          },
          include,
        })
      : [];
    const menuItemsById = new Map(bulkItems.map((item) => [item.id, item]));
    const missingMenuItemIds = uniqueMenuItemIds.filter(
      (menuItemId) => !menuItemsById.has(menuItemId),
    );

    const fallbackItems = await Promise.all(
      missingMenuItemIds.map((menuItemId) =>
        this.ordersDataRepository.findMenuItem({
          where: {
            id: menuItemId,
            restaurantId,
            deletedAt: null,
            isActive: true,
          },
          include,
        }),
      ),
    );

    for (const item of fallbackItems) {
      if (item) {
        menuItemsById.set(item.id, item);
      }
    }

    return menuItemsById;
  }

  private applyFixedDealPricingForDeal(
    lines: QuoteLine[],
    dealId: string,
    pricing: NonNullable<
      Awaited<ReturnType<CouponsService['getActiveFixedPriceDealPricing']>>
    >,
  ) {
    const dealGroups =
      pricing.selectionMode === CouponDealSelectionMode.FLEXIBLE_ITEMS
        ? this.findFlexibleDealQuoteGroups(lines, dealId, pricing)
        : this.findFixedDealQuoteLineGroups(lines, dealId, pricing);

    if (!dealGroups.length) {
      return lines;
    }

    const groupedQuantityByIndex = new Map<number, number>();
    const allocatedMerchandiseByIndex = new Map<number, Prisma.Decimal>();
    const totalDealQuantity = dealGroups.reduce(
      (sum, group) => sum + group.quantity,
      0,
    );
    const dealTotal = dealGroups
      .reduce(
        (total, dealGroup) =>
          dealGroup.entries.reduce((groupTotal, entry) => {
            const line = lines[entry.index];
            const chargedUnitTotal = this.sumQuoteLineModifierUnitTotal(line)
              .plus(line.depositAmount)
              .mul(entry.quantity);
            return groupTotal.plus(chargedUnitTotal);
          }, total),
        pricing.fixedPrice.mul(totalDealQuantity),
      )
      .toDecimalPlaces(2);

    for (const dealGroup of dealGroups) {
      const fixedTotal = pricing.fixedPrice.mul(dealGroup.quantity);
      const merchandiseTotals = dealGroup.entries.map((entry) => {
        const line = lines[entry.index];
        const modifierTotal = this.sumQuoteLineModifierUnitTotal(line);
        const merchandiseUnitTotal = line.lineTotal
          .minus(line.depositAmount.mul(line.quantity))
          .minus(modifierTotal.mul(line.quantity))
          .div(line.quantity);

        return merchandiseUnitTotal.mul(entry.quantity);
      });
      const allocations = this.allocateFixedDealTotal(
        merchandiseTotals,
        fixedTotal,
      );

      dealGroup.entries.forEach((entry, allocationIndex) => {
        groupedQuantityByIndex.set(
          entry.index,
          (groupedQuantityByIndex.get(entry.index) ?? 0) + entry.quantity,
        );
        allocatedMerchandiseByIndex.set(
          entry.index,
          (
            allocatedMerchandiseByIndex.get(entry.index) ??
            new Prisma.Decimal(0)
          ).plus(allocations[allocationIndex]),
        );
      });
    }

    return lines.map((line, index) => {
      const groupedQuantity = groupedQuantityByIndex.get(index) ?? 0;
      const allocatedMerchandiseTotal = allocatedMerchandiseByIndex.get(index);
      if (!groupedQuantity || !allocatedMerchandiseTotal) {
        return line;
      }

      const modifierTotal = this.sumQuoteLineModifierUnitTotal(line);
      const rawMerchandiseTotal = line.lineTotal
        .minus(line.depositAmount.mul(line.quantity))
        .minus(modifierTotal.mul(line.quantity));
      const rawMerchandiseUnitTotal = rawMerchandiseTotal.div(line.quantity);
      const ungroupedQuantity = Math.max(line.quantity - groupedQuantity, 0);
      const merchandiseTotal = allocatedMerchandiseTotal.plus(
        rawMerchandiseUnitTotal.mul(ungroupedQuantity),
      );
      const lineTotal = merchandiseTotal
        .plus(modifierTotal.mul(line.quantity))
        .plus(line.depositAmount.mul(line.quantity))
        .toDecimalPlaces(2);
      const unitPrice = lineTotal
        .minus(line.depositAmount.mul(line.quantity))
        .div(line.quantity)
        .toDecimalPlaces(2);

      return {
        ...line,
        dealQuantity: totalDealQuantity,
        dealUnitPrice: dealTotal.div(totalDealQuantity).toDecimalPlaces(2),
        dealTotal,
        unitPrice,
        lineTotal,
      };
    });
  }

  private sumQuoteLineModifierUnitTotal(line: QuoteLine) {
    return (line.snapshotModifiers ?? []).reduce(
      (sum, modifier) =>
        sum.plus(
          new Prisma.Decimal(modifier.unitPrice).mul(
            modifier.chargedQuantity ?? modifier.quantity,
          ),
        ),
      new Prisma.Decimal(0),
    );
  }

  private buildModifierAllocationQueues(
    menuItem: OrderModifierSource,
    selections: OrderItemModifierSelectionDto[],
  ) {
    const includedByGroupId = new Map(
      this.getAvailableModifierLinks(menuItem).map((link) => [
        link.modifierGroup.id,
        link.modifierGroup.includedSelect,
      ]),
    );
    const queues = new Map<string, ModifierQuantityAllocation[]>();

    for (const allocation of allocateIncludedModifierQuantities(
      selections,
      includedByGroupId,
    )) {
      const queue = queues.get(allocation.modifierId) ?? [];
      queue.push(allocation);
      queues.set(allocation.modifierId, queue);
    }

    return queues;
  }

  private findFixedDealQuoteLineGroups(
    lines: QuoteLine[],
    dealId: string,
    pricing: NonNullable<
      Awaited<ReturnType<CouponsService['getActiveFixedPriceDealPricing']>>
    >,
  ): Array<{
    entries: Array<{ index: number; quantity: number }>;
    quantity: number;
  }> {
    const dealLineIndexes = this.findFixedDealQuoteLineIndexes(
      lines,
      dealId,
      pricing,
    );
    const dealQuantity = this.resolveFixedDealQuoteQuantity(
      lines,
      dealLineIndexes,
      pricing,
    );

    if (!dealLineIndexes.length || !dealQuantity) {
      return [];
    }

    return [
      {
        entries: dealLineIndexes.map((index) => ({
          index,
          quantity: lines[index].quantity,
        })),
        quantity: dealQuantity,
      },
    ];
  }

  private findFlexibleDealQuoteGroups(
    lines: QuoteLine[],
    dealId: string,
    pricing: NonNullable<
      Awaited<ReturnType<CouponsService['getActiveFixedPriceDealPricing']>>
    >,
  ): Array<{
    entries: Array<{ index: number; quantity: number }>;
    quantity: number;
  }> {
    const eligibleIndexes = lines.flatMap((line, index) =>
      line.dealId === dealId && this.isFlexibleDealQuoteLine(line, pricing)
        ? [index]
        : [],
    );

    if (!eligibleIndexes.length) {
      return [];
    }

    const compactEntries = (indexes: number[]) => {
      const counts = new Map<number, number>();
      indexes.forEach((index) =>
        counts.set(index, (counts.get(index) ?? 0) + 1),
      );

      return [...counts.entries()]
        .map(([index, quantity]) => ({ index, quantity }))
        .sort((left, right) => left.index - right.index);
    };
    const unitsForIndexes = (indexes: number[]) =>
      indexes.flatMap((index) =>
        Array.from({ length: lines[index].quantity }, () => index),
      );
    const categoryScopes = pricing.categoryScopes.filter(
      (scope) => scope.itemLimit && scope.itemLimit > 0,
    );

    if (categoryScopes.length) {
      const remainingByIndex = new Map(
        eligibleIndexes.map((index) => [index, lines[index].quantity]),
      );
      const groups: Array<{
        entries: Array<{ index: number; quantity: number }>;
        quantity: number;
      }> = [];

      while (true) {
        const selectedUnits: number[] = [];
        const nextRemaining = new Map(remainingByIndex);
        const takeUnit = (predicate: (index: number) => boolean) => {
          const index = eligibleIndexes.find(
            (candidateIndex) =>
              (nextRemaining.get(candidateIndex) ?? 0) > 0 &&
              predicate(candidateIndex),
          );
          if (index === undefined) {
            return false;
          }

          nextRemaining.set(index, (nextRemaining.get(index) ?? 0) - 1);
          selectedUnits.push(index);
          return true;
        };

        const hasRequiredItems = pricing.menuItemIds.every((menuItemId) =>
          takeUnit((index) => lines[index].menuItemId === menuItemId),
        );
        if (!hasRequiredItems) {
          break;
        }

        const hasCategorySelections = categoryScopes.every((scope) =>
          Array.from({ length: scope.itemLimit ?? 1 }).every(() =>
            takeUnit((index) =>
              this.quoteLineMatchesDealCategoryScope(lines[index], scope),
            ),
          ),
        );
        if (!hasCategorySelections) {
          break;
        }

        remainingByIndex.clear();
        nextRemaining.forEach((quantity, index) =>
          remainingByIndex.set(index, quantity),
        );
        groups.push({
          entries: compactEntries(selectedUnits),
          quantity: 1,
        });
      }

      return groups;
    }

    const requiredQuantity = pricing.requiredQuantity ?? 0;
    if (requiredQuantity < 1) {
      return [];
    }

    const units = unitsForIndexes(eligibleIndexes);
    const groupCount = Math.floor(units.length / requiredQuantity);

    return Array.from({ length: groupCount }, (_, groupIndex) => {
      const start = groupIndex * requiredQuantity;
      return {
        entries: compactEntries(units.slice(start, start + requiredQuantity)),
        quantity: 1,
      };
    }).filter((group) => group.entries.length > 0);
  }

  private findFixedDealQuoteLineIndexes(
    lines: QuoteLine[],
    dealId: string,
    pricing: NonNullable<
      Awaited<ReturnType<CouponsService['getActiveFixedPriceDealPricing']>>
    >,
  ) {
    if (pricing.selectionMode === CouponDealSelectionMode.FLEXIBLE_ITEMS) {
      return lines.flatMap((line, index) =>
        line.dealId === dealId && this.isFlexibleDealQuoteLine(line, pricing)
          ? [index]
          : [],
      );
    }

    const requiredItemIds = new Set(pricing.menuItemIds);
    return lines.flatMap((line, index) =>
      line.dealId === dealId && requiredItemIds.has(line.menuItemId)
        ? [index]
        : [],
    );
  }

  private resolveFixedDealQuoteQuantity(
    lines: QuoteLine[],
    dealLineIndexes: number[],
    pricing: NonNullable<
      Awaited<ReturnType<CouponsService['getActiveFixedPriceDealPricing']>>
    >,
  ) {
    if (!dealLineIndexes.length) {
      return 0;
    }

    if (pricing.selectionMode === CouponDealSelectionMode.FLEXIBLE_ITEMS) {
      return this.resolveFlexibleDealQuoteQuantity(
        dealLineIndexes.map((index) => lines[index]),
        pricing,
      );
    }

    const presentItemIds = new Set(
      dealLineIndexes.map((index) => lines[index].menuItemId),
    );
    const isComplete = pricing.menuItemIds.every((menuItemId) =>
      presentItemIds.has(menuItemId),
    );
    const firstQuantity = lines[dealLineIndexes[0]]?.quantity;
    const hasSingleQuantity =
      firstQuantity !== undefined &&
      dealLineIndexes.every((index) => lines[index].quantity === firstQuantity);

    return isComplete && hasSingleQuantity && firstQuantity ? firstQuantity : 0;
  }

  private resolveFlexibleDealQuoteQuantity(
    lines: QuoteLine[],
    pricing: NonNullable<
      Awaited<ReturnType<CouponsService['getActiveFixedPriceDealPricing']>>
    >,
  ) {
    const categoryScopes = pricing.categoryScopes.filter(
      (scope) => scope.itemLimit && scope.itemLimit > 0,
    );

    if (categoryScopes.length) {
      const quantities = categoryScopes.map((scope) => {
        const selectedQuantity = lines
          .filter((line) => this.quoteLineMatchesDealCategoryScope(line, scope))
          .reduce((sum, line) => sum + line.quantity, 0);

        return Math.floor(selectedQuantity / (scope.itemLimit ?? 1));
      });

      return quantities.length ? Math.min(...quantities) : 0;
    }

    const requiredQuantity = pricing.requiredQuantity ?? 0;
    if (requiredQuantity < 1) {
      return 0;
    }

    const selectedQuantity = lines.reduce(
      (sum, line) => sum + line.quantity,
      0,
    );

    return Math.floor(selectedQuantity / requiredQuantity);
  }

  private quoteLineMatchesDealCategoryScope(
    line: QuoteLine,
    scope: {
      menuCategoryId: string;
      menuItemIds?: string[];
    },
  ) {
    if (!line.categoryIds.includes(scope.menuCategoryId)) {
      return false;
    }

    return (
      !scope.menuItemIds?.length || scope.menuItemIds.includes(line.menuItemId)
    );
  }

  private isFlexibleDealQuoteLine(
    line: QuoteLine,
    pricing: NonNullable<
      Awaited<ReturnType<CouponsService['getActiveFixedPriceDealPricing']>>
    >,
  ) {
    return (
      pricing.menuItemIds.includes(line.menuItemId) ||
      pricing.categoryScopes.some((scope) =>
        this.quoteLineMatchesDealCategoryScope(line, scope),
      )
    );
  }

  private resolveQuoteTaxAmount(
    lines: QuoteLine[],
    fallbackTaxPercentage: number,
  ) {
    return lines
      .reduce((sum, line) => {
        const taxPercentage =
          line.taxPercentage ?? new Prisma.Decimal(fallbackTaxPercentage);

        return sum.plus(line.lineTotal.mul(taxPercentage).div(100));
      }, new Prisma.Decimal(0))
      .toDecimalPlaces(2);
  }

  private allocateFixedDealTotal(
    currentTotals: Prisma.Decimal[],
    fixedTotal: Prisma.Decimal,
  ) {
    if (!currentTotals.length) {
      return [];
    }

    const currentSubtotal = currentTotals.reduce(
      (sum, total) => sum.plus(total),
      new Prisma.Decimal(0),
    );
    const allocations: Prisma.Decimal[] = [];
    let allocated = new Prisma.Decimal(0);

    currentTotals.forEach((currentTotal, index) => {
      if (index === currentTotals.length - 1) {
        allocations.push(fixedTotal.minus(allocated).toDecimalPlaces(2));
        return;
      }

      const allocation = currentSubtotal.greaterThan(0)
        ? fixedTotal.mul(currentTotal).div(currentSubtotal).toDecimalPlaces(2)
        : fixedTotal.div(currentTotals.length).toDecimalPlaces(2);
      allocations.push(allocation);
      allocated = allocated.plus(allocation);
    });

    return allocations;
  }

  private resolveRequestedWalletAmount(
    dto: Pick<CreateOrderDto | QuoteOrderDto, 'walletAmount'> & {
      paymentMethod?: string;
    },
    totalBeforeBenefits: Prisma.Decimal,
  ) {
    if (dto.paymentMethod === PaymentMethodEnum.WALLET) {
      return Number(totalBeforeBenefits.toDecimalPlaces(2));
    }

    return dto.walletAmount;
  }

  private async resolveRestaurantCurrency(restaurantId: string) {
    const restaurant = await this.ordersDataRepository.findUniqueRestaurant({
      where: { id: restaurantId },
      select: { settings: true },
    });

    return (
      (await this.globalSettingsService?.getDefaultCurrencyCode()) ??
      this.readRestaurantCurrency(restaurant?.settings) ??
      'PKR'
    );
  }

  private readRestaurantCurrency(
    settings: Prisma.JsonValue | null | undefined,
  ) {
    return (
      this.readFirstJsonString(settings, [
        ['currency'],
        ['customerApp', 'currency'],
        ['checkout', 'currency'],
        ['payments', 'currency'],
        ['defaultCurrency'],
      ])?.toUpperCase() ?? null
    );
  }

  private readFirstJsonString(
    source: Prisma.JsonValue | null | undefined,
    paths: string[][],
  ) {
    for (const path of paths) {
      let current: unknown = source;

      for (const key of path) {
        if (!current || typeof current !== 'object' || Array.isArray(current)) {
          current = null;
          break;
        }

        current = (current as Record<string, unknown>)[key];
      }

      if (typeof current === 'string' && current.trim().length > 0) {
        return current.trim();
      }
    }

    return null;
  }

  private buildAmountSummary(amounts: {
    subtotal: Prisma.Decimal;
    taxAmount: Prisma.Decimal;
    deliveryFee: Prisma.Decimal;
    serviceChargeAmount?: Prisma.Decimal;
    transactionFeeAmount?: Prisma.Decimal;
    tipAmount?: Prisma.Decimal;
    discountAmount: Prisma.Decimal;
    loyaltyDiscountAmount?: Prisma.Decimal;
    walletAppliedAmount?: Prisma.Decimal;
    payableAmount: Prisma.Decimal;
  }) {
    const loyaltyDiscountAmount =
      amounts.loyaltyDiscountAmount ?? new Prisma.Decimal(0);
    const walletAppliedAmount =
      amounts.walletAppliedAmount ?? new Prisma.Decimal(0);
    const serviceChargeAmount =
      amounts.serviceChargeAmount ?? new Prisma.Decimal(0);
    const transactionFeeAmount =
      amounts.transactionFeeAmount ?? new Prisma.Decimal(0);
    const tipAmount = amounts.tipAmount ?? new Prisma.Decimal(0);

    return {
      subtotal: Number(amounts.subtotal),
      taxAmount: Number(amounts.taxAmount),
      deliveryFee: Number(amounts.deliveryFee),
      serviceChargeAmount: Number(serviceChargeAmount),
      transactionFeeAmount: Number(transactionFeeAmount),
      tipAmount: Number(tipAmount),
      discountAmount: Number(amounts.discountAmount),
      hasDiscount: amounts.discountAmount.greaterThan(0),
      totalBeforeDiscount: Number(
        amounts.payableAmount
          .plus(walletAppliedAmount)
          .plus(amounts.discountAmount),
      ),
      loyaltyDiscountAmount: Number(loyaltyDiscountAmount),
      walletAppliedAmount: Number(walletAppliedAmount),
      totalAmount: Number(amounts.payableAmount.plus(walletAppliedAmount)),
      payableAmount: Number(amounts.payableAmount),
    };
  }

  private assertWalletPaymentCoverage(
    paymentMethod: string,
    quote: Awaited<ReturnType<OrdersService['buildQuote']>>,
  ) {
    if (paymentMethod !== 'WALLET') {
      return;
    }

    if (quote.totalAmount.greaterThan(0)) {
      throw new BadRequestException(
        'Insufficient wallet balance for wallet payment',
      );
    }
  }

  private resolveInitialOrderStatus(paymentMethod: PaymentMethodEnum) {
    return [PaymentMethodEnum.STRIPE, PaymentMethodEnum.PAYPAL].includes(
      paymentMethod,
    )
      ? OrderStatus.PAYMENT_PENDING
      : OrderStatus.PLACED;
  }

  private async assertCheckoutProviderConfigured(
    paymentMethod: PaymentMethodEnum,
  ) {
    if (
      paymentMethod !== PaymentMethodEnum.STRIPE &&
      paymentMethod !== PaymentMethodEnum.PAYPAL
    ) {
      return;
    }
    if (!this.globalSettingsService) {
      throw new ServiceUnavailableException(
        `Global ${paymentMethod} checkout is not configured`,
      );
    }
    const stored = await this.globalSettingsService.getPayoutProviderSettings();
    const root = this.asRecord(stored);
    const configurations = this.asRecord(root.configurations);
    const provider = this.asRecord(configurations[paymentMethod]);
    if (
      provider.enabled !== true ||
      typeof provider.encryptedCredentials !== 'string' ||
      provider.encryptedCredentials.length === 0
    ) {
      throw new ServiceUnavailableException(
        `Global ${paymentMethod} checkout is not configured or enabled`,
      );
    }
  }

  private resolveInitialPaymentStatus(
    paymentMethod: string,
    quote: Awaited<ReturnType<OrdersService['buildQuote']>>,
  ) {
    if (
      paymentMethod === 'WALLET' &&
      quote.totalAmount.equals(0) &&
      quote.walletAppliedAmount.greaterThan(0)
    ) {
      return PaymentStatus.PAID;
    }

    return PaymentStatus.PENDING;
  }

  private resolvePaymentTransactionAmount(
    paymentMethod: string,
    quote: Awaited<ReturnType<OrdersService['buildQuote']>>,
  ) {
    if (paymentMethod === 'WALLET') {
      return quote.walletAppliedAmount;
    }

    return quote.totalAmount;
  }

  private toQuoteResponseData(
    quote: Awaited<ReturnType<OrdersService['buildQuote']>>,
    dto: QuoteOrderDto,
  ) {
    const amountSummary = this.buildAmountSummary({
      subtotal: quote.subtotal,
      taxAmount: quote.taxAmount,
      deliveryFee: quote.deliveryFee,
      serviceChargeAmount: quote.serviceChargeAmount,
      transactionFeeAmount: quote.transactionFeeAmount,
      tipAmount: quote.tipAmount,
      discountAmount: quote.discountAmount,
      loyaltyDiscountAmount: quote.loyaltyDiscountAmount,
      walletAppliedAmount: quote.walletAppliedAmount,
      payableAmount: quote.totalAmount,
    });

    return {
      branchId: quote.branch.id,
      restaurantId: quote.branch.restaurantId,
      customerId: quote.customer.customerId,
      orderType: dto.orderType,
      orderTime: quote.orderTime,
      isScheduled: dto.isScheduled === true,
      subtotal: amountSummary.subtotal,
      taxAmount: amountSummary.taxAmount,
      deliveryFee: amountSummary.deliveryFee,
      deliveryPolicy: quote.deliveryPolicy
        ? {
            deliveryFee: Number(quote.deliveryPolicy.fee.toDecimalPlaces(2)),
            minOrderAmount: quote.deliveryPolicy.minOrderAmount,
            freeDeliveryThreshold: quote.deliveryPolicy.freeDeliveryThreshold,
          }
        : null,
      serviceChargeType: quote.serviceChargeType,
      serviceChargeValue: quote.serviceChargeValue
        ? Number(quote.serviceChargeValue)
        : null,
      serviceChargeAmount: amountSummary.serviceChargeAmount,
      transactionFeeType: quote.transactionFeeType,
      transactionFeeValue: quote.transactionFeeValue
        ? Number(quote.transactionFeeValue)
        : null,
      transactionFeeAmount: amountSummary.transactionFeeAmount,
      transactionFeePayer: quote.transactionFeePayer,
      chargeBreakdown: quote.chargeBreakdown,
      tipAmount: amountSummary.tipAmount,
      discountAmount: amountSummary.discountAmount,
      walletAppliedAmount: amountSummary.walletAppliedAmount,
      loyaltyDiscountAmount: amountSummary.loyaltyDiscountAmount,
      loyaltyPointsRedeemed: quote.loyaltyPointsRedeemed,
      totalAmount: amountSummary.totalAmount,
      payableAmount: amountSummary.payableAmount,
      couponCode: quote.appliedCouponCode,
      appliedPromotion: quote.appliedPromotion
        ? this.toAppliedPromotionQuoteResponse(quote.appliedPromotion)
        : null,
      restaurantMenuId: dto.restaurantMenuId ?? null,
      items: quote.lines.map((line) => ({
        menuItemId: line.menuItemId,
        menuItemName: line.menuItemName,
        dealId: line.dealId,
        dealName: line.dealName ?? null,
        dealQuantity: line.dealQuantity ?? null,
        dealUnitPrice:
          line.dealUnitPrice !== undefined ? Number(line.dealUnitPrice) : null,
        dealTotal: line.dealTotal !== undefined ? Number(line.dealTotal) : null,
        variationId: line.variationId,
        variationName: line.variationName,
        quantity: line.quantity,
        depositAmount: Number(line.depositAmount),
        unitPrice: Number(line.unitPrice),
        lineTotal: Number(line.lineTotal),
        taxTypeCode: line.taxTypeCode ?? null,
        taxPercentage: line.taxPercentage ? Number(line.taxPercentage) : null,
        note: line.note,
        snapshotModifiers: line.snapshotModifiers,
        snapshotSections: line.snapshotSections,
        ...this.resolveQuoteLineDiscountMetadata(line, quote.appliedPromotion),
      })),
    };
  }

  private toAppliedPromotionQuoteResponse(
    promotion: AppliedPromotionQuoteMetadata,
  ) {
    return {
      id: promotion.id,
      title: promotion.title,
      applyMode: promotion.applyMode,
      autoApply: promotion.autoApply,
      discountType: promotion.discountType,
      discountValue: promotion.discountValue,
      discountAmount: promotion.discountAmount,
    };
  }

  private resolveQuoteLineDiscountMetadata(
    line: QuoteLine,
    promotion: AppliedPromotionQuoteMetadata | undefined,
  ) {
    const empty = {
      promotion: null,
      happyHour: null,
      promotionDiscountAmount: 0,
      discountedUnitPrice: null,
      discountedLineTotal: null,
    };

    if (
      !promotion ||
      promotion.discountAmount <= 0 ||
      !this.quoteLineMatchesPromotion(line, promotion)
    ) {
      return empty;
    }

    const discountAmount = this.resolveQuoteLineDiscountAmount(line, promotion);

    if (discountAmount.lessThanOrEqualTo(0)) {
      return empty;
    }

    const discountedLineTotal = Prisma.Decimal.max(
      line.lineTotal.minus(discountAmount),
      new Prisma.Decimal(0),
    ).toDecimalPlaces(2);
    const discountedUnitPrice = discountedLineTotal
      .div(Math.max(1, line.quantity))
      .toDecimalPlaces(2);
    const payload = {
      promotionId: promotion.id,
      id: promotion.id,
      title: promotion.title,
      applyMode: promotion.applyMode,
      discountType: promotion.discountType,
      discountValue: promotion.discountValue,
      discountAmount: Number(discountAmount.toDecimalPlaces(2)),
      discountedLineTotal: Number(discountedLineTotal),
    };

    return {
      promotion:
        promotion.kind === CouponCampaignKind.HAPPY_HOUR ? null : payload,
      happyHour:
        promotion.kind === CouponCampaignKind.HAPPY_HOUR ? payload : null,
      promotionDiscountAmount: Number(discountAmount.toDecimalPlaces(2)),
      discountedUnitPrice: Number(discountedUnitPrice),
      discountedLineTotal: Number(discountedLineTotal),
    };
  }

  private quoteLineMatchesPromotion(
    line: QuoteLine,
    promotion: AppliedPromotionQuoteMetadata,
  ) {
    const menuItemIds = this.collectPromotionMenuItemIds(promotion);
    const categoryIds = this.collectPromotionCategoryIds(promotion);

    if (!menuItemIds.length && !categoryIds.length) {
      return true;
    }

    return (
      menuItemIds.includes(line.menuItemId) ||
      line.categoryIds.some((categoryId) => categoryIds.includes(categoryId))
    );
  }

  private collectPromotionMenuItemIds(
    promotion: AppliedPromotionQuoteMetadata,
  ) {
    return [
      ...new Set([
        ...(promotion.scopeMenuItemId ? [promotion.scopeMenuItemId] : []),
        ...(promotion.scopeMenuItems ?? [])
          .map((entry) => entry.menuItem?.id)
          .filter((id): id is string => typeof id === 'string'),
      ]),
    ];
  }

  private collectPromotionCategoryIds(
    promotion: AppliedPromotionQuoteMetadata,
  ) {
    return [
      ...new Set([
        ...(promotion.scopeCategoryId ? [promotion.scopeCategoryId] : []),
        ...(promotion.scopeCategories ?? [])
          .map((entry) => entry.menuCategory?.id)
          .filter((id): id is string => typeof id === 'string'),
      ]),
    ];
  }

  private resolveQuoteLineDiscountAmount(
    line: QuoteLine,
    promotion: AppliedPromotionQuoteMetadata,
  ) {
    if (line.dealId) {
      return new Prisma.Decimal(0);
    }

    if (promotion.applyMode === 'ORDER_TOTAL') {
      return this.resolveProportionalQuoteLineDiscount(line, promotion);
    }

    if (promotion.discountType === 'FLAT') {
      return Prisma.Decimal.min(
        line.lineTotal,
        new Prisma.Decimal(promotion.discountValue).mul(
          Math.max(1, line.quantity),
        ),
      ).toDecimalPlaces(2);
    }

    if (promotion.discountType === 'FIXED_PRICE') {
      return Prisma.Decimal.max(
        line.lineTotal.minus(promotion.discountValue),
        new Prisma.Decimal(0),
      ).toDecimalPlaces(2);
    }

    return this.resolveProportionalQuoteLineDiscount(line, promotion);
  }

  private resolveProportionalQuoteLineDiscount(
    line: QuoteLine,
    promotion: AppliedPromotionQuoteMetadata,
  ) {
    if (promotion.discountType === 'PERCENTAGE') {
      return Prisma.Decimal.min(
        line.lineTotal,
        line.lineTotal.mul(promotion.discountValue).div(100),
      ).toDecimalPlaces(2);
    }

    return Prisma.Decimal.min(
      line.lineTotal,
      new Prisma.Decimal(promotion.discountValue),
    ).toDecimalPlaces(2);
  }

  private resolveOrderItemBasePrice(
    menuItem: {
      [key: string]: unknown;
      id: string;
      basePrice: Prisma.Decimal;
      variations: Array<{
        id: string;
        name?: string;
        price: Prisma.Decimal;
      }>;
    },
    branchPriceOverride: Prisma.Decimal | null | undefined,
    variationId?: string,
  ) {
    if (variationId) {
      return this.resolveVariationPrice(
        menuItem.variations as Array<{
          id: string;
          name: string;
          price: Prisma.Decimal;
          itemPriceOverrides?: Array<{
            menuItemId: string;
            price: Prisma.Decimal;
            pickupPrice: Prisma.Decimal | null;
            displayText: string | null;
          }>;
        }>,
        variationId,
        branchPriceOverride ?? menuItem.basePrice,
        menuItem.id,
        undefined,
      );
    }

    return branchPriceOverride ?? menuItem.basePrice;
  }

  private resolveOrderTypePriceAdjustment(
    menuItem: {
      [key: string]: unknown;
      pricingMode?: string | null;
      deliveryPriceAdjustment?: Prisma.Decimal | null;
      takeawayPriceAdjustment?: Prisma.Decimal | null;
    },
    orderType: OrderTypeEnum,
  ) {
    if (menuItem.pricingMode !== 'MULTIPLE') {
      return new Prisma.Decimal(0);
    }

    if (orderType === OrderTypeEnum.DELIVERY) {
      return menuItem.deliveryPriceAdjustment ?? new Prisma.Decimal(0);
    }

    if (orderType === OrderTypeEnum.TAKEAWAY) {
      return menuItem.takeawayPriceAdjustment ?? new Prisma.Decimal(0);
    }

    return new Prisma.Decimal(0);
  }

  private resolveQuoteOrderTime(dto: QuoteOrderDto) {
    if (dto.orderTime) {
      this.assertValidOrderTime(dto.orderTime);
      return dto.orderTime;
    }

    return dto.orderType === OrderTypeEnum.DELIVERY
      ? new Date().toISOString()
      : null;
  }

  private assertRestaurantOrderingSettings(
    settings: Prisma.JsonValue | null | undefined,
    dto: QuoteOrderDto,
    orderTime: string | null,
  ) {
    const ordering = extractRestaurantOrderingSettings(settings);
    const isPreorder =
      dto.isScheduled === true ||
      (orderTime !== null && this.isScheduledOrderTime(orderTime));

    if (!ordering.preorderEnabled && isPreorder) {
      throw new BadRequestException(
        'Preorders are disabled for this restaurant',
      );
    }

    if (!ordering.tipsEnabled && (dto.tipAmount ?? 0) > 0) {
      throw new BadRequestException('Tips are disabled for this restaurant');
    }
  }

  private assertValidOrderTime(orderTime: string) {
    const date = new Date(orderTime);
    if (Number.isNaN(date.getTime())) {
      throw new BadRequestException('orderTime must be a valid ISO datetime');
    }
  }

  private isScheduledOrderTime(orderTime: string | Date) {
    const scheduledAt =
      orderTime instanceof Date ? orderTime : new Date(orderTime);
    return scheduledAt.getTime() > Date.now();
  }

  private async resolveSelectedRestaurantMenu(
    restaurantId: string,
    restaurantMenuId: string,
    orderTime: string,
  ) {
    const menu = await this.ordersDataRepository.findRestaurantMenu({
      where: {
        id: restaurantMenuId,
        restaurantId,
        deletedAt: null,
        isActive: true,
      },
      select: {
        id: true,
        isTimed: true,
        timingConfig: true,
        items: {
          where: { isActive: true },
          select: { menuItemId: true },
        },
        categories: {
          select: { menuCategoryId: true },
        },
      },
    });

    if (!menu) {
      throw new BadRequestException('Selected menu not found or inactive');
    }

    if (
      menu.isTimed &&
      !isRestaurantMenuAvailableAt(menu.timingConfig, orderTime)
    ) {
      throw new BadRequestException(
        'Selected menu is not available at requested order time',
      );
    }

    return {
      id: menu.id,
      directItemIds: new Set(menu.items.map((item) => item.menuItemId)),
      categoryIds: new Set(
        menu.categories.map((category) => category.menuCategoryId),
      ),
    };
  }

  private itemMatchesMenuCategories(
    item: {
      category: { id: string };
      categoryLinks?: Array<{ menuCategoryId: string }>;
    },
    categoryIds: Set<string>,
  ) {
    return this.itemCategoryIds(item).some((categoryId) =>
      categoryIds.has(categoryId),
    );
  }

  private itemCategoryIds(item: {
    category: { id: string };
    categoryLinks?: Array<{ menuCategoryId: string }>;
  }) {
    return [
      item.category.id,
      ...(item.categoryLinks ?? []).map((link) => link.menuCategoryId),
    ];
  }

  private toOrderMutationResponse<
    T extends {
      tenantId?: string | null;
      deliveryOtp?: string | null;
      subtotal?: Prisma.Decimal;
      taxAmount?: Prisma.Decimal;
      deliveryFee?: Prisma.Decimal;
      discountAmount?: Prisma.Decimal;
      loyaltyDiscountAmount?: Prisma.Decimal;
      walletAppliedAmount?: Prisma.Decimal;
      totalAmount?: Prisma.Decimal;
    },
  >(
    order: T,
  ): Omit<T, 'tenantId' | 'deliveryOtp'> & { payableAmount?: number } {
    const rest = { ...order } as T & {
      tenantId?: string | null;
      deliveryOtp?: string | null;
    };
    delete rest.tenantId;
    delete rest.deliveryOtp;

    const payableAmount = rest.totalAmount;
    if (
      rest.subtotal === undefined ||
      rest.taxAmount === undefined ||
      rest.deliveryFee === undefined ||
      rest.discountAmount === undefined ||
      rest.loyaltyDiscountAmount === undefined ||
      rest.walletAppliedAmount === undefined ||
      payableAmount === undefined
    ) {
      return rest;
    }

    return {
      ...rest,
      ...this.buildAmountSummary({
        subtotal: rest.subtotal,
        taxAmount: rest.taxAmount,
        deliveryFee: rest.deliveryFee,
        discountAmount: rest.discountAmount,
        loyaltyDiscountAmount: rest.loyaltyDiscountAmount,
        walletAppliedAmount: rest.walletAppliedAmount,
        payableAmount,
      }),
    };
  }

  private async toOrderListResponse(order: {
    id: string;
    branchId: string;
    customerId: string;
    orderType: OrderType;
    paymentMethod: string;
    orderTime?: Date | null;
    isScheduled?: boolean;
    status: OrderStatus;
    paymentStatus: PaymentStatus;
    subtotal: Prisma.Decimal;
    taxAmount: Prisma.Decimal;
    deliveryFee: Prisma.Decimal;
    serviceChargeType?: ServiceChargeType | null;
    serviceChargeValue?: Prisma.Decimal | null;
    serviceChargeAmount: Prisma.Decimal;
    transactionFeeType?: ServiceChargeType | null;
    transactionFeeValue?: Prisma.Decimal | null;
    transactionFeeAmount: Prisma.Decimal;
    transactionFeePayer?: PaymentFeePayer | null;
    tipAmount: Prisma.Decimal;
    discountAmount: Prisma.Decimal;
    walletAppliedAmount: Prisma.Decimal;
    loyaltyDiscountAmount: Prisma.Decimal;
    totalAmount: Prisma.Decimal;
    customerNote: string | null;
    createdAt: Date;
    updatedAt: Date;
    restaurant: {
      id: string;
      name: string;
      slug: string;
      logoUrl: string | null;
      coverImage: string | null;
    };
    branch: {
      id: string;
      name: string;
      logoUrl: string | null;
      coverImage: string | null;
    };
    coupon: { id: string; code: string; title: string } | null;
    customer: {
      id: string;
      email: string;
      isGuest?: boolean;
      profile: {
        firstName: string;
        lastName: string;
        phone: string | null;
        avatarUrl: string | null;
        metadata?: Prisma.JsonValue | null;
      } | null;
    };
    deliveryAddress: {
      id: string;
      street: string;
      area: string | null;
      postalCode: string | null;
      city: string;
      state: string;
      country: string;
      lat: Prisma.Decimal | null;
      lng: Prisma.Decimal | null;
    } | null;
    deliveryman: {
      id: string;
      firstName: string;
      lastName: string;
      phone: string;
      status: string;
    } | null;
    items: Array<{
      id: string;
      menuItemId: string;
      menuItemName: string;
      variationId: string | null;
      variationName: string | null;
      unitPrice: Prisma.Decimal;
      quantity: number;
      lineTotal: Prisma.Decimal;
      depositAmount: Prisma.Decimal;
      note: string | null;
      snapshotModifiers: Prisma.JsonValue | null;
      menuItem: { imageUrl: string | null } | null;
    }>;
    sourceGroupOrder?: {
      id: string;
      inviteCode: string;
      hostUserId: string;
      status: string;
      participants: Array<{
        id: string;
        userId: string;
        isHost: boolean;
        status: string;
        joinedAt: Date;
        leftAt: Date | null;
        user: {
          id: string;
          email: string;
          isGuest: boolean;
          profile: {
            firstName: string;
            lastName: string;
            phone: string | null;
            avatarUrl: string | null;
          } | null;
        };
      }>;
      items: Array<{
        id: string;
        participantId: string;
        menuItemId: string;
        variationId: string | null;
        quantity: number;
        note: string | null;
        modifiers: Prisma.JsonValue | null;
        createdAt: Date;
        updatedAt: Date;
      }>;
    } | null;
  }) {
    const groupParticipants = await this.toGroupOrderParticipantsWithItems(
      order.sourceGroupOrder,
      order.branchId,
    );

    return {
      id: order.id,
      branchId: order.branchId,
      customerId: order.customerId,
      orderType: order.orderType,
      paymentMethod: order.paymentMethod,
      orderTime: order.orderTime ?? null,
      isScheduled:
        order.isScheduled ??
        (order.orderTime ? this.isScheduledOrderTime(order.orderTime) : false),
      status: order.status,
      paymentStatus: order.paymentStatus,
      ...this.buildAmountSummary({
        subtotal: order.subtotal,
        taxAmount: order.taxAmount,
        deliveryFee: order.deliveryFee,
        serviceChargeAmount: order.serviceChargeAmount,
        transactionFeeAmount: order.transactionFeeAmount,
        tipAmount: order.tipAmount,
        discountAmount: order.discountAmount,
        loyaltyDiscountAmount: order.loyaltyDiscountAmount,
        walletAppliedAmount: order.walletAppliedAmount,
        payableAmount: order.totalAmount,
      }),
      serviceChargeType: order.serviceChargeType ?? null,
      serviceChargeValue: order.serviceChargeValue
        ? Number(order.serviceChargeValue)
        : null,
      transactionFeeType: order.transactionFeeType ?? null,
      transactionFeeValue: order.transactionFeeValue
        ? Number(order.transactionFeeValue)
        : null,
      transactionFeePayer: order.transactionFeePayer ?? null,
      customerNote: order.customerNote,
      createdAt: order.createdAt,
      updatedAt: order.updatedAt,
      restaurant: order.restaurant,
      branch: order.branch,
      coupon: order.coupon,
      customer: this.toCustomerSummary(order.customer),
      deliveryAddress: order.deliveryAddress
        ? this.toCustomerAddressResponse(order.deliveryAddress)
        : null,
      deliveryman: order.deliveryman,
      isGroupOrder: Boolean(order.sourceGroupOrder),
      groupOrderSessionId: order.sourceGroupOrder?.id ?? null,
      groupOrderInviteCode: order.sourceGroupOrder?.inviteCode ?? null,
      participantCount: groupParticipants.length,
      participants: groupParticipants,
      itemCount: order.items.length,
      itemsPreview: order.items.map((item) => ({
        id: item.id,
        menuItemId: item.menuItemId,
        menuItemName: item.menuItemName,
        imageUrl: item.menuItem?.imageUrl ?? null,
        variationId: item.variationId,
        variationName: item.variationName,
        quantity: item.quantity,
        unitPrice: Number(item.unitPrice),
        depositAmount: Number(item.depositAmount),
        lineTotal: Number(item.lineTotal),
        note: item.note,
        ...this.readSnapshotDealMetadata(item.snapshotModifiers),
        itemType: this.readSnapshotDealId(item.snapshotModifiers)
          ? 'DEAL'
          : 'ITEM',
        snapshotModifiers: this.readSnapshotModifiers(item.snapshotModifiers),
        snapshotSections: this.readSnapshotSections(item.snapshotModifiers),
      })),
      displayItems: this.buildOrderDisplayItems(order.items),
    };
  }

  private async toOrderDetailsResponse(
    order: {
      id: string;
      tenantId: string;
      restaurantId: string;
      branchId: string;
      customerId: string;
      couponId: string | null;
      deliveryAddressId: string | null;
      deliverymanId: string | null;
      deliveryOtp: string | null;
      orderType: OrderType;
      paymentMethod: string;
      orderTime?: Date | null;
      isScheduled?: boolean;
      status: OrderStatus;
      paymentStatus: PaymentStatus;
      subtotal: Prisma.Decimal;
      taxAmount: Prisma.Decimal;
      deliveryFee: Prisma.Decimal;
      serviceChargeType?: ServiceChargeType | null;
      serviceChargeValue?: Prisma.Decimal | null;
      serviceChargeAmount: Prisma.Decimal;
      transactionFeeType?: ServiceChargeType | null;
      transactionFeeValue?: Prisma.Decimal | null;
      transactionFeeAmount: Prisma.Decimal;
      transactionFeePayer?: PaymentFeePayer | null;
      tipAmount: Prisma.Decimal;
      discountAmount: Prisma.Decimal;
      walletAppliedAmount: Prisma.Decimal;
      loyaltyDiscountAmount: Prisma.Decimal;
      totalAmount: Prisma.Decimal;
      customerNote: string | null;
      assignedAt: Date | null;
      deliveredAt: Date | null;
      paidAt: Date | null;
      cancelledAt: Date | null;
      createdAt: Date;
      updatedAt: Date;
      restaurant: {
        id: string;
        name: string;
        slug: string;
        logoUrl: string | null;
        coverImage: string | null;
      };
      branch: {
        id: string;
        name: string;
        logoUrl: string | null;
        coverImage: string | null;
        settings?: Prisma.JsonValue | null;
      };
      coupon: { id: string; code: string; title: string } | null;
      customer: {
        id: string;
        email: string;
        isGuest?: boolean;
        profile: {
          firstName: string;
          lastName: string;
          phone: string | null;
          avatarUrl: string | null;
          metadata?: Prisma.JsonValue | null;
        } | null;
      };
      deliveryAddress: {
        id: string;
        street: string;
        area: string | null;
        postalCode: string | null;
        city: string;
        state: string;
        country: string;
        lat: Prisma.Decimal | null;
        lng: Prisma.Decimal | null;
      } | null;
      deliveryman: {
        id: string;
        firstName: string;
        lastName: string;
        phone: string;
        status: string;
        vehicleType: string | null;
        vehicleNumber: string | null;
      } | null;
      transactions: Array<{
        id: string;
        paymentMethod: string;
        type: PaymentTransactionType;
        status: PaymentStatus;
        amount: Prisma.Decimal;
        currency: string;
        providerRef: string | null;
        note: string | null;
        processedAt: Date | null;
        createdAt: Date;
      }>;
      sourceGroupOrder?: {
        id: string;
        inviteCode: string;
        hostUserId: string;
        status: string;
        participants: Array<{
          id: string;
          userId: string;
          isHost: boolean;
          status: string;
          joinedAt: Date;
          leftAt: Date | null;
          user: {
            id: string;
            email: string;
            isGuest: boolean;
            profile: {
              firstName: string;
              lastName: string;
              phone: string | null;
              avatarUrl: string | null;
            } | null;
          };
        }>;
        items: Array<{
          id: string;
          participantId: string;
          menuItemId: string;
          variationId: string | null;
          quantity: number;
          note: string | null;
          modifiers: Prisma.JsonValue | null;
          createdAt: Date;
          updatedAt: Date;
        }>;
      } | null;
      items: Array<{
        id: string;
        menuItemId: string;
        menuItemName: string;
        variationId: string | null;
        variationName: string | null;
        unitPrice: Prisma.Decimal;
        depositAmount: Prisma.Decimal;
        quantity: number;
        lineTotal: Prisma.Decimal;
        note: string | null;
        snapshotModifiers: Prisma.JsonValue | null;
        menuItem: {
          id: string;
          slug: string;
          imageUrl: string | null;
          category: { id: string; name: string; imageUrl: string | null };
        };
      }>;
    },
    includeDeliveryOtp = false,
  ) {
    const groupParticipants = await this.toGroupOrderParticipantsWithItems(
      order.sourceGroupOrder,
      order.branchId,
    );
    const availablePaymentMethods = resolveAvailablePaymentMethods({
      platformMethods: await this.resolveActiveGlobalPaymentMethods(),
      restaurantSettings: undefined,
      branchSettings: order.branch.settings,
    });
    const branch = {
      id: order.branch.id,
      name: order.branch.name,
      logoUrl: order.branch.logoUrl,
      coverImage: order.branch.coverImage,
    };

    return {
      id: order.id,
      restaurantId: order.restaurantId,
      branchId: order.branchId,
      customerId: order.customerId,
      couponId: order.couponId,
      deliveryAddressId: order.deliveryAddressId,
      deliverymanId: order.deliverymanId,
      deliveryOtp: includeDeliveryOtp ? order.deliveryOtp : null,
      orderType: order.orderType,
      paymentMethod: order.paymentMethod,
      orderTime: order.orderTime ?? null,
      isScheduled:
        order.isScheduled ??
        (order.orderTime ? this.isScheduledOrderTime(order.orderTime) : false),
      status: order.status,
      paymentStatus: order.paymentStatus,
      ...this.buildAmountSummary({
        subtotal: order.subtotal,
        taxAmount: order.taxAmount,
        deliveryFee: order.deliveryFee,
        serviceChargeAmount: order.serviceChargeAmount,
        transactionFeeAmount: order.transactionFeeAmount,
        tipAmount: order.tipAmount,
        discountAmount: order.discountAmount,
        loyaltyDiscountAmount: order.loyaltyDiscountAmount,
        walletAppliedAmount: order.walletAppliedAmount,
        payableAmount: order.totalAmount,
      }),
      serviceChargeType: order.serviceChargeType ?? null,
      serviceChargeValue: order.serviceChargeValue
        ? Number(order.serviceChargeValue)
        : null,
      transactionFeeType: order.transactionFeeType ?? null,
      transactionFeeValue: order.transactionFeeValue
        ? Number(order.transactionFeeValue)
        : null,
      transactionFeePayer: order.transactionFeePayer ?? null,
      customerNote: order.customerNote,
      assignedAt: order.assignedAt,
      deliveredAt: order.deliveredAt,
      paidAt: order.paidAt,
      cancelledAt: order.cancelledAt,
      createdAt: order.createdAt,
      updatedAt: order.updatedAt,
      restaurant: order.restaurant,
      branch,
      coupon: order.coupon,
      customer: this.toCustomerSummary(order.customer),
      availablePaymentMethods,
      paymentOptions: {
        selected: order.paymentMethod,
        available: availablePaymentMethods,
      },
      isGroupOrder: Boolean(order.sourceGroupOrder),
      groupOrderSessionId: order.sourceGroupOrder?.id ?? null,
      groupOrderInviteCode: order.sourceGroupOrder?.inviteCode ?? null,
      participantCount: groupParticipants.length,
      participants: groupParticipants,
      itemCount: order.items.length,
      itemsPreview: order.items.map((item) => ({
        id: item.id,
        menuItemId: item.menuItemId,
        menuItemName: item.menuItemName,
        imageUrl: item.menuItem?.imageUrl ?? null,
        variationId: item.variationId ?? '',
        variationName: item.variationName,
        quantity: item.quantity,
        unitPrice: Number(item.unitPrice),
        depositAmount: Number(item.depositAmount),
        lineTotal: Number(item.lineTotal),
        note: item.note,
        ...this.readSnapshotDealMetadata(item.snapshotModifiers),
        itemType: this.readSnapshotDealId(item.snapshotModifiers)
          ? 'DEAL'
          : 'ITEM',
        snapshotModifiers: this.readSnapshotModifiers(item.snapshotModifiers),
        snapshotSections: this.readSnapshotSections(item.snapshotModifiers),
      })),
      displayItems: this.buildOrderDisplayItems(order.items),
      deliveryAddress: order.deliveryAddress
        ? this.toCustomerAddressResponse(order.deliveryAddress)
        : null,
      deliveryman: order.deliveryman,
      transactions: order.transactions.map((transaction) => ({
        ...transaction,
        amount: Number(transaction.amount),
      })),
      items: order.items.map((item) => ({
        id: item.id,
        menuItemId: item.menuItemId,
        menuItemName: item.menuItemName,
        variationId: item.variationId,
        variationName: item.variationName,
        unitPrice: Number(item.unitPrice),
        depositAmount: Number(item.depositAmount),
        quantity: item.quantity,
        lineTotal: Number(item.lineTotal),
        note: item.note,
        ...this.readSnapshotDealMetadata(item.snapshotModifiers),
        itemType: this.readSnapshotDealId(item.snapshotModifiers)
          ? 'DEAL'
          : 'ITEM',
        snapshotModifiers: this.readSnapshotModifiers(item.snapshotModifiers),
        snapshotSections: this.readSnapshotSections(item.snapshotModifiers),
        menuItem: item.menuItem,
      })),
    };
  }

  private async toGroupOrderParticipantsWithItems(
    sourceGroupOrder:
      | {
          participants: Array<{
            id: string;
            userId: string;
            isHost: boolean;
            status: string;
            joinedAt: Date;
            leftAt: Date | null;
            user: {
              id: string;
              email: string;
              isGuest: boolean;
              profile: {
                firstName: string;
                lastName: string;
                phone: string | null;
                avatarUrl: string | null;
              } | null;
            };
          }>;
          items: Array<{
            id: string;
            participantId: string;
            menuItemId: string;
            variationId: string | null;
            quantity: number;
            note: string | null;
            modifiers: Prisma.JsonValue | null;
            createdAt: Date;
            updatedAt: Date;
          }>;
        }
      | null
      | undefined,
    branchId: string,
  ) {
    if (!sourceGroupOrder) {
      return [];
    }

    const menuItemIds = [
      ...new Set(sourceGroupOrder.items.map((item) => item.menuItemId)),
    ];

    const menuItems = menuItemIds.length
      ? await this.ordersDataRepository
          .findMenuItems({
            where: {
              id: { in: menuItemIds },
            },
            include: {
              category: {
                select: {
                  id: true,
                  name: true,
                  imageUrl: true,
                  variations: {
                    where: { deletedAt: null, isActive: true },
                    include: {
                      modifierPriceOverrides: {
                        include: {
                          modifier: {
                            include: {
                              itemPriceOverrides: true,
                              variationPriceOverrides: true,
                            },
                          },
                        },
                      },
                    },
                    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
                  },
                  variationLinks: {
                    where: {
                      isActive: true,
                      variation: { deletedAt: null, isActive: true },
                    },
                    include: {
                      variation: {
                        include: {
                          modifierPriceOverrides: {
                            include: {
                              modifier: {
                                include: {
                                  itemPriceOverrides: true,
                                  variationPriceOverrides: true,
                                },
                              },
                            },
                          },
                        },
                      },
                    },
                    orderBy: [{ sortOrder: 'asc' }],
                  },
                },
              },
              modifierLinks: {
                orderBy: [{ sortOrder: 'asc' }],
                include: {
                  modifierGroup: {
                    include: {
                      modifierLinks: {
                        where: {
                          modifier: { deletedAt: null, isActive: true },
                        },
                        include: {
                          modifier: {
                            include: {
                              itemPriceOverrides: true,
                              variationPriceOverrides: true,
                            },
                          },
                        },
                        orderBy: [
                          { sortOrder: 'asc' },
                          { modifier: { createdAt: 'asc' } },
                        ],
                      },
                    },
                  },
                },
              },
              modifierPriceOverrides: {
                include: {
                  modifier: {
                    include: {
                      itemPriceOverrides: true,
                      variationPriceOverrides: true,
                    },
                  },
                },
              },
              variationPriceOverrides: {
                include: {
                  variation: {
                    include: {
                      modifierPriceOverrides: {
                        include: {
                          modifier: {
                            include: {
                              itemPriceOverrides: true,
                              variationPriceOverrides: true,
                            },
                          },
                        },
                      },
                      itemPriceOverrides: true,
                    },
                  },
                },
              },
              branchOverrides: {
                where: { branchId },
              },
            },
          })
          .then((items) =>
            items.map((item) => ({
              ...item,
              variations: this.resolveItemVariations(item),
            })),
          )
      : [];

    const menuItemMap = new Map(
      menuItems.map((menuItem) => [menuItem.id, menuItem]),
    );

    return sourceGroupOrder.participants.map((participant) => ({
      ...this.toGroupOrderParticipantSummary(participant),
      items: sourceGroupOrder.items
        .filter((item) => item.participantId === participant.id)
        .map((item) => ({
          id: item.id,
          menuItemId: item.menuItemId,
          variationId: item.variationId ?? '',
          quantity: item.quantity,
          note: item.note,
          modifiers: item.modifiers ?? [],
          createdAt: item.createdAt,
          updatedAt: item.updatedAt,
          menuItem: menuItemMap.get(item.menuItemId) ?? null,
        })),
    }));
  }

  private toGroupOrderParticipantSummary(participant: {
    id: string;
    userId: string;
    isHost: boolean;
    status: string;
    joinedAt: Date;
    leftAt: Date | null;
    user: {
      id: string;
      email: string;
      isGuest: boolean;
      profile: {
        firstName: string;
        lastName: string;
        phone: string | null;
        avatarUrl: string | null;
      } | null;
    };
  }) {
    return {
      id: participant.id,
      userId: participant.userId,
      isHost: participant.isHost,
      status: participant.status,
      joinedAt: participant.joinedAt,
      leftAt: participant.leftAt,
      user: this.toUserSummary(participant.user),
    };
  }

  private toCustomerSummary(customer: {
    id: string;
    email: string;
    isGuest?: boolean;
    profile: {
      firstName: string;
      lastName: string;
      phone: string | null;
      avatarUrl: string | null;
      metadata?: Prisma.JsonValue | null;
    } | null;
  }) {
    const guestEmail = this.readGuestContactEmail(customer.profile?.metadata);

    return {
      id: customer.id,
      email: customer.isGuest ? (guestEmail ?? customer.email) : customer.email,
      isGuest: customer.isGuest ?? false,
      firstName: customer.profile?.firstName ?? null,
      lastName: customer.profile?.lastName ?? null,
      fullName:
        customer.profile?.firstName || customer.profile?.lastName
          ? `${customer.profile?.firstName ?? ''} ${customer.profile?.lastName ?? ''}`.trim()
          : null,
      phone: customer.profile?.phone ?? null,
      avatarUrl: customer.profile?.avatarUrl ?? null,
    };
  }

  private readGuestContactEmail(metadata: Prisma.JsonValue | null | undefined) {
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
      return null;
    }

    const guestContact = (metadata as { guestContact?: unknown }).guestContact;
    if (
      !guestContact ||
      typeof guestContact !== 'object' ||
      Array.isArray(guestContact)
    ) {
      return null;
    }

    const email = (guestContact as { email?: unknown }).email;
    return typeof email === 'string' && email.trim() ? email : null;
  }

  private toUserSummary(user: {
    id: string;
    email: string;
    isGuest: boolean;
    profile: {
      firstName: string;
      lastName: string;
      phone: string | null;
      avatarUrl: string | null;
    } | null;
  }) {
    return {
      id: user.id,
      email: user.email,
      isGuest: user.isGuest,
      firstName: user.profile?.firstName ?? null,
      lastName: user.profile?.lastName ?? null,
      phone: user.profile?.phone ?? null,
      avatarUrl: user.profile?.avatarUrl ?? null,
    };
  }

  private async toOrderTrackingResponse(order: {
    id: string;
    tenantId: string;
    restaurantId: string;
    branchId: string;
    customerId: string;
    deliveryAddressId: string | null;
    deliverymanId: string | null;
    orderType: OrderType;
    paymentStatus: PaymentStatus;
    paymentMethod: string;
    orderTime: Date | null;
    isScheduled: boolean;
    status: OrderStatus;
    assignedAt: Date | null;
    deliveredAt: Date | null;
    paidAt: Date | null;
    cancelledAt: Date | null;
    customerNote: string | null;
    createdAt: Date;
    updatedAt: Date;
    branch: {
      id: string;
      name: string;
      logoUrl: string | null;
      coverImage: string | null;
    };
    deliveryAddress: {
      id: string;
      street: string;
      area: string | null;
      postalCode: string | null;
      city: string;
      state: string;
      country: string;
      lat: Prisma.Decimal | null;
      lng: Prisma.Decimal | null;
    } | null;
    deliveryman: {
      id: string;
      firstName: string;
      lastName: string;
      phone: string;
      status: string;
      vehicleType: string | null;
      vehicleNumber: string | null;
      currentLat: Prisma.Decimal | null;
      currentLng: Prisma.Decimal | null;
      locationUpdatedAt: Date | null;
    } | null;
  }) {
    const branchAddress = await this.ordersDataRepository.findAddress({
      where: {
        refType: AddressRefType.BRANCH,
        referenceId: order.branchId,
        deletedAt: null,
        isActive: true,
      },
      select: {
        id: true,
        street: true,
        area: true,
        postalCode: true,
        city: true,
        state: true,
        country: true,
        lat: true,
        lng: true,
      },
      orderBy: {
        updatedAt: 'desc',
      },
    });

    const stages = this.getTrackingStages(order.orderType);
    const activeStageIndex = stages.findIndex(
      (stage) => stage === order.status,
    );
    const resolvedStageIndex = activeStageIndex >= 0 ? activeStageIndex : 0;
    const progressPercent = Math.round(
      ((resolvedStageIndex + 1) / stages.length) * 100,
    );

    return {
      id: order.id,
      tenantId: order.tenantId,
      restaurantId: order.restaurantId,
      branchId: order.branchId,
      customerId: order.customerId,
      deliveryAddressId: order.deliveryAddressId,
      deliverymanId: order.deliverymanId,
      orderType: order.orderType,
      paymentMethod: order.paymentMethod,
      paymentStatus: order.paymentStatus,
      orderTime: order.orderTime,
      isScheduled: order.isScheduled,
      status: order.status,
      customerNote: order.customerNote,
      createdAt: order.createdAt,
      updatedAt: order.updatedAt,
      assignedAt: order.assignedAt,
      deliveredAt: order.deliveredAt,
      paidAt: order.paidAt,
      cancelledAt: order.cancelledAt,
      supportsRealtime: true,
      trackingMode:
        order.orderType === OrderType.DELIVERY
          ? 'STATUS_AND_LOCATION'
          : 'STATUS_ONLY',
      currentStage: order.status,
      progressPercent,
      branch: {
        ...order.branch,
        address: branchAddress
          ? this.toBranchAddressResponse(branchAddress)
          : null,
      },
      deliveryAddress: order.deliveryAddress
        ? this.toCustomerAddressResponse(order.deliveryAddress)
        : null,
      deliveryman: order.deliveryman
        ? {
            ...order.deliveryman,
            currentLat:
              order.deliveryman.currentLat !== null
                ? Number(order.deliveryman.currentLat)
                : null,
            currentLng:
              order.deliveryman.currentLng !== null
                ? Number(order.deliveryman.currentLng)
                : null,
            locationUpdatedAt: order.deliveryman.locationUpdatedAt,
          }
        : null,
      timeline: stages.map((stage, index) => ({
        status: stage,
        label: this.toTrackingLabel(stage),
        completed: index < resolvedStageIndex,
        active: stage === order.status,
        pending: index > resolvedStageIndex,
        at: this.resolveTrackingStageTimestamp(stage, order),
      })),
    };
  }

  private getTrackingStages(orderType: OrderType): OrderStatus[] {
    if (orderType === OrderType.TAKEAWAY) {
      return [
        OrderStatus.PLACED,
        OrderStatus.CONFIRMED,
        OrderStatus.PREPARING,
        OrderStatus.READY_FOR_PICKUP,
        OrderStatus.PICKED_UP,
      ];
    }

    if (orderType === OrderType.DINE_IN) {
      return [
        OrderStatus.PLACED,
        OrderStatus.CONFIRMED,
        OrderStatus.PREPARING,
        OrderStatus.READY_TO_SERVE,
        OrderStatus.SERVED,
      ];
    }

    return [
      OrderStatus.PLACED,
      OrderStatus.CONFIRMED,
      OrderStatus.PREPARING,
      OrderStatus.OUT_FOR_DELIVERY,
      OrderStatus.DELIVERED,
    ];
  }

  private toTrackingLabel(status: OrderStatus): string {
    const labels: Record<OrderStatus, string> = {
      PAYMENT_PENDING: 'Payment pending',
      PLACED: 'Order placed',
      CONFIRMED: 'Order confirmed',
      PREPARING: 'Preparing order',
      READY_FOR_PICKUP: 'Ready for pickup',
      PICKED_UP: 'Picked up',
      READY_TO_SERVE: 'Ready to serve',
      SERVED: 'Served',
      OUT_FOR_DELIVERY: 'Out for delivery',
      DELIVERED: 'Delivered',
      CANCELLED: 'Cancelled',
      REJECTED: 'Rejected',
    };

    return labels[status];
  }

  private resolveTrackingStageTimestamp(
    stage: OrderStatus,
    order: {
      status: OrderStatus;
      createdAt: Date;
      updatedAt: Date;
      assignedAt: Date | null;
      deliveredAt: Date | null;
      cancelledAt: Date | null;
    },
  ) {
    if (stage === OrderStatus.PLACED) {
      return order.createdAt;
    }

    if (stage === OrderStatus.OUT_FOR_DELIVERY) {
      return order.assignedAt;
    }

    if (
      stage === OrderStatus.DELIVERED ||
      stage === OrderStatus.PICKED_UP ||
      stage === OrderStatus.SERVED
    ) {
      return order.deliveredAt;
    }

    return stage === order.status ? order.updatedAt : null;
  }

  private async resolveRestaurantId(
    user: AuthUserContext,
    requestedRestaurantId?: string,
  ): Promise<string | undefined> {
    if (
      user.role === UserRoleEnum.SUPER_ADMIN ||
      this.isSuperAdminPanelStaff(user)
    ) {
      return requestedRestaurantId;
    }

    if (user.role === UserRoleEnum.BUSINESS_ADMIN) {
      if (!user.tid) {
        throw new ForbiddenException('Tenant context is required');
      }

      if (requestedRestaurantId) {
        await this.assertRestaurantInTenant(user.tid, requestedRestaurantId);
      }

      return requestedRestaurantId;
    }

    if (this.isStaffActor(user)) {
      return this.resolveStaffRestaurantId(user, requestedRestaurantId);
    }

    if (!user.rid) {
      throw new ForbiddenException('Restaurant context is required');
    }

    if (requestedRestaurantId && requestedRestaurantId !== user.rid) {
      throw new ForbiddenException(
        'You cannot access resources outside your restaurant',
      );
    }

    return user.rid;
  }

  private resolveStaffRestaurantId(
    user: AuthUserContext,
    requestedRestaurantId?: string,
  ): string | undefined {
    if (user.restaurantAccess?.allRestaurants) {
      return requestedRestaurantId ?? user.rid;
    }

    const allowedRestaurantIds = user.restaurantAccess?.restaurantIds ?? [];
    const fallbackRestaurantId = user.rid ?? allowedRestaurantIds[0];
    const restaurantId = requestedRestaurantId ?? fallbackRestaurantId;

    if (!restaurantId) {
      throw new ForbiddenException('Restaurant context is required');
    }

    if (
      !allowedRestaurantIds.includes(restaurantId) &&
      user.rid !== restaurantId
    ) {
      throw new ForbiddenException(
        'You cannot access resources outside your assigned restaurants',
      );
    }

    return restaurantId;
  }

  private isStaffActor(user: AuthUserContext): boolean {
    return user.actorType === 'STAFF' || user.role === UserRoleEnum.STAFF;
  }

  private isSuperAdminPanelStaff(user: AuthUserContext): boolean {
    return this.isStaffActor(user) && user.panelType === 'SUPER_ADMIN';
  }

  private async resolveQuoteCustomer(
    user: AuthUserContext,
    branch: QuoteBranchContext,
    requestedCustomerId?: string,
  ): Promise<QuoteCustomerContext> {
    if (user.role === UserRoleEnum.CUSTOMER) {
      if (requestedCustomerId && requestedCustomerId !== user.uid) {
        throw new BadRequestException(
          'Customers can only place orders for themselves',
        );
      }

      return { customerId: user.uid, isGuest: user.isGuest === true };
    }

    if (!requestedCustomerId) {
      throw new BadRequestException(
        'customerId is required when placing an order on behalf of a customer',
      );
    }

    const customer = await this.ordersDataRepository.findUser({
      where: {
        id: requestedCustomerId,
        tenantId: branch.tenantId,
        restaurantId: branch.restaurantId,
        role: 'CUSTOMER',
        deletedAt: null,
        isActive: true,
      },
      select: {
        id: true,
        isGuest: true,
      },
    });

    if (!customer) {
      throw new BadRequestException('Customer not found for this restaurant');
    }

    return { customerId: customer.id, isGuest: customer.isGuest };
  }

  private assertGuestCheckoutAddressRules(
    customer: QuoteCustomerContext,
    dto: QuoteOrderDto,
  ) {
    if (!dto.guestDeliveryAddress) {
      return;
    }

    if (!customer.isGuest) {
      throw new BadRequestException(
        'guestDeliveryAddress can only be used by guest customers',
      );
    }

    if (dto.deliveryAddressId) {
      throw new BadRequestException(
        'Use either deliveryAddressId or guestDeliveryAddress, not both',
      );
    }
  }

  private assertGuestContactForOrder(
    user: AuthUserContext,
    customer: QuoteCustomerContext,
    guestContact?: GuestOrderContactDto,
    orderType?: OrderTypeEnum,
  ) {
    if (!customer.isGuest) {
      if (guestContact) {
        throw new BadRequestException(
          'guestContact can only be used by guest customers',
        );
      }

      return;
    }

    const isInternalWalkIn =
      orderType !== OrderTypeEnum.DELIVERY &&
      (user.role === UserRoleEnum.SUPER_ADMIN ||
        user.role === UserRoleEnum.BUSINESS_ADMIN ||
        user.role === UserRoleEnum.BRANCH_ADMIN ||
        user.role === UserRoleEnum.STAFF);

    if (!guestContact && isInternalWalkIn) {
      return;
    }

    if (!guestContact) {
      throw new BadRequestException({
        message: 'Guest contact details are required to place this order.',
        error: 'GUEST_CONTACT_REQUIRED',
      });
    }

    if (guestContact.privacyPolicyAccepted !== true) {
      throw new BadRequestException({
        message: 'Please accept the privacy policy before placing this order.',
        error: 'GUEST_PRIVACY_ACCEPTANCE_REQUIRED',
      });
    }

    if (!isInternalWalkIn && !guestContact.email?.trim()) {
      throw new BadRequestException({
        message: 'An email address is required to place this guest order.',
        error: 'GUEST_EMAIL_REQUIRED',
      });
    }

    if (!isInternalWalkIn && !guestContact.phone?.trim()) {
      throw new BadRequestException({
        message: 'A phone number is required to place this guest order.',
        error: 'GUEST_PHONE_REQUIRED',
      });
    }
  }

  private async createGuestDeliveryAddress(
    tx: PrismaTx,
    tenantId: string,
    customerId: string,
    dto: GuestOrderDeliveryAddressDto,
  ) {
    return this.ordersDataRepository.createAddress(tx, {
      data: {
        tenantId,
        referenceId: customerId,
        refType: AddressRefType.USER,
        street: dto.street,
        area: dto.houseNumber ?? dto.area,
        postalCode: dto.postalCode,
        city: dto.city,
        state: dto.state,
        country: dto.country,
        lat: dto.lat,
        lng: dto.lng,
      },
      select: {
        id: true,
      },
    });
  }

  private async updateGuestContact(
    tx: PrismaTx,
    customerId: string,
    dto: GuestOrderContactDto,
    restaurantId: string,
  ) {
    const existingProfile = await this.ordersDataRepository.findProfile(tx, {
      where: { userId: customerId },
      select: { metadata: true },
    });
    const metadata = this.toGuestContactMetadata(
      existingProfile?.metadata,
      dto,
      restaurantId,
    );

    await this.ordersDataRepository.upsertProfile(tx, {
      where: { userId: customerId },
      update: {
        firstName: dto.firstName?.trim() || 'Guest',
        lastName: this.normalizeGuestLastName(dto.lastName),
        phone: dto.phone ?? null,
        metadata,
      },
      create: {
        userId: customerId,
        firstName: dto.firstName?.trim() || 'Guest',
        lastName: this.normalizeGuestLastName(dto.lastName),
        phone: dto.phone ?? null,
        metadata,
      },
    });
  }

  private toGuestContactMetadata(
    existingMetadata: Prisma.JsonValue | null | undefined,
    dto: GuestOrderContactDto,
    restaurantId: string,
  ): Prisma.InputJsonValue {
    const metadata =
      existingMetadata &&
      typeof existingMetadata === 'object' &&
      !Array.isArray(existingMetadata)
        ? ({ ...existingMetadata } as Prisma.JsonObject)
        : {};

    return {
      ...metadata,
      guestContact: {
        ...(dto.email ? { email: dto.email.trim().toLowerCase() } : {}),
        ...(dto.phone ? { phone: dto.phone } : {}),
        privacyPolicyAccepted: true,
        privacyPolicyAcceptedAt: new Date().toISOString(),
        privacyPolicyLink: this.buildPrivacyPolicyLink(restaurantId),
      },
    };
  }

  private normalizeGuestLastName(lastName?: string) {
    const normalized = lastName?.trim() ?? '';
    return normalized.toLowerCase() === 'customer' ? '' : normalized;
  }

  private buildPrivacyPolicyLink(restaurantId: string) {
    return `/api/v1/public-content/privacy-policy?restaurantId=${encodeURIComponent(
      restaurantId,
    )}`;
  }

  private resolveBatchOrderAccessScope(
    user: AuthUserContext,
  ): BatchOrderAccessScope {
    if (
      user.role === UserRoleEnum.SUPER_ADMIN ||
      this.isSuperAdminPanelStaff(user)
    ) {
      return {};
    }

    if (!user.tid) {
      throw new ForbiddenException('Tenant context is required');
    }

    if (user.role === UserRoleEnum.BUSINESS_ADMIN) {
      return { tenantId: user.tid };
    }

    if (user.role === UserRoleEnum.BRANCH_ADMIN) {
      if (!user.rid || !user.bid) {
        throw new ForbiddenException(
          'Restaurant and branch context are required',
        );
      }
      return {
        tenantId: user.tid,
        restaurantIds: [user.rid],
        branchIds: [user.bid],
      };
    }

    if (this.isStaffActor(user)) {
      const allRestaurants =
        user.restaurantAccess?.allRestaurants === true ||
        user.restaurantAccess?.hasAllRestaurantsAccess === true;
      const restaurantIds = Array.from(
        new Set([
          ...(user.restaurantAccess?.restaurantIds ?? []),
          ...(user.rid ? [user.rid] : []),
        ]),
      );
      const branchIds = Array.from(
        new Set([
          ...(user.restaurantAccess?.branchIds ?? []),
          ...(user.bid ? [user.bid] : []),
        ]),
      );

      if (
        (!allRestaurants && restaurantIds.length === 0) ||
        branchIds.length === 0
      ) {
        throw new ForbiddenException(
          'Assigned restaurant and branch context are required',
        );
      }

      return {
        tenantId: user.tid,
        restaurantIds: allRestaurants ? undefined : restaurantIds,
        branchIds,
      };
    }

    throw new ForbiddenException('Order acceptance access is required');
  }

  private async ensureBranchAccess(
    user: AuthUserContext,
    restaurantId: string,
    branchId: string,
  ) {
    if (
      user.role === UserRoleEnum.SUPER_ADMIN ||
      this.isSuperAdminPanelStaff(user)
    ) {
      return;
    }

    if (this.isStaffActor(user)) {
      const allRestaurants =
        user.restaurantAccess?.allRestaurants === true ||
        user.restaurantAccess?.hasAllRestaurantsAccess === true;
      const allowedRestaurantIds = user.restaurantAccess?.restaurantIds ?? [];
      const allowedBranchIds = user.restaurantAccess?.branchIds ?? [];

      if (
        !allRestaurants &&
        user.rid !== restaurantId &&
        !allowedRestaurantIds.includes(restaurantId)
      ) {
        throw new ForbiddenException(
          'You cannot access resources outside your assigned restaurants',
        );
      }

      if (
        allowedBranchIds.length > 0 &&
        user.bid !== branchId &&
        !allowedBranchIds.includes(branchId)
      ) {
        throw new ForbiddenException(
          'You cannot access resources outside your assigned branches',
        );
      }

      return;
    }

    if (user.role === UserRoleEnum.BUSINESS_ADMIN) {
      if (!user.tid) {
        throw new ForbiddenException('Tenant context is required');
      }

      await this.assertRestaurantInTenant(user.tid, restaurantId);
    } else if (user.rid !== restaurantId) {
      throw new ForbiddenException(
        'You cannot access resources outside your restaurant',
      );
    }

    if (
      user.role === UserRoleEnum.BRANCH_ADMIN &&
      user.bid &&
      user.bid !== branchId
    ) {
      throw new ForbiddenException(
        'You cannot access resources outside your branch',
      );
    }
  }

  private async assignDeliverymanToOrder(
    order: {
      id: string;
      orderType: OrderType;
      status: OrderStatus;
      restaurantId: string;
      branchId: string;
      deliverymanId?: string | null;
    },
    deliverymanId: string,
    deliverymanBranchId: string,
    deliverymanRestaurantId: string,
  ) {
    if (order.orderType !== OrderType.DELIVERY) {
      throw new BadRequestException('Only delivery orders can be assigned');
    }

    const blockedStatuses: OrderStatus[] = [
      OrderStatus.CANCELLED,
      OrderStatus.REJECTED,
      OrderStatus.DELIVERED,
      OrderStatus.PICKED_UP,
      OrderStatus.SERVED,
    ];

    if (blockedStatuses.includes(order.status)) {
      throw new BadRequestException(
        'Order cannot receive a deliveryman in current state',
      );
    }

    if (order.restaurantId !== deliverymanRestaurantId) {
      throw new ForbiddenException('Cross-restaurant assignment denied');
    }

    if (order.branchId !== deliverymanBranchId) {
      throw new BadRequestException(
        'Deliveryman branch does not match order branch',
      );
    }

    if (order.deliverymanId && order.deliverymanId !== deliverymanId) {
      throw new BadRequestException(
        'Order is already assigned to another deliveryman',
      );
    }

    const data = await this.ordersRepository.assignDeliveryman(
      order.id,
      deliverymanId,
    );

    await this.notificationsService.notifyOrderStatusChanged(data.id);
    await this.chatService.ensureDeliveryThreadForOrder(data.id, deliverymanId);
    await this.emitTrackingUpdate(data.id);

    return this.toOrderMutationResponse(data);
  }

  private async assertOrderAccess(
    user: AuthUserContext,
    restaurantId: string,
    customerId: string,
    branchId?: string,
    adminOnly = false,
  ) {
    if (
      user.role === UserRoleEnum.SUPER_ADMIN ||
      this.isSuperAdminPanelStaff(user)
    ) {
      return;
    }

    if (user.role === UserRoleEnum.CUSTOMER) {
      if (adminOnly) {
        throw new ForbiddenException('Customers cannot perform this action');
      }

      if (user.uid !== customerId) {
        throw new ForbiddenException('Cross-customer access denied');
      }

      return;
    }

    if (user.role === UserRoleEnum.BUSINESS_ADMIN) {
      if (!user.tid) {
        throw new ForbiddenException('Tenant context is required');
      }

      await this.assertRestaurantInTenant(user.tid, restaurantId);
      return;
    }

    if (this.isStaffActor(user)) {
      if (!branchId) {
        throw new ForbiddenException('Branch context is required');
      }

      await this.ensureBranchAccess(user, restaurantId, branchId);
      return;
    }

    if (user.rid !== restaurantId) {
      throw new ForbiddenException(
        'You cannot access resources outside your restaurant',
      );
    }
  }

  private assertDeliverymanOrderAccess(
    user: AuthUserContext,
    deliverymanId: string | null,
  ) {
    if (!deliverymanId || deliverymanId !== user.uid) {
      throw new ForbiddenException('Cross-deliveryman access denied');
    }
  }

  private async assertTrackingAccess(
    user: AuthUserContext,
    order: {
      restaurantId: string;
      branchId: string;
      customerId: string;
      deliverymanId: string | null;
    },
  ) {
    if (user.role === 'DELIVERYMAN') {
      this.assertDeliverymanOrderAccess(user, order.deliverymanId);
      return;
    }

    await this.assertOrderAccess(
      user,
      order.restaurantId,
      order.customerId,
      order.branchId,
    );
  }

  private async emitTrackingUpdate(orderId: string) {
    try {
      const snapshot = await this.getTrackingSnapshotForRealtime(orderId);
      this.orderTrackingRealtimeService.emitTrackingUpdate(snapshot);
    } catch {
      return;
    }
  }

  private async assertRestaurantInTenant(
    tenantId: string,
    restaurantId: string,
  ) {
    const restaurant = await this.ordersDataRepository.findRestaurant({
      where: { id: restaurantId, tenantId, deletedAt: null },
      select: { id: true },
    });

    if (!restaurant) {
      throw new ForbiddenException(
        'You cannot access resources outside your tenant restaurants',
      );
    }
  }

  private isCompletedOrder(orderType: OrderType, status: OrderStatus) {
    if (orderType === OrderType.DELIVERY) {
      return status === OrderStatus.DELIVERED;
    }

    if (orderType === OrderType.TAKEAWAY) {
      return status === OrderStatus.PICKED_UP;
    }

    return status === OrderStatus.SERVED;
  }

  private isValidStatusTransition(
    orderType: OrderType,
    current: OrderStatus,
    next: OrderStatus,
  ): boolean {
    const baseTransitions: Record<OrderStatus, OrderStatus[]> = {
      PAYMENT_PENDING: [OrderStatus.CANCELLED],
      PLACED: [
        OrderStatus.CONFIRMED,
        OrderStatus.CANCELLED,
        OrderStatus.REJECTED,
      ],
      CONFIRMED: [
        OrderStatus.PREPARING,
        OrderStatus.CANCELLED,
        OrderStatus.REJECTED,
      ],
      PREPARING: this.getPreparingTransitions(orderType),
      READY_FOR_PICKUP: [OrderStatus.PICKED_UP, OrderStatus.CANCELLED],
      PICKED_UP: [],
      READY_TO_SERVE: [OrderStatus.SERVED, OrderStatus.CANCELLED],
      SERVED: [],
      OUT_FOR_DELIVERY: [OrderStatus.DELIVERED, OrderStatus.CANCELLED],
      DELIVERED: [],
      CANCELLED: [],
      REJECTED: [],
    };

    return (baseTransitions[current] ?? []).includes(next);
  }

  private isExternalDeliveryDispatch(
    order: { orderType: OrderType; status: OrderStatus },
    dto: UpdateOrderStatusDto,
  ): boolean {
    if (dto.deliveryFulfillmentMode !== 'EXTERNAL') {
      return false;
    }

    return (
      order.orderType === OrderType.DELIVERY &&
      dto.status === OrderStatus.OUT_FOR_DELIVERY &&
      (order.status === OrderStatus.CONFIRMED ||
        order.status === OrderStatus.PREPARING)
    );
  }

  private isValidDeliverymanStatusTransition(
    order: { orderType: OrderType; status: OrderStatus },
    next: OrderStatus,
  ): boolean {
    return (
      order.orderType === OrderType.DELIVERY &&
      order.status === OrderStatus.OUT_FOR_DELIVERY &&
      next === OrderStatus.DELIVERED
    );
  }

  private resolveAcceptedOrderTime(
    order: { status: OrderStatus },
    dto: UpdateOrderStatusDto,
  ) {
    const isAcceptance =
      order.status === OrderStatus.PLACED &&
      dto.status === OrderStatus.CONFIRMED;

    if (!isAcceptance) {
      if (dto.orderTime) {
        throw new BadRequestException(
          'orderTime can only be set when accepting an order',
        );
      }

      return undefined;
    }

    if (!dto.orderTime) {
      throw new BadRequestException(
        'orderTime is required when accepting an order',
      );
    }

    this.assertValidOrderTime(dto.orderTime);
    return new Date(dto.orderTime);
  }

  private assertDeliveryOtpForCompletion(
    order: {
      orderType: OrderType;
      status: OrderStatus;
      deliveryOtp?: string | null;
    },
    dto: UpdateOrderStatusDto,
  ) {
    if (
      order.orderType !== OrderType.DELIVERY ||
      order.status !== OrderStatus.OUT_FOR_DELIVERY ||
      dto.status !== OrderStatus.DELIVERED
    ) {
      return;
    }

    const expectedOtp = order.deliveryOtp?.trim();
    if (!expectedOtp) {
      throw new BadRequestException(
        'Delivery OTP is not configured for this order',
      );
    }

    const providedOtp = dto.deliveryOtp?.trim();
    if (!providedOtp) {
      throw new BadRequestException(
        'deliveryOtp is required to complete delivery',
      );
    }

    if (providedOtp !== expectedOtp) {
      throw new BadRequestException('Invalid delivery OTP');
    }
  }

  private getPreparingTransitions(orderType: OrderType): OrderStatus[] {
    if (orderType === OrderType.TAKEAWAY) {
      return [OrderStatus.READY_FOR_PICKUP, OrderStatus.CANCELLED];
    }

    if (orderType === OrderType.DINE_IN) {
      return [OrderStatus.READY_TO_SERVE, OrderStatus.CANCELLED];
    }

    return [OrderStatus.OUT_FOR_DELIVERY, OrderStatus.CANCELLED];
  }

  private async resolveActiveGlobalPaymentMethods(): Promise<
    PaymentMethod[] | null
  > {
    if (
      !this.globalSettingsService ||
      typeof this.globalSettingsService.getEffectiveCheckoutPaymentMethods !==
        'function'
    ) {
      return null;
    }

    return this.globalSettingsService.getEffectiveCheckoutPaymentMethods();
  }

  private resolveItemVariations(item: {
    id: string;
    branchVariationOverrides?: Array<{
      variationId: string;
      priceOverride: Prisma.Decimal;
    }>;
    branchVariationAvailabilityOverrides?: Array<{
      variationId: string;
      isAvailable: boolean;
    }>;
    variationPriceOverrides?: Array<{
      menuItemId: string;
      price: Prisma.Decimal;
      pickupPrice?: Prisma.Decimal | null;
      displayText?: string | null;
      variation: {
        id: string;
        name: string;
        price: Prisma.Decimal;
        modifierPriceOverrides?: Array<{
          modifierId: string;
          priceDelta: Prisma.Decimal;
        }>;
        itemPriceOverrides?: Array<{
          menuItemId: string;
          price: Prisma.Decimal;
          pickupPrice?: Prisma.Decimal | null;
          displayText?: string | null;
        }>;
      };
    }>;
    category: Parameters<OrdersService['resolveCategoryVariations']>[0];
  }) {
    const variations = item.variationPriceOverrides?.length
      ? item.variationPriceOverrides.map((override) => ({
          ...override.variation,
          price: override.price,
          pickupPrice: override.pickupPrice ?? null,
          displayText: override.displayText ?? null,
          itemPriceOverrides: [
            { ...override, menuItemId: override.menuItemId },
          ],
        }))
      : this.resolveCategoryVariations(item.category);
    const branchPrices = new Map(
      (item.branchVariationOverrides ?? []).map((override) => [
        override.variationId,
        override.priceOverride,
      ]),
    );
    const branchAvailability = new Map(
      (item.branchVariationAvailabilityOverrides ?? []).map((override) => [
        override.variationId,
        override.isAvailable,
      ]),
    );
    return variations.flatMap((variation) => {
      const availability = branchAvailability.get(variation.id);
      const branchPrice = branchPrices.get(variation.id);
      if (availability === false) {
        return [];
      }
      return [
        {
          ...variation,
          price: branchPrice ?? variation.price,
          itemPriceOverrides: branchPrice
            ? [
                {
                  menuItemId: item.id,
                  price: branchPrice,
                  pickupPrice: null,
                  displayText: null,
                },
              ]
            : variation.itemPriceOverrides,
        },
      ];
    });
  }

  private resolveCategoryVariations(category: {
    variations?: Array<{
      id: string;
      name: string;
      price: Prisma.Decimal;
      modifierPriceOverrides?: Array<{
        modifierId: string;
        priceDelta: Prisma.Decimal;
      }>;
      itemPriceOverrides?: Array<{
        menuItemId: string;
        price: Prisma.Decimal;
        pickupPrice?: Prisma.Decimal | null;
        displayText?: string | null;
      }>;
    }>;
    variationLinks?: Array<{
      sortOrder: number;
      isDefault: boolean;
      isActive: boolean;
      variation: {
        id: string;
        name: string;
        price: Prisma.Decimal;
        modifierPriceOverrides?: Array<{
          modifierId: string;
          priceDelta: Prisma.Decimal;
        }>;
        itemPriceOverrides?: Array<{
          menuItemId: string;
          price: Prisma.Decimal;
          pickupPrice?: Prisma.Decimal | null;
          displayText?: string | null;
        }>;
      };
    }>;
  }) {
    return category.variationLinks?.length
      ? category.variationLinks.map((link) => ({
          ...link.variation,
          sortOrder: link.sortOrder,
          isDefault: link.isDefault,
          isActive: link.isActive,
        }))
      : (category.variations ?? []);
  }

  private resolveVariationPrice(
    variations: {
      id: string;
      price: Prisma.Decimal;
      name: string;
      modifierPriceOverrides?: {
        modifierId: string;
        priceDelta: Prisma.Decimal;
      }[];
      itemPriceOverrides?: Array<{
        menuItemId: string;
        price: Prisma.Decimal;
        pickupPrice?: Prisma.Decimal | null;
        displayText?: string | null;
      }>;
    }[],
    variationId: string,
    basePrice: Prisma.Decimal,
    menuItemId?: string,
    orderType?: OrderTypeEnum | OrderType,
  ) {
    const variation = variations.find((item) => item.id === variationId);

    if (!variation) {
      throw new BadRequestException('Variation not found');
    }

    const override = variation.itemPriceOverrides?.find(
      (item) => item.menuItemId === menuItemId,
    );

    if (orderType === OrderTypeEnum.TAKEAWAY && override?.pickupPrice) {
      return override.pickupPrice;
    }

    return override?.price ?? variation.price ?? basePrice;
  }

  private variationHasPickupPrice(
    variation: {
      itemPriceOverrides?: Array<{
        menuItemId: string;
        pickupPrice?: Prisma.Decimal | null;
      }>;
    },
    menuItemId: string,
    orderType: OrderTypeEnum | OrderType,
  ) {
    return (
      orderType === OrderTypeEnum.TAKEAWAY &&
      !!variation.itemPriceOverrides?.find(
        (itemOverride) =>
          itemOverride.menuItemId === menuItemId && !!itemOverride.pickupPrice,
      )
    );
  }

  private findModifier(
    item: OrderModifierSource,
    modifierId: string,
    menuItemId?: string,
    variationId?: string,
  ) {
    const variationModifier = item.variations
      ?.find((variation) => variation.id === variationId)
      ?.modifierPriceOverrides?.find(
        (override) => override.modifierId === modifierId,
      );

    if (variationModifier) {
      return this.resolveModifierPricing(
        {
          ...variationModifier.modifier,
          variationPriceOverrides: [
            ...(variationModifier.modifier.variationPriceOverrides ?? []),
            {
              menuItemId: item.id,
              variationId: variationId as string,
              priceDelta: variationModifier.priceDelta,
            },
          ],
        },
        menuItemId,
        variationId,
      );
    }

    for (const link of this.getAvailableModifierLinks(item)) {
      const found = link.modifierGroup.modifierLinks.find(
        (modifierLink) => modifierLink.modifier.id === modifierId,
      )?.modifier;

      if (found) {
        return this.resolveModifierPricing(found, menuItemId, variationId);
      }
    }

    const directModifier = item.modifierPriceOverrides?.find(
      (override) => override.modifier.id === modifierId,
    );

    if (directModifier) {
      return this.resolveModifierPricing(
        {
          ...directModifier.modifier,
          itemPriceOverrides: [
            ...(directModifier.modifier.itemPriceOverrides ?? []),
            { menuItemId: item.id, priceDelta: directModifier.priceDelta },
          ],
        },
        menuItemId,
        variationId,
      );
    }

    return undefined;
  }

  private resolveModifierPricing(
    modifier: OrderDirectModifierOverride['modifier'],
    menuItemId?: string,
    variationId?: string,
  ) {
    const variationOverride = modifier.variationPriceOverrides?.find(
      (item) =>
        item.menuItemId === menuItemId && item.variationId === variationId,
    );
    const legacyVariationOverride = modifier.variationPriceOverrides?.find(
      (item) => item.menuItemId === null && item.variationId === variationId,
    );
    const override = modifier.itemPriceOverrides?.find(
      (item) => item.menuItemId === menuItemId,
    );

    return {
      ...modifier,
      priceDelta:
        variationOverride?.priceDelta ??
        legacyVariationOverride?.priceDelta ??
        override?.priceDelta ??
        modifier.priceDelta,
    };
  }

  private getAvailableModifierLinks(item: OrderModifierSource) {
    return [...(item.category?.modifierLinks ?? []), ...item.modifierLinks];
  }

  private assertModifierSelectionLimits(
    menuItem: OrderModifierSource,
    modifiers: OrderItemModifierDto[],
    modifierSelections: OrderItemModifierSelectionDto[] = [],
  ) {
    if (
      this.getAvailableModifierLinks(menuItem).length &&
      modifierSelections.length
    ) {
      this.assertGroupedModifierSelectionLimits(menuItem, modifierSelections);
      return;
    }

    if (menuItem.modifierPriceOverrides?.length) {
      const selectedModifierIds = new Set(
        modifiers
          .filter((modifier) => (modifier.quantity ?? 1) > 0)
          .map((modifier) => modifier.modifierId),
      );
      const missingRequiredModifiers = menuItem.modifierPriceOverrides.filter(
        (override) =>
          (override.isRequired ?? false) &&
          !selectedModifierIds.has(override.modifierId ?? override.modifier.id),
      );

      if (missingRequiredModifiers.length) {
        throw new BadRequestException(
          `${menuItem.name ?? 'Menu item'} requires modifier selection(s): ${missingRequiredModifiers
            .map((override) => override.modifier.name)
            .join(', ')}`,
        );
      }

      return;
    }

    const totalSelected = modifiers.reduce(
      (sum, modifier) => sum + (modifier.quantity ?? 1),
      0,
    );
    const isRequired = menuItem.isRequired ?? false;
    const minSelect = isRequired ? (menuItem.minSelect ?? 1) : 0;
    const maxSelect = isRequired ? (menuItem.maxSelect ?? null) : 1;

    if (isRequired && totalSelected < minSelect) {
      throw new BadRequestException(
        `${menuItem.name ?? 'Menu item'} requires at least ${minSelect} modifier selection(s)`,
      );
    }

    if (maxSelect !== null && totalSelected > maxSelect) {
      throw new BadRequestException(
        `${menuItem.name ?? 'Menu item'} allows at most ${maxSelect} modifier selection(s)`,
      );
    }
  }

  private async isReadyMadeDealItem(
    restaurantId: string,
    branchId: string,
    dealId: string,
    menuItemId: string,
  ) {
    return this.couponsService.isActiveFixedPriceDealItem(
      restaurantId,
      branchId,
      dealId,
      menuItemId,
    );
  }

  private resolveOptionalString(value?: string | null) {
    const normalized = value?.trim();
    return normalized ? normalized : undefined;
  }

  private assertNoDealCustomizations(
    item: {
      variationId?: string;
      modifiers?: OrderItemModifierDto[];
      modifierSelections?: Array<{ modifiers?: OrderItemModifierDto[] }>;
      sections?: unknown[];
    },
    itemName?: string,
    options: { allowModifiers?: boolean; allowVariation?: boolean } = {},
  ) {
    const hasBlockedModifiers =
      !options.allowModifiers &&
      (!!item.modifiers?.length ||
        !!item.modifierSelections?.some((selection) =>
          selection.modifiers?.some((modifier) => (modifier.quantity ?? 1) > 0),
        ));

    const hasBlockedVariation = !options.allowVariation && !!item.variationId;

    if (hasBlockedVariation || hasBlockedModifiers || item.sections?.length) {
      throw new BadRequestException(
        `${itemName ?? 'Deal item'} does not support customization selections`,
      );
    }
  }

  private resolveRequestedOrderItemModifiers(item: {
    modifiers?: OrderItemModifierDto[];
    modifierSelections?: Array<{ modifiers?: OrderItemModifierDto[] }>;
  }): OrderItemModifierDto[] {
    return item.modifierSelections?.length
      ? item.modifierSelections.flatMap(
          (selection) => selection.modifiers ?? [],
        )
      : (item.modifiers ?? []);
  }

  private assertGroupedModifierSelectionLimits(
    menuItem: OrderModifierSource,
    modifierSelections: OrderItemModifierSelectionDto[],
  ) {
    const availableLinks = this.getAvailableModifierLinks(menuItem);
    const linksByGroupId = new Map(
      availableLinks.map((link) => [link.modifierGroup.id, link]),
    );
    const selectionsByGroupId = new Map<
      string,
      OrderItemModifierSelectionDto
    >();

    for (const selection of modifierSelections) {
      if (selectionsByGroupId.has(selection.modifierGroupId)) {
        throw new BadRequestException(
          'Modifier selections must contain unique modifierGroupIds',
        );
      }

      const link = linksByGroupId.get(selection.modifierGroupId);
      if (!link) {
        throw new BadRequestException(
          `Modifier group not found for item: ${menuItem.name ?? 'Menu item'}`,
        );
      }

      selectionsByGroupId.set(selection.modifierGroupId, selection);
      const modifierIds = new Set(
        link.modifierGroup.modifierLinks.map(
          (modifierLink) => modifierLink.modifier.id,
        ),
      );
      const selectedIds = selection.modifiers.map(
        (modifier) => modifier.modifierId,
      );

      if (new Set(selectedIds).size !== selectedIds.length) {
        throw new BadRequestException(
          'Modifier group selections must contain unique modifierIds',
        );
      }

      if (selectedIds.some((modifierId) => !modifierIds.has(modifierId))) {
        throw new BadRequestException(
          `Modifier selection contains invalid option for group: ${link.modifierGroup.name}`,
        );
      }

      const totalSelected = selection.modifiers.reduce(
        (sum, modifier) => sum + (modifier.quantity ?? 1),
        0,
      );
      const minSelect = link.minSelect ?? link.modifierGroup.minSelect;
      const maxSelect = link.maxSelect ?? link.modifierGroup.maxSelect;
      const selectionType =
        link.selectionType ?? (maxSelect > 1 ? 'MULTIPLE' : 'SINGLE');

      if (selectionType === 'SINGLE' && totalSelected > 1) {
        throw new BadRequestException(
          `${link.modifierGroup.name} allows only one modifier selection`,
        );
      }

      if (totalSelected < minSelect) {
        throw new BadRequestException(
          `${link.modifierGroup.name} requires at least ${minSelect} modifier selection(s)`,
        );
      }

      if (totalSelected > maxSelect) {
        throw new BadRequestException(
          `${link.modifierGroup.name} allows at most ${maxSelect} modifier selection(s)`,
        );
      }
    }

    for (const link of availableLinks) {
      const minSelect = link.minSelect ?? link.modifierGroup.minSelect;
      if (minSelect < 1 || selectionsByGroupId.has(link.modifierGroup.id)) {
        continue;
      }

      throw new BadRequestException(
        `${link.modifierGroup.name} requires at least ${minSelect} modifier selection(s)`,
      );
    }
  }

  private assertItemQuantityLimits(
    menuItem: OrderModifierSource,
    quantity: number,
  ) {
    const minQuantity = menuItem.minQuantity ?? 1;
    const maxQuantity = menuItem.maxQuantity ?? null;

    if (quantity < minQuantity) {
      throw new BadRequestException(
        `${menuItem.name ?? 'Menu item'} requires at least ${minQuantity} item(s)`,
      );
    }

    if (maxQuantity !== null && quantity > maxQuantity) {
      throw new BadRequestException(
        `${menuItem.name ?? 'Menu item'} allows at most ${maxQuantity} item(s)`,
      );
    }
  }

  private packOrderSelections(
    modifiers?: QuoteLine['snapshotModifiers'],
    sections?: QuoteLine['snapshotSections'],
    dealId?: string,
    dealName?: string,
    dealQuantity?: number,
    dealUnitPrice?: Prisma.Decimal,
    dealTotal?: Prisma.Decimal,
  ) {
    if (!sections?.length && !dealId) {
      return modifiers?.length ? modifiers : [];
    }

    return {
      ...(dealId
        ? {
            dealId,
            dealName: dealName ?? `Deal ${dealId}`,
            ...(dealQuantity && dealUnitPrice && dealTotal
              ? {
                  dealSnapshotVersion: 1,
                  dealQuantity,
                  dealUnitPrice: Number(dealUnitPrice),
                  dealTotal: Number(dealTotal),
                }
              : {}),
          }
        : {}),
      modifiers: modifiers?.length ? modifiers : [],
      ...(sections?.length ? { sections } : {}),
    };
  }

  private readSnapshotDealId(input: Prisma.JsonValue | null) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      return null;
    }

    const dealId = (input as { dealId?: unknown }).dealId;
    return typeof dealId === 'string' && dealId.trim() ? dealId : null;
  }

  private readSnapshotDealName(input: Prisma.JsonValue | null) {
    const dealId = this.readSnapshotDealId(input);
    if (!dealId) {
      return null;
    }
    if (input && typeof input === 'object' && !Array.isArray(input)) {
      const dealName = (input as { dealName?: unknown }).dealName;
      if (typeof dealName === 'string' && dealName.trim()) {
        return dealName.trim();
      }
    }
    return this.legacyDealDisplayName(dealId);
  }

  private readSnapshotDealNumber(
    input: Prisma.JsonValue | null,
    key: 'dealQuantity' | 'dealUnitPrice' | 'dealTotal',
  ) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      return null;
    }
    const value = (input as Record<string, unknown>)[key];
    return typeof value === 'number' && Number.isFinite(value) && value >= 0
      ? value
      : null;
  }

  private readSnapshotDealMetadata(input: Prisma.JsonValue | null) {
    const dealId = this.readSnapshotDealId(input);
    if (!dealId) {
      return { dealId: null };
    }
    return {
      dealId,
      dealName: this.readSnapshotDealName(input),
      dealQuantity: this.readSnapshotDealNumber(input, 'dealQuantity'),
      dealUnitPrice: this.readSnapshotDealNumber(input, 'dealUnitPrice'),
      dealTotal: this.readSnapshotDealNumber(input, 'dealTotal'),
    };
  }

  private legacyDealDisplayName(dealId: string) {
    return `Deal ${dealId}`;
  }

  private buildOrderDisplayItems(items: OrderDisplayItemSource[]) {
    const displayItems: Array<
      | {
          type: 'DEAL';
          dealId: string;
          dealName: string;
          quantity: number | null;
          dealUnitPrice: number | null;
          dealTotal: number | null;
          dealSnapshotComplete: boolean;
          lineTotal: number;
          items: OrderDisplayItemResponse[];
        }
      | ({ type: 'ITEM'; dealId: null } & OrderDisplayItemResponse)
    > = [];
    const dealIndexes = new Map<string, number>();

    for (const item of items) {
      const dealId = this.readSnapshotDealId(item.snapshotModifiers);
      const displayItem = this.toOrderDisplayItem(item);

      if (!dealId) {
        displayItems.push({ type: 'ITEM', dealId: null, ...displayItem });
        continue;
      }

      const existingIndex = dealIndexes.get(dealId);
      if (existingIndex !== undefined) {
        const existing = displayItems[existingIndex];
        if (existing.type === 'DEAL') {
          existing.items.push(displayItem);
          existing.lineTotal = Number(
            (existing.lineTotal + displayItem.lineTotal).toFixed(2),
          );
        }
        continue;
      }

      dealIndexes.set(dealId, displayItems.length);
      displayItems.push({
        type: 'DEAL',
        dealId,
        dealName:
          this.readSnapshotDealName(item.snapshotModifiers) ??
          this.legacyDealDisplayName(dealId),
        quantity: this.readSnapshotDealNumber(
          item.snapshotModifiers,
          'dealQuantity',
        ),
        dealUnitPrice: this.readSnapshotDealNumber(
          item.snapshotModifiers,
          'dealUnitPrice',
        ),
        dealTotal: this.readSnapshotDealNumber(
          item.snapshotModifiers,
          'dealTotal',
        ),
        dealSnapshotComplete:
          this.readSnapshotDealNumber(
            item.snapshotModifiers,
            'dealQuantity',
          ) !== null &&
          this.readSnapshotDealNumber(item.snapshotModifiers, 'dealTotal') !==
            null,
        lineTotal: displayItem.lineTotal,
        items: [displayItem],
      });
    }

    for (const displayItem of displayItems) {
      if (
        displayItem.type === 'DEAL' &&
        displayItem.dealSnapshotComplete &&
        displayItem.dealTotal !== null &&
        Math.abs(displayItem.dealTotal - displayItem.lineTotal) > 0.005
      ) {
        displayItem.dealUnitPrice = null;
        displayItem.dealTotal = null;
        displayItem.dealSnapshotComplete = false;
      }
    }

    return displayItems;
  }

  private toOrderDisplayItem(
    item: OrderDisplayItemSource,
  ): OrderDisplayItemResponse {
    return {
      id: item.id,
      menuItemId: item.menuItemId,
      menuItemName: item.menuItemName,
      imageUrl: item.menuItem?.imageUrl ?? null,
      menuItem: item.menuItem
        ? {
            category: item.menuItem.category ?? null,
          }
        : null,
      variationId: item.variationId,
      variationName: item.variationName,
      quantity: item.quantity,
      unitPrice: Number(item.unitPrice),
      depositAmount: Number(item.depositAmount),
      lineTotal: Number(item.lineTotal),
      note: item.note,
      snapshotModifiers: this.readSnapshotModifiers(item.snapshotModifiers),
      snapshotSections: this.readSnapshotSections(item.snapshotModifiers),
    };
  }

  private readSnapshotModifiers(input: Prisma.JsonValue | null) {
    if (Array.isArray(input)) {
      return input;
    }

    if (!input || typeof input !== 'object') {
      return [];
    }

    return Array.isArray((input as { modifiers?: unknown }).modifiers)
      ? (input as { modifiers: unknown[] }).modifiers
      : [];
  }

  private readSnapshotSections(input: Prisma.JsonValue | null) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      return [];
    }

    return Array.isArray((input as { sections?: unknown }).sections)
      ? (input as { sections: unknown[] }).sections
      : [];
  }

  private supportsSplitPizza(menuItem: { dietaryFlags?: unknown }) {
    return Array.isArray(menuItem.dietaryFlags)
      ? menuItem.dietaryFlags.includes('__SPLIT_PIZZA_ENABLED__')
      : false;
  }

  private readBranchSettings(
    input: unknown,
    scheduleFallbackInput?: unknown,
  ): BranchSettings {
    const fallback: BranchSettings = {
      allowedOrderTypes: [OrderTypeEnum.DELIVERY, OrderTypeEnum.TAKEAWAY],
      allowedPaymentMethods: ['COD', 'CARD_ON_DELIVERY', 'PAYPAL', 'WALLET'],
      deliveryConfig: {
        mode: 'RADIUS',
        radiusKm: 5,
        minOrderAmount: 0,
        deliveryFee: 0,
        isFreeDelivery: false,
        freeDeliveryThreshold: 0,
        zones: [],
        zoneBands: [],
        postalCodeRules: [],
      },
      taxation: {
        taxPercentage: 0,
      },
      serviceCharge: {
        isEnabled: false,
        type: ServiceChargeType.PERCENTAGE,
        value: 0,
      },
      openingHours: [],
      deliveryHours: [],
      temporaryClosure: null,
      holidayOpeningHours: [],
      tableReservationsEnabled: false,
      tableReservationAutoAccept: false,
      tableCount: 0,
    };

    const raw =
      input && typeof input === 'object'
        ? (input as Partial<BranchSettings>)
        : ({} as Partial<BranchSettings>);
    const scheduleFallback = this.readBranchScheduleFallback(
      scheduleFallbackInput,
    );

    return {
      allowedOrderTypes: raw.allowedOrderTypes ?? fallback.allowedOrderTypes,
      allowedPaymentMethods: this.withPlatformPaymentMethods(
        raw.allowedPaymentMethods ?? fallback.allowedPaymentMethods,
      ),
      deliveryConfig: {
        mode: raw.deliveryConfig?.mode ?? fallback.deliveryConfig.mode,
        radiusKm:
          raw.deliveryConfig?.radiusKm ?? fallback.deliveryConfig.radiusKm,
        minOrderAmount:
          raw.deliveryConfig?.minOrderAmount ??
          fallback.deliveryConfig.minOrderAmount,
        deliveryFee:
          raw.deliveryConfig?.deliveryFee ??
          fallback.deliveryConfig.deliveryFee,
        isFreeDelivery:
          raw.deliveryConfig?.isFreeDelivery ??
          fallback.deliveryConfig.isFreeDelivery,
        freeDeliveryThreshold:
          raw.deliveryConfig?.freeDeliveryThreshold ??
          fallback.deliveryConfig.freeDeliveryThreshold,
        zones: raw.deliveryConfig?.zones ?? fallback.deliveryConfig.zones,
        zoneBands:
          raw.deliveryConfig?.zoneBands ?? fallback.deliveryConfig.zoneBands,
        postalCodeRules:
          raw.deliveryConfig?.postalCodeRules ??
          fallback.deliveryConfig.postalCodeRules,
      },
      taxation: {
        taxPercentage:
          raw.taxation?.taxPercentage ?? fallback.taxation.taxPercentage,
      },
      serviceCharge: {
        isEnabled:
          raw.serviceCharge?.isEnabled ?? fallback.serviceCharge.isEnabled,
        type: raw.serviceCharge?.type ?? fallback.serviceCharge.type,
        value: raw.serviceCharge?.value ?? fallback.serviceCharge.value,
      },
      temporaryClosure: raw.temporaryClosure ?? fallback.temporaryClosure,
      holidayOpeningHours: Array.isArray(raw.holidayOpeningHours)
        ? raw.holidayOpeningHours
        : (scheduleFallback.holidayOpeningHours ??
          fallback.holidayOpeningHours),
      openingHours: this.resolveConfiguredScheduleHours(
        raw.openingHours,
        scheduleFallback.openingHours ?? fallback.openingHours,
      ),
      deliveryHours: this.resolveConfiguredScheduleHours(
        raw.deliveryHours,
        this.hasConfiguredScheduleHours(raw.openingHours)
          ? fallback.deliveryHours
          : (scheduleFallback.deliveryHours ?? fallback.deliveryHours),
      ),
      tableReservationsEnabled:
        raw.tableReservationsEnabled ?? fallback.tableReservationsEnabled,
      tableReservationAutoAccept:
        raw.tableReservationAutoAccept ?? fallback.tableReservationAutoAccept,
      tableCount: raw.tableCount ?? fallback.tableCount,
    };
  }

  private readBranchScheduleFallback(input: unknown) {
    if (!input || typeof input !== 'object') {
      return {
        openingHours: undefined,
        deliveryHours: undefined,
        holidayOpeningHours: undefined,
      };
    }

    const raw = input as Partial<BranchSettings>;

    return {
      openingHours: this.hasUsableScheduleHours(raw.openingHours)
        ? raw.openingHours
        : undefined,
      deliveryHours: this.hasUsableScheduleHours(raw.deliveryHours)
        ? raw.deliveryHours
        : undefined,
      holidayOpeningHours:
        Array.isArray(raw.holidayOpeningHours) && raw.holidayOpeningHours.length
          ? raw.holidayOpeningHours
          : undefined,
    };
  }

  private resolveConfiguredScheduleHours(
    primary: BranchDeliveryHour[] | undefined,
    fallback: BranchDeliveryHour[],
  ): BranchDeliveryHour[] {
    return this.hasUsableScheduleHours(primary) ? (primary ?? []) : fallback;
  }

  private hasConfiguredScheduleHours(input: BranchDeliveryHour[] | undefined) {
    return this.hasUsableScheduleHours(input);
  }

  private hasUsableScheduleHours(input: BranchDeliveryHour[] | undefined) {
    return (
      Array.isArray(input) &&
      input.some((item) => !item.isClosed && item.openTime && item.closeTime)
    );
  }

  private async assertDineInTableCapacity(
    tx: PrismaTx,
    orderType: OrderTypeEnum,
    branchId: string,
    orderTime: string | null,
    settings: BranchSettings,
  ) {
    if (orderType !== OrderTypeEnum.DINE_IN) {
      return;
    }

    if (!settings.tableReservationsEnabled && !settings.tableCount) {
      return;
    }

    if (!orderTime) {
      throw new BadRequestException(
        'orderTime is required for table reservations',
      );
    }

    const tableCount = settings.tableCount ?? 0;
    if (tableCount <= 0) {
      throw new BadRequestException(
        'No tables are available for reservations at this branch',
      );
    }

    const activeReservations = await this.ordersDataRepository.countOrders(tx, {
      where: {
        branchId,
        orderType: OrderType.DINE_IN,
        orderTime: new Date(orderTime),
        status: {
          notIn: [
            OrderStatus.CANCELLED,
            OrderStatus.REJECTED,
            OrderStatus.SERVED,
          ],
        },
      },
    });

    if (activeReservations >= tableCount) {
      throw new BadRequestException(
        'No tables are available for the selected time slot',
      );
    }
  }

  private withPlatformPaymentMethods(methods: string[]) {
    return [...new Set([...methods, 'COD', 'PAYPAL'])];
  }

  private async resolvePlatformServiceChargeConfig(
    fallback: BranchSettings['serviceCharge'],
  ): Promise<ServiceChargeSettingsShape> {
    if (this.globalSettingsService) {
      return this.globalSettingsService.getServiceChargeConfig();
    }

    const settings =
      await this.ordersDataRepository.findServiceChargeSettings();
    if (settings === undefined) {
      return fallback;
    }

    if (!settings) {
      return {
        isEnabled: false,
        type: ServiceChargeType.PERCENTAGE,
        value: 0,
      };
    }

    return {
      isEnabled: settings.serviceChargeEnabled,
      type: settings.serviceChargeType,
      value: Number(settings.serviceChargeValue),
    };
  }

  private resolveRestaurantServiceCharge(
    restaurantSettingsInput: unknown,
    legacyBranchFallback: BranchSettings['serviceCharge'],
  ): ServiceChargeSettingsShape {
    const restaurantSettings = this.asRecord(restaurantSettingsInput);
    const serviceCharge = this.asRecord(restaurantSettings.serviceCharge);
    const source = Object.keys(serviceCharge).length
      ? serviceCharge
      : legacyBranchFallback;

    return {
      isEnabled: Boolean(source.isEnabled),
      type:
        source.type === ServiceChargeType.AMOUNT
          ? ServiceChargeType.AMOUNT
          : ServiceChargeType.PERCENTAGE,
      value: this.toFiniteNumber(source.value, 0),
    };
  }

  private resolveRestaurantPaymentProcessingFee(
    restaurantSettingsInput: unknown,
  ) {
    const restaurantSettings = this.asRecord(restaurantSettingsInput);
    const fee = this.asRecord(restaurantSettings.paymentProcessingFee);

    return {
      isEnabled: Boolean(fee.isEnabled),
      type:
        fee.type === ServiceChargeType.AMOUNT
          ? ServiceChargeType.AMOUNT
          : ServiceChargeType.PERCENTAGE,
      value: this.toFiniteNumber(fee.value, 0),
      payer:
        fee.payer === PaymentFeePayer.RESTAURANT
          ? PaymentFeePayer.RESTAURANT
          : PaymentFeePayer.CUSTOMER,
    };
  }

  private resolvePaymentProcessingFee(
    config: {
      isEnabled: boolean;
      type: ServiceChargeType;
      value: number;
      payer: PaymentFeePayer;
    },
    feeBase: Prisma.Decimal,
    paymentMethod: PaymentMethodEnum,
  ) {
    const onlinePayment = [
      PaymentMethodEnum.STRIPE,
      PaymentMethodEnum.PAYPAL,
    ].includes(paymentMethod);
    const value = new Prisma.Decimal(config.value).toDecimalPlaces(2);
    const enabled = config.isEnabled && onlinePayment && value.greaterThan(0);
    const amount = enabled
      ? config.type === ServiceChargeType.PERCENTAGE
        ? Prisma.Decimal.max(feeBase, 0).mul(value).div(100).toDecimalPlaces(2)
        : value
      : new Prisma.Decimal(0);
    const payer = enabled ? config.payer : null;

    return {
      type: enabled ? config.type : null,
      value: enabled ? value : null,
      amount,
      payer,
      customerAmount:
        payer === PaymentFeePayer.CUSTOMER ? amount : new Prisma.Decimal(0),
    };
  }

  private asRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  }

  private resolveServiceCharge(
    config: BranchSettings['serviceCharge'],
    subtotal: Prisma.Decimal,
  ) {
    const type = config.type ?? ServiceChargeType.PERCENTAGE;
    const value = new Prisma.Decimal(config.value ?? 0).toDecimalPlaces(2);

    if (!config.isEnabled || value.lessThanOrEqualTo(0)) {
      return {
        type: null,
        value: null,
        amount: new Prisma.Decimal(0),
      };
    }

    const amount =
      type === ServiceChargeType.PERCENTAGE
        ? subtotal.mul(value).div(100)
        : value;

    return {
      type,
      value,
      amount: amount.toDecimalPlaces(2),
    };
  }

  private async buildChargeBreakdown(
    lines: QuoteLine[],
    fallbackTaxPercentage: number,
    totalTaxAmount: Prisma.Decimal,
    serviceCharge: {
      type: ServiceChargeType | null;
      value: Prisma.Decimal | null;
      amount: Prisma.Decimal;
    },
    transactionFee: {
      type: ServiceChargeType | null;
      value: Prisma.Decimal | null;
      amount: Prisma.Decimal;
      payer: PaymentFeePayer | null;
      customerAmount: Prisma.Decimal;
    },
  ) {
    const taxTypes = await this.resolveGlobalTaxTypes(fallbackTaxPercentage);
    const taxTypeMap = new Map(
      taxTypes.map((taxType) => [taxType.code, taxType]),
    );
    const taxes = new Map<
      string,
      {
        code: string;
        label: string;
        percentage: number;
        amount: Prisma.Decimal;
      }
    >();

    for (const line of lines) {
      const percentage = Number(
        line.taxPercentage ?? new Prisma.Decimal(fallbackTaxPercentage),
      );
      const configuredTaxType = line.taxTypeCode
        ? taxTypeMap.get(line.taxTypeCode)
        : undefined;
      const code = configuredTaxType?.code ?? line.taxTypeCode ?? 'STANDARD';
      const label = configuredTaxType?.label ?? code;
      const existing = taxes.get(code);
      const amount = line.lineTotal
        .mul(new Prisma.Decimal(percentage))
        .div(100)
        .toDecimalPlaces(2);

      taxes.set(code, {
        code,
        label,
        percentage,
        amount: (existing?.amount ?? new Prisma.Decimal(0)).plus(amount),
      });
    }

    return {
      taxes: Array.from(taxes.values()).map((tax) => ({
        ...tax,
        amount: Number(tax.amount.toDecimalPlaces(2)),
      })),
      availableTaxTypes: taxTypes,
      totalTaxAmount: Number(totalTaxAmount.toDecimalPlaces(2)),
      serviceCharges: serviceCharge.amount.greaterThan(0)
        ? [
            {
              code: 'SERVICE_CHARGE',
              label: 'Service charge',
              type: serviceCharge.type,
              value: serviceCharge.value ? Number(serviceCharge.value) : null,
              amount: Number(serviceCharge.amount.toDecimalPlaces(2)),
            },
          ]
        : [],
      totalServiceChargeAmount: Number(serviceCharge.amount.toDecimalPlaces(2)),
      transactionFees: transactionFee.customerAmount.greaterThan(0)
        ? [
            {
              code: 'PAYMENT_PROCESSING_FEE',
              label: 'Online payment fee',
              type: transactionFee.type,
              value: transactionFee.value ? Number(transactionFee.value) : null,
              amount: Number(transactionFee.customerAmount),
              payer: transactionFee.payer,
            },
          ]
        : [],
      totalTransactionFeeAmount: Number(transactionFee.customerAmount),
    };
  }

  private async resolveGlobalTaxTypes(fallbackTaxPercentage: number) {
    const settings = await this.ordersDataRepository.findGlobalTaxSettings();
    const fallback = [
      {
        code: 'STANDARD',
        label: 'Standard tax',
        percentage: Number(
          (settings?.globalTaxPercentage ?? fallbackTaxPercentage).toString(),
        ),
        isActive: true,
        isDefault: true,
      },
    ];

    if (!Array.isArray(settings?.taxTypes)) {
      return fallback;
    }

    const taxTypes = settings.taxTypes.flatMap((row) => {
      if (!row || typeof row !== 'object' || Array.isArray(row)) {
        return [];
      }
      const value = row as Record<string, unknown>;
      const code =
        typeof value.code === 'string' ? value.code.trim().toUpperCase() : '';
      if (!code) {
        return [];
      }

      return [
        {
          code,
          label:
            typeof value.label === 'string' && value.label.trim()
              ? value.label.trim()
              : code,
          percentage: this.toFiniteNumber(value.percentage, 0),
          isActive: typeof value.isActive === 'boolean' ? value.isActive : true,
          isDefault:
            typeof value.isDefault === 'boolean' ? value.isDefault : false,
        },
      ];
    });

    return taxTypes.length ? taxTypes : fallback;
  }

  private toFiniteNumber(value: unknown, fallback: number) {
    const parsed =
      typeof value === 'number'
        ? value
        : typeof value === 'string'
          ? Number(value)
          : NaN;

    return Number.isFinite(parsed) ? parsed : fallback;
  }

  private resolveTipAmount(tipAmount?: number) {
    return new Prisma.Decimal(tipAmount ?? 0).toDecimalPlaces(2);
  }

  private assertBranchAcceptingOrders(
    settings: BranchSettings,
    orderTime: string | null,
    timeZone = DEFAULT_SCHEDULE_TIMEZONE,
  ) {
    const closure = settings.temporaryClosure;
    const holidayOpeningHour = this.resolveHolidayOpeningHourForOrderTime(
      settings.holidayOpeningHours,
      orderTime,
      timeZone,
    );

    if (this.isOrderTimeBlockedByTemporaryClosure(closure, orderTime)) {
      throw new BadRequestException({
        message: closure?.message ?? 'Branch is temporarily closed',
        error: 'BRANCH_TEMPORARILY_CLOSED',
        details: {
          reason: closure?.reason ?? null,
          closedUntil: closure?.closedUntil ?? null,
        },
      });
    }

    if (holidayOpeningHour?.isClosed) {
      throw new BadRequestException({
        message: holidayOpeningHour.note ?? 'Branch is closed for holiday',
        error: 'BRANCH_HOLIDAY_CLOSED',
        details: {
          date: holidayOpeningHour.date ?? null,
          fromDate: holidayOpeningHour.fromDate ?? null,
          toDate: holidayOpeningHour.toDate ?? null,
          note: holidayOpeningHour.note ?? null,
        },
      });
    }
  }

  private isOrderTimeBlockedByTemporaryClosure(
    closure: BranchTemporaryClosure | null,
    orderTime: string | null,
  ) {
    if (!closure?.isClosed) {
      return false;
    }

    if (!closure.closedUntil) {
      return true;
    }

    const closedUntil = new Date(closure.closedUntil).getTime();
    if (!Number.isFinite(closedUntil)) {
      return true;
    }

    const now = Date.now();
    if (closedUntil <= now) {
      return false;
    }

    if (!orderTime) {
      return true;
    }

    const requestedAt = new Date(orderTime).getTime();
    if (!Number.isFinite(requestedAt)) {
      return true;
    }

    return requestedAt <= closedUntil;
  }

  private assertDeliveryOrderWithinHours(
    settings: BranchSettings,
    orderType: OrderTypeEnum,
    orderTime: string | null,
    timeZone = DEFAULT_SCHEDULE_TIMEZONE,
  ) {
    if (
      orderType !== OrderTypeEnum.DELIVERY &&
      orderType !== OrderTypeEnum.TAKEAWAY
    ) {
      return;
    }

    const availabilityMessage =
      orderType === OrderTypeEnum.TAKEAWAY
        ? 'Pickup is not available at requested order time'
        : 'Delivery is not available at requested order time';

    const effectiveOrderTime = orderTime ?? new Date().toISOString();
    const local = this.getScheduleLocalParts(effectiveOrderTime, timeZone);
    const holidayOpeningHour = local
      ? this.resolveHolidayOpeningHourForDate(
          settings.holidayOpeningHours,
          local.date,
        )
      : null;
    const baseSchedule = this.resolveOrderTypeSchedule(settings, orderType);

    if (!holidayOpeningHour && !baseSchedule.length) {
      return;
    }

    const daySchedule = holidayOpeningHour
      ? this.toHolidayDeliveryHour(local?.dayOfWeek, holidayOpeningHour)
      : local
        ? baseSchedule.find((item) => item.dayOfWeek === local.dayOfWeek)
        : null;

    if (
      !local ||
      !daySchedule ||
      daySchedule.isClosed ||
      !daySchedule.openTime ||
      !daySchedule.closeTime
    ) {
      throw new BadRequestException(availabilityMessage);
    }

    const openMinutes = this.parseScheduleTimeMinutes(daySchedule.openTime);
    const closeMinutes = this.parseScheduleTimeMinutes(daySchedule.closeTime);

    if (openMinutes === null || closeMinutes === null) {
      throw new BadRequestException(availabilityMessage);
    }

    const inDeliveryWindow =
      openMinutes <= closeMinutes
        ? local.minutes >= openMinutes && local.minutes < closeMinutes
        : local.minutes >= openMinutes || local.minutes < closeMinutes;

    if (!inDeliveryWindow) {
      throw new BadRequestException(availabilityMessage);
    }

    const isInBreak = (daySchedule.breakTimes ?? []).some((breakTime) => {
      const startMinutes = this.parseScheduleTimeMinutes(breakTime.startTime);
      const endMinutes = this.parseScheduleTimeMinutes(breakTime.endTime);

      if (startMinutes === null || endMinutes === null) {
        return false;
      }

      return local.minutes >= startMinutes && local.minutes < endMinutes;
    });

    if (isInBreak) {
      throw new BadRequestException(availabilityMessage);
    }
  }

  private resolveOrderTypeSchedule(
    settings: BranchSettings,
    orderType: OrderTypeEnum,
  ) {
    const openingHours = settings.openingHours ?? [];

    if (orderType === OrderTypeEnum.TAKEAWAY) {
      return openingHours;
    }

    const deliveryHours = settings.deliveryHours ?? [];
    return deliveryHours.length ? deliveryHours : openingHours;
  }

  private resolveHolidayOpeningHourForDate(
    holidayOpeningHours: BranchHolidayOpeningHour[] | undefined,
    date: string,
  ): BranchHolidayOpeningHour | null {
    if (!Array.isArray(holidayOpeningHours)) {
      return null;
    }

    return (
      holidayOpeningHours.find((item) => this.isHolidayDateMatch(item, date)) ??
      null
    );
  }

  private resolveHolidayOpeningHourForOrderTime(
    holidayOpeningHours: BranchHolidayOpeningHour[] | undefined,
    orderTime: string | null,
    timeZone = DEFAULT_SCHEDULE_TIMEZONE,
  ): BranchHolidayOpeningHour | null {
    const local = this.getScheduleLocalParts(orderTime, timeZone);
    return local
      ? this.resolveHolidayOpeningHourForDate(holidayOpeningHours, local.date)
      : this.resolveTodayHolidayOpeningHour(
          holidayOpeningHours ?? [],
          timeZone,
        );
  }

  private toHolidayDeliveryHour(
    dayOfWeek: BranchScheduleDay | undefined,
    holidayOpeningHour: BranchHolidayOpeningHour,
  ): BranchDeliveryHour | null {
    if (!dayOfWeek) {
      return null;
    }

    return {
      dayOfWeek,
      isClosed: holidayOpeningHour.isClosed,
      openTime: holidayOpeningHour.openTime,
      closeTime: holidayOpeningHour.closeTime,
      breakTimes: [],
    };
  }

  private getScheduleLocalParts(
    orderTime: string | null,
    timeZone = DEFAULT_SCHEDULE_TIMEZONE,
  ) {
    if (!orderTime) {
      return null;
    }

    const localParts = this.parseTimezoneLessScheduleParts(orderTime);
    if (localParts) {
      return localParts;
    }

    const date = new Date(orderTime);
    if (Number.isNaN(date.getTime())) {
      return null;
    }

    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'long',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    const parts = formatter.formatToParts(date);
    const dayOfWeek = parts
      .find((part) => part.type === 'weekday')
      ?.value.toUpperCase();
    const rawHour = Number(parts.find((part) => part.type === 'hour')?.value);
    const hour = rawHour === 24 ? 0 : rawHour;
    const minute = Number(parts.find((part) => part.type === 'minute')?.value);
    const year = parts.find((part) => part.type === 'year')?.value;
    const month = parts.find((part) => part.type === 'month')?.value;
    const day = parts.find((part) => part.type === 'day')?.value;

    if (
      !this.isScheduleDay(dayOfWeek) ||
      Number.isNaN(hour) ||
      Number.isNaN(minute) ||
      !year ||
      !month ||
      !day
    ) {
      return null;
    }

    return {
      date: `${year}-${month}-${day}`,
      dayOfWeek,
      minutes: hour * 60 + minute,
    };
  }

  private parseTimezoneLessScheduleParts(orderTime: string) {
    const match =
      /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::\d{2}(?:\.\d{1,3})?)?$/.exec(
        orderTime,
      );

    if (!match) {
      return null;
    }

    const [, year, month, day, hourValue, minuteValue] = match;
    const hour = Number(hourValue);
    const minute = Number(minuteValue);
    const date = new Date(
      Date.UTC(Number(year), Number(month) - 1, Number(day)),
    );
    const dayOfWeek = date
      .toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' })
      .toUpperCase();

    if (
      !this.isScheduleDay(dayOfWeek) ||
      Number.isNaN(hour) ||
      Number.isNaN(minute) ||
      hour < 0 ||
      hour > 23 ||
      minute < 0 ||
      minute > 59
    ) {
      return null;
    }

    return {
      date: `${year}-${month}-${day}`,
      dayOfWeek,
      minutes: hour * 60 + minute,
    };
  }

  private async resolveScheduleTimeZone() {
    try {
      const timezone = (await this.globalSettingsService?.getSettings())?.data
        ?.timezone;

      return timezone || DEFAULT_SCHEDULE_TIMEZONE;
    } catch {
      return DEFAULT_SCHEDULE_TIMEZONE;
    }
  }

  private isScheduleDay(value: unknown): value is BranchScheduleDay {
    return (
      typeof value === 'string' &&
      [
        'MONDAY',
        'TUESDAY',
        'WEDNESDAY',
        'THURSDAY',
        'FRIDAY',
        'SATURDAY',
        'SUNDAY',
      ].includes(value)
    );
  }

  private parseScheduleTimeMinutes(value: unknown): number | null {
    if (typeof value !== 'string') {
      return null;
    }

    const match = value.match(/^(\d{2}):(\d{2})$/);
    if (!match) {
      return null;
    }

    const hour = Number(match[1]);
    const minute = Number(match[2]);

    if (
      Number.isNaN(hour) ||
      Number.isNaN(minute) ||
      hour < 0 ||
      hour > 23 ||
      minute < 0 ||
      minute > 59
    ) {
      return null;
    }

    return hour * 60 + minute;
  }

  private resolveTodayHolidayOpeningHour(
    holidayOpeningHours: BranchHolidayOpeningHour[],
    timeZone = DEFAULT_SCHEDULE_TIMEZONE,
  ): BranchHolidayOpeningHour | null {
    const today = this.getScheduleLocalParts(
      new Date().toISOString(),
      timeZone,
    )?.date;
    return today
      ? (holidayOpeningHours.find((item) =>
          this.isHolidayDateMatch(item, today),
        ) ?? null)
      : null;
  }

  private isHolidayDateMatch(item: BranchHolidayOpeningHour, date: string) {
    if (item.date) {
      return item.date === date;
    }

    return (
      !!item.fromDate &&
      !!item.toDate &&
      item.fromDate <= date &&
      item.toDate >= date
    );
  }

  private async resolveDeliveryFeeForAddress(
    customerId: string,
    deliveryAddressId: string,
    branchId: string,
    deliveryConfig: BranchSettings['deliveryConfig'],
    subtotal: Prisma.Decimal,
    enforceMinimumOrderAmount: boolean,
  ) {
    const { address, branchAddress } = await this.resolveDeliveryLocations(
      customerId,
      deliveryAddressId,
      branchId,
    );

    switch (deliveryConfig.mode) {
      case 'ZONE':
        return this.resolveZoneDeliveryFee(
          address,
          deliveryConfig.zones ?? [],
          subtotal,
          deliveryConfig.minOrderAmount,
          enforceMinimumOrderAmount,
        );
      case 'ZONE_BANDS':
        return this.resolveZoneBandDeliveryFee(
          address,
          branchAddress,
          deliveryConfig.zoneBands ?? [],
          subtotal,
          deliveryConfig.minOrderAmount,
          enforceMinimumOrderAmount,
        );
      case 'POSTAL_CODE':
        return this.resolvePostalCodeDeliveryFee(
          address,
          deliveryConfig.postalCodeRules ?? [],
          subtotal,
          deliveryConfig.minOrderAmount,
          enforceMinimumOrderAmount,
        );
      case 'RADIUS':
      default:
        if (enforceMinimumOrderAmount) {
          this.assertMinimumOrderAmount(
            subtotal,
            new Prisma.Decimal(deliveryConfig.minOrderAmount),
            'branch',
          );
        }
        return {
          fee: this.resolveRadiusDeliveryFee(
            address,
            branchAddress,
            deliveryConfig.radiusKm,
            deliveryConfig.deliveryFee,
          ),
          minOrderAmount: deliveryConfig.minOrderAmount,
          freeDeliveryThreshold: null,
        };
    }
  }

  private async resolveDeliveryFeeForGuestAddress(
    guestDeliveryAddress: GuestOrderDeliveryAddressDto,
    branchId: string,
    deliveryConfig: BranchSettings['deliveryConfig'],
    subtotal: Prisma.Decimal,
    enforceMinimumOrderAmount: boolean,
  ) {
    const address = this.toGuestDeliveryAddressContext(guestDeliveryAddress);
    const branchAddress = await this.resolveBranchAddress(branchId);

    switch (deliveryConfig.mode) {
      case 'ZONE':
        return this.resolveZoneDeliveryFee(
          address,
          deliveryConfig.zones ?? [],
          subtotal,
          deliveryConfig.minOrderAmount,
          enforceMinimumOrderAmount,
        );
      case 'ZONE_BANDS':
        return this.resolveZoneBandDeliveryFee(
          address,
          branchAddress,
          deliveryConfig.zoneBands ?? [],
          subtotal,
          deliveryConfig.minOrderAmount,
          enforceMinimumOrderAmount,
        );
      case 'POSTAL_CODE':
        return this.resolvePostalCodeDeliveryFee(
          address,
          deliveryConfig.postalCodeRules ?? [],
          subtotal,
          deliveryConfig.minOrderAmount,
          enforceMinimumOrderAmount,
        );
      case 'RADIUS':
      default:
        if (enforceMinimumOrderAmount) {
          this.assertMinimumOrderAmount(
            subtotal,
            new Prisma.Decimal(deliveryConfig.minOrderAmount),
            'branch',
          );
        }
        return {
          fee: this.resolveRadiusDeliveryFee(
            address,
            branchAddress,
            deliveryConfig.radiusKm,
            deliveryConfig.deliveryFee,
          ),
          minOrderAmount: deliveryConfig.minOrderAmount,
          freeDeliveryThreshold: null,
        };
    }
  }

  private async assertDeliveryAddressInCoverage(
    customerId: string,
    deliveryAddressId: string,
    branchId: string,
    deliveryConfig: BranchSettings['deliveryConfig'],
  ) {
    const { address, branchAddress } = await this.resolveDeliveryLocations(
      customerId,
      deliveryAddressId,
      branchId,
    );

    switch (deliveryConfig.mode) {
      case 'ZONE':
        this.assertAddressInDeliveryZone(address, deliveryConfig.zones ?? []);
        return;
      case 'ZONE_BANDS':
        this.assertAddressInDeliveryZoneBand(
          address,
          branchAddress,
          deliveryConfig.zoneBands ?? [],
        );
        return;
      case 'POSTAL_CODE':
        this.assertAddressPostalCodeServiceable(
          address,
          deliveryConfig.postalCodeRules ?? [],
        );
        return;
      case 'RADIUS':
      default:
        this.assertAddressInDeliveryRadius(
          address,
          branchAddress,
          deliveryConfig.radiusKm,
        );
    }
  }

  private async resolveDeliveryLocations(
    customerId: string,
    deliveryAddressId: string,
    branchId: string,
  ) {
    const address = await this.ordersDataRepository.findAddress({
      where: {
        id: deliveryAddressId,
        refType: 'USER',
        referenceId: customerId,
        deletedAt: null,
        isActive: true,
      },
      select: {
        id: true,
        lat: true,
        lng: true,
        postalCode: true,
      },
    });

    if (!address) {
      throw new BadRequestException('Delivery address not found');
    }

    const branchAddress = await this.resolveBranchAddress(branchId);

    return { address, branchAddress };
  }

  private toCustomerAddressResponse<
    T extends {
      area?: string | null;
      lat?: Prisma.Decimal | number | null;
      lng?: Prisma.Decimal | number | null;
    },
  >(address: T) {
    return {
      ...address,
      houseNumber: address.area ?? null,
      lat:
        address.lat !== null && address.lat !== undefined
          ? Number(address.lat)
          : null,
      lng:
        address.lng !== null && address.lng !== undefined
          ? Number(address.lng)
          : null,
    };
  }

  private toBranchAddressResponse<
    T extends {
      area?: string | null;
      lat?: Prisma.Decimal | number | null;
      lng?: Prisma.Decimal | number | null;
    },
  >(address: T) {
    return {
      ...address,
      shopNumber: address.area ?? null,
      lat:
        address.lat !== null && address.lat !== undefined
          ? Number(address.lat)
          : null,
      lng:
        address.lng !== null && address.lng !== undefined
          ? Number(address.lng)
          : null,
    };
  }

  private async resolveBranchAddress(branchId: string) {
    return this.ordersDataRepository.findAddress({
      where: {
        refType: AddressRefType.BRANCH,
        referenceId: branchId,
        deletedAt: null,
        isActive: true,
        lat: { not: null },
        lng: { not: null },
      },
      select: {
        lat: true,
        lng: true,
      },
      orderBy: {
        updatedAt: 'desc',
      },
    });
  }

  private toGuestDeliveryAddressContext(
    address: GuestOrderDeliveryAddressDto,
  ): DeliveryAddressContext {
    return {
      id: 'guest-delivery-address',
      lat: new Prisma.Decimal(address.lat),
      lng: new Prisma.Decimal(address.lng),
      postalCode: address.postalCode ?? null,
    };
  }

  private resolveRadiusDeliveryFee(
    address: DeliveryAddressContext,
    branchAddress: BranchLocationContext | null,
    radiusKm: number,
    deliveryFee: number,
  ) {
    this.assertAddressInDeliveryRadius(address, branchAddress, radiusKm);

    return new Prisma.Decimal(deliveryFee);
  }

  private assertAddressInDeliveryRadius(
    address: DeliveryAddressContext,
    branchAddress: BranchLocationContext | null,
    radiusKm: number,
  ) {
    if (!address.lat || !address.lng) {
      throw new BadRequestException('Delivery address must include lat/lng');
    }

    if (!branchAddress?.lat || !branchAddress?.lng) {
      throw new BadRequestException('Branch location is missing lat/lng');
    }

    const distanceKm = this.calculateDistanceKm(
      Number(address.lat),
      Number(address.lng),
      Number(branchAddress.lat),
      Number(branchAddress.lng),
    );

    if (distanceKm > radiusKm) {
      throw new BadRequestException(
        'Delivery address is outside branch delivery radius',
      );
    }
  }

  private resolveZoneDeliveryFee(
    address: DeliveryAddressContext,
    zones: DeliveryZoneConfig[],
    subtotal: Prisma.Decimal,
    branchMinOrderAmount: number,
    enforceMinimumOrderAmount: boolean,
  ) {
    const match = this.assertAddressInDeliveryZone(address, zones);

    if (enforceMinimumOrderAmount) {
      this.assertMinimumOrderAmount(
        subtotal,
        new Prisma.Decimal(match.minOrderAmount ?? branchMinOrderAmount),
        'zone',
      );
    }

    if (
      match.freeDeliveryThreshold !== undefined &&
      match.freeDeliveryThreshold > 0 &&
      subtotal.greaterThanOrEqualTo(match.freeDeliveryThreshold)
    ) {
      return {
        fee: new Prisma.Decimal(0),
        minOrderAmount: match.minOrderAmount ?? branchMinOrderAmount,
        freeDeliveryThreshold: match.freeDeliveryThreshold,
      };
    }

    return {
      fee: new Prisma.Decimal(match.deliveryFee),
      minOrderAmount: match.minOrderAmount ?? branchMinOrderAmount,
      freeDeliveryThreshold:
        match.freeDeliveryThreshold && match.freeDeliveryThreshold > 0
          ? match.freeDeliveryThreshold
          : null,
    };
  }

  private resolveZoneBandDeliveryFee(
    address: DeliveryAddressContext,
    branchAddress: BranchLocationContext | null,
    zoneBands: DeliveryZoneBandConfig[],
    subtotal: Prisma.Decimal,
    branchMinOrderAmount: number,
    enforceMinimumOrderAmount: boolean,
  ) {
    const matchedBand = this.assertAddressInDeliveryZoneBand(
      address,
      branchAddress,
      zoneBands,
    );

    if (enforceMinimumOrderAmount) {
      this.assertMinimumOrderAmount(
        subtotal,
        new Prisma.Decimal(matchedBand.minOrderAmount ?? branchMinOrderAmount),
        'zone',
      );
    }

    if (
      matchedBand.freeDeliveryThreshold !== undefined &&
      matchedBand.freeDeliveryThreshold > 0 &&
      subtotal.greaterThanOrEqualTo(matchedBand.freeDeliveryThreshold)
    ) {
      return {
        fee: new Prisma.Decimal(0),
        minOrderAmount: matchedBand.minOrderAmount ?? branchMinOrderAmount,
        freeDeliveryThreshold: matchedBand.freeDeliveryThreshold,
      };
    }

    return {
      fee: new Prisma.Decimal(matchedBand.deliveryFee),
      minOrderAmount: matchedBand.minOrderAmount ?? branchMinOrderAmount,
      freeDeliveryThreshold:
        matchedBand.freeDeliveryThreshold &&
        matchedBand.freeDeliveryThreshold > 0
          ? matchedBand.freeDeliveryThreshold
          : null,
    };
  }

  private assertAddressInDeliveryZone(
    address: DeliveryAddressContext,
    zones: DeliveryZoneConfig[],
  ) {
    if (!address.lat || !address.lng) {
      throw new BadRequestException('Delivery address must include lat/lng');
    }

    if (!zones.length) {
      throw new BadRequestException('Branch delivery zones are not configured');
    }

    const match = zones.find((zone) =>
      this.isPointInPolygon(
        Number(address.lat),
        Number(address.lng),
        zone.polygon,
      ),
    );

    if (!match) {
      throw new BadRequestException(
        'Delivery address is outside branch delivery zones',
      );
    }

    return match;
  }

  private assertAddressInDeliveryZoneBand(
    address: DeliveryAddressContext,
    branchAddress: BranchLocationContext | null,
    zoneBands: DeliveryZoneBandConfig[],
  ) {
    if (!address.lat || !address.lng) {
      throw new BadRequestException('Delivery address must include lat/lng');
    }

    if (!branchAddress?.lat || !branchAddress?.lng) {
      throw new BadRequestException('Branch location is missing lat/lng');
    }

    if (!zoneBands.length) {
      throw new BadRequestException(
        'Branch delivery zone bands are not configured',
      );
    }

    const distanceKm = this.calculateDistanceKm(
      Number(address.lat),
      Number(address.lng),
      Number(branchAddress.lat),
      Number(branchAddress.lng),
    );

    const sortedBands = [...zoneBands].sort((a, b) => a.fromKm - b.fromKm);
    const matchedBand = sortedBands.find((band, index) => {
      const isLastBand = index === sortedBands.length - 1;
      return (
        distanceKm >= band.fromKm &&
        (isLastBand ? distanceKm <= band.toKm : distanceKm < band.toKm)
      );
    });

    if (!matchedBand) {
      throw new BadRequestException(
        'Delivery address is outside branch delivery zone bands',
      );
    }

    return matchedBand;
  }

  private assertMinimumOrderAmount(
    subtotal: Prisma.Decimal,
    minOrderAmount: Prisma.Decimal,
    scope: 'branch' | 'zone',
  ) {
    if (subtotal.lessThan(minOrderAmount)) {
      const shortfall = minOrderAmount.minus(subtotal).toDecimalPlaces(2);
      const normalizedSubtotal = subtotal.toDecimalPlaces(2);
      const normalizedMinimum = minOrderAmount.toDecimalPlaces(2);

      throw new BadRequestException({
        message: `Subtotal is below ${scope} minimum order amount. Add ${shortfall.toFixed(2)} more to checkout.`,
        error: 'MINIMUM_ORDER_AMOUNT_NOT_MET',
        details: {
          scope,
          subtotal: Number(normalizedSubtotal),
          minOrderAmount: Number(normalizedMinimum),
          shortfall: Number(shortfall),
        },
      });
    }
  }

  private resolvePostalCodeDeliveryFee(
    address: DeliveryAddressContext,
    postalCodeRules: DeliveryPostalCodeRule[],
    subtotal: Prisma.Decimal,
    branchMinOrderAmount: number,
    enforceMinimumOrderAmount: boolean,
  ) {
    const matchedRule = this.assertAddressPostalCodeServiceable(
      address,
      postalCodeRules,
    );

    if (enforceMinimumOrderAmount) {
      this.assertMinimumOrderAmount(
        subtotal,
        new Prisma.Decimal(matchedRule.minOrderAmount ?? branchMinOrderAmount),
        'zone',
      );
    }

    if (
      matchedRule.freeDeliveryThreshold !== undefined &&
      matchedRule.freeDeliveryThreshold > 0 &&
      subtotal.greaterThanOrEqualTo(matchedRule.freeDeliveryThreshold)
    ) {
      return {
        fee: new Prisma.Decimal(0),
        minOrderAmount: matchedRule.minOrderAmount ?? branchMinOrderAmount,
        freeDeliveryThreshold: matchedRule.freeDeliveryThreshold,
      };
    }

    return {
      fee: new Prisma.Decimal(matchedRule.deliveryFee),
      minOrderAmount: matchedRule.minOrderAmount ?? branchMinOrderAmount,
      freeDeliveryThreshold:
        matchedRule.freeDeliveryThreshold &&
        matchedRule.freeDeliveryThreshold > 0
          ? matchedRule.freeDeliveryThreshold
          : null,
    };
  }

  private assertAddressPostalCodeServiceable(
    address: DeliveryAddressContext,
    postalCodeRules: DeliveryPostalCodeRule[],
  ) {
    const postalCode = this.normalizePostalCode(address.postalCode);

    if (!postalCode) {
      throw new BadRequestException(
        'Delivery address must include postalCode for postal-code delivery pricing',
      );
    }

    const matchedRule = postalCodeRules.find(
      (rule) => this.normalizePostalCode(rule.postalCode) === postalCode,
    );

    if (!matchedRule) {
      throw new BadRequestException(
        'Delivery address postal code is not serviceable for this branch',
      );
    }

    return matchedRule;
  }

  private normalizePostalCode(value: string | null | undefined) {
    const normalized = value?.trim().toUpperCase() ?? '';
    return normalized.length ? normalized : null;
  }

  private isPointInPolygon(
    lat: number,
    lng: number,
    polygon: DeliveryZoneCoordinate[],
  ) {
    let inside = false;

    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
      const xi = polygon[i].lng;
      const yi = polygon[i].lat;
      const xj = polygon[j].lng;
      const yj = polygon[j].lat;

      const intersects =
        yi > lat !== yj > lat &&
        lng < ((xj - xi) * (lat - yi)) / (yj - yi || Number.EPSILON) + xi;

      if (intersects) {
        inside = !inside;
      }
    }

    return inside;
  }

  private generateDeliveryOtp(): string {
    return randomInt(100000, 1000000).toString();
  }

  private calculateDistanceKm(
    lat1: number,
    lon1: number,
    lat2: number,
    lon2: number,
  ): number {
    const toRad = (value: number) => (value * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);

    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;

    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return 6371 * c;
  }
}

type BranchTemporaryClosure = {
  isClosed: boolean;
  closedUntil?: string | null;
  reason?: string | null;
  message?: string | null;
};

type BranchHolidayOpeningHour = {
  date?: string;
  fromDate?: string;
  toDate?: string;
  isClosed: boolean;
  openTime?: string | null;
  closeTime?: string | null;
  note?: string | null;
};

type BranchScheduleDay =
  | 'MONDAY'
  | 'TUESDAY'
  | 'WEDNESDAY'
  | 'THURSDAY'
  | 'FRIDAY'
  | 'SATURDAY'
  | 'SUNDAY';

type BranchDeliveryHourBreak = {
  startTime: string;
  endTime: string;
};

type BranchDeliveryHour = {
  dayOfWeek: BranchScheduleDay;
  isClosed: boolean;
  openTime?: string | null;
  closeTime?: string | null;
  breakTimes?: BranchDeliveryHourBreak[];
};

type BranchSettings = {
  allowedOrderTypes: string[];
  allowedPaymentMethods: string[];
  temporaryClosure: BranchTemporaryClosure | null;
  holidayOpeningHours: BranchHolidayOpeningHour[];
  openingHours: BranchDeliveryHour[];
  deliveryHours: BranchDeliveryHour[];
  tableReservationsEnabled: boolean;
  tableReservationAutoAccept: boolean;
  tableCount: number;
  deliveryConfig: {
    mode: 'RADIUS' | 'ZONE' | 'ZONE_BANDS' | 'POSTAL_CODE';
    radiusKm: number;
    minOrderAmount: number;
    deliveryFee: number;
    isFreeDelivery: boolean;
    freeDeliveryThreshold: number;
    zones: DeliveryZoneConfig[];
    zoneBands: DeliveryZoneBandConfig[];
    postalCodeRules: DeliveryPostalCodeRule[];
  };
  taxation: {
    taxPercentage: number;
  };
  serviceCharge: {
    isEnabled: boolean;
    type: ServiceChargeType;
    value: number;
  };
};

type DeliveryZoneCoordinate = {
  lat: number;
  lng: number;
};

type DeliveryZoneConfig = {
  name: string;
  deliveryFee: number;
  minOrderAmount?: number;
  freeDeliveryThreshold?: number;
  polygon: DeliveryZoneCoordinate[];
};

type DeliveryZoneBandConfig = {
  fromKm: number;
  toKm: number;
  deliveryFee: number;
  minOrderAmount?: number;
  freeDeliveryThreshold?: number;
};

type DeliveryPostalCodeRule = {
  postalCode: string;
  deliveryFee: number;
  minOrderAmount?: number;
  freeDeliveryThreshold?: number;
};
