import { Injectable } from '@nestjs/common';
import {
  CouponCampaignKind,
  CouponDiscountType,
  GeneratedInvoiceEventType,
  GeneratedInvoiceKind,
  GeneratedInvoiceStatus,
  PaymentMethod,
  PaymentStatus,
  PaymentTransactionType,
  OrderStatus,
  Prisma,
  UserRole,
} from '@prisma/client';
import { PrismaService } from '../../database';
import { SUCCESSFUL_ORDER_STATUSES } from '../../common/utils/successful-order-statuses';
import {
  DIGITAL_PAYMENT_METHODS,
  OFFLINE_PAYMENT_METHODS,
} from '../../common/utils/payment-method-groups';
import {
  AdminExportCustomersCsvQueryDto,
  AdminExportCampaignsCsvQueryDto,
  AdminExportDeliverymenCsvQueryDto,
  AdminExportMenuCsvQueryDto,
  AdminExportOrdersCsvQueryDto,
  AdminFinancialReportQueryDto,
  AdminGeneratedInvoicesQueryDto,
  AdminInvoicesQueryDto,
  AdminOrdersReportQueryDto,
} from './dto';

export interface AdminReportsScope {
  tenantId?: string;
  restaurantId?: string;
  branchId?: string;
}

export interface GeneratedInvoiceListBoundaries {
  from?: Date;
  toExclusive?: Date;
}

// PLACED means the restaurant has not accepted the order yet. It remains
// visible in ordinary order history, but cannot contribute to revenue or any
// other accounting surface until it reaches CONFIRMED.
const REPORTABLE_ORDER_STATUSES: readonly OrderStatus[] =
  SUCCESSFUL_ORDER_STATUSES;

const ORDER_HISTORY_LIMIT = 5_000;

@Injectable()
export class AdminReportsRepository {
  constructor(private readonly prisma: PrismaService) {}

  findRestaurantScope(restaurantId: string, tenantId?: string) {
    return this.prisma.restaurant.findFirst({
      where: {
        id: restaurantId,
        deletedAt: null,
        ...(tenantId ? { tenantId } : {}),
      },
      select: {
        id: true,
        tenantId: true,
      },
    });
  }

  findBranchScope(branchId: string, tenantId?: string, restaurantId?: string) {
    return this.prisma.branch.findFirst({
      where: {
        id: branchId,
        deletedAt: null,
        ...(tenantId ? { tenantId } : {}),
        ...(restaurantId ? { restaurantId } : {}),
      },
      select: {
        id: true,
        tenantId: true,
        restaurantId: true,
      },
    });
  }

  async exportMenu(
    scope: AdminReportsScope,
    query: AdminExportMenuCsvQueryDto,
  ) {
    return this.prisma.menuItem.findMany({
      where: {
        deletedAt: null,
        ...(scope.restaurantId ? { restaurantId: scope.restaurantId } : {}),
        ...(query.categoryId ? { categoryId: query.categoryId } : {}),
        ...(query.includeInactive ? {} : { isActive: true }),
        ...(query.menuId
          ? {
              OR: [
                {
                  menuLinks: {
                    some: {
                      restaurantMenuId: query.menuId,
                      ...(query.includeInactive ? {} : { isActive: true }),
                    },
                  },
                },
                {
                  category: {
                    menuLinks: {
                      some: {
                        restaurantMenuId: query.menuId,
                      },
                    },
                  },
                },
              ],
            }
          : {}),
      },
      orderBy: [{ category: { name: 'asc' } }, { name: 'asc' }],
      select: {
        id: true,
        name: true,
        slug: true,
        sku: true,
        pricingMode: true,
        basePrice: true,
        deliveryPriceAdjustment: true,
        takeawayPriceAdjustment: true,
        depositAmount: true,
        prepTimeMinutes: true,
        isActive: true,
        createdAt: true,
        category: {
          select: {
            id: true,
            name: true,
            slug: true,
            variations: {
              where: {
                deletedAt: null,
                ...(query.includeInactive ? {} : { isActive: true }),
              },
              select: { id: true },
            },
          },
        },
        menuLinks: {
          where: query.includeInactive ? undefined : { isActive: true },
          select: { restaurantMenu: { select: { id: true, name: true } } },
        },
        _count: {
          select: {
            modifierLinks: true,
          },
        },
      },
    });
  }

  async exportOrders(
    scope: AdminReportsScope,
    query: AdminExportOrdersCsvQueryDto,
  ) {
    return this.prisma.order.findMany({
      where: this.buildOrderWhere(scope, query),
      orderBy: [{ createdAt: 'desc' }],
      select: {
        id: true,
        restaurantId: true,
        branchId: true,
        orderType: true,
        status: true,
        paymentStatus: true,
        paymentMethod: true,
        subtotal: true,
        taxAmount: true,
        deliveryFee: true,
        discountAmount: true,
        totalAmount: true,
        orderTime: true,
        createdAt: true,
        branch: { select: { id: true, name: true } },
        customer: {
          select: {
            id: true,
            email: true,
            profile: {
              select: { firstName: true, lastName: true, phone: true },
            },
          },
        },
        coupon: { select: { code: true } },
        deliveryman: {
          select: { id: true, firstName: true, lastName: true },
        },
        items: {
          select: {
            quantity: true,
            lineTotal: true,
            menuItemName: true,
            variationName: true,
          },
        },
      },
    });
  }

  async exportCustomers(
    scope: AdminReportsScope,
    query: AdminExportCustomersCsvQueryDto,
  ) {
    return this.prisma.user.findMany({
      where: {
        role: UserRole.CUSTOMER,
        deletedAt: null,
        ...(scope.tenantId ? { tenantId: scope.tenantId } : {}),
        ...(scope.restaurantId ? { restaurantId: scope.restaurantId } : {}),
        ...(scope.branchId ? { branchId: scope.branchId } : {}),
        ...(query.isActive !== undefined ? { isActive: query.isActive } : {}),
        ...(query.isVerified !== undefined
          ? { isVerified: query.isVerified }
          : {}),
        ...(this.buildDateRange(query.fromDate, query.toDate, 'createdAt') ??
          {}),
        ...(query.search
          ? {
              OR: [
                { email: { contains: query.search, mode: 'insensitive' } },
                {
                  profile: {
                    OR: [
                      {
                        firstName: {
                          contains: query.search,
                          mode: 'insensitive',
                        },
                      },
                      {
                        lastName: {
                          contains: query.search,
                          mode: 'insensitive',
                        },
                      },
                      {
                        phone: { contains: query.search, mode: 'insensitive' },
                      },
                    ],
                  },
                },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }],
      select: {
        id: true,
        email: true,
        isActive: true,
        isVerified: true,
        createdAt: true,
        restaurant: { select: { id: true, name: true } },
        branch: { select: { id: true, name: true } },
        profile: {
          select: {
            firstName: true,
            lastName: true,
            phone: true,
          },
        },
        _count: {
          select: {
            customerOrders: true,
            couponUsages: true,
          },
        },
      },
    });
  }

  async exportDeliverymen(
    scope: AdminReportsScope,
    query: AdminExportDeliverymenCsvQueryDto,
  ) {
    return this.prisma.deliveryman.findMany({
      where: {
        deletedAt: null,
        ...(scope.tenantId ? { tenantId: scope.tenantId } : {}),
        ...(scope.restaurantId ? { restaurantId: scope.restaurantId } : {}),
        ...(scope.branchId ? { branchId: scope.branchId } : {}),
        ...(query.isActive !== undefined ? { isActive: query.isActive } : {}),
        ...(query.status ? { status: query.status } : {}),
        ...(query.search
          ? {
              OR: [
                { firstName: { contains: query.search, mode: 'insensitive' } },
                { lastName: { contains: query.search, mode: 'insensitive' } },
                { email: { contains: query.search, mode: 'insensitive' } },
                { phone: { contains: query.search, mode: 'insensitive' } },
                {
                  vehicleNumber: {
                    contains: query.search,
                    mode: 'insensitive',
                  },
                },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }],
      select: {
        id: true,
        restaurantId: true,
        branchId: true,
        firstName: true,
        lastName: true,
        email: true,
        phone: true,
        vehicleType: true,
        vehicleNumber: true,
        status: true,
        isActive: true,
        createdAt: true,
        restaurant: { select: { id: true, name: true } },
        branch: { select: { id: true, name: true } },
        _count: { select: { orders: true } },
      },
    });
  }

  async exportCampaigns(
    scope: AdminReportsScope,
    query: AdminExportCampaignsCsvQueryDto,
    type: 'coupons' | 'promotions' | 'happy-hours',
  ) {
    return this.prisma.coupon.findMany({
      where: {
        deletedAt: null,
        ...(scope.tenantId ? { tenantId: scope.tenantId } : {}),
        ...(scope.restaurantId ? { restaurantId: scope.restaurantId } : {}),
        ...(scope.branchId ? { branchId: scope.branchId } : {}),
        ...(query.isActive !== undefined ? { isActive: query.isActive } : {}),
        ...(query.status ? { status: query.status } : {}),
        ...(query.discountType ? { discountType: query.discountType } : {}),
        ...this.buildCampaignTypeWhere(type),
        ...(query.search
          ? {
              OR: [
                { code: { contains: query.search, mode: 'insensitive' } },
                { title: { contains: query.search, mode: 'insensitive' } },
                {
                  description: {
                    contains: query.search,
                    mode: 'insensitive',
                  },
                },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }],
      select: {
        id: true,
        restaurantId: true,
        branchId: true,
        code: true,
        title: true,
        description: true,
        kind: true,
        status: true,
        applyMode: true,
        autoApply: true,
        discountType: true,
        discountValue: true,
        maxDiscountAmount: true,
        minOrderAmount: true,
        maxUses: true,
        maxUsesPerCustomer: true,
        usedCount: true,
        startsAt: true,
        expiresAt: true,
        activeDays: true,
        dailyStartTime: true,
        dailyEndTime: true,
        isActive: true,
        createdAt: true,
        restaurant: { select: { id: true, name: true } },
        branch: { select: { id: true, name: true } },
        scopeMenuItem: { select: { id: true, name: true } },
        scopeCategory: { select: { id: true, name: true } },
        scopeMenuItems: {
          select: { menuItem: { select: { id: true, name: true } } },
        },
        scopeCategories: {
          select: { menuCategory: { select: { id: true, name: true } } },
        },
      },
    });
  }

  async listGeneratedInvoices(
    scope: AdminReportsScope,
    query: AdminGeneratedInvoicesQueryDto,
    boundaries: GeneratedInvoiceListBoundaries = {},
  ) {
    const selectedKinds = query.kinds?.length
      ? query.kinds
      : query.kind
        ? [query.kind]
        : undefined;
    const includesPayoutInvoices = selectedKinds
      ? selectedKinds.includes(GeneratedInvoiceKind.WEEKLY_PAYOUT)
      : query.excludeKind !== GeneratedInvoiceKind.WEEKLY_PAYOUT;
    const includesOtherInvoices = selectedKinds
      ? selectedKinds.some(
          (kind) => kind !== GeneratedInvoiceKind.WEEKLY_PAYOUT,
        )
      : true;
    const createdAtBounds: Prisma.DateTimeFilter = {
      ...(boundaries.from ? { gte: boundaries.from } : {}),
      ...(boundaries.toExclusive ? { lt: boundaries.toExclusive } : {}),
    };
    const payoutPeriodBounds: Prisma.GeneratedInvoiceWhereInput = {
      ...(boundaries.from ? { periodTo: { gt: boundaries.from } } : {}),
      ...(boundaries.toExclusive
        ? { periodFrom: { lt: boundaries.toExclusive } }
        : {}),
    };
    const dateFilter: Prisma.GeneratedInvoiceWhereInput =
      boundaries.from || boundaries.toExclusive
        ? includesPayoutInvoices && includesOtherInvoices
          ? {
              AND: [
                {
                  OR: [
                    {
                      kind: GeneratedInvoiceKind.WEEKLY_PAYOUT,
                      ...payoutPeriodBounds,
                    },
                    {
                      kind: { not: GeneratedInvoiceKind.WEEKLY_PAYOUT },
                      createdAt: createdAtBounds,
                    },
                  ],
                },
              ],
            }
          : includesPayoutInvoices
            ? payoutPeriodBounds
            : { createdAt: createdAtBounds }
        : {};

    const where: Prisma.GeneratedInvoiceWhereInput = {
      ...(scope.tenantId ? { tenantId: scope.tenantId } : {}),
      ...(scope.restaurantId ? { restaurantId: scope.restaurantId } : {}),
      ...(scope.branchId
        ? { OR: [{ branchId: scope.branchId }, { branchId: null }] }
        : {}),
      ...(query.kinds?.length
        ? { kind: { in: query.kinds } }
        : query.kind
          ? { kind: query.kind }
          : query.excludeKind
            ? { kind: { not: query.excludeKind } }
            : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.subscriptionId ? { subscriptionId: query.subscriptionId } : {}),
      ...(query.orderId ? { orderId: query.orderId } : {}),
      ...dateFilter,
    };
    const limit = query.limit ?? 15;
    const page = query.page ?? 1;

    const [items, total] = await this.prisma.$transaction([
      this.prisma.generatedInvoice.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: {
          id: true,
          invoiceNumber: true,
          kind: true,
          status: true,
          tenantId: true,
          restaurantId: true,
          branchId: true,
          customerId: true,
          orderId: true,
          subscriptionId: true,
          periodFrom: true,
          periodTo: true,
          currency: true,
          totalAmount: true,
          snapshot: true,
          generatedById: true,
          sentCount: true,
          downloadedCount: true,
          lastSentAt: true,
          lastSentTo: true,
          createdAt: true,
          updatedAt: true,
          events: {
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: 5,
            select: {
              id: true,
              eventType: true,
              actorId: true,
              createdAt: true,
            },
          },
        },
      }),
      this.prisma.generatedInvoice.count({ where }),
    ]);

    return { items, total };
  }

  listGeneratedInvoiceActors(actorIds: string[]) {
    return this.prisma.user.findMany({
      where: { id: { in: actorIds } },
      select: {
        id: true,
        email: true,
        profile: { select: { firstName: true, lastName: true } },
      },
    });
  }

  listGeneratedInvoiceRestaurants(
    scope: AdminReportsScope,
    restaurantIds: string[],
  ) {
    return this.prisma.restaurant.findMany({
      where: {
        id: { in: restaurantIds },
        ...(scope.tenantId ? { tenantId: scope.tenantId } : {}),
        ...(scope.restaurantId ? { id: scope.restaurantId } : {}),
      },
      select: {
        id: true,
        name: true,
        tenant: { select: { id: true, name: true } },
      },
    });
  }

  listGeneratedInvoiceTenants(scope: AdminReportsScope, tenantIds: string[]) {
    return this.prisma.tenant.findMany({
      where: {
        id: {
          in: scope.tenantId ? [scope.tenantId] : tenantIds,
        },
      },
      select: { id: true, name: true },
    });
  }

  listGeneratedInvoiceBranches(scope: AdminReportsScope, branchIds: string[]) {
    return this.prisma.branch.findMany({
      where: {
        id: { in: branchIds },
        deletedAt: null,
        ...(scope.tenantId ? { tenantId: scope.tenantId } : {}),
        ...(scope.restaurantId ? { restaurantId: scope.restaurantId } : {}),
      },
      select: { id: true, name: true },
    });
  }

  findGeneratedInvoiceTimezoneScope(scope: AdminReportsScope) {
    if (scope.branchId) {
      return this.prisma.branch.findFirst({
        where: {
          id: scope.branchId,
          ...(scope.tenantId ? { tenantId: scope.tenantId } : {}),
          ...(scope.restaurantId ? { restaurantId: scope.restaurantId } : {}),
          deletedAt: null,
        },
        select: {
          settings: true,
          restaurant: { select: { settings: true } },
        },
      });
    }
    if (!scope.restaurantId) return null;
    return this.prisma.restaurant.findFirst({
      where: {
        id: scope.restaurantId,
        ...(scope.tenantId ? { tenantId: scope.tenantId } : {}),
        deletedAt: null,
      },
      select: { settings: true },
    });
  }

  async findGeneratedInvoiceById(scope: AdminReportsScope, invoiceId: string) {
    return this.prisma.generatedInvoice.findFirst({
      where: {
        id: invoiceId,
        ...(scope.tenantId ? { tenantId: scope.tenantId } : {}),
        ...(scope.restaurantId ? { restaurantId: scope.restaurantId } : {}),
        ...(scope.branchId
          ? { OR: [{ branchId: scope.branchId }, { branchId: null }] }
          : {}),
      },
    });
  }

  findGeneratedInvoiceByIdUnscoped(invoiceId: string) {
    return this.prisma.generatedInvoice.findUnique({
      where: { id: invoiceId },
    });
  }

  async cancelGeneratedInvoice(invoiceId: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.generatedInvoice.updateMany({
        where: {
          id: invoiceId,
          status: { not: GeneratedInvoiceStatus.CANCELLED },
        },
        data: { status: GeneratedInvoiceStatus.CANCELLED },
      });

      if (updated.count === 0) {
        return null;
      }

      const invoice = await tx.generatedInvoice.findUniqueOrThrow({
        where: { id: invoiceId },
      });
      await tx.generatedInvoiceEvent.create({
        data: {
          generatedInvoiceId: invoiceId,
          eventType: GeneratedInvoiceEventType.CANCELLED,
          actorId,
          metadata: {
            sourceKey: invoice.sourceKey,
            invoiceNumber: invoice.invoiceNumber,
          },
        },
      });

      return invoice;
    });
  }

  async recreateGeneratedInvoice(input: {
    cancelledInvoiceId: string;
    invoiceNumber: string;
    sourceKey: string;
    actorId: string;
  }) {
    return this.prisma.$transaction(async (tx) => {
      const cancelled = await tx.generatedInvoice.findFirstOrThrow({
        where: {
          id: input.cancelledInvoiceId,
          status: GeneratedInvoiceStatus.CANCELLED,
        },
      });
      const invoice = await tx.generatedInvoice.create({
        data: {
          invoiceNumber: input.invoiceNumber,
          kind: cancelled.kind,
          status: GeneratedInvoiceStatus.ISSUED,
          tenantId: cancelled.tenantId,
          restaurantId: cancelled.restaurantId,
          branchId: cancelled.branchId,
          customerId: cancelled.customerId,
          orderId: cancelled.orderId,
          subscriptionId: cancelled.subscriptionId,
          sourceKey: input.sourceKey,
          periodFrom: cancelled.periodFrom,
          periodTo: cancelled.periodTo,
          currency: cancelled.currency,
          totalAmount: cancelled.totalAmount,
          snapshot:
            cancelled.snapshot === null
              ? Prisma.JsonNull
              : (cancelled.snapshot as Prisma.InputJsonValue),
          generatedById: input.actorId,
        },
      });
      await tx.generatedInvoiceEvent.create({
        data: {
          generatedInvoiceId: invoice.id,
          eventType: GeneratedInvoiceEventType.RECREATED,
          actorId: input.actorId,
          metadata: {
            recreatedFromInvoiceId: cancelled.id,
            recreatedFromInvoiceNumber: cancelled.invoiceNumber,
            sourceKey: input.sourceKey,
            invoiceNumber: input.invoiceNumber,
          },
        },
      });

      return invoice;
    });
  }

  async listInvoices(scope: AdminReportsScope, query: AdminInvoicesQueryDto) {
    return this.prisma.order.findMany({
      where: this.buildOrderWhere(scope, query),
      orderBy: [{ createdAt: 'desc' }],
      select: {
        id: true,
        restaurantId: true,
        branchId: true,
        orderType: true,
        status: true,
        paymentStatus: true,
        paymentMethod: true,
        subtotal: true,
        taxAmount: true,
        deliveryFee: true,
        discountAmount: true,
        walletAppliedAmount: true,
        loyaltyDiscountAmount: true,
        totalAmount: true,
        paidAt: true,
        createdAt: true,
        orderTime: true,
        restaurant: { select: { id: true, name: true, slug: true } },
        branch: { select: { id: true, name: true } },
        customer: {
          select: {
            id: true,
            email: true,
            profile: {
              select: { firstName: true, lastName: true, phone: true },
            },
          },
        },
        transactions: {
          orderBy: [{ createdAt: 'desc' }],
          select: {
            id: true,
            type: true,
            status: true,
            amount: true,
            currency: true,
            paymentMethod: true,
            providerRef: true,
            processedAt: true,
            createdAt: true,
          },
        },
        _count: { select: { items: true } },
      },
    });
  }

  async findInvoiceOrder(
    scope: AdminReportsScope,
    orderId: string,
    query: AdminReportsScope,
  ) {
    return this.prisma.order.findFirst({
      where: {
        id: orderId,
        ...(scope.tenantId ? { tenantId: scope.tenantId } : {}),
        ...(scope.restaurantId ? { restaurantId: scope.restaurantId } : {}),
        ...(scope.branchId ? { branchId: scope.branchId } : {}),
        ...(query.restaurantId ? { restaurantId: query.restaurantId } : {}),
        ...(query.branchId ? { branchId: query.branchId } : {}),
      },
      select: {
        id: true,
        tenantId: true,
        restaurantId: true,
        branchId: true,
        orderType: true,
        status: true,
        paymentStatus: true,
        paymentMethod: true,
        subtotal: true,
        taxAmount: true,
        deliveryFee: true,
        discountAmount: true,
        walletAppliedAmount: true,
        loyaltyDiscountAmount: true,
        totalAmount: true,
        paidAt: true,
        deliveredAt: true,
        createdAt: true,
        orderTime: true,
        restaurant: {
          select: {
            id: true,
            name: true,
            slug: true,
            supportContact: true,
            settings: true,
          },
        },
        branch: { select: { id: true, name: true, settings: true } },
        customer: {
          select: {
            id: true,
            email: true,
            profile: {
              select: { firstName: true, lastName: true, phone: true },
            },
          },
        },
        coupon: { select: { code: true } },
        deliveryAddress: {
          select: {
            id: true,
            street: true,
            area: true,
            postalCode: true,
            city: true,
            state: true,
            country: true,
          },
        },
        items: {
          orderBy: [{ createdAt: 'asc' }],
          select: {
            id: true,
            menuItemId: true,
            menuItemName: true,
            variationId: true,
            variationName: true,
            unitPrice: true,
            depositAmount: true,
            quantity: true,
            lineTotal: true,
            note: true,
            snapshotModifiers: true,
            createdAt: true,
          },
        },
        transactions: {
          orderBy: [{ createdAt: 'desc' }],
          select: {
            id: true,
            type: true,
            status: true,
            amount: true,
            currency: true,
            paymentMethod: true,
            providerRef: true,
            processedAt: true,
            createdAt: true,
          },
        },
      },
    });
  }

  async getOrdersReport(
    scope: AdminReportsScope,
    query: AdminOrdersReportQueryDto,
  ) {
    const where = this.buildOrderWhere(scope, query);
    const reportableStatuses = query.successfulOnly
      ? SUCCESSFUL_ORDER_STATUSES
      : REPORTABLE_ORDER_STATUSES;
    const recognizedWhere: Prisma.OrderWhereInput = {
      ...where,
      status: query.status
        ? reportableStatuses.includes(query.status)
          ? query.status
          : { in: [] }
        : { in: [...reportableStatuses] },
    };
    const [
      aggregate,
      recognizedAggregate,
      paymentMethodTotals,
      orderBreakdownRows,
      reportOrders,
      topItems,
      payoutRequests,
    ] = await this.prisma.$transaction([
      this.prisma.order.aggregate({
        where: recognizedWhere,
        _count: { id: true },
        _sum: { deliveryFee: true, discountAmount: true },
      }),
      this.prisma.order.aggregate({
        where: recognizedWhere,
        _count: { id: true },
        _sum: { totalAmount: true },
        _avg: { totalAmount: true },
      }),
      this.prisma.order.groupBy({
        by: ['paymentMethod'],
        orderBy: { paymentMethod: 'asc' },
        where: recognizedWhere,
        _count: { _all: true },
        _sum: { totalAmount: true },
      }),
      this.prisma.order.groupBy({
        by: ['status', 'orderType', 'paymentStatus'],
        where: recognizedWhere,
        orderBy: [{ status: 'asc' }, { orderType: 'asc' }],
        _count: { _all: true },
      }),
      this.prisma.order.findMany({
        where: recognizedWhere,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: ORDER_HISTORY_LIMIT,
        select: {
          id: true,
          createdAt: true,
          status: true,
          orderType: true,
          paymentMethod: true,
          paymentStatus: true,
          totalAmount: true,
          sourceGroupOrder: {
            select: { id: true },
          },
        },
      }),
      this.prisma.orderItem.groupBy({
        by: ['menuItemId'],
        where: {
          order: recognizedWhere,
        },
        _sum: { quantity: true, lineTotal: true },
        _max: { menuItemName: true },
        orderBy: [{ _sum: { quantity: 'desc' } }, { menuItemId: 'asc' }],
        take: 10,
      }),
      this.prisma.restaurantPayoutRequest.findMany({
        where: {
          ...(scope.tenantId ? { tenantId: scope.tenantId } : {}),
          ...(scope.restaurantId ? { restaurantId: scope.restaurantId } : {}),
          ...(scope.branchId ? { branchId: scope.branchId } : {}),
          ...(this.buildDateRange(query.fromDate, query.toDate, 'createdAt') ??
            {}),
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          createdAt: true,
          status: true,
          amount: true,
          currency: true,
          paidAt: true,
          paymentReference: true,
        },
      }),
    ]);

    const amountFor = (methods: readonly PaymentMethod[]) =>
      Number(
        paymentMethodTotals
          .filter((entry) => methods.includes(entry.paymentMethod))
          .reduce(
            (total, entry) => total + Number(entry._sum?.totalAmount ?? 0),
            0,
          )
          .toFixed(2),
      );

    const countFor = (methods: readonly PaymentMethod[]) =>
      paymentMethodTotals
        .filter((entry) => methods.includes(entry.paymentMethod))
        .reduce(
          (total, entry) =>
            total +
            (typeof entry._count === 'object'
              ? Number(entry._count?._all ?? 0)
              : 0),
          0,
        );
    const breakdownFor = (field: 'status' | 'orderType' | 'paymentStatus') => {
      const counts = new Map<string, number>();
      for (const row of orderBreakdownRows) {
        const key = row[field];
        const count =
          typeof row._count === 'object' ? Number(row._count?._all ?? 0) : 0;
        counts.set(key, (counts.get(key) ?? 0) + count);
      }
      return Array.from(counts.entries()).map(([key, count]) => ({
        key,
        count,
      }));
    };
    const statusBreakdown = breakdownFor('status');
    const statusCount = (status: OrderStatus) =>
      statusBreakdown.find((entry) => entry.key === status)?.count ?? 0;

    return {
      totalOrders: recognizedAggregate._count.id,
      successfulOrders: SUCCESSFUL_ORDER_STATUSES.reduce(
        (total, status) => total + statusCount(status),
        0,
      ),
      cancelledOrders: statusCount(OrderStatus.CANCELLED),
      rejectedOrders: statusCount(OrderStatus.REJECTED),
      totalRevenue: Number(recognizedAggregate._sum.totalAmount ?? 0),
      averageOrderValue: Number(recognizedAggregate._avg.totalAmount ?? 0),
      codAmount: amountFor([PaymentMethod.COD]),
      digitalAmount: amountFor(DIGITAL_PAYMENT_METHODS),
      offlineOrderCount: countFor(OFFLINE_PAYMENT_METHODS),
      offlineAmount: amountFor(OFFLINE_PAYMENT_METHODS),
      onlineOrderCount: countFor(DIGITAL_PAYMENT_METHODS),
      onlineAmount: amountFor(DIGITAL_PAYMENT_METHODS),
      paymentMethodSummary: paymentMethodTotals.map((entry) => ({
        paymentMethod: entry.paymentMethod,
        count:
          typeof entry._count === 'object'
            ? Number(entry._count?._all ?? 0)
            : 0,
        amount: Number(entry._sum?.totalAmount ?? 0),
      })),
      totalDeliveryFee: Number(aggregate._sum.deliveryFee ?? 0),
      totalDiscount: Number(aggregate._sum.discountAmount ?? 0),
      statusBreakdown,
      orderTypeBreakdown: breakdownFor('orderType'),
      paymentStatusBreakdown: breakdownFor('paymentStatus'),
      topItems: topItems.map((item) => ({
        menuItemId: item.menuItemId,
        menuItemName: item._max?.menuItemName ?? '-',
        quantity: Number(item._sum?.quantity ?? 0),
        revenue: Number(item._sum?.lineTotal ?? 0),
      })),
      orders: reportOrders.map((order) => ({
        id: order.id,
        createdAt: order.createdAt,
        status: order.status,
        orderType: order.orderType,
        paymentMethod: order.paymentMethod,
        paymentStatus: order.paymentStatus,
        totalAmount: Number(order.totalAmount),
        groupOrderId: order.sourceGroupOrder?.id ?? null,
      })),
      orderHistoryTruncated:
        recognizedAggregate._count.id > reportOrders.length,
      payoutActivity: payoutRequests.map((request) => ({
        id: request.id,
        requestedAt: request.createdAt,
        status: request.status,
        amount: Number(request.amount),
        currency: request.currency,
        paidAt: request.paidAt,
        paymentReference: request.paymentReference,
      })),
    };
  }

  async getFinancialReport(
    scope: AdminReportsScope,
    query: AdminFinancialReportQueryDto,
  ) {
    const orderWhere: Prisma.OrderWhereInput = {
      ...(scope.tenantId ? { tenantId: scope.tenantId } : {}),
      ...(scope.restaurantId ? { restaurantId: scope.restaurantId } : {}),
      ...(scope.branchId ? { branchId: scope.branchId } : {}),
      ...(this.buildDateRange(query.fromDate, query.toDate, 'createdAt') ?? {}),
      status: { in: SUCCESSFUL_ORDER_STATUSES },
    };
    const paymentWhere: Prisma.PaymentTransactionWhereInput = {
      ...(scope.tenantId ? { tenantId: scope.tenantId } : {}),
      ...(scope.restaurantId ? { restaurantId: scope.restaurantId } : {}),
      ...(scope.branchId ? { branchId: scope.branchId } : {}),
      ...(this.buildDateRange(query.fromDate, query.toDate, 'createdAt') ?? {}),
    };

    const [
      ordersAggregate,
      paidCharges,
      paidRefunds,
      failedPayments,
      paidOrders,
      paidChargesByMethod,
      paidRefundsByMethod,
      successfulOrdersByMethod,
    ] = await this.prisma.$transaction([
      this.prisma.order.aggregate({
        where: orderWhere,
        _count: { id: true },
        _sum: {
          totalAmount: true,
          taxAmount: true,
          deliveryFee: true,
          discountAmount: true,
        },
        _avg: { totalAmount: true },
      }),
      this.prisma.paymentTransaction.aggregate({
        where: {
          ...paymentWhere,
          type: PaymentTransactionType.CHARGE,
          status: PaymentStatus.PAID,
        },
        _sum: { amount: true },
      }),
      this.prisma.paymentTransaction.aggregate({
        where: {
          ...paymentWhere,
          type: PaymentTransactionType.REFUND,
          status: PaymentStatus.REFUNDED,
        },
        _sum: { amount: true },
      }),
      this.prisma.paymentTransaction.count({
        where: {
          ...paymentWhere,
          status: PaymentStatus.FAILED,
        },
      }),
      this.prisma.order.count({
        where: { ...orderWhere, paymentStatus: PaymentStatus.PAID },
      }),
      this.prisma.paymentTransaction.groupBy({
        by: ['paymentMethod'],
        orderBy: { paymentMethod: 'asc' },
        where: {
          ...paymentWhere,
          type: PaymentTransactionType.CHARGE,
          status: PaymentStatus.PAID,
        },
        _sum: { amount: true },
      }),
      this.prisma.paymentTransaction.groupBy({
        by: ['paymentMethod'],
        orderBy: { paymentMethod: 'asc' },
        where: {
          ...paymentWhere,
          type: PaymentTransactionType.REFUND,
          status: PaymentStatus.REFUNDED,
        },
        _sum: { amount: true },
      }),
      this.prisma.order.groupBy({
        by: ['paymentMethod'],
        orderBy: { paymentMethod: 'asc' },
        where: orderWhere,
        _sum: { totalAmount: true },
      }),
    ]);

    const refundedByMethod = new Map(
      paidRefundsByMethod.map((entry) => [
        entry.paymentMethod,
        Number(entry._sum?.amount ?? 0),
      ]),
    );
    const paymentMethodRevenue = paidChargesByMethod.map((entry) => {
      const received = Number(entry._sum?.amount ?? 0);
      const refunded = refundedByMethod.get(entry.paymentMethod) ?? 0;

      return {
        paymentMethod: entry.paymentMethod,
        received,
        refunded,
        netReceived: Number(Math.max(received - refunded, 0).toFixed(2)),
      };
    });
    const netAmountFor = (paymentMethod: PaymentMethod) =>
      paymentMethodRevenue.find(
        (entry) => entry.paymentMethod === paymentMethod,
      )?.netReceived ?? 0;
    const codAmount = Number(
      (successfulOrdersByMethod ?? []).find(
        (entry) => entry.paymentMethod === PaymentMethod.COD,
      )?._sum?.totalAmount ?? 0,
    );
    const stripeAmount = netAmountFor(PaymentMethod.STRIPE);
    const paypalAmount = netAmountFor(PaymentMethod.PAYPAL);

    return {
      totalOrders: ordersAggregate._count.id,
      paidOrders,
      grossRevenue: Number(ordersAggregate._sum.totalAmount ?? 0),
      paidRevenue: Number(paidCharges._sum.amount ?? 0),
      refundedAmount: Number(paidRefunds._sum.amount ?? 0),
      failedPayments,
      averageOrderValue: Number(ordersAggregate._avg.totalAmount ?? 0),
      totalTax: Number(ordersAggregate._sum.taxAmount ?? 0),
      totalDeliveryFee: Number(ordersAggregate._sum.deliveryFee ?? 0),
      totalDiscount: Number(ordersAggregate._sum.discountAmount ?? 0),
      codAmount,
      onlineAmount: Number((stripeAmount + paypalAmount).toFixed(2)),
      stripeAmount,
      paypalAmount,
      paymentMethodRevenue,
      netRevenue: Number(
        (
          Number(paidCharges._sum.amount ?? 0) -
          Number(paidRefunds._sum.amount ?? 0)
        ).toFixed(2),
      ),
    };
  }

  private buildOrderWhere(
    scope: AdminReportsScope,
    query: AdminExportOrdersCsvQueryDto,
  ) {
    return {
      ...(scope.tenantId ? { tenantId: scope.tenantId } : {}),
      ...(scope.restaurantId ? { restaurantId: scope.restaurantId } : {}),
      ...(scope.branchId ? { branchId: scope.branchId } : {}),
      ...(query.branchId ? { branchId: query.branchId } : {}),
      ...(query.status
        ? { status: query.status }
        : query.successfulOnly
          ? { status: { in: SUCCESSFUL_ORDER_STATUSES } }
          : query.excludeStatus
            ? { status: { not: query.excludeStatus } }
            : {}),
      ...(query.orderType ? { orderType: query.orderType } : {}),
      ...(query.paymentStatus ? { paymentStatus: query.paymentStatus } : {}),
      ...(query.kind === 'group-orders'
        ? { sourceGroupOrder: { isNot: null } }
        : query.kind === 'order'
          ? { sourceGroupOrder: { is: null } }
          : {}),
      ...(this.buildDateRange(query.fromDate, query.toDate, 'createdAt') ?? {}),
      ...(this.buildDateRange(
        query.orderTimeFrom,
        query.orderTimeTo,
        'orderTime',
      ) ?? {}),
      ...(query.isScheduled !== undefined
        ? { isScheduled: query.isScheduled }
        : {}),
    } satisfies Prisma.OrderWhereInput;
  }

  private buildDateRange(
    fromDate: string | undefined,
    toDate: string | undefined,
    field: string,
  ) {
    if (!fromDate && !toDate) {
      return undefined;
    }

    return {
      [field]: {
        ...(fromDate ? { gte: this.parseDateBoundary(fromDate, false) } : {}),
        ...(toDate ? { lte: this.parseDateBoundary(toDate, true) } : {}),
      },
    };
  }

  private parseDateBoundary(value: string, endOfDay: boolean) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      return new Date(
        `${value}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}Z`,
      );
    }

    return new Date(value);
  }

  private buildCampaignTypeWhere(
    type: 'coupons' | 'promotions' | 'happy-hours',
  ) {
    if (type === 'happy-hours') {
      return {
        kind: CouponCampaignKind.HAPPY_HOUR,
      } satisfies Prisma.CouponWhereInput;
    }

    if (type === 'coupons') {
      return {
        kind: CouponCampaignKind.PROMOTION,
        autoApply: false,
        NOT: { discountType: CouponDiscountType.FIXED_PRICE },
      } satisfies Prisma.CouponWhereInput;
    }

    return {
      kind: CouponCampaignKind.PROMOTION,
      autoApply: true,
      NOT: { discountType: CouponDiscountType.FIXED_PRICE },
    } satisfies Prisma.CouponWhereInput;
  }

  private countByField<T extends Record<string, string>>(
    items: T[],
    field: keyof T,
  ) {
    const counts = new Map<string, number>();
    for (const item of items) {
      const key = item[field];
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }

    return Array.from(counts.entries()).map(([key, count]) => ({
      key,
      count,
    }));
  }

  private buildTopItems(
    items: Array<{
      menuItemId: string;
      menuItemName: string;
      quantity: number;
      lineTotal: Prisma.Decimal;
    }>,
  ) {
    const map = new Map<
      string,
      {
        menuItemId: string;
        menuItemName: string;
        quantity: number;
        revenue: number;
      }
    >();

    for (const item of items) {
      const existing = map.get(item.menuItemId) ?? {
        menuItemId: item.menuItemId,
        menuItemName: item.menuItemName,
        quantity: 0,
        revenue: 0,
      };

      existing.quantity += item.quantity;
      existing.revenue += Number(item.lineTotal);
      map.set(item.menuItemId, existing);
    }

    return Array.from(map.values())
      .sort(
        (left, right) =>
          right.quantity - left.quantity || right.revenue - left.revenue,
      )
      .slice(0, 10);
  }
}
