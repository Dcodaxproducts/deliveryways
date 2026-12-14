import { validate } from 'class-validator';
import { RegisterCustomerDto } from './register-customer.dto';

function validDto(overrides: Partial<RegisterCustomerDto> = {}) {
  return Object.assign(new RegisterCustomerDto(), {
    email: 'prince@example.com',
    password: 'Password@123',
    restaurantId: 'restaurant-1',
    firstName: 'Prince',
    lastName: '',
    ...overrides,
  });
}

describe('RegisterCustomerDto', () => {
  it('accepts an explicitly empty lastName for single-token names', async () => {
    const errors = await validate(validDto());

    expect(errors).toEqual([]);
  });

  it('accepts a single-token Unicode name', async () => {
    const errors = await validate(
      validDto({ firstName: '王', email: 'wang@example.com' }),
    );

    expect(errors).toEqual([]);
  });

  it('still rejects an empty firstName', async () => {
    const errors = await validate(validDto({ firstName: '' }));

    expect(errors.some((error) => error.property === 'firstName')).toBe(true);
  });

  it('rejects name components longer than 100 characters', async () => {
    const errors = await validate(
      validDto({ firstName: 'A'.repeat(101), lastName: 'B'.repeat(101) }),
    );

    expect(errors.map((error) => error.property)).toEqual(
      expect.arrayContaining(['firstName', 'lastName']),
    );
  });
});
