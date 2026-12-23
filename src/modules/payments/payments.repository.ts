import { Injectable } from '@nestjs/common';
import {
  PaymentStatus,
  PaymentMethod,
  Prisma,
  PrismaClient,
  PaymentTransactionType,
} from '@prisma/client';
import { PrismaTx } from '../../common/types';
import { PrismaService } from '../../database';
import { ListPaymentsDto } from './dto';

@Injectable()
export class PaymentsRepository {
  constructor(private readonly prisma: PrismaService) {}

  transaction<T>(
    work: (tx: PrismaTx) => Promise<T>,
    options?: {
      maxWait?: number;
      timeout?: number;
      isolationLevel?: Prisma.TransactionIsolationLevel;
    },
  ): Promise<T> {
    return this.prisma.$transaction(work, options);
  }

  $transaction<T>(
    work: (tx: PrismaTx) => Promise<T>,
    options?: {
      maxWait?: number;
      timeout?: number;
      isolationLevel?: Prisma.TransactionIsolationLevel;
    },
  ): Promise<T> {
    return this.prisma.$transaction(work, options);
  }

  get tenantSubscription() {
    return this.prisma.tenantSubscription;
  }

  get paymentTransaction() {
    return this.prisma.paymentTransaction;
  }

  get order() {
    return this.prisma.order;
  }

  get branch() {
    return this.prisma.branch;
  }

  get user() {
    return this.prisma.user;
  }

  get restaurant() {
    return this.prisma.restaurant;
  }

  get restaurantWalletTransaction() {
    return this.prisma.restaurantWalletTransaction;
  }

  get walletAccount() {
    return this.prisma.walletAccount;
  }

  get automaticPayoutTransfer() {
    return this.prisma.automaticPayoutTransfer;
  }

  get restaurantPayoutRequest() {
    return this.prisma.restaurantPayoutRequest;
  }

  get coupon() {
    return this.prisma.coupon;
  }

  get restaurantWalletAccount() {
    return this.prisma.restaurantWalletAccount;
  }

  listRestaurantPayoutRequests(
    where: Prisma.RestaurantPayoutRequestWhereInput,
    page: number,
    limit: number,
  ) {
    return this.prisma.$transaction([
      this.prisma.restaurantPayoutRequest.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
      this.prisma.restaurantPayoutRequest.count({ where }),
    ]);
  }

  private client(tx?: PrismaTx): PrismaClient | PrismaTx {
    return tx ?? this.prisma;
  }

  async create(data: Prisma.PaymentTransactionCreateInput, tx?: PrismaTx) {
    return this.client(tx).paymentTransaction.create({
      data,
      include: {
        order: {
          select: {
            id: true,
            customerId: true,
            restaurantId: true,
            branchId: true,
            totalAmount: true,
            paymentStatus: true,
            paymentMethod: true,
          },
        },
      },
    });
  }

  async createUnchecked(
    data: Prisma.PaymentTransactionUncheckedCreateInput,
    tx?: PrismaTx,
  ) {
    return this.client(tx).paymentTransaction.create({
      data,
      include: {
        order: {
          select: {
            id: true,
            customerId: true,
            restaurantId: true,
            branchId: true,
            totalAmount: true,
            paymentStatus: true,
            paymentMethod: true,
            status: true,
          },
        },
      },
    });
  }

  async findById(id: string) {
    return this.prisma.paymentTransaction.findUnique({
      where: { id },
      include: {
        order: {
          select: {
            id: true,
            customerId: true,
            restaurantId: true,
            branchId: true,
            totalAmount: true,
            paymentStatus: true,
            paymentMethod: true,
            status: true,
            statusBeforeCancellation: true,
            cancelledByUserId: true,
          },
        },
      },
    });
  }

  async findByProviderRef(providerRef: string) {
    return this.prisma.paymentTransaction.findFirst({
      where: { providerRef },
      include: {
        order: {
          select: {
            id: true,
            customerId: true,
            restaurantId: true,
            branchId: true,
            totalAmount: true,
            paymentStatus: true,
            paymentMethod: true,
            status: true,
            statusBeforeCancellation: true,
            cancelledByUserId: true,
          },
        },
      },
    });
  }

  findRestaurantCheckoutDomain(restaurantId: string) {
    return this.prisma.restaurant.findFirst({
      where: {
        id: restaurantId,
        deletedAt: null,
      },
      select: {
        subdomain: true,
        customDomain: true,
        customDomainVerifiedAt: true,
      },
    });
  }

  findRestaurantScope(restaurantId: string, tenantId: string) {
    return this.prisma.restaurant.findFirst({
      where: {
        id: restaurantId,
        tenantId,
        deletedAt: null,
      },
      select: { id: true },
    });
  }

  async findLatestPendingChargeByOrderId(orderId: string) {
    return this.prisma.paymentTransaction.findFirst({
      where: {
        orderId,
        type: PaymentTransactionType.CHARGE,
        status: PaymentStatus.PENDING,
      },
      orderBy: [{ createdAt: 'desc' }],
      include: {
        order: {
          select: {
            id: true,
            customerId: true,
            restaurantId: true,
            branchId: true,
            totalAmount: true,
            paymentStatus: true,
            paymentMethod: true,
            status: true,
            statusBeforeCancellation: true,
            cancelledByUserId: true,
          },
        },
      },
    });
  }

  async lockOrderForPaymentAttempt(orderId: string, tx: PrismaTx) {
    await tx.$queryRaw(Prisma.sql`
      SELECT id
      FROM orders
      WHERE id = ${orderId}
      FOR UPDATE
    `);

    return tx.order.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        tenantId: true,
        restaurantId: true,
        branchId: true,
        customerId: true,
        totalAmount: true,
        paymentMethod: true,
        paymentStatus: true,
        status: true,
        statusBeforeCancellation: true,
        cancelledByUserId: true,
      },
    });
  }

  async findReplaceableOnlineCharges(orderId: string, tx: PrismaTx) {
    return tx.paymentTransaction.findMany({
      where: {
        orderId,
        type: PaymentTransactionType.CHARGE,
        paymentMethod: { in: [PaymentMethod.STRIPE, PaymentMethod.PAYPAL] },
        status: PaymentStatus.PENDING,
      },
      select: {
        id: true,
        paymentMethod: true,
        providerRef: true,
      },
      orderBy: { createdAt: 'asc' },
    });
  }

  async findPendingOnlineChargeByOrderId(orderId: string, tx: PrismaTx) {
    return tx.paymentTransaction.findFirst({
      where: {
        orderId,
        type: PaymentTransactionType.CHARGE,
        paymentMethod: { in: [PaymentMethod.STRIPE, PaymentMethod.PAYPAL] },
        status: PaymentStatus.PENDING,
      },
      select: { id: true },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findPaidChargeByOrderIdExcluding(
    orderId: string,
    paymentId: string,
    tx: PrismaTx,
  ) {
    return tx.paymentTransaction.findFirst({
      where: {
        orderId,
        id: { not: paymentId },
        type: PaymentTransactionType.CHARGE,
        status: PaymentStatus.PAID,
      },
      select: { id: true },
    });
  }

  async supersedeOnlineCharges(
    ids: string[],
    replacementPaymentId: string,
    tx: PrismaTx,
  ) {
    if (ids.length === 0) return { count: 0 };

    return tx.paymentTransaction.updateMany({
      where: { id: { in: ids } },
      data: {
        status: PaymentStatus.CANCELLED,
        note: `Superseded by online payment attempt ${replacementPaymentId}`,
        processedAt: new Date(),
      },
    });
  }

  async lockOrderPaymentForUpdate(
    orderId: string,
    paymentId: string,
    tx: PrismaTx,
  ) {
    await tx.$queryRaw(Prisma.sql`
      SELECT id
      FROM orders
      WHERE id = ${orderId}
      FOR UPDATE
    `);

    return tx.paymentTransaction.findUnique({
      where: { id: paymentId },
      include: {
        order: {
          select: {
            id: true,
            customerId: true,
            restaurantId: true,
            branchId: true,
            totalAmount: true,
            paymentStatus: true,
            paymentMethod: true,
            status: true,
            statusBeforeCancellation: true,
            cancelledByUserId: true,
          },
        },
      },
    });
  }

  async list(
    restaurantId: string | undefined,
    query: ListPaymentsDto,
    customerId?: string,
  ) {
    const where: Prisma.PaymentTransactionWhereInput = {
      ...(restaurantId ? { restaurantId } : {}),
      ...(query.branchId ? { branchId: query.branchId } : {}),
      ...(query.orderId ? { orderId: query.orderId } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.paymentMethod ? { paymentMethod: query.paymentMethod } : {}),
      ...(query.type ? { type: query.type } : {}),
      ...(customerId ? { order: { customerId } } : {}),
      ...(query.search
        ? {
            OR: [
              { id: { contains: query.search, mode: 'insensitive' } },
              {
                providerRef: {
                  contains: query.search,
                  mode: 'insensitive',
                },
              },
              {
                order: {
                  id: {
                    contains: query.search,
                    mode: 'insensitive',
                  },
                },
              },
            ],
          }
        : {}),
    };

    const [items, total] = await this.prisma.$transaction([
      this.prisma.paymentTransaction.findMany({
        where,
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        orderBy: {
          [query.sortBy]: query.sortOrder.toLowerCase() as 'asc' | 'desc',
        },
        include: {
          order: {
            select: {
              id: true,
              customerId: true,
              restaurantId: true,
              branchId: true,
              totalAmount: true,
              paymentStatus: true,
              paymentMethod: true,
              status: true,
            },
          },
        },
      }),
      this.prisma.paymentTransaction.count({ where }),
    ]);

    return { items, total };
  }

  async listRestaurantTransactions(
    restaurantId: string,
    query: ListPaymentsDto,
  ) {
    return this.list(restaurantId, query);
  }

  async summarizeRestaurantTransactions(
    restaurantId: string,
    branchId?: string,
  ) {
    const where: Prisma.PaymentTransactionWhereInput = {
      restaurantId,
      ...(branchId ? { branchId } : {}),
    };

    const [
      paidCharges,
      pendingCharges,
      failedCharges,
      refundedAmount,
      transactionCount,
    ] = await this.prisma.$transaction([
      this.prisma.paymentTransaction.aggregate({
        where: {
          ...where,
          type: PaymentTransactionType.CHARGE,
          status: PaymentStatus.PAID,
        },
        _sum: { amount: true },
        _count: { _all: true },
      }),
      this.prisma.paymentTransaction.aggregate({
        where: {
          ...where,
          type: PaymentTransactionType.CHARGE,
          status: PaymentStatus.PENDING,
        },
        _sum: { amount: true },
        _count: { _all: true },
      }),
      this.prisma.paymentTransaction.aggregate({
        where: {
          ...where,
          type: PaymentTransactionType.CHARGE,
          status: PaymentStatus.FAILED,
        },
        _sum: { amount: true },
        _count: { _all: true },
      }),
      this.prisma.paymentTransaction.aggregate({
        where: {
          ...where,
          type: PaymentTransactionType.REFUND,
          status: PaymentStatus.REFUNDED,
        },
        _sum: { amount: true },
        _count: { _all: true },
      }),
      this.prisma.paymentTransaction.count({ where }),
    ]);

    return {
      paidCharges,
      pendingCharges,
      failedCharges,
      refundedAmount,
      transactionCount,
    };
  }

  async summarizeRestaurantWallets(restaurantId: string) {
    const [summary, accountCount] = await this.prisma.$transaction([
      this.prisma.walletAccount.aggregate({
        where: { restaurantId },
        _sum: { balance: true },
      }),
      this.prisma.walletAccount.count({ where: { restaurantId } }),
    ]);

    return {
      accountCount,
      totalBalance: summary._sum.balance ?? new Prisma.Decimal(0),
    };
  }

  async updateStatus(
    id: string,
    payload: {
      status: PaymentStatus;
      providerRef?: string;
      providerData?: Prisma.InputJsonValue;
      note?: string;
      processedAt?: Date | null;
    },
    tx?: PrismaTx,
  ) {
    return this.client(tx).paymentTransaction.update({
      where: { id },
      data: {
        status: payload.status,
        providerRef: payload.providerRef,
        providerData: payload.providerData,
        note: payload.note,
        processedAt: payload.processedAt,
      },
      include: {
        order: {
          select: {
            id: true,
            customerId: true,
            restaurantId: true,
            branchId: true,
            totalAmount: true,
            paymentStatus: true,
            paymentMethod: true,
            status: true,
          },
        },
      },
    });
  }

  async updateChargePaymentMethod(
    id: string,
    payload: {
      paymentMethod: Prisma.PaymentTransactionUpdateInput['paymentMethod'];
      status: PaymentStatus;
      amount: Prisma.Decimal;
      currency: string;
      note?: string;
      providerRef?: string | null;
      providerData?: Prisma.InputJsonValue | null;
      processedAt?: Date | null;
    },
    tx?: PrismaTx,
  ) {
    return this.client(tx).paymentTransaction.update({
      where: { id },
      data: {
        paymentMethod: payload.paymentMethod,
        status: payload.status,
        amount: payload.amount,
        currency: payload.currency,
        note: payload.note,
        providerRef: payload.providerRef,
        providerData:
          payload.providerData === null
            ? Prisma.JsonNull
            : payload.providerData,
        processedAt: payload.processedAt,
      },
      include: {
        order: {
          select: {
            id: true,
            customerId: true,
            restaurantId: true,
            branchId: true,
            totalAmount: true,
            paymentStatus: true,
            paymentMethod: true,
            status: true,
          },
        },
      },
    });
  }

  async updateOrderPaymentStatus(
    orderId: string,
    status: PaymentStatus,
    tx?: PrismaTx,
  ) {
    return this.client(tx).order.update({
      where: { id: orderId },
      data: {
        paymentStatus: status,
        paidAt: status === PaymentStatus.PAID ? new Date() : null,
      },
    });
  }

  async updateOrderState(
    orderId: string,
    data: Prisma.OrderUpdateInput,
    tx?: PrismaTx,
  ) {
    return this.client(tx).order.update({
      where: { id: orderId },
      data,
    });
  }

  async sumSuccessfulRefunds(orderId: string) {
    const result = await this.prisma.paymentTransaction.aggregate({
      where: {
        orderId,
        type: PaymentTransactionType.REFUND,
        status: PaymentStatus.REFUNDED,
      },
      _sum: {
        amount: true,
      },
    });

    return result._sum.amount ?? new Prisma.Decimal(0);
  }

  async updateRestaurantSettings(
    restaurantId: string,
    settings: Prisma.InputJsonValue,
  ) {
    return this.prisma.restaurant.update({
      where: { id: restaurantId },
      data: { settings },
      select: { id: true, settings: true },
    });
  }
}
