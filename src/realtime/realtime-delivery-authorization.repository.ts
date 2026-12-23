import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database';

@Injectable()
export class RealtimeDeliveryAuthorizationRepository {
  constructor(private readonly prisma: PrismaService) {}

  findOrder(id: string) {
    return this.prisma.order.findUnique({
      where: { id },
      select: {
        customerId: true,
        deliverymanId: true,
        tenantId: true,
        restaurantId: true,
        branchId: true,
      },
    });
  }

  findChatThread(id: string) {
    return this.prisma.chatThread.findUnique({
      where: { id },
      select: {
        customerId: true,
        deliverymanId: true,
        assignedStaffUserId: true,
        tenantId: true,
        restaurantId: true,
        branchId: true,
      },
    });
  }

  findUsers(ids: string[]) {
    return this.prisma.user.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        role: true,
        tenantId: true,
        restaurantId: true,
        branchId: true,
        authVersion: true,
        isActive: true,
        deletedAt: true,
      },
    });
  }

  findStaff(ids: string[]) {
    return this.prisma.staffUser.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        tenantId: true,
        restaurantId: true,
        branchId: true,
        staffRoleId: true,
        authVersion: true,
        isActive: true,
        deletedAt: true,
        panelType: true,
        restaurantAccess: true,
        staffRole: {
          select: {
            isActive: true,
            deletedAt: true,
            permissions: true,
            restaurantAccess: true,
          },
        },
      },
    });
  }

  findDeliverymen(ids: string[]) {
    return this.prisma.deliveryman.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        tenantId: true,
        restaurantId: true,
        branchId: true,
        authVersion: true,
        isActive: true,
        deletedAt: true,
      },
    });
  }
}
