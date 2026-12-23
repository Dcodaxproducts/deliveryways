import { Prisma } from '@prisma/client';

import { MenuItemRepository } from './item.repository';

interface MenuItemTransactionMock {
  menuItem: {
    findMany: jest.Mock;
    findFirst: jest.Mock;
    update: jest.Mock;
  };
}

interface MenuItemListIncludeShape {
  variationModifierPriceOverrides: boolean;
  variationPriceOverrides: {
    include: {
      variation: {
        include: { modifierPriceOverrides: unknown };
      };
    };
  };
  category: {
    select: {
      variations: { include: { modifierPriceOverrides: unknown } };
      variationLinks: {
        include: {
          variation: {
            include: { modifierPriceOverrides: unknown };
          };
        };
      };
    };
  };
}

describe('MenuItemRepository', () => {
  const createRepository = () => {
    const findMany: jest.Mock<
      Promise<unknown[]>,
      [Prisma.MenuItemFindManyArgs]
    > = jest
      .fn<Promise<unknown[]>, [Prisma.MenuItemFindManyArgs]>()
      .mockResolvedValue([]);
    const count = jest.fn().mockResolvedValue(0);
    const findFirst = jest.fn().mockResolvedValue(null);
    const update = jest.fn().mockResolvedValue({});
    const transaction = jest.fn(
      (
        operation:
          | Array<Promise<unknown>>
          | ((tx: MenuItemTransactionMock) => Promise<unknown>),
      ) =>
        typeof operation === 'function'
          ? operation({ menuItem: { findMany, findFirst, update } })
          : Promise.all(operation),
    );
    const prisma = {
      menuItem: { findMany, findFirst, count, update },
      $transaction: transaction,
    };

    return {
      repository: new MenuItemRepository(prisma as never),
      findMany,
      findFirst,
      update,
      transaction,
    };
  };

  it.each([
    ['ASC', [{ sortOrder: 'asc' }, { createdAt: 'desc' }, { id: 'asc' }]],
    ['DESC', [{ sortOrder: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }]],
  ] as const)(
    'orders menu items by sortOrder %s',
    async (sortOrder, orderBy) => {
      const { repository, findMany } = createRepository();

      await repository.list('restaurant-1', {
        page: 1,
        limit: 10,
        sortBy: 'sortOrder',
        sortOrder,
      } as never);

      expect(findMany).toHaveBeenCalledWith(
        expect.objectContaining({ orderBy }),
      );
    },
  );

  it('places a duplicated menu item after every existing item', async () => {
    const { repository, findFirst } = createRepository();
    findFirst.mockResolvedValue({ sortOrder: 17 });

    await expect(
      repository.getNextRestaurantSortOrder('restaurant-1'),
    ).resolves.toBe(18);
    expect(findFirst).toHaveBeenCalledWith({
      where: { restaurantId: 'restaurant-1', deletedAt: null },
      orderBy: [{ sortOrder: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }],
      select: { sortOrder: true },
    });
  });

  it('omits repeated category item collections from each list row', async () => {
    const { repository, findMany } = createRepository();

    await repository.list('restaurant-1', {
      page: 1,
      limit: 25,
      sortBy: 'sortOrder',
      sortOrder: 'ASC',
    } as never);

    const include = findMany.mock.calls[0][0].include as unknown as {
      category: { select: Record<string, unknown> };
    };

    expect(include.category.select).not.toHaveProperty('items');
  });

  it('loads branch-effective card state in the bounded list query without per-item calls', async () => {
    const { repository, findMany } = createRepository();
    await repository.list('restaurant-1', {
      branchId: 'branch-1',
      page: 1,
      limit: 25,
      sortBy: 'sortOrder',
      sortOrder: 'ASC',
      includeInactive: true,
    } as never);
    const include = findMany.mock.calls[0][0].include as Record<
      string,
      unknown
    >;
    expect(include).toMatchObject({
      branchOverrides: { where: { branchId: 'branch-1' }, take: 1 },
      branchVariationAvailabilityOverrides: {
        where: { branchId: 'branch-1' },
      },
    });
    expect(findMany).toHaveBeenCalledTimes(1);
  });

  it('returns the exact nested branchManagement card contract and counts inactive variations unavailable', async () => {
    const { repository, findMany } = createRepository();
    findMany.mockResolvedValue([
      {
        id: 'item-1',
        basePrice: new Prisma.Decimal('10.00'),
        isActive: true,
        category: {
          variations: [
            {
              id: 'active',
              isActive: true,
              price: new Prisma.Decimal('2.00'),
              itemPriceOverrides: [],
              modifierPriceOverrides: [],
            },
            {
              id: 'inactive',
              isActive: false,
              price: new Prisma.Decimal('3.00'),
              itemPriceOverrides: [],
              modifierPriceOverrides: [],
            },
          ],
          variationLinks: [],
          modifierLinks: [],
        },
        variationPriceOverrides: [],
        variationModifierPriceOverrides: [],
        modifierPriceOverrides: [],
        modifierLinks: [],
        categoryLinks: [],
        cuisineLinks: [],
        menuLinks: [],
        branchOverrides: [
          {
            priceOverride: new Prisma.Decimal('11.50'),
            isAvailable: false,
          },
        ],
        branchVariationAvailabilityOverrides: [],
        _count: { modifierLinks: 0, menuLinks: 0 },
      },
    ]);

    const result = await repository.list('restaurant-1', {
      branchId: 'branch-1',
      includeInactive: true,
      page: 1,
      limit: 25,
      sortBy: 'sortOrder',
      sortOrder: 'ASC',
    } as never);

    expect(result.items[0].branchManagement).toEqual({
      branchId: 'branch-1',
      effectivePrice: new Prisma.Decimal('11.50'),
      priceSource: 'BRANCH_OVERRIDE',
      baseAvailability: true,
      availabilityOverride: false,
      effectiveAvailability: false,
      availabilitySource: 'BRANCH_OVERRIDE',
      variationCount: 2,
      availableVariationCount: 1,
      unavailableVariationCount: 1,
    });
  });

  it.each([
    ['master-inactive/link-active', false, true],
    ['master-active/link-inactive', true, false],
  ] as const)(
    'counts %s variation unavailable',
    async (_label, masterActive, linkActive) => {
      const { repository, findMany } = createRepository();
      findMany.mockResolvedValue([
        {
          id: 'item-1',
          basePrice: new Prisma.Decimal(10),
          isActive: true,
          category: {
            variations: [],
            variationLinks: [
              {
                sortOrder: 1,
                isDefault: true,
                isActive: linkActive,
                variation: {
                  id: 'variation-1',
                  isActive: masterActive,
                  price: new Prisma.Decimal(2),
                  itemPriceOverrides: [],
                  modifierPriceOverrides: [],
                },
              },
            ],
            modifierLinks: [],
          },
          variationPriceOverrides: [],
          variationModifierPriceOverrides: [],
          modifierPriceOverrides: [],
          modifierLinks: [],
          categoryLinks: [],
          cuisineLinks: [],
          menuLinks: [],
          branchOverrides: [],
          branchVariationAvailabilityOverrides: [],
          _count: { modifierLinks: 0, menuLinks: 0 },
        },
      ]);
      const result = await repository.list('restaurant-1', {
        branchId: 'branch-1',
        includeInactive: true,
        page: 1,
        limit: 25,
        sortBy: 'sortOrder',
        sortOrder: 'ASC',
      } as never);
      expect(result.items[0].branchManagement).toMatchObject({
        variationCount: 1,
        availableVariationCount: 0,
        unavailableVariationCount: 1,
      });
    },
  );

  it('loads shared and item-scoped variation modifier prices separately', async () => {
    const { repository, findMany } = createRepository();

    await repository.list('restaurant-1', {
      page: 1,
      limit: 10,
      sortBy: 'sortOrder',
      sortOrder: 'ASC',
    } as never);

    const sharedModifierPriceOverrides = { where: { menuItemId: null } };
    const include = findMany.mock.calls[0][0]
      .include as unknown as MenuItemListIncludeShape;

    expect(include.variationModifierPriceOverrides).toBe(true);
    expect(
      include.variationPriceOverrides.include.variation.include
        .modifierPriceOverrides,
    ).toEqual(sharedModifierPriceOverrides);
    expect(
      include.category.select.variations.include.modifierPriceOverrides,
    ).toEqual(sharedModifierPriceOverrides);
    expect(
      include.category.select.variationLinks.include.variation.include
        .modifierPriceOverrides,
    ).toEqual(sharedModifierPriceOverrides);
  });

  it('rejects reorder scopes above the hard bound inside the atomic transaction', async () => {
    const { repository, findMany, transaction } = createRepository();
    findMany.mockResolvedValue(
      Array.from({ length: 501 }, (_, index) => ({ id: `item-${index}` })),
    );

    await expect(
      repository.reorderRestaurantItems(
        'restaurant-1',
        [{ id: 'item-1', sortOrder: 1 }],
        'category-1',
      ),
    ).resolves.toBe('TOO_LARGE');

    expect(transaction).toHaveBeenCalledWith(expect.any(Function), {
      maxWait: 5_000,
      timeout: 30_000,
    });
  });

  it('puts the submitted category order first and normalizes legacy ties', async () => {
    const { repository, findMany, update, transaction } = createRepository();
    findMany.mockResolvedValue([
      { id: 'legacy-zero-1' },
      { id: 'item-2' },
      { id: 'legacy-zero-2' },
      { id: 'item-1' },
    ]);

    await repository.reorderRestaurantItems(
      'restaurant-1',
      [
        { id: 'item-1', sortOrder: 2 },
        { id: 'item-2', sortOrder: 1 },
      ],
      'category-1',
    );

    expect(findMany).toHaveBeenCalledWith({
      where: {
        restaurantId: 'restaurant-1',
        deletedAt: null,
        OR: [
          { categoryId: 'category-1' },
          {
            categoryLinks: {
              some: { menuCategoryId: 'category-1' },
            },
          },
        ],
      },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true },
      take: 501,
    });
    expect(transaction).toHaveBeenCalledWith(expect.any(Function), {
      maxWait: 5_000,
      timeout: 30_000,
    });
    expect(update).toHaveBeenNthCalledWith(1, {
      where: { id: 'item-2' },
      data: { sortOrder: 1 },
    });
    expect(update).toHaveBeenNthCalledWith(2, {
      where: { id: 'item-1' },
      data: { sortOrder: 2 },
    });
    expect(update).toHaveBeenNthCalledWith(3, {
      where: { id: 'legacy-zero-1' },
      data: { sortOrder: 3 },
    });
    expect(update).toHaveBeenNthCalledWith(4, {
      where: { id: 'legacy-zero-2' },
      data: { sortOrder: 4 },
    });
  });
});
