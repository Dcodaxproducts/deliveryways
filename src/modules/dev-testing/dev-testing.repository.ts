import { Injectable } from '@nestjs/common';
import { AddressRefType } from '@prisma/client';
import { PrismaService } from '../../database';

@Injectable()
export class DevTestingRepository {
  constructor(private readonly prisma: PrismaService) {}

  findActivePackagePlan() {
    return this.prisma.packagePlan.findFirst({
      where: { isActive: true, deletedAt: null },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
      select: { id: true },
    });
  }

  async findAccountsByEmail(email: string) {
    const [users, staffUsers, deliverymen] = await Promise.all([
      this.prisma.user.findMany({
        where: { email: { equals: email, mode: 'insensitive' } },
        select: {
          id: true,
          email: true,
          role: true,
          restaurantId: true,
          isActive: true,
          deletedAt: true,
        },
        orderBy: [{ createdAt: 'asc' }],
      }),
      this.prisma.staffUser.findMany({
        where: { email: { equals: email, mode: 'insensitive' } },
        select: {
          id: true,
          email: true,
          panelType: true,
          restaurantId: true,
          branchId: true,
          isActive: true,
          deletedAt: true,
        },
        orderBy: [{ createdAt: 'asc' }],
      }),
      this.prisma.deliveryman.findMany({
        where: { email: { equals: email, mode: 'insensitive' } },
        select: {
          id: true,
          email: true,
          restaurantId: true,
          branchId: true,
          status: true,
          isActive: true,
          deletedAt: true,
        },
        orderBy: [{ createdAt: 'asc' }],
      }),
    ]);

    return { users, staffUsers, deliverymen };
  }

  deleteCustomerWithDependencies(userId: string): Promise<unknown> {
    return this.prisma.$transaction(async (tx) => {
      const orders = await tx.order.findMany({
        where: { customerId: userId },
        select: { id: true },
      });
      const orderIds = orders.map((order) => order.id);

      const paymentTransactions = orderIds.length
        ? await tx.paymentTransaction.findMany({
            where: { orderId: { in: orderIds } },
            select: { id: true },
          })
        : [];
      const paymentTransactionIds = paymentTransactions.map(
        (transaction) => transaction.id,
      );

      await tx.notification.deleteMany({
        where: {
          OR: [
            { recipientUserId: userId },
            ...(orderIds.length > 0 ? [{ orderId: { in: orderIds } }] : []),
            ...(paymentTransactionIds.length > 0
              ? [{ paymentTransactionId: { in: paymentTransactionIds } }]
              : []),
          ],
        },
      });
      await tx.chatMessage.deleteMany({ where: { senderUserId: userId } });
      await tx.chatThread.deleteMany({ where: { customerId: userId } });
      await tx.groupOrderParticipant.deleteMany({ where: { userId } });
      await tx.groupOrderSession.deleteMany({ where: { hostUserId: userId } });
      await tx.posOrderDraft.deleteMany({ where: { customerId: userId } });
      await tx.couponUsage.deleteMany({ where: { customerId: userId } });
      await tx.walletTransaction.deleteMany({ where: { customerId: userId } });
      await tx.loyaltyTransaction.deleteMany({ where: { customerId: userId } });

      if (orderIds.length > 0) {
        await tx.paymentTransaction.deleteMany({
          where: { orderId: { in: orderIds } },
        });
        await tx.orderItem.deleteMany({ where: { orderId: { in: orderIds } } });
      }

      await tx.order.deleteMany({ where: { customerId: userId } });
      await tx.walletAccount.deleteMany({ where: { customerId: userId } });
      await tx.loyaltyAccount.deleteMany({ where: { customerId: userId } });
      await tx.cart.deleteMany({ where: { customerId: userId } });
      await tx.address.deleteMany({
        where: { referenceId: userId, refType: AddressRefType.USER },
      });
      await tx.profile.deleteMany({ where: { userId } });
      await tx.user.delete({ where: { id: userId } });
    });
  }

  deleteNonCustomerUser(userId: string): Promise<unknown> {
    return this.prisma.$transaction(async (tx) => {
      await tx.branch.updateMany({
        where: { managerId: userId },
        data: { managerId: null },
      });
      await tx.inventoryMovement.updateMany({
        where: { createdByUserId: userId },
        data: { createdByUserId: null },
      });
      await tx.notification.deleteMany({ where: { recipientUserId: userId } });
      await tx.chatMessage.deleteMany({ where: { senderUserId: userId } });
      await tx.profile.deleteMany({ where: { userId } });
      await tx.user.delete({ where: { id: userId } });
    });
  }

  async getBusinessAdminDeletionBlockers(userId: string) {
    const [tenantOwnerships, staffRoles, staffUsers] =
      await this.prisma.$transaction([
        this.prisma.tenant.count({ where: { ownerId: userId } }),
        this.prisma.staffRole.count({ where: { ownerUserId: userId } }),
        this.prisma.staffUser.count({ where: { ownerUserId: userId } }),
      ]);

    return { tenantOwnerships, staffRoles, staffUsers };
  }
}
