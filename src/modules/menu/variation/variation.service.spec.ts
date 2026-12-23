/* eslint-disable @typescript-eslint/no-unsafe-return */
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { UserRoleEnum } from '../../../common/enums';
import { MenuVariationService } from './variation.service';

describe('MenuVariationService', () => {
  const makeService = () => {
    const variationRepository = {
      resetDefaults: jest.fn(),
      create: jest.fn(),
      list: jest.fn(),
      findById: jest.fn(),
      update: jest.fn(),
      updateCategoryLinkSortOrder: jest.fn(),
      softDelete: jest.fn(),
    };

    const prisma = {
      menuItem: { findFirst: jest.fn() },
      menuCategory: { findUnique: jest.fn() },
      modifier: { count: jest.fn() },
      restaurant: { findFirst: jest.fn() },
      $transaction: jest.fn((callback: (tx: unknown) => unknown) =>
        Promise.resolve(
          callback({
            menuVariationModifierPriceOverride: {
              deleteMany: jest.fn(),
              createMany: jest.fn(),
            },
            menuItem: {
              findMany: jest.fn().mockResolvedValue([]),
            },
            menuItemVariationPriceOverride: {
              create: jest.fn(),
              createMany: jest.fn(),
            },
          }),
        ),
      ),
    };

    const staffMenuAccessService = {
      isStaff: jest.fn().mockReturnValue(false),
    };
    Object.assign(variationRepository, {
      transaction: prisma.$transaction,
      findActiveItem: (id: string) =>
        prisma.menuItem.findFirst({
          where: { id, deletedAt: null },
          select: { id: true, restaurantId: true },
        }),
      restaurantBelongsToTenant: (restaurantId: string, tenantId: string) =>
        prisma.restaurant.findFirst({
          where: { id: restaurantId, tenantId, deletedAt: null },
          select: { id: true },
        }),
      findActiveRestaurant: (restaurantId: string) =>
        prisma.restaurant.findFirst({
          where: { id: restaurantId, deletedAt: null },
          select: { id: true },
        }),
      countActiveModifiers: (restaurantId: string, modifierIds: string[]) =>
        prisma.modifier.count({
          where: {
            id: { in: modifierIds },
            deletedAt: null,
            restaurantId,
          },
        }),
      createItemPriceOverride: (
        transaction: {
          menuItemVariationPriceOverride: {
            create: (args: unknown) => unknown;
          };
        },
        args: unknown,
      ) => transaction.menuItemVariationPriceOverride.create(args),
      deleteModifierPriceOverrides: (
        transaction: {
          menuVariationModifierPriceOverride: {
            deleteMany: (args: unknown) => unknown;
          };
        },
        args: unknown,
      ) => transaction.menuVariationModifierPriceOverride.deleteMany(args),
      createModifierPriceOverrides: (
        transaction: {
          menuVariationModifierPriceOverride: {
            createMany: (args: unknown) => unknown;
          };
        },
        args: unknown,
      ) => transaction.menuVariationModifierPriceOverride.createMany(args),
    });

    const service = new MenuVariationService(
      variationRepository as never,
      staffMenuAccessService as never,
    );

    return { service, variationRepository, prisma };
  };

  it('allows business admin to create variation for a tenant restaurant even when token rid is null', async () => {
    const { service, variationRepository, prisma } = makeService();
    prisma.modifier.count.mockResolvedValue(0);
    prisma.restaurant.findFirst.mockResolvedValue({ id: 'restaurant-1' });
    variationRepository.create.mockResolvedValue({ id: 'variation-1' });

    const result = await service.create(
      {
        uid: 'admin-1',
        tid: 'tenant-1',
        role: UserRoleEnum.BUSINESS_ADMIN,
      },
      {
        restaurantId: 'restaurant-1',
        name: 'Large',
        description: 'Best for sharing',
        price: 100,
      },
    );

    expect(prisma.restaurant.findFirst).toHaveBeenCalledWith({
      where: { id: 'restaurant-1', tenantId: 'tenant-1', deletedAt: null },
      select: { id: true },
    });
    expect(variationRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Large',
        description: 'Best for sharing',
      }),
      expect.anything(),
    );
    expect(result.message).toBe('Menu variation created successfully');
  });

  it('stores variation-based modifier price overrides during create', async () => {
    const { service, variationRepository, prisma } = makeService();
    const deleteMany = jest.fn();
    const createMany = jest.fn();

    prisma.modifier.count.mockResolvedValue(2);
    prisma.restaurant.findFirst.mockResolvedValue({ id: 'restaurant-1' });
    prisma.$transaction.mockImplementation(
      (callback: (tx: unknown) => unknown) =>
        Promise.resolve(
          callback({
            menuVariationModifierPriceOverride: {
              deleteMany,
              createMany,
            },
            menuItem: {
              findMany: jest.fn().mockResolvedValue([]),
            },
            menuItemVariationPriceOverride: {
              createMany: jest.fn(),
            },
          }),
        ),
    );
    variationRepository.create.mockResolvedValue({ id: 'variation-1' });

    await service.create(
      {
        uid: 'admin-1',
        tid: 'tenant-1',
        role: UserRoleEnum.BUSINESS_ADMIN,
      },
      {
        restaurantId: 'restaurant-1',
        name: 'Large',
        price: 100,
        modifierPriceOverrides: [
          { modifierId: 'modifier-1', priceDelta: 50 },
          { modifierId: 'modifier-2', priceDelta: 80 },
        ],
      },
    );

    expect(prisma.modifier.count).toHaveBeenCalledWith({
      where: {
        id: { in: ['modifier-1', 'modifier-2'] },
        deletedAt: null,
        restaurantId: 'restaurant-1',
      },
    });
    expect(deleteMany).toHaveBeenCalledWith({
      where: { variationId: 'variation-1', menuItemId: null },
    });
    expect(createMany).toHaveBeenCalledTimes(1);
    const [createManyArg] = createMany.mock.calls[0] as [
      {
        data: Array<{
          variationId: string;
          modifierId: string;
          priceDelta: unknown;
        }>;
      },
    ];
    expect(createManyArg.data).toHaveLength(2);
    expect(createManyArg.data[0]).toMatchObject({
      variationId: 'variation-1',
      modifierId: 'modifier-1',
    });
    expect(createManyArg.data[1]).toMatchObject({
      variationId: 'variation-1',
      modifierId: 'modifier-2',
    });
  });

  it('stores exact variation price during create', async () => {
    const { service, variationRepository, prisma } = makeService();

    prisma.modifier.count.mockResolvedValue(0);
    prisma.restaurant.findFirst.mockResolvedValue({ id: 'restaurant-1' });
    variationRepository.create.mockResolvedValue({
      id: 'variation-1',
      price: new Prisma.Decimal(250),
    });

    const result = await service.create(
      {
        uid: 'admin-1',
        tid: 'tenant-1',
        role: UserRoleEnum.BUSINESS_ADMIN,
      },
      {
        restaurantId: 'restaurant-1',
        name: 'Large',
        price: 250,
      },
    );

    const createCalls = variationRepository.create.mock.calls as Array<
      [
        {
          price: Prisma.Decimal;
        },
      ]
    >;
    const [createInput] = createCalls[0];

    expect(createInput.price).toBeInstanceOf(Prisma.Decimal);
    expect(Number(createInput.price)).toBe(250);
    expect(Number(result.data.price)).toBe(250);
  });

  it('creates item-scoped variation using item restaurant scope', async () => {
    const { service, variationRepository, prisma } = makeService();
    const createOverride = jest.fn();

    prisma.menuItem.findFirst.mockResolvedValue({
      id: 'item-1',
      restaurantId: 'restaurant-1',
    });
    prisma.modifier.count.mockResolvedValue(0);
    prisma.restaurant.findFirst.mockResolvedValue({ id: 'restaurant-1' });
    prisma.$transaction.mockImplementation(
      (callback: (tx: unknown) => unknown) =>
        Promise.resolve(
          callback({
            menuVariationModifierPriceOverride: {
              deleteMany: jest.fn(),
              createMany: jest.fn(),
            },
            menuItem: {
              findMany: jest.fn().mockResolvedValue([]),
            },
            menuItemVariationPriceOverride: {
              create: createOverride,
              createMany: jest.fn(),
            },
          }),
        ),
    );
    variationRepository.create.mockResolvedValue({
      id: 'variation-1',
      price: new Prisma.Decimal(6),
    });

    const result = await service.createForItem(
      {
        uid: 'admin-1',
        tid: 'tenant-1',
        role: UserRoleEnum.BUSINESS_ADMIN,
      },
      'item-1',
      {
        name: 'Small',
        sku: 'SMALL-1',
        price: 6,
        sortOrder: 0,
        isDefault: true,
        isActive: true,
      },
    );

    expect(prisma.menuItem.findFirst).toHaveBeenCalledWith({
      where: { id: 'item-1', deletedAt: null },
      select: { id: true, restaurantId: true },
    });
    expect(variationRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        restaurant: { connect: { id: 'restaurant-1' } },
        name: 'Small',
        sku: 'SMALL-1',
        isDefault: true,
      }),
      expect.anything(),
    );
    const [overrideArg] = createOverride.mock.calls[0] as [
      {
        data: {
          menuItemId: string;
          variationId: string;
          price: Prisma.Decimal;
        };
      },
    ];
    expect(overrideArg.data).toMatchObject({
      menuItemId: 'item-1',
      variationId: 'variation-1',
    });
    expect(overrideArg.data.price).toBeInstanceOf(Prisma.Decimal);
    expect(result.message).toBe('Menu item variation created successfully');
  });

  it('passes variation list filters and sorting to repository', async () => {
    const { service, variationRepository, prisma } = makeService();

    prisma.restaurant.findFirst.mockResolvedValue({ id: 'restaurant-1' });
    variationRepository.list.mockResolvedValue({ items: [], total: 0 });

    await service.list(
      {
        uid: 'admin-1',
        tid: 'tenant-1',
        role: UserRoleEnum.BUSINESS_ADMIN,
      },
      {
        restaurantId: 'restaurant-1',
        categoryId: 'category-1',
        includeInactive: true,
        isActive: false,
        page: 1,
        limit: 10,
        sortBy: 'name',
        sortOrder: 'ASC',
      },
    );

    expect(variationRepository.list).toHaveBeenCalledWith(
      'restaurant-1',
      expect.objectContaining({
        categoryId: 'category-1',
        includeInactive: true,
        isActive: false,
        sortBy: 'name',
        sortOrder: 'ASC',
      }),
    );
  });

  it('returns exact variation prices in list responses', async () => {
    const { service, variationRepository, prisma } = makeService();

    prisma.restaurant.findFirst.mockResolvedValue({ id: 'restaurant-1' });
    variationRepository.list.mockResolvedValue({
      items: [
        {
          id: 'variation-1',
          price: new Prisma.Decimal(300),
        },
      ],
      total: 1,
    });

    const result = await service.list(
      {
        uid: 'admin-1',
        tid: 'tenant-1',
        role: UserRoleEnum.BUSINESS_ADMIN,
      },
      {
        restaurantId: 'restaurant-1',
        page: 1,
        limit: 10,
        sortBy: 'sortOrder',
        sortOrder: 'asc',
      },
    );

    expect(Number(result.data[0].price)).toBe(300);
  });

  it('allows duplicate variation names because definitions can be category-scoped legacy data', async () => {
    const { service, variationRepository, prisma } = makeService();

    prisma.modifier.count.mockResolvedValue(0);
    prisma.restaurant.findFirst.mockResolvedValue({ id: 'restaurant-1' });
    variationRepository.create.mockResolvedValue({ id: 'variation-1' });

    await service.create(
      {
        uid: 'admin-1',
        tid: 'tenant-1',
        role: UserRoleEnum.BUSINESS_ADMIN,
      },
      {
        restaurantId: 'restaurant-1',
        name: 'Large',
      },
    );

    expect(variationRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Large' }),
      expect.anything(),
    );
  });

  it('syncs linked category variation sort order when updating variation sort order', async () => {
    const { service, variationRepository, prisma } = makeService();

    prisma.modifier.count.mockResolvedValue(0);
    variationRepository.findById.mockResolvedValue({
      id: 'variation-1',
      restaurantId: 'restaurant-1',
      deletedAt: null,
    });
    variationRepository.update.mockResolvedValue({
      id: 'variation-1',
      sortOrder: 3,
    });

    await service.update(
      {
        uid: 'admin-1',
        role: UserRoleEnum.SUPER_ADMIN,
      },
      'variation-1',
      { sortOrder: 3 },
    );

    expect(
      variationRepository.updateCategoryLinkSortOrder,
    ).toHaveBeenCalledWith('variation-1', 3, expect.anything());
  });

  it('updates a variation without blocking on duplicate legacy names', async () => {
    const { service, variationRepository, prisma } = makeService();

    prisma.modifier.count.mockResolvedValue(0);
    variationRepository.findById.mockResolvedValue({
      id: 'variation-1',
      restaurantId: 'restaurant-1',
      deletedAt: null,
    });
    variationRepository.update.mockResolvedValue({
      id: 'variation-1',
      name: 'Large',
    });

    const result = await service.update(
      {
        uid: 'admin-1',
        role: UserRoleEnum.SUPER_ADMIN,
      },
      'variation-1',
      { name: 'Large' },
    );

    expect(variationRepository.update).toHaveBeenCalledWith(
      'variation-1',
      expect.objectContaining({ name: 'Large' }),
      expect.anything(),
    );
    expect(result.message).toBe('Menu variation updated successfully');
  });

  it('returns not found for super admin create with an invalid restaurant id', async () => {
    const { service, prisma } = makeService();

    prisma.restaurant.findFirst.mockResolvedValue(null);

    await expect(
      service.create(
        {
          uid: 'admin-1',
          role: UserRoleEnum.SUPER_ADMIN,
        },
        {
          restaurantId: 'missing-restaurant',
          name: 'Large',
        },
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('blocks business admin variation write outside tenant restaurants', async () => {
    const { service, prisma } = makeService();
    prisma.modifier.count.mockResolvedValue(0);
    prisma.restaurant.findFirst.mockResolvedValue(null);

    await expect(
      service.create(
        {
          uid: 'admin-1',
          tid: 'tenant-1',
          role: UserRoleEnum.BUSINESS_ADMIN,
        },
        {
          restaurantId: 'restaurant-1',
          name: 'Large',
          price: 100,
        },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('throws when restaurant context is missing', async () => {
    const { service } = makeService();
    await expect(
      service.create(
        {
          uid: 'admin-1',
          tid: 'tenant-1',
          role: UserRoleEnum.BUSINESS_ADMIN,
        },
        {
          name: 'Large',
          price: 100,
        },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
