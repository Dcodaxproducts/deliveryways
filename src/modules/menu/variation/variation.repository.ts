import { Injectable } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { PrismaService } from '../../../database';
import { PrismaTx } from '../../../common/types';
import { ListMenuVariationsDto } from './dto';

@Injectable()
export class MenuVariationRepository {
  constructor(private readonly prisma: PrismaService) {}

  private readonly include = {
    categoryLinks: {
      include: {
        category: {
          select: { id: true, name: true, slug: true },
        },
      },
      orderBy: [{ sortOrder: 'asc' }],
    },
    modifierPriceOverrides: {
      where: { menuItemId: null },
      include: {
        modifier: {
          select: {
            id: true,
            name: true,
          },
        },
      },
      orderBy: [{ modifierId: 'asc' }],
    },
  } satisfies Prisma.MenuItemVariationInclude;

  private client(tx?: PrismaTx): PrismaTx | PrismaClient {
    return tx ?? this.prisma;
  }

  transaction<T>(operation: (tx: PrismaTx) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(operation);
  }

  findActiveItem(id: string) {
    return this.prisma.menuItem.findFirst({
      where: { id, deletedAt: null },
      select: { id: true, restaurantId: true },
    });
  }

  restaurantBelongsToTenant(restaurantId: string, tenantId: string) {
    return this.prisma.restaurant.findFirst({
      where: { id: restaurantId, tenantId, deletedAt: null },
      select: { id: true },
    });
  }

  findActiveRestaurant(restaurantId: string) {
    return this.prisma.restaurant.findFirst({
      where: { id: restaurantId, deletedAt: null },
      select: { id: true },
    });
  }

  countActiveModifiers(restaurantId: string, modifierIds: string[]) {
    return this.prisma.modifier.count({
      where: { id: { in: modifierIds }, deletedAt: null, restaurantId },
    });
  }

  createItemPriceOverride(
    tx: PrismaTx,
    args: Prisma.MenuItemVariationPriceOverrideCreateArgs,
  ) {
    return tx.menuItemVariationPriceOverride.create(args);
  }

  deleteModifierPriceOverrides(
    tx: PrismaTx,
    args: Prisma.MenuVariationModifierPriceOverrideDeleteManyArgs,
  ) {
    return tx.menuVariationModifierPriceOverride.deleteMany(args);
  }

  createModifierPriceOverrides(
    tx: PrismaTx,
    args: Prisma.MenuVariationModifierPriceOverrideCreateManyArgs,
  ) {
    return tx.menuVariationModifierPriceOverride.createMany(args);
  }

  async create(data: Prisma.MenuItemVariationCreateInput, tx?: PrismaTx) {
    return this.client(tx).menuItemVariation.create({
      data,
      include: this.include,
    });
  }

  async findById(id: string) {
    return this.prisma.menuItemVariation.findUnique({
      where: { id },
      include: this.include,
    });
  }

  async list(restaurantId: string | undefined, query: ListMenuVariationsDto) {
    const where: Prisma.MenuItemVariationWhereInput = {
      ...(restaurantId ? { restaurantId } : {}),
      deletedAt: null,
      ...this.resolveActiveFilter(query),
      ...(query.categoryId ? this.resolveCategoryFilter(query.categoryId) : {}),
      ...(query.search
        ? { name: { contains: query.search, mode: 'insensitive' } }
        : {}),
    };

    const orderBy = this.resolveOrderBy(query);

    const [items, total] = await this.prisma.$transaction([
      this.prisma.menuItemVariation.findMany({
        where,
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        orderBy,
        include: this.include,
      }),
      this.prisma.menuItemVariation.count({ where }),
    ]);

    return { items, total };
  }

  private resolveActiveFilter(query: ListMenuVariationsDto) {
    if (query.inactive || query.isActive === false) {
      return { isActive: false };
    }

    if (query.all || query.includeInactive) {
      return {};
    }

    return { isActive: true };
  }

  private resolveCategoryFilter(
    categoryId: string,
  ): Prisma.MenuItemVariationWhereInput {
    const itemCategoryFilter: Prisma.MenuItemWhereInput[] = [
      { categoryId },
      { category: { parentCategoryId: categoryId } },
      { categoryLinks: { some: { menuCategoryId: categoryId } } },
      {
        categoryLinks: {
          some: { menuCategory: { parentCategoryId: categoryId } },
        },
      },
    ];

    return {
      OR: [
        { categoryId },
        { category: { parentCategoryId: categoryId } },
        { categoryLinks: { some: { categoryId } } },
        {
          categoryLinks: {
            some: { category: { parentCategoryId: categoryId } },
          },
        },
        {
          itemPriceOverrides: {
            some: {
              menuItem: {
                deletedAt: null,
                isActive: true,
                OR: itemCategoryFilter,
              },
            },
          },
        },
      ],
    };
  }

  private resolveOrderBy(
    query: ListMenuVariationsDto,
  ): Prisma.MenuItemVariationOrderByWithRelationInput[] {
    const direction = query.sortOrder.toLowerCase() as 'asc' | 'desc';
    const sortBy = query.sortBy;

    if (sortBy === 'name') {
      return [{ name: direction }, { createdAt: 'desc' }];
    }

    if (sortBy === 'price') {
      return [{ price: direction }, { createdAt: 'desc' }];
    }

    if (sortBy === 'isActive') {
      return [{ isActive: direction }, { sortOrder: 'asc' }];
    }

    if (sortBy === 'createdAt' || sortBy === 'updatedAt') {
      return [{ [sortBy]: direction }, { sortOrder: 'asc' }];
    }

    return [{ sortOrder: direction }, { createdAt: 'desc' }];
  }

  async resetDefaults(categoryId: string, tx?: PrismaTx) {
    return this.client(tx).menuCategoryVariation.updateMany({
      where: { categoryId },
      data: { isDefault: false },
    });
  }

  async update(
    id: string,
    data: Prisma.MenuItemVariationUpdateInput,
    tx?: PrismaTx,
  ) {
    return this.client(tx).menuItemVariation.update({
      where: { id },
      data,
      include: this.include,
    });
  }

  async updateCategoryLinkSortOrder(
    variationId: string,
    sortOrder: number,
    tx?: PrismaTx,
  ) {
    return this.client(tx).menuCategoryVariation.updateMany({
      where: { variationId },
      data: { sortOrder },
    });
  }

  async softDelete(id: string, tx?: PrismaTx) {
    return this.client(tx).menuItemVariation.update({
      where: { id },
      data: { deletedAt: new Date(), isActive: false, isDefault: false },
      include: this.include,
    });
  }
}
