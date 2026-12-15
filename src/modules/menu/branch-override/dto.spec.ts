import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  GetBranchMenuItemPricesDto,
  ReplaceBranchMenuItemPricesDto,
} from './dto';

describe('branch price DTOs', () => {
  it.each(['0', '0.01', '12.30', '99999999.99'])(
    'accepts decimal-safe money string %s',
    async (price) => {
      const dto = plainToInstance(ReplaceBranchMenuItemPricesDto, {
        expectedRevision: 0,
        basePriceOverride: price,
        variationOverrides: [],
      });
      await expect(validate(dto)).resolves.toHaveLength(0);
    },
  );

  it.each([12.3, '-1.00', '1.001', '100000000.00', '01.00', 'NaN'])(
    'rejects unsafe money input %p',
    async (price) => {
      const dto = plainToInstance(ReplaceBranchMenuItemPricesDto, {
        expectedRevision: 0,
        basePriceOverride: price,
        variationOverrides: [],
      });
      expect(await validate(dto)).not.toHaveLength(0);
    },
  );

  it('bounds variation pages to 100 records', async () => {
    const valid = plainToInstance(GetBranchMenuItemPricesDto, { limit: 100 });
    const invalid = plainToInstance(GetBranchMenuItemPricesDto, { limit: 101 });
    await expect(validate(valid)).resolves.toHaveLength(0);
    expect(await validate(invalid)).not.toHaveLength(0);
  });

  it('rejects duplicate variation identifiers', async () => {
    const dto = plainToInstance(ReplaceBranchMenuItemPricesDto, {
      expectedRevision: 0,
      basePriceOverride: null,
      variationOverrides: [
        { variationId: 'variation-1', priceOverride: '2.00' },
        { variationId: 'variation-1', priceOverride: null },
      ],
    });
    expect(await validate(dto)).not.toHaveLength(0);
  });
});
