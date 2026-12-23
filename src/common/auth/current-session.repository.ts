import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database';

@Injectable()
export class CurrentSessionRepository {
  constructor(private readonly prisma: PrismaService) {}

  findStaff(id: string) {
    return this.prisma.staffUser.findUnique({
      where: { id },
      select: {
        authVersion: true,
        deletedAt: true,
        isActive: true,
        tenantId: true,
        restaurantId: true,
        branchId: true,
        ownerUserId: true,
        staffRoleId: true,
        panelType: true,
        accountType: true,
        staffRole: { select: { isActive: true, deletedAt: true } },
      },
    });
  }

  findDeliveryman(id: string) {
    return this.prisma.deliveryman.findUnique({
      where: { id },
      select: {
        authVersion: true,
        deletedAt: true,
        isActive: true,
        tenantId: true,
        restaurantId: true,
        branchId: true,
      },
    });
  }

  findUser(id: string) {
    return this.prisma.user.findUnique({
      where: { id },
      select: {
        deletedAt: true,
        deleteAfter: true,
        role: true,
        tenantId: true,
        restaurantId: true,
        branchId: true,
        authVersion: true,
        isActive: true,
      },
    });
  }

  findScopedBranch(input: {
    id: string;
    tenantId: string;
    restaurantId: string;
  }) {
    return this.prisma.branch.findFirst({
      where: input,
      select: { deletedAt: true },
    });
  }
}
