import { Prisma } from '@prisma/client';

export type OrderPresentationLocale = 'de' | 'en';

export interface OrderPresentationItem {
  menuItemName: string;
  variationName: string | null;
  quantity: number;
  lineTotal: Prisma.Decimal | number;
  note: string | null;
  snapshotModifiers: Prisma.JsonValue | null;
}

interface DealSnapshot {
  id: string;
  name: string;
  quantity: number | null;
  total: number | null;
}

const asRecord = (
  value: Prisma.JsonValue | null | undefined,
): Record<string, Prisma.JsonValue> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, Prisma.JsonValue>)
    : null;

const readNumber = (
  record: Record<string, Prisma.JsonValue> | null,
  key: string,
): number | null => {
  const value = record?.[key];
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : null;
};

const readDeal = (value: Prisma.JsonValue | null): DealSnapshot | null => {
  const record = asRecord(value);
  const id = record?.dealId;
  if (typeof id !== 'string' || !id.trim()) return null;
  const name = record?.dealName;
  return {
    id,
    name: typeof name === 'string' && name.trim() ? name.trim() : 'Deal ' + id,
    quantity: readNumber(record, 'dealQuantity'),
    total: readNumber(record, 'dealTotal'),
  };
};

const modifierLines = (
  value: Prisma.JsonValue | null,
  parentQuantity: number,
  locale: OrderPresentationLocale,
  currency: string,
): string[] => {
  const values = Array.isArray(value)
    ? value
    : value && typeof value === 'object'
      ? Object.values(value)
      : [];
  const format = new Intl.NumberFormat(locale === 'de' ? 'de-DE' : 'en-GB', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

  return values.flatMap((entry) => {
    if (Array.isArray(entry))
      return modifierLines(entry, parentQuantity, locale, currency);
    const record = asRecord(entry);
    if (!record) return [];
    const name = typeof record.name === 'string' ? record.name.trim() : '';
    const selected =
      typeof record.quantity === 'number' && record.quantity > 0
        ? record.quantity
        : 1;
    const charged =
      typeof record.chargedQuantity === 'number' && record.chargedQuantity >= 0
        ? record.chargedQuantity
        : selected;
    const unitPrice =
      typeof record.unitPrice === 'number' && record.unitPrice >= 0
        ? record.unitPrice
        : 0;
    const surcharge = Number((charged * unitPrice * parentQuantity).toFixed(2));
    const quantity = selected > 1 ? ' × ' + selected : '';
    const price =
      surcharge > 0
        ? ' (+' + format.format(surcharge) + ' ' + currency + ')'
        : typeof record.includedQuantity === 'number' &&
            record.includedQuantity > 0
          ? locale === 'de'
            ? ' (inklusive)'
            : ' (included)'
          : '';
    const nested = Object.values(record).flatMap((nested) =>
      nested && typeof nested === 'object'
        ? modifierLines(
            nested as Prisma.JsonValue,
            parentQuantity,
            locale,
            currency,
          )
        : [],
    );
    return [...(name ? [name + quantity + price] : []), ...nested];
  });
};

export const formatOrderPresentationItems = (input: {
  items: readonly OrderPresentationItem[];
  locale: OrderPresentationLocale;
  currency: string;
}): string[] => {
  const { items, locale, currency } = input;
  const label = (en: string, de: string) => (locale === 'de' ? de : en);
  const money = (value: Prisma.Decimal | number) =>
    new Intl.NumberFormat(locale === 'de' ? 'de-DE' : 'en-GB', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(Number(value)) +
    ' ' +
    currency;
  const grouped = new Map<string, OrderPresentationItem[]>();
  for (const item of items) {
    const deal = readDeal(item.snapshotModifiers);
    if (!deal) continue;
    const group = grouped.get(deal.id) ?? [];
    group.push(item);
    grouped.set(deal.id, group);
  }

  const printed = new Set<string>();
  return items.flatMap((item) => {
    const deal = readDeal(item.snapshotModifiers);
    if (deal && !printed.has(deal.id)) {
      const components = grouped.get(deal.id) ?? [];
      const snapshots = components.map((component) =>
        readDeal(component.snapshotModifiers),
      );
      const chargedTotal = Number(
        components
          .reduce(
            (total, component) => total.plus(component.lineTotal),
            new Prisma.Decimal(0),
          )
          .toFixed(2),
      );
      const complete =
        snapshots.every(
          (snapshot) =>
            snapshot !== null &&
            snapshot.quantity !== null &&
            snapshot.total !== null &&
            snapshot.quantity === deal.quantity &&
            snapshot.total === deal.total,
        ) &&
        deal.total !== null &&
        Math.abs(deal.total - chargedTotal) <= 0.005;
      if (complete && deal.quantity !== null && deal.total !== null) {
        printed.add(deal.id);
        return [
          '[' +
            label('DEAL', 'ANGEBOT') +
            '] ' +
            deal.quantity +
            ' × ' +
            deal.name +
            ' — ' +
            money(deal.total),
          ...components.flatMap((component) => {
            const variation = component.variationName
              ? ' (' + component.variationName + ')'
              : '';
            return [
              '  ↳ ' +
                component.quantity +
                ' × ' +
                component.menuItemName +
                variation +
                ' (' +
                label('included', 'inklusive') +
                ')',
              ...modifierLines(
                component.snapshotModifiers,
                component.quantity,
                locale,
                currency,
              ).map((modifier) => '    + ' + modifier),
              ...(component.note
                ? [
                    '    ' +
                      label('Special instructions', 'Sonderwünsche') +
                      ': ' +
                      component.note,
                  ]
                : []),
            ];
          }),
        ];
      }
    }
    if (deal && printed.has(deal.id)) return [];
    const variation = item.variationName ? ' (' + item.variationName + ')' : '';
    return [
      item.quantity +
        ' × ' +
        item.menuItemName +
        variation +
        ' — ' +
        money(item.lineTotal) +
        (deal
          ? ' (' +
            label('legacy deal snapshot', 'historischer Deal-Snapshot') +
            ': ' +
            deal.id +
            ')'
          : ''),
      ...modifierLines(
        item.snapshotModifiers,
        item.quantity,
        locale,
        currency,
      ).map((modifier) => '  + ' + modifier),
      ...(item.note
        ? [
            '  ' +
              label('Special instructions', 'Sonderwünsche') +
              ': ' +
              item.note,
          ]
        : []),
    ];
  });
};
