import { Prisma } from '@prisma/client';
import {
  formatOrderEmailItems,
  OrderEmailItem,
} from './order-email-presentation';

const completeDeal = (
  dealId: string,
  dealName: string,
  dealQuantity: number,
  dealTotal: number,
  modifiers: Prisma.JsonObject[] = [],
): Prisma.JsonObject => ({
  dealId,
  dealName,
  dealSnapshotVersion: 1,
  dealQuantity,
  dealUnitPrice: dealTotal / dealQuantity,
  dealTotal,
  modifiers,
});

const items: OrderEmailItem[] = [
  {
    menuItemName: 'Pizza',
    variationName: 'Large',
    quantity: 2,
    lineTotal: 24,
    note: null,
    snapshotModifiers: completeDeal('deal-a', 'Family Deal', 2, 40, [
      {
        modifierId: 'paid',
        name: 'Extra cheese',
        quantity: 2,
        includedQuantity: 1,
        chargedQuantity: 1,
        unitPrice: 1.5,
      },
    ]),
  },
  {
    menuItemName: 'Cola',
    variationName: null,
    quantity: 2,
    lineTotal: 16,
    note: null,
    snapshotModifiers: completeDeal('deal-a', 'Family Deal', 2, 40, [
      {
        modifierId: 'free',
        name: 'Ice',
        quantity: 1,
        includedQuantity: 1,
        chargedQuantity: 0,
        unitPrice: 0.5,
      },
    ]),
  },
  {
    menuItemName: 'Soup',
    variationName: null,
    quantity: 1,
    lineTotal: 35.4,
    note: 'Hot',
    snapshotModifiers: completeDeal('deal-b', 'Lunch Deal', 1, 35.4, [
      {
        modifierId: 'paid-lunch',
        name: 'Paid extras',
        quantity: 1,
        chargedQuantity: 1,
        unitPrice: 10.5,
      },
    ]),
  },
  {
    menuItemName: 'Burger',
    variationName: null,
    quantity: 1,
    lineTotal: 8,
    note: null,
    snapshotModifiers: [],
  },
  {
    menuItemName: 'Burger',
    variationName: null,
    quantity: 1,
    lineTotal: 8,
    note: null,
    snapshotModifiers: [],
  },
  {
    menuItemName: 'Legacy component',
    variationName: null,
    quantity: 1,
    lineTotal: 7,
    note: null,
    snapshotModifiers: { dealId: 'legacy', dealName: 'Old Deal' },
  },
];

describe('formatOrderEmailItems', () => {
  it('renders canonical English deal parents, exact extended modifier prices, standalone repeats and honest legacy rows', () => {
    const output = formatOrderEmailItems({
      items,
      locale: 'en',
      currency: 'EUR',
    });
    const text = output.join('\n');

    expect(text.match(/\[DEAL\] 2 × Family Deal — £?40\.00 EUR/g)).toHaveLength(
      1,
    );
    expect(text).toContain('↳ 2 × Pizza (Large) (included)');
    expect(text).toContain('Extra cheese × 2 (+3.00 EUR)');
    expect(text).toContain('Ice (included)');
    expect(text.match(/1 × Burger — 8\.00 EUR/g)).toHaveLength(2);
    expect(text.match(/\[DEAL\] 1 × Lunch Deal — 35\.40 EUR/g)).toHaveLength(1);
    expect(text).toContain('Paid extras (+10.50 EUR)');
    expect(text).toContain('legacy deal snapshot: legacy');
    expect(text).not.toContain('2 × Pizza (Large) — 24.00 EUR');
  });

  it('falls back to charged component totals when a legacy deal snapshot omits paid modifiers', () => {
    const text = formatOrderEmailItems({
      items: [
        {
          menuItemName: 'Legacy paid component',
          variationName: null,
          quantity: 1,
          lineTotal: 35.4,
          note: null,
          snapshotModifiers: completeDeal(
            'legacy-paid',
            'Legacy Deal',
            1,
            24.9,
            [
              {
                modifierId: 'legacy-extra',
                name: 'Paid extras',
                quantity: 1,
                chargedQuantity: 1,
                unitPrice: 10.5,
              },
            ],
          ),
        },
      ],
      locale: 'en',
      currency: 'EUR',
    }).join('\n');

    expect(text).toContain('Legacy paid component — 35.40 EUR');
    expect(text).toContain('legacy deal snapshot: legacy-paid');
    expect(text).not.toContain('[DEAL] 1 × Legacy Deal — 24.90 EUR');
  });

  it('localizes German labels and amounts without changing quantity semantics', () => {
    const text = formatOrderEmailItems({
      items,
      locale: 'de',
      currency: 'EUR',
    }).join('\n');

    expect(text).toContain('[ANGEBOT] 2 × Family Deal — 40,00 EUR');
    expect(text).toContain('↳ 2 × Pizza (Large) (inklusive)');
    expect(text).toContain('Extra cheese × 2 (+3,00 EUR)');
    expect(text).toContain('Ice (inklusive)');
    expect(text).toContain('historischer Deal-Snapshot: legacy');
  });
});
