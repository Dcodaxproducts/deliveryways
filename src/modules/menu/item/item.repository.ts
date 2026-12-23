import { Injectable } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { PrismaService } from '../../../database';
import { PrismaTx } from '../../../common/types';
import { ListMenuItemsDto, MAX_MENU_REORDER_ITEMS } from './dto';

@Injectable()
export class MenuItemRepository {
  constructor(private readonly prisma: PrismaService) {}

  private client(tx?: PrismaTx): PrismaTx | PrismaClient {
    return tx ?? this.prisma;
  }

  transaction<T>(
    operation: (tx: PrismaTx) => Promise<T>,
    options?: { maxWait?: number; timeout?: number },
  ): Promise<T> {
    return this.prisma.$transaction(operation, options);
  }

  createManyWithLinks(
    restaurantId: string,
    payload: Prisma.MenuItemCreateManyInput[],
    categoryLinks: Array<{ slug: string; categoryIds: string[] }>,
    cuisineLinks: Array<{ slug: string; cuisineIds: string[] }>,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const created = await tx.menuItem.createMany({ data: payload });
      const items = await tx.menuItem.findMany({
        where: {
          restaurantId,
          slug: { in: categoryLinks.map((link) => link.slug) },
        },
        select: { id: true, slug: true },
      });
      const itemIdsBySlug = new Map(items.map((item) => [item.slug, item.id]));
      await tx.menuItemCategory.createMany({
        data: categoryLinks.flatMap((link) => {
          const menuItemId = itemIdsBySlug.get(link.slug);
          if (!menuItemId) return [];
          return link.categoryIds.map((menuCategoryId, sortOrder) => ({
            menuItemId,
            menuCategoryId,
            sortOrder,
          }));
        }),
        skipDuplicates: true,
      });
      const cuisineRows = cuisineLinks.flatMap((link) => {
        const menuItemId = itemIdsBySlug.get(link.slug);
        if (!menuItemId) return [];
        return link.cuisineIds.map((cuisineId, sortOrder) => ({
          menuItemId,
          cuisineId,
          sortOrder,
        }));
      });
      if (cuisineRows.length) {
        await tx.menuItemCuisine.createMany({
          data: cuisineRows,
          skipDuplicates: true,
        });
      }
      return created;
    });
  }

  findForDuplicate(id: string) {
    return this.prisma.menuItem.findUnique({
      where: { id },
      include: {
        modifierLinks: {
          orderBy: [{ sortOrder: 'asc' }],
          include: {
            modifierGroup: {
              include: {
                modifierLinks: {
                  orderBy: [{ sortOrder: 'asc' }],
                  select: { modifierId: true, sortOrder: true },
                },
              },
            },
          },
        },
        modifierPriceOverrides: true,
        variationPriceOverrides: { include: { variation: true } },
        variationModifierPriceOverrides: true,
      },
    });
  }

  findMenuForReorder(id: string) {
    return this.prisma.restaurantMenu.findUnique({
      where: { id },
      select: { id: true, restaurantId: true, deletedAt: true },
    });
  }

  reorderMenuItems(menuId: string, requestedOrder: string[]) {
    const requestedIdSet = new Set(requestedOrder);
    return this.prisma.$transaction(
      async (tx) => {
        const allLinks = await tx.restaurantMenuItem.findMany({
          where: { restaurantMenuId: menuId },
          orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
          select: { id: true, menuItemId: true },
          take: MAX_MENU_REORDER_ITEMS + 1,
        });
        if (allLinks.length > MAX_MENU_REORDER_ITEMS)
          return 'TOO_LARGE' as const;
        const linkByMenuItemId = new Map(
          allLinks.map((link) => [link.menuItemId, link]),
        );
        if (requestedOrder.some((id) => !linkByMenuItemId.has(id))) {
          return 'INVALID' as const;
        }
        let requestedIndex = 0;
        const completeLinks = allLinks.map((link) =>
          requestedIdSet.has(link.menuItemId)
            ? { ...link, menuItemId: requestedOrder[requestedIndex++] }
            : link,
        );
        for (const [sortOrder, entry] of completeLinks.entries()) {
          await tx.restaurantMenuItem.update({
            where: {
              id: linkByMenuItemId.get(entry.menuItemId)?.id ?? entry.id,
            },
            data: { sortOrder },
          });
        }
        return completeLinks.length;
      },
      { maxWait: 5_000, timeout: 30_000 },
    );
  }

  findActiveItemsForReorder(ids: string[]) {
    return this.prisma.menuItem.findMany({
      where: { id: { in: ids }, deletedAt: null },
      select: { id: true, restaurantId: true },
    });
  }

  findMenuItemLink(menuId: string, itemId: string) {
    return this.prisma.restaurantMenuItem.findUnique({
      where: {
        restaurantMenuId_menuItemId: {
          restaurantMenuId: menuId,
          menuItemId: itemId,
        },
      },
      select: { id: true },
    });
  }

  reorderMenuItemLink(id: string, sortOrder: number) {
    return this.prisma.restaurantMenuItem.update({
      where: { id },
      data: { sortOrder },
      select: { menuItemId: true, restaurantMenuId: true, sortOrder: true },
    });
  }

  findForReorder(id: string) {
    return this.prisma.menuItem.findUnique({
      where: { id },
      select: { id: true, restaurantId: true, deletedAt: true },
    });
  }

  reorderOne(id: string, sortOrder: number) {
    return this.prisma.menuItem.update({
      where: { id },
      data: { sortOrder },
      select: { id: true, sortOrder: true },
    });
  }

  restaurantBelongsToTenant(restaurantId: string, tenantId: string) {
    return this.prisma.restaurant.findFirst({
      where: { id: restaurantId, tenantId, deletedAt: null },
      select: { id: true },
    });
  }

  findActiveCategories(restaurantId: string, ids: string[]) {
    return this.prisma.menuCategory.findMany({
      where: { id: { in: ids }, restaurantId, deletedAt: null },
      select: { id: true },
    });
  }

  findActiveCuisines(ids: string[]) {
    return this.prisma.cuisine.findMany({
      where: { id: { in: ids }, deletedAt: null },
      select: { id: true },
    });
  }

  countActiveModifiers(restaurantId: string, ids: string[]) {
    return this.prisma.modifier.count({
      where: { id: { in: ids }, deletedAt: null, restaurantId },
    });
  }

  countItemsUsingProductLabel(tenantId: string, value: string) {
    return this.prisma.menuItem.count({
      where: {
        restaurant: { tenantId },
        deletedAt: null,
        dietaryFlags: { array_contains: [value] },
      },
    });
  }

  findRestaurantProductLabelSettings(restaurantId: string) {
    return this.prisma.restaurant.findFirst({
      where: { id: restaurantId, deletedAt: null },
      select: { tenant: { select: { settings: true } } },
    });
  }

  upsertGlobalProductLabels(defaultLabels: Prisma.InputJsonValue) {
    return this.prisma.globalSetting.upsert({
      where: { scopeKey: 'GLOBAL' },
      update: {},
      create: { scopeKey: 'GLOBAL', productLabels: defaultLabels },
      select: { productLabels: true },
    });
  }

  updateTenantSettings(tenantId: string, settings: Prisma.InputJsonValue) {
    return this.prisma.tenant.update({
      where: { id: tenantId },
      data: { settings },
    });
  }

  findRestaurantTenantSettings(restaurantId: string) {
    return this.prisma.restaurant.findFirst({
      where: { id: restaurantId, deletedAt: null },
      select: { tenantId: true, tenant: { select: { settings: true } } },
    });
  }

  findActiveTenantSettings(tenantId: string) {
    return this.prisma.tenant.findFirst({
      where: { id: tenantId, deletedAt: null },
      select: { settings: true },
    });
  }

  countItemsUsingAllergenCode(tenantId: string, code: string) {
    return this.prisma.menuItem.count({
      where: {
        restaurant: { tenantId },
        deletedAt: null,
        allergenFlags: { array_contains: [code] },
      },
    });
  }

  findGlobalTaxSettings() {
    return this.prisma.globalSetting.findUnique({
      where: { scopeKey: 'GLOBAL' },
      select: { taxTypes: true, globalTaxPercentage: true },
    });
  }

  createModifierGroupLink(
    tx: PrismaTx,
    args: Prisma.MenuItemModifierGroupCreateArgs,
  ) {
    return tx.menuItemModifierGroup.create(args);
  }

  deleteModifierOverrides(
    tx: PrismaTx,
    args: Prisma.MenuItemModifierPriceOverrideDeleteManyArgs,
  ) {
    return tx.menuItemModifierPriceOverride.deleteMany(args);
  }

  createModifierOverrides(
    tx: PrismaTx,
    args: Prisma.MenuItemModifierPriceOverrideCreateManyArgs,
  ) {
    return tx.menuItemModifierPriceOverride.createMany(args);
  }

  deleteCategoryLinks(
    tx: PrismaTx,
    args: Prisma.MenuItemCategoryDeleteManyArgs,
  ) {
    return tx.menuItemCategory.deleteMany(args);
  }

  createCategoryLinks(
    tx: PrismaTx,
    args: Prisma.MenuItemCategoryCreateManyArgs,
  ) {
    return tx.menuItemCategory.createMany(args);
  }

  deleteCuisineLinks(tx: PrismaTx, args: Prisma.MenuItemCuisineDeleteManyArgs) {
    return tx.menuItemCuisine.deleteMany(args);
  }

  createCuisineLinks(tx: PrismaTx, args: Prisma.MenuItemCuisineCreateManyArgs) {
    return tx.menuItemCuisine.createMany(args);
  }

  findVariations(tx: PrismaTx, args: Prisma.MenuItemVariationFindManyArgs) {
    return tx.menuItemVariation.findMany(args);
  }

  deleteVariationOverrides(
    tx: PrismaTx,
    args: Prisma.MenuItemVariationPriceOverrideDeleteManyArgs,
  ) {
    return tx.menuItemVariationPriceOverride.deleteMany(args);
  }

  deleteVariationModifierOverrides(
    tx: PrismaTx,
    args: Prisma.MenuVariationModifierPriceOverrideDeleteManyArgs,
  ) {
    return tx.menuVariationModifierPriceOverride.deleteMany(args);
  }

  createVariationOverrides(
    tx: PrismaTx,
    args: Prisma.MenuItemVariationPriceOverrideCreateManyArgs,
  ) {
    return tx.menuItemVariationPriceOverride.createMany(args);
  }

  createVariationModifierOverrides(
    tx: PrismaTx,
    args: Prisma.MenuVariationModifierPriceOverrideCreateManyArgs,
  ) {
    return tx.menuVariationModifierPriceOverride.createMany(args);
  }

  private resolveListOrderBy(
    query: ListMenuItemsDto,
  ): Prisma.MenuItemOrderByWithRelationInput[] {
    const direction = query.sortOrder.toLowerCase() as 'asc' | 'desc';

    if (query.sortBy === 'sortOrder') {
      return [{ sortOrder: direction }, { createdAt: 'desc' }, { id: 'asc' }];
    }

    return [
      { sortOrder: 'asc' },
      { [query.sortBy]: direction },
      { id: 'asc' },
    ] as Prisma.MenuItemOrderByWithRelationInput[];
  }

  async create(data: Prisma.MenuItemCreateInput, tx?: PrismaTx) {
    return this.client(tx).menuItem.create({ data });
  }

  async createMany(data: Prisma.MenuItemCreateManyInput[]) {
    return this.prisma.menuItem.createMany({ data });
  }

  async getNextRestaurantSortOrder(restaurantId: string, tx?: PrismaTx) {
    const lastItem = await this.client(tx).menuItem.findFirst({
      where: { restaurantId, deletedAt: null },
      orderBy: [{ sortOrder: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }],
      select: { sortOrder: true },
    });

    return (lastItem?.sortOrder ?? 0) + 1;
  }

  async findById(id: string) {
    return this.prisma.menuItem.findUnique({ where: { id } });
  }

  async findByRestaurantAndSlug(
    restaurantId: string,
    slug: string,
    excludeId?: string,
  ) {
    return this.prisma.menuItem.findFirst({
      where: {
        restaurantId,
        slug,
        ...(excludeId ? { id: { not: excludeId } } : {}),
      },
      select: { id: true, deletedAt: true },
    });
  }

  async findByRestaurantAndSku(
    restaurantId: string,
    sku: string,
    excludeId?: string,
  ) {
    return this.prisma.menuItem.findFirst({
      where: {
        restaurantId,
        sku,
        ...(excludeId ? { id: { not: excludeId } } : {}),
      },
      select: { id: true, deletedAt: true },
    });
  }

  async reorderRestaurantItems(
    restaurantId: string,
    items: Array<{ id: string; sortOrder: number }>,
    categoryId?: string,
  ) {
    const requestedIds = items
      .slice()
      .sort((left, right) => left.sortOrder - right.sortOrder)
      .map((item) => item.id);
    const requestedIdSet = new Set(requestedIds);

    return this.prisma.$transaction(
      async (tx) => {
        const currentItems = await tx.menuItem.findMany({
          where: {
            restaurantId,
            deletedAt: null,
            ...(categoryId
              ? {
                  OR: [
                    { categoryId },
                    {
                      categoryLinks: { some: { menuCategoryId: categoryId } },
                    },
                  ],
                }
              : {}),
          },
          orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
          select: { id: true },
          take: MAX_MENU_REORDER_ITEMS + 1,
        });

        if (currentItems.length > MAX_MENU_REORDER_ITEMS) {
          return 'TOO_LARGE' as const;
        }

        const currentIdSet = new Set(currentItems.map((item) => item.id));

        if (requestedIds.some((id) => !currentIdSet.has(id))) {
          return null;
        }

        const orderedIds = [
          ...requestedIds,
          ...currentItems
            .map((item) => item.id)
            .filter((id) => !requestedIdSet.has(id)),
        ];

        for (const [index, id] of orderedIds.entries()) {
          await tx.menuItem.update({
            where: { id },
            data: { sortOrder: index + 1 },
          });
        }

        return orderedIds.length;
      },
      { maxWait: 5_000, timeout: 30_000 },
    );
  }

  async list(restaurantId: string | undefined, query: ListMenuItemsDto) {
    const menuId = query.menuId ?? query.menu_id;
    const andFilters: Prisma.MenuItemWhereInput[] = [];

    if (query.categoryId) {
      andFilters.push({
        OR: [
          { categoryId: query.categoryId },
          { categoryLinks: { some: { menuCategoryId: query.categoryId } } },
        ],
      });
    }

    if (menuId) {
      andFilters.push({
        OR: [
          {
            menuLinks: {
              some: {
                restaurantMenuId: menuId,
                ...(query.includeInactive ? {} : { isActive: true }),
              },
            },
          },
          {
            category: {
              menuLinks: { some: { restaurantMenuId: menuId } },
            },
          },
          {
            categoryLinks: {
              some: {
                menuCategory: {
                  menuLinks: { some: { restaurantMenuId: menuId } },
                },
              },
            },
          },
        ],
      });
    }

    if (query.search) {
      andFilters.push({
        OR: [
          { name: { contains: query.search, mode: 'insensitive' } },
          { slug: { contains: query.search, mode: 'insensitive' } },
          { sku: { contains: query.search, mode: 'insensitive' } },
          {
            category: {
              OR: [
                { name: { contains: query.search, mode: 'insensitive' } },
                { slug: { contains: query.search, mode: 'insensitive' } },
              ],
            },
          },
          {
            categoryLinks: {
              some: {
                menuCategory: {
                  OR: [
                    {
                      name: { contains: query.search, mode: 'insensitive' },
                    },
                    {
                      slug: { contains: query.search, mode: 'insensitive' },
                    },
                  ],
                },
              },
            },
          },
        ],
      });
    }

    const where: Prisma.MenuItemWhereInput = {
      ...(restaurantId ? { restaurantId } : {}),
      deletedAt: null,
      ...this.resolveActiveFilter(query),
      ...(query.supportsSplitPizza
        ? { dietaryFlags: { array_contains: ['__SPLIT_PIZZA_ENABLED__'] } }
        : {}),
      ...(andFilters.length ? { AND: andFilters } : {}),
    };

    const [items, total] = await this.prisma.$transaction([
      this.prisma.menuItem.findMany({
        where,
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        orderBy: this.resolveListOrderBy(query),
        include: {
          restaurant: {
            select: {
              id: true,
              name: true,
              slug: true,
              logoUrl: true,
              coverImage: true,
              settings: true,
              tenant: { select: { settings: true } },
            },
          },
          category: {
            select: {
              id: true,
              name: true,
              slug: true,
              imageUrl: true,
              variations: {
                where: {
                  deletedAt: null,
                  ...(query.includeInactive ? {} : { isActive: true }),
                },
                include: {
                  modifierPriceOverrides: { where: { menuItemId: null } },
                  itemPriceOverrides: true,
                },
                orderBy: { sortOrder: 'asc' },
              },
              variationLinks: {
                where: { ...(query.includeInactive ? {} : { isActive: true }) },
                include: {
                  variation: {
                    include: {
                      modifierPriceOverrides: { where: { menuItemId: null } },
                      itemPriceOverrides: true,
                    },
                  },
                },
                orderBy: [{ sortOrder: 'asc' }],
              },
              menuLinks: {
                orderBy: [{ sortOrder: 'asc' }],
                include: {
                  restaurantMenu: {
                    select: {
                      id: true,
                      name: true,
                      slug: true,
                      isActive: true,
                    },
                  },
                },
              },
              modifierLinks: {
                orderBy: [{ sortOrder: 'asc' }],
                include: {
                  modifierGroup: {
                    include: {
                      modifierLinks: {
                        where: {
                          modifier: { deletedAt: null, isActive: true },
                        },
                        orderBy: [
                          { sortOrder: 'asc' },
                          { modifier: { createdAt: 'asc' } },
                        ],
                        include: {
                          modifier: {
                            include: {
                              category: true,
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          categoryLinks: {
            orderBy: [{ sortOrder: 'asc' }],
            include: {
              menuCategory: {
                select: { id: true, name: true, slug: true, imageUrl: true },
              },
            },
          },
          cuisineLinks: {
            orderBy: [{ sortOrder: 'asc' }],
            include: {
              cuisine: {
                select: { id: true, name: true, slug: true, imageUrl: true },
              },
            },
          },
          menuLinks: {
            where: { ...(query.includeInactive ? {} : { isActive: true }) },
            orderBy: [{ sortOrder: 'asc' }],
            include: {
              restaurantMenu: {
                select: {
                  id: true,
                  name: true,
                  slug: true,
                  isActive: true,
                },
              },
            },
          },
          modifierLinks: {
            orderBy: [{ sortOrder: 'asc' }],
            include: {
              modifierGroup: {
                include: {
                  modifierLinks: {
                    where: {
                      modifier: { deletedAt: null },
                    },
                    include: {
                      modifier: {
                        include: {
                          category: true,
                          itemPriceOverrides: true,
                          variationPriceOverrides: true,
                        },
                      },
                    },
                    orderBy: { sortOrder: 'asc' },
                  },
                },
              },
            },
          },
          modifierPriceOverrides: {
            include: {
              modifier: {
                include: {
                  itemPriceOverrides: true,
                  variationPriceOverrides: true,
                },
              },
            },
            orderBy: [{ modifier: { sortOrder: 'asc' } }],
          },
          variationPriceOverrides: {
            include: {
              variation: {
                include: {
                  modifierPriceOverrides: { where: { menuItemId: null } },
                  itemPriceOverrides: true,
                },
              },
            },
            orderBy: [{ variation: { sortOrder: 'asc' } }],
          },
          variationModifierPriceOverrides: true,
          branchOverrides: query.branchId
            ? {
                where: { branchId: query.branchId },
                take: 1,
                select: { priceOverride: true, isAvailable: true },
              }
            : false,
          branchVariationAvailabilityOverrides: query.branchId
            ? {
                where: { branchId: query.branchId },
                select: { variationId: true, isAvailable: true },
              }
            : false,
          _count: {
            select: {
              modifierLinks: true,
              menuLinks: true,
            },
          },
        },
      }),
      this.prisma.menuItem.count({ where }),
    ]);

    return {
      items: items.map((item) => {
        const itemVariations = item.variationPriceOverrides.length
          ? item.variationPriceOverrides.map((override) => ({
              ...override.variation,
              itemPriceOverrides: [override],
              baseAvailability: override.variation.isActive,
            }))
          : item.category.variationLinks.length
            ? item.category.variationLinks.map((link) => ({
                ...link.variation,
                sortOrder: link.sortOrder,
                isDefault: link.isDefault,
                masterIsActive: link.variation.isActive,
                linkIsActive: link.isActive,
                baseAvailability: link.variation.isActive && link.isActive,
                isActive: link.variation.isActive && link.isActive,
              }))
            : item.category.variations.map((variation) => ({
                ...variation,
                baseAvailability: variation.isActive,
              }));
        const variations = this.resolveItemVariations(
          item.id,
          itemVariations,
          item.variationModifierPriceOverrides,
        );
        const modifiers = this.resolveItemModifiers(
          item.modifierPriceOverrides,
        );
        const modifierGroups = this.resolveItemModifierGroups(
          item.modifierLinks,
        );
        const branchOverride = item.branchOverrides?.[0] ?? null;
        const branchAvailabilityByVariation = new Map(
          (item.branchVariationAvailabilityOverrides ?? []).map((override) => [
            override.variationId,
            override.isAvailable,
          ]),
        );
        const baseAvailabilityByVariation = new Map(
          itemVariations.map((variation) => [
            variation.id,
            variation.baseAvailability,
          ]),
        );
        const availableVariations = variations.filter(
          (variation) =>
            baseAvailabilityByVariation.get(variation.id) !== false &&
            branchAvailabilityByVariation.get(variation.id) !== false,
        ).length;
        const effectivePrice = branchOverride?.priceOverride ?? item.basePrice;
        const effectiveAvailability =
          item.isActive && (branchOverride?.isAvailable ?? true);

        return {
          ...item,
          categories: item.categoryLinks.map((link) => link.menuCategory),
          categoryIds: item.categoryLinks.map((link) => link.menuCategoryId),
          cuisines: item.cuisineLinks.map((link) => link.cuisine),
          cuisineIds: item.cuisineLinks.map((link) => link.cuisineId),
          category: {
            ...item.category,
            variations,
          },
          variations,
          modifiers,
          modifierGroups,
          baseAvailability: item.isActive,
          availabilityOverride: branchOverride?.isAvailable ?? null,
          effectiveAvailability,
          availabilitySource: branchOverride ? 'BRANCH_OVERRIDE' : 'BASE',
          priceOverride: branchOverride?.priceOverride ?? null,
          branchEffectivePrice: effectivePrice,
          effectivePrice,
          variationStatusSummary: {
            total: variations.length,
            unavailable: variations.length - availableVariations,
            available: availableVariations,
          },
          branchManagement: {
            branchId: query.branchId ?? null,
            effectivePrice,
            priceSource: branchOverride?.priceOverride
              ? 'BRANCH_OVERRIDE'
              : 'BASE',
            baseAvailability: item.isActive,
            availabilityOverride: branchOverride?.isAvailable ?? null,
            effectiveAvailability,
            availabilitySource: branchOverride ? 'BRANCH_OVERRIDE' : 'MASTER',
            variationCount: variations.length,
            availableVariationCount: availableVariations,
            unavailableVariationCount: variations.length - availableVariations,
          },
          _count: {
            ...item._count,
            variations: variations.length,
            modifiers: modifiers.length,
            modifierGroups: modifierGroups.length,
          },
        };
      }),
      total,
    };
  }

  private resolveActiveFilter(query: ListMenuItemsDto) {
    if (query.inactive) {
      return { isActive: false };
    }

    if (query.all || query.includeInactive) {
      return {};
    }

    return { isActive: true };
  }

  private resolveItemModifiers(
    modifierPriceOverrides: Array<{
      priceDelta: Prisma.Decimal;
      isRequired: boolean;
      modifier: {
        id: string;
        name: string;
        priceDelta: Prisma.Decimal;
        sortOrder: number;
      };
    }>,
  ) {
    return modifierPriceOverrides.map((override) => ({
      id: override.modifier.id,
      name: override.modifier.name,
      priceDelta: override.priceDelta,
      isRequired: override.isRequired,
      sortOrder: override.modifier.sortOrder,
    }));
  }

  private resolveItemModifierGroups(
    modifierLinks: Array<{
      sortOrder: number;
      selectionType?: 'SINGLE' | 'MULTIPLE';
      minSelect?: number;
      maxSelect?: number;
      modifierGroup: {
        id: string;
        name: string;
        description: string | null;
        minSelect: number;
        maxSelect: number;
        isRequired: boolean;
        modifierLinks: Array<{
          sortOrder: number;
          modifier: {
            id: string;
            name: string;
            priceDelta: Prisma.Decimal;
            sortOrder: number;
            category?: {
              id: string;
              name: string;
              slug: string;
            };
          };
        }>;
      };
    }>,
  ) {
    return modifierLinks.map((link) => ({
      id: link.modifierGroup.id,
      name: link.modifierGroup.name,
      description: link.modifierGroup.description,
      selectionType: link.selectionType ?? 'SINGLE',
      minSelect: link.minSelect ?? link.modifierGroup.minSelect,
      maxSelect: link.maxSelect ?? link.modifierGroup.maxSelect,
      isRequired: (link.minSelect ?? link.modifierGroup.minSelect) > 0,
      sortOrder: link.sortOrder,
      modifiers: link.modifierGroup.modifierLinks.map((modifierLink) => ({
        id: modifierLink.modifier.id,
        name: modifierLink.modifier.name,
        priceDelta: modifierLink.modifier.priceDelta,
        sortOrder: modifierLink.sortOrder,
        category: modifierLink.modifier.category,
      })),
    }));
  }

  private resolveItemVariations(
    menuItemId: string,
    variations: Array<{
      id: string;
      price: Prisma.Decimal;
      modifierPriceOverrides?: Array<{
        modifierId: string;
        menuItemId: string | null;
        priceDelta: Prisma.Decimal;
      }>;
      itemPriceOverrides?: Array<{
        menuItemId: string;
        price: Prisma.Decimal;
        pickupPrice: Prisma.Decimal | null;
        displayText: string | null;
      }>;
    }>,
    variationModifierPriceOverrides: Array<{
      variationId: string;
      modifierId: string;
      menuItemId: string | null;
      priceDelta: Prisma.Decimal;
    }> = [],
  ) {
    return variations.map((variation) => {
      const override = variation.itemPriceOverrides?.find(
        (itemOverride) => itemOverride.menuItemId === menuItemId,
      );
      const modifierPriceOverrides = new Map(
        (variation.modifierPriceOverrides ?? []).map((modifierOverride) => [
          modifierOverride.modifierId,
          modifierOverride,
        ]),
      );

      variationModifierPriceOverrides
        .filter(
          (modifierOverride) =>
            modifierOverride.variationId === variation.id &&
            modifierOverride.menuItemId === menuItemId,
        )
        .forEach((modifierOverride) => {
          modifierPriceOverrides.set(
            modifierOverride.modifierId,
            modifierOverride,
          );
        });

      return {
        ...variation,
        price: override?.price ?? variation.price,
        pickupPrice: override?.pickupPrice ?? null,
        displayText: override?.displayText ?? null,
        modifierPriceOverrides: Array.from(modifierPriceOverrides.values()),
      };
    });
  }

  async update(id: string, data: Prisma.MenuItemUpdateInput, tx?: PrismaTx) {
    return this.client(tx).menuItem.update({ where: { id }, data });
  }

  async softDelete(id: string, tx?: PrismaTx) {
    return this.client(tx).menuItem.update({
      where: { id },
      data: { deletedAt: new Date(), isActive: false },
    });
  }

  countOrderItems(menuItemId: string, tx?: PrismaTx) {
    return this.client(tx).orderItem.count({
      where: { menuItemId },
    });
  }

  deleteMenuLinks(menuItemId: string, tx?: PrismaTx) {
    return this.client(tx).restaurantMenuItem.deleteMany({
      where: { menuItemId },
    });
  }

  deleteModifierLinks(menuItemId: string, tx?: PrismaTx) {
    return this.client(tx).menuItemModifierGroup.deleteMany({
      where: { menuItemId },
    });
  }

  deleteModifierPriceOverrides(menuItemId: string, tx?: PrismaTx) {
    return this.client(tx).menuItemModifierPriceOverride.deleteMany({
      where: { menuItemId },
    });
  }

  deleteVariationPriceOverrides(menuItemId: string, tx?: PrismaTx) {
    return this.client(tx).menuItemVariationPriceOverride.deleteMany({
      where: { menuItemId },
    });
  }

  deleteVariationModifierPriceOverrides(menuItemId: string, tx?: PrismaTx) {
    return this.client(tx).menuVariationModifierPriceOverride.deleteMany({
      where: { menuItemId },
    });
  }

  deleteCartItems(menuItemId: string, tx?: PrismaTx) {
    return this.client(tx).cartItem.deleteMany({
      where: { menuItemId },
    });
  }

  deleteGroupOrderItems(menuItemId: string, tx?: PrismaTx) {
    return this.client(tx).groupOrderItem.deleteMany({
      where: { menuItemId },
    });
  }

  deletePosDraftItems(menuItemId: string, tx?: PrismaTx) {
    return this.client(tx).posOrderDraftItem.deleteMany({
      where: { menuItemId },
    });
  }

  deleteBranchOverrides(menuItemId: string, tx?: PrismaTx) {
    return this.client(tx).branchMenuItemOverride.deleteMany({
      where: { menuItemId },
    });
  }

  deleteRecipes(menuItemId: string, tx?: PrismaTx) {
    return this.client(tx).menuItemRecipe.deleteMany({
      where: { menuItemId },
    });
  }

  clearCouponScopes(menuItemId: string, tx?: PrismaTx) {
    return this.client(tx).coupon.updateMany({
      where: { scopeMenuItemId: menuItemId },
      data: { scopeMenuItemId: null },
    });
  }

  hardDelete(id: string, tx?: PrismaTx) {
    return this.client(tx).menuItem.delete({ where: { id } });
  }
}
