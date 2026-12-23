import { Injectable } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { QueryDto } from '../../common/dto';
import { PrismaTx } from '../../common/types';
import { PrismaService } from '../../database';

@Injectable()
export class DeliverymenRepository {
  constructor(private readonly prisma: PrismaService) {}

  private readonly deliverymanSelect = {
    id: true,
    tenantId: true,
    restaurantId: true,
    branchId: true,
    firstName: true,
    lastName: true,
    email: true,
    phone: true,
    vehicleType: true,
    vehicleNumber: true,
    avatarUrl: true,
    twoFactorEnabled: true,
    status: true,
    currentLat: true,
    currentLng: true,
    locationUpdatedAt: true,
    isActive: true,
    deletedAt: true,
    createdAt: true,
    updatedAt: true,
  } satisfies Prisma.DeliverymanSelect;

  private client(tx?: PrismaTx): PrismaClient | PrismaTx {
    return tx ?? this.prisma;
  }

  async create(data: Prisma.DeliverymanCreateInput, tx?: PrismaTx) {
    return this.client(tx).deliveryman.create({
      data,
      select: {
        ...this.deliverymanSelect,
        branch: { select: { id: true, name: true } },
      },
    });
  }

  async findById(id: string) {
    return this.prisma.deliveryman.findUnique({
      where: { id },
      select: {
        ...this.deliverymanSelect,
        branch: { select: { id: true, name: true } },
        orders: {
          where: { status: 'OUT_FOR_DELIVERY' },
          select: {
            id: true,
            status: true,
            totalAmount: true,
            assignedAt: true,
            customer: {
              select: {
                id: true,
                email: true,
                profile: {
                  select: {
                    firstName: true,
                    lastName: true,
                    phone: true,
                  },
                },
              },
            },
          },
          orderBy: { createdAt: 'desc' },
        },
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

  findSignupBranch(branchId: string) {
    return this.prisma.branch.findFirst({
      where: { id: branchId, deletedAt: null, isActive: true },
      select: {
        id: true,
        tenantId: true,
        restaurantId: true,
        restaurant: { select: { id: true, isActive: true, deletedAt: true } },
      },
    });
  }

  findRestaurantSettings(restaurantId: string) {
    return this.prisma.restaurant.findUnique({
      where: { id: restaurantId },
      select: { settings: true },
    });
  }

  findRestaurantInTenant(restaurantId: string, tenantId: string) {
    return this.prisma.restaurant.findFirst({
      where: { id: restaurantId, tenantId, deletedAt: null },
      select: { id: true },
    });
  }

  findActiveBranch(branchId: string, restaurantId: string) {
    return this.prisma.branch.findFirst({
      where: { id: branchId, restaurantId, deletedAt: null, isActive: true },
      select: { id: true, restaurantId: true, tenantId: true },
    });
  }

  findActiveByEmail(restaurantId: string, email: string, excludeId?: string) {
    return this.prisma.deliveryman.findFirst({
      where: {
        restaurantId,
        email,
        deletedAt: null,
        ...(excludeId ? { id: { not: excludeId } } : {}),
      },
      select: { id: true },
    });
  }

  findActiveByPhone(branchId: string, phone: string, excludeId?: string) {
    return this.prisma.deliveryman.findFirst({
      where: {
        branchId,
        phone,
        deletedAt: null,
        ...(excludeId ? { id: { not: excludeId } } : {}),
      },
      select: { id: true },
    });
  }

  findDeletedForReuse(
    restaurantId: string,
    branchId: string,
    email: string,
    phone: string,
  ) {
    return this.prisma.deliveryman.findFirst({
      where: {
        deletedAt: { not: null },
        OR: [
          { restaurantId, email },
          { branchId, phone },
        ],
      },
      select: { id: true },
      orderBy: { updatedAt: 'desc' },
    });
  }

  async list(
    restaurantId: string | undefined,
    query: QueryDto & { branchId?: string; status?: string },
  ) {
    const where: Prisma.DeliverymanWhereInput = {
      ...(restaurantId ? { restaurantId } : {}),
      ...(query.branchId ? { branchId: query.branchId } : {}),
      ...(query.status ? { status: query.status as never } : {}),
      deletedAt: null,
      ...(query.search
        ? {
            OR: [
              { firstName: { contains: query.search, mode: 'insensitive' } },
              { lastName: { contains: query.search, mode: 'insensitive' } },
              { email: { contains: query.search, mode: 'insensitive' } },
              { phone: { contains: query.search, mode: 'insensitive' } },
              { id: { contains: query.search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [items, total] = await this.prisma.$transaction([
      this.prisma.deliveryman.findMany({
        where,
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        orderBy: {
          [query.sortBy]: query.sortOrder.toLowerCase() as 'asc' | 'desc',
        },
        select: {
          ...this.deliverymanSelect,
          branch: { select: { id: true, name: true } },
          _count: {
            select: {
              orders: {
                where: {
                  status: 'OUT_FOR_DELIVERY',
                },
              },
            },
          },
        },
      }),
      this.prisma.deliveryman.count({ where }),
    ]);

    return { items, total };
  }

  async update(id: string, data: Prisma.DeliverymanUpdateInput, tx?: PrismaTx) {
    return this.client(tx).deliveryman.update({
      where: { id },
      data,
      select: {
        ...this.deliverymanSelect,
        branch: { select: { id: true, name: true } },
      },
    });
  }

  async listDeliveredOrdersForEarnings(deliverymanId: string, since: Date) {
    return this.prisma.order.findMany({
      where: {
        deliverymanId,
        status: 'DELIVERED',
        deliveredAt: { gte: since },
      },
      select: {
        id: true,
        orderTime: true,
        deliveredAt: true,
        deliveryFee: true,
        totalAmount: true,
        status: true,
        paymentStatus: true,
        branch: { select: { id: true, name: true } },
        deliveryAddress: {
          select: {
            street: true,
            area: true,
            city: true,
            postalCode: true,
          },
        },
        customer: {
          select: {
            id: true,
            email: true,
            profile: {
              select: {
                firstName: true,
                lastName: true,
                phone: true,
              },
            },
          },
        },
      },
      orderBy: [{ deliveredAt: 'desc' }, { createdAt: 'desc' }],
    });
  }

  async softDelete(id: string, tx?: PrismaTx) {
    return this.client(tx).deliveryman.update({
      where: { id },
      data: {
        deletedAt: new Date(),
        isActive: false,
        status: 'INACTIVE',
      },
      select: this.deliverymanSelect,
    });
  }
}
