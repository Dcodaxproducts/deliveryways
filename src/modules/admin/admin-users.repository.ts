import { Injectable } from '@nestjs/common';
import { SubscriptionStatus } from '@prisma/client';
import { PrismaService } from '../../database';

@Injectable()
export class AdminUsersRepository {
  constructor(private readonly prisma: PrismaService) {}

  findLatestRegistrationSubscription(tenantId: string) {
    return this.prisma.tenantSubscription.findFirst({
      where: {
        tenantId,
        restaurantId: { not: null },
        status: { not: SubscriptionStatus.CANCELLED },
      },
      include: {
        packagePlan: {
          select: {
            billingModel: true,
            planPrice: true,
            trialDays: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  findActiveBranch(branchId: string, tenantId: string, restaurantId: string) {
    return this.prisma.branch.findFirst({
      where: {
        id: branchId,
        tenantId,
        restaurantId,
        isActive: true,
        deletedAt: null,
      },
      select: { id: true },
    });
  }
}
