import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../database';

interface BranchPriceWriteInput {
  branchId: string;
  menuItemId: string;
  expectedRevision: number;
  restaurantId: string;
  categoryId: string;
  maximumVariations: number;
  basePriceOverride: Prisma.Decimal | null;
  isAvailable?: boolean;
  variationOverrides: Array<{
    variationId: string;
    priceOverride: Prisma.Decimal | null;
    isAvailable?: boolean;
  }>;
}

@Injectable()
export class BranchOverrideRepository {
  constructor(private readonly prisma: PrismaService) {}

  findMenuItem(menuItemId: string) {
    return this.prisma.menuItem.findUnique({ where: { id: menuItemId } });
  }

  findCategory(menuCategoryId: string) {
    return this.prisma.menuCategory.findUnique({
      where: { id: menuCategoryId },
    });
  }

  findBranch(branchId: string) {
    return this.prisma.branch.findUnique({ where: { id: branchId } });
  }

  findItemScope(menuItemId: string, branchId: string) {
    return this.prisma.menuItem.findUnique({
      where: { id: menuItemId },
      select: {
        id: true,
        name: true,
        restaurantId: true,
        categoryId: true,
        basePrice: true,
        isActive: true,
        updatedAt: true,
        deletedAt: true,
        restaurant: { select: { tenantId: true } },
        branchOverrides: {
          where: { branchId },
          take: 1,
          select: {
            isAvailable: true,
            priceOverride: true,
            revision: true,
            updatedAt: true,
          },
        },
      },
    });
  }

  findBranchScope(branchId: string) {
    return this.prisma.branch.findUnique({
      where: { id: branchId },
      select: {
        id: true,
        tenantId: true,
        restaurantId: true,
        isActive: true,
        deletedAt: true,
      },
    });
  }

  async listVariationPrices(input: {
    branchId: string;
    menuItemId: string;
    restaurantId: string;
    categoryId: string;
    cursor?: string;
    limit: number;
  }) {
    const where = await this.resolveApplicableVariationWhere(
      this.prisma,
      input,
    );
    if (input.cursor) {
      const cursorExists = await this.prisma.menuItemVariation.findFirst({
        where: { ...where, id: input.cursor },
        select: { id: true },
      });
      if (!cursorExists) {
        return {
          invalidCursor: true as const,
          items: [],
          hasMore: false,
          nextCursor: null,
        };
      }
    }

    const rows = await this.prisma.menuItemVariation.findMany({
      where,
      ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
      take: input.limit + 1,
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        name: true,
        price: true,
        sortOrder: true,
        isActive: true,
        updatedAt: true,
        itemPriceOverrides: {
          where: { menuItemId: input.menuItemId },
          take: 1,
          select: { price: true, updatedAt: true },
        },
        branchPriceOverrides: {
          where: {
            branchId: input.branchId,
            menuItemId: input.menuItemId,
          },
          take: 1,
          select: { priceOverride: true, updatedAt: true },
        },
        branchAvailabilityOverrides: {
          where: {
            branchId: input.branchId,
            menuItemId: input.menuItemId,
          },
          take: 1,
          select: { isAvailable: true, updatedAt: true },
        },
      },
    });
    const hasMore = rows.length > input.limit;
    const items = hasMore ? rows.slice(0, input.limit) : rows;
    return {
      invalidCursor: false as const,
      items,
      hasMore,
      nextCursor: hasMore ? (items.at(-1)?.id ?? null) : null,
    };
  }

  async listApplicableVariationIds(input: {
    menuItemId: string;
    restaurantId: string;
    categoryId: string;
    maximum: number;
  }) {
    const where = await this.resolveApplicableVariationWhere(
      this.prisma,
      input,
    );
    return this.prisma.menuItemVariation.findMany({
      where,
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      take: input.maximum + 1,
      select: { id: true },
    });
  }

  private async resolveApplicableVariationWhere(
    client: Pick<
      Prisma.TransactionClient,
      'menuItemVariationPriceOverride' | 'menuCategoryVariation'
    >,
    input: {
      menuItemId: string;
      restaurantId: string;
      categoryId: string;
    },
  ): Promise<Prisma.MenuItemVariationWhereInput> {
    const activeScope: Prisma.MenuItemVariationWhereInput = {
      restaurantId: input.restaurantId,
      deletedAt: null,
      isActive: true,
    };
    const itemOverride = await client.menuItemVariationPriceOverride.findFirst({
      where: {
        menuItemId: input.menuItemId,
        variation: activeScope,
      },
      select: { id: true },
    });
    if (itemOverride) {
      return {
        ...activeScope,
        itemPriceOverrides: { some: { menuItemId: input.menuItemId } },
      };
    }

    const categoryLink = await client.menuCategoryVariation.findFirst({
      where: {
        categoryId: input.categoryId,
        isActive: true,
        variation: activeScope,
      },
      select: { id: true },
    });
    if (categoryLink) {
      return {
        ...activeScope,
        categoryLinks: {
          some: { categoryId: input.categoryId, isActive: true },
        },
      };
    }

    return { ...activeScope, categoryId: input.categoryId };
  }

  async replaceItemPrices(input: BranchPriceWriteInput) {
    return this.prisma.$transaction(
      async (tx) => {
        const [transactionItem, transactionBranch, transactionCategory] =
          await Promise.all([
            tx.menuItem.findUnique({
              where: { id: input.menuItemId },
              select: {
                id: true,
                restaurantId: true,
                categoryId: true,
                deletedAt: true,
              },
            }),
            tx.branch.findUnique({
              where: { id: input.branchId },
              select: {
                id: true,
                restaurantId: true,
                isActive: true,
                deletedAt: true,
              },
            }),
            tx.menuCategory.findUnique({
              where: { id: input.categoryId },
              select: {
                id: true,
                restaurantId: true,
                isActive: true,
                deletedAt: true,
              },
            }),
          ]);
        if (
          !transactionItem ||
          transactionItem.deletedAt ||
          transactionItem.restaurantId !== input.restaurantId ||
          transactionItem.categoryId !== input.categoryId ||
          !transactionCategory ||
          transactionCategory.deletedAt ||
          !transactionCategory.isActive ||
          transactionCategory.restaurantId !== transactionItem.restaurantId ||
          !transactionBranch ||
          transactionBranch.deletedAt ||
          !transactionBranch.isActive ||
          transactionBranch.restaurantId !== transactionItem.restaurantId
        ) {
          return { status: 'SCOPE_CHANGED' as const };
        }
        const applicableWhere = await this.resolveApplicableVariationWhere(tx, {
          menuItemId: transactionItem.id,
          restaurantId: transactionItem.restaurantId,
          categoryId: transactionItem.categoryId,
        });
        const applicable = await tx.menuItemVariation.findMany({
          where: applicableWhere,
          orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
          take: input.maximumVariations + 1,
          select: { id: true },
        });
        if (applicable.length > input.maximumVariations) {
          return { status: 'TOO_MANY_VARIATIONS' as const };
        }
        const applicableIds = applicable.map((variation) => variation.id);
        const suppliedIds = input.variationOverrides.map(
          (override) => override.variationId,
        );
        if (
          suppliedIds.length !== applicableIds.length ||
          suppliedIds.some((id) => !applicableIds.includes(id))
        ) {
          return { status: 'INVALID_VARIATIONS' as const };
        }

        const [current, currentPrices, currentAvailabilities] =
          await Promise.all([
            tx.branchMenuItemOverride.findUnique({
              where: {
                branchId_menuItemId: {
                  branchId: input.branchId,
                  menuItemId: input.menuItemId,
                },
              },
              select: {
                revision: true,
                priceOverride: true,
                isAvailable: true,
              },
            }),
            tx.branchMenuItemVariationOverride.findMany({
              where: {
                branchId: input.branchId,
                menuItemId: input.menuItemId,
                variationId: { in: applicableIds },
              },
              select: { variationId: true, priceOverride: true },
            }),
            tx.branchMenuItemVariationAvailabilityOverride.findMany({
              where: {
                branchId: input.branchId,
                menuItemId: input.menuItemId,
                variationId: { in: applicableIds },
              },
              select: { variationId: true, isAvailable: true },
            }),
          ]);
        const currentRevision = current?.revision ?? 0;
        if (currentRevision !== input.expectedRevision) {
          if (
            this.overridesMatch(
              current?.priceOverride ?? null,
              current?.isAvailable ?? true,
              currentPrices,
              currentAvailabilities,
              input,
            )
          ) {
            return { status: 'REPLAY' as const, revision: currentRevision };
          }
          return { status: 'CONFLICT' as const, revision: currentRevision };
        }

        let revision: number;
        if (current) {
          const updated = await tx.branchMenuItemOverride.updateMany({
            where: {
              branchId: input.branchId,
              menuItemId: input.menuItemId,
              revision: input.expectedRevision,
            },
            data: {
              priceOverride: input.basePriceOverride,
              ...(input.isAvailable === undefined
                ? {}
                : { isAvailable: input.isAvailable }),
              revision: { increment: 1 },
            },
          });
          if (updated.count !== 1)
            return { status: 'CONFLICT' as const, revision: currentRevision };
          revision = input.expectedRevision + 1;
        } else {
          await tx.branchMenuItemOverride.create({
            data: {
              branchId: input.branchId,
              menuItemId: input.menuItemId,
              isAvailable: input.isAvailable ?? true,
              priceOverride: input.basePriceOverride,
              revision: 1,
            },
          });
          revision = 1;
        }

        await tx.branchMenuItemVariationOverride.deleteMany({
          where: {
            branchId: input.branchId,
            menuItemId: input.menuItemId,
            variationId: { in: applicableIds },
          },
        });
        const prices = input.variationOverrides.filter(
          (override) => override.priceOverride !== null,
        );
        if (prices.length) {
          await tx.branchMenuItemVariationOverride.createMany({
            data: prices.map((override) => ({
              branchId: input.branchId,
              menuItemId: input.menuItemId,
              variationId: override.variationId,
              priceOverride: override.priceOverride!,
            })),
          });
        }

        const availability = input.variationOverrides.filter(
          (override) => override.isAvailable !== undefined,
        );
        if (availability.length) {
          const availabilityIds = availability.map(
            (override) => override.variationId,
          );
          await tx.branchMenuItemVariationAvailabilityOverride.deleteMany({
            where: {
              branchId: input.branchId,
              menuItemId: input.menuItemId,
              variationId: { in: availabilityIds },
            },
          });
          await tx.branchMenuItemVariationAvailabilityOverride.createMany({
            data: availability.map((override) => ({
              branchId: input.branchId,
              menuItemId: input.menuItemId,
              variationId: override.variationId,
              isAvailable: override.isAvailable!,
            })),
          });
        }
        return { status: 'UPDATED' as const, revision };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  private overridesMatch(
    currentBasePrice: Prisma.Decimal | null,
    currentIsAvailable: boolean,
    currentPrices: Array<{
      variationId: string;
      priceOverride: Prisma.Decimal;
    }>,
    currentAvailabilities: Array<{ variationId: string; isAvailable: boolean }>,
    desired: BranchPriceWriteInput,
  ) {
    if (!this.decimalsEqual(currentBasePrice, desired.basePriceOverride))
      return false;
    if (
      desired.isAvailable !== undefined &&
      currentIsAvailable !== desired.isAvailable
    )
      return false;
    const desiredPrices = desired.variationOverrides.filter(
      (override) => override.priceOverride !== null,
    );
    if (currentPrices.length !== desiredPrices.length) return false;
    const currentPriceByVariation = new Map(
      currentPrices.map((override) => [
        override.variationId,
        override.priceOverride,
      ]),
    );
    if (
      !desiredPrices.every((override) =>
        this.decimalsEqual(
          currentPriceByVariation.get(override.variationId) ?? null,
          override.priceOverride,
        ),
      )
    )
      return false;
    const currentAvailabilityByVariation = new Map(
      currentAvailabilities.map((override) => [
        override.variationId,
        override.isAvailable,
      ]),
    );
    return desired.variationOverrides.every(
      (override) =>
        override.isAvailable === undefined ||
        (currentAvailabilityByVariation.get(override.variationId) ?? true) ===
          override.isAvailable,
    );
  }

  private decimalsEqual(
    left: Prisma.Decimal | null,
    right: Prisma.Decimal | null,
  ) {
    if (left === null || right === null) {
      return left === right;
    }
    return left.equals(right);
  }

  async upsertItemOverride(
    branchId: string,
    menuItemId: string,
    payload: { isAvailable: boolean; priceOverride?: Prisma.Decimal },
  ) {
    return this.prisma.branchMenuItemOverride.upsert({
      where: { branchId_menuItemId: { branchId, menuItemId } },
      update: { ...payload, revision: { increment: 1 } },
      create: {
        branchId,
        menuItemId,
        ...payload,
      },
    });
  }

  async upsertCategoryOverride(
    branchId: string,
    menuCategoryId: string,
    isVisible: boolean,
  ) {
    return this.prisma.branchCategoryOverride.upsert({
      where: { branchId_menuCategoryId: { branchId, menuCategoryId } },
      update: { isVisible },
      create: {
        branchId,
        menuCategoryId,
        isVisible,
      },
    });
  }
}
