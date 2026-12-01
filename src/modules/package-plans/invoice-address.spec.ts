import { formatInvoiceAddress } from './invoice-address';

describe('formatInvoiceAddress', () => {
  it.each(['en', 'de'] as const)(
    'composes a separately stored house number once for %s',
    (locale) => {
      expect(
        formatInvoiceAddress(
          {
            street: 'Hauptstraße',
            houseNumber: '12a',
            addition: 'Hinterhaus',
            postalCode: '10115',
            city: 'Berlin',
            country: 'Deutschland',
          },
          locale,
        ),
      ).toBe('Hauptstraße 12a, Hinterhaus, 10115 Berlin, Deutschland');
    },
  );

  it('does not duplicate a house number already present in the street', () => {
    expect(
      formatInvoiceAddress({ street: 'Main Street 42', houseNumber: '42' }),
    ).toBe('Main Street 42');
  });

  it('omits missing optional address parts without empty separators', () => {
    expect(
      formatInvoiceAddress({ street: 'Market Road', city: 'Hamburg' }),
    ).toBe('Market Road, Hamburg');
  });
});
