import {
  PackageCommissionType,
  PackagePayoutCycle,
  Prisma,
} from '@prisma/client';

type LocalDateTimeParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
};

function localDateTimeParts(date: Date, timezone: string): LocalDateTimeParts {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const read = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value);
  return {
    year: read('year'),
    month: read('month'),
    day: read('day'),
    hour: read('hour'),
    minute: read('minute'),
    second: read('second'),
  };
}

export function localDateTimeToUtc(
  parts: LocalDateTimeParts,
  timezone: string,
): Date {
  const targetAsUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  let candidate = new Date(targetAsUtc);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const represented = localDateTimeParts(candidate, timezone);
    const representedAsUtc = Date.UTC(
      represented.year,
      represented.month - 1,
      represented.day,
      represented.hour,
      represented.minute,
      represented.second,
    );
    candidate = new Date(candidate.getTime() + targetAsUtc - representedAsUtc);
  }
  return candidate;
}

export function restaurantLocalMonthPeriod(
  localMonth: string,
  timezone: string,
): { from: Date; to: Date } {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(localMonth);
  if (!match) throw new RangeError('Invalid local payout month');

  const year = Number(match[1]);
  const month = Number(match[2]);
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  return {
    from: localDateTimeToUtc(
      { year, month, day: 1, hour: 0, minute: 0, second: 0 },
      timezone,
    ),
    to: localDateTimeToUtc(
      {
        year: nextYear,
        month: nextMonth,
        day: 1,
        hour: 0,
        minute: 0,
        second: 0,
      },
      timezone,
    ),
  };
}

export function listRestaurantLocalMonths(
  period: { from: Date; to: Date },
  timezone: string,
): string[] {
  if (period.from >= period.to) return [];
  const first = localDateTimeParts(period.from, timezone);
  const last = localDateTimeParts(new Date(period.to.getTime() - 1), timezone);
  const cursor = new Date(Date.UTC(first.year, first.month - 1, 1));
  const end = new Date(Date.UTC(last.year, last.month - 1, 1));
  const months: string[] = [];

  while (cursor <= end) {
    months.push(
      cursor.getUTCFullYear() +
        '-' +
        String(cursor.getUTCMonth() + 1).padStart(2, '0'),
    );
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }
  return months;
}

export function previousRestaurantPayoutAt(
  boundary: Date,
  payoutCycle: PackagePayoutCycle,
  timezone: string,
): Date {
  const local = localDateTimeParts(boundary, timezone);
  const localBoundary = new Date(
    Date.UTC(
      local.year,
      local.month - 1,
      local.day,
      local.hour,
      local.minute,
      local.second,
    ),
  );
  if (payoutCycle === PackagePayoutCycle.MONTHLY) {
    const originalDay = localBoundary.getUTCDate();
    localBoundary.setUTCDate(1);
    localBoundary.setUTCMonth(localBoundary.getUTCMonth() - 1);
    const lastDay = new Date(
      Date.UTC(
        localBoundary.getUTCFullYear(),
        localBoundary.getUTCMonth() + 1,
        0,
      ),
    ).getUTCDate();
    localBoundary.setUTCDate(Math.min(originalDay, lastDay));
  } else {
    const days =
      payoutCycle === PackagePayoutCycle.DAILY
        ? 1
        : payoutCycle === PackagePayoutCycle.BIWEEKLY
          ? 14
          : 7;
    localBoundary.setUTCDate(localBoundary.getUTCDate() - days);
  }
  return localDateTimeToUtc(
    {
      year: localBoundary.getUTCFullYear(),
      month: localBoundary.getUTCMonth() + 1,
      day: localBoundary.getUTCDate(),
      hour: localBoundary.getUTCHours(),
      minute: localBoundary.getUTCMinutes(),
      second: localBoundary.getUTCSeconds(),
    },
    timezone,
  );
}

export function lastCompletedRestaurantPayoutPeriod(
  payoutCycle: PackagePayoutCycle,
  now: Date,
  timezone: string,
): { from: Date; to: Date } {
  const local = localDateTimeParts(now, timezone);
  const localMidnight: LocalDateTimeParts = {
    ...local,
    hour: 0,
    minute: 0,
    second: 0,
  };
  let toParts = localMidnight;

  if (payoutCycle === PackagePayoutCycle.MONTHLY) {
    toParts = { ...localMidnight, day: 1 };
  } else if (payoutCycle !== PackagePayoutCycle.DAILY) {
    const localOrdinal = new Date(
      Date.UTC(local.year, local.month - 1, local.day),
    );
    const weekdayFromMonday = (localOrdinal.getUTCDay() + 6) % 7;
    let daysBack = weekdayFromMonday;
    if (payoutCycle === PackagePayoutCycle.BIWEEKLY) {
      const anchor = Date.UTC(1970, 0, 5);
      const daysSinceAnchor = Math.floor(
        (localOrdinal.getTime() - anchor) / (24 * 60 * 60 * 1000),
      );
      daysBack = ((daysSinceAnchor % 14) + 14) % 14;
    }
    const value = new Date(
      Date.UTC(local.year, local.month - 1, local.day - daysBack),
    );
    toParts = {
      ...localMidnight,
      year: value.getUTCFullYear(),
      month: value.getUTCMonth() + 1,
      day: value.getUTCDate(),
    };
  }

  const to = localDateTimeToUtc(toParts, timezone);
  return {
    from: previousRestaurantPayoutAt(to, payoutCycle, timezone),
    to,
  };
}

export function nextRestaurantPayoutAt(
  finalizedAt: Date,
  payoutCycle: PackagePayoutCycle,
  timezone: string,
): Date {
  const local = localDateTimeParts(finalizedAt, timezone);
  const localBoundary = new Date(
    Date.UTC(
      local.year,
      local.month - 1,
      local.day,
      local.hour,
      local.minute,
      local.second,
    ),
  );
  if (payoutCycle === PackagePayoutCycle.MONTHLY) {
    localBoundary.setUTCMonth(localBoundary.getUTCMonth() + 1);
  } else {
    const days =
      payoutCycle === PackagePayoutCycle.DAILY
        ? 1
        : payoutCycle === PackagePayoutCycle.BIWEEKLY
          ? 14
          : 7;
    localBoundary.setUTCDate(localBoundary.getUTCDate() + days);
  }
  return localDateTimeToUtc(
    {
      year: localBoundary.getUTCFullYear(),
      month: localBoundary.getUTCMonth() + 1,
      day: localBoundary.getUTCDate(),
      hour: localBoundary.getUTCHours(),
      minute: localBoundary.getUTCMinutes(),
      second: localBoundary.getUTCSeconds(),
    },
    timezone,
  );
}

export function toRestaurantLocalMonth(date: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(date);
  const year = parts.find((part) => part.type === 'year')?.value;
  const month = parts.find((part) => part.type === 'month')?.value;
  if (!year || !month) throw new RangeError('Unable to resolve local month');
  return [year, month].join('-');
}

export function allocateMonthlyCommission(input: {
  grossAmount: Prisma.Decimal;
  allocatedBefore: Prisma.Decimal;
  commissionType: PackageCommissionType;
  percentage: Prisma.Decimal;
  fixedAmount: Prisma.Decimal;
  commissionUnits: number;
  capAmount: Prisma.Decimal | null;
}): Prisma.Decimal {
  const calculated =
    input.commissionType === PackageCommissionType.FIXED
      ? input.fixedAmount.mul(input.commissionUnits)
      : input.grossAmount.mul(input.percentage).div(100);
  const remainingCap =
    input.capAmount === null
      ? calculated
      : Prisma.Decimal.max(
          input.capAmount.minus(input.allocatedBefore),
          new Prisma.Decimal(0),
        );

  return Prisma.Decimal.min(
    calculated,
    remainingCap,
    input.grossAmount,
  ).toDecimalPlaces(2);
}

export function payoutOpportunitiesInLocalMonth(
  payoutCycle: PackagePayoutCycle,
  localMonth: string,
): number {
  if (payoutCycle === PackagePayoutCycle.MONTHLY) return 1;
  if (payoutCycle === PackagePayoutCycle.BIWEEKLY) return 2;
  // The client contract defines four weekly fee allocations per local month,
  // independently of months that happen to contain a fifth weekday.
  if (payoutCycle === PackagePayoutCycle.WEEKLY) return 4;

  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(localMonth);
  if (!match) throw new RangeError('Invalid local payout month');
  return new Date(Date.UTC(Number(match[1]), Number(match[2]), 0)).getUTCDate();
}

export type CanonicalServiceFee = {
  netAmount: Prisma.Decimal;
  taxAmount: Prisma.Decimal;
  grossAmount: Prisma.Decimal;
};

/**
 * Calculates the tax-inclusive service fee at the legal invoice-total boundary.
 * Net commission is capped first, then VAT is calculated once on that aggregate.
 * Every published amount is converted to minor units with commercial half-up
 * rounding; VAT must never be accumulated from rounded per-order tax amounts.
 */
export function calculateCanonicalServiceFee(input: {
  accruedNetAmount: Prisma.Decimal;
  availableAmount: Prisma.Decimal;
  taxRatePercentage: Prisma.Decimal;
}): CanonicalServiceFee {
  const toMinorUnits = (value: Prisma.Decimal) =>
    Prisma.Decimal.max(value, 0)
      .mul(100)
      .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP);
  const fromMinorUnits = (value: Prisma.Decimal) => value.div(100);
  const availableMinorUnits = toMinorUnits(input.availableAmount);
  const taxMultiplier = new Prisma.Decimal(1).plus(
    input.taxRatePercentage.div(100),
  );
  let netMinorUnits = Prisma.Decimal.min(
    toMinorUnits(input.accruedNetAmount),
    availableMinorUnits
      .div(taxMultiplier)
      .toDecimalPlaces(0, Prisma.Decimal.ROUND_DOWN),
  );

  const taxMinorUnitsFor = (net: Prisma.Decimal) =>
    net
      .mul(input.taxRatePercentage)
      .div(100)
      .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP);

  while (
    netMinorUnits
      .plus(taxMinorUnitsFor(netMinorUnits))
      .greaterThan(availableMinorUnits)
  ) {
    netMinorUnits = netMinorUnits.minus(1);
  }

  const taxMinorUnits = taxMinorUnitsFor(netMinorUnits);
  return {
    netAmount: fromMinorUnits(netMinorUnits),
    taxAmount: fromMinorUnits(taxMinorUnits),
    grossAmount: fromMinorUnits(netMinorUnits.plus(taxMinorUnits)),
  };
}

export function monthlyFeeInstallment(
  monthlyFee: Prisma.Decimal,
  payoutSequence: number,
  payoutOpportunities = 4,
): Prisma.Decimal {
  if (
    payoutOpportunities < 1 ||
    !Number.isInteger(payoutOpportunities) ||
    payoutSequence < 1 ||
    payoutSequence > payoutOpportunities
  ) {
    return new Prisma.Decimal(0);
  }

  const totalCents = monthlyFee
    .mul(100)
    .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP);
  const baseCents = totalCents.dividedToIntegerBy(payoutOpportunities);
  const remainderCents = totalCents.modulo(payoutOpportunities).toNumber();

  return baseCents.plus(payoutSequence <= remainderCents ? 1 : 0).div(100);
}

export function allocateMonthlyFee(input: {
  payoutSequence: number;
  payoutOpportunities?: number;
  allocatedBefore: Prisma.Decimal;
  availableAfterOtherDeductions: Prisma.Decimal;
  monthlyFee: Prisma.Decimal;
}): Prisma.Decimal {
  const outstanding = Prisma.Decimal.max(
    input.monthlyFee.minus(input.allocatedBefore),
    0,
  );
  const payoutOpportunities = input.payoutOpportunities ?? 4;
  const scheduledToDate = Array.from(
    { length: Math.min(input.payoutSequence, payoutOpportunities) },
    (_, index) =>
      monthlyFeeInstallment(input.monthlyFee, index + 1, payoutOpportunities),
  ).reduce((sum, amount) => sum.plus(amount), new Prisma.Decimal(0));
  const scheduled = Prisma.Decimal.min(
    Prisma.Decimal.max(scheduledToDate.minus(input.allocatedBefore), 0),
    outstanding,
  );

  return Prisma.Decimal.min(
    scheduled,
    Prisma.Decimal.max(input.availableAfterOtherDeductions, 0),
  ).toDecimalPlaces(2);
}
