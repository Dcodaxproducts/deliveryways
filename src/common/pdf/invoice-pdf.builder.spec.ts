import { InvoicePdfBuilder } from './invoice-pdf.builder';

const input = {
  title: 'Alignment Test',
  subtitle: 'Restaurant',
  invoiceNumber: 'INV-1',
  issuedAt: new Date('2026-11-23T00:00:00.000Z'),
  brandName: 'Brand',
  headerLines: ['Legal address'],
  meta: [{ label: 'Shop ID', value: '129' }],
  sections: [
    {
      title: 'Details',
      tables: [
        {
          columns: [{ header: 'Name', width: 200 }],
          rows: [['Alpha']],
        },
      ],
    },
  ],
};

describe('InvoicePdfBuilder direction', () => {
  it('left-aligns unspecified content for LTR PDFs', () => {
    const pdf = InvoicePdfBuilder.build({ ...input, direction: 'ltr' });
    const text = pdf.toString('utf8');

    expect(text).toContain('BT /F1 8 Tf 52');
    expect(text).toContain('Td (Alpha) Tj ET');
    expect(text).toContain('BT /F1 8.5 Tf 48');
    expect(text).toContain('Td (Legal address) Tj ET');
    expect(text).toContain('BT /F1 13 Tf 48');
    expect(text).toContain('(Issued: 23.11.2026)');
  });

  it('keeps wide tables within the printable page width', () => {
    const pdf = InvoicePdfBuilder.build({
      ...input,
      sections: [
        {
          title: 'Monthly Billing Status',
          tables: [
            {
              columns: Array.from({ length: 6 }, (_, index) => ({
                header: `Column ${index + 1}`,
                width: 115,
              })),
              rows: [['1', '2', '3', '4', '5', '6']],
            },
          ],
        },
      ],
    });
    const rectangles = [
      ...pdf
        .toString('utf8')
        .matchAll(/0\.5 w ([\d.]+) [\d.]+ ([\d.]+) 18 re B/g),
    ];

    expect(rectangles).toHaveLength(12);
    for (const rectangle of rectangles) {
      expect(Number(rectangle[1]) + Number(rectangle[2])).toBeLessThanOrEqual(
        547.01,
      );
    }
  });

  it('left-aligns every table header and body cell', () => {
    const pdf = InvoicePdfBuilder.build({
      ...input,
      sections: [
        {
          tables: [
            {
              columns: [
                { header: 'Name', width: 200, align: 'right' as const },
                { header: 'Amount', width: 100, align: 'right' as const },
              ],
              rows: [['Alpha', '99.00']],
            },
          ],
        },
      ],
    });
    const text = pdf.toString('utf8');

    expect(text).toContain('BT /F2 8.5 Tf 52');
    expect(text).toContain('Td (Name) Tj ET');
    expect(text).toContain('BT /F2 8.5 Tf 252');
    expect(text).toContain('Td (Amount) Tj ET');
    expect(text).toContain('BT /F1 8 Tf 52');
    expect(text).toContain('Td (Alpha) Tj ET');
    expect(text).toContain('BT /F1 8 Tf 252');
    expect(text).toContain('Td (99.00) Tj ET');
  });

  it('repeats table headers and keeps rows above the printable bottom margin', () => {
    const pdf = InvoicePdfBuilder.build({
      ...input,
      sections: [
        {
          tables: [
            {
              columns: [{ header: 'Order ID', width: 499 }],
              rows: Array.from({ length: 60 }, (_, index) => [
                `ORDER-${String(index + 1).padStart(3, '0')}`,
              ]),
            },
          ],
        },
      ],
    });
    const text = pdf.toString('utf8');
    const headers = text.match(/\(Order ID\) Tj ET/g) ?? [];
    const rowRectangles = [
      ...text.matchAll(/0\.5 w [\d.]+ ([\d.]+) [\d.]+ 18 re B/g),
    ];

    expect(headers.length).toBeGreaterThan(1);
    expect(rowRectangles.length).toBeGreaterThan(60);
    for (const rectangle of rowRectangles) {
      expect(Number(rectangle[1])).toBeGreaterThanOrEqual(54);
    }
  });

  it('constrains long table values to their printable cells', () => {
    const longOrderId = 'ORDER-WITH-A-VERY-LONG-EXTERNAL-IDENTIFIER-1234567890';
    const longPaymentMethod =
      'Kartenzahlung bei Lieferung mit zusätzlicher Anbieterreferenz';
    const pdf = InvoicePdfBuilder.build({
      ...input,
      sections: [
        {
          tables: [
            {
              columns: [
                { header: 'Bestell-ID', width: 180 },
                { header: 'Datum', width: 100 },
                { header: 'Bezahlt mit', width: 110 },
                { header: 'Gesamt (EUR)', width: 109 },
              ],
              rows: [[longOrderId, '25.11.2026', longPaymentMethod, '123,45']],
            },
          ],
        },
      ],
    });
    const text = pdf.toString('utf8');
    const rectangles = [
      ...text.matchAll(/0\.5 w ([\d.]+) [\d.]+ ([\d.]+) 18 re B/g),
    ];

    expect(text).not.toContain(longOrderId);
    expect(text).not.toContain(longPaymentMethod);
    expect(text).toContain('...');
    for (const rectangle of rectangles) {
      expect(Number(rectangle[1]) + Number(rectangle[2])).toBeLessThanOrEqual(
        547.01,
      );
    }
  });

  it('right-aligns RTL body metadata headers and footer but keeps tables left-aligned', () => {
    const pdf = InvoicePdfBuilder.build({ ...input, direction: 'rtl' });
    const text = pdf.toString('utf8');

    expect(text).toContain('BT /F1 8 Tf 52');
    expect(text).toContain('Td (Alpha) Tj ET');
    expect(text).not.toContain('BT /F1 8.5 Tf 48');
    expect(text).toContain('Td (Legal address) Tj ET');
    expect(text).toContain('(Shop ID: 129) Tj ET');
    expect(text).toContain('(Generated by DeliveryWay');
  });
});
