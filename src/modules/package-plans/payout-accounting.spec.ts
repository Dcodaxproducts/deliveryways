import {
  PackageCommissionType,
  PackagePayoutCycle,
  Prisma,
} from '@prisma/client';
import {
  allocateMonthlyCommission,
  allocateMonthlyFee,
  calculateCanonicalServiceFee,
  lastCompletedRestaurantPayoutPeriod,
  listRestaurantLocalMonths,
  monthlyFeeInstallment,
  nextRestaurantPayoutAt,
  payoutOpportunitiesInLocalMonth,
  previousRestaurantPayoutAt,
  restaurantLocalMonthPeriod,
  toRestaurantLocalMonth,
} from './payout-accounting';

describe('payout accounting', () => {
  it('calculates capped service-fee VAT once at the aggregate boundary', () => {
    const fee = calculateCanonicalServiceFee({
      accruedNetAmount: new Prisma.Decimal('99.00'),
      availableAmount: new Prisma.Decimal('1835.25'),
      taxRatePercentage: new Prisma.Decimal(19),
    });

    expect(fee.netAmount.toNumber()).toBe(99);
    expect(fee.taxAmount.toNumber()).toBe(18.81);
    expect(fee.grossAmount.toNumber()).toBe(117.81);
  });

  it('uses commercial half-up rounding at exact half-cent VAT boundaries', () => {
    const fee = calculateCanonicalServiceFee({
      accruedNetAmount: new Prisma.Decimal('0.05'),
      availableAmount: new Prisma.Decimal(1),
      taxRatePercentage: new Prisma.Decimal(10),
    });

    expect(fee).toEqual({
      netAmount: new Prisma.Decimal('0.05'),
      taxAmount: new Prisma.Decimal('0.01'),
      grossAmount: new Prisma.Decimal('0.06'),
    });
  });

  it('allocates an explicit 7% commission up to 100 in one local month', () => {
    let allocated = new Prisma.Decimal(0);
    const deductions = [400, 500, 700, 800].map((grossAmount) => {
      const amount = allocateMonthlyCommission({
        grossAmount: new Prisma.Decimal(grossAmount),
        allocatedBefore: allocated,
        commissionType: PackageCommissionType.PERCENTAGE,
        percentage: new Prisma.Decimal(7),
        fixedAmount: new Prisma.Decimal(0),
        commissionUnits: 1,
        capAmount: new Prisma.Decimal(100),
      });
      allocated = allocated.plus(amount);
      return amount.toNumber();
    });
    expect(deductions).toEqual([28, 35, 37, 0]);
  });

  it('allocates four exact installments from an arbitrary configured fee', () => {
    let allocated = new Prisma.Decimal(0);
    const installments = [1, 2, 3, 4].map((payoutSequence) => {
      const amount = allocateMonthlyFee({
        payoutSequence,
        allocatedBefore: allocated,
        availableAfterOtherDeductions: new Prisma.Decimal(1000),
        monthlyFee: new Prisma.Decimal('200.03'),
      });
      allocated = allocated.plus(amount);
      return amount.toNumber();
    });
    expect(installments).toEqual([50.01, 50.01, 50.01, 50]);
    expect(allocated.toNumber()).toBe(200.03);
    expect(monthlyFeeInstallment(new Prisma.Decimal(79), 1).toNumber()).toBe(
      19.75,
    );
  });

  it('catches a shortfall up on the next configured payout without overcharging', () => {
    const monthlyFee = new Prisma.Decimal(159);
    const first = allocateMonthlyFee({
      payoutSequence: 1,
      allocatedBefore: new Prisma.Decimal(0),
      availableAfterOtherDeductions: new Prisma.Decimal(10),
      monthlyFee,
    });
    const second = allocateMonthlyFee({
      payoutSequence: 2,
      allocatedBefore: first,
      availableAfterOtherDeductions: new Prisma.Decimal(1000),
      monthlyFee,
    });
    const fifth = allocateMonthlyFee({
      payoutSequence: 5,
      allocatedBefore: first.plus(second).plus('79.50'),
      availableAfterOtherDeductions: new Prisma.Decimal(1000),
      monthlyFee,
    });
    expect([first.toNumber(), second.toNumber(), fifth.toNumber()]).toEqual([
      10, 69.5, 0,
    ]);
  });

  it('uses the first installment when the first payout is on day 20', () => {
    expect(
      allocateMonthlyFee({
        payoutSequence: 1,
        allocatedBefore: new Prisma.Decimal(0),
        availableAfterOtherDeductions: new Prisma.Decimal(1000),
        monthlyFee: new Prisma.Decimal(159),
      }).toNumber(),
    ).toBe(39.75);
  });

  it.each([
    [PackagePayoutCycle.WEEKLY, '2026-01', 4],
    [PackagePayoutCycle.BIWEEKLY, '2026-01', 2],
    [PackagePayoutCycle.MONTHLY, '2026-01', 1],
    [PackagePayoutCycle.DAILY, '2026-02', 28],
    [PackagePayoutCycle.DAILY, '2024-02', 29],
    [PackagePayoutCycle.DAILY, '2026-04', 30],
    [PackagePayoutCycle.DAILY, '2026-01', 31],
  ])(
    'allocates %s over %s using %i exact-cent opportunities',
    (cycle, month, opportunities) => {
      expect(payoutOpportunitiesInLocalMonth(cycle, month)).toBe(opportunities);
      let allocated = new Prisma.Decimal(0);
      const amounts = Array.from({ length: opportunities }, (_, index) => {
        const amount = allocateMonthlyFee({
          payoutSequence: index + 1,
          payoutOpportunities: opportunities,
          allocatedBefore: allocated,
          availableAfterOtherDeductions: new Prisma.Decimal(1000),
          monthlyFee: new Prisma.Decimal('79.07'),
        });
        allocated = allocated.plus(amount);
        return amount;
      });
      expect(allocated.toFixed(2)).toBe('79.07');
      expect(amounts.every((amount) => amount.decimalPlaces() <= 2)).toBe(true);
    },
  );

  it('applies plan changes to the remaining monthly balance without resetting prior charges', () => {
    expect(
      allocateMonthlyFee({
        payoutSequence: 2,
        payoutOpportunities: 2,
        allocatedBefore: new Prisma.Decimal('39.75'),
        availableAfterOtherDeductions: new Prisma.Decimal(1000),
        monthlyFee: new Prisma.Decimal(100),
      }).toFixed(2),
    ).toBe('60.25');
    expect(
      allocateMonthlyFee({
        payoutSequence: 2,
        payoutOpportunities: 2,
        allocatedBefore: new Prisma.Decimal('39.75'),
        availableAfterOtherDeductions: new Prisma.Decimal(1000),
        monthlyFee: new Prisma.Decimal(20),
      }).toFixed(2),
    ).toBe('0.00');
  });

  it('supports fixed commission and an unlimited percentage cap', () => {
    expect(
      allocateMonthlyCommission({
        grossAmount: new Prisma.Decimal(100),
        allocatedBefore: new Prisma.Decimal(0),
        commissionType: PackageCommissionType.FIXED,
        percentage: new Prisma.Decimal(0),
        fixedAmount: new Prisma.Decimal('3.25'),
        commissionUnits: 2,
        capAmount: null,
      }).toNumber(),
    ).toBe(6.5);
    expect(
      allocateMonthlyCommission({
        grossAmount: new Prisma.Decimal(1000),
        allocatedBefore: new Prisma.Decimal(999),
        commissionType: PackageCommissionType.PERCENTAGE,
        percentage: new Prisma.Decimal(5),
        fixedAmount: new Prisma.Decimal(0),
        commissionUnits: 1,
        capAmount: null,
      }).toNumber(),
    ).toBe(50);
  });

  it('keeps distinct restaurant plan values isolated', () => {
    const restaurantACommission = allocateMonthlyCommission({
      grossAmount: new Prisma.Decimal(2000),
      allocatedBefore: new Prisma.Decimal(0),
      commissionType: PackageCommissionType.PERCENTAGE,
      percentage: new Prisma.Decimal(7),
      fixedAmount: new Prisma.Decimal(0),
      commissionUnits: 1,
      capAmount: new Prisma.Decimal(100),
    });
    const restaurantBCommission = allocateMonthlyCommission({
      grossAmount: new Prisma.Decimal(2000),
      allocatedBefore: new Prisma.Decimal(0),
      commissionType: PackageCommissionType.PERCENTAGE,
      percentage: new Prisma.Decimal(5),
      fixedAmount: new Prisma.Decimal(0),
      commissionUnits: 1,
      capAmount: new Prisma.Decimal(79),
    });

    expect(restaurantACommission.toNumber()).toBe(100);
    expect(restaurantBCommission.toNumber()).toBe(79);
    expect(monthlyFeeInstallment(new Prisma.Decimal(200), 1).toNumber()).toBe(
      50,
    );
    expect(monthlyFeeInstallment(new Prisma.Decimal(159), 1).toNumber()).toBe(
      39.75,
    );
  });

  it('resets allocations in the next local month', () => {
    expect(
      allocateMonthlyCommission({
        grossAmount: new Prisma.Decimal(400),
        allocatedBefore: new Prisma.Decimal(0),
        commissionType: PackageCommissionType.PERCENTAGE,
        percentage: new Prisma.Decimal(5),
        fixedAmount: new Prisma.Decimal(0),
        commissionUnits: 1,
        capAmount: new Prisma.Decimal(79),
      }).toNumber(),
    ).toBe(20);
    expect(
      allocateMonthlyFee({
        payoutSequence: 1,
        allocatedBefore: new Prisma.Decimal(0),
        availableAfterOtherDeductions: new Prisma.Decimal(100),
        monthlyFee: new Prisma.Decimal(159),
      }).toNumber(),
    ).toBe(39.75);
  });

  it('uses the restaurant timezone across DST and UTC month boundaries', () => {
    expect(
      toRestaurantLocalMonth(
        new Date('2026-03-31T22:30:00.000Z'),
        'Europe/Berlin',
      ),
    ).toBe('2026-04');
    expect(
      toRestaurantLocalMonth(
        new Date('2026-10-31T23:30:00.000Z'),
        'America/New_York',
      ),
    ).toBe('2026-10');
  });

  it('schedules the next weekly payout at the same local time across DST', () => {
    expect(
      nextRestaurantPayoutAt(
        new Date('2026-03-25T09:00:00.000Z'),
        PackagePayoutCycle.WEEKLY,
        'Europe/Berlin',
      ).toISOString(),
    ).toBe('2026-04-01T08:00:00.000Z');
  });
  it('uses DST-safe restaurant-local month bounds and enumeration', () => {
    expect(restaurantLocalMonthPeriod('2026-03', 'Europe/Berlin')).toEqual({
      from: new Date('2026-02-28T23:00:00.000Z'),
      to: new Date('2026-03-31T22:00:00.000Z'),
    });
    expect(
      listRestaurantLocalMonths(
        {
          from: new Date('2026-03-31T21:30:00.000Z'),
          to: new Date('2026-04-30T22:30:00.000Z'),
        },
        'Europe/Berlin',
      ),
    ).toEqual(['2026-03', '2026-04', '2026-05']);
  });

  it('uses a bounded first manual period and local automatic boundaries', () => {
    const boundary = new Date('2026-03-31T10:00:00.000Z');
    const from = previousRestaurantPayoutAt(
      boundary,
      PackagePayoutCycle.MONTHLY,
      'Europe/Berlin',
    );
    expect(boundary.getTime() - from.getTime()).toBeLessThanOrEqual(
      31 * 24 * 60 * 60 * 1000,
    );
    expect(
      lastCompletedRestaurantPayoutPeriod(
        PackagePayoutCycle.WEEKLY,
        new Date('2026-03-30T12:00:00.000Z'),
        'Europe/Berlin',
      ),
    ).toEqual({
      from: new Date('2026-03-22T23:00:00.000Z'),
      to: new Date('2026-03-29T22:00:00.000Z'),
    });
  });

  it('resets the weekly due date after every manual finalized boundary', () => {
    const firstAutomaticBoundary = new Date('2026-07-08T10:00:00.000Z');
    const firstManualBoundary = new Date('2026-07-12T10:00:00.000Z');
    const secondManualBoundary = new Date('2026-07-16T10:00:00.000Z');

    expect(
      nextRestaurantPayoutAt(
        firstAutomaticBoundary,
        PackagePayoutCycle.WEEKLY,
        'Europe/Berlin',
      ).toISOString(),
    ).toBe('2026-07-15T10:00:00.000Z');
    expect(
      nextRestaurantPayoutAt(
        firstManualBoundary,
        PackagePayoutCycle.WEEKLY,
        'Europe/Berlin',
      ).toISOString(),
    ).toBe('2026-07-19T10:00:00.000Z');
    expect(
      nextRestaurantPayoutAt(
        secondManualBoundary,
        PackagePayoutCycle.WEEKLY,
        'Europe/Berlin',
      ).toISOString(),
    ).toBe('2026-07-23T10:00:00.000Z');
  });
});
