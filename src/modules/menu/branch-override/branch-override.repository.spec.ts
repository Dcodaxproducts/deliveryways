import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../database';
import { BranchOverrideRepository } from './branch-override.repository';

describe('BranchOverrideRepository branch prices', () => {
  it('updates base and variation overrides in one serializable transaction', async () => {
    const tx = {
      menuItem: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'item-1',
          restaurantId: 'restaurant-1',
          categoryId: 'category-1',
          deletedAt: null,
        }),
      },
      branch: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'branch-1',
          restaurantId: 'restaurant-1',
          isActive: true,
          deletedAt: null,
        }),
      },
      menuCategory: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'category-1',
          restaurantId: 'restaurant-1',
          isActive: true,
          deletedAt: null,
        }),
      },
      menuItemVariationPriceOverride: {
        findFirst: jest.fn().mockResolvedValue({ id: 'item-override' }),
      },
      menuCategoryVariation: { findFirst: jest.fn() },
      menuItemVariation: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ id: 'variation-1' }, { id: 'variation-2' }]),
      },
      branchMenuItemOverride: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'override-1' }),
        updateMany: jest.fn(),
      },
      branchMenuItemVariationOverride: {
        findMany: jest.fn().mockResolvedValue([]),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      branchMenuItemVariationAvailabilityOverride: {
        findMany: jest.fn().mockResolvedValue([]),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
        createMany: jest.fn().mockResolvedValue({ count: 2 }),
      },
    };
    const prisma = {
      $transaction: jest.fn(
        (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
      ),
    };
    const repository = new BranchOverrideRepository(
      prisma as unknown as PrismaService,
    );

    const result = await repository.replaceItemPrices({
      branchId: 'branch-1',
      menuItemId: 'item-1',
      restaurantId: 'restaurant-1',
      categoryId: 'category-1',
      maximumVariations: 200,
      expectedRevision: 0,
      basePriceOverride: new Prisma.Decimal('10.25'),
      isAvailable: false,
      variationOverrides: [
        {
          variationId: 'variation-1',
          priceOverride: new Prisma.Decimal('3.15'),
          isAvailable: true,
        },
        {
          variationId: 'variation-2',
          priceOverride: null,
          isAvailable: false,
        },
      ],
    });

    expect(result).toEqual({ status: 'UPDATED', revision: 1 });
    expect(tx.branchMenuItemOverride.create).toHaveBeenCalledWith({
      data: {
        branchId: 'branch-1',
        menuItemId: 'item-1',
        isAvailable: false,
        priceOverride: new Prisma.Decimal('10.25'),
        revision: 1,
      },
    });
    expect(tx.branchMenuItemVariationOverride.deleteMany).toHaveBeenCalledWith({
      where: {
        branchId: 'branch-1',
        menuItemId: 'item-1',
        variationId: { in: ['variation-1', 'variation-2'] },
      },
    });
    expect(tx.branchMenuItemVariationOverride.createMany).toHaveBeenCalledWith({
      data: [
        {
          branchId: 'branch-1',
          menuItemId: 'item-1',
          variationId: 'variation-1',
          priceOverride: new Prisma.Decimal('3.15'),
        },
      ],
    });
    expect(
      tx.branchMenuItemVariationAvailabilityOverride.createMany,
    ).toHaveBeenCalledWith({
      data: [
        {
          branchId: 'branch-1',
          menuItemId: 'item-1',
          variationId: 'variation-1',
          isAvailable: true,
        },
        {
          branchId: 'branch-1',
          menuItemId: 'item-1',
          variationId: 'variation-2',
          isAvailable: false,
        },
      ],
    });
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
    });
  });

  it('returns an idempotent replay without issuing writes', async () => {
    const tx = {
      menuItem: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'item-1',
          restaurantId: 'restaurant-1',
          categoryId: 'category-1',
          deletedAt: null,
        }),
      },
      branch: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'branch-1',
          restaurantId: 'restaurant-1',
          isActive: true,
          deletedAt: null,
        }),
      },
      menuCategory: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'category-1',
          restaurantId: 'restaurant-1',
          isActive: true,
          deletedAt: null,
        }),
      },
      menuItemVariationPriceOverride: {
        findFirst: jest.fn().mockResolvedValue({ id: 'item-override' }),
      },
      menuCategoryVariation: { findFirst: jest.fn() },
      menuItemVariation: {
        findMany: jest.fn().mockResolvedValue([{ id: 'variation-1' }]),
      },
      branchMenuItemOverride: {
        findUnique: jest.fn().mockResolvedValue({
          revision: 2,
          priceOverride: new Prisma.Decimal('10.25'),
        }),
        create: jest.fn(),
        updateMany: jest.fn(),
      },
      branchMenuItemVariationOverride: {
        findMany: jest.fn().mockResolvedValue([
          {
            variationId: 'variation-1',
            priceOverride: new Prisma.Decimal('3.15'),
            isAvailable: true,
          },
        ]),
        deleteMany: jest.fn(),
        createMany: jest.fn(),
      },
      branchMenuItemVariationAvailabilityOverride: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            { variationId: 'variation-1', isAvailable: true },
          ]),
        deleteMany: jest.fn(),
        createMany: jest.fn(),
      },
    };
    const prisma = {
      $transaction: jest.fn(
        (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
      ),
    };
    const repository = new BranchOverrideRepository(
      prisma as unknown as PrismaService,
    );

    const result = await repository.replaceItemPrices({
      branchId: 'branch-1',
      menuItemId: 'item-1',
      restaurantId: 'restaurant-1',
      categoryId: 'category-1',
      maximumVariations: 200,
      expectedRevision: 1,
      basePriceOverride: new Prisma.Decimal('10.25'),
      variationOverrides: [
        {
          variationId: 'variation-1',
          priceOverride: new Prisma.Decimal('3.15'),
        },
      ],
    });

    expect(result).toEqual({ status: 'REPLAY', revision: 2 });
    expect(tx.branchMenuItemOverride.create).not.toHaveBeenCalled();
    expect(tx.branchMenuItemOverride.updateMany).not.toHaveBeenCalled();
    expect(
      tx.branchMenuItemVariationOverride.deleteMany,
    ).not.toHaveBeenCalled();
  });

  it('rejects a missing category observed inside the transaction before writes', async () => {
    const tx = {
      menuItem: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'item-1',
          restaurantId: 'restaurant-1',
          categoryId: 'category-1',
          deletedAt: null,
        }),
      },
      branch: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'branch-1',
          restaurantId: 'restaurant-1',
          isActive: true,
          deletedAt: null,
        }),
      },
      menuCategory: { findUnique: jest.fn().mockResolvedValue(null) },
      branchMenuItemOverride: { updateMany: jest.fn(), create: jest.fn() },
    };
    const repository = new BranchOverrideRepository({
      $transaction: jest.fn(
        (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
      ),
    } as unknown as PrismaService);

    await expect(
      repository.replaceItemPrices({
        branchId: 'branch-1',
        menuItemId: 'item-1',
        restaurantId: 'restaurant-1',
        categoryId: 'category-1',
        maximumVariations: 200,
        expectedRevision: 1,
        basePriceOverride: null,
        variationOverrides: [],
      }),
    ).resolves.toEqual({ status: 'SCOPE_CHANGED' });
    expect(tx.branchMenuItemOverride.updateMany).not.toHaveBeenCalled();
    expect(tx.branchMenuItemOverride.create).not.toHaveBeenCalled();
  });

  it('uses active, non-deleted variations and limit plus one pagination', async () => {
    const variationFindMany = jest
      .fn()
      .mockResolvedValue([
        { id: 'variation-1' },
        { id: 'variation-2' },
        { id: 'variation-3' },
      ]);
    const prisma = {
      menuItemVariationPriceOverride: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
      menuCategoryVariation: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
      menuItemVariation: { findMany: variationFindMany },
    };
    const repository = new BranchOverrideRepository(
      prisma as unknown as PrismaService,
    );

    const result = await repository.listVariationPrices({
      branchId: 'branch-1',
      menuItemId: 'item-1',
      restaurantId: 'restaurant-1',
      categoryId: 'category-1',
      limit: 2,
    });

    const calls = variationFindMany.mock.calls as unknown as Array<
      [
        {
          where: Record<string, unknown>;
          take: number;
          select: Record<string, unknown>;
        },
      ]
    >;
    expect(calls[0][0].where).toMatchObject({
      restaurantId: 'restaurant-1',
      categoryId: 'category-1',
      deletedAt: null,
      isActive: true,
    });
    expect(calls[0][0].take).toBe(3);
    expect(calls[0][0].select).toMatchObject({
      id: true,
      name: true,
      price: true,
    });
    expect(result).toMatchObject({
      hasMore: true,
      nextCursor: 'variation-2',
      items: [{ id: 'variation-1' }, { id: 'variation-2' }],
    });
  });
});
