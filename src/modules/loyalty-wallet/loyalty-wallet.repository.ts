import { Injectable } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { QueryDto } from '../../common/dto';
import { PrismaTx } from '../../common/types';
import { PrismaService } from '../../database';

@Injectable()
export class LoyaltyWalletRepository {
  constructor(private readonly prisma: PrismaService) {}

  private client(tx?: PrismaTx): PrismaClient | PrismaTx {
    return tx ?? this.prisma;
  }

  transaction<T>(work: (tx: PrismaTx) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(work);
  }

  $transaction<T>(work: (tx: PrismaTx) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(work);
  }

  findRestaurantContext(id: string, tenantId?: string) {
    return this.prisma.restaurant.findFirst({
      where: { id, ...(tenantId ? { tenantId } : {}), deletedAt: null },
      select: { id: true, tenantId: true },
    });
  }

  findProfileMetadata(customerId: string) {
    return this.prisma.profile.findUnique({
      where: { userId: customerId },
      select: { metadata: true },
    });
  }

  findCustomer(customerId: string) {
    return this.prisma.user.findUnique({
      where: { id: customerId },
      select: {
        id: true,
        tenantId: true,
        restaurantId: true,
        branchId: true,
        role: true,
        isActive: true,
        deletedAt: true,
      },
    });
  }

  findWalletAccount(restaurantId: string, customerId: string, tx?: PrismaTx) {
    return this.client(tx).walletAccount.findUnique({
      where: {
        restaurantId_customerId: {
          restaurantId,
          customerId,
        },
      },
    });
  }

  findLoyaltyAccount(restaurantId: string, customerId: string, tx?: PrismaTx) {
    return this.client(tx).loyaltyAccount.findUnique({
      where: {
        restaurantId_customerId: {
          restaurantId,
          customerId,
        },
      },
    });
  }

  findLoyaltyProgram(restaurantId: string, tx?: PrismaTx) {
    return this.client(tx).loyaltyProgram.findUnique({
      where: { restaurantId },
    });
  }

  findRestaurantSettings(restaurantId: string, tx?: PrismaTx) {
    return this.client(tx).restaurant.findUnique({
      where: { id: restaurantId },
      select: { settings: true },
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

  createWalletAccount(data: Prisma.WalletAccountCreateInput, tx?: PrismaTx) {
    return this.client(tx).walletAccount.create({ data });
  }

  createLoyaltyAccount(data: Prisma.LoyaltyAccountCreateInput, tx?: PrismaTx) {
    return this.client(tx).loyaltyAccount.create({ data });
  }

  createLoyaltyProgram(data: Prisma.LoyaltyProgramCreateInput, tx?: PrismaTx) {
    return this.client(tx).loyaltyProgram.create({ data });
  }

  updateWalletAccount(
    id: string,
    data: Prisma.WalletAccountUpdateInput,
    tx?: PrismaTx,
  ) {
    return this.client(tx).walletAccount.update({
      where: { id },
      data,
    });
  }

  updateLoyaltyAccount(
    id: string,
    data: Prisma.LoyaltyAccountUpdateInput,
    tx?: PrismaTx,
  ) {
    return this.client(tx).loyaltyAccount.update({
      where: { id },
      data,
    });
  }

  debitWalletAccountIfSufficient(
    id: string,
    amount: Prisma.Decimal,
    tx: PrismaTx,
  ) {
    return tx.walletAccount.updateMany({
      where: { id, balance: { gte: amount } },
      data: { balance: { decrement: amount } },
    });
  }

  redeemLoyaltyPointsIfSufficient(id: string, points: number, tx: PrismaTx) {
    return tx.loyaltyAccount.updateMany({
      where: { id, availablePoints: { gte: points } },
      data: {
        availablePoints: { decrement: points },
        lifetimeRedeemedPoints: { increment: points },
      },
    });
  }

  updateLoyaltyProgram(
    restaurantId: string,
    data: Prisma.LoyaltyProgramUpdateInput,
    tx?: PrismaTx,
  ) {
    return this.client(tx).loyaltyProgram.update({
      where: { restaurantId },
      data,
    });
  }

  createWalletTransaction(
    data: Prisma.WalletTransactionCreateInput,
    tx?: PrismaTx,
  ) {
    return this.client(tx).walletTransaction.create({ data });
  }

  createLoyaltyTransaction(
    data: Prisma.LoyaltyTransactionCreateInput,
    tx?: PrismaTx,
  ) {
    return this.client(tx).loyaltyTransaction.create({ data });
  }

  listWalletTransactions(walletAccountId: string, limit = 20) {
    return this.prisma.walletTransaction.findMany({
      where: { walletAccountId },
      orderBy: [{ createdAt: 'desc' }],
      take: limit,
    });
  }

  async listWalletTransactionsPaginated(
    walletAccountId: string,
    query: QueryDto,
  ) {
    const where: Prisma.WalletTransactionWhereInput = {
      walletAccountId,
    };

    const [items, total] = await this.prisma.$transaction([
      this.prisma.walletTransaction.findMany({
        where,
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        orderBy: {
          [query.sortBy]: query.sortOrder.toLowerCase() as 'asc' | 'desc',
        },
      }),
      this.prisma.walletTransaction.count({ where }),
    ]);

    return { items, total };
  }

  async listPurchasedGiftCardTransactions(
    context: {
      restaurantId: string;
      customerId: string;
    },
    query: QueryDto,
  ) {
    const where: Prisma.WalletTransactionWhereInput = {
      restaurantId: context.restaurantId,
      customerId: context.customerId,
      type: 'DEBIT',
      metadata: {
        path: ['source'],
        equals: 'CUSTOMER_GIFT_CARD_PURCHASE',
      },
    };

    const [items, total] = await this.prisma.$transaction([
      this.prisma.walletTransaction.findMany({
        where,
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        orderBy: {
          [query.sortBy]: query.sortOrder.toLowerCase() as 'asc' | 'desc',
        },
      }),
      this.prisma.walletTransaction.count({ where }),
    ]);

    return { items, total };
  }

  findGiftCardsByIds(restaurantId: string, ids: string[]) {
    if (!ids.length) {
      return Promise.resolve([]);
    }

    return this.prisma.coupon.findMany({
      where: {
        restaurantId,
        id: { in: ids },
        kind: 'GIFT_CARD',
        deletedAt: null,
      },
      select: {
        id: true,
        branchId: true,
        code: true,
        title: true,
        description: true,
        discountValue: true,
        maxUses: true,
        maxUsesPerCustomer: true,
        usedCount: true,
        startsAt: true,
        expiresAt: true,
        isActive: true,
        status: true,
        createdAt: true,
        updatedAt: true,
      },
    });
  }

  findWalletTransactionByPaymentTransactionId(
    paymentTransactionId: string,
    tx?: PrismaTx,
  ) {
    return this.client(tx).walletTransaction.findFirst({
      where: { paymentTransactionId },
    });
  }

  listLoyaltyTransactions(loyaltyAccountId: string, limit = 20) {
    return this.prisma.loyaltyTransaction.findMany({
      where: { loyaltyAccountId },
      orderBy: [{ createdAt: 'desc' }],
      take: limit,
    });
  }

  findOrderWithBenefits(orderId: string, tx?: PrismaTx) {
    return this.client(tx).order.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        tenantId: true,
        restaurantId: true,
        branchId: true,
        customerId: true,
        subtotal: true,
        totalAmount: true,
        paymentStatus: true,
        walletAppliedAmount: true,
        loyaltyDiscountAmount: true,
        loyaltyPointsRedeemed: true,
        loyaltyPointsAwarded: true,
      },
    });
  }

  updateOrderBenefits(
    orderId: string,
    data: Prisma.OrderUpdateInput,
    tx?: PrismaTx,
  ) {
    return this.client(tx).order.update({
      where: { id: orderId },
      data,
    });
  }

  summarizeOrderWalletBenefitLedger(orderId: string, tx: PrismaTx) {
    return tx.walletTransaction.aggregate({
      where: {
        orderId,
        type: { in: ['DEBIT', 'REFUND', 'PAYMENT_REVERSAL'] },
      },
      _sum: { amount: true },
    });
  }

  countOrderWalletPaymentReversals(orderId: string, tx: PrismaTx) {
    return tx.walletTransaction.count({
      where: { orderId, type: 'PAYMENT_REVERSAL' },
    });
  }

  summarizeOrderLoyaltyBenefitLedger(orderId: string, tx: PrismaTx) {
    return tx.loyaltyTransaction.aggregate({
      where: {
        orderId,
        type: { in: ['REDEEM', 'RESTORE'] },
        redemptionTarget: 'ORDER_DISCOUNT',
      },
      _sum: { points: true },
    });
  }

  countOrderLoyaltyPaymentReversals(orderId: string, tx: PrismaTx) {
    return tx.loyaltyTransaction.count({
      where: {
        orderId,
        type: 'RESTORE',
        redemptionTarget: 'ORDER_DISCOUNT',
        metadata: {
          path: ['restorationReason'],
          equals: 'PAYMENT_REVERSAL',
        },
      },
    });
  }

  countLoyaltyEarnTransactions(orderId: string, tx?: PrismaTx) {
    return this.client(tx).loyaltyTransaction.count({
      where: {
        orderId,
        type: 'EARN',
      },
    });
  }

  findPaymentTransaction(id: string, tx?: PrismaTx) {
    return this.client(tx).paymentTransaction.findUnique({
      where: { id },
      select: {
        id: true,
        orderId: true,
        amount: true,
        currency: true,
        paymentMethod: true,
        tenantId: true,
        restaurantId: true,
        branchId: true,
      },
    });
  }
}
