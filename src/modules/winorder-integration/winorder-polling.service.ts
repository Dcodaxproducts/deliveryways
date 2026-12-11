import {
  Inject,
  Injectable,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PaymentMethod, WinOrderCatalogMappingType } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import {
  IntegrationOrder,
  IntegrationOrderItem,
  ORDERS_INTEGRATION_PORT,
  OrdersIntegrationPort,
} from '../orders';
import { WinOrderConnectionRepository } from './winorder-connection.repository';
import { WinOrderExportRepository } from './winorder-export.repository';
import { WinOrderMachineContext } from './winorder-machine-context';
import { WinOrderMappingRepository } from './winorder-mapping.repository';

type CatalogMapping = {
  externalArticleNo: string | null;
  externalArticleName: string | null;
};

type WinOrderSubArticle = {
  ArticleNo?: string;
  ArticleName?: string;
  Count: number;
  Price?: number;
  Comment?: string;
};

const WINORDER_CASH_PAYMENT_TYPE = 'Barzahlung';
const WINORDER_ONLINE_PAYMENT_TYPE = 'Über DeliveryWay online bezahlt';
const WINORDER_ONLINE_PAYMENT_METHODS: ReadonlySet<string> = new Set([
  PaymentMethod.STRIPE,
  PaymentMethod.PAYPAL,
  PaymentMethod.WALLET,
]);

@Injectable()
export class WinOrderPollingService {
  constructor(
    @Inject(ORDERS_INTEGRATION_PORT)
    private readonly orders: OrdersIntegrationPort,
    private readonly connections: WinOrderConnectionRepository,
    private readonly mappings: WinOrderMappingRepository,
    private readonly exports: WinOrderExportRepository,
  ) {}

  async getNewOrders(machine: WinOrderMachineContext) {
    const scope = {
      tenantId: machine.tenantId,
      restaurantId: machine.restaurantId,
      branchId: machine.branchId,
    };
    const connection = await this.connections.findByBranch(scope);
    const [candidates, mappingSet] = await Promise.all([
      this.orders.listExportCandidates(
        scope,
        25,
        connection?.orderExportCutoffAt ?? new Date(),
      ),
      this.mappings.list(scope, machine.connectionId),
    ]);
    const leaseToken = randomBytes(16).toString('hex');
    const leasedIds = await this.exports.lease(
      machine,
      candidates.map((order) => order.id),
      leaseToken,
      new Date(Date.now() + 5 * 60 * 1000),
    );
    const catalogMappings = new Map(
      mappingSet.catalogMappings.map((mapping) => [
        `${mapping.mappingType}:${mapping.localKey}`,
        mapping,
      ]),
    );
    const paymentMappings = new Map(
      mappingSet.paymentMappings.map((mapping) => [
        mapping.paymentMethod,
        mapping.externalLabel,
      ]),
    );
    const exportedOrders: unknown[] = [];

    for (const order of candidates) {
      if (!leasedIds.has(order.id)) continue;
      try {
        exportedOrders.push(
          this.toPayload(
            order,
            connection?.storeId ?? null,
            connection?.storeName ?? null,
            catalogMappings,
            paymentMappings,
          ),
        );
      } catch (error) {
        await this.exports.markFailed(
          machine,
          order.id,
          error instanceof Error ? error.message : 'Payload mapping failed',
        );
      }
    }

    return {
      OrderList: {
        CreateDateTime: new Date().toISOString(),
        Order: exportedOrders,
      },
    };
  }

  private toPayload(
    order: IntegrationOrder,
    storeId: number | null,
    storeName: string | null,
    catalogMappings: Map<string, CatalogMapping>,
    paymentMappings: Map<string, string>,
  ) {
    const paymentType = this.resolvePaymentType(order, paymentMappings);
    const dealItemsById = new Map<string, IntegrationOrderItem[]>();
    order.items.forEach((item) => {
      if (!item.dealId) return;
      const dealItems = dealItemsById.get(item.dealId) ?? [];
      dealItems.push(item);
      dealItemsById.set(item.dealId, dealItems);
    });
    const emittedDeals = new Set<string>();
    const articles = order.items.flatMap((item) => {
      if (item.dealId) {
        if (emittedDeals.has(item.dealId)) return [];
        emittedDeals.add(item.dealId);
        return this.toDealArticles(
          item.dealId,
          dealItemsById.get(item.dealId) ?? [item],
          catalogMappings,
        );
      }

      return [this.toStandardArticle(item, catalogMappings)];
    });
    if (order.serviceChargeAmount > 0) {
      const mapping = this.requireMapping(
        catalogMappings,
        WinOrderCatalogMappingType.SERVICE_CHARGE,
        'service_charge',
      );
      articles.push({
        ArticleNo: mapping.externalArticleNo ?? undefined,
        ArticleName: mapping.externalArticleName ?? 'Service charge',
        ArticleSize: undefined,
        Count: 1,
        Price: order.serviceChargeAmount,
        Tax: undefined,
        Deposit: undefined,
        SubArticleList: undefined,
      });
    }

    return {
      OrderID: order.id,
      AddInfo: {
        DateTimeOrder: order.orderTime?.toISOString(),
        DiscountValue: order.discountAmount || undefined,
        DiscountName: order.discountAmount ? 'Discount' : undefined,
        CurrencyStr: order.currency ?? undefined,
        DeliverLumpSum: order.deliveryFee || undefined,
        DeliverType: this.deliverType(order.orderType),
        Comment: order.customerNote ?? undefined,
        PaymentType: paymentType,
        PaymentFee: order.paymentFeeAmount || undefined,
        Tip: order.tipAmount || undefined,
        TransactionID: order.paymentReference ?? undefined,
        Total: this.resolveWinOrderInvoiceTotal(
          order.totalAmount,
          order.tipAmount,
        ),
      },
      ArticleList: { Article: articles },
      StoreData: {
        StoreId: storeId ?? undefined,
        StoreName: storeName ?? undefined,
      },
      ServerData: {
        Agent: 'DeliveryWays',
        CreateDateTime: order.createdAt.toISOString(),
        Referer: 'DeliveryWays',
      },
      Customer: {
        DeliveryAddress: {
          FirstName: order.customer.firstName ?? undefined,
          LastName: order.customer.lastName ?? undefined,
          Street:
            [order.deliveryAddress?.street, order.deliveryAddress?.area]
              .filter((part): part is string => Boolean(part?.trim()))
              .join(' ') || undefined,
          Zip: order.deliveryAddress?.postalCode ?? undefined,
          City: order.deliveryAddress?.city,
          Country: order.deliveryAddress?.country,
          EMail: order.customer.email,
          PhoneNo: order.customer.phone ?? undefined,
        },
      },
    };
  }

  private toStandardArticle(
    item: IntegrationOrderItem,
    catalogMappings: Map<string, CatalogMapping>,
  ) {
    const mapping = this.itemMapping(item, catalogMappings);
    const subArticles = this.optionSubArticles(item, catalogMappings);
    return {
      ArticleNo: mapping?.externalArticleNo ?? undefined,
      ArticleName: mapping?.externalArticleName || item.menuItemName,
      ArticleSize: item.variationName ?? undefined,
      Count: item.quantity,
      Price: item.unitPrice,
      Tax: item.taxPercentage ?? undefined,
      Deposit: item.depositAmount || undefined,
      SubArticleList: subArticles.length
        ? { SubArticle: subArticles }
        : undefined,
    };
  }

  private toDealArticles(
    dealId: string,
    items: IntegrationOrderItem[],
    catalogMappings: Map<string, CatalogMapping>,
  ) {
    const first = items[0];
    const completeSnapshot = items.every((item) => item.dealSnapshotComplete);
    const dealMapping =
      catalogMappings.get(
        `${WinOrderCatalogMappingType.ITEM}:deal:${dealId}`,
      ) ??
      catalogMappings.get(
        `${WinOrderCatalogMappingType.ITEM}:package:${dealId}`,
      );
    const dealName =
      dealMapping?.externalArticleName || first.dealName || `Deal ${dealId}`;
    const quantity = completeSnapshot ? first.dealQuantity : null;
    const total = completeSnapshot ? first.dealTotal : null;
    const selections = items.flatMap((item) => {
      const mapping = this.itemMapping(item, catalogMappings);
      const product: WinOrderSubArticle = {
        ArticleNo: mapping?.externalArticleNo ?? undefined,
        ArticleName: [
          mapping?.externalArticleName || item.menuItemName,
          item.variationName,
        ]
          .filter(Boolean)
          .join(' · '),
        Count: item.quantity,
        Price: 0,
        Comment: [
          `Preisanteil: ${item.unitPrice.toFixed(2)}`,
          item.depositAmount > 0
            ? `Pfand: ${item.depositAmount.toFixed(2)}`
            : null,
          item.taxPercentage !== null ? `MwSt.: ${item.taxPercentage}%` : null,
          item.note,
        ]
          .filter((value): value is string => Boolean(value))
          .join('; '),
      };
      return [product, ...this.optionSubArticles(item, catalogMappings, false)];
    });

    const parent = {
      ArticleNo: undefined,
      ArticleName: `DEAL: ${dealName}${quantity ? ` × ${quantity}` : ''}`,
      ArticleSize: undefined,
      Count: 1,
      Price: 0,
      Tax: undefined,
      Deposit: undefined,
      Comment:
        total !== null && total !== undefined
          ? `Deal-Gesamtpreis: ${total.toFixed(2)}; Auswahl und Preise siehe Unterartikel`
          : 'Legacy-Bestellung: Deal-Zuordnung vorhanden, Gesamtpreis-Snapshot fehlt',
      SubArticleList: { SubArticle: selections },
    };
    // WinOrder's verified fiscal fields (Tax and Deposit) belong to top-level
    // Article rows. Keep exact matched accounting rows beside the grouped,
    // zero-priced display parent so mixed VAT and deposits remain lossless.
    const accountingLines = items.map((item) =>
      this.toStandardArticle(item, catalogMappings),
    );
    return [parent, ...accountingLines];
  }

  private itemMapping(
    item: IntegrationOrderItem,
    catalogMappings: Map<string, CatalogMapping>,
  ): CatalogMapping | undefined {
    const localKey = item.variationId
      ? `item:${item.menuItemId}:variation:${item.variationId}`
      : `item:${item.menuItemId}:base`;
    const exactMapping = catalogMappings.get(
      `${WinOrderCatalogMappingType.ITEM}:${localKey}`,
    );
    return (
      exactMapping ??
      (item.variationId
        ? catalogMappings.get(
            `${WinOrderCatalogMappingType.ITEM}:item:${item.menuItemId}:base`,
          )
        : undefined)
    );
  }

  private optionSubArticles(
    item: IntegrationOrderItem,
    catalogMappings: Map<string, CatalogMapping>,
    includeNote = true,
  ): WinOrderSubArticle[] {
    const modifiers: WinOrderSubArticle[] = item.modifiers.map((modifier) => {
      const modifierMapping = catalogMappings.get(
        `${WinOrderCatalogMappingType.MODIFIER}:modifier:${modifier.modifierId}`,
      );
      return {
        ArticleNo: modifierMapping?.externalArticleNo ?? undefined,
        ArticleName: modifierMapping?.externalArticleName || modifier.name,
        Count: modifier.quantity,
        Price: 0,
        Comment:
          (modifier.chargedQuantity ?? modifier.quantity) > 0 &&
          modifier.unitPrice > 0
            ? `Aufpreis ${(
                modifier.unitPrice *
                (modifier.chargedQuantity ?? modifier.quantity)
              ).toFixed(2)}`
            : item.dealId
              ? 'Im Deal enthalten'
              : undefined,
      };
    });
    const sections: WinOrderSubArticle[] = item.sections.map((section) => ({
      ArticleName: `${section.slot === 'LEFT' ? 'Links' : 'Rechts'}: ${section.menuItemName}`,
      Count: 1,
      Price: 0,
      Comment: item.dealId ? 'Im Deal enthalten' : undefined,
    }));
    const subArticles = [...modifiers, ...sections];
    if (includeNote && item.note) {
      subArticles.push({ Comment: item.note, Count: 1 });
    }
    return subArticles;
  }

  private resolveWinOrderInvoiceTotal(totalAmount: number, tipAmount: number) {
    return Number(Math.max(totalAmount - tipAmount, 0).toFixed(2));
  }

  private requireMapping(
    mappings: Map<string, CatalogMapping>,
    type: WinOrderCatalogMappingType,
    key: string,
  ): CatalogMapping {
    const mapping = mappings.get(`${type}:${key}`);
    if (!mapping) {
      throw new UnprocessableEntityException(`Missing catalog mapping: ${key}`);
    }
    return mapping;
  }

  private resolvePaymentType(
    order: IntegrationOrder,
    paymentMappings: Map<string, string>,
  ): string {
    if (order.paymentMethod === PaymentMethod.COD) {
      return WINORDER_CASH_PAYMENT_TYPE;
    }

    const configured = paymentMappings.get(order.paymentMethod);
    if (configured) return configured;

    if (WINORDER_ONLINE_PAYMENT_METHODS.has(order.paymentMethod)) {
      return WINORDER_ONLINE_PAYMENT_TYPE;
    }

    throw new UnprocessableEntityException(
      `Missing payment mapping: ${order.paymentMethod}`,
    );
  }

  private deliverType(orderType: IntegrationOrder['orderType']) {
    if (orderType === 'DELIVERY') return 'Lieferung';
    if (orderType === 'TAKEAWAY') return 'Abholung';
    return 'Vor Ort';
  }
}
