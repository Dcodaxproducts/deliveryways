export interface InvoiceAddressParts {
  street?: unknown;
  houseNumber?: unknown;
  shopNumber?: unknown;
  house_number?: unknown;
  addition?: unknown;
  addressAddition?: unknown;
  area?: unknown;
  postalCode?: unknown;
  postCode?: unknown;
  postal_code?: unknown;
  city?: unknown;
  state?: unknown;
  country?: unknown;
}

const text = (value: unknown) =>
  typeof value === 'string' && value.trim() ? value.trim() : null;

const containsHouseNumber = (street: string, houseNumber: string) =>
  street
    .toLocaleLowerCase()
    .split(/[\s,./-]+/)
    .includes(houseNumber.toLocaleLowerCase());

export const formatInvoiceAddress = (
  address: InvoiceAddressParts | null | undefined,
  locale: 'en' | 'de' = 'en',
) => {
  if (!address) return null;
  const street = text(address.street);
  const houseNumber = text(
    address.houseNumber ?? address.shopNumber ?? address.house_number,
  );
  const streetLine = [
    street,
    street && houseNumber && !containsHouseNumber(street, houseNumber)
      ? houseNumber
      : null,
  ]
    .filter((value): value is string => Boolean(value))
    .join(' ');
  const addition = text(
    address.addition ?? address.addressAddition ?? address.area,
  );
  const cityLine = [
    text(address.postalCode ?? address.postCode ?? address.postal_code),
    text(address.city),
  ]
    .filter((value): value is string => Boolean(value))
    .join(' ');
  const parts = [
    streetLine,
    addition && addition !== houseNumber ? addition : null,
    cityLine,
    text(address.state),
    text(address.country),
  ].filter((value): value is string => Boolean(value));

  // EN and DE legal-address snapshots intentionally share the same postal order.
  void locale;
  return parts.join(', ') || null;
};
