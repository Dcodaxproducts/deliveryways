import { Injectable } from '@nestjs/common';
import {
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  PaymentTransactionType,
  Prisma,
  PrismaClient,
  WinOrderExportState,
} from '@prisma/client';
import { PrismaTx } from '../../common/types';
import { PrismaService } from '../../database';
import { SUCCESSFUL_ORDER_STATUSES } from '../../common/utils/successful-order-statuses';
import { ListOrdersDto } from './dto';
import { IntegrationScope } from './orders-integration.port';

export interface BatchOrderAccessScope {
  tenantId?: string;
  restaurantIds?: string[];
  branchIds?: string[];
}

export interface BatchAcceptOrderInput {
  orderId: string;
  orderTime: Date;
}

export interface BatchAcceptOrderResult {
  orderId: string;
  outcome: 'UPDATED' | 'ALREADY_APPLIED' | 'FAILED';
  status?: OrderStatus;
  orderTime?: Date | null;
  updatedAt?: Date;
  code?:
    | 'ORDER_NOT_FOUND_OR_FORBIDDEN'
    | 'INVALID_STATUS'
    | 'ORDER_TIME_CONFLICT'
    | 'CONCURRENT_MODIFICATION'
    | 'BATCH_ABORTED';
  currentStatus?: OrderStatus;
}

export interface BatchAcceptOrdersResult {
  committed: boolean;
  results: BatchAcceptOrderResult[];
}

class BatchAcceptConcurrencyError extends Error {
  constructor(readonly orderId: string) {
    super('Order changed while the acceptance batch was being committed');
  }
}

@Injectable()
export class OrdersRepository {
  static adapt(candidate: OrdersRepository): OrdersRepository {
    if (typeof candidate.findBranch === 'function') return candidate;

    const client = candidate as unknown as PrismaService;
    return Object.assign(candidate, {
      transaction: <T>(operation: (tx: PrismaTx) => Promise<T>) =>
        client.$transaction(operation),
      findBranch: (args: Prisma.BranchFindFirstArgs) =>
        client.branch.findFirst(args),
      findMenuItems: (args: Prisma.MenuItemFindManyArgs) =>
        client.menuItem.findMany?.(args) ?? Promise.resolve([]),
      supportsBulkMenuItemLookup: () =>
        typeof client.menuItem.findMany === 'function',
      findMenuItem: (args: Prisma.MenuItemFindFirstArgs) =>
        client.menuItem.findFirst(args),
      findRestaurant: (args: Prisma.RestaurantFindFirstArgs) =>
        client.restaurant.findFirst(args),
      findUniqueRestaurant: (args: Prisma.RestaurantFindUniqueArgs) =>
        client.restaurant.findUnique(args),
      findRestaurantMenu: (args: Prisma.RestaurantMenuFindFirstArgs) =>
        client.restaurantMenu.findFirst(args),
      findAddress: (args: Prisma.AddressFindFirstArgs) =>
        client.address.findFirst(args),
      findUser: (args: Prisma.UserFindFirstArgs) => client.user.findFirst(args),
      findServiceChargeSettings: () =>
        client.globalSetting?.findUnique({
          where: { scopeKey: 'GLOBAL' },
          select: {
            serviceChargeEnabled: true,
            serviceChargeType: true,
            serviceChargeValue: true,
          },
        }),
      findGlobalTaxSettings: () =>
        client.globalSetting?.findUnique({
          where: { scopeKey: 'GLOBAL' },
          select: { taxTypes: true, globalTaxPercentage: true },
        }) ?? Promise.resolve(null),
      createPaymentTransaction: (
        tx: PrismaTx,
        args: Prisma.PaymentTransactionCreateArgs,
      ) => tx.paymentTransaction.create(args),
      createAddress: (tx: PrismaTx, args: Prisma.AddressCreateArgs) =>
        tx.address.create(args),
      findProfile: (tx: PrismaTx, args: Prisma.ProfileFindUniqueArgs) =>
        tx.profile.findUnique(args),
      upsertProfile: (tx: PrismaTx, args: Prisma.ProfileUpsertArgs) =>
        tx.profile.upsert(args),
      countOrders: (tx: PrismaTx, args: Prisma.OrderCountArgs) =>
        tx.order.count(args),
    }) as OrdersRepository;
  }

  constructor(private readonly prisma: PrismaService) {}

  transaction<T>(operation: (tx: PrismaTx) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(operation);
  }

  findBranch<T extends Prisma.BranchFindFirstArgs>(
    args: T,
  ): Promise<Prisma.Result<PrismaClient['branch'], T, 'findFirst'>> {
    return this.prisma.branch.findFirst(args) as Promise<
      Prisma.Result<PrismaClient['branch'], T, 'findFirst'>
    >;
  }

  findMenuItems<T extends Prisma.MenuItemFindManyArgs>(
    args: T,
  ): Promise<Prisma.Result<PrismaClient['menuItem'], T, 'findMany'>> {
    return this.prisma.menuItem.findMany(args) as Promise<
      Prisma.Result<PrismaClient['menuItem'], T, 'findMany'>
    >;
  }

  supportsBulkMenuItemLookup() {
    return typeof this.prisma.menuItem.findMany === 'function';
  }

  findMenuItem<T extends Prisma.MenuItemFindFirstArgs>(
    args: T,
  ): Promise<Prisma.Result<PrismaClient['menuItem'], T, 'findFirst'>> {
    return this.prisma.menuItem.findFirst(args) as Promise<
      Prisma.Result<PrismaClient['menuItem'], T, 'findFirst'>
    >;
  }

  findRestaurant<T extends Prisma.RestaurantFindFirstArgs>(
    args: T,
  ): Promise<Prisma.Result<PrismaClient['restaurant'], T, 'findFirst'>> {
    return this.prisma.restaurant.findFirst(args) as Promise<
      Prisma.Result<PrismaClient['restaurant'], T, 'findFirst'>
    >;
  }

  findUniqueRestaurant<T extends Prisma.RestaurantFindUniqueArgs>(
    args: T,
  ): Promise<Prisma.Result<PrismaClient['restaurant'], T, 'findUnique'>> {
    return this.prisma.restaurant.findUnique(args) as Promise<
      Prisma.Result<PrismaClient['restaurant'], T, 'findUnique'>
    >;
  }

  findRestaurantMenu<T extends Prisma.RestaurantMenuFindFirstArgs>(
    args: T,
  ): Promise<Prisma.Result<PrismaClient['restaurantMenu'], T, 'findFirst'>> {
    return this.prisma.restaurantMenu.findFirst(args) as Promise<
      Prisma.Result<PrismaClient['restaurantMenu'], T, 'findFirst'>
    >;
  }

  findAddress<T extends Prisma.AddressFindFirstArgs>(
    args: T,
  ): Promise<Prisma.Result<PrismaClient['address'], T, 'findFirst'>> {
    return this.prisma.address.findFirst(args) as Promise<
      Prisma.Result<PrismaClient['address'], T, 'findFirst'>
    >;
  }

  findUser<T extends Prisma.UserFindFirstArgs>(
    args: T,
  ): Promise<Prisma.Result<PrismaClient['user'], T, 'findFirst'>> {
    return this.prisma.user.findFirst(args) as Promise<
      Prisma.Result<PrismaClient['user'], T, 'findFirst'>
    >;
  }

  async findServiceChargeSettings() {
    const delegate = (
      this.prisma as unknown as {
        globalSetting?: PrismaClient['globalSetting'];
      }
    ).globalSetting;
    if (!delegate) return undefined;
    return delegate.findUnique({
      where: { scopeKey: 'GLOBAL' },
      select: {
        serviceChargeEnabled: true,
        serviceChargeType: true,
        serviceChargeValue: true,
      },
    });
  }

  async findGlobalTaxSettings() {
    const delegate = (
      this.prisma as unknown as {
        globalSetting?: PrismaClient['globalSetting'];
      }
    ).globalSetting;
    if (!delegate) return null;
    return delegate.findUnique({
      where: { scopeKey: 'GLOBAL' },
      select: { taxTypes: true, globalTaxPercentage: true },
    });
  }

  createPaymentTransaction(
    tx: PrismaTx,
    args: Prisma.PaymentTransactionCreateArgs,
  ) {
    return tx.paymentTransaction.create(args);
  }

  createAddress(tx: PrismaTx, args: Prisma.AddressCreateArgs) {
    return tx.address.create(args);
  }

  findProfile(tx: PrismaTx, args: Prisma.ProfileFindUniqueArgs) {
    return tx.profile.findUnique(args);
  }

  upsertProfile(tx: PrismaTx, args: Prisma.ProfileUpsertArgs) {
    return tx.profile.upsert(args);
  }

  countOrders(tx: PrismaTx, args: Prisma.OrderCountArgs) {
    return tx.order.count(args);
  }

  private client(tx?: PrismaTx): PrismaClient | PrismaTx {
    return tx ?? this.prisma;
  }

  private buildSearchFilter(search?: string): Prisma.OrderWhereInput {
    const trimmedSearch = search?.trim();

    if (!trimmedSearch) {
      return {};
    }

    const customerNameTerms = trimmedSearch
      .split(/\s+/)
      .filter((term) => term.length > 0);

    return {
      OR: [
        { id: { contains: trimmedSearch, mode: 'insensitive' } },
        {
          customer: {
            is: {
              email: { contains: trimmedSearch, mode: 'insensitive' },
            },
          },
        },
        {
          customer: {
            is: {
              profile: {
                is: {
                  AND: customerNameTerms.map((term) => ({
                    OR: [
                      { firstName: { contains: term, mode: 'insensitive' } },
                      { lastName: { contains: term, mode: 'insensitive' } },
                    ],
                  })),
                },
              },
            },
          },
        },
      ],
    };
  }

  async create(data: Prisma.OrderCreateInput, tx: PrismaTx) {
    return tx.order.create({
      data,
      include: {
        items: true,
        coupon: true,
      },
    });
  }

  async findIntegrationExportCandidates(
    scope: IntegrationScope,
    limit: number,
    createdFrom: Date,
  ) {
    return this.prisma.order.findMany({
      where: {
        tenantId: scope.tenantId,
        restaurantId: scope.restaurantId,
        branchId: scope.branchId,
        status: { in: [OrderStatus.PLACED, OrderStatus.CONFIRMED] },
        createdAt: { gte: createdFrom },
        winOrderExports: {
          none: { state: WinOrderExportState.ACKNOWLEDGED },
        },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: limit,
      include: {
        customer: {
          select: {
            email: true,
            profile: {
              select: { firstName: true, lastName: true, phone: true },
            },
          },
        },
        deliveryAddress: {
          select: {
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
          include: {
            menuItem: { select: { taxPercentage: true } },
          },
        },
        transactions: {
          where: { type: PaymentTransactionType.CHARGE },
          orderBy: [{ createdAt: 'desc' }],
          take: 1,
          select: { providerRef: true, currency: true },
        },
      },
    });
  }

  async findIntegrationOrder(id: string, scope: IntegrationScope) {
    return this.prisma.order.findFirst({
      where: {
        id,
        tenantId: scope.tenantId,
        restaurantId: scope.restaurantId,
        branchId: scope.branchId,
      },
      select: { id: true, orderType: true, status: true, orderTime: true },
    });
  }

  async updateIntegrationStatus(
    id: string,
    scope: IntegrationScope,
    expectedStatus: OrderStatus,
    status: OrderStatus,
    orderTime?: Date,
  ) {
    return this.prisma.order.updateMany({
      where: {
        id,
        tenantId: scope.tenantId,
        restaurantId: scope.restaurantId,
        branchId: scope.branchId,
        status: expectedStatus,
      },
      data: {
        status,
        orderTime,
        deliveredAt:
          status === OrderStatus.DELIVERED ||
          status === OrderStatus.PICKED_UP ||
          status === OrderStatus.SERVED
            ? new Date()
            : undefined,
      },
    });
  }

  async updateIntegrationEstimate(
    id: string,
    scope: IntegrationScope,
    estimate: {
      estimatedPreparationMinutes?: number;
      estimatedCompletionAt?: Date;
    },
  ) {
    if (
      estimate.estimatedPreparationMinutes === undefined &&
      estimate.estimatedCompletionAt === undefined
    ) {
      return;
    }

    await this.prisma.order.updateMany({
      where: {
        id,
        tenantId: scope.tenantId,
        restaurantId: scope.restaurantId,
        branchId: scope.branchId,
      },
      data: estimate,
    });
  }

  async findById(id: string) {
    return this.prisma.order.findUnique({
      where: { id },
      include: {
        items: {
          include: {
            menuItem: {
              select: {
                id: true,
                slug: true,
                imageUrl: true,
                category: {
                  select: { id: true, name: true, imageUrl: true },
                },
              },
            },
          },
          orderBy: [{ createdAt: 'asc' }],
        },
        coupon: { select: { id: true, code: true, title: true } },
        restaurant: {
          select: {
            id: true,
            name: true,
            slug: true,
            logoUrl: true,
            coverImage: true,
          },
        },
        branch: {
          select: {
            id: true,
            name: true,
            logoUrl: true,
            coverImage: true,
            settings: true,
          },
        },
        customer: {
          select: {
            id: true,
            email: true,
            isGuest: true,
            profile: {
              select: {
                firstName: true,
                lastName: true,
                phone: true,
                avatarUrl: true,
                metadata: true,
              },
            },
          },
        },
        deliveryAddress: {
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
        },
        deliveryman: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            phone: true,
            status: true,
            vehicleType: true,
            vehicleNumber: true,
            currentLat: true,
            currentLng: true,
            locationUpdatedAt: true,
          },
        },
        transactions: {
          orderBy: [{ createdAt: 'desc' }],
          select: {
            id: true,
            paymentMethod: true,
            type: true,
            status: true,
            amount: true,
            currency: true,
            providerRef: true,
            note: true,
            processedAt: true,
            createdAt: true,
          },
        },
        sourceGroupOrder: {
          select: {
            id: true,
            inviteCode: true,
            hostUserId: true,
            status: true,
            participants: {
              orderBy: [{ joinedAt: 'asc' }],
              select: {
                id: true,
                userId: true,
                isHost: true,
                status: true,
                joinedAt: true,
                leftAt: true,
                user: {
                  select: {
                    id: true,
                    email: true,
                    isGuest: true,
                    profile: {
                      select: {
                        firstName: true,
                        lastName: true,
                        phone: true,
                        avatarUrl: true,
                      },
                    },
                  },
                },
              },
            },
            items: {
              orderBy: [{ createdAt: 'asc' }],
              select: {
                id: true,
                participantId: true,
                menuItemId: true,
                variationId: true,
                quantity: true,
                note: true,
                modifiers: true,
                createdAt: true,
                updatedAt: true,
              },
            },
          },
        },
      },
    });
  }

  async findReviewContextById(id: string) {
    return this.prisma.order.findUnique({
      where: { id },
      select: {
        id: true,
        tenantId: true,
        restaurantId: true,
        branchId: true,
        customerId: true,
        orderType: true,
        status: true,
        review: {
          select: { id: true },
        },
      },
    });
  }

  async createReview(data: Prisma.OrderReviewCreateInput) {
    return this.prisma.orderReview.create({
      data,
      select: {
        id: true,
        orderId: true,
        rating: true,
        comment: true,
        createdAt: true,
        updatedAt: true,
      },
    });
  }

  async findRealtimeSummaryById(id: string) {
    return this.prisma.order.findUnique({
      where: { id },
      select: {
        id: true,
        tenantId: true,
        restaurantId: true,
        branchId: true,
        status: true,
        orderType: true,
        paymentStatus: true,
        totalAmount: true,
        createdAt: true,
        updatedAt: true,
      },
    });
  }

  async findTrackingById(id: string) {
    return this.prisma.order.findUnique({
      where: { id },
      select: {
        id: true,
        tenantId: true,
        restaurantId: true,
        branchId: true,
        customerId: true,
        deliveryAddressId: true,
        deliverymanId: true,
        orderType: true,
        paymentStatus: true,
        paymentMethod: true,
        orderTime: true,
        isScheduled: true,
        status: true,
        assignedAt: true,
        deliveredAt: true,
        paidAt: true,
        cancelledAt: true,
        customerNote: true,
        createdAt: true,
        updatedAt: true,
        branch: {
          select: {
            id: true,
            name: true,
            logoUrl: true,
            coverImage: true,
          },
        },
        deliveryAddress: {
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
        },
        deliveryman: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            phone: true,
            status: true,
            vehicleType: true,
            vehicleNumber: true,
            currentLat: true,
            currentLng: true,
            locationUpdatedAt: true,
          },
        },
      },
    });
  }

  async list(
    restaurantId: string | undefined,
    query: ListOrdersDto,
    customerId?: string,
    deliverymanId?: string,
    excludeUnpaidOnlinePending = false,
  ) {
    const where: Prisma.OrderWhereInput = {
      ...(restaurantId ? { restaurantId } : {}),
      ...(query.branchId ? { branchId: query.branchId } : {}),
      ...(query.status
        ? { status: query.status }
        : query.successfulOnly
          ? { status: { in: SUCCESSFUL_ORDER_STATUSES } }
          : query.excludeStatus
            ? { status: { not: query.excludeStatus } }
            : {}),
      ...(query.orderType ? { orderType: query.orderType } : {}),
      ...(query.createdFrom || query.createdTo
        ? {
            createdAt: {
              ...(query.createdFrom
                ? { gte: new Date(query.createdFrom) }
                : {}),
              ...(query.createdTo ? { lte: new Date(query.createdTo) } : {}),
            },
          }
        : {}),
      ...(query.orderTimeFrom || query.orderTimeTo
        ? {
            orderTime: {
              ...(query.orderTimeFrom
                ? { gte: new Date(query.orderTimeFrom) }
                : {}),
              ...(query.orderTimeTo
                ? { lte: new Date(query.orderTimeTo) }
                : {}),
            },
          }
        : {}),
      ...(query.isScheduled !== undefined
        ? { isScheduled: query.isScheduled }
        : {}),
      ...(customerId ? { customerId } : {}),
      ...(deliverymanId ? { deliverymanId } : {}),
      ...(excludeUnpaidOnlinePending
        ? {
            NOT: {
              paymentMethod: {
                in: [PaymentMethod.STRIPE, PaymentMethod.PAYPAL],
              },
              status: OrderStatus.PAYMENT_PENDING,
              paymentStatus: PaymentStatus.PENDING,
            },
          }
        : {}),
      ...this.buildSearchFilter(query.search),
      ...(query.kind === 'group-orders'
        ? { sourceGroupOrder: { isNot: null } }
        : query.kind === 'order'
          ? { sourceGroupOrder: { is: null } }
          : {}),
    };

    const [items, total] = await this.prisma.$transaction([
      this.prisma.order.findMany({
        where,
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        orderBy: {
          [query.sortBy]: query.sortOrder.toLowerCase() as 'asc' | 'desc',
        },
        include: {
          restaurant: {
            select: {
              id: true,
              name: true,
              slug: true,
              logoUrl: true,
              coverImage: true,
            },
          },
          branch: {
            select: { id: true, name: true, logoUrl: true, coverImage: true },
          },
          coupon: { select: { id: true, code: true, title: true } },
          customer: {
            select: {
              id: true,
              email: true,
              isGuest: true,
              profile: {
                select: {
                  firstName: true,
                  lastName: true,
                  phone: true,
                  avatarUrl: true,
                  metadata: true,
                },
              },
            },
          },
          deliveryAddress: {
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
          },
          deliveryman: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              phone: true,
              status: true,
            },
          },
          items: {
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
              menuItem: {
                select: {
                  imageUrl: true,
                },
              },
            },
            orderBy: [{ createdAt: 'asc' }],
          },
          sourceGroupOrder: {
            select: {
              id: true,
              inviteCode: true,
              hostUserId: true,
              status: true,
              participants: {
                orderBy: [{ joinedAt: 'asc' }],
                select: {
                  id: true,
                  userId: true,
                  isHost: true,
                  status: true,
                  joinedAt: true,
                  leftAt: true,
                  user: {
                    select: {
                      id: true,
                      email: true,
                      isGuest: true,
                      profile: {
                        select: {
                          firstName: true,
                          lastName: true,
                          phone: true,
                          avatarUrl: true,
                        },
                      },
                    },
                  },
                },
              },
              items: {
                orderBy: [{ createdAt: 'asc' }],
                select: {
                  id: true,
                  participantId: true,
                  menuItemId: true,
                  variationId: true,
                  quantity: true,
                  note: true,
                  modifiers: true,
                  createdAt: true,
                  updatedAt: true,
                },
              },
            },
          },
        },
      }),
      this.prisma.order.count({ where }),
    ]);

    return { items, total };
  }

  async updateStatus(
    id: string,
    status: OrderStatus,
    orderTime?: Date,
    tx?: PrismaTx,
  ) {
    return this.client(tx).order.update({
      where: { id },
      data: {
        status,
        orderTime,
        deliveredAt:
          status === OrderStatus.DELIVERED ||
          status === OrderStatus.PICKED_UP ||
          status === OrderStatus.SERVED
            ? new Date()
            : undefined,
      },
    });
  }

  async confirmPlacedOrder(id: string, orderTime: Date) {
    const result = await this.prisma.order.updateMany({
      where: { id, status: OrderStatus.PLACED },
      data: { status: OrderStatus.CONFIRMED, orderTime },
    });

    if (result.count === 0) {
      return null;
    }

    return this.findById(id);
  }

  async acceptPlacedOrdersAtomically(
    inputs: BatchAcceptOrderInput[],
    scope: BatchOrderAccessScope,
  ): Promise<BatchAcceptOrdersResult> {
    const orderIds = inputs.map((input) => input.orderId);
    const scopedWhere: Prisma.OrderWhereInput = {
      id: { in: orderIds },
      ...(scope.tenantId ? { tenantId: scope.tenantId } : {}),
      ...(scope.restaurantIds
        ? { restaurantId: { in: scope.restaurantIds } }
        : {}),
      ...(scope.branchIds ? { branchId: { in: scope.branchIds } } : {}),
    };

    try {
      return await this.prisma.$transaction(
        async (tx) => {
          const currentOrders = await tx.order.findMany({
            where: scopedWhere,
            select: {
              id: true,
              status: true,
              orderTime: true,
              updatedAt: true,
            },
          });
          const currentById = new Map(
            currentOrders.map((order) => [order.id, order]),
          );
          const failures = new Map<
            string,
            Exclude<BatchAcceptOrderResult['code'], undefined>
          >();

          for (const input of inputs) {
            const current = currentById.get(input.orderId);
            if (!current) {
              failures.set(input.orderId, 'ORDER_NOT_FOUND_OR_FORBIDDEN');
              continue;
            }
            if (current.status === OrderStatus.PLACED) {
              continue;
            }
            if (current.status !== OrderStatus.CONFIRMED) {
              failures.set(input.orderId, 'INVALID_STATUS');
              continue;
            }
            if (current.orderTime?.getTime() !== input.orderTime.getTime()) {
              failures.set(input.orderId, 'ORDER_TIME_CONFLICT');
            }
          }

          if (failures.size > 0) {
            return {
              committed: false,
              results: inputs.map((input) => {
                const current = currentById.get(input.orderId);
                return {
                  orderId: input.orderId,
                  outcome: 'FAILED' as const,
                  code: failures.get(input.orderId) ?? 'BATCH_ABORTED',
                  currentStatus: current?.status,
                  orderTime: current?.orderTime,
                  updatedAt: current?.updatedAt,
                };
              }),
            };
          }

          const changedIds = new Set<string>();
          for (const input of inputs) {
            const current = currentById.get(input.orderId);
            if (current?.status === OrderStatus.CONFIRMED) {
              continue;
            }
            const updated = await tx.order.updateMany({
              where: {
                ...scopedWhere,
                id: input.orderId,
                status: OrderStatus.PLACED,
              },
              data: {
                status: OrderStatus.CONFIRMED,
                orderTime: input.orderTime,
              },
            });
            if (updated.count !== 1) {
              throw new BatchAcceptConcurrencyError(input.orderId);
            }
            changedIds.add(input.orderId);
          }

          const committedOrders = await tx.order.findMany({
            where: scopedWhere,
            select: {
              id: true,
              status: true,
              orderTime: true,
              updatedAt: true,
            },
          });
          const committedById = new Map(
            committedOrders.map((order) => [order.id, order]),
          );

          return {
            committed: true,
            results: inputs.map((input) => {
              const order = committedById.get(input.orderId);
              return {
                orderId: input.orderId,
                outcome: changedIds.has(input.orderId)
                  ? ('UPDATED' as const)
                  : ('ALREADY_APPLIED' as const),
                status: order?.status,
                orderTime: order?.orderTime,
                updatedAt: order?.updatedAt,
              };
            }),
          };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2034'
      ) {
        return {
          committed: false,
          results: inputs.map((input) => ({
            orderId: input.orderId,
            outcome: 'FAILED',
            code: 'CONCURRENT_MODIFICATION',
          })),
        };
      }
      if (!(error instanceof BatchAcceptConcurrencyError)) {
        throw error;
      }
      return {
        committed: false,
        results: inputs.map((input) => ({
          orderId: input.orderId,
          outcome: 'FAILED',
          code:
            input.orderId === error.orderId
              ? 'CONCURRENT_MODIFICATION'
              : 'BATCH_ABORTED',
        })),
      };
    }
  }

  async completeStatusAndSettlePendingPayment(
    id: string,
    status: OrderStatus,
    orderTime?: Date,
  ) {
    const settledAt = new Date();

    return this.prisma.$transaction(async (tx) => {
      const order = await tx.order.update({
        where: { id },
        data: {
          status,
          orderTime,
          isScheduled: orderTime ? orderTime.getTime() > Date.now() : undefined,
          deliveredAt: settledAt,
          paymentStatus: PaymentStatus.PAID,
          paidAt: settledAt,
        },
      });

      await tx.paymentTransaction.updateMany({
        where: {
          orderId: id,
          type: 'CHARGE',
          status: PaymentStatus.PENDING,
        },
        data: {
          status: PaymentStatus.PAID,
          processedAt: settledAt,
        },
      });

      return order;
    });
  }

  async assignDeliveryman(id: string, deliverymanId: string, tx?: PrismaTx) {
    return this.client(tx).order.update({
      where: { id },
      data: {
        deliveryman: { connect: { id: deliverymanId } },
        assignedAt: new Date(),
        status: OrderStatus.OUT_FOR_DELIVERY,
      },
      include: {
        branch: { select: { id: true, name: true } },
        deliveryman: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            phone: true,
            status: true,
          },
        },
      },
    });
  }

  async cancel(
    id: string,
    cancelledByUserId: string,
    previousStatus: OrderStatus,
    tx?: PrismaTx,
  ) {
    const client = this.client(tx);
    const result = await client.order.updateMany({
      where: { id, status: previousStatus },
      data: {
        status: OrderStatus.CANCELLED,
        statusBeforeCancellation: previousStatus,
        cancelledAt: new Date(),
        cancelledByUserId,
      },
    });

    if (result.count === 0) {
      return null;
    }

    return client.order.findUnique({ where: { id } });
  }

  async lockForCancellation(id: string, tx: PrismaTx) {
    await tx.$queryRaw(Prisma.sql`
      SELECT id
      FROM orders
      WHERE id = ${id}
      FOR UPDATE
    `);

    return tx.order.findUnique({
      where: { id },
      select: {
        id: true,
        restaurantId: true,
        branchId: true,
        customerId: true,
        orderType: true,
        status: true,
        paymentStatus: true,
      },
    });
  }

  async uncancel(id: string, status: OrderStatus, tx?: PrismaTx) {
    return this.client(tx).order.update({
      where: { id },
      data: {
        status,
        statusBeforeCancellation: null,
        cancelledAt: null,
        cancelledByUserId: null,
      },
    });
  }
}
