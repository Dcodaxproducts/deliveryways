import { Injectable, NotFoundException } from '@nestjs/common';
import { CouponDealSelectionMode } from '@prisma/client';
import {
  MenuIntegrationCatalog,
  MenuIntegrationCatalogPort,
  MenuIntegrationItemOption,
  MenuIntegrationScope,
} from './menu-integration-catalog.port';
import { MenuIntegrationCatalogRepository } from './menu-integration-catalog.repository';

@Injectable()
export class MenuIntegrationCatalogService implements MenuIntegrationCatalogPort {
  constructor(private readonly repository: MenuIntegrationCatalogRepository) {}

  async getCatalog(
    scope: MenuIntegrationScope,
  ): Promise<MenuIntegrationCatalog> {
    if (!(await this.repository.branchExists(scope))) {
      throw new NotFoundException('Branch not found in integration scope');
    }

    const [items, modifiers, deals] = await Promise.all([
      this.repository.listItems(scope),
      this.repository.listModifiers(scope),
      this.repository.listDeals(scope),
    ]);

    return {
      items: [
        ...items.flatMap((item) => {
          const branchPrices = new Map(
            item.branchVariationOverrides.map((override) => [
              override.variationId,
              override.priceOverride,
            ]),
          );
          const branchAvailability = new Map(
            (item.branchVariationAvailabilityOverrides ?? []).map(
              (override) => [override.variationId, override.isAvailable],
            ),
          );
          const variations = item.variationPriceOverrides.length
            ? item.variationPriceOverrides.map((override) => ({
                ...override.variation,
                price: override.price,
              }))
            : item.category.variationLinks.length
              ? item.category.variationLinks.map((link) => link.variation)
              : item.category.variations;
          const basePrice =
            item.branchOverrides[0]?.priceOverride ?? item.basePrice;
          const base: MenuIntegrationItemOption = {
            key: `item:${item.id}:base`,
            menuItemId: item.id,
            menuItemName: item.name,
            variationId: null,
            variationName: null,
            sku: item.sku,
            price: basePrice.toNumber(),
          };

          return [
            base,
            ...variations.flatMap((variation) => {
              if (branchAvailability.get(variation.id) === false) return [];
              return [
                {
                  key: `item:${item.id}:variation:${variation.id}`,
                  menuItemId: item.id,
                  menuItemName: item.name,
                  variationId: variation.id,
                  variationName: variation.name,
                  sku: variation.sku ?? item.sku,
                  price: (
                    branchPrices.get(variation.id) ?? variation.price
                  ).toNumber(),
                },
              ];
            }),
          ];
        }),
        ...deals.map((deal) =>
          deal.dealSelectionMode === CouponDealSelectionMode.FLEXIBLE_ITEMS
            ? {
                key: `deal:${deal.id}`,
                dealId: deal.id,
                dealName: deal.title,
                price: deal.discountValue.toNumber(),
              }
            : {
                key: `package:${deal.id}`,
                dealId: deal.id,
                packageName: deal.title,
                price: deal.discountValue.toNumber(),
              },
        ),
      ],
      modifiers: modifiers.map((modifier) => ({
        key: `modifier:${modifier.id}`,
        modifierId: modifier.id,
        name: modifier.name,
        priceDelta: modifier.priceDelta.toNumber(),
      })),
    };
  }
}
