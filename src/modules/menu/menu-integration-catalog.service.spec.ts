import { NotFoundException } from '@nestjs/common';
import {
  CouponDealSelectionMode,
  MenuItemPricingMode,
  Prisma,
} from '@prisma/client';
import { MenuIntegrationCatalogService } from './menu-integration-catalog.service';

describe('MenuIntegrationCatalogService', () => {
  const scope = {
    tenantId: 'tenant-1',
    restaurantId: 'restaurant-1',
    branchId: 'branch-1',
  };

  const makeService = () => {
    const repository = {
      branchExists: jest.fn(),
      listItems: jest.fn(),
      listModifiers: jest.fn(),
      listDeals: jest.fn(),
    };
    return {
      service: new MenuIntegrationCatalogService(repository as never),
      repository,
    };
  };

  it('creates base and variation mapping keys for variation-priced items', async () => {
    const { service, repository } = makeService();
    repository.branchExists.mockResolvedValue(true);
    repository.listItems.mockResolvedValue([
      {
        id: 'item-1',
        name: 'Pizza',
        sku: 'PIZZA',
        pricingMode: MenuItemPricingMode.MULTIPLE,
        basePrice: new Prisma.Decimal(10),
        branchOverrides: [{ priceOverride: new Prisma.Decimal(12) }],
        branchVariationOverrides: [
          {
            variationId: 'large',
            priceOverride: new Prisma.Decimal(16),
          },
        ],
        branchVariationAvailabilityOverrides: [
          { variationId: 'large', isAvailable: true },
          { variationId: 'small', isAvailable: false },
        ],
        category: { variationLinks: [], variations: [] },
        variationPriceOverrides: [
          {
            price: new Prisma.Decimal(15),
            variation: { id: 'large', name: 'Large', sku: null },
          },
          {
            price: new Prisma.Decimal(11),
            variation: { id: 'small', name: 'Small', sku: null },
          },
        ],
      },
    ]);
    repository.listModifiers.mockResolvedValue([
      { id: 'olives', name: 'Olives', priceDelta: new Prisma.Decimal(2) },
    ]);
    repository.listDeals.mockResolvedValue([
      {
        id: 'family',
        title: 'Family Package',
        discountValue: new Prisma.Decimal(25),
        dealSelectionMode: CouponDealSelectionMode.FIXED_ITEMS,
      },
      {
        id: 'lunch',
        title: 'Lunch Deal',
        discountValue: new Prisma.Decimal(12),
        dealSelectionMode: CouponDealSelectionMode.FLEXIBLE_ITEMS,
      },
    ]);

    const result = await service.getCatalog(scope);

    expect(result.items).toEqual([
      expect.objectContaining({ key: 'item:item-1:base', price: 12 }),
      expect.objectContaining({
        key: 'item:item-1:variation:large',
        variationId: 'large',
        price: 16,
      }),
      {
        key: 'package:family',
        dealId: 'family',
        packageName: 'Family Package',
        price: 25,
      },
      {
        key: 'deal:lunch',
        dealId: 'lunch',
        dealName: 'Lunch Deal',
        price: 12,
      },
    ]);
    expect(result.modifiers).toEqual([
      expect.objectContaining({ key: 'modifier:olives', priceDelta: 2 }),
    ]);
    expect(result.items).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ variationId: 'small' }),
      ]),
    );
  });

  it('rejects a branch outside the supplied tenant scope', async () => {
    const { service, repository } = makeService();
    repository.branchExists.mockResolvedValue(false);

    await expect(service.getCatalog(scope)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(repository.listItems).not.toHaveBeenCalled();
    expect(repository.listDeals).not.toHaveBeenCalled();
  });
});
