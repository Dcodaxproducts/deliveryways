import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database';

@Injectable()
export class StaffMenuAccessRepository {
  constructor(private readonly prisma: PrismaService) {}

  findStaffAccessById(id: string) {
    return this.prisma.staffUser.findUnique({
      where: { id },
      select: {
        id: true,
        restaurantId: true,
        branchId: true,
        restaurantAccess: true,
        isActive: true,
        deletedAt: true,
        staffRole: {
          select: {
            permissions: true,
            restaurantAccess: true,
            isActive: true,
            deletedAt: true,
          },
        },
      },
    });
  }
}
