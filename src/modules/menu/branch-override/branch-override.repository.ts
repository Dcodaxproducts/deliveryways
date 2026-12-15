import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../database';

interface BranchPriceWriteInput {
  branchId: string;
  menuItemId: string;
  expectedRevision: number;
  basePriceOverride: Prisma.Decimal | null;
  variationOverrides: Array<{
    variationId: string;
    priceOverride: Prisma.Decimal | null;
  }>;
}

@Injectable()
export class BranchOverrideRepository {
  constructor(private readonly prisma: PrismaService) {}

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
    const where = await this.resolveApplicableVariationWhere(input);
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
    const where = await this.resolveApplicableVariationWhere(input);
    return this.prisma.menuItemVariation.findMany({
      where,
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      take: input.maximum + 1,
      select: { id: true },
    });
  }

  private async resolveApplicableVariationWhere(input: {
    menuItemId: string;
    restaurantId: string;
    categoryId: string;
  }): Promise<Prisma.MenuItemVariationWhereInput> {
    const activeScope: Prisma.MenuItemVariationWhereInput = {
      restaurantId: input.restaurantId,
      deletedAt: null,
      isActive: true,
    };
    const itemOverride =
      await this.prisma.menuItemVariationPriceOverride.findFirst({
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

    const categoryLink = await this.prisma.menuCategoryVariation.findFirst({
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
        const [current, currentVariationOverrides] = await Promise.all([
          tx.branchMenuItemOverride.findUnique({
            where: {
              branchId_menuItemId: {
                branchId: input.branchId,
                menuItemId: input.menuItemId,
              },
            },
            select: { revision: true, priceOverride: true },
          }),
          tx.branchMenuItemVariationOverride.findMany({
            where: {
              branchId: input.branchId,
              menuItemId: input.menuItemId,
            },
            select: { variationId: true, priceOverride: true },
          }),
        ]);
        const currentRevision = current?.revision ?? 0;
        if (currentRevision !== input.expectedRevision) {
          if (
            this.pricesMatch(
              current?.priceOverride ?? null,
              currentVariationOverrides,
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
              revision: { increment: 1 },
            },
          });
          if (updated.count !== 1) {
            return { status: 'CONFLICT' as const, revision: currentRevision };
          }
          revision = input.expectedRevision + 1;
        } else {
          await tx.branchMenuItemOverride.create({
            data: {
              branchId: input.branchId,
              menuItemId: input.menuItemId,
              isAvailable: true,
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
          },
        });
        const explicitOverrides = input.variationOverrides.filter(
          (override) => override.priceOverride !== null,
        );
        if (explicitOverrides.length > 0) {
          await tx.branchMenuItemVariationOverride.createMany({
            data: explicitOverrides.map((override) => ({
              branchId: input.branchId,
              menuItemId: input.menuItemId,
              variationId: override.variationId,
              priceOverride: override.priceOverride!,
            })),
          });
        }
        return { status: 'UPDATED' as const, revision };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  private pricesMatch(
    currentBasePrice: Prisma.Decimal | null,
    currentVariations: Array<{
      variationId: string;
      priceOverride: Prisma.Decimal;
    }>,
    desired: BranchPriceWriteInput,
  ) {
    if (!this.decimalsEqual(currentBasePrice, desired.basePriceOverride)) {
      return false;
    }
    const desiredVariations = desired.variationOverrides.filter(
      (override) => override.priceOverride !== null,
    );
    if (currentVariations.length !== desiredVariations.length) {
      return false;
    }
    const currentByVariation = new Map(
      currentVariations.map((override) => [
        override.variationId,
        override.priceOverride,
      ]),
    );
    return desiredVariations.every((override) =>
      this.decimalsEqual(
        currentByVariation.get(override.variationId) ?? null,
        override.priceOverride,
      ),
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
