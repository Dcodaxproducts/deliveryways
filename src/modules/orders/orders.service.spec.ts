import { BadRequestException, ForbiddenException } from '@nestjs/common';
import {
  CouponCampaignKind,
  CouponDealSelectionMode,
  OrderStatus,
  OrderType,
  PaymentFeePayer,
  PaymentMethod,
  PaymentStatus,
  Prisma,
} from '@prisma/client';
import {
  OrderTypeEnum,
  PaymentMethodEnum,
  UserRoleEnum,
} from '../../common/enums';
import { OrdersService } from './orders.service';

describe('OrdersService - quote menu loading', () => {
  it('loads all unique cart menu items in one database query', async () => {
    let receivedMenuItemIds: string[] = [];
    let receivedRestaurantId = '';
    const findMany = jest.fn(
      (args: {
        where: {
          id: { in: string[] };
          restaurantId: string;
        };
      }) => {
        receivedMenuItemIds = args.where.id.in;
        receivedRestaurantId = args.where.restaurantId;
        return Promise.resolve([{ id: 'menu-1' }, { id: 'menu-2' }]);
      },
    );
    const findFirst = jest.fn();
    const service = new OrdersService(
      { menuItem: { findMany, findFirst } } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const loadQuoteMenuItems = (
      service as unknown as {
        loadQuoteMenuItems: (
          menuItemIds: string[],
          restaurantId: string,
          branchId: string,
        ) => Promise<Map<string, { id: string }>>;
      }
    ).loadQuoteMenuItems.bind(service);

    const result = await loadQuoteMenuItems(
      ['menu-1', 'menu-2', 'menu-1'],
      'restaurant-1',
      'branch-1',
    );

    expect(findMany).toHaveBeenCalledTimes(1);
    expect(receivedMenuItemIds).toEqual(['menu-1', 'menu-2']);
    expect(receivedRestaurantId).toBe('restaurant-1');
    expect(findFirst).not.toHaveBeenCalled();
    expect([...result.keys()]).toEqual(['menu-1', 'menu-2']);
  });

  it('bounds configured-item pricing graph hydration to quoted menu items', async () => {
    let receivedQuery: { include: Record<string, unknown> } | undefined;
    const findMany = jest.fn((query: { include: Record<string, unknown> }) => {
      receivedQuery = query;
      return Promise.resolve([{ id: 'pizza-schinken' }]);
    });
    const service = new OrdersService(
      { menuItem: { findMany, findFirst: jest.fn() } } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const loadQuoteMenuItems = (
      service as unknown as {
        loadQuoteMenuItems: (
          menuItemIds: string[],
          restaurantId: string,
          branchId: string,
        ) => Promise<Map<string, { id: string }>>;
      }
    ).loadQuoteMenuItems.bind(service);

    await loadQuoteMenuItems(
      ['pizza-schinken', 'pizza-schinken'],
      'restaurant-1',
      'branch-1',
    );

    expect(findMany).toHaveBeenCalledTimes(1);
    if (!receivedQuery) {
      throw new Error('Expected quote menu query to be captured');
    }
    const expectedItemScope = {
      where: { menuItemId: { in: ['pizza-schinken'] } },
    };
    const expectedVariationScope = {
      where: {
        OR: [{ menuItemId: { in: ['pizza-schinken'] } }, { menuItemId: null }],
      },
    };

    const assertPricingRelationsAreScoped = (value: unknown): void => {
      if (!value || typeof value !== 'object') return;

      for (const [key, child] of Object.entries(value)) {
        if (key === 'itemPriceOverrides') {
          expect(child).toMatchObject(expectedItemScope);
        }
        const childRecord =
          child && typeof child === 'object'
            ? (child as Record<string, unknown>)
            : null;
        const childInclude = childRecord?.include;
        const isMenuItemVariationOverride =
          childInclude !== null &&
          typeof childInclude === 'object' &&
          'variation' in childInclude;
        if (key === 'variationPriceOverrides' && !isMenuItemVariationOverride) {
          expect(child).toMatchObject(expectedVariationScope);
        }
        assertPricingRelationsAreScoped(child);
      }
    };

    assertPricingRelationsAreScoped(receivedQuery.include);
  });
});

describe('OrdersService - delivery radius', () => {
  let service: OrdersService;

  beforeEach(() => {
    service = new OrdersService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
  });

  it('calculates 0 km for same point', () => {
    const distFn = (
      service as unknown as {
        calculateDistanceKm: (
          a: number,
          b: number,
          c: number,
          d: number,
        ) => number;
      }
    ).calculateDistanceKm;
    const distance = distFn.call(service, 31.5204, 74.3587, 31.5204, 74.3587);
    expect(distance).toBe(0);
  });

  it('requires only item-attached modifiers marked as required', () => {
    const assertModifierSelectionLimits = (
      service as unknown as {
        assertModifierSelectionLimits: (
          item: {
            id: string;
            name?: string;
            isRequired?: boolean;
            minSelect?: number;
            maxSelect?: number | null;
            modifierLinks: Array<never>;
            modifierPriceOverrides?: Array<{
              modifierId?: string;
              priceDelta: Prisma.Decimal;
              isRequired?: boolean;
              modifier: {
                id: string;
                name: string;
                priceDelta: Prisma.Decimal;
              };
            }>;
          },
          modifiers: Array<{ modifierId: string; quantity?: number }>,
        ) => void;
      }
    ).assertModifierSelectionLimits.bind(service);
    const menuItem = {
      id: 'menu-1',
      name: 'Basic Pizza Copy',
      modifierLinks: [],
      modifierPriceOverrides: [
        {
          modifierId: 'modifier-required',
          priceDelta: new Prisma.Decimal(100),
          isRequired: true,
          modifier: {
            id: 'modifier-required',
            name: 'Extra Cheese',
            priceDelta: new Prisma.Decimal(0),
          },
        },
        {
          modifierId: 'modifier-optional',
          priceDelta: new Prisma.Decimal(150),
          isRequired: false,
          modifier: {
            id: 'modifier-optional',
            name: 'Olives',
            priceDelta: new Prisma.Decimal(0),
          },
        },
      ],
    };

    expect(() => assertModifierSelectionLimits(menuItem, [])).toThrow(
      'Basic Pizza Copy requires modifier selection(s): Extra Cheese',
    );
    expect(() =>
      assertModifierSelectionLimits(menuItem, [
        { modifierId: 'modifier-required', quantity: 1 },
      ]),
    ).not.toThrow();
  });

  it('persists resolved deal names with deterministic legacy fallback', () => {
    const packOrderSelections = (
      service as unknown as {
        packOrderSelections: (
          modifiers?: Array<{
            modifierId: string;
            name: string;
            quantity: number;
            unitPrice: number;
          }>,
          sections?: Array<{
            slot: 'LEFT' | 'RIGHT';
            menuItemId: string;
            menuItemName: string;
            unitPrice: number;
          }>,
          dealId?: string,
          dealName?: string,
        ) => unknown;
      }
    ).packOrderSelections;

    expect(
      packOrderSelections(
        [
          {
            modifierId: 'modifier-cola',
            name: 'Large Cola',
            quantity: 1,
            unitPrice: 100,
          },
        ],
        undefined,
        'deal-1',
        'Family Feast',
      ),
    ).toEqual({
      dealId: 'deal-1',
      dealName: 'Family Feast',
      modifiers: [
        {
          modifierId: 'modifier-cola',
          name: 'Large Cola',
          quantity: 1,
          unitPrice: 100,
        },
      ],
    });
    expect(packOrderSelections([], undefined, 'legacy-deal')).toEqual({
      dealId: 'legacy-deal',
      dealName: 'Deal legacy-deal',
      modifiers: [],
    });
  });

  it('calculates correct distance between two Lahore points', () => {
    const distFn = (
      service as unknown as {
        calculateDistanceKm: (
          a: number,
          b: number,
          c: number,
          d: number,
        ) => number;
      }
    ).calculateDistanceKm;
    const distance = distFn.call(service, 31.5204, 74.3587, 31.5497, 74.3436);
    expect(distance).toBeGreaterThan(2);
    expect(distance).toBeLessThan(5);
  });

  it('calculates percentage service charge and tip in amount summary', () => {
    const resolveServiceCharge = (
      service as unknown as {
        resolveServiceCharge: (
          config: { isEnabled: boolean; type: 'PERCENTAGE'; value: number },
          subtotal: Prisma.Decimal,
        ) => {
          type: string | null;
          value: Prisma.Decimal | null;
          amount: Prisma.Decimal;
        };
      }
    ).resolveServiceCharge;
    const buildAmountSummary = (
      service as unknown as {
        buildAmountSummary: (amounts: {
          subtotal: Prisma.Decimal;
          taxAmount: Prisma.Decimal;
          deliveryFee: Prisma.Decimal;
          serviceChargeAmount?: Prisma.Decimal;
          tipAmount?: Prisma.Decimal;
          discountAmount: Prisma.Decimal;
          walletAppliedAmount?: Prisma.Decimal;
          loyaltyDiscountAmount?: Prisma.Decimal;
          payableAmount: Prisma.Decimal;
        }) => {
          serviceChargeAmount: number;
          tipAmount: number;
          totalAmount: number;
          payableAmount: number;
        };
      }
    ).buildAmountSummary;

    const serviceCharge = resolveServiceCharge.call(
      service,
      { isEnabled: true, type: 'PERCENTAGE', value: 10 },
      new Prisma.Decimal(1000),
    );
    const summary = buildAmountSummary.call(service, {
      subtotal: new Prisma.Decimal(1000),
      taxAmount: new Prisma.Decimal(50),
      deliveryFee: new Prisma.Decimal(100),
      serviceChargeAmount: serviceCharge.amount,
      tipAmount: new Prisma.Decimal(150),
      discountAmount: new Prisma.Decimal(100),
      walletAppliedAmount: new Prisma.Decimal(200),
      payableAmount: new Prisma.Decimal(1100),
    });

    expect(Number(serviceCharge.amount)).toBe(100);
    expect(summary.serviceChargeAmount).toBe(100);
    expect(summary.tipAmount).toBe(150);
    expect(summary.totalAmount).toBe(1300);
    expect(summary.payableAmount).toBe(1100);
  });

  it('charges online payment fees only when the customer is configured to pay', () => {
    const resolvePaymentProcessingFee = (
      service as unknown as {
        resolvePaymentProcessingFee: (
          config: {
            isEnabled: boolean;
            type: 'PERCENTAGE';
            value: number;
            payer: PaymentFeePayer;
          },
          feeBase: Prisma.Decimal,
          paymentMethod: PaymentMethodEnum,
        ) => {
          amount: Prisma.Decimal;
          customerAmount: Prisma.Decimal;
        };
      }
    ).resolvePaymentProcessingFee;

    const customerFee = resolvePaymentProcessingFee.call(
      service,
      {
        isEnabled: true,
        type: 'PERCENTAGE',
        value: 3,
        payer: PaymentFeePayer.CUSTOMER,
      },
      new Prisma.Decimal(1000),
      PaymentMethodEnum.STRIPE,
    );
    const restaurantFee = resolvePaymentProcessingFee.call(
      service,
      {
        isEnabled: true,
        type: 'PERCENTAGE',
        value: 3,
        payer: PaymentFeePayer.RESTAURANT,
      },
      new Prisma.Decimal(1000),
      PaymentMethodEnum.PAYPAL,
    );
    const cashFee = resolvePaymentProcessingFee.call(
      service,
      {
        isEnabled: true,
        type: 'PERCENTAGE',
        value: 3,
        payer: PaymentFeePayer.CUSTOMER,
      },
      new Prisma.Decimal(1000),
      PaymentMethodEnum.COD,
    );

    expect(Number(customerFee.amount)).toBe(30);
    expect(Number(customerFee.customerAmount)).toBe(30);
    expect(Number(restaurantFee.amount)).toBe(30);
    expect(Number(restaurantFee.customerAmount)).toBe(0);
    expect(Number(cashFee.amount)).toBe(0);
  });

  it('allows delivery only inside configured delivery hours', () => {
    const assertDeliveryOrderWithinHours = (
      service as unknown as {
        assertDeliveryOrderWithinHours: (
          settings: {
            deliveryHours: Array<{
              dayOfWeek: string;
              isClosed: boolean;
              openTime?: string | null;
              closeTime?: string | null;
              breakTimes?: Array<{ startTime: string; endTime: string }>;
            }>;
          },
          orderType: OrderTypeEnum,
          orderTime: string,
        ) => void;
      }
    ).assertDeliveryOrderWithinHours;
    const settings = {
      deliveryHours: [
        {
          dayOfWeek: 'TUESDAY',
          isClosed: false,
          openTime: '12:00',
          closeTime: '22:00',
          breakTimes: [{ startTime: '15:00', endTime: '16:00' }],
        },
      ],
    };

    expect(() =>
      assertDeliveryOrderWithinHours.call(
        service,
        settings,
        OrderTypeEnum.DELIVERY,
        '2026-06-09T07:30:00.000Z',
      ),
    ).not.toThrow();
    expect(() =>
      assertDeliveryOrderWithinHours.call(
        service,
        settings,
        OrderTypeEnum.DELIVERY,
        '2026-06-09T04:30:00.000Z',
      ),
    ).toThrow('Delivery is not available at requested order time');
    expect(() =>
      assertDeliveryOrderWithinHours.call(
        service,
        settings,
        OrderTypeEnum.DELIVERY,
        '2026-06-09T10:30:00.000Z',
      ),
    ).toThrow('Delivery is not available at requested order time');
  });

  it('validates normal delivery orders against current branch hours', () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-06-09T07:30:00.000Z'));
    const assertDeliveryOrderWithinHours = (
      service as unknown as {
        assertDeliveryOrderWithinHours: (
          settings: {
            deliveryHours: Array<{
              dayOfWeek: string;
              isClosed: boolean;
              openTime?: string | null;
              closeTime?: string | null;
            }>;
          },
          orderType: OrderTypeEnum,
          orderTime: string | null,
        ) => void;
      }
    ).assertDeliveryOrderWithinHours;
    const settings = {
      deliveryHours: [
        {
          dayOfWeek: 'TUESDAY',
          isClosed: false,
          openTime: '12:00',
          closeTime: '22:00',
        },
      ],
    };

    expect(() =>
      assertDeliveryOrderWithinHours.call(
        service,
        settings,
        OrderTypeEnum.DELIVERY,
        null,
      ),
    ).not.toThrow();
    jest.useRealTimers();
  });

  it('keeps branch opening hours authoritative before restaurant delivery fallback', () => {
    const readBranchSettings = (
      service as unknown as {
        readBranchSettings: (
          branchSettings: unknown,
          restaurantSettings?: unknown,
        ) => {
          openingHours: Array<{
            dayOfWeek: string;
            isClosed: boolean;
            openTime?: string | null;
            closeTime?: string | null;
          }>;
          deliveryHours: Array<{
            dayOfWeek: string;
            isClosed: boolean;
            openTime?: string | null;
            closeTime?: string | null;
          }>;
        };
      }
    ).readBranchSettings;
    const settings = readBranchSettings.call(
      service,
      {
        openingHours: [
          {
            dayOfWeek: 'TUESDAY',
            isClosed: false,
            openTime: '09:00',
            closeTime: '18:00',
          },
        ],
        deliveryHours: [],
      },
      {
        deliveryHours: [
          {
            dayOfWeek: 'TUESDAY',
            isClosed: false,
            openTime: '20:00',
            closeTime: '23:00',
          },
        ],
      },
    );

    expect(settings.deliveryHours).toEqual([]);
    expect(settings.openingHours).toEqual([
      {
        dayOfWeek: 'TUESDAY',
        isClosed: false,
        openTime: '09:00',
        closeTime: '18:00',
      },
    ]);
  });

  it('falls back to restaurant schedule hours when branch hours only contain closed rows', () => {
    const readBranchSettings = (
      service as unknown as {
        readBranchSettings: (
          branchSettings: unknown,
          restaurantSettings?: unknown,
        ) => {
          openingHours: Array<{
            dayOfWeek: string;
            isClosed: boolean;
            openTime?: string | null;
            closeTime?: string | null;
          }>;
          deliveryHours: Array<{
            dayOfWeek: string;
            isClosed: boolean;
            openTime?: string | null;
            closeTime?: string | null;
          }>;
        };
      }
    ).readBranchSettings;
    const assertDeliveryOrderWithinHours = (
      service as unknown as {
        assertDeliveryOrderWithinHours: (
          settings: {
            openingHours: Array<{
              dayOfWeek: string;
              isClosed: boolean;
              openTime?: string | null;
              closeTime?: string | null;
            }>;
            deliveryHours: Array<{
              dayOfWeek: string;
              isClosed: boolean;
              openTime?: string | null;
              closeTime?: string | null;
            }>;
          },
          orderType: OrderTypeEnum,
          orderTime: string,
        ) => void;
      }
    ).assertDeliveryOrderWithinHours;

    const settings = readBranchSettings.call(
      service,
      {
        openingHours: [
          {
            dayOfWeek: 'TUESDAY',
            isClosed: true,
            openTime: null,
            closeTime: null,
          },
        ],
        deliveryHours: [],
      },
      {
        openingHours: [
          {
            dayOfWeek: 'TUESDAY',
            isClosed: false,
            openTime: '09:00',
            closeTime: '12:00',
          },
        ],
      },
    );

    expect(settings.openingHours).toEqual([
      {
        dayOfWeek: 'TUESDAY',
        isClosed: false,
        openTime: '09:00',
        closeTime: '12:00',
      },
    ]);
    expect(() =>
      assertDeliveryOrderWithinHours.call(
        service,
        settings,
        OrderTypeEnum.DELIVERY,
        '2026-06-09T04:41:00.000Z',
      ),
    ).not.toThrow();
  });

  it('falls back to restaurant schedule hours when branch hours are not configured', () => {
    const readBranchSettings = (
      service as unknown as {
        readBranchSettings: (
          branchSettings: unknown,
          restaurantSettings?: unknown,
        ) => {
          openingHours: Array<{
            dayOfWeek: string;
            isClosed: boolean;
            openTime?: string | null;
            closeTime?: string | null;
          }>;
          deliveryHours: Array<{
            dayOfWeek: string;
            isClosed: boolean;
            openTime?: string | null;
            closeTime?: string | null;
          }>;
        };
      }
    ).readBranchSettings;
    const assertDeliveryOrderWithinHours = (
      service as unknown as {
        assertDeliveryOrderWithinHours: (
          settings: {
            openingHours: Array<{
              dayOfWeek: string;
              isClosed: boolean;
              openTime?: string | null;
              closeTime?: string | null;
            }>;
            deliveryHours: Array<{
              dayOfWeek: string;
              isClosed: boolean;
              openTime?: string | null;
              closeTime?: string | null;
            }>;
          },
          orderType: OrderTypeEnum,
          orderTime: string,
        ) => void;
      }
    ).assertDeliveryOrderWithinHours;

    const settings = readBranchSettings.call(
      service,
      { openingHours: [], deliveryHours: [] },
      {
        openingHours: [
          {
            dayOfWeek: 'TUESDAY',
            isClosed: false,
            openTime: '09:00',
            closeTime: '18:00',
          },
        ],
      },
    );

    expect(settings.openingHours).toEqual([
      {
        dayOfWeek: 'TUESDAY',
        isClosed: false,
        openTime: '09:00',
        closeTime: '18:00',
      },
    ]);
    expect(() =>
      assertDeliveryOrderWithinHours.call(
        service,
        settings,
        OrderTypeEnum.DELIVERY,
        '2026-06-09T07:30:00.000Z',
      ),
    ).not.toThrow();
  });

  it('allows future scheduled orders after a temporary branch closure ends', () => {
    const assertBranchAcceptingOrders = (
      service as unknown as {
        assertBranchAcceptingOrders: (
          settings: unknown,
          orderTime: string | null,
        ) => void;
      }
    ).assertBranchAcceptingOrders;
    const closedUntil = new Date(Date.now() + 20 * 60 * 1000);
    const afterClosure = new Date(closedUntil.getTime() + 10 * 60 * 1000);
    const duringClosure = new Date(closedUntil.getTime() - 5 * 60 * 1000);
    const settings = {
      temporaryClosure: {
        isClosed: true,
        reason: 'maintenance',
        closedUntil: closedUntil.toISOString(),
        message: 'Branch temporarily closed',
      },
      holidayOpeningHours: [],
    };

    expect(() =>
      assertBranchAcceptingOrders.call(service, settings, null),
    ).toThrow('Branch temporarily closed');
    expect(() =>
      assertBranchAcceptingOrders.call(
        service,
        settings,
        duringClosure.toISOString(),
      ),
    ).toThrow('Branch temporarily closed');
    expect(() =>
      assertBranchAcceptingOrders.call(
        service,
        settings,
        afterClosure.toISOString(),
      ),
    ).not.toThrow();
  });

  it('treats timezone-less scheduled order time as local branch wall time', () => {
    const assertDeliveryOrderWithinHours = (
      service as unknown as {
        assertDeliveryOrderWithinHours: (
          settings: {
            openingHours: Array<{
              dayOfWeek: string;
              isClosed: boolean;
              openTime?: string | null;
              closeTime?: string | null;
            }>;
            deliveryHours: Array<{
              dayOfWeek: string;
              isClosed: boolean;
              openTime?: string | null;
              closeTime?: string | null;
            }>;
            holidayOpeningHours: unknown[];
          },
          orderType: OrderTypeEnum,
          orderTime: string,
          timezone: string,
        ) => void;
      }
    ).assertDeliveryOrderWithinHours;
    const settings = {
      holidayOpeningHours: [],
      openingHours: [
        {
          dayOfWeek: 'TUESDAY',
          isClosed: false,
          openTime: '16:00',
          closeTime: '18:00',
        },
      ],
      deliveryHours: [],
    };

    expect(() =>
      assertDeliveryOrderWithinHours.call(
        service,
        settings,
        OrderTypeEnum.DELIVERY,
        '2026-06-30T16:15:00',
        'Asia/Karachi',
      ),
    ).not.toThrow();
  });

  it('validates scheduled order times in the configured schedule timezone', () => {
    const assertDeliveryOrderWithinHours = (
      service as unknown as {
        assertDeliveryOrderWithinHours: (
          settings: {
            openingHours: Array<{
              dayOfWeek: string;
              isClosed: boolean;
              openTime?: string | null;
              closeTime?: string | null;
            }>;
            deliveryHours: Array<{
              dayOfWeek: string;
              isClosed: boolean;
              openTime?: string | null;
              closeTime?: string | null;
            }>;
            holidayOpeningHours: unknown[];
          },
          orderType: OrderTypeEnum,
          orderTime: string,
          timezone: string,
        ) => void;
      }
    ).assertDeliveryOrderWithinHours;
    const settings = {
      holidayOpeningHours: [],
      openingHours: [
        {
          dayOfWeek: 'TUESDAY',
          isClosed: false,
          openTime: '16:00',
          closeTime: '18:00',
        },
      ],
      deliveryHours: [],
    };

    expect(() =>
      assertDeliveryOrderWithinHours.call(
        service,
        settings,
        OrderTypeEnum.DELIVERY,
        '2026-06-30T14:15:00.000Z',
        'Europe/Berlin',
      ),
    ).not.toThrow();
    expect(() =>
      assertDeliveryOrderWithinHours.call(
        service,
        settings,
        OrderTypeEnum.DELIVERY,
        '2026-06-30T14:15:00.000Z',
        'Asia/Karachi',
      ),
    ).toThrow('Delivery is not available at requested order time');
  });

  it('falls back to opening hours when delivery hours are not configured', () => {
    const assertDeliveryOrderWithinHours = (
      service as unknown as {
        assertDeliveryOrderWithinHours: (
          settings: {
            openingHours: Array<{
              dayOfWeek: string;
              isClosed: boolean;
              openTime?: string | null;
              closeTime?: string | null;
            }>;
            deliveryHours: Array<never>;
          },
          orderType: OrderTypeEnum,
          orderTime: string,
        ) => void;
      }
    ).assertDeliveryOrderWithinHours;
    const settings = {
      openingHours: [
        {
          dayOfWeek: 'TUESDAY',
          isClosed: false,
          openTime: '09:00',
          closeTime: '18:00',
        },
      ],
      deliveryHours: [],
    };

    expect(() =>
      assertDeliveryOrderWithinHours.call(
        service,
        settings,
        OrderTypeEnum.DELIVERY,
        '2026-06-09T07:30:00.000Z',
      ),
    ).not.toThrow();
    expect(() =>
      assertDeliveryOrderWithinHours.call(
        service,
        settings,
        OrderTypeEnum.DELIVERY,
        '2026-06-09T14:30:00.000Z',
      ),
    ).toThrow('Delivery is not available at requested order time');
  });

  it('uses date-specific holiday opening hours for scheduled delivery', () => {
    const assertDeliveryOrderWithinHours = (
      service as unknown as {
        assertDeliveryOrderWithinHours: (
          settings: {
            holidayOpeningHours: Array<{
              date: string;
              isClosed: boolean;
              openTime?: string | null;
              closeTime?: string | null;
            }>;
            openingHours: Array<{
              dayOfWeek: string;
              isClosed: boolean;
              openTime?: string | null;
              closeTime?: string | null;
            }>;
            deliveryHours: Array<{
              dayOfWeek: string;
              isClosed: boolean;
              openTime?: string | null;
              closeTime?: string | null;
            }>;
          },
          orderType: OrderTypeEnum,
          orderTime: string,
        ) => void;
      }
    ).assertDeliveryOrderWithinHours;
    const settings = {
      holidayOpeningHours: [
        {
          date: '2026-06-09',
          isClosed: false,
          openTime: '18:00',
          closeTime: '20:00',
        },
      ],
      openingHours: [
        {
          dayOfWeek: 'TUESDAY',
          isClosed: false,
          openTime: '09:00',
          closeTime: '22:00',
        },
      ],
      deliveryHours: [
        {
          dayOfWeek: 'TUESDAY',
          isClosed: false,
          openTime: '12:00',
          closeTime: '22:00',
        },
      ],
    };

    expect(() =>
      assertDeliveryOrderWithinHours.call(
        service,
        settings,
        OrderTypeEnum.DELIVERY,
        '2026-06-09T13:30:00.000Z',
      ),
    ).not.toThrow();
    expect(() =>
      assertDeliveryOrderWithinHours.call(
        service,
        settings,
        OrderTypeEnum.DELIVERY,
        '2026-06-09T07:30:00.000Z',
      ),
    ).toThrow('Delivery is not available at requested order time');
  });

  it('uses date-specific holiday opening hours for scheduled pickup', () => {
    const assertDeliveryOrderWithinHours = (
      service as unknown as {
        assertDeliveryOrderWithinHours: (
          settings: {
            holidayOpeningHours: Array<{
              date: string;
              isClosed: boolean;
              openTime?: string | null;
              closeTime?: string | null;
            }>;
            openingHours: Array<{
              dayOfWeek: string;
              isClosed: boolean;
              openTime?: string | null;
              closeTime?: string | null;
            }>;
            deliveryHours: Array<never>;
          },
          orderType: OrderTypeEnum,
          orderTime: string,
        ) => void;
      }
    ).assertDeliveryOrderWithinHours;
    const settings = {
      holidayOpeningHours: [
        {
          date: '2026-06-09',
          isClosed: false,
          openTime: '20:00',
          closeTime: '22:00',
        },
      ],
      openingHours: [
        {
          dayOfWeek: 'TUESDAY',
          isClosed: false,
          openTime: '09:00',
          closeTime: '18:00',
        },
      ],
      deliveryHours: [],
    };

    expect(() =>
      assertDeliveryOrderWithinHours.call(
        service,
        settings,
        OrderTypeEnum.TAKEAWAY,
        '2026-06-09T15:30:00.000Z',
      ),
    ).not.toThrow();
    expect(() =>
      assertDeliveryOrderWithinHours.call(
        service,
        settings,
        OrderTypeEnum.TAKEAWAY,
        '2026-06-09T07:30:00.000Z',
      ),
    ).toThrow('Pickup is not available at requested order time');
  });

  it('blocks scheduled orders on date-specific closed days', () => {
    const assertDeliveryOrderWithinHours = (
      service as unknown as {
        assertDeliveryOrderWithinHours: (
          settings: {
            holidayOpeningHours: Array<{
              date: string;
              isClosed: boolean;
              openTime?: string | null;
              closeTime?: string | null;
            }>;
            openingHours: Array<{
              dayOfWeek: string;
              isClosed: boolean;
              openTime?: string | null;
              closeTime?: string | null;
            }>;
            deliveryHours: Array<never>;
          },
          orderType: OrderTypeEnum,
          orderTime: string,
        ) => void;
      }
    ).assertDeliveryOrderWithinHours;

    expect(() =>
      assertDeliveryOrderWithinHours.call(
        service,
        {
          holidayOpeningHours: [
            {
              date: '2026-06-09',
              isClosed: true,
              openTime: null,
              closeTime: null,
            },
          ],
          openingHours: [
            {
              dayOfWeek: 'TUESDAY',
              isClosed: false,
              openTime: '09:00',
              closeTime: '22:00',
            },
          ],
          deliveryHours: [],
        },
        OrderTypeEnum.DELIVERY,
        '2026-06-09T13:30:00.000Z',
      ),
    ).toThrow('Delivery is not available at requested order time');
  });

  it('does not apply delivery hours to pickup orders', () => {
    const assertDeliveryOrderWithinHours = (
      service as unknown as {
        assertDeliveryOrderWithinHours: (
          settings: { deliveryHours: Array<{ dayOfWeek: string }> },
          orderType: OrderTypeEnum,
          orderTime: string,
        ) => void;
      }
    ).assertDeliveryOrderWithinHours;

    expect(() =>
      assertDeliveryOrderWithinHours.call(
        service,
        { deliveryHours: [{ dayOfWeek: 'TUESDAY' }] },
        OrderTypeEnum.TAKEAWAY,
        '2026-06-09T04:30:00.000Z',
      ),
    ).not.toThrow();
  });

  it('detects whether a point is inside a delivery zone polygon', () => {
    const zoneFn = (
      service as unknown as {
        isPointInPolygon: (
          lat: number,
          lng: number,
          polygon: Array<{ lat: number; lng: number }>,
        ) => boolean;
      }
    ).isPointInPolygon;

    expect(
      zoneFn.call(service, 31.52, 74.35, [
        { lat: 31.5, lng: 74.3 },
        { lat: 31.6, lng: 74.3 },
        { lat: 31.6, lng: 74.4 },
        { lat: 31.5, lng: 74.4 },
      ]),
    ).toBe(true);

    expect(
      zoneFn.call(service, 31.7, 74.5, [
        { lat: 31.5, lng: 74.3 },
        { lat: 31.6, lng: 74.3 },
        { lat: 31.6, lng: 74.4 },
        { lat: 31.5, lng: 74.4 },
      ]),
    ).toBe(false);
  });
});

describe('OrdersService - realtime admin order scope', () => {
  it('validates a business admin restaurant against their tenant', async () => {
    const findFirst = jest.fn().mockResolvedValue({ id: 'restaurant-1' });
    const service = new OrdersService(
      { restaurant: { findFirst } } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(
      service.resolveRealtimeAdminOrderScope(
        {
          uid: 'owner-1',
          tid: 'tenant-1',
          role: UserRoleEnum.BUSINESS_ADMIN,
        },
        'restaurant-1',
      ),
    ).resolves.toEqual({ restaurantId: 'restaurant-1' });
    expect(findFirst).toHaveBeenCalledWith({
      where: {
        id: 'restaurant-1',
        tenantId: 'tenant-1',
        deletedAt: null,
      },
      select: { id: true },
    });
  });

  it('rejects a business admin restaurant outside their tenant', async () => {
    const service = new OrdersService(
      {
        restaurant: { findFirst: jest.fn().mockResolvedValue(null) },
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(
      service.resolveRealtimeAdminOrderScope(
        {
          uid: 'owner-1',
          tid: 'tenant-1',
          role: UserRoleEnum.BUSINESS_ADMIN,
        },
        'restaurant-2',
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects a branch admin requesting another branch', async () => {
    const service = new OrdersService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(
      service.resolveRealtimeAdminOrderScope(
        {
          uid: 'branch-admin-1',
          rid: 'restaurant-1',
          bid: 'branch-1',
          role: UserRoleEnum.BRANCH_ADMIN,
        },
        'restaurant-1',
        'branch-2',
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('validates a staff restaurant subscription against assigned access', async () => {
    const service = new OrdersService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(
      service.resolveRealtimeAdminOrderScope(
        {
          uid: 'staff-1',
          role: UserRoleEnum.STAFF,
          actorType: 'STAFF',
          restaurantAccess: {
            restaurantIds: ['restaurant-1'],
            branchIds: [],
          },
        } as never,
        'restaurant-1',
      ),
    ).resolves.toEqual({ restaurantId: 'restaurant-1' });
  });
});

describe('OrdersService - delivery pricing modes', () => {
  const createZonePricingService = (input: {
    basePrice: number;
    branchMinOrderAmount?: number;
    zone?: {
      deliveryFee: number;
      minOrderAmount?: number;
      freeDeliveryThreshold?: number;
    };
  }) =>
    new OrdersService(
      {
        branch: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'branch-1',
            tenantId: 'tenant-1',
            restaurantId: 'restaurant-1',
            settings: {
              allowedOrderTypes: ['DELIVERY', 'TAKEAWAY'],
              allowedPaymentMethods: ['COD'],
              deliveryConfig: {
                mode: 'ZONE',
                radiusKm: 5,
                minOrderAmount: input.branchMinOrderAmount ?? 0,
                deliveryFee: 100,
                isFreeDelivery: false,
                freeDeliveryThreshold: 0,
                zones: [
                  {
                    name: 'Central',
                    deliveryFee: input.zone?.deliveryFee ?? 250,
                    minOrderAmount: input.zone?.minOrderAmount,
                    freeDeliveryThreshold: input.zone?.freeDeliveryThreshold,
                    polygon: [
                      { lat: 31.5, lng: 74.3 },
                      { lat: 31.6, lng: 74.3 },
                      { lat: 31.6, lng: 74.4 },
                      { lat: 31.5, lng: 74.4 },
                    ],
                  },
                ],
                postalCodeRules: [],
              },
              taxation: { taxPercentage: 0 },
            },
          }),
        },
        menuItem: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'menu-1',
            name: 'Burger',
            restaurantId: 'restaurant-1',
            basePrice: new Prisma.Decimal(input.basePrice),
            depositAmount: new Prisma.Decimal(0),
            category: { id: 'cat-1', variations: [], modifierLinks: [] },
            modifierLinks: [],
            branchOverrides: [],
          }),
        },
        address: {
          findFirst: jest
            .fn()
            .mockResolvedValueOnce({
              id: 'address-1',
              lat: new Prisma.Decimal('31.5204'),
              lng: new Prisma.Decimal('74.3587'),
              postalCode: null,
            })
            .mockResolvedValueOnce({
              lat: new Prisma.Decimal('31.5000'),
              lng: new Prisma.Decimal('74.3500'),
            }),
        },
        user: { findFirst: jest.fn() },
      } as never,
      {} as never,
      {
        validateForCheckout: jest.fn(),
        findBestAutoApplyPromotion: jest.fn().mockResolvedValue(null),
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        calculateQuoteBenefits: jest.fn().mockResolvedValue({
          walletAppliedAmount: new Prisma.Decimal(0),
          loyaltyDiscountAmount: new Prisma.Decimal(0),
          loyaltyPointsRedeemed: 0,
          totalAmount: new Prisma.Decimal(input.basePrice),
        }),
      } as never,
    );

  const zoneQuoteInput = {
    branchId: 'branch-1',
    orderType: OrderTypeEnum.DELIVERY,
    deliveryAddressId: 'address-1',
    items: [{ menuItemId: 'menu-1', quantity: 1 }],
    orderTime: '2026-03-24T19:30:00.000Z',
  };

  const customerUser = {
    uid: 'customer-1',
    tid: 'tenant-1',
    rid: 'restaurant-1',
    role: UserRoleEnum.CUSTOMER,
  };

  it('uses zone-based delivery fee when address falls inside a configured zone', async () => {
    const service = new OrdersService(
      {
        branch: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'branch-1',
            tenantId: 'tenant-1',
            restaurantId: 'restaurant-1',
            settings: {
              allowedOrderTypes: ['DELIVERY'],
              allowedPaymentMethods: ['COD'],
              deliveryConfig: {
                mode: 'ZONE',
                radiusKm: 5,
                minOrderAmount: 0,
                deliveryFee: 100,
                isFreeDelivery: false,
                freeDeliveryThreshold: 0,
                zones: [
                  {
                    name: 'Central',
                    deliveryFee: 250,
                    polygon: [
                      { lat: 31.5, lng: 74.3 },
                      { lat: 31.6, lng: 74.3 },
                      { lat: 31.6, lng: 74.4 },
                      { lat: 31.5, lng: 74.4 },
                    ],
                  },
                ],
                postalCodeRules: [],
              },
              taxation: { taxPercentage: 0 },
            },
          }),
        },
        menuItem: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'menu-1',
            name: 'Burger',
            restaurantId: 'restaurant-1',
            basePrice: new Prisma.Decimal(500),
            depositAmount: new Prisma.Decimal(0),
            category: { id: 'cat-1', variations: [], modifierLinks: [] },
            modifierLinks: [],
            branchOverrides: [],
          }),
        },
        address: {
          findFirst: jest
            .fn()
            .mockResolvedValueOnce({
              id: 'address-1',
              lat: new Prisma.Decimal('31.5204'),
              lng: new Prisma.Decimal('74.3587'),
              postalCode: null,
            })
            .mockResolvedValueOnce({
              lat: new Prisma.Decimal('31.5000'),
              lng: new Prisma.Decimal('74.3500'),
            }),
        },
        user: { findFirst: jest.fn() },
      } as never,
      {} as never,
      {
        validateForCheckout: jest.fn(),
        findBestAutoApplyPromotion: jest.fn().mockResolvedValue(null),
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        calculateQuoteBenefits: jest.fn().mockResolvedValue({
          walletAppliedAmount: new Prisma.Decimal(0),
          loyaltyDiscountAmount: new Prisma.Decimal(0),
          loyaltyPointsRedeemed: 0,
          totalAmount: new Prisma.Decimal(750),
        }),
      } as never,
    );

    const result = await service.quote(
      {
        uid: 'customer-1',
        tid: 'tenant-1',
        rid: 'restaurant-1',
        role: UserRoleEnum.CUSTOMER,
      },
      {
        branchId: 'branch-1',
        orderType: OrderTypeEnum.DELIVERY,
        deliveryAddressId: 'address-1',
        items: [{ menuItemId: 'menu-1', quantity: 1 }],
        orderTime: '2026-03-24T19:30:00.000Z',
      },
    );

    expect(result.data.deliveryFee).toBe(250);
  });

  it('uses zone-level free delivery threshold when subtotal qualifies', async () => {
    const service = createZonePricingService({
      basePrice: 2000,
      zone: { deliveryFee: 250, freeDeliveryThreshold: 1500 },
    });

    const result = await service.quote(customerUser, zoneQuoteInput);

    expect(result.data.deliveryFee).toBe(0);
  });

  it('allows delivery quotes below the zone minimum order amount', async () => {
    const service = createZonePricingService({
      basePrice: 600,
      branchMinOrderAmount: 0,
      zone: { deliveryFee: 250, minOrderAmount: 1000 },
    });

    const result = await service.quote(customerUser, zoneQuoteInput);

    expect(result.data.subtotal).toBe(600);
    expect(result.data.deliveryFee).toBe(250);
  });

  it('rejects delivery checkout below the zone minimum order amount', async () => {
    const service = createZonePricingService({
      basePrice: 600,
      branchMinOrderAmount: 0,
      zone: { deliveryFee: 250, minOrderAmount: 1000 },
    });

    await expect(
      service.create(customerUser, {
        ...zoneQuoteInput,
        paymentMethod: PaymentMethodEnum.COD,
      }),
    ).rejects.toThrow('Subtotal is below zone minimum order amount');
  });

  it('does not apply minimum order amount to pickup orders', async () => {
    const service = createZonePricingService({
      basePrice: 600,
      branchMinOrderAmount: 1000,
      zone: { deliveryFee: 250, minOrderAmount: 1200 },
    });

    const result = await service.quote(customerUser, {
      ...zoneQuoteInput,
      orderType: OrderTypeEnum.TAKEAWAY,
      deliveryAddressId: undefined,
    });

    expect(result.data.subtotal).toBe(600);
    expect(result.data.deliveryFee).toBe(0);
  });

  it('uses zone-band delivery fee when address falls inside a configured distance band', async () => {
    const service = new OrdersService(
      {
        branch: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'branch-1',
            tenantId: 'tenant-1',
            restaurantId: 'restaurant-1',
            settings: {
              allowedOrderTypes: ['DELIVERY'],
              allowedPaymentMethods: ['COD'],
              deliveryConfig: {
                mode: 'ZONE_BANDS',
                radiusKm: 5,
                minOrderAmount: 0,
                deliveryFee: 100,
                isFreeDelivery: false,
                freeDeliveryThreshold: 0,
                zones: [],
                zoneBands: [
                  { fromKm: 0, toKm: 2, deliveryFee: 120 },
                  { fromKm: 2, toKm: 5, deliveryFee: 220 },
                ],
                postalCodeRules: [],
              },
              taxation: { taxPercentage: 0 },
            },
          }),
        },
        menuItem: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'menu-1',
            name: 'Burger',
            restaurantId: 'restaurant-1',
            basePrice: new Prisma.Decimal(500),
            depositAmount: new Prisma.Decimal(0),
            category: { id: 'cat-1', variations: [], modifierLinks: [] },
            modifierLinks: [],
            branchOverrides: [],
          }),
        },
        address: {
          findFirst: jest
            .fn()
            .mockResolvedValueOnce({
              id: 'address-1',
              lat: new Prisma.Decimal('31.5204'),
              lng: new Prisma.Decimal('74.3587'),
              postalCode: null,
            })
            .mockResolvedValueOnce({
              lat: new Prisma.Decimal('31.5000'),
              lng: new Prisma.Decimal('74.3500'),
            }),
        },
        user: { findFirst: jest.fn() },
      } as never,
      {} as never,
      {
        validateForCheckout: jest.fn(),
        findBestAutoApplyPromotion: jest.fn().mockResolvedValue(null),
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        calculateQuoteBenefits: jest.fn().mockResolvedValue({
          walletAppliedAmount: new Prisma.Decimal(0),
          loyaltyDiscountAmount: new Prisma.Decimal(0),
          loyaltyPointsRedeemed: 0,
          totalAmount: new Prisma.Decimal(720),
        }),
      } as never,
    );

    const result = await service.quote(customerUser, zoneQuoteInput);

    expect(result.data.deliveryFee).toBe(220);
  });

  it('uses zone-band free delivery threshold when subtotal qualifies', async () => {
    const service = new OrdersService(
      {
        branch: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'branch-1',
            tenantId: 'tenant-1',
            restaurantId: 'restaurant-1',
            settings: {
              allowedOrderTypes: ['DELIVERY'],
              allowedPaymentMethods: ['COD'],
              deliveryConfig: {
                mode: 'ZONE_BANDS',
                radiusKm: 5,
                minOrderAmount: 0,
                deliveryFee: 100,
                isFreeDelivery: false,
                freeDeliveryThreshold: 0,
                zones: [],
                zoneBands: [
                  {
                    fromKm: 0,
                    toKm: 5,
                    deliveryFee: 220,
                    freeDeliveryThreshold: 1500,
                  },
                ],
                postalCodeRules: [],
              },
              taxation: { taxPercentage: 0 },
            },
          }),
        },
        menuItem: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'menu-1',
            name: 'Burger',
            restaurantId: 'restaurant-1',
            basePrice: new Prisma.Decimal(2000),
            depositAmount: new Prisma.Decimal(0),
            category: { id: 'cat-1', variations: [], modifierLinks: [] },
            modifierLinks: [],
            branchOverrides: [],
          }),
        },
        address: {
          findFirst: jest
            .fn()
            .mockResolvedValueOnce({
              id: 'address-1',
              lat: new Prisma.Decimal('31.5204'),
              lng: new Prisma.Decimal('74.3587'),
              postalCode: null,
            })
            .mockResolvedValueOnce({
              lat: new Prisma.Decimal('31.5000'),
              lng: new Prisma.Decimal('74.3500'),
            }),
        },
        user: { findFirst: jest.fn() },
      } as never,
      {} as never,
      {
        validateForCheckout: jest.fn(),
        findBestAutoApplyPromotion: jest.fn().mockResolvedValue(null),
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        calculateQuoteBenefits: jest.fn().mockResolvedValue({
          walletAppliedAmount: new Prisma.Decimal(0),
          loyaltyDiscountAmount: new Prisma.Decimal(0),
          loyaltyPointsRedeemed: 0,
          totalAmount: new Prisma.Decimal(2000),
        }),
      } as never,
    );

    const result = await service.quote(customerUser, zoneQuoteInput);

    expect(result.data.deliveryFee).toBe(0);
  });

  it('rejects delivery address outside configured zone bands', async () => {
    const service = new OrdersService(
      {
        branch: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'branch-1',
            tenantId: 'tenant-1',
            restaurantId: 'restaurant-1',
            settings: {
              allowedOrderTypes: ['DELIVERY'],
              allowedPaymentMethods: ['COD'],
              deliveryConfig: {
                mode: 'ZONE_BANDS',
                radiusKm: 5,
                minOrderAmount: 0,
                deliveryFee: 100,
                isFreeDelivery: false,
                freeDeliveryThreshold: 0,
                zones: [],
                zoneBands: [{ fromKm: 0, toKm: 1, deliveryFee: 120 }],
                postalCodeRules: [],
              },
              taxation: { taxPercentage: 0 },
            },
          }),
        },
        menuItem: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'menu-1',
            name: 'Burger',
            restaurantId: 'restaurant-1',
            basePrice: new Prisma.Decimal(500),
            depositAmount: new Prisma.Decimal(0),
            category: { id: 'cat-1', variations: [], modifierLinks: [] },
            modifierLinks: [],
            branchOverrides: [],
          }),
        },
        address: {
          findFirst: jest
            .fn()
            .mockResolvedValueOnce({
              id: 'address-1',
              lat: new Prisma.Decimal('31.5204'),
              lng: new Prisma.Decimal('74.3587'),
              postalCode: null,
            })
            .mockResolvedValueOnce({
              lat: new Prisma.Decimal('31.5000'),
              lng: new Prisma.Decimal('74.3500'),
            }),
        },
        user: { findFirst: jest.fn() },
      } as never,
      {} as never,
      {
        validateForCheckout: jest.fn(),
        findBestAutoApplyPromotion: jest.fn().mockResolvedValue(null),
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        calculateQuoteBenefits: jest.fn().mockResolvedValue({
          walletAppliedAmount: new Prisma.Decimal(0),
          loyaltyDiscountAmount: new Prisma.Decimal(0),
          loyaltyPointsRedeemed: 0,
          totalAmount: new Prisma.Decimal(620),
        }),
      } as never,
    );

    await expect(service.quote(customerUser, zoneQuoteInput)).rejects.toThrow(
      'Delivery address is outside branch delivery zone bands',
    );
  });

  it('uses postal-code delivery fee when branch pricing mode is postal code', async () => {
    const service = new OrdersService(
      {
        branch: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'branch-1',
            tenantId: 'tenant-1',
            restaurantId: 'restaurant-1',
            settings: {
              allowedOrderTypes: ['DELIVERY'],
              allowedPaymentMethods: ['COD'],
              deliveryConfig: {
                mode: 'POSTAL_CODE',
                radiusKm: 5,
                minOrderAmount: 0,
                deliveryFee: 100,
                isFreeDelivery: false,
                freeDeliveryThreshold: 0,
                zones: [],
                postalCodeRules: [{ postalCode: '54000', deliveryFee: 300 }],
              },
              taxation: { taxPercentage: 0 },
            },
          }),
        },
        menuItem: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'menu-1',
            name: 'Burger',
            restaurantId: 'restaurant-1',
            basePrice: new Prisma.Decimal(500),
            depositAmount: new Prisma.Decimal(0),
            category: { id: 'cat-1', variations: [], modifierLinks: [] },
            modifierLinks: [],
            branchOverrides: [],
          }),
        },
        address: {
          findFirst: jest.fn().mockResolvedValueOnce({
            id: 'address-1',
            lat: new Prisma.Decimal('31.5204'),
            lng: new Prisma.Decimal('74.3587'),
            postalCode: '54000',
          }),
        },
        user: { findFirst: jest.fn() },
      } as never,
      {} as never,
      {
        validateForCheckout: jest.fn(),
        findBestAutoApplyPromotion: jest.fn().mockResolvedValue(null),
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        calculateQuoteBenefits: jest.fn().mockResolvedValue({
          walletAppliedAmount: new Prisma.Decimal(0),
          loyaltyDiscountAmount: new Prisma.Decimal(0),
          loyaltyPointsRedeemed: 0,
          totalAmount: new Prisma.Decimal(800),
        }),
      } as never,
    );

    const result = await service.quote(
      {
        uid: 'customer-1',
        tid: 'tenant-1',
        rid: 'restaurant-1',
        role: UserRoleEnum.CUSTOMER,
      },
      {
        branchId: 'branch-1',
        orderType: OrderTypeEnum.DELIVERY,
        deliveryAddressId: 'address-1',
        items: [{ menuItemId: 'menu-1', quantity: 1 }],
        orderTime: '2026-03-24T19:30:00.000Z',
      },
    );

    expect(result.data.deliveryFee).toBe(300);
  });

  it('applies postal-code minimum order and free delivery thresholds', async () => {
    const service = new OrdersService(
      {
        branch: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'branch-1',
            tenantId: 'tenant-1',
            restaurantId: 'restaurant-1',
            settings: {
              allowedOrderTypes: ['DELIVERY'],
              allowedPaymentMethods: ['COD'],
              deliveryConfig: {
                mode: 'POSTAL_CODE',
                radiusKm: 5,
                minOrderAmount: 0,
                deliveryFee: 100,
                isFreeDelivery: false,
                freeDeliveryThreshold: 0,
                zones: [],
                postalCodeRules: [
                  {
                    postalCode: '54000',
                    deliveryFee: 300,
                    minOrderAmount: 400,
                    freeDeliveryThreshold: 500,
                  },
                ],
              },
              taxation: { taxPercentage: 0 },
            },
          }),
        },
        menuItem: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'menu-1',
            name: 'Burger',
            restaurantId: 'restaurant-1',
            basePrice: new Prisma.Decimal(500),
            depositAmount: new Prisma.Decimal(0),
            category: { id: 'cat-1', variations: [], modifierLinks: [] },
            modifierLinks: [],
            branchOverrides: [],
          }),
        },
        address: {
          findFirst: jest.fn().mockResolvedValueOnce({
            id: 'address-1',
            lat: new Prisma.Decimal('31.5204'),
            lng: new Prisma.Decimal('74.3587'),
            postalCode: '54000',
          }),
        },
        user: { findFirst: jest.fn() },
      } as never,
      {} as never,
      {
        validateForCheckout: jest.fn(),
        findBestAutoApplyPromotion: jest.fn().mockResolvedValue(null),
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        calculateQuoteBenefits: jest.fn().mockResolvedValue({
          walletAppliedAmount: new Prisma.Decimal(0),
          loyaltyDiscountAmount: new Prisma.Decimal(0),
          loyaltyPointsRedeemed: 0,
          totalAmount: new Prisma.Decimal(500),
        }),
      } as never,
    );

    const result = await service.quote(
      {
        uid: 'customer-1',
        tid: 'tenant-1',
        rid: 'restaurant-1',
        role: UserRoleEnum.CUSTOMER,
      },
      {
        branchId: 'branch-1',
        orderType: OrderTypeEnum.DELIVERY,
        deliveryAddressId: 'address-1',
        items: [{ menuItemId: 'menu-1', quantity: 1 }],
        orderTime: '2026-03-24T19:30:00.000Z',
      },
    );

    expect(result.data.deliveryFee).toBe(0);
  });
});

describe('OrdersService - status transitions', () => {
  let service: OrdersService;

  beforeEach(() => {
    service = new OrdersService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
  });

  const checkTransition = (
    orderType: string,
    current: string,
    next: string,
  ): boolean => {
    const fn = (
      service as unknown as {
        isValidStatusTransition: (a: string, b: string, c: string) => boolean;
      }
    ).isValidStatusTransition;
    return fn.call(service, orderType, current, next);
  };

  it('allows PLACED -> CONFIRMED', () => {
    expect(checkTransition('DELIVERY', 'PLACED', 'CONFIRMED')).toBe(true);
  });

  it('allows PLACED -> REJECTED', () => {
    expect(checkTransition('DELIVERY', 'PLACED', 'REJECTED')).toBe(true);
  });

  it('allows CONFIRMED -> PREPARING', () => {
    expect(checkTransition('DELIVERY', 'CONFIRMED', 'PREPARING')).toBe(true);
  });

  it('allows delivery PREPARING -> OUT_FOR_DELIVERY', () => {
    expect(checkTransition('DELIVERY', 'PREPARING', 'OUT_FOR_DELIVERY')).toBe(
      true,
    );
  });

  it('allows OUT_FOR_DELIVERY -> DELIVERED', () => {
    expect(checkTransition('DELIVERY', 'OUT_FOR_DELIVERY', 'DELIVERED')).toBe(
      true,
    );
  });

  it('allows takeaway PREPARING -> READY_FOR_PICKUP', () => {
    expect(checkTransition('TAKEAWAY', 'PREPARING', 'READY_FOR_PICKUP')).toBe(
      true,
    );
  });

  it('allows READY_FOR_PICKUP -> PICKED_UP', () => {
    expect(checkTransition('TAKEAWAY', 'READY_FOR_PICKUP', 'PICKED_UP')).toBe(
      true,
    );
  });

  it('allows dine-in PREPARING -> READY_TO_SERVE', () => {
    expect(checkTransition('DINE_IN', 'PREPARING', 'READY_TO_SERVE')).toBe(
      true,
    );
  });

  it('allows READY_TO_SERVE -> SERVED', () => {
    expect(checkTransition('DINE_IN', 'READY_TO_SERVE', 'SERVED')).toBe(true);
  });

  it('rejects DELIVERED -> anything', () => {
    expect(checkTransition('DELIVERY', 'DELIVERED', 'PLACED')).toBe(false);
    expect(checkTransition('DELIVERY', 'DELIVERED', 'CANCELLED')).toBe(false);
  });

  it('rejects CANCELLED -> anything', () => {
    expect(checkTransition('DELIVERY', 'CANCELLED', 'PLACED')).toBe(false);
  });

  it('rejects backwards transitions', () => {
    expect(checkTransition('DELIVERY', 'PREPARING', 'CONFIRMED')).toBe(false);
    expect(checkTransition('DELIVERY', 'CONFIRMED', 'PLACED')).toBe(false);
  });

  it('rejects takeaway PREPARING -> OUT_FOR_DELIVERY', () => {
    expect(checkTransition('TAKEAWAY', 'PREPARING', 'OUT_FOR_DELIVERY')).toBe(
      false,
    );
  });

  it('rejects dine-in PREPARING -> OUT_FOR_DELIVERY', () => {
    expect(checkTransition('DINE_IN', 'PREPARING', 'OUT_FOR_DELIVERY')).toBe(
      false,
    );
  });
});

describe('OrdersService - table reservation capacity', () => {
  type TestOrderTx = { order: { count: jest.Mock } };

  let service: OrdersService;
  let tx: TestOrderTx;

  beforeEach(() => {
    service = new OrdersService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    tx = { order: { count: jest.fn() } };
  });

  const assertCapacity = (
    orderType: OrderTypeEnum,
    orderTime: string | null,
    tableCount: number,
  ) =>
    (
      service as unknown as {
        assertDineInTableCapacity: (
          tx: TestOrderTx,
          orderType: OrderTypeEnum,
          branchId: string,
          orderTime: string | null,
          settings: {
            tableReservationsEnabled: boolean;
            tableCount: number;
          },
        ) => Promise<void>;
      }
    ).assertDineInTableCapacity(tx, orderType, 'branch-1', orderTime, {
      tableReservationsEnabled: true,
      tableCount,
    });

  it('rejects dine-in reservation when branch table count is full', async () => {
    tx.order.count.mockResolvedValue(1);

    await expect(
      assertCapacity(OrderTypeEnum.DINE_IN, '2026-06-16T15:00:00.000Z', 1),
    ).rejects.toThrow('No tables are available for the selected time slot');
  });

  it('allows dine-in reservation when capacity remains', async () => {
    tx.order.count.mockResolvedValue(1);

    await expect(
      assertCapacity(OrderTypeEnum.DINE_IN, '2026-06-16T15:00:00.000Z', 2),
    ).resolves.toBeUndefined();
  });

  it('requires an order time for table reservations', async () => {
    await expect(
      assertCapacity(OrderTypeEnum.DINE_IN, null, 1),
    ).rejects.toThrow('orderTime is required for table reservations');
    expect(tx.order.count).not.toHaveBeenCalled();
  });
});

describe('OrdersService - order time validation', () => {
  let service: OrdersService;

  beforeEach(() => {
    service = new OrdersService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
  });

  it('accepts valid ISO order time', () => {
    const fn = (
      service as unknown as {
        assertValidOrderTime: (value: string) => void;
      }
    ).assertValidOrderTime;

    expect(() => fn.call(service, '2026-03-24T19:30:00.000Z')).not.toThrow();
  });

  it('rejects invalid order time', () => {
    const fn = (
      service as unknown as {
        assertValidOrderTime: (value: string) => void;
      }
    ).assertValidOrderTime;

    expect(() => fn.call(service, 'not-a-date')).toThrow(BadRequestException);
  });

  it('marks future order time as scheduled', () => {
    const fn = (
      service as unknown as {
        isScheduledOrderTime: (value: string) => boolean;
      }
    ).isScheduledOrderTime;

    expect(fn.call(service, '2999-03-24T19:30:00.000Z')).toBe(true);
  });

  it('marks past order time as not scheduled', () => {
    const fn = (
      service as unknown as {
        isScheduledOrderTime: (value: string) => boolean;
      }
    ).isScheduledOrderTime;

    expect(fn.call(service, '2020-03-24T19:30:00.000Z')).toBe(false);
  });

  it('keeps both Stripe and PayPal orders pending until provider confirmation', () => {
    const resolveInitialOrderStatus = (
      service as unknown as {
        resolveInitialOrderStatus: (method: PaymentMethodEnum) => OrderStatus;
      }
    ).resolveInitialOrderStatus;

    expect(
      resolveInitialOrderStatus.call(service, PaymentMethodEnum.STRIPE),
    ).toBe(OrderStatus.PAYMENT_PENDING);
    expect(
      resolveInitialOrderStatus.call(service, PaymentMethodEnum.PAYPAL),
    ).toBe(OrderStatus.PAYMENT_PENDING);
    expect(resolveInitialOrderStatus.call(service, PaymentMethodEnum.COD)).toBe(
      OrderStatus.PLACED,
    );
  });

  it('requires global platform checkout credentials', async () => {
    const assertCheckoutProviderConfigured = (
      service as unknown as {
        assertCheckoutProviderConfigured: (
          method: PaymentMethodEnum,
        ) => Promise<void>;
      }
    ).assertCheckoutProviderConfigured;

    await expect(
      assertCheckoutProviderConfigured.call(service, PaymentMethodEnum.PAYPAL),
    ).rejects.toThrow('Global PAYPAL checkout is not configured');
    await expect(
      assertCheckoutProviderConfigured.call(service, PaymentMethodEnum.COD),
    ).resolves.toBeUndefined();

    const configuredService = new OrdersService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      undefined,
      undefined,
      {
        getPayoutProviderSettings: jest.fn().mockResolvedValue({
          configurations: {
            STRIPE: {
              enabled: true,
              encryptedCredentials: 'encrypted-stripe',
            },
            PAYPAL: {
              enabled: true,
              encryptedCredentials: 'encrypted-paypal',
            },
          },
        }),
      } as never,
    );
    const assertConfigured = (
      configuredService as unknown as {
        assertCheckoutProviderConfigured: (
          method: PaymentMethodEnum,
        ) => Promise<void>;
      }
    ).assertCheckoutProviderConfigured;
    await expect(
      assertConfigured.call(configuredService, PaymentMethodEnum.STRIPE),
    ).resolves.toBeUndefined();
    await expect(
      assertConfigured.call(configuredService, PaymentMethodEnum.PAYPAL),
    ).resolves.toBeUndefined();
  });

  it('uses only checkout-ready global payment methods', async () => {
    const getEffectiveCheckoutPaymentMethods = jest
      .fn()
      .mockResolvedValue([PaymentMethod.COD, PaymentMethod.STRIPE]);
    const configuredService = new OrdersService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      undefined,
      undefined,
      { getEffectiveCheckoutPaymentMethods } as never,
    );
    const resolveActiveGlobalPaymentMethods = (
      configuredService as unknown as {
        resolveActiveGlobalPaymentMethods: () => Promise<PaymentMethod[]>;
      }
    ).resolveActiveGlobalPaymentMethods;

    await expect(
      resolveActiveGlobalPaymentMethods.call(configuredService),
    ).resolves.toEqual([PaymentMethod.COD, PaymentMethod.STRIPE]);
  });
});

describe('OrdersService - deliveryman order access', () => {
  let service: OrdersService;
  let ordersRepository: {
    list: jest.Mock;
    findById: jest.Mock;
    updateStatus: jest.Mock;
    completeStatusAndSettlePendingPayment: jest.Mock;
    lockForCancellation: jest.Mock;
    cancel: jest.Mock;
    uncancel: jest.Mock;
    assignDeliveryman: jest.Mock;
  };
  let notificationsService: { notifyOrderStatusChanged: jest.Mock };
  let chatService: {
    syncDeliveryThreadForOrderLifecycle: jest.Mock;
    ensureDeliveryThreadForOrder: jest.Mock;
  };
  let orderTrackingRealtimeService: { emitTrackingUpdate: jest.Mock };
  let prisma: { $transaction: jest.Mock };
  let transactionTx: Record<string, unknown>;
  let loyaltyWalletService: { restoreOrderBenefits: jest.Mock };

  const deliverymanUser = {
    uid: 'dm-1',
    role: 'DELIVERYMAN' as const,
    actorType: 'DELIVERYMAN' as const,
  };

  beforeEach(() => {
    transactionTx = {};
    prisma = {
      $transaction: jest.fn((callback: (tx: unknown) => unknown) =>
        callback(transactionTx),
      ),
    };
    ordersRepository = {
      list: jest
        .fn()
        .mockResolvedValue({ items: [{ id: 'order-1' }], total: 1 }),
      findById: jest.fn(),
      updateStatus: jest.fn(),
      completeStatusAndSettlePendingPayment: jest.fn(),
      lockForCancellation: jest.fn(),
      cancel: jest.fn(),
      uncancel: jest.fn(),
      assignDeliveryman: jest.fn(),
    };

    notificationsService = {
      notifyOrderStatusChanged: jest.fn().mockResolvedValue(undefined),
    };

    chatService = {
      syncDeliveryThreadForOrderLifecycle: jest
        .fn()
        .mockResolvedValue(undefined),
      ensureDeliveryThreadForOrder: jest.fn().mockResolvedValue(undefined),
    };

    orderTrackingRealtimeService = {
      emitTrackingUpdate: jest.fn(),
    };
    loyaltyWalletService = {
      restoreOrderBenefits: jest.fn().mockResolvedValue(undefined),
    };

    service = new OrdersService(
      prisma as never,
      ordersRepository as never,
      {} as never,
      notificationsService as never,
      chatService as never,
      orderTrackingRealtimeService as never,
      undefined,
      loyaltyWalletService as never,
    );

    Object.assign(service as object, {
      toOrderListResponse: jest.fn().mockResolvedValue({ id: 'order-1' }),
      toOrderDetailsResponse: jest.fn().mockResolvedValue({ id: 'order-1' }),
      getTrackingSnapshotForRealtime: jest.fn().mockResolvedValue({ id: 'x' }),
    });
  });

  it('lists only orders assigned to the deliveryman', async () => {
    const query = {
      page: 1,
      limit: 10,
      sortBy: 'createdAt',
      sortOrder: 'DESC',
    };

    const result = await service.list(deliverymanUser as never, query as never);

    expect(ordersRepository.list).toHaveBeenCalledWith(
      undefined,
      query,
      undefined,
      'dm-1',
      false,
    );
    expect(result.message).toBe('Orders fetched successfully');
  });

  it("lists an authenticated customer's orders without requiring a restaurant claim", async () => {
    const query = {
      page: 1,
      limit: 10,
      sortBy: 'createdAt',
      sortOrder: 'DESC',
    };

    await service.list(
      {
        uid: 'customer-1',
        role: UserRoleEnum.CUSTOMER,
        actorType: 'USER',
      } as never,
      query as never,
    );

    expect(ordersRepository.list).toHaveBeenCalledWith(
      undefined,
      query,
      'customer-1',
      undefined,
      false,
    );
  });

  it('hides unpaid online-payment orders from business admin all-orders lists', async () => {
    const query = {
      page: 1,
      limit: 10,
      sortBy: 'createdAt',
      sortOrder: 'DESC',
    };
    const businessAdminUser = {
      uid: 'owner-1',
      role: 'BUSINESS_ADMIN' as const,
      actorType: 'USER' as const,
      tid: 'tenant-1',
    };

    await service.list(businessAdminUser as never, query as never);

    expect(ordersRepository.list).toHaveBeenCalledWith(
      undefined,
      query,
      undefined,
      undefined,
      true,
    );
  });

  it('hides unpaid online-payment orders from branch admin all-orders lists', async () => {
    const query = {
      page: 1,
      limit: 10,
      sortBy: 'createdAt',
      sortOrder: 'DESC',
    };
    const branchAdminUser = {
      uid: 'branch-admin-1',
      role: 'BRANCH_ADMIN' as const,
      actorType: 'USER' as const,
      rid: 'restaurant-1',
    };

    await service.list(branchAdminUser as never, query as never);

    expect(ordersRepository.list).toHaveBeenCalledWith(
      'restaurant-1',
      query,
      undefined,
      undefined,
      true,
    );
  });

  it('keeps unpaid online-payment orders in the pending-payments list', async () => {
    const query = {
      page: 1,
      limit: 10,
      sortBy: 'createdAt',
      sortOrder: 'DESC',
      status: OrderStatus.PAYMENT_PENDING,
    };
    const businessAdminUser = {
      uid: 'owner-1',
      role: 'BUSINESS_ADMIN' as const,
      actorType: 'USER' as const,
      tid: 'tenant-1',
    };

    await service.list(businessAdminUser as never, query as never);

    expect(ordersRepository.list).toHaveBeenCalledWith(
      undefined,
      query,
      undefined,
      undefined,
      false,
    );
  });

  it('allows STAFF to list orders for an assigned restaurant from restaurantAccess', async () => {
    const query = {
      page: 1,
      limit: 10,
      sortBy: 'createdAt',
      sortOrder: 'DESC',
      restaurantId: 'restaurant-1',
    };
    const staffUser = {
      uid: 'staff-1',
      role: UserRoleEnum.STAFF,
      actorType: 'STAFF' as const,
      rid: null,
      restaurantAccess: {
        restaurantIds: ['restaurant-1'],
        branchIds: [],
      },
    };

    await service.list(staffUser as never, query as never);

    expect(ordersRepository.list).toHaveBeenCalledWith(
      'restaurant-1',
      query,
      undefined,
      undefined,
      true,
    );
  });

  it('allows super-admin-panel staff to list orders globally', async () => {
    const query = {
      page: 1,
      limit: 10,
      sortBy: 'createdAt',
      sortOrder: 'DESC',
    };

    await service.list(
      {
        uid: 'staff-1',
        role: UserRoleEnum.STAFF,
        actorType: 'STAFF',
        panelType: 'SUPER_ADMIN',
      } as never,
      query as never,
    );

    expect(ordersRepository.list).toHaveBeenCalledWith(
      undefined,
      query,
      undefined,
      undefined,
      true,
    );
  });

  it('blocks STAFF order lists outside assigned restaurants', async () => {
    const query = {
      page: 1,
      limit: 10,
      sortBy: 'createdAt',
      sortOrder: 'DESC',
      restaurantId: 'restaurant-2',
    };
    const staffUser = {
      uid: 'staff-1',
      role: UserRoleEnum.STAFF,
      actorType: 'STAFF' as const,
      restaurantAccess: {
        restaurantIds: ['restaurant-1'],
        branchIds: [],
      },
    };

    await expect(
      service.list(staffUser as never, query as never),
    ).rejects.toThrow(
      'You cannot access resources outside your assigned restaurants',
    );
  });

  it('allows STAFF to fetch order details inside an assigned restaurant and branch', async () => {
    ordersRepository.findById.mockResolvedValue({
      id: 'order-1',
      restaurantId: 'restaurant-2',
      branchId: 'branch-2',
      customerId: 'customer-1',
      deliverymanId: null,
    });
    const staffUser = {
      uid: 'staff-1',
      role: UserRoleEnum.STAFF,
      actorType: 'STAFF' as const,
      rid: 'restaurant-1',
      bid: 'branch-1',
      restaurantAccess: {
        restaurantIds: ['restaurant-1', 'restaurant-2'],
        branchIds: ['branch-1', 'branch-2'],
      },
    };

    const result = await service.details(staffUser as never, 'order-1');

    expect(result.message).toBe('Order fetched successfully');
  });

  it('blocks STAFF order details outside assigned branches', async () => {
    ordersRepository.findById.mockResolvedValue({
      id: 'order-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-2',
      customerId: 'customer-1',
      deliverymanId: null,
    });
    const staffUser = {
      uid: 'staff-1',
      role: UserRoleEnum.STAFF,
      actorType: 'STAFF' as const,
      restaurantAccess: {
        restaurantIds: ['restaurant-1'],
        branchIds: ['branch-1'],
      },
    };

    await expect(
      service.details(staffUser as never, 'order-1'),
    ).rejects.toThrow(
      'You cannot access resources outside your assigned branches',
    );
  });

  it('allows STAFF to update an order status inside assigned scope', async () => {
    ordersRepository.findById.mockResolvedValue({
      id: 'order-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      customerId: 'customer-1',
      deliverymanId: null,
      orderType: 'TAKEAWAY',
      status: 'PREPARING',
    });
    ordersRepository.updateStatus.mockResolvedValue({
      id: 'order-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      customerId: 'customer-1',
      deliverymanId: null,
      orderType: 'TAKEAWAY',
      status: 'READY_FOR_PICKUP',
    });
    Object.assign(service as object, {
      toOrderMutationResponse: jest.fn().mockReturnValue({ id: 'order-1' }),
    });

    const result = await service.updateStatus(
      {
        uid: 'staff-1',
        role: UserRoleEnum.STAFF,
        actorType: 'STAFF',
        restaurantAccess: {
          restaurantIds: ['restaurant-1'],
          branchIds: ['branch-1'],
        },
      } as never,
      'order-1',
      { status: 'READY_FOR_PICKUP' } as never,
    );

    expect(ordersRepository.updateStatus).toHaveBeenCalledWith(
      'order-1',
      'READY_FOR_PICKUP',
      undefined,
    );
    expect(result.message).toBe('Order status updated successfully');
  });

  it('allows deliveryman to fetch details of assigned orders', async () => {
    ordersRepository.findById.mockResolvedValue({
      id: 'order-1',
      restaurantId: 'restaurant-1',
      customerId: 'customer-1',
      deliverymanId: 'dm-1',
    });

    const result = await service.details(deliverymanUser as never, 'order-1');

    expect(result.message).toBe('Order fetched successfully');
  });

  it('blocks deliveryman from fetching another deliveryman order', async () => {
    ordersRepository.findById.mockResolvedValue({
      id: 'order-1',
      restaurantId: 'restaurant-1',
      customerId: 'customer-1',
      deliverymanId: 'dm-2',
    });

    await expect(
      service.details(deliverymanUser as never, 'order-1'),
    ).rejects.toThrow('Cross-deliveryman access denied');
  });

  it('allows deliveryman to mark assigned out-for-delivery order as delivered with valid otp', async () => {
    ordersRepository.findById.mockResolvedValue({
      id: 'order-1',
      restaurantId: 'restaurant-1',
      customerId: 'customer-1',
      deliverymanId: 'dm-1',
      deliveryOtp: '123456',
      orderType: 'DELIVERY',
      status: 'OUT_FOR_DELIVERY',
      paymentStatus: PaymentStatus.PAID,
    });
    ordersRepository.updateStatus = jest.fn().mockResolvedValue({
      id: 'order-1',
      orderType: 'DELIVERY',
      status: 'DELIVERED',
      restaurantId: 'restaurant-1',
      customerId: 'customer-1',
      deliverymanId: 'dm-1',
      deliveryOtp: '123456',
    });

    Object.assign(service as object, {
      toOrderMutationResponse: jest.fn().mockReturnValue({ id: 'order-1' }),
    });

    const result = await service.updateStatus(
      deliverymanUser as never,
      'order-1',
      {
        status: 'DELIVERED',
        deliveryOtp: '123456',
      } as never,
    );

    expect(ordersRepository.updateStatus).toHaveBeenCalledWith(
      'order-1',
      'DELIVERED',
      undefined,
    );
    expect(result.message).toBe('Order status updated successfully');
  });

  it('atomically settles a pending payment when delivery succeeds', async () => {
    ordersRepository.findById.mockResolvedValue({
      id: 'order-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      customerId: 'customer-1',
      deliverymanId: 'dm-1',
      deliveryOtp: '123456',
      orderType: OrderType.DELIVERY,
      status: OrderStatus.OUT_FOR_DELIVERY,
      paymentStatus: PaymentStatus.PENDING,
    });
    ordersRepository.completeStatusAndSettlePendingPayment.mockResolvedValue({
      id: 'order-1',
      orderType: OrderType.DELIVERY,
      status: OrderStatus.DELIVERED,
      paymentStatus: PaymentStatus.PAID,
    });

    Object.assign(service as object, {
      toOrderMutationResponse: jest.fn().mockReturnValue({ id: 'order-1' }),
    });

    await service.updateStatus(deliverymanUser as never, 'order-1', {
      status: OrderStatus.DELIVERED,
      deliveryOtp: '123456',
    });

    expect(
      ordersRepository.completeStatusAndSettlePendingPayment,
    ).toHaveBeenCalledWith('order-1', OrderStatus.DELIVERED, undefined);
    expect(ordersRepository.updateStatus).not.toHaveBeenCalled();
  });

  it('allows only a super admin to cancel a completed order', async () => {
    ordersRepository.findById.mockResolvedValue({
      id: 'order-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      customerId: 'customer-1',
      orderType: OrderType.DELIVERY,
      status: OrderStatus.DELIVERED,
    });
    ordersRepository.cancel.mockResolvedValue({
      id: 'order-1',
      status: OrderStatus.CANCELLED,
    });
    ordersRepository.lockForCancellation.mockResolvedValue({
      id: 'order-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      customerId: 'customer-1',
      orderType: OrderType.DELIVERY,
      status: OrderStatus.DELIVERED,
      paymentStatus: PaymentStatus.PAID,
    });
    Object.assign(service as object, {
      toOrderMutationResponse: jest.fn().mockReturnValue({ id: 'order-1' }),
    });

    await expect(
      service.cancel(
        {
          uid: 'customer-1',
          role: UserRoleEnum.CUSTOMER,
        } as never,
        'order-1',
        {} as never,
      ),
    ).rejects.toThrow('Order cannot be cancelled in current state');

    await expect(
      service.cancel(
        {
          uid: 'super-1',
          role: UserRoleEnum.SUPER_ADMIN,
        } as never,
        'order-1',
        {} as never,
      ),
    ).resolves.toEqual(
      expect.objectContaining({ message: 'Order cancelled successfully' }),
    );
    expect(ordersRepository.cancel).toHaveBeenCalledWith(
      'order-1',
      'super-1',
      OrderStatus.DELIVERED,
      transactionTx,
    );
  });

  it('serializes cancellation and restores reserved benefits exactly once', async () => {
    const pendingOrder = {
      id: 'order-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      customerId: 'customer-1',
      orderType: OrderType.DELIVERY,
      status: OrderStatus.PAYMENT_PENDING,
      paymentStatus: PaymentStatus.PENDING,
    };
    ordersRepository.findById.mockResolvedValue(pendingOrder);
    ordersRepository.lockForCancellation.mockResolvedValue(pendingOrder);
    ordersRepository.cancel.mockResolvedValue({
      id: 'order-1',
      status: OrderStatus.CANCELLED,
    });
    Object.assign(service as object, {
      toOrderMutationResponse: jest.fn().mockReturnValue({ id: 'order-1' }),
    });

    await service.cancel(
      { uid: 'customer-1', role: UserRoleEnum.CUSTOMER } as never,
      'order-1',
      {} as never,
    );

    expect(ordersRepository.lockForCancellation).toHaveBeenCalledWith(
      'order-1',
      transactionTx,
    );
    expect(loyaltyWalletService.restoreOrderBenefits).toHaveBeenCalledTimes(1);
    expect(loyaltyWalletService.restoreOrderBenefits).toHaveBeenCalledWith(
      'order-1',
      'PAYMENT_REVERSAL',
      'customer-1',
      transactionTx,
    );
  });

  it('re-evaluates the locked order when provider success wins first', async () => {
    ordersRepository.findById.mockResolvedValue({
      id: 'order-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      customerId: 'customer-1',
      orderType: OrderType.DELIVERY,
      status: OrderStatus.PAYMENT_PENDING,
      paymentStatus: PaymentStatus.PENDING,
    });
    ordersRepository.lockForCancellation.mockResolvedValue({
      id: 'order-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      customerId: 'customer-1',
      orderType: OrderType.DELIVERY,
      status: OrderStatus.DELIVERED,
      paymentStatus: PaymentStatus.PAID,
    });

    await expect(
      service.cancel(
        { uid: 'customer-1', role: UserRoleEnum.CUSTOMER } as never,
        'order-1',
        {} as never,
      ),
    ).rejects.toThrow('Order cannot be cancelled in current state');
    expect(ordersRepository.cancel).not.toHaveBeenCalled();
    expect(loyaltyWalletService.restoreOrderBenefits).not.toHaveBeenCalled();
  });

  it('does not publish cancellation effects when restoration fails', async () => {
    const pendingOrder = {
      id: 'order-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      customerId: 'customer-1',
      orderType: OrderType.DELIVERY,
      status: OrderStatus.PAYMENT_PENDING,
      paymentStatus: PaymentStatus.PENDING,
    };
    ordersRepository.findById.mockResolvedValue(pendingOrder);
    ordersRepository.lockForCancellation.mockResolvedValue(pendingOrder);
    ordersRepository.cancel.mockResolvedValue({ id: 'order-1' });
    loyaltyWalletService.restoreOrderBenefits.mockRejectedValue(
      new Error('restore failed'),
    );

    await expect(
      service.cancel(
        { uid: 'customer-1', role: UserRoleEnum.CUSTOMER } as never,
        'order-1',
        {} as never,
      ),
    ).rejects.toThrow('restore failed');
    expect(
      notificationsService.notifyOrderStatusChanged,
    ).not.toHaveBeenCalled();
    expect(
      chatService.syncDeliveryThreadForOrderLifecycle,
    ).not.toHaveBeenCalled();
  });

  it('lets super admin uncancel an order to its pre-cancellation status', async () => {
    ordersRepository.findById.mockResolvedValue({
      id: 'order-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      customerId: 'customer-1',
      status: OrderStatus.CANCELLED,
      statusBeforeCancellation: OrderStatus.PREPARING,
      paymentStatus: PaymentStatus.PAID,
    });
    ordersRepository.uncancel.mockResolvedValue({
      id: 'order-1',
      status: OrderStatus.PREPARING,
    });
    Object.assign(service as object, {
      toOrderMutationResponse: jest.fn().mockReturnValue({ id: 'order-1' }),
    });

    const result = await service.uncancel(
      {
        uid: 'super-1',
        role: UserRoleEnum.SUPER_ADMIN,
      } as never,
      'order-1',
    );

    expect(ordersRepository.uncancel).toHaveBeenCalledWith(
      'order-1',
      OrderStatus.PREPARING,
    );
    expect(
      chatService.syncDeliveryThreadForOrderLifecycle,
    ).toHaveBeenCalledWith('order-1', OrderStatus.PREPARING);
    expect(result.message).toBe('Order uncancelled successfully');
  });

  it('restores legacy cancelled orders to placed status', async () => {
    ordersRepository.findById.mockResolvedValue({
      id: 'order-1',
      status: OrderStatus.CANCELLED,
      statusBeforeCancellation: null,
      paymentStatus: PaymentStatus.PAID,
    });
    ordersRepository.uncancel.mockResolvedValue({
      id: 'order-1',
      status: OrderStatus.PLACED,
    });
    Object.assign(service as object, {
      toOrderMutationResponse: jest.fn().mockReturnValue({ id: 'order-1' }),
    });

    await service.uncancel(
      {
        uid: 'super-1',
        role: UserRoleEnum.SUPER_ADMIN,
      } as never,
      'order-1',
    );

    expect(ordersRepository.uncancel).toHaveBeenCalledWith(
      'order-1',
      OrderStatus.PLACED,
    );
  });

  it('blocks uncancelling refunded orders', async () => {
    ordersRepository.findById.mockResolvedValue({
      id: 'order-1',
      status: OrderStatus.CANCELLED,
      statusBeforeCancellation: OrderStatus.CONFIRMED,
      paymentStatus: PaymentStatus.REFUNDED,
    });

    await expect(
      service.uncancel(
        {
          uid: 'super-1',
          role: UserRoleEnum.SUPER_ADMIN,
        } as never,
        'order-1',
      ),
    ).rejects.toThrow(
      'Orders with refunded or cancelled payments cannot be uncancelled',
    );

    expect(ordersRepository.uncancel).not.toHaveBeenCalled();
  });

  it('requires branch-set order time when accepting a placed order', async () => {
    ordersRepository.findById.mockResolvedValue({
      id: 'order-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      customerId: 'customer-1',
      deliverymanId: null,
      orderType: 'DELIVERY',
      status: 'PLACED',
    });

    await expect(
      service.updateStatus(
        {
          uid: 'branch-admin-1',
          role: UserRoleEnum.BRANCH_ADMIN,
          rid: 'restaurant-1',
          bid: 'branch-1',
        } as never,
        'order-1',
        { status: 'CONFIRMED' } as never,
      ),
    ).rejects.toThrow('orderTime is required when accepting an order');
    expect(ordersRepository.updateStatus).not.toHaveBeenCalled();
  });

  it('sets order time when branch admin accepts a placed order', async () => {
    const orderTime = '2026-03-24T19:30:00.000Z';
    ordersRepository.findById.mockResolvedValue({
      id: 'order-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      customerId: 'customer-1',
      deliverymanId: null,
      orderType: 'DELIVERY',
      status: 'PLACED',
    });
    ordersRepository.updateStatus.mockResolvedValue({
      id: 'order-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      customerId: 'customer-1',
      deliverymanId: null,
      orderType: 'DELIVERY',
      status: 'CONFIRMED',
      orderTime: new Date(orderTime),
    });

    Object.assign(service as object, {
      toOrderMutationResponse: jest.fn().mockReturnValue({ id: 'order-1' }),
    });

    const result = await service.updateStatus(
      {
        uid: 'branch-admin-1',
        role: UserRoleEnum.BRANCH_ADMIN,
        rid: 'restaurant-1',
        bid: 'branch-1',
      } as never,
      'order-1',
      { status: 'CONFIRMED', orderTime } as never,
    );

    expect(ordersRepository.updateStatus).toHaveBeenCalledWith(
      'order-1',
      'CONFIRMED',
      new Date(orderTime),
    );
    expect(result.message).toBe('Order status updated successfully');
  });

  it('allows branch admin to send confirmed delivery with external driver', async () => {
    ordersRepository.findById.mockResolvedValue({
      id: 'order-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      customerId: 'customer-1',
      deliverymanId: null,
      orderType: 'DELIVERY',
      status: 'CONFIRMED',
    });
    ordersRepository.updateStatus.mockResolvedValue({
      id: 'order-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      customerId: 'customer-1',
      deliverymanId: null,
      orderType: 'DELIVERY',
      status: 'OUT_FOR_DELIVERY',
    });

    Object.assign(service as object, {
      toOrderMutationResponse: jest.fn().mockReturnValue({
        id: 'order-1',
        status: 'OUT_FOR_DELIVERY',
        deliverymanId: null,
      }),
    });

    const result = await service.updateStatus(
      {
        uid: 'branch-admin-1',
        role: UserRoleEnum.BRANCH_ADMIN,
        rid: 'restaurant-1',
        bid: 'branch-1',
      } as never,
      'order-1',
      {
        status: 'OUT_FOR_DELIVERY',
        deliveryFulfillmentMode: 'EXTERNAL',
      } as never,
    );

    expect(ordersRepository.updateStatus).toHaveBeenCalledWith(
      'order-1',
      'OUT_FOR_DELIVERY',
      undefined,
    );
    expect(chatService.ensureDeliveryThreadForOrder).not.toHaveBeenCalled();
    expect(result.data).toEqual({
      id: 'order-1',
      status: 'OUT_FOR_DELIVERY',
      deliverymanId: null,
    });
  });

  it('keeps confirmed to out-for-delivery invalid without external driver mode', async () => {
    ordersRepository.findById.mockResolvedValue({
      id: 'order-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      customerId: 'customer-1',
      deliverymanId: null,
      orderType: 'DELIVERY',
      status: 'CONFIRMED',
    });

    await expect(
      service.updateStatus(
        {
          uid: 'branch-admin-1',
          role: UserRoleEnum.BRANCH_ADMIN,
          rid: 'restaurant-1',
          bid: 'branch-1',
        } as never,
        'order-1',
        { status: 'OUT_FOR_DELIVERY' } as never,
      ),
    ).rejects.toThrow('Invalid order status transition');
    expect(ordersRepository.updateStatus).not.toHaveBeenCalled();
  });

  it('blocks external driver mode for pickup orders', async () => {
    ordersRepository.findById.mockResolvedValue({
      id: 'order-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      customerId: 'customer-1',
      deliverymanId: null,
      orderType: 'TAKEAWAY',
      status: 'CONFIRMED',
    });

    await expect(
      service.updateStatus(
        {
          uid: 'branch-admin-1',
          role: UserRoleEnum.BRANCH_ADMIN,
          rid: 'restaurant-1',
          bid: 'branch-1',
        } as never,
        'order-1',
        {
          status: 'OUT_FOR_DELIVERY',
          deliveryFulfillmentMode: 'EXTERNAL',
        } as never,
      ),
    ).rejects.toThrow('Invalid order status transition');
    expect(ordersRepository.updateStatus).not.toHaveBeenCalled();
  });

  it('blocks branch admin accepting another branch order', async () => {
    ordersRepository.findById.mockResolvedValue({
      id: 'order-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-2',
      customerId: 'customer-1',
      deliverymanId: null,
      orderType: 'DELIVERY',
      status: 'PLACED',
    });

    await expect(
      service.updateStatus(
        {
          uid: 'branch-admin-1',
          role: UserRoleEnum.BRANCH_ADMIN,
          rid: 'restaurant-1',
          bid: 'branch-1',
        } as never,
        'order-1',
        {
          status: 'CONFIRMED',
          orderTime: '2026-03-24T19:30:00.000Z',
        } as never,
      ),
    ).rejects.toThrow('You cannot access resources outside your branch');
    expect(ordersRepository.updateStatus).not.toHaveBeenCalled();
  });

  it('requires delivery otp before completing a delivery order', async () => {
    ordersRepository.findById.mockResolvedValue({
      id: 'order-1',
      restaurantId: 'restaurant-1',
      customerId: 'customer-1',
      deliverymanId: 'dm-1',
      deliveryOtp: '123456',
      orderType: 'DELIVERY',
      status: 'OUT_FOR_DELIVERY',
    });

    await expect(
      service.updateStatus(deliverymanUser as never, 'order-1', {
        status: 'DELIVERED',
      } as never),
    ).rejects.toThrow('deliveryOtp is required to complete delivery');
  });

  it('rejects wrong delivery otp before completing a delivery order', async () => {
    ordersRepository.findById.mockResolvedValue({
      id: 'order-1',
      restaurantId: 'restaurant-1',
      customerId: 'customer-1',
      deliverymanId: 'dm-1',
      deliveryOtp: '123456',
      orderType: 'DELIVERY',
      status: 'OUT_FOR_DELIVERY',
    });

    await expect(
      service.updateStatus(deliverymanUser as never, 'order-1', {
        status: 'DELIVERED',
        deliveryOtp: '000000',
      } as never),
    ).rejects.toThrow('Invalid delivery OTP');
  });

  it('blocks deliveryman from updating another deliveryman assigned order', async () => {
    ordersRepository.findById.mockResolvedValue({
      id: 'order-1',
      restaurantId: 'restaurant-1',
      customerId: 'customer-1',
      deliverymanId: 'dm-2',
      orderType: 'DELIVERY',
      status: 'OUT_FOR_DELIVERY',
    });

    await expect(
      service.updateStatus(deliverymanUser as never, 'order-1', {
        status: 'DELIVERED',
      } as never),
    ).rejects.toThrow('Cross-deliveryman access denied');
  });

  it('allows deliveryman to accept an unassigned same-branch delivery order', async () => {
    ordersRepository.findById.mockResolvedValue({
      id: 'order-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      customerId: 'customer-1',
      deliverymanId: null,
      orderType: 'DELIVERY',
      status: 'PREPARING',
    });
    ordersRepository.assignDeliveryman.mockResolvedValue({
      id: 'order-1',
      restaurantId: 'restaurant-1',
      customerId: 'customer-1',
      deliverymanId: 'dm-1',
      orderType: 'DELIVERY',
      status: 'OUT_FOR_DELIVERY',
    });
    Object.assign(service as object, {
      toOrderMutationResponse: jest.fn().mockReturnValue({ id: 'order-1' }),
    });

    const result = await service.acceptDeliverymanOrder(
      deliverymanUser as never,
      'order-1',
      'branch-1',
      'restaurant-1',
    );

    expect(ordersRepository.assignDeliveryman).toHaveBeenCalledWith(
      'order-1',
      'dm-1',
    );
    expect(chatService.ensureDeliveryThreadForOrder).toHaveBeenCalledWith(
      'order-1',
      'dm-1',
    );
    expect(result).toEqual({ id: 'order-1' });
  });

  it('rejects deliveryman accept when order already has a deliveryman', async () => {
    ordersRepository.findById.mockResolvedValue({
      id: 'order-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      customerId: 'customer-1',
      deliverymanId: 'dm-2',
      orderType: 'DELIVERY',
      status: 'PREPARING',
    });

    await expect(
      service.acceptDeliverymanOrder(
        deliverymanUser as never,
        'order-1',
        'branch-1',
        'restaurant-1',
      ),
    ).rejects.toThrow('Order is already assigned to a deliveryman');
    expect(ordersRepository.assignDeliveryman).not.toHaveBeenCalled();
  });
});

describe('OrdersService - automatic acceptance', () => {
  const makeService = () => {
    const ordersRepository = {
      findById: jest.fn(),
      confirmPlacedOrder: jest.fn(),
    };
    const notificationsService = {
      notifyOrderStatusChanged: jest.fn(),
    };
    const chatService = {
      syncDeliveryThreadForOrderLifecycle: jest.fn(),
    };
    const realtimeService = { emitTrackingUpdate: jest.fn() };
    const service = new OrdersService(
      {} as never,
      ordersRepository as never,
      {} as never,
      notificationsService as never,
      chatService as never,
      realtimeService as never,
    );

    return {
      service,
      ordersRepository,
      notificationsService,
      chatService,
    };
  };

  it('confirms a placed order when branch automatic acceptance is enabled', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-09-21T10:00:00.000Z'));
    const { service, ordersRepository, notificationsService, chatService } =
      makeService();
    const placedOrder = {
      id: 'order-1',
      status: OrderStatus.PLACED,
      isScheduled: false,
      orderTime: null,
      branch: {
        settings: {
          automation: { autoAcceptOrders: true, estimatedPrepTime: 20 },
        },
      },
    };
    ordersRepository.findById.mockResolvedValue(placedOrder);
    ordersRepository.confirmPlacedOrder.mockResolvedValue({
      ...placedOrder,
      status: OrderStatus.CONFIRMED,
    });

    await expect(service.autoAcceptPlacedOrder('order-1')).resolves.toEqual(
      expect.objectContaining({ status: OrderStatus.CONFIRMED }),
    );

    expect(ordersRepository.confirmPlacedOrder).toHaveBeenCalledWith(
      'order-1',
      new Date('2026-09-21T10:20:00.000Z'),
    );
    expect(notificationsService.notifyOrderStatusChanged).toHaveBeenCalledWith(
      'order-1',
    );
    expect(
      chatService.syncDeliveryThreadForOrderLifecycle,
    ).toHaveBeenCalledWith('order-1', OrderStatus.CONFIRMED);
    jest.useRealTimers();
  });

  it('leaves placed orders unchanged when automatic acceptance is disabled', async () => {
    const { service, ordersRepository, notificationsService } = makeService();
    ordersRepository.findById.mockResolvedValue({
      id: 'order-1',
      status: OrderStatus.PLACED,
      branch: { settings: { automation: { autoAcceptOrders: false } } },
    });

    await expect(service.autoAcceptPlacedOrder('order-1')).resolves.toBeNull();

    expect(ordersRepository.confirmPlacedOrder).not.toHaveBeenCalled();
    expect(
      notificationsService.notifyOrderStatusChanged,
    ).not.toHaveBeenCalled();
  });
});

describe('OrdersService - order reviews', () => {
  const makeService = () => {
    const ordersRepository = {
      findReviewContextById: jest.fn(),
      createReview: jest.fn(),
    };
    const service = new OrdersService(
      {} as never,
      ordersRepository as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    return { service, ordersRepository };
  };

  it('allows customer to review a delivered order once', async () => {
    const { service, ordersRepository } = makeService();
    ordersRepository.findReviewContextById.mockResolvedValue({
      id: 'order-1',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      customerId: 'customer-1',
      orderType: OrderType.DELIVERY,
      status: OrderStatus.DELIVERED,
      review: null,
    });
    ordersRepository.createReview.mockResolvedValue({
      id: 'review-1',
      orderId: 'order-1',
      rating: 5,
      comment: 'Great food',
      createdAt: new Date('2026-06-02T05:50:00.000Z'),
      updatedAt: new Date('2026-06-02T05:50:00.000Z'),
    });

    const result = await service.submitReview(
      {
        uid: 'customer-1',
        tid: 'tenant-1',
        rid: 'restaurant-1',
        role: UserRoleEnum.CUSTOMER,
      },
      'order-1',
      { rating: 5, comment: '  Great food  ' },
    );

    expect(ordersRepository.createReview).toHaveBeenCalledWith(
      expect.objectContaining({
        order: { connect: { id: 'order-1' } },
        customer: { connect: { id: 'customer-1' } },
        rating: 5,
        comment: 'Great food',
      }),
    );
    expect(result.message).toBe('Order review submitted successfully');
  });

  it('rejects reviews before order completion', async () => {
    const { service, ordersRepository } = makeService();
    ordersRepository.findReviewContextById.mockResolvedValue({
      id: 'order-1',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      customerId: 'customer-1',
      orderType: OrderType.DELIVERY,
      status: OrderStatus.OUT_FOR_DELIVERY,
      review: null,
    });

    await expect(
      service.submitReview(
        {
          uid: 'customer-1',
          tid: 'tenant-1',
          rid: 'restaurant-1',
          role: UserRoleEnum.CUSTOMER,
        },
        'order-1',
        { rating: 4 },
      ),
    ).rejects.toThrow('Only completed orders can be reviewed');
    expect(ordersRepository.createReview).not.toHaveBeenCalled();
  });

  it('rejects duplicate order reviews', async () => {
    const { service, ordersRepository } = makeService();
    ordersRepository.findReviewContextById.mockResolvedValue({
      id: 'order-1',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      customerId: 'customer-1',
      orderType: OrderType.TAKEAWAY,
      status: OrderStatus.PICKED_UP,
      review: { id: 'review-1' },
    });

    await expect(
      service.submitReview(
        {
          uid: 'customer-1',
          tid: 'tenant-1',
          rid: 'restaurant-1',
          role: UserRoleEnum.CUSTOMER,
        },
        'order-1',
        { rating: 4 },
      ),
    ).rejects.toThrow('Order has already been reviewed');
    expect(ordersRepository.createReview).not.toHaveBeenCalled();
  });
});

describe('OrdersService - coupon quote validation', () => {
  it('adds restaurant service charge but not inclusive tax to quote totals', async () => {
    const calculateQuoteBenefits = jest.fn(
      (input: { totalBeforeBenefits: Prisma.Decimal }) => ({
        walletAppliedAmount: new Prisma.Decimal(0),
        loyaltyDiscountAmount: new Prisma.Decimal(0),
        loyaltyPointsRedeemed: 0,
        totalAmount: input.totalBeforeBenefits,
      }),
    );
    const prisma = {
      branch: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'branch-1',
          tenantId: 'tenant-1',
          restaurantId: 'restaurant-1',
          settings: {
            allowedOrderTypes: ['TAKEAWAY'],
            allowedPaymentMethods: ['COD'],
            deliveryConfig: {
              radiusKm: 5,
              minOrderAmount: 0,
              deliveryFee: 0,
              isFreeDelivery: false,
              freeDeliveryThreshold: 0,
            },
            taxation: {
              taxPercentage: 10,
            },
            serviceCharge: {
              isEnabled: false,
              type: 'PERCENTAGE',
              value: 0,
            },
          },
          restaurant: {
            settings: {
              serviceCharge: {
                isEnabled: true,
                type: 'PERCENTAGE',
                value: 10,
              },
            },
          },
        }),
      },
      menuItem: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'menu-1',
          name: 'Burger',
          restaurantId: 'restaurant-1',
          basePrice: new Prisma.Decimal(1000),
          depositAmount: new Prisma.Decimal(0),
          category: { id: 'cat-1' },
          variations: [],
          modifierLinks: [],
          branchOverrides: [],
        }),
      },
      address: {
        findFirst: jest.fn(),
      },
      user: {
        findFirst: jest.fn(),
      },
    };
    const service = new OrdersService(
      prisma as never,
      {} as never,
      {
        findBestAutoApplyPromotion: jest.fn().mockResolvedValue(null),
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { calculateQuoteBenefits } as never,
    );

    const result = await service.quote(
      {
        uid: 'customer-1',
        tid: 'tenant-1',
        rid: 'restaurant-1',
        role: UserRoleEnum.CUSTOMER,
      },
      {
        branchId: 'branch-1',
        orderType: OrderTypeEnum.TAKEAWAY,
        items: [
          {
            menuItemId: 'menu-1',
            quantity: 1,
          },
        ],
      },
    );

    expect(calculateQuoteBenefits).toHaveBeenCalledWith(
      expect.objectContaining({
        subtotal: new Prisma.Decimal(1000),
        totalBeforeBenefits: new Prisma.Decimal(1100),
      }),
    );
    expect(result.data.subtotal).toBe(1000);
    expect(result.data.taxAmount).toBe(100);
    expect(result.data.serviceChargeAmount).toBe(100);
    expect(result.data.transactionFeeAmount).toBe(0);
    expect(result.data.chargeBreakdown.serviceCharges).toEqual([
      expect.objectContaining({ label: 'Service charge', amount: 100 }),
    ]);
    expect(result.data.chargeBreakdown.transactionFees).toEqual([]);
    expect(result.data.totalAmount).toBe(1100);
    expect(result.data.payableAmount).toBe(1100);
  });

  it('skips delivery address and branch availability checks when validating coupon application', async () => {
    const prisma = {
      branch: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'branch-1',
          tenantId: 'tenant-1',
          restaurantId: 'restaurant-1',
          settings: {
            allowedOrderTypes: ['DELIVERY', 'TAKEAWAY'],
            allowedPaymentMethods: ['COD'],
            deliveryConfig: {
              radiusKm: 5,
              minOrderAmount: 0,
              deliveryFee: 150,
              isFreeDelivery: false,
              freeDeliveryThreshold: 0,
            },
            taxation: {
              taxPercentage: 0,
            },
            temporaryClosure: {
              isClosed: true,
              reason: 'Busy kitchen',
              message: 'Branch temporarily closed',
              closedUntil: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
            },
          },
        }),
      },
      menuItem: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'menu-1',
          name: 'Burger',
          restaurantId: 'restaurant-1',
          basePrice: new Prisma.Decimal(500),
          depositAmount: new Prisma.Decimal(50),
          category: { id: 'cat-1' },
          variations: [],
          modifierLinks: [],
          branchOverrides: [],
        }),
      },
      address: {
        findFirst: jest.fn(),
      },
      user: {
        findFirst: jest.fn(),
      },
    };
    const couponsService = {
      validateForCheckout: jest.fn().mockResolvedValue({
        coupon: { id: 'coupon-1', code: 'SAVE10' },
        discountAmount: new Prisma.Decimal(100),
        eligibleSubtotal: new Prisma.Decimal(500),
      }),
    };
    const service = new OrdersService(
      prisma as never,
      {} as never,
      couponsService as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        calculateQuoteBenefits: jest.fn().mockResolvedValue({
          walletAppliedAmount: new Prisma.Decimal(0),
          loyaltyDiscountAmount: new Prisma.Decimal(0),
          loyaltyPointsRedeemed: 0,
          totalAmount: new Prisma.Decimal(600),
        }),
      } as never,
    );

    const result = await service.quoteForCouponValidation(
      {
        uid: 'customer-1',
        tid: 'tenant-1',
        rid: 'restaurant-1',
        role: UserRoleEnum.CUSTOMER,
      },
      {
        branchId: 'branch-1',
        orderType: OrderTypeEnum.DELIVERY,
        items: [
          {
            menuItemId: 'menu-1',
            quantity: 1,
          },
        ],
        couponCode: 'SAVE10',
        orderTime: '2026-03-24T19:30:00.000Z',
      },
    );

    expect(prisma.address.findFirst).not.toHaveBeenCalled();
    expect(couponsService.validateForCheckout).toHaveBeenCalledWith(
      expect.objectContaining({
        branchId: 'branch-1',
        customerId: 'customer-1',
        code: 'SAVE10',
        subtotal: 550,
      }),
    );
    expect(result.data.deliveryFee).toBe(150);
    expect(result.data.discountAmount).toBe(100);
    expect(result.data.items[0].depositAmount).toBe(50);
    expect(result.data.totalAmount).toBe(600);
    expect(result.data.payableAmount).toBe(600);
  });

  it('adds delivery price adjustment on top of base item price when pricing mode is MULTIPLE', async () => {
    const prisma = {
      branch: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'branch-1',
          tenantId: 'tenant-1',
          restaurantId: 'restaurant-1',
          settings: {
            allowedOrderTypes: ['DELIVERY', 'TAKEAWAY'],
            allowedPaymentMethods: ['COD'],
            deliveryConfig: {
              radiusKm: 5,
              minOrderAmount: 0,
              deliveryFee: 150,
              isFreeDelivery: false,
              freeDeliveryThreshold: 0,
            },
            taxation: { taxPercentage: 0 },
          },
        }),
      },
      menuItem: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'menu-1',
          name: 'Burger',
          restaurantId: 'restaurant-1',
          pricingMode: 'MULTIPLE',
          basePrice: new Prisma.Decimal(500),
          deliveryPriceAdjustment: new Prisma.Decimal(80),
          takeawayPriceAdjustment: new Prisma.Decimal(20),
          depositAmount: new Prisma.Decimal(0),
          category: { id: 'cat-1' },
          variations: [],
          modifierLinks: [],
          branchOverrides: [],
        }),
      },
      address: { findFirst: jest.fn() },
      user: { findFirst: jest.fn() },
    };
    const service = new OrdersService(
      prisma as never,
      {} as never,
      {
        validateForCheckout: jest.fn().mockResolvedValue({
          coupon: null,
          discountAmount: new Prisma.Decimal(0),
          eligibleSubtotal: new Prisma.Decimal(580),
        }),
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        calculateQuoteBenefits: jest.fn().mockResolvedValue({
          walletAppliedAmount: new Prisma.Decimal(0),
          loyaltyDiscountAmount: new Prisma.Decimal(0),
          loyaltyPointsRedeemed: 0,
          totalAmount: new Prisma.Decimal(730),
        }),
      } as never,
    );

    const result = await service.quoteForCouponValidation(
      {
        uid: 'customer-1',
        tid: 'tenant-1',
        rid: 'restaurant-1',
        role: UserRoleEnum.CUSTOMER,
      },
      {
        branchId: 'branch-1',
        orderType: OrderTypeEnum.DELIVERY,
        items: [{ menuItemId: 'menu-1', quantity: 1 }],
        orderTime: '2026-03-24T19:30:00.000Z',
      },
    );

    expect(result.data.items[0].unitPrice).toBe(580);
    expect(result.data.subtotal).toBe(580);
  });

  it('calculates percentage-based variation prices from item base price in quotes', async () => {
    const prisma = {
      branch: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'branch-1',
          tenantId: 'tenant-1',
          restaurantId: 'restaurant-1',
          settings: {
            allowedOrderTypes: ['DELIVERY'],
            allowedPaymentMethods: ['COD'],
            deliveryConfig: {
              radiusKm: 5,
              minOrderAmount: 0,
              deliveryFee: 0,
              isFreeDelivery: false,
              freeDeliveryThreshold: 0,
            },
            taxation: { taxPercentage: 0 },
          },
        }),
      },
      menuItem: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'menu-1',
          name: 'Burger',
          restaurantId: 'restaurant-1',
          pricingMode: 'SINGLE',
          basePrice: new Prisma.Decimal(500),
          deliveryPriceAdjustment: new Prisma.Decimal(0),
          takeawayPriceAdjustment: new Prisma.Decimal(0),
          depositAmount: new Prisma.Decimal(0),
          category: {
            id: 'cat-1',
            variations: [
              {
                id: 'var-1',
                name: 'Large',
                price: new Prisma.Decimal(110),
                modifierPriceOverrides: [],
              },
            ],
          },
          variations: [],
          modifierLinks: [],
          branchOverrides: [],
        }),
      },
      address: { findFirst: jest.fn() },
      user: { findFirst: jest.fn() },
    };
    const service = new OrdersService(
      prisma as never,
      {} as never,
      {
        validateForCheckout: jest.fn().mockResolvedValue({
          coupon: null,
          discountAmount: new Prisma.Decimal(0),
          eligibleSubtotal: new Prisma.Decimal(110),
        }),
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        calculateQuoteBenefits: jest.fn().mockResolvedValue({
          walletAppliedAmount: new Prisma.Decimal(0),
          loyaltyDiscountAmount: new Prisma.Decimal(0),
          loyaltyPointsRedeemed: 0,
          totalAmount: new Prisma.Decimal(110),
        }),
      } as never,
    );

    const result = await service.quoteForCouponValidation(
      {
        uid: 'customer-1',
        tid: 'tenant-1',
        rid: 'restaurant-1',
        role: UserRoleEnum.CUSTOMER,
      },
      {
        branchId: 'branch-1',
        orderType: OrderTypeEnum.DELIVERY,
        items: [{ menuItemId: 'menu-1', variationId: 'var-1', quantity: 1 }],
        orderTime: '2026-03-24T19:30:00.000Z',
      },
    );

    expect(result.data.items[0].unitPrice).toBe(110);
    expect(result.data.subtotal).toBe(110);
  });

  it('accepts item-level variations in quotes', async () => {
    const prisma = {
      branch: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'branch-1',
          tenantId: 'tenant-1',
          restaurantId: 'restaurant-1',
          settings: {
            allowedOrderTypes: ['DELIVERY'],
            allowedPaymentMethods: ['COD'],
            deliveryConfig: {
              radiusKm: 5,
              minOrderAmount: 0,
              deliveryFee: 0,
              isFreeDelivery: false,
              freeDeliveryThreshold: 0,
            },
            taxation: { taxPercentage: 0 },
          },
        }),
      },
      menuItem: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'menu-1',
          name: 'Pizza',
          restaurantId: 'restaurant-1',
          pricingMode: 'SINGLE',
          basePrice: new Prisma.Decimal(500),
          deliveryPriceAdjustment: new Prisma.Decimal(0),
          takeawayPriceAdjustment: new Prisma.Decimal(0),
          depositAmount: new Prisma.Decimal(0),
          category: {
            id: 'cat-1',
            variations: [],
            variationLinks: [],
          },
          variationPriceOverrides: [
            {
              menuItemId: 'menu-1',
              variationId: 'var-item-1',
              price: new Prisma.Decimal(650),
              pickupPrice: null,
              displayText: null,
              variation: {
                id: 'var-item-1',
                name: 'Large',
                price: new Prisma.Decimal(0),
                modifierPriceOverrides: [],
                itemPriceOverrides: [],
              },
            },
          ],
          variations: [],
          modifierLinks: [],
          modifierPriceOverrides: [],
          branchOverrides: [],
        }),
      },
      address: { findFirst: jest.fn() },
      user: { findFirst: jest.fn() },
    };
    const service = new OrdersService(
      prisma as never,
      {} as never,
      {
        validateForCheckout: jest.fn().mockResolvedValue({
          coupon: null,
          discountAmount: new Prisma.Decimal(0),
          eligibleSubtotal: new Prisma.Decimal(650),
        }),
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        calculateQuoteBenefits: jest.fn().mockResolvedValue({
          walletAppliedAmount: new Prisma.Decimal(0),
          loyaltyDiscountAmount: new Prisma.Decimal(0),
          loyaltyPointsRedeemed: 0,
          totalAmount: new Prisma.Decimal(650),
        }),
      } as never,
    );

    const result = await service.quoteForCouponValidation(
      {
        uid: 'customer-1',
        tid: 'tenant-1',
        rid: 'restaurant-1',
        role: UserRoleEnum.CUSTOMER,
      },
      {
        branchId: 'branch-1',
        orderType: OrderTypeEnum.DELIVERY,
        items: [
          { menuItemId: 'menu-1', variationId: 'var-item-1', quantity: 1 },
        ],
        orderTime: '2026-03-24T19:30:00.000Z',
      },
    );

    expect(result.data.items[0].variationName).toBe('Large');
    expect(result.data.items[0].unitPrice).toBe(650);
    expect(result.data.subtotal).toBe(650);
  });

  it('accepts modifiers configured on the selected item variation in quotes', async () => {
    const prisma = {
      branch: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'branch-1',
          tenantId: 'tenant-1',
          restaurantId: 'restaurant-1',
          settings: {
            allowedOrderTypes: ['DELIVERY'],
            allowedPaymentMethods: ['COD'],
            deliveryConfig: {
              radiusKm: 5,
              minOrderAmount: 0,
              deliveryFee: 0,
              isFreeDelivery: false,
              freeDeliveryThreshold: 0,
            },
            taxation: { taxPercentage: 0 },
          },
        }),
      },
      menuItem: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'menu-1',
          name: 'Zingory cheese',
          restaurantId: 'restaurant-1',
          pricingMode: 'SINGLE',
          basePrice: new Prisma.Decimal(100),
          deliveryPriceAdjustment: new Prisma.Decimal(0),
          takeawayPriceAdjustment: new Prisma.Decimal(0),
          depositAmount: new Prisma.Decimal(0),
          category: {
            id: 'cat-1',
            variations: [
              {
                id: 'var-1',
                name: 'Large',
                price: new Prisma.Decimal(100),
                itemPriceOverrides: [],
                modifierPriceOverrides: [
                  {
                    modifierId: 'modifier-cheese',
                    priceDelta: new Prisma.Decimal(25),
                    modifier: {
                      id: 'modifier-cheese',
                      name: 'Extra Cheese',
                      priceDelta: new Prisma.Decimal(0),
                      itemPriceOverrides: [],
                      variationPriceOverrides: [],
                    },
                  },
                ],
              },
            ],
          },
          variations: [],
          modifierLinks: [],
          modifierPriceOverrides: [],
          branchOverrides: [],
        }),
      },
      address: { findFirst: jest.fn() },
      user: { findFirst: jest.fn() },
    };
    const service = new OrdersService(
      prisma as never,
      {} as never,
      {
        validateForCheckout: jest.fn().mockResolvedValue({
          coupon: null,
          discountAmount: new Prisma.Decimal(0),
          eligibleSubtotal: new Prisma.Decimal(125),
        }),
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        calculateQuoteBenefits: jest.fn().mockResolvedValue({
          walletAppliedAmount: new Prisma.Decimal(0),
          loyaltyDiscountAmount: new Prisma.Decimal(0),
          loyaltyPointsRedeemed: 0,
          totalAmount: new Prisma.Decimal(125),
        }),
      } as never,
    );

    const result = await service.quoteForCouponValidation(
      {
        uid: 'customer-1',
        tid: 'tenant-1',
        rid: 'restaurant-1',
        role: UserRoleEnum.CUSTOMER,
      },
      {
        branchId: 'branch-1',
        orderType: OrderTypeEnum.DELIVERY,
        items: [
          {
            menuItemId: 'menu-1',
            variationId: 'var-1',
            quantity: 1,
            modifiers: [{ modifierId: 'modifier-cheese', quantity: 1 }],
          },
        ],
        orderTime: '2026-03-24T19:30:00.000Z',
      },
    );

    expect(result.data.items[0].snapshotModifiers).toEqual([
      {
        modifierId: 'modifier-cheese',
        name: 'Extra Cheese',
        quantity: 1,
        unitPrice: 25,
      },
    ]);
    expect(result.data.items[0].unitPrice).toBe(125);
    expect(result.data.subtotal).toBe(125);
  });

  it('accepts grouped modifier selections in quotes', async () => {
    const prisma = {
      branch: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'branch-1',
          tenantId: 'tenant-1',
          restaurantId: 'restaurant-1',
          settings: {
            allowedOrderTypes: ['DELIVERY'],
            allowedPaymentMethods: ['COD'],
            deliveryConfig: {
              radiusKm: 5,
              minOrderAmount: 0,
              deliveryFee: 0,
              isFreeDelivery: false,
              freeDeliveryThreshold: 0,
            },
            taxation: { taxPercentage: 0 },
          },
        }),
      },
      menuItem: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'menu-1',
          name: 'Zingory cheese',
          restaurantId: 'restaurant-1',
          isRequired: true,
          minSelect: 1,
          maxSelect: 2,
          pricingMode: 'SINGLE',
          basePrice: new Prisma.Decimal(100),
          deliveryPriceAdjustment: new Prisma.Decimal(0),
          takeawayPriceAdjustment: new Prisma.Decimal(0),
          depositAmount: new Prisma.Decimal(0),
          category: {
            id: 'cat-1',
            variations: [
              {
                id: 'var-1',
                name: 'Large',
                price: new Prisma.Decimal(100),
                itemPriceOverrides: [],
                modifierPriceOverrides: [
                  {
                    modifierId: 'modifier-cheese',
                    priceDelta: new Prisma.Decimal(25),
                    modifier: {
                      id: 'modifier-cheese',
                      name: 'Extra Cheese',
                      priceDelta: new Prisma.Decimal(0),
                      itemPriceOverrides: [],
                      variationPriceOverrides: [],
                    },
                  },
                ],
              },
            ],
          },
          variations: [],
          modifierLinks: [
            {
              selectionType: 'MULTIPLE',
              minSelect: 0,
              maxSelect: 2,
              modifierGroup: {
                id: 'group-cheese',
                name: 'Cheese',
                minSelect: 0,
                maxSelect: 2,
                includedSelect: 1,
                isRequired: false,
                modifierLinks: [
                  {
                    modifier: {
                      id: 'modifier-cheese',
                      name: 'Extra Cheese',
                      priceDelta: new Prisma.Decimal(25),
                      itemPriceOverrides: [],
                      variationPriceOverrides: [],
                    },
                  },
                ],
              },
            },
          ],
          modifierPriceOverrides: [],
          branchOverrides: [],
        }),
      },
      address: { findFirst: jest.fn() },
      user: { findFirst: jest.fn() },
    };
    const service = new OrdersService(
      prisma as never,
      {} as never,
      {
        validateForCheckout: jest.fn().mockResolvedValue({
          coupon: null,
          discountAmount: new Prisma.Decimal(0),
          eligibleSubtotal: new Prisma.Decimal(150),
        }),
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        calculateQuoteBenefits: jest.fn().mockResolvedValue({
          walletAppliedAmount: new Prisma.Decimal(0),
          loyaltyDiscountAmount: new Prisma.Decimal(0),
          loyaltyPointsRedeemed: 0,
          totalAmount: new Prisma.Decimal(150),
        }),
      } as never,
    );

    const result = await service.quoteForCouponValidation(
      {
        uid: 'customer-1',
        tid: 'tenant-1',
        rid: 'restaurant-1',
        role: UserRoleEnum.CUSTOMER,
      },
      {
        branchId: 'branch-1',
        orderType: OrderTypeEnum.DELIVERY,
        items: [
          {
            menuItemId: 'menu-1',
            variationId: 'var-1',
            quantity: 1,
            modifierSelections: [
              {
                modifierGroupId: 'group-cheese',
                modifiers: [{ modifierId: 'modifier-cheese', quantity: 2 }],
              },
            ],
          },
        ],
        orderTime: '2026-03-24T19:30:00.000Z',
      },
    );

    expect(result.data.items[0].snapshotModifiers).toEqual([
      {
        chargedQuantity: 1,
        includedQuantity: 1,
        modifierId: 'modifier-cheese',
        name: 'Extra Cheese',
        quantity: 2,
        unitPrice: 25,
      },
    ]);
    expect(result.data.items[0].unitPrice).toBe(125);
    expect(result.data.subtotal).toBe(125);
  });

  it('scopes grouped modifier limits per cart line when standalone and deal rows share the same item', async () => {
    const crabItem = {
      id: 'item-crab',
      name: '40. CRAB',
      restaurantId: 'restaurant-1',
      isRequired: false,
      minSelect: 0,
      maxSelect: 1,
      pricingMode: 'SINGLE',
      basePrice: new Prisma.Decimal(10),
      deliveryPriceAdjustment: new Prisma.Decimal(0),
      takeawayPriceAdjustment: new Prisma.Decimal(0),
      depositAmount: new Prisma.Decimal(0),
      category: { id: 'cat-1', variations: [], modifierLinks: [] },
      variations: [],
      modifierLinks: [
        {
          modifierGroup: {
            id: 'group-crab-addons',
            name: 'CRAB Add-ons',
            minSelect: 0,
            maxSelect: 2,
            isRequired: false,
            modifierLinks: [
              {
                modifier: {
                  id: 'modifier-mayo',
                  name: 'Mayo',
                  priceDelta: new Prisma.Decimal(1),
                  itemPriceOverrides: [],
                  variationPriceOverrides: [],
                },
              },
              {
                modifier: {
                  id: 'modifier-garlic',
                  name: 'Garlic',
                  priceDelta: new Prisma.Decimal(1),
                  itemPriceOverrides: [],
                  variationPriceOverrides: [],
                },
              },
              {
                modifier: {
                  id: 'modifier-default',
                  name: 'Default sauce',
                  priceDelta: new Prisma.Decimal(0),
                  itemPriceOverrides: [],
                  variationPriceOverrides: [],
                },
              },
            ],
          },
        },
      ],
      modifierPriceOverrides: [],
      branchOverrides: [],
    };
    const prisma = {
      branch: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'branch-1',
          tenantId: 'tenant-1',
          restaurantId: 'restaurant-1',
          settings: {
            allowedOrderTypes: ['DELIVERY'],
            allowedPaymentMethods: ['COD'],
            deliveryConfig: {
              radiusKm: 5,
              minOrderAmount: 0,
              deliveryFee: 0,
              isFreeDelivery: false,
              freeDeliveryThreshold: 0,
            },
            taxation: { taxPercentage: 0 },
          },
        }),
      },
      menuItem: { findFirst: jest.fn().mockResolvedValue(crabItem) },
      address: { findFirst: jest.fn() },
      user: { findFirst: jest.fn() },
    };
    const service = new OrdersService(
      prisma as never,
      {} as never,
      {
        validateForCheckout: jest.fn().mockResolvedValue({
          coupon: null,
          discountAmount: new Prisma.Decimal(0),
          eligibleSubtotal: new Prisma.Decimal(23),
        }),
        findBestAutoApplyPromotion: jest.fn().mockResolvedValue(null),
        isActiveFixedPriceDealItem: jest.fn().mockResolvedValue(true),
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        calculateQuoteBenefits: jest.fn().mockResolvedValue({
          walletAppliedAmount: new Prisma.Decimal(0),
          loyaltyDiscountAmount: new Prisma.Decimal(0),
          loyaltyPointsRedeemed: 0,
          totalAmount: new Prisma.Decimal(23),
        }),
      } as never,
    );

    const result = await service.quoteForCouponValidation(
      {
        uid: 'customer-1',
        tid: 'tenant-1',
        rid: 'restaurant-1',
        role: UserRoleEnum.CUSTOMER,
      },
      {
        branchId: 'branch-1',
        orderType: OrderTypeEnum.DELIVERY,
        items: [
          {
            menuItemId: 'item-crab',
            quantity: 1,
            modifierSelections: [
              {
                modifierGroupId: 'group-crab-addons',
                modifiers: [
                  { modifierId: 'modifier-mayo', quantity: 1 },
                  { modifierId: 'modifier-garlic', quantity: 1 },
                ],
              },
            ],
          },
          {
            menuItemId: 'item-crab',
            dealId: 'angebot-2',
            quantity: 1,
            modifierSelections: [
              {
                modifierGroupId: 'group-crab-addons',
                modifiers: [{ modifierId: 'modifier-default', quantity: 1 }],
              },
            ],
          },
        ],
        orderTime: '2026-03-24T19:30:00.000Z',
      },
    );

    expect(result.data.items).toHaveLength(2);
    expect(result.data.items[0].snapshotModifiers).toHaveLength(2);
    expect(result.data.items[1]).toEqual(
      expect.objectContaining({
        dealId: 'angebot-2',
        snapshotModifiers: [
          expect.objectContaining({ modifierId: 'modifier-default' }),
        ],
      }),
    );
  });

  it('rejects a single grouped modifier line above its group maxSelect', () => {
    const assertionService = new OrdersService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const assertModifierSelectionLimits = (
      assertionService as unknown as {
        assertModifierSelectionLimits: (
          item: {
            id: string;
            name?: string;
            modifierLinks: Array<{
              modifierGroup: {
                id: string;
                name: string;
                minSelect: number;
                maxSelect: number;
                isRequired: boolean;
                modifierLinks: Array<{ modifier: { id: string } }>;
              };
            }>;
            modifierPriceOverrides?: Array<never>;
          },
          modifiers: Array<{ modifierId: string; quantity?: number }>,
          modifierSelections: Array<{
            modifierGroupId: string;
            modifiers: Array<{ modifierId: string; quantity?: number }>;
          }>,
        ) => void;
      }
    ).assertModifierSelectionLimits.bind(assertionService);

    expect(() =>
      assertModifierSelectionLimits(
        {
          id: 'item-crab',
          name: '40. CRAB',
          modifierLinks: [
            {
              modifierGroup: {
                id: 'group-crab-addons',
                name: 'CRAB Add-ons',
                minSelect: 0,
                maxSelect: 2,
                isRequired: false,
                modifierLinks: [
                  { modifier: { id: 'modifier-mayo' } },
                  { modifier: { id: 'modifier-garlic' } },
                  { modifier: { id: 'modifier-default' } },
                ],
              },
            },
          ],
          modifierPriceOverrides: [],
        },
        [
          { modifierId: 'modifier-mayo', quantity: 1 },
          { modifierId: 'modifier-garlic', quantity: 1 },
          { modifierId: 'modifier-default', quantity: 1 },
        ],
        [
          {
            modifierGroupId: 'group-crab-addons',
            modifiers: [
              { modifierId: 'modifier-mayo', quantity: 1 },
              { modifierId: 'modifier-garlic', quantity: 1 },
              { modifierId: 'modifier-default', quantity: 1 },
            ],
          },
        ],
      ),
    ).toThrow('CRAB Add-ons allows at most 2 modifier selection(s)');
  });

  it('uses item-specific modifier group limits at checkout', () => {
    const assertionService = new OrdersService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const assertGroupedModifierSelectionLimits = (
      assertionService as unknown as {
        assertGroupedModifierSelectionLimits: (
          item: unknown,
          selections: unknown[],
        ) => void;
      }
    ).assertGroupedModifierSelectionLimits.bind(assertionService);
    const item = {
      id: 'pizza-1',
      name: 'Pizza Chicken',
      modifierLinks: [
        {
          selectionType: 'MULTIPLE',
          minSelect: 0,
          maxSelect: 2,
          modifierGroup: {
            id: 'pizza-rand',
            name: 'Pizza Rand',
            minSelect: 0,
            maxSelect: 1,
            isRequired: false,
            modifierLinks: [
              { modifier: { id: 'cheese-rand' } },
              { modifier: { id: 'salami-rand' } },
            ],
          },
        },
      ],
    };

    expect(() =>
      assertGroupedModifierSelectionLimits(item, [
        {
          modifierGroupId: 'pizza-rand',
          modifiers: [
            { modifierId: 'cheese-rand', quantity: 1 },
            { modifierId: 'salami-rand', quantity: 1 },
          ],
        },
      ]),
    ).not.toThrow();
  });

  it('rejects free order item modifier selections above one', async () => {
    const prisma = {
      branch: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'branch-1',
          tenantId: 'tenant-1',
          restaurantId: 'restaurant-1',
          settings: {
            allowedOrderTypes: ['DELIVERY'],
            allowedPaymentMethods: ['COD'],
            deliveryConfig: {
              radiusKm: 5,
              minOrderAmount: 0,
              deliveryFee: 0,
              isFreeDelivery: false,
              freeDeliveryThreshold: 0,
            },
            taxation: { taxPercentage: 0 },
          },
        }),
      },
      menuItem: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'menu-1',
          name: 'Burger',
          restaurantId: 'restaurant-1',
          isRequired: false,
          minSelect: 0,
          maxSelect: null,
          pricingMode: 'SINGLE',
          basePrice: new Prisma.Decimal(100),
          deliveryPriceAdjustment: new Prisma.Decimal(0),
          takeawayPriceAdjustment: new Prisma.Decimal(0),
          depositAmount: new Prisma.Decimal(0),
          category: { id: 'cat-1', variations: [], modifierLinks: [] },
          variations: [],
          modifierLinks: [
            {
              modifierGroup: {
                id: 'group-1',
                name: 'Sauces',
                minSelect: 0,
                maxSelect: 99,
                isRequired: false,
                modifierLinks: [
                  {
                    modifier: {
                      id: 'modifier-1',
                      name: 'Sauce 1',
                      priceDelta: new Prisma.Decimal(0),
                      itemPriceOverrides: [],
                      variationPriceOverrides: [],
                    },
                  },
                  {
                    modifier: {
                      id: 'modifier-2',
                      name: 'Sauce 2',
                      priceDelta: new Prisma.Decimal(0),
                      itemPriceOverrides: [],
                      variationPriceOverrides: [],
                    },
                  },
                ],
              },
            },
          ],
          modifierPriceOverrides: [],
          branchOverrides: [],
        }),
      },
      address: { findFirst: jest.fn() },
      user: { findFirst: jest.fn() },
    };
    const service = new OrdersService(
      prisma as never,
      {} as never,
      { validateForCheckout: jest.fn() } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(
      service.quoteForCouponValidation(
        {
          uid: 'customer-1',
          tid: 'tenant-1',
          rid: 'restaurant-1',
          role: UserRoleEnum.CUSTOMER,
        },
        {
          branchId: 'branch-1',
          orderType: OrderTypeEnum.DELIVERY,
          items: [
            {
              menuItemId: 'menu-1',
              quantity: 1,
              modifiers: [
                { modifierId: 'modifier-1', quantity: 1 },
                { modifierId: 'modifier-2', quantity: 1 },
              ],
            },
          ],
          orderTime: '2026-03-24T19:30:00.000Z',
        },
      ),
    ).rejects.toThrow('Burger allows at most 1 modifier selection(s)');
  });

  it('quotes ready-made deal items without requiring modifiers', async () => {
    const prisma = {
      branch: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'branch-1',
          tenantId: 'tenant-1',
          restaurantId: 'restaurant-1',
          settings: {
            allowedOrderTypes: ['DELIVERY'],
            allowedPaymentMethods: ['COD'],
            deliveryConfig: {
              radiusKm: 5,
              minOrderAmount: 0,
              deliveryFee: 0,
              isFreeDelivery: false,
              freeDeliveryThreshold: 0,
            },
            taxation: { taxPercentage: 0 },
          },
        }),
      },
      menuItem: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'menu-1',
          name: 'Burger',
          restaurantId: 'restaurant-1',
          isRequired: true,
          minSelect: 1,
          maxSelect: 2,
          pricingMode: 'SINGLE',
          basePrice: new Prisma.Decimal(100),
          deliveryPriceAdjustment: new Prisma.Decimal(0),
          takeawayPriceAdjustment: new Prisma.Decimal(0),
          depositAmount: new Prisma.Decimal(0),
          category: { id: 'cat-1', variations: [], modifierLinks: [] },
          variations: [],
          modifierLinks: [],
          modifierPriceOverrides: [],
          branchOverrides: [],
        }),
      },
      address: { findFirst: jest.fn() },
      user: { findFirst: jest.fn() },
    };
    const couponsService = {
      validateForCheckout: jest.fn(),
      findBestAutoApplyPromotion: jest.fn().mockResolvedValue(null),
      isActiveFixedPriceDealItem: jest.fn().mockResolvedValue(true),
    };
    const service = new OrdersService(
      prisma as never,
      {} as never,
      couponsService as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        calculateQuoteBenefits: jest.fn().mockResolvedValue({
          walletAppliedAmount: new Prisma.Decimal(0),
          loyaltyDiscountAmount: new Prisma.Decimal(0),
          loyaltyPointsRedeemed: 0,
          totalAmount: new Prisma.Decimal(100),
        }),
      } as never,
    );

    const result = await service.quoteForCouponValidation(
      {
        uid: 'customer-1',
        tid: 'tenant-1',
        rid: 'restaurant-1',
        role: UserRoleEnum.CUSTOMER,
      },
      {
        branchId: 'branch-1',
        orderType: OrderTypeEnum.DELIVERY,
        items: [
          {
            menuItemId: 'menu-1',
            dealId: 'deal-1',
            quantity: 1,
          },
        ],
        orderTime: '2026-03-24T19:30:00.000Z',
      },
    );

    expect(couponsService.isActiveFixedPriceDealItem).toHaveBeenCalledWith(
      'restaurant-1',
      'branch-1',
      'deal-1',
      'menu-1',
    );
    expect(result.data.items[0]).toEqual(
      expect.objectContaining({
        menuItemId: 'menu-1',
        dealId: 'deal-1',
        snapshotModifiers: [],
      }),
    );
  });

  it('quotes ready-made deal items without requiring attached modifiers', async () => {
    const prisma = {
      branch: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'branch-1',
          tenantId: 'tenant-1',
          restaurantId: 'restaurant-1',
          settings: {
            allowedOrderTypes: ['DELIVERY'],
            allowedPaymentMethods: ['COD'],
            deliveryConfig: {
              radiusKm: 5,
              minOrderAmount: 0,
              deliveryFee: 0,
              isFreeDelivery: false,
              freeDeliveryThreshold: 0,
            },
            taxation: { taxPercentage: 0 },
          },
        }),
      },
      menuItem: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'menu-1',
          name: 'Burger Deal',
          restaurantId: 'restaurant-1',
          isRequired: false,
          minSelect: 0,
          maxSelect: 1,
          pricingMode: 'SINGLE',
          basePrice: new Prisma.Decimal(100),
          deliveryPriceAdjustment: new Prisma.Decimal(0),
          takeawayPriceAdjustment: new Prisma.Decimal(0),
          depositAmount: new Prisma.Decimal(0),
          category: { id: 'cat-1', variations: [], modifierLinks: [] },
          variations: [],
          modifierLinks: [],
          modifierPriceOverrides: [
            {
              modifierId: 'modifier-cola',
              priceDelta: new Prisma.Decimal(25),
              isRequired: true,
              modifier: {
                id: 'modifier-cola',
                name: 'Cola',
                priceDelta: new Prisma.Decimal(0),
              },
            },
          ],
          branchOverrides: [],
        }),
      },
      address: { findFirst: jest.fn() },
      user: { findFirst: jest.fn() },
    };
    const couponsService = {
      validateForCheckout: jest.fn(),
      findBestAutoApplyPromotion: jest.fn().mockResolvedValue(null),
      isActiveFixedPriceDealItem: jest.fn().mockResolvedValue(true),
    };
    const service = new OrdersService(
      prisma as never,
      {} as never,
      couponsService as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        calculateQuoteBenefits: jest.fn().mockResolvedValue({
          walletAppliedAmount: new Prisma.Decimal(0),
          loyaltyDiscountAmount: new Prisma.Decimal(0),
          loyaltyPointsRedeemed: 0,
          totalAmount: new Prisma.Decimal(125),
        }),
      } as never,
    );

    const result = await service.quoteForCouponValidation(
      {
        uid: 'customer-1',
        tid: 'tenant-1',
        rid: 'restaurant-1',
        role: UserRoleEnum.CUSTOMER,
      },
      {
        branchId: 'branch-1',
        orderType: OrderTypeEnum.DELIVERY,
        items: [
          {
            menuItemId: 'menu-1',
            dealId: 'deal-1',
            quantity: 1,
          },
        ],
        orderTime: '2026-03-24T19:30:00.000Z',
      },
    );

    expect(result.data.items[0]).toEqual(
      expect.objectContaining({
        dealId: 'deal-1',
        unitPrice: 100,
        snapshotModifiers: [],
      }),
    );

    const customizedResult = await service.quoteForCouponValidation(
      {
        uid: 'customer-1',
        tid: 'tenant-1',
        rid: 'restaurant-1',
        role: UserRoleEnum.CUSTOMER,
      },
      {
        branchId: 'branch-1',
        orderType: OrderTypeEnum.DELIVERY,
        items: [
          {
            menuItemId: 'menu-1',
            dealId: 'deal-1',
            quantity: 1,
            modifiers: [{ modifierId: 'modifier-cola', quantity: 1 }],
          },
        ],
        orderTime: '2026-03-24T19:30:00.000Z',
      },
    );

    expect(customizedResult.data.items[0]).toEqual(
      expect.objectContaining({
        dealId: 'deal-1',
        unitPrice: 125,
        lineTotal: 125,
        snapshotModifiers: [
          expect.objectContaining({
            modifierId: 'modifier-cola',
            quantity: 1,
            unitPrice: 25,
          }),
        ],
      }),
    );
  });

  it('rejects order item quantity above item maxQuantity', async () => {
    const prisma = {
      branch: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'branch-1',
          tenantId: 'tenant-1',
          restaurantId: 'restaurant-1',
          settings: {
            allowedOrderTypes: ['DELIVERY'],
            allowedPaymentMethods: ['COD'],
            deliveryConfig: {
              radiusKm: 5,
              minOrderAmount: 0,
              deliveryFee: 0,
              isFreeDelivery: false,
              freeDeliveryThreshold: 0,
            },
            taxation: { taxPercentage: 0 },
          },
        }),
      },
      menuItem: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'menu-1',
          name: 'Burger',
          restaurantId: 'restaurant-1',
          isRequired: false,
          minSelect: 0,
          maxSelect: null,
          minQuantity: 1,
          maxQuantity: 2,
          pricingMode: 'SINGLE',
          basePrice: new Prisma.Decimal(100),
          deliveryPriceAdjustment: new Prisma.Decimal(0),
          takeawayPriceAdjustment: new Prisma.Decimal(0),
          depositAmount: new Prisma.Decimal(0),
          category: { id: 'cat-1', variations: [], modifierLinks: [] },
          variations: [],
          modifierLinks: [],
          modifierPriceOverrides: [],
          branchOverrides: [],
        }),
      },
      address: { findFirst: jest.fn() },
      user: { findFirst: jest.fn() },
    };
    const service = new OrdersService(
      prisma as never,
      {} as never,
      { validateForCheckout: jest.fn() } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(
      service.quoteForCouponValidation(
        {
          uid: 'customer-1',
          tid: 'tenant-1',
          rid: 'restaurant-1',
          role: UserRoleEnum.CUSTOMER,
        },
        {
          branchId: 'branch-1',
          orderType: OrderTypeEnum.DELIVERY,
          items: [{ menuItemId: 'menu-1', quantity: 3 }],
          orderTime: '2026-03-24T19:30:00.000Z',
        },
      ),
    ).rejects.toThrow('Burger allows at most 2 item(s)');
  });
});

describe('OrdersService - branch address lookup', () => {
  it('prefers active branch addresses that already have coordinates', async () => {
    const addressFindFirstCalls: unknown[] = [];
    const addressFindFirst = jest.fn().mockImplementation((args: unknown) => {
      addressFindFirstCalls.push(args);

      return addressFindFirstCalls.length === 1
        ? {
            lat: new Prisma.Decimal('31.5204'),
            lng: new Prisma.Decimal('74.3587'),
          }
        : {
            lat: new Prisma.Decimal('31.5205'),
            lng: new Prisma.Decimal('74.3588'),
          };
    });
    const prisma = {
      address: {
        findFirst: addressFindFirst,
      },
    };
    const service = new OrdersService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const fn = (
      service as unknown as {
        resolveDeliveryFeeForAddress: (
          customerId: string,
          deliveryAddressId: string,
          branchId: string,
          deliveryConfig: {
            mode: 'RADIUS';
            radiusKm: number;
            deliveryFee: number;
            minOrderAmount: number;
            isFreeDelivery: boolean;
            freeDeliveryThreshold: number;
            zones: [];
            postalCodeRules: [];
          },
          subtotal: Prisma.Decimal,
        ) => Promise<Prisma.Decimal>;
      }
    ).resolveDeliveryFeeForAddress;

    await expect(
      fn.call(
        service,
        'customer-1',
        'address-1',
        'branch-1',
        {
          mode: 'RADIUS',
          radiusKm: 10,
          deliveryFee: 120,
          minOrderAmount: 0,
          isFreeDelivery: false,
          freeDeliveryThreshold: 0,
          zones: [],
          postalCodeRules: [],
        },
        new Prisma.Decimal(500),
      ),
    ).resolves.toEqual({
      fee: new Prisma.Decimal(120),
      minOrderAmount: 0,
      freeDeliveryThreshold: null,
    });

    const secondCall = addressFindFirstCalls[1] as {
      where: {
        refType: string;
        referenceId: string;
        isActive: boolean;
        deletedAt: null;
        lat: { not: null };
        lng: { not: null };
      };
      orderBy: { updatedAt: 'desc' };
    };

    expect(secondCall).toMatchObject({
      where: {
        refType: 'BRANCH',
        referenceId: 'branch-1',
        isActive: true,
        deletedAt: null,
        lat: { not: null },
        lng: { not: null },
      },
      orderBy: { updatedAt: 'desc' },
    });
  });
});

describe('OrdersService - response mapping', () => {
  let service: OrdersService;

  beforeEach(() => {
    service = new OrdersService(
      {
        menuItem: {
          findMany: jest.fn().mockResolvedValue([]),
        },
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
  });

  it('marks list responses originating from group orders with nested participant items', async () => {
    const menuItemFindMany = (
      service as unknown as {
        ordersDataRepository: { menuItem: { findMany: jest.Mock } };
      }
    ).ordersDataRepository.menuItem.findMany;

    menuItemFindMany.mockResolvedValue([
      {
        id: 'menu-1',
        restaurantId: 'restaurant-1',
        categoryId: 'cat-1',
        name: 'Burger',
        slug: 'burger',
        description: null,
        imageUrl: 'https://example.com/burger.png',
        sku: 'SKU-1',
        basePrice: new Prisma.Decimal(500),
        prepTimeMinutes: 10,
        dietaryFlags: [],
        allergenFlags: [],
        isActive: true,
        deletedAt: null,
        createdAt: new Date('2026-04-01T00:00:00.000Z'),
        updatedAt: new Date('2026-04-01T00:00:00.000Z'),
        category: { id: 'cat-1', name: 'Burgers', imageUrl: null },
        variations: [],
        modifierLinks: [],
        branchOverrides: [],
      },
    ]);

    const result = await (
      service as unknown as {
        toOrderListResponse: (
          order: Record<string, unknown>,
        ) => Promise<Record<string, unknown>>;
      }
    ).toOrderListResponse({
      id: 'order-1',
      branchId: 'branch-1',
      customerId: 'customer-1',
      orderType: 'DELIVERY',
      paymentMethod: 'COD',
      orderTime: null,
      isScheduled: false,
      status: 'PLACED',
      paymentStatus: 'PENDING',
      subtotal: new Prisma.Decimal(500),
      taxAmount: new Prisma.Decimal(0),
      deliveryFee: new Prisma.Decimal(100),
      discountAmount: new Prisma.Decimal(50),
      totalAmount: new Prisma.Decimal(550),
      customerNote: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      restaurant: {
        id: 'restaurant-1',
        name: 'Restaurant',
        slug: 'restaurant',
        logoUrl: null,
        coverImage: null,
      },
      branch: { id: 'branch-1', name: 'Main', coverImage: null },
      coupon: null,
      customer: {
        id: 'customer-1',
        email: 'customer@test.com',
        profile: null,
      },
      deliveryAddress: {
        id: 'address-1',
        street: 'Main Street',
        area: 'House 12',
        postalCode: '54000',
        city: 'Lahore',
        state: 'Punjab',
        country: 'PK',
        lat: new Prisma.Decimal('31.5204'),
        lng: new Prisma.Decimal('74.3587'),
      },
      deliveryman: null,
      sourceGroupOrder: {
        id: 'group-session-1',
        inviteCode: 'INVITE123',
        hostUserId: 'customer-1',
        status: 'CHECKED_OUT',
        participants: [
          {
            id: 'participant-1',
            userId: 'customer-1',
            isHost: true,
            status: 'ACTIVE',
            joinedAt: new Date('2026-04-01T06:00:00.000Z'),
            leftAt: null,
            user: {
              id: 'customer-1',
              email: 'customer@test.com',
              isGuest: false,
              profile: {
                firstName: 'Bilal',
                lastName: 'Shah',
                phone: '03001234567',
                avatarUrl: null,
              },
            },
          },
        ],
        items: [
          {
            id: 'group-item-1',
            participantId: 'participant-1',
            menuItemId: 'menu-1',
            variationId: null,
            quantity: 1,
            note: 'no mayo',
            modifiers: [],
            createdAt: new Date('2026-04-01T06:05:00.000Z'),
            updatedAt: new Date('2026-04-01T06:05:00.000Z'),
          },
        ],
      },
      items: [],
    });

    expect(result.isGroupOrder).toBe(true);
    expect(result.groupOrderSessionId).toBe('group-session-1');
    expect(result.groupOrderInviteCode).toBe('INVITE123');
    expect(result.deliveryAddress).toEqual({
      id: 'address-1',
      street: 'Main Street',
      area: 'House 12',
      postalCode: '54000',
      city: 'Lahore',
      state: 'Punjab',
      country: 'PK',
      houseNumber: 'House 12',
      lat: 31.5204,
      lng: 74.3587,
    });
    expect(result.participantCount).toBe(1);
    expect(result.participants).toEqual([
      {
        id: 'participant-1',
        userId: 'customer-1',
        isHost: true,
        status: 'ACTIVE',
        joinedAt: new Date('2026-04-01T06:00:00.000Z'),
        leftAt: null,
        user: {
          id: 'customer-1',
          email: 'customer@test.com',
          isGuest: false,
          firstName: 'Bilal',
          lastName: 'Shah',
          phone: '03001234567',
          avatarUrl: null,
        },
        items: [
          {
            id: 'group-item-1',
            menuItemId: 'menu-1',
            variationId: '',
            quantity: 1,
            note: 'no mayo',
            modifiers: [],
            createdAt: new Date('2026-04-01T06:05:00.000Z'),
            updatedAt: new Date('2026-04-01T06:05:00.000Z'),
            menuItem: {
              id: 'menu-1',
              restaurantId: 'restaurant-1',
              categoryId: 'cat-1',
              name: 'Burger',
              slug: 'burger',
              description: null,
              imageUrl: 'https://example.com/burger.png',
              sku: 'SKU-1',
              basePrice: new Prisma.Decimal(500),
              prepTimeMinutes: 10,
              dietaryFlags: [],
              allergenFlags: [],
              isActive: true,
              deletedAt: null,
              createdAt: new Date('2026-04-01T00:00:00.000Z'),
              updatedAt: new Date('2026-04-01T00:00:00.000Z'),
              category: {
                id: 'cat-1',
                name: 'Burgers',
                imageUrl: null,
              },
              variations: [],
              modifierLinks: [],
              branchOverrides: [],
            },
          },
        ],
      },
    ]);
  });

  it('includes group-order participants with nested participant items in details responses', async () => {
    const menuItemFindMany = (
      service as unknown as {
        ordersDataRepository: { menuItem: { findMany: jest.Mock } };
      }
    ).ordersDataRepository.menuItem.findMany;

    menuItemFindMany.mockResolvedValue([
      {
        id: 'menu-1',
        restaurantId: 'restaurant-1',
        categoryId: 'cat-1',
        name: 'Burger',
        slug: 'burger',
        description: null,
        imageUrl: 'https://example.com/burger.png',
        sku: 'SKU-1',
        basePrice: new Prisma.Decimal(500),
        prepTimeMinutes: 10,
        dietaryFlags: [],
        allergenFlags: [],
        isActive: true,
        deletedAt: null,
        createdAt: new Date('2026-04-01T00:00:00.000Z'),
        updatedAt: new Date('2026-04-01T00:00:00.000Z'),
        category: { id: 'cat-1', name: 'Burgers', imageUrl: null },
        variations: [],
        modifierLinks: [],
        branchOverrides: [],
      },
    ]);

    const result = await (
      service as unknown as {
        toOrderDetailsResponse: (
          order: Record<string, unknown>,
        ) => Promise<Record<string, unknown>>;
      }
    ).toOrderDetailsResponse({
      id: 'order-1',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      customerId: 'customer-1',
      couponId: null,
      deliveryAddressId: null,
      deliverymanId: null,
      orderType: 'DELIVERY',
      paymentMethod: 'COD',
      orderTime: null,
      isScheduled: false,
      status: 'PLACED',
      paymentStatus: 'PENDING',
      subtotal: new Prisma.Decimal(500),
      taxAmount: new Prisma.Decimal(0),
      deliveryFee: new Prisma.Decimal(100),
      discountAmount: new Prisma.Decimal(50),
      totalAmount: new Prisma.Decimal(550),
      customerNote: null,
      assignedAt: null,
      deliveredAt: null,
      paidAt: null,
      cancelledAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      restaurant: {
        id: 'restaurant-1',
        name: 'Restaurant',
        slug: 'restaurant',
        logoUrl: null,
        coverImage: null,
      },
      branch: { id: 'branch-1', name: 'Main', coverImage: null },
      coupon: null,
      customer: {
        id: 'customer-1',
        email: 'customer@test.com',
        profile: null,
      },
      deliveryAddress: null,
      deliveryman: null,
      transactions: [],
      sourceGroupOrder: {
        id: 'group-session-1',
        inviteCode: 'INVITE123',
        hostUserId: 'customer-1',
        status: 'CHECKED_OUT',
        participants: [
          {
            id: 'participant-1',
            userId: 'customer-1',
            isHost: true,
            status: 'ACTIVE',
            joinedAt: new Date('2026-04-01T06:00:00.000Z'),
            leftAt: null,
            user: {
              id: 'customer-1',
              email: 'customer@test.com',
              isGuest: false,
              profile: {
                firstName: 'Bilal',
                lastName: 'Shah',
                phone: '03001234567',
                avatarUrl: null,
              },
            },
          },
        ],
        items: [
          {
            id: 'group-item-1',
            participantId: 'participant-1',
            menuItemId: 'menu-1',
            variationId: null,
            quantity: 1,
            note: 'no mayo',
            modifiers: [],
            createdAt: new Date('2026-04-01T06:05:00.000Z'),
            updatedAt: new Date('2026-04-01T06:05:00.000Z'),
          },
        ],
      },
      items: [
        {
          id: 'item-1',
          menuItemId: 'menu-1',
          menuItemName: 'Burger',
          variationId: null,
          variationName: null,
          unitPrice: new Prisma.Decimal(500),
          depositAmount: new Prisma.Decimal(0),
          quantity: 1,
          lineTotal: new Prisma.Decimal(500),
          note: null,
          snapshotModifiers: [],
          menuItem: {
            id: 'menu-1',
            slug: 'burger',
            imageUrl: 'https://example.com/burger.png',
            category: { id: 'cat-1', name: 'Burgers', imageUrl: null },
          },
        },
      ],
    });

    expect(result.isGroupOrder).toBe(true);
    expect(result.groupOrderSessionId).toBe('group-session-1');
    expect(result.groupOrderInviteCode).toBe('INVITE123');
    expect(result.participantCount).toBe(1);
    expect(result.itemCount).toBe(1);
    expect(result.participants).toEqual([
      {
        id: 'participant-1',
        userId: 'customer-1',
        isHost: true,
        status: 'ACTIVE',
        joinedAt: new Date('2026-04-01T06:00:00.000Z'),
        leftAt: null,
        user: {
          id: 'customer-1',
          email: 'customer@test.com',
          isGuest: false,
          firstName: 'Bilal',
          lastName: 'Shah',
          phone: '03001234567',
          avatarUrl: null,
        },
        items: [
          {
            id: 'group-item-1',
            menuItemId: 'menu-1',
            variationId: '',
            quantity: 1,
            note: 'no mayo',
            modifiers: [],
            createdAt: new Date('2026-04-01T06:05:00.000Z'),
            updatedAt: new Date('2026-04-01T06:05:00.000Z'),
            menuItem: {
              id: 'menu-1',
              restaurantId: 'restaurant-1',
              categoryId: 'cat-1',
              name: 'Burger',
              slug: 'burger',
              description: null,
              imageUrl: 'https://example.com/burger.png',
              sku: 'SKU-1',
              basePrice: new Prisma.Decimal(500),
              prepTimeMinutes: 10,
              dietaryFlags: [],
              allergenFlags: [],
              isActive: true,
              deletedAt: null,
              createdAt: new Date('2026-04-01T00:00:00.000Z'),
              updatedAt: new Date('2026-04-01T00:00:00.000Z'),
              category: {
                id: 'cat-1',
                name: 'Burgers',
                imageUrl: null,
              },
              variations: [],
              modifierLinks: [],
              branchOverrides: [],
            },
          },
        ],
      },
    ]);
    expect(result.itemsPreview).toEqual([
      {
        id: 'item-1',
        menuItemId: 'menu-1',
        menuItemName: 'Burger',
        imageUrl: 'https://example.com/burger.png',
        variationId: '',
        variationName: null,
        quantity: 1,
        unitPrice: 500,
        depositAmount: 0,
        lineTotal: 500,
        note: null,
        dealId: null,
        itemType: 'ITEM',
        snapshotModifiers: [],
        snapshotSections: [],
      },
    ]);
    expect(result.displayItems).toEqual([
      expect.objectContaining({
        type: 'ITEM',
        dealId: null,
        menuItemId: 'menu-1',
        menuItem: {
          category: { id: 'cat-1', name: 'Burgers', imageUrl: null },
        },
      }),
    ]);
  });

  it('groups deal rows separately from standalone items in order details', async () => {
    const result = await (
      service as unknown as {
        toOrderDetailsResponse: (
          order: Record<string, unknown>,
        ) => Promise<Record<string, unknown>>;
      }
    ).toOrderDetailsResponse({
      id: 'order-1',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      customerId: 'customer-1',
      couponId: null,
      deliveryAddressId: null,
      deliverymanId: null,
      orderType: 'TAKEAWAY',
      paymentMethod: 'COD',
      orderTime: null,
      isScheduled: false,
      status: 'PLACED',
      paymentStatus: 'PENDING',
      subtotal: new Prisma.Decimal(1200),
      taxAmount: new Prisma.Decimal(0),
      deliveryFee: new Prisma.Decimal(0),
      serviceChargeAmount: new Prisma.Decimal(0),
      tipAmount: new Prisma.Decimal(0),
      discountAmount: new Prisma.Decimal(0),
      walletAppliedAmount: new Prisma.Decimal(0),
      loyaltyDiscountAmount: new Prisma.Decimal(0),
      totalAmount: new Prisma.Decimal(1200),
      customerNote: null,
      assignedAt: null,
      deliveredAt: null,
      paidAt: null,
      cancelledAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      restaurant: {
        id: 'restaurant-1',
        name: 'Restaurant',
        slug: 'restaurant',
        logoUrl: null,
        coverImage: null,
      },
      branch: { id: 'branch-1', name: 'Main', coverImage: null, settings: {} },
      coupon: null,
      customer: {
        id: 'customer-1',
        email: 'customer@test.com',
        profile: null,
      },
      deliveryAddress: null,
      deliveryman: null,
      transactions: [],
      sourceGroupOrder: null,
      items: [
        {
          id: 'deal-item-1',
          menuItemId: 'menu-deal-1',
          menuItemName: 'Burger Deal',
          variationId: null,
          variationName: null,
          unitPrice: new Prisma.Decimal(800),
          depositAmount: new Prisma.Decimal(0),
          quantity: 1,
          lineTotal: new Prisma.Decimal(800),
          note: null,
          snapshotModifiers: {
            dealId: 'deal-1',
            dealName: 'Family Feast',
            dealSnapshotVersion: 1,
            dealQuantity: 1,
            dealUnitPrice: 700,
            dealTotal: 700,
            modifiers: [
              {
                modifierId: 'modifier-cola',
                name: 'Large Cola',
                quantity: 1,
                unitPrice: 100,
              },
            ],
          },
          menuItem: {
            id: 'menu-deal-1',
            slug: 'burger-deal',
            imageUrl: null,
            category: { id: 'cat-1', name: 'Deals', imageUrl: null },
          },
        },
        {
          id: 'item-1',
          menuItemId: 'menu-1',
          menuItemName: 'Fries',
          variationId: null,
          variationName: null,
          unitPrice: new Prisma.Decimal(400),
          depositAmount: new Prisma.Decimal(0),
          quantity: 1,
          lineTotal: new Prisma.Decimal(400),
          note: null,
          snapshotModifiers: [],
          menuItem: {
            id: 'menu-1',
            slug: 'fries',
            imageUrl: null,
            category: { id: 'cat-2', name: 'Sides', imageUrl: null },
          },
        },
      ],
    });

    expect(result.itemsPreview).toEqual([
      expect.objectContaining({
        id: 'deal-item-1',
        dealId: 'deal-1',
        itemType: 'DEAL',
        snapshotModifiers: [
          {
            modifierId: 'modifier-cola',
            name: 'Large Cola',
            quantity: 1,
            unitPrice: 100,
          },
        ],
      }),
      expect.objectContaining({
        id: 'item-1',
        dealId: null,
        itemType: 'ITEM',
      }),
    ]);
    expect(result.displayItems).toEqual([
      expect.objectContaining({
        type: 'DEAL',
        dealId: 'deal-1',
        dealName: 'Family Feast',
        quantity: 1,
        dealUnitPrice: null,
        dealTotal: null,
        dealSnapshotComplete: false,
        lineTotal: 800,
        items: [expect.objectContaining({ id: 'deal-item-1' })],
      }),
      expect.objectContaining({
        type: 'ITEM',
        dealId: null,
        id: 'item-1',
      }),
    ]);
  });

  it('marks details responses for normal orders as non-group orders', async () => {
    const result = await (
      service as unknown as {
        toOrderDetailsResponse: (
          order: Record<string, unknown>,
        ) => Promise<Record<string, unknown>>;
      }
    ).toOrderDetailsResponse({
      id: 'order-1',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      customerId: 'customer-1',
      couponId: null,
      deliveryAddressId: null,
      deliverymanId: null,
      orderType: 'TAKEAWAY',
      paymentMethod: 'COD',
      orderTime: null,
      isScheduled: false,
      status: 'PLACED',
      paymentStatus: 'PENDING',
      subtotal: new Prisma.Decimal(500),
      taxAmount: new Prisma.Decimal(0),
      deliveryFee: new Prisma.Decimal(0),
      discountAmount: new Prisma.Decimal(0),
      totalAmount: new Prisma.Decimal(500),
      customerNote: null,
      assignedAt: null,
      deliveredAt: null,
      paidAt: null,
      cancelledAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      restaurant: {
        id: 'restaurant-1',
        name: 'Restaurant',
        slug: 'restaurant',
        logoUrl: null,
        coverImage: null,
      },
      branch: { id: 'branch-1', name: 'Main', coverImage: null },
      coupon: null,
      customer: {
        id: 'customer-1',
        email: 'customer@test.com',
        profile: null,
      },
      deliveryAddress: null,
      deliveryman: null,
      transactions: [],
      sourceGroupOrder: null,
      items: [],
    });

    expect(result.isGroupOrder).toBe(false);
    expect(result.groupOrderSessionId).toBeNull();
    expect(result.groupOrderInviteCode).toBeNull();
    expect(result.availablePaymentMethods).toEqual([
      'COD',
      'CARD_ON_DELIVERY',
      'PAYPAL',
      'WALLET',
    ]);
    expect(result.paymentOptions).toEqual({
      selected: 'COD',
      available: ['COD', 'CARD_ON_DELIVERY', 'PAYPAL', 'WALLET'],
    });
  });
});

describe('OrdersService - admin customer resolution', () => {
  const branch = {
    id: 'branch-1',
    tenantId: 'tenant-1',
    restaurantId: 'restaurant-1',
    settings: {},
  };

  it('lets customers place orders for themselves without lookup', async () => {
    const prisma = {
      user: {
        findFirst: jest.fn(),
      },
    };
    const service = new OrdersService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const result = await (
      service as unknown as {
        resolveQuoteCustomer: (
          user: {
            uid: string;
            role: UserRoleEnum;
            rid?: string;
            tid?: string;
            bid?: string;
          },
          currentBranch: typeof branch,
          requestedCustomerId?: string,
        ) => Promise<{ customerId: string; isGuest: boolean }>;
      }
    ).resolveQuoteCustomer(
      {
        uid: 'customer-1',
        role: UserRoleEnum.CUSTOMER,
        rid: 'restaurant-1',
        tid: 'tenant-1',
      },
      branch,
    );

    expect(result).toEqual({ customerId: 'customer-1', isGuest: false });
    expect(prisma.user.findFirst).not.toHaveBeenCalled();
  });

  it('preserves guest flag from authenticated guest customer context', async () => {
    const service = new OrdersService(
      {
        user: { findFirst: jest.fn() },
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const result = await (
      service as unknown as {
        resolveQuoteCustomer: (
          user: {
            uid: string;
            role: UserRoleEnum;
            rid?: string;
            tid?: string;
            bid?: string;
            isGuest?: boolean;
          },
          currentBranch: typeof branch,
          requestedCustomerId?: string,
        ) => Promise<{ customerId: string; isGuest: boolean }>;
      }
    ).resolveQuoteCustomer(
      {
        uid: 'guest-1',
        role: UserRoleEnum.CUSTOMER,
        rid: 'restaurant-1',
        tid: 'tenant-1',
        isGuest: true,
      },
      branch,
    );

    expect(result).toEqual({ customerId: 'guest-1', isGuest: true });
  });

  it('requires guest contact when guest places an order', () => {
    const service = new OrdersService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    expect(() =>
      (
        service as unknown as {
          assertGuestContactForOrder: (
            user: { role: UserRoleEnum },
            customer: { customerId: string; isGuest: boolean },
            guestContact?: unknown,
            orderType?: string,
          ) => void;
        }
      ).assertGuestContactForOrder(
        { role: UserRoleEnum.CUSTOMER },
        {
          customerId: 'guest-1',
          isGuest: true,
        },
      ),
    ).toThrow('Guest contact details are required to place this order.');
  });

  it('allows internal staff to place takeaway walk-in orders without contact', () => {
    const service = new OrdersService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    expect(() =>
      (
        service as unknown as {
          assertGuestContactForOrder: (
            user: { role: UserRoleEnum },
            customer: { customerId: string; isGuest: boolean },
            guestContact?: unknown,
            orderType?: string,
          ) => void;
        }
      ).assertGuestContactForOrder(
        { role: UserRoleEnum.BRANCH_ADMIN },
        { customerId: 'guest-1', isGuest: true },
        undefined,
        'TAKEAWAY',
      ),
    ).not.toThrow();
  });

  it('allows named internal pickup walk-ins without email', () => {
    const service = new OrdersService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    expect(() =>
      (
        service as unknown as {
          assertGuestContactForOrder: (
            user: { role: UserRoleEnum },
            customer: { customerId: string; isGuest: boolean },
            guestContact?: unknown,
            orderType?: string,
          ) => void;
        }
      ).assertGuestContactForOrder(
        { role: UserRoleEnum.BRANCH_ADMIN },
        { customerId: 'guest-1', isGuest: true },
        {
          firstName: 'Bilal Shah',
          phone: '+49123456789',
          privacyPolicyAccepted: true,
        },
        'TAKEAWAY',
      ),
    ).not.toThrow();
  });

  it('still requires contact for internal guest delivery orders', () => {
    const service = new OrdersService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    expect(() =>
      (
        service as unknown as {
          assertGuestContactForOrder: (
            user: { role: UserRoleEnum },
            customer: { customerId: string; isGuest: boolean },
            guestContact?: unknown,
            orderType?: string,
          ) => void;
        }
      ).assertGuestContactForOrder(
        { role: UserRoleEnum.BRANCH_ADMIN },
        { customerId: 'guest-1', isGuest: true },
        undefined,
        'DELIVERY',
      ),
    ).toThrow('Guest contact details are required to place this order.');
  });

  it('requires privacy policy acceptance when guest places an order', () => {
    const service = new OrdersService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    expect(() =>
      (
        service as unknown as {
          assertGuestContactForOrder: (
            user: { role: UserRoleEnum },
            customer: { customerId: string; isGuest: boolean },
            guestContact?: unknown,
            orderType?: string,
          ) => void;
        }
      ).assertGuestContactForOrder(
        { role: UserRoleEnum.CUSTOMER },
        {
          customerId: 'guest-1',
          isGuest: true,
        },
        {
          email: 'guest@example.com',
          phone: '+923001234567',
          privacyPolicyAccepted: false,
        },
      ),
    ).toThrow('Please accept the privacy policy before placing this order.');
  });

  it('requires email for customer-app guest checkout', () => {
    const service = new OrdersService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    expect(() =>
      (
        service as unknown as {
          assertGuestContactForOrder: (
            user: { role: UserRoleEnum },
            customer: { customerId: string; isGuest: boolean },
            guestContact?: unknown,
            orderType?: string,
          ) => void;
        }
      ).assertGuestContactForOrder(
        { role: UserRoleEnum.CUSTOMER },
        { customerId: 'guest-1', isGuest: true },
        {
          firstName: 'Guest',
          phone: '+49123456789',
          privacyPolicyAccepted: true,
        },
        'TAKEAWAY',
      ),
    ).toThrow('An email address is required to place this guest order.');
  });

  it('stores guest contact consent metadata with privacy policy link', () => {
    const service = new OrdersService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const metadata = (
      service as unknown as {
        toGuestContactMetadata: (
          existingMetadata: unknown,
          dto: {
            email: string;
            phone: string;
            privacyPolicyAccepted: boolean;
          },
          restaurantId: string,
        ) => Record<string, unknown>;
      }
    ).toGuestContactMetadata(
      {},
      {
        email: 'Guest@Example.com',
        phone: '+923001234567',
        privacyPolicyAccepted: true,
      },
      'restaurant-1',
    );

    expect(metadata.guestContact).toMatchObject({
      email: 'guest@example.com',
      phone: '+923001234567',
      privacyPolicyAccepted: true,
      privacyPolicyLink:
        '/api/v1/public-content/privacy-policy?restaurantId=restaurant-1',
    });
    expect(
      (metadata.guestContact as { privacyPolicyAcceptedAt?: unknown })
        .privacyPolicyAcceptedAt,
    ).toEqual(expect.any(String));
  });

  it('stores named walk-in phone metadata without inventing an email', () => {
    const service = new OrdersService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const metadata = (
      service as unknown as {
        toGuestContactMetadata: (
          existingMetadata: unknown,
          dto: { phone: string; privacyPolicyAccepted: boolean },
          restaurantId: string,
        ) => Record<string, unknown>;
      }
    ).toGuestContactMetadata(
      {},
      { phone: '+49123456789', privacyPolicyAccepted: true },
      'restaurant-1',
    );

    expect(metadata.guestContact).toMatchObject({
      phone: '+49123456789',
      privacyPolicyAccepted: true,
    });
    expect(metadata.guestContact).not.toHaveProperty('email');
  });

  it('rejects customer override for another customer', async () => {
    const service = new OrdersService(
      {
        user: { findFirst: jest.fn() },
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(
      (
        service as unknown as {
          resolveQuoteCustomer: (
            user: {
              uid: string;
              role: UserRoleEnum;
              rid?: string;
              tid?: string;
              bid?: string;
            },
            currentBranch: typeof branch,
            requestedCustomerId?: string,
          ) => Promise<{ customerId: string; isGuest: boolean }>;
        }
      ).resolveQuoteCustomer(
        {
          uid: 'customer-1',
          role: UserRoleEnum.CUSTOMER,
          rid: 'restaurant-1',
          tid: 'tenant-1',
        },
        branch,
        'customer-2',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('requires customerId for business admin orders', async () => {
    const service = new OrdersService(
      {
        user: { findFirst: jest.fn() },
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(
      (
        service as unknown as {
          resolveQuoteCustomer: (
            user: {
              uid: string;
              role: UserRoleEnum;
              rid?: string;
              tid?: string;
              bid?: string;
            },
            currentBranch: typeof branch,
            requestedCustomerId?: string,
          ) => Promise<{ customerId: string; isGuest: boolean }>;
        }
      ).resolveQuoteCustomer(
        {
          uid: 'admin-1',
          role: UserRoleEnum.BUSINESS_ADMIN,
          rid: 'restaurant-1',
          tid: 'tenant-1',
          bid: 'branch-1',
        },
        branch,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('allows business admin when customer belongs to same restaurant', async () => {
    const prisma = {
      user: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'customer-1',
          isGuest: false,
        }),
      },
    };
    const service = new OrdersService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const result = await (
      service as unknown as {
        resolveQuoteCustomer: (
          user: {
            uid: string;
            role: UserRoleEnum;
            rid?: string;
            tid?: string;
            bid?: string;
          },
          currentBranch: typeof branch,
          requestedCustomerId?: string,
        ) => Promise<{ customerId: string; isGuest: boolean }>;
      }
    ).resolveQuoteCustomer(
      {
        uid: 'admin-1',
        role: UserRoleEnum.BUSINESS_ADMIN,
        rid: 'restaurant-1',
        tid: 'tenant-1',
        bid: 'branch-1',
      },
      branch,
      'customer-1',
    );

    expect(result).toEqual({ customerId: 'customer-1', isGuest: false });
    expect(prisma.user.findFirst).toHaveBeenCalledWith({
      where: {
        id: 'customer-1',
        tenantId: 'tenant-1',
        restaurantId: 'restaurant-1',
        role: 'CUSTOMER',
        deletedAt: null,
        isActive: true,
      },
      select: {
        id: true,
        isGuest: true,
      },
    });
  });

  it('rejects business admin when customer is outside restaurant scope', async () => {
    const service = new OrdersService(
      {
        user: { findFirst: jest.fn().mockResolvedValue(null) },
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(
      (
        service as unknown as {
          resolveQuoteCustomer: (
            user: {
              uid: string;
              role: UserRoleEnum;
              rid?: string;
              tid?: string;
              bid?: string;
            },
            currentBranch: typeof branch,
            requestedCustomerId?: string,
          ) => Promise<{ customerId: string; isGuest: boolean }>;
        }
      ).resolveQuoteCustomer(
        {
          uid: 'admin-1',
          role: UserRoleEnum.BUSINESS_ADMIN,
          rid: 'restaurant-1',
          tid: 'tenant-1',
          bid: 'branch-1',
        },
        branch,
        'customer-9',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('OrdersService - wallet payment', () => {
  it('keeps restaurant settlement settings separate from checkout methods', async () => {
    const paymentTransactionCreate = jest.fn();
    const ordersRepository = {
      create: jest.fn().mockResolvedValue({
        id: 'order-1',
        tenantId: 'tenant-1',
        status: OrderStatus.PLACED,
        subtotal: new Prisma.Decimal(500),
        taxAmount: new Prisma.Decimal(0),
        deliveryFee: new Prisma.Decimal(0),
        discountAmount: new Prisma.Decimal(0),
        loyaltyDiscountAmount: new Prisma.Decimal(0),
        walletAppliedAmount: new Prisma.Decimal(0),
        totalAmount: new Prisma.Decimal(500),
      }),
      findById: jest.fn().mockResolvedValue({
        id: 'order-1',
        status: OrderStatus.PLACED,
        branch: { settings: { automation: { autoAcceptOrders: false } } },
      }),
    };
    const prisma = {
      globalSetting: {
        findUnique: jest.fn().mockResolvedValue({
          paymentMethods: [
            {
              code: PaymentMethod.CARD_ON_DELIVERY,
              label: 'Card on delivery',
              isActive: true,
            },
          ],
        }),
      },
      restaurant: {
        findUnique: jest.fn().mockResolvedValue({
          settings: { currency: 'USD' },
        }),
      },
      $transaction: jest.fn((callback: (tx: unknown) => unknown) =>
        Promise.resolve(
          callback({
            paymentTransaction: {
              create: paymentTransactionCreate,
            },
          }),
        ),
      ),
    };
    const loyaltyWalletService = {
      applyOrderBenefits: jest.fn(),
      awardPointsForPaidOrder: jest
        .fn()
        .mockRejectedValue(new Error('loyalty database unavailable')),
    };
    const globalSettingsService = {
      getDefaultCurrencyCode: jest.fn().mockResolvedValue('PKR'),
      getEffectiveCheckoutPaymentMethods: jest
        .fn()
        .mockResolvedValue([PaymentMethod.CARD_ON_DELIVERY]),
    };
    const notifyOrderPlaced = jest.fn();
    const service = new OrdersService(
      prisma as never,
      ordersRepository as never,
      { registerUsage: jest.fn() } as never,
      { notifyOrderPlaced } as never,
      {} as never,
      {
        emitOrderCreated: jest.fn(),
        emitOrderStatusChanged: jest.fn(),
      } as never,
      undefined,
      loyaltyWalletService as never,
      globalSettingsService as never,
    );
    jest
      .spyOn(
        service as unknown as {
          emitTrackingUpdate: (orderId: string) => Promise<void>;
        },
        'emitTrackingUpdate',
      )
      .mockResolvedValue(undefined);

    jest
      .spyOn(
        service as unknown as {
          buildQuote: (user: unknown, dto: unknown) => Promise<unknown>;
        },
        'buildQuote',
      )
      .mockResolvedValue({
        branch: {
          id: 'branch-1',
          tenantId: 'tenant-1',
          restaurantId: 'restaurant-1',
          settings: {
            allowedPaymentMethods: ['CARD_ON_DELIVERY'],
          },
        },
        customer: { customerId: 'customer-1' },
        lines: [
          {
            menuItemId: 'menu-1',
            categoryId: 'cat-1',
            menuItemName: 'Burger',
            quantity: 1,
            depositAmount: new Prisma.Decimal(0),
            unitPrice: new Prisma.Decimal(500),
            lineTotal: new Prisma.Decimal(500),
          },
        ],
        subtotal: new Prisma.Decimal(500),
        taxAmount: new Prisma.Decimal(0),
        deliveryFee: new Prisma.Decimal(0),
        discountAmount: new Prisma.Decimal(0),
        walletAppliedAmount: new Prisma.Decimal(0),
        loyaltyDiscountAmount: new Prisma.Decimal(0),
        loyaltyPointsRedeemed: 0,
        totalAmount: new Prisma.Decimal(500),
        couponId: undefined,
      });

    const result = await service.create(
      {
        uid: 'customer-1',
        tid: 'tenant-1',
        rid: 'restaurant-1',
        role: UserRoleEnum.CUSTOMER,
      } as never,
      {
        branchId: 'branch-1',
        orderType: OrderTypeEnum.DELIVERY,
        paymentMethod: PaymentMethodEnum.CARD_ON_DELIVERY,
        items: [],
        orderTime: '2026-04-16T12:00:00.000Z',
      },
    );

    expect(result.data.id).toBe('order-1');

    expect(
      globalSettingsService.getEffectiveCheckoutPaymentMethods,
    ).toHaveBeenCalled();
    expect(ordersRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        paymentMethod: PaymentMethod.CARD_ON_DELIVERY,
      }),
      expect.anything(),
    );
    expect(notifyOrderPlaced).toHaveBeenCalledWith('order-1', {
      source: 'STOREFRONT',
      notifyRestaurant: true,
    });
  });

  it('keeps online card orders payment-pending until Stripe succeeds', async () => {
    const paymentTransactionCreate = jest.fn();
    const notifyOrderPlaced = jest.fn();
    const ordersRepository = {
      create: jest.fn().mockResolvedValue({
        id: 'order-stripe-1',
        tenantId: 'tenant-1',
        status: OrderStatus.PAYMENT_PENDING,
        subtotal: new Prisma.Decimal(500),
        taxAmount: new Prisma.Decimal(0),
        deliveryFee: new Prisma.Decimal(0),
        discountAmount: new Prisma.Decimal(0),
        loyaltyDiscountAmount: new Prisma.Decimal(0),
        walletAppliedAmount: new Prisma.Decimal(0),
        totalAmount: new Prisma.Decimal(500),
      }),
    };
    const prisma = {
      globalSetting: {
        findUnique: jest.fn().mockResolvedValue({
          paymentMethods: [
            { code: PaymentMethod.STRIPE, label: 'Stripe', isActive: true },
          ],
        }),
      },
      restaurant: {
        findUnique: jest.fn().mockResolvedValue({
          settings: { currency: 'EUR' },
        }),
      },
      $transaction: jest.fn((callback: (tx: unknown) => unknown) =>
        Promise.resolve(
          callback({
            paymentTransaction: {
              create: paymentTransactionCreate,
            },
          }),
        ),
      ),
    };
    const loyaltyWalletService = {
      applyOrderBenefits: jest.fn(),
      awardPointsForPaidOrder: jest.fn(),
    };
    const service = new OrdersService(
      prisma as never,
      ordersRepository as never,
      { registerUsage: jest.fn() } as never,
      { notifyOrderPlaced } as never,
      {} as never,
      {
        emitOrderCreated: jest.fn(),
        emitOrderStatusChanged: jest.fn(),
      } as never,
      undefined,
      loyaltyWalletService as never,
      {
        getDefaultCurrencyCode: jest.fn().mockResolvedValue('EUR'),
        getEffectiveCheckoutPaymentMethods: jest
          .fn()
          .mockResolvedValue([PaymentMethod.STRIPE]),
        getPayoutProviderSettings: jest.fn().mockResolvedValue({
          configurations: {
            STRIPE: {
              enabled: true,
              encryptedCredentials: 'encrypted-platform-stripe',
            },
          },
        }),
      } as never,
    );

    const quote = {
      branch: {
        id: 'branch-1',
        tenantId: 'tenant-1',
        restaurantId: 'restaurant-1',
        settings: { allowedPaymentMethods: ['STRIPE'] },
        restaurant: {
          settings: {
            payments: {
              methods: {
                allowedPaymentMethods: ['STRIPE'],
              },
            },
          },
        },
      },
      customer: { customerId: 'customer-1' },
      lines: [
        {
          menuItemId: 'menu-1',
          categoryId: 'cat-1',
          menuItemName: 'Burger',
          quantity: 1,
          depositAmount: new Prisma.Decimal(0),
          unitPrice: new Prisma.Decimal(500),
          lineTotal: new Prisma.Decimal(500),
        },
      ],
      subtotal: new Prisma.Decimal(500),
      taxAmount: new Prisma.Decimal(0),
      deliveryFee: new Prisma.Decimal(0),
      discountAmount: new Prisma.Decimal(0),
      walletAppliedAmount: new Prisma.Decimal(0),
      loyaltyDiscountAmount: new Prisma.Decimal(0),
      loyaltyPointsRedeemed: 0,
      totalAmount: new Prisma.Decimal(500),
      couponId: undefined,
    };
    const buildQuoteSpy = jest
      .spyOn(
        service as unknown as {
          buildQuote: (user: unknown, dto: unknown) => Promise<unknown>;
        },
        'buildQuote',
      )
      .mockResolvedValue(quote);

    const user = {
      uid: 'customer-1',
      tid: 'tenant-1',
      rid: 'restaurant-1',
      role: UserRoleEnum.CUSTOMER,
    } as never;
    const dto = {
      branchId: 'branch-1',
      orderType: OrderTypeEnum.DELIVERY,
      paymentMethod: PaymentMethodEnum.STRIPE,
      items: [],
    };

    await service.create(user, dto);

    expect(ordersRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        paymentMethod: PaymentMethod.STRIPE,
        status: OrderStatus.PAYMENT_PENDING,
        paymentStatus: PaymentStatus.PENDING,
      }),
      expect.anything(),
    );
    const paymentTransactionCalls = paymentTransactionCreate.mock
      .calls as Array<
      [{ data: { paymentMethod: PaymentMethod; status: PaymentStatus } }]
    >;
    const paymentTransactionCall = paymentTransactionCalls[0][0];
    expect(paymentTransactionCall.data.paymentMethod).toBe(
      PaymentMethod.STRIPE,
    );
    expect(paymentTransactionCall.data.status).toBe(PaymentStatus.PENDING);
    expect(notifyOrderPlaced).not.toHaveBeenCalled();
    expect(loyaltyWalletService.awardPointsForPaidOrder).not.toHaveBeenCalled();

    buildQuoteSpy.mockResolvedValue({
      ...quote,
      branch: {
        ...quote.branch,
        restaurant: {
          settings: {
            payments: {
              methods: {
                allowedPaymentMethods: ['COD'],
              },
            },
          },
        },
      },
    });

    await expect(service.create(user, dto)).rejects.toThrow(
      'Payment method is not allowed for this restaurant and branch',
    );
  });

  it('marks wallet-only orders as paid and awards loyalty points', async () => {
    const paymentTransactionCreate = jest.fn();
    const ordersRepository = {
      create: jest.fn().mockResolvedValue({
        id: 'order-1',
        tenantId: 'tenant-1',
        subtotal: new Prisma.Decimal(500),
        taxAmount: new Prisma.Decimal(0),
        deliveryFee: new Prisma.Decimal(0),
        discountAmount: new Prisma.Decimal(0),
        loyaltyDiscountAmount: new Prisma.Decimal(0),
        walletAppliedAmount: new Prisma.Decimal(500),
        totalAmount: new Prisma.Decimal(0),
      }),
    };
    const prisma = {
      restaurant: {
        findUnique: jest.fn().mockResolvedValue({
          settings: { currency: 'USD' },
        }),
      },
      $transaction: jest.fn((callback: (tx: unknown) => unknown) =>
        Promise.resolve(
          callback({
            paymentTransaction: {
              create: paymentTransactionCreate,
            },
          }),
        ),
      ),
    };
    const loyaltyWalletService = {
      applyOrderBenefits: jest.fn(),
      awardPointsForPaidOrder: jest.fn(),
    };
    const globalSettingsService = {
      getDefaultCurrencyCode: jest.fn().mockResolvedValue('PKR'),
    };
    const service = new OrdersService(
      prisma as never,
      ordersRepository as never,
      { registerUsage: jest.fn() } as never,
      { notifyOrderPlaced: jest.fn() } as never,
      {} as never,
      {
        emitOrderCreated: jest.fn(),
        emitOrderStatusChanged: jest.fn(),
      } as never,
      undefined,
      loyaltyWalletService as never,
      globalSettingsService as never,
    );

    jest
      .spyOn(
        service as unknown as {
          buildQuote: (user: unknown, dto: unknown) => Promise<unknown>;
        },
        'buildQuote',
      )
      .mockResolvedValue({
        branch: {
          id: 'branch-1',
          tenantId: 'tenant-1',
          restaurantId: 'restaurant-1',
          settings: {
            ordering: {
              allowedOrderTypes: ['DELIVERY', 'TAKEAWAY'],
              allowedPaymentMethods: ['COD', 'STRIPE', 'WALLET'],
            },
          },
        },
        customer: { customerId: 'customer-1' },
        lines: [
          {
            menuItemId: 'menu-1',
            categoryId: 'cat-1',
            menuItemName: 'Glass Bottle Cola',
            quantity: 1,
            depositAmount: new Prisma.Decimal(50),
            unitPrice: new Prisma.Decimal(450),
            lineTotal: new Prisma.Decimal(500),
          },
        ],
        subtotal: new Prisma.Decimal(500),
        taxAmount: new Prisma.Decimal(0),
        deliveryFee: new Prisma.Decimal(0),
        discountAmount: new Prisma.Decimal(0),
        walletAppliedAmount: new Prisma.Decimal(500),
        loyaltyDiscountAmount: new Prisma.Decimal(0),
        loyaltyPointsRedeemed: 0,
        totalAmount: new Prisma.Decimal(0),
        couponId: undefined,
      });

    const result = await service.create(
      {
        uid: 'customer-1',
        tid: 'tenant-1',
        rid: 'restaurant-1',
        role: UserRoleEnum.CUSTOMER,
      } as never,
      {
        branchId: 'branch-1',
        orderType: OrderTypeEnum.DELIVERY,
        paymentMethod: PaymentMethodEnum.WALLET,
        items: [],
        orderTime: '2026-04-16T12:00:00.000Z',
      },
    );

    expect(result.data.totalAmount).toBe(500);
    expect(result.data.payableAmount).toBe(0);
    expect(result.data.walletAppliedAmount).toBe(500);
    const deliveryOtpMatcher = expect.stringMatching(/^\d{6}$/) as unknown;
    expect(ordersRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        paymentMethod: PaymentMethod.WALLET,
        paymentStatus: PaymentStatus.PAID,
        deliveryOtp: deliveryOtpMatcher,
        items: {
          create: [
            expect.objectContaining({
              depositAmount: new Prisma.Decimal(50),
              unitPrice: new Prisma.Decimal(450),
              lineTotal: new Prisma.Decimal(500),
            }),
          ],
        },
      }),
      expect.anything(),
    );
    expect(paymentTransactionCreate).toHaveBeenCalled();
    const [paymentTransactionArgs] = paymentTransactionCreate.mock.calls[0] as [
      {
        data: {
          paymentMethod: PaymentMethod;
          status: PaymentStatus;
          amount: Prisma.Decimal;
          currency: string;
        };
      },
    ];
    expect(paymentTransactionArgs.data.paymentMethod).toBe(
      PaymentMethod.WALLET,
    );
    expect(paymentTransactionArgs.data.status).toBe(PaymentStatus.PAID);
    expect(paymentTransactionArgs.data.currency).toBe('PKR');
    expect(
      paymentTransactionArgs.data.amount.equals(new Prisma.Decimal(500)),
    ).toBe(true);
    expect(loyaltyWalletService.awardPointsForPaidOrder).toHaveBeenCalledWith(
      'order-1',
      undefined,
      'customer-1',
    );
  });

  it('strips delivery otp from generic mutation responses', () => {
    const service = new OrdersService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const response = (
      service as unknown as {
        toOrderMutationResponse: (order: {
          id: string;
          tenantId: string;
          deliveryOtp: string;
          subtotal: Prisma.Decimal;
          taxAmount: Prisma.Decimal;
          deliveryFee: Prisma.Decimal;
          discountAmount: Prisma.Decimal;
          loyaltyDiscountAmount: Prisma.Decimal;
          walletAppliedAmount: Prisma.Decimal;
          totalAmount: Prisma.Decimal;
        }) => Record<string, unknown>;
      }
    ).toOrderMutationResponse({
      id: 'order-1',
      tenantId: 'tenant-1',
      deliveryOtp: '123456',
      subtotal: new Prisma.Decimal(500),
      taxAmount: new Prisma.Decimal(0),
      deliveryFee: new Prisma.Decimal(50),
      discountAmount: new Prisma.Decimal(0),
      loyaltyDiscountAmount: new Prisma.Decimal(0),
      walletAppliedAmount: new Prisma.Decimal(0),
      totalAmount: new Prisma.Decimal(550),
    });

    expect(response).not.toHaveProperty('tenantId');
    expect(response).not.toHaveProperty('deliveryOtp');
    expect(response.payableAmount).toBe(550);
  });

  it('rejects wallet payment when wallet balance is insufficient', async () => {
    const service = new OrdersService(
      {
        restaurant: {
          findUnique: jest.fn().mockResolvedValue({
            settings: { currency: 'USD' },
          }),
        },
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      undefined,
      {} as never,
    );

    jest
      .spyOn(
        service as unknown as {
          buildQuote: (user: unknown, dto: unknown) => Promise<unknown>;
        },
        'buildQuote',
      )
      .mockResolvedValue({
        branch: {
          id: 'branch-1',
          tenantId: 'tenant-1',
          restaurantId: 'restaurant-1',
          settings: {
            ordering: {
              allowedOrderTypes: ['DELIVERY', 'TAKEAWAY'],
              allowedPaymentMethods: ['COD', 'STRIPE', 'WALLET'],
            },
          },
        },
        customer: { customerId: 'customer-1' },
        lines: [],
        subtotal: new Prisma.Decimal(500),
        taxAmount: new Prisma.Decimal(0),
        deliveryFee: new Prisma.Decimal(0),
        discountAmount: new Prisma.Decimal(0),
        walletAppliedAmount: new Prisma.Decimal(300),
        loyaltyDiscountAmount: new Prisma.Decimal(0),
        loyaltyPointsRedeemed: 0,
        totalAmount: new Prisma.Decimal(200),
        couponId: undefined,
      });

    await expect(
      service.create(
        {
          uid: 'customer-1',
          tid: 'tenant-1',
          rid: 'restaurant-1',
          role: UserRoleEnum.CUSTOMER,
        } as never,
        {
          branchId: 'branch-1',
          orderType: OrderTypeEnum.DELIVERY,
          paymentMethod: PaymentMethodEnum.WALLET,
          items: [],
          orderTime: '2026-04-16T12:00:00.000Z',
        },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('auto-applies scoped promotion without coupon code in quotes', async () => {
    const couponsService = {
      validateForCheckout: jest.fn(),
      findBestAutoApplyPromotion: jest.fn().mockResolvedValue({
        coupon: {
          id: 'promo-1',
          code: 'PROMO-1',
          title: 'Burger deal',
          applyMode: 'SCOPED_ITEMS',
          autoApply: true,
          discountType: 'FIXED_PRICE',
          discountValue: new Prisma.Decimal(400),
        },
        discountAmount: new Prisma.Decimal(100),
        eligibleSubtotal: new Prisma.Decimal(500),
      }),
    };
    const service = new OrdersService(
      {
        branch: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'branch-1',
            tenantId: 'tenant-1',
            restaurantId: 'restaurant-1',
            settings: {
              ordering: {
                allowedOrderTypes: ['DELIVERY'],
                allowedPaymentMethods: ['COD'],
              },
              deliveryConfig: {
                radiusKm: 5,
                minOrderAmount: 0,
                deliveryFee: 0,
                isFreeDelivery: false,
                freeDeliveryThreshold: 0,
              },
              taxation: { taxPercentage: 0 },
            },
          }),
        },
        menuItem: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'menu-1',
            name: 'Burger',
            restaurantId: 'restaurant-1',
            basePrice: new Prisma.Decimal(500),
            depositAmount: new Prisma.Decimal(0),
            category: { id: 'cat-1', variations: [], modifierLinks: [] },
            modifierLinks: [],
            branchOverrides: [],
          }),
        },
        address: {
          findFirst: jest.fn().mockResolvedValue({
            lat: new Prisma.Decimal('31.5204'),
            lng: new Prisma.Decimal('74.3587'),
          }),
        },
        user: { findFirst: jest.fn() },
      } as never,
      {} as never,
      couponsService as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        calculateQuoteBenefits: jest.fn().mockResolvedValue({
          walletAppliedAmount: new Prisma.Decimal(0),
          loyaltyDiscountAmount: new Prisma.Decimal(0),
          loyaltyPointsRedeemed: 0,
          totalAmount: new Prisma.Decimal(400),
        }),
      } as never,
    );

    const result = await service.quote(
      {
        uid: 'customer-1',
        tid: 'tenant-1',
        rid: 'restaurant-1',
        role: UserRoleEnum.CUSTOMER,
      },
      {
        branchId: 'branch-1',
        orderType: OrderTypeEnum.DELIVERY,
        deliveryAddressId: 'address-1',
        items: [{ menuItemId: 'menu-1', quantity: 1 }],
        orderTime: '2026-03-24T19:30:00.000Z',
      },
    );

    expect(couponsService.findBestAutoApplyPromotion).toHaveBeenCalled();
    expect(result.data.discountAmount).toBe(100);
    expect(result.data.appliedPromotion).toEqual({
      id: 'promo-1',
      title: 'Burger deal',
      applyMode: 'SCOPED_ITEMS',
      autoApply: true,
      discountType: 'FIXED_PRICE',
      discountValue: 400,
      discountAmount: 100,
    });
  });

  it('exposes happy hour discount metadata on eligible quote items', async () => {
    const couponsService = {
      validateForCheckout: jest.fn(),
      findBestAutoApplyPromotion: jest.fn().mockResolvedValue({
        coupon: {
          id: 'happy-variation',
          code: null,
          title: 'Happy hour',
          kind: CouponCampaignKind.HAPPY_HOUR,
          applyMode: 'SCOPED_ITEMS',
          autoApply: true,
          discountType: 'PERCENTAGE',
          discountValue: new Prisma.Decimal(10),
          scopeMenuItemId: 'pizza-tuna',
          scopeCategoryId: null,
          scopeMenuItems: [],
          scopeCategories: [],
        },
        discountAmount: new Prisma.Decimal(2),
        eligibleSubtotal: new Prisma.Decimal(20),
      }),
    };
    const service = new OrdersService(
      {
        branch: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'branch-1',
            tenantId: 'tenant-1',
            restaurantId: 'restaurant-1',
            settings: {
              ordering: {
                allowedOrderTypes: ['DELIVERY'],
                allowedPaymentMethods: ['COD'],
              },
              deliveryConfig: {
                radiusKm: 5,
                minOrderAmount: 0,
                deliveryFee: 0,
                isFreeDelivery: false,
                freeDeliveryThreshold: 0,
              },
              taxation: { taxPercentage: 0 },
            },
          }),
        },
        menuItem: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'pizza-tuna',
            name: 'Pizza Tuna',
            restaurantId: 'restaurant-1',
            basePrice: new Prisma.Decimal(8),
            depositAmount: new Prisma.Decimal(0),
            category: {
              id: 'cat-pizza',
              variations: [
                {
                  id: 'medium',
                  name: 'Medium',
                  price: new Prisma.Decimal(10),
                  itemPriceOverrides: [],
                  modifierPriceOverrides: [],
                },
              ],
              variationLinks: [],
              modifierLinks: [],
            },
            modifierLinks: [],
            variationPriceOverrides: [],
            branchOverrides: [],
            categoryLinks: [],
          }),
        },
        address: {
          findFirst: jest.fn().mockResolvedValue({
            lat: new Prisma.Decimal('31.5204'),
            lng: new Prisma.Decimal('74.3587'),
          }),
        },
        user: { findFirst: jest.fn() },
      } as never,
      {} as never,
      couponsService as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        calculateQuoteBenefits: jest.fn().mockResolvedValue({
          walletAppliedAmount: new Prisma.Decimal(0),
          loyaltyDiscountAmount: new Prisma.Decimal(0),
          loyaltyPointsRedeemed: 0,
          totalAmount: new Prisma.Decimal(18),
        }),
      } as never,
    );

    const result = await service.quote(
      {
        uid: 'customer-1',
        tid: 'tenant-1',
        rid: 'restaurant-1',
        role: UserRoleEnum.CUSTOMER,
      },
      {
        branchId: 'branch-1',
        orderType: OrderTypeEnum.DELIVERY,
        deliveryAddressId: 'address-1',
        items: [
          { menuItemId: 'pizza-tuna', variationId: 'medium', quantity: 2 },
        ],
        orderTime: '2026-03-24T19:30:00.000Z',
      },
    );

    const [item] = result.data.items as Array<{
      unitPrice: number;
      lineTotal: number;
      happyHour: { promotionId?: string; discountAmount?: number } | null;
      promotion: unknown;
      promotionDiscountAmount: number;
      discountedUnitPrice: number | null;
      discountedLineTotal: number | null;
    }>;
    expect(result.data.discountAmount).toBe(2);
    expect(item.unitPrice).toBe(10);
    expect(item.lineTotal).toBe(20);
    expect(item.happyHour?.promotionId).toBe('happy-variation');
    expect(item.happyHour?.discountAmount).toBe(2);
    expect(item.promotion).toBeNull();
    expect(item.promotionDiscountAmount).toBe(2);
    expect(item.discountedUnitPrice).toBe(9);
    expect(item.discountedLineTotal).toBe(18);
  });

  it('keeps ordinary items out of fixed-price deals unless the deal is explicit', async () => {
    const couponsService = {
      validateForCheckout: jest.fn(),
      findActiveFixedPriceDealIdForItem: jest.fn().mockResolvedValue('deal-1'),
      findBestAutoApplyPromotion: jest.fn().mockResolvedValue(null),
    };
    const menuItems = new Map([
      [
        'burger-1',
        {
          id: 'burger-1',
          name: 'Burger',
          restaurantId: 'restaurant-1',
          basePrice: new Prisma.Decimal(600),
          depositAmount: new Prisma.Decimal(0),
          category: { id: 'cat-burger', variations: [], modifierLinks: [] },
          modifierLinks: [],
          branchOverrides: [],
        },
      ],
      [
        'drink-1',
        {
          id: 'drink-1',
          name: 'Drink',
          restaurantId: 'restaurant-1',
          basePrice: new Prisma.Decimal(500),
          depositAmount: new Prisma.Decimal(0),
          category: { id: 'cat-drink', variations: [], modifierLinks: [] },
          modifierLinks: [],
          branchOverrides: [],
        },
      ],
    ]);
    const service = new OrdersService(
      {
        branch: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'branch-1',
            tenantId: 'tenant-1',
            restaurantId: 'restaurant-1',
            settings: {
              ordering: {
                allowedOrderTypes: ['DELIVERY'],
                allowedPaymentMethods: ['COD'],
              },
              deliveryConfig: {
                radiusKm: 5,
                minOrderAmount: 0,
                deliveryFee: 0,
                isFreeDelivery: false,
                freeDeliveryThreshold: 0,
              },
              taxation: { taxPercentage: 0 },
            },
          }),
        },
        menuItem: {
          findFirst: jest.fn(({ where }: { where: { id: string } }) =>
            Promise.resolve(menuItems.get(where.id) ?? null),
          ),
        },
        address: {
          findFirst: jest.fn().mockResolvedValue({
            lat: new Prisma.Decimal('31.5204'),
            lng: new Prisma.Decimal('74.3587'),
          }),
        },
        user: { findFirst: jest.fn() },
      } as never,
      {} as never,
      couponsService as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        calculateQuoteBenefits: jest.fn().mockResolvedValue({
          walletAppliedAmount: new Prisma.Decimal(0),
          loyaltyDiscountAmount: new Prisma.Decimal(0),
          loyaltyPointsRedeemed: 0,
          totalAmount: new Prisma.Decimal(1100),
        }),
      } as never,
    );

    const result = await service.quote(
      {
        uid: 'customer-1',
        tid: 'tenant-1',
        rid: 'restaurant-1',
        role: UserRoleEnum.CUSTOMER,
      },
      {
        branchId: 'branch-1',
        orderType: OrderTypeEnum.DELIVERY,
        deliveryAddressId: 'address-1',
        items: [
          { menuItemId: 'burger-1', quantity: 1 },
          { menuItemId: 'drink-1', quantity: 1 },
        ],
        orderTime: '2026-03-24T19:30:00.000Z',
      },
    );

    expect(
      couponsService.findActiveFixedPriceDealIdForItem,
    ).not.toHaveBeenCalled();
    expect(couponsService.findBestAutoApplyPromotion).toHaveBeenCalledWith(
      expect.objectContaining({
        lineItems: [
          expect.objectContaining({
            menuItemId: 'burger-1',
            categoryId: 'cat-burger',
            dealId: undefined,
          }),
          expect.objectContaining({
            menuItemId: 'drink-1',
            categoryId: 'cat-drink',
            dealId: undefined,
          }),
        ],
        subtotal: 1100,
      }),
    );
    expect(result.data.discountAmount).toBe(0);
    expect(result.data.appliedPromotion).toBeNull();
  });

  it('prices explicit fixed combo deal lines at the fixed deal price', async () => {
    const calculateQuoteBenefits = jest.fn().mockResolvedValue({
      walletAppliedAmount: new Prisma.Decimal(0),
      loyaltyDiscountAmount: new Prisma.Decimal(0),
      loyaltyPointsRedeemed: 0,
      totalAmount: new Prisma.Decimal(100),
    });
    const couponsService = {
      validateForCheckout: jest.fn(),
      findBestAutoApplyPromotion: jest.fn().mockResolvedValue(null),
      isActiveFixedPriceDealItem: jest.fn().mockResolvedValue(true),
      getActiveFixedPriceDealPricing: jest.fn().mockResolvedValue({
        dealId: 'deal-1',
        fixedPrice: new Prisma.Decimal(100),
        menuItemIds: ['menu-1', 'menu-2'],
      }),
    };
    const menuItems = new Map([
      [
        'menu-1',
        {
          id: 'menu-1',
          name: 'No Add-Ons',
          restaurantId: 'restaurant-1',
          basePrice: new Prisma.Decimal(20),
          depositAmount: new Prisma.Decimal(0),
          category: { id: 'cat-1', variations: [], modifierLinks: [] },
          modifierLinks: [],
          branchOverrides: [],
        },
      ],
      [
        'menu-2',
        {
          id: 'menu-2',
          name: 'Pizza Tse',
          restaurantId: 'restaurant-1',
          basePrice: new Prisma.Decimal(5),
          depositAmount: new Prisma.Decimal(0),
          category: { id: 'cat-2', variations: [], modifierLinks: [] },
          modifierLinks: [],
          branchOverrides: [],
        },
      ],
    ]);
    const service = new OrdersService(
      {
        branch: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'branch-1',
            tenantId: 'tenant-1',
            restaurantId: 'restaurant-1',
            settings: {
              ordering: {
                allowedOrderTypes: ['DELIVERY'],
                allowedPaymentMethods: ['COD'],
              },
              deliveryConfig: {
                radiusKm: 5,
                minOrderAmount: 0,
                deliveryFee: 0,
                isFreeDelivery: false,
                freeDeliveryThreshold: 0,
              },
              taxation: { taxPercentage: 0 },
            },
          }),
        },
        menuItem: {
          findFirst: jest.fn(({ where }: { where: { id: string } }) =>
            Promise.resolve(menuItems.get(where.id) ?? null),
          ),
        },
        address: {
          findFirst: jest.fn().mockResolvedValue({
            lat: new Prisma.Decimal('31.5204'),
            lng: new Prisma.Decimal('74.3587'),
          }),
        },
        user: { findFirst: jest.fn() },
      } as never,
      {} as never,
      couponsService as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { calculateQuoteBenefits } as never,
    );

    const result = await service.quote(
      {
        uid: 'customer-1',
        tid: 'tenant-1',
        rid: 'restaurant-1',
        role: UserRoleEnum.CUSTOMER,
      },
      {
        branchId: 'branch-1',
        orderType: OrderTypeEnum.DELIVERY,
        deliveryAddressId: 'address-1',
        items: [
          { menuItemId: 'menu-1', dealId: 'deal-1', quantity: 1 },
          { menuItemId: 'menu-2', dealId: 'deal-1', quantity: 1 },
        ],
        orderTime: '2026-03-24T19:30:00.000Z',
      },
    );

    expect(result.data.subtotal).toBe(100);
    expect(result.data.items).toEqual([
      expect.objectContaining({
        menuItemId: 'menu-1',
        dealId: 'deal-1',
        unitPrice: 80,
        lineTotal: 80,
      }),
      expect.objectContaining({
        menuItemId: 'menu-2',
        dealId: 'deal-1',
        unitPrice: 20,
        lineTotal: 20,
      }),
    ]);
    expect(calculateQuoteBenefits).toHaveBeenCalledWith(
      expect.objectContaining({ subtotal: new Prisma.Decimal(100) }),
    );
    expect(couponsService.findBestAutoApplyPromotion).toHaveBeenCalledWith(
      expect.objectContaining({
        lineItems: [
          expect.objectContaining({
            menuItemId: 'menu-1',
            dealId: 'deal-1',
            lineTotal: 80,
          }),
          expect.objectContaining({
            menuItemId: 'menu-2',
            dealId: 'deal-1',
            lineTotal: 20,
          }),
        ],
      }),
    );
  });

  it('uses item-specific modifier prices when pricing fixed combo deal quotes', async () => {
    const calculateQuoteBenefits = jest
      .fn()
      .mockImplementation((summary: { subtotal: Prisma.Decimal }) =>
        Promise.resolve({
          walletAppliedAmount: new Prisma.Decimal(0),
          loyaltyDiscountAmount: new Prisma.Decimal(0),
          loyaltyPointsRedeemed: 0,
          totalAmount: summary.subtotal,
        }),
      );
    const couponsService = {
      validateForCheckout: jest.fn(),
      findBestAutoApplyPromotion: jest.fn().mockResolvedValue(null),
      isActiveFixedPriceDealItem: jest.fn().mockResolvedValue(true),
      getActiveFixedPriceDealPricing: jest.fn().mockResolvedValue({
        dealId: 'deal-1',
        fixedPrice: new Prisma.Decimal(24.9),
        menuItemIds: ['menu-1', 'menu-2'],
      }),
    };
    const modifierLink = (menuItemId: string) => ({
      modifierGroup: {
        modifierLinks: [
          {
            modifier: {
              id: 'modifier-cheese',
              name: 'Cheese',
              priceDelta: new Prisma.Decimal(1.55),
              itemPriceOverrides: [
                { menuItemId, priceDelta: new Prisma.Decimal(5.25) },
              ],
              variationPriceOverrides: [],
            },
          },
        ],
      },
    });
    const menuItems = new Map([
      [
        'menu-1',
        {
          id: 'menu-1',
          name: 'Deal Pizza Left',
          restaurantId: 'restaurant-1',
          basePrice: new Prisma.Decimal(10),
          depositAmount: new Prisma.Decimal(0),
          category: {
            id: 'cat-1',
            variations: [],
            modifierLinks: [modifierLink('menu-1')],
          },
          modifierLinks: [],
          modifierPriceOverrides: [],
          branchOverrides: [],
          isRequired: false,
          maxSelect: 2,
        },
      ],
      [
        'menu-2',
        {
          id: 'menu-2',
          name: 'Deal Pizza Right',
          restaurantId: 'restaurant-1',
          basePrice: new Prisma.Decimal(10),
          depositAmount: new Prisma.Decimal(0),
          category: {
            id: 'cat-1',
            variations: [],
            modifierLinks: [modifierLink('menu-2')],
          },
          modifierLinks: [],
          modifierPriceOverrides: [],
          branchOverrides: [],
          isRequired: false,
          maxSelect: 2,
        },
      ],
    ]);
    const service = new OrdersService(
      {
        branch: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'branch-1',
            tenantId: 'tenant-1',
            restaurantId: 'restaurant-1',
            settings: {
              ordering: {
                allowedOrderTypes: ['DELIVERY'],
                allowedPaymentMethods: ['COD'],
              },
              deliveryConfig: {
                radiusKm: 5,
                minOrderAmount: 0,
                deliveryFee: 0,
                isFreeDelivery: false,
                freeDeliveryThreshold: 0,
              },
              taxation: { taxPercentage: 0 },
            },
          }),
        },
        menuItem: {
          findFirst: jest.fn(({ where }: { where: { id: string } }) =>
            Promise.resolve(menuItems.get(where.id) ?? null),
          ),
        },
        address: {
          findFirst: jest.fn().mockResolvedValue({
            lat: new Prisma.Decimal('31.5204'),
            lng: new Prisma.Decimal('74.3587'),
          }),
        },
        user: { findFirst: jest.fn() },
      } as never,
      {} as never,
      couponsService as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { calculateQuoteBenefits } as never,
    );

    const result = await service.quote(
      {
        uid: 'customer-1',
        tid: 'tenant-1',
        rid: 'restaurant-1',
        role: UserRoleEnum.CUSTOMER,
      },
      {
        branchId: 'branch-1',
        orderType: OrderTypeEnum.DELIVERY,
        deliveryAddressId: 'address-1',
        items: [
          {
            menuItemId: 'menu-1',
            dealId: 'deal-1',
            quantity: 1,
            modifiers: [{ modifierId: 'modifier-cheese', quantity: 1 }],
          },
          {
            menuItemId: 'menu-2',
            dealId: 'deal-1',
            quantity: 1,
            modifiers: [{ modifierId: 'modifier-cheese', quantity: 1 }],
          },
        ],
        orderTime: '2026-03-24T19:30:00.000Z',
      },
    );

    expect(result.data.subtotal).toBe(35.4);
    expect(result.data.items).toEqual([
      expect.objectContaining({
        menuItemId: 'menu-1',
        dealId: 'deal-1',
        lineTotal: 17.7,
        dealUnitPrice: 35.4,
        dealTotal: 35.4,
        snapshotModifiers: [
          expect.objectContaining({
            modifierId: 'modifier-cheese',
            unitPrice: 5.25,
          }),
        ],
      }),
      expect.objectContaining({
        menuItemId: 'menu-2',
        dealId: 'deal-1',
        lineTotal: 17.7,
        dealUnitPrice: 35.4,
        dealTotal: 35.4,
        snapshotModifiers: [
          expect.objectContaining({
            modifierId: 'modifier-cheese',
            unitPrice: 5.25,
          }),
        ],
      }),
    ]);
    expect(calculateQuoteBenefits).toHaveBeenCalledWith(
      expect.objectContaining({ subtotal: new Prisma.Decimal(35.4) }),
    );
  });

  it('prices flexible category deal quote lines at the fixed deal price', async () => {
    const calculateQuoteBenefits = jest
      .fn()
      .mockImplementation((summary: { subtotal: Prisma.Decimal }) =>
        Promise.resolve({
          walletAppliedAmount: new Prisma.Decimal(0),
          loyaltyDiscountAmount: new Prisma.Decimal(0),
          loyaltyPointsRedeemed: 0,
          totalAmount: summary.subtotal,
        }),
      );
    const couponsService = {
      validateForCheckout: jest.fn(),
      findBestAutoApplyPromotion: jest.fn().mockResolvedValue(null),
      isActiveFixedPriceDealItem: jest.fn().mockResolvedValue(true),
      getActiveFixedPriceDealPricing: jest.fn().mockResolvedValue({
        dealId: 'deal-1',
        fixedPrice: new Prisma.Decimal(22.5),
        menuItemIds: [],
        selectionMode: CouponDealSelectionMode.FLEXIBLE_ITEMS,
        requiredQuantity: null,
        categoryScopes: [
          { menuCategoryId: 'cat-pasta', itemLimit: 2 },
          { menuCategoryId: 'cat-drinks', itemLimit: 1 },
        ],
      }),
    };
    const menuItems = new Map([
      [
        'pasta-1',
        {
          id: 'pasta-1',
          name: 'Spicy Tom',
          restaurantId: 'restaurant-1',
          basePrice: new Prisma.Decimal(7.5),
          depositAmount: new Prisma.Decimal(0),
          category: { id: 'cat-pasta', variations: [], modifierLinks: [] },
          categoryLinks: [],
          modifierLinks: [],
          modifierPriceOverrides: [],
          variations: [],
          branchOverrides: [],
        },
      ],
      [
        'pasta-2',
        {
          id: 'pasta-2',
          name: 'Tuna',
          restaurantId: 'restaurant-1',
          basePrice: new Prisma.Decimal(8.9),
          depositAmount: new Prisma.Decimal(0),
          category: { id: 'cat-pasta', variations: [], modifierLinks: [] },
          categoryLinks: [],
          modifierLinks: [],
          modifierPriceOverrides: [],
          variations: [],
          branchOverrides: [],
        },
      ],
      [
        'drink-1',
        {
          id: 'drink-1',
          name: 'Fanta',
          restaurantId: 'restaurant-1',
          basePrice: new Prisma.Decimal(0),
          depositAmount: new Prisma.Decimal(0.08),
          category: { id: 'cat-drinks', variations: [], modifierLinks: [] },
          categoryLinks: [],
          modifierLinks: [],
          modifierPriceOverrides: [],
          variations: [],
          branchOverrides: [],
        },
      ],
    ]);
    const service = new OrdersService(
      {
        branch: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'branch-1',
            tenantId: 'tenant-1',
            restaurantId: 'restaurant-1',
            settings: {
              ordering: {
                allowedOrderTypes: ['DELIVERY'],
                allowedPaymentMethods: ['COD'],
              },
              deliveryConfig: {
                radiusKm: 5,
                minOrderAmount: 0,
                deliveryFee: 0,
                isFreeDelivery: false,
                freeDeliveryThreshold: 0,
              },
              taxation: { taxPercentage: 0 },
            },
          }),
        },
        menuItem: {
          findFirst: jest.fn(({ where }: { where: { id: string } }) =>
            Promise.resolve(menuItems.get(where.id) ?? null),
          ),
        },
        address: {
          findFirst: jest.fn().mockResolvedValue({
            lat: new Prisma.Decimal('31.5204'),
            lng: new Prisma.Decimal('74.3587'),
          }),
        },
        user: { findFirst: jest.fn() },
      } as never,
      {} as never,
      couponsService as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { calculateQuoteBenefits } as never,
    );

    const result = await service.quote(
      {
        uid: 'customer-1',
        tid: 'tenant-1',
        rid: 'restaurant-1',
        role: UserRoleEnum.CUSTOMER,
      },
      {
        branchId: 'branch-1',
        orderType: OrderTypeEnum.DELIVERY,
        deliveryAddressId: 'address-1',
        items: [
          { menuItemId: 'pasta-1', dealId: 'deal-1', quantity: 1 },
          { menuItemId: 'pasta-2', dealId: 'deal-1', quantity: 1 },
          { menuItemId: 'drink-1', dealId: 'deal-1', quantity: 1 },
        ],
        orderTime: '2026-03-24T19:30:00.000Z',
      },
    );

    expect(result.data.subtotal).toBe(22.58);
    expect(result.data.items).toEqual([
      expect.objectContaining({
        menuItemId: 'pasta-1',
        dealId: 'deal-1',
        unitPrice: 10.29,
        lineTotal: 10.29,
      }),
      expect.objectContaining({
        menuItemId: 'pasta-2',
        dealId: 'deal-1',
        unitPrice: 12.21,
        lineTotal: 12.21,
      }),
      expect.objectContaining({
        menuItemId: 'drink-1',
        dealId: 'deal-1',
        unitPrice: 0,
        lineTotal: 0.08,
      }),
    ]);
    expect(calculateQuoteBenefits).toHaveBeenCalledWith(
      expect.objectContaining({ subtotal: new Prisma.Decimal(22.58) }),
    );
  });

  it('prices flexible fixed deal quote quantities when one line spans deal groups', async () => {
    const couponsService = {
      getActiveFixedPriceDealPricing: jest.fn().mockResolvedValue({
        dealId: 'deal-1',
        fixedPrice: new Prisma.Decimal(20),
        menuItemIds: [],
        selectionMode: CouponDealSelectionMode.FLEXIBLE_ITEMS,
        requiredQuantity: 2,
        categoryScopes: [
          { menuCategoryId: 'cat-pizza', itemLimit: 1 },
          { menuCategoryId: 'cat-drinks', itemLimit: 1 },
        ],
      }),
    };
    const service = new OrdersService(
      {} as never,
      {} as never,
      couponsService as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const priced = await (
      service as unknown as {
        applyFixedDealPricingToQuoteLines: (
          lines: Array<{
            menuItemId: string;
            categoryId: string;
            categoryIds: string[];
            menuItemName: string;
            dealId: string;
            quantity: number;
            depositAmount: Prisma.Decimal;
            unitPrice: Prisma.Decimal;
            lineTotal: Prisma.Decimal;
            snapshotModifiers: [];
          }>,
          restaurantId: string,
          branchId: string,
        ) => Promise<
          Array<{
            lineTotal: Prisma.Decimal;
            dealQuantity: number;
            dealUnitPrice: Prisma.Decimal;
            dealTotal: Prisma.Decimal;
          }>
        >;
      }
    ).applyFixedDealPricingToQuoteLines(
      [
        {
          menuItemId: 'pizza-1',
          categoryId: 'cat-pizza',
          categoryIds: ['cat-pizza'],
          menuItemName: 'Pizza',
          dealId: 'deal-1',
          quantity: 2,
          depositAmount: new Prisma.Decimal(0),
          unitPrice: new Prisma.Decimal(12),
          lineTotal: new Prisma.Decimal(24),
          snapshotModifiers: [],
        },
        {
          menuItemId: 'drink-1',
          categoryId: 'cat-drinks',
          categoryIds: ['cat-drinks'],
          menuItemName: 'Drink 1',
          dealId: 'deal-1',
          quantity: 1,
          depositAmount: new Prisma.Decimal(0),
          unitPrice: new Prisma.Decimal(5),
          lineTotal: new Prisma.Decimal(5),
          snapshotModifiers: [],
        },
        {
          menuItemId: 'drink-2',
          categoryId: 'cat-drinks',
          categoryIds: ['cat-drinks'],
          menuItemName: 'Drink 2',
          dealId: 'deal-1',
          quantity: 1,
          depositAmount: new Prisma.Decimal(0),
          unitPrice: new Prisma.Decimal(6),
          lineTotal: new Prisma.Decimal(6),
          snapshotModifiers: [],
        },
      ],
      'restaurant-1',
      'branch-1',
    );

    expect(
      priced.reduce(
        (sum, line) => sum.plus(line.lineTotal),
        new Prisma.Decimal(0),
      ),
    ).toEqual(new Prisma.Decimal(40));
    expect(priced).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          dealQuantity: 2,
          dealUnitPrice: new Prisma.Decimal(20),
          dealTotal: new Prisma.Decimal(40),
        }),
      ]),
    );
  });

  it('allows quoted coupon validation without delivery coordinates on the main quote path', async () => {
    const prisma = {
      branch: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'branch-1',
          tenantId: 'tenant-1',
          restaurantId: 'restaurant-1',
          settings: {
            ordering: {
              allowedOrderTypes: ['DELIVERY'],
              allowedPaymentMethods: ['COD'],
            },
            deliveryConfig: {
              radiusKm: 5,
              minOrderAmount: 0,
              deliveryFee: 150,
              isFreeDelivery: false,
              freeDeliveryThreshold: 0,
            },
            taxation: {
              taxPercentage: 0,
            },
          },
        }),
      },
      menuItem: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'menu-1',
          name: 'Burger',
          restaurantId: 'restaurant-1',
          basePrice: new Prisma.Decimal(500),
          depositAmount: new Prisma.Decimal(50),
          category: { id: 'cat-1' },
          variations: [],
          modifierLinks: [],
          branchOverrides: [],
        }),
      },
      address: {
        findFirst: jest.fn(),
      },
      user: {
        findFirst: jest.fn(),
      },
    };
    const couponsService = {
      validateForCheckout: jest.fn().mockResolvedValue({
        coupon: { id: 'coupon-1', code: 'SAVE10' },
        discountAmount: new Prisma.Decimal(100),
        eligibleSubtotal: new Prisma.Decimal(550),
      }),
    };
    const service = new OrdersService(
      prisma as never,
      {} as never,
      couponsService as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        calculateQuoteBenefits: jest.fn().mockResolvedValue({
          walletAppliedAmount: new Prisma.Decimal(0),
          loyaltyDiscountAmount: new Prisma.Decimal(0),
          loyaltyPointsRedeemed: 0,
          totalAmount: new Prisma.Decimal(600),
        }),
      } as never,
    );

    const result = await service.quote(
      {
        uid: 'customer-1',
        tid: 'tenant-1',
        rid: 'restaurant-1',
        role: UserRoleEnum.CUSTOMER,
      },
      {
        branchId: 'branch-1',
        orderType: OrderTypeEnum.DELIVERY,
        deliveryAddressId: 'address-1',
        items: [
          {
            menuItemId: 'menu-1',
            quantity: 1,
          },
        ],
        couponCode: 'SAVE10',
        orderTime: '2026-03-24T19:30:00.000Z',
      },
    );

    expect(prisma.address.findFirst).not.toHaveBeenCalled();
    expect(couponsService.validateForCheckout).toHaveBeenCalledWith(
      expect.objectContaining({
        branchId: 'branch-1',
        code: 'SAVE10',
        subtotal: 550,
      }),
    );
    expect(result.data.items[0].depositAmount).toBe(50);
    expect(result.data.totalAmount).toBe(600);
  });

  it('prices split pizza using the highest half and returns section snapshots', async () => {
    const prisma = {
      branch: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'branch-1',
          tenantId: 'tenant-1',
          restaurantId: 'restaurant-1',
          settings: {
            allowedOrderTypes: ['DELIVERY'],
            allowedPaymentMethods: ['COD'],
            deliveryConfig: {
              radiusKm: 5,
              minOrderAmount: 0,
              deliveryFee: 0,
              isFreeDelivery: false,
              freeDeliveryThreshold: 0,
            },
            taxation: {
              taxPercentage: 0,
            },
          },
        }),
      },
      menuItem: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'menu-parent',
          name: 'Half And Half Pizza',
          restaurantId: 'restaurant-1',
          basePrice: new Prisma.Decimal(900),
          depositAmount: new Prisma.Decimal(0),
          dietaryFlags: ['__SPLIT_PIZZA_ENABLED__'],
          category: { id: 'cat-pizza', variations: [] },
          modifierLinks: [],
          branchOverrides: [],
        }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'flavor-1',
            name: 'Fajita Pizza',
            restaurantId: 'restaurant-1',
            basePrice: new Prisma.Decimal(1200),
            dietaryFlags: ['__SPLIT_PIZZA_ENABLED__'],
            category: { id: 'cat-pizza', variations: [] },
            modifierLinks: [],
            branchOverrides: [],
          },
          {
            id: 'flavor-2',
            name: 'Pepperoni Pizza',
            restaurantId: 'restaurant-1',
            basePrice: new Prisma.Decimal(1000),
            dietaryFlags: ['__SPLIT_PIZZA_ENABLED__'],
            category: { id: 'cat-pizza', variations: [] },
            modifierLinks: [],
            branchOverrides: [],
          },
        ]),
      },
      address: {
        findFirst: jest.fn().mockResolvedValue({
          lat: new Prisma.Decimal('31.5204'),
          lng: new Prisma.Decimal('74.3587'),
        }),
      },
      user: {
        findFirst: jest.fn(),
      },
    };
    const service = new OrdersService(
      prisma as never,
      {} as never,
      { validateForCheckout: jest.fn() } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        calculateQuoteBenefits: jest.fn().mockResolvedValue({
          walletAppliedAmount: new Prisma.Decimal(0),
          loyaltyDiscountAmount: new Prisma.Decimal(0),
          loyaltyPointsRedeemed: 0,
          totalAmount: new Prisma.Decimal(1200),
        }),
      } as never,
    );

    const result = await service.quote(
      {
        uid: 'customer-1',
        tid: 'tenant-1',
        rid: 'restaurant-1',
        role: UserRoleEnum.CUSTOMER,
      },
      {
        branchId: 'branch-1',
        orderType: OrderTypeEnum.DELIVERY,
        deliveryAddressId: 'address-1',
        items: [
          {
            menuItemId: 'menu-parent',
            quantity: 1,
            sections: [
              { slot: 'LEFT', menuItemId: 'flavor-1' },
              { slot: 'RIGHT', menuItemId: 'flavor-2' },
            ],
          },
        ],
        orderTime: '2026-03-24T19:30:00.000Z',
      },
    );

    expect(result.data.items[0].unitPrice).toBe(1200);
    expect(result.data.items[0].snapshotSections).toEqual([
      {
        slot: 'LEFT',
        menuItemId: 'flavor-1',
        menuItemName: 'Fajita Pizza',
        unitPrice: 1200,
      },
      {
        slot: 'RIGHT',
        menuItemId: 'flavor-2',
        menuItemName: 'Pepperoni Pizza',
        unitPrice: 1000,
      },
    ]);
  });

  it('quotes split pizza when selected variation exists only on section flavors', async () => {
    const prisma = {
      branch: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'branch-1',
          tenantId: 'tenant-1',
          restaurantId: 'restaurant-1',
          settings: {
            allowedOrderTypes: ['DELIVERY'],
            allowedPaymentMethods: ['COD'],
            deliveryConfig: {
              radiusKm: 5,
              minOrderAmount: 0,
              deliveryFee: 0,
              isFreeDelivery: false,
              freeDeliveryThreshold: 0,
            },
            taxation: {
              taxPercentage: 0,
            },
          },
        }),
      },
      menuItem: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'menu-parent',
          name: 'Half And Half Pizza',
          restaurantId: 'restaurant-1',
          basePrice: new Prisma.Decimal(900),
          depositAmount: new Prisma.Decimal(0),
          dietaryFlags: ['__SPLIT_PIZZA_ENABLED__'],
          category: { id: 'cat-pizza', variations: [] },
          modifierLinks: [],
          branchOverrides: [],
        }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'flavor-1',
            name: 'Fajita Pizza',
            restaurantId: 'restaurant-1',
            basePrice: new Prisma.Decimal(1000),
            dietaryFlags: [],
            category: {
              id: 'cat-pizza',
              variations: [
                {
                  id: 'var-large',
                  name: 'Large',
                  price: new Prisma.Decimal(1300),
                  itemPriceOverrides: [],
                },
              ],
            },
            modifierLinks: [],
            branchOverrides: [],
            branchVariationOverrides: [
              {
                variationId: 'var-large',
                priceOverride: new Prisma.Decimal(1600),
              },
            ],
            branchVariationAvailabilityOverrides: [],
          },
          {
            id: 'flavor-2',
            name: 'Pepperoni Pizza',
            restaurantId: 'restaurant-1',
            basePrice: new Prisma.Decimal(1100),
            dietaryFlags: [],
            category: {
              id: 'cat-pizza',
              variations: [
                {
                  id: 'var-large',
                  name: 'Large',
                  price: new Prisma.Decimal(1500),
                  itemPriceOverrides: [],
                },
              ],
            },
            modifierLinks: [],
            branchOverrides: [],
            branchVariationOverrides: [
              {
                variationId: 'var-large',
                priceOverride: new Prisma.Decimal(1700),
              },
            ],
            branchVariationAvailabilityOverrides: [],
          },
        ]),
      },
      address: {
        findFirst: jest.fn().mockResolvedValue({
          lat: new Prisma.Decimal('31.5204'),
          lng: new Prisma.Decimal('74.3587'),
        }),
      },
      user: {
        findFirst: jest.fn(),
      },
    };
    const service = new OrdersService(
      prisma as never,
      {} as never,
      { validateForCheckout: jest.fn() } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        calculateQuoteBenefits: jest.fn().mockResolvedValue({
          walletAppliedAmount: new Prisma.Decimal(0),
          loyaltyDiscountAmount: new Prisma.Decimal(0),
          loyaltyPointsRedeemed: 0,
          totalAmount: new Prisma.Decimal(1500),
        }),
      } as never,
    );

    const result = await service.quote(
      {
        uid: 'customer-1',
        tid: 'tenant-1',
        rid: 'restaurant-1',
        role: UserRoleEnum.CUSTOMER,
      },
      {
        branchId: 'branch-1',
        orderType: OrderTypeEnum.DELIVERY,
        deliveryAddressId: 'address-1',
        items: [
          {
            menuItemId: 'menu-parent',
            variationId: 'var-large',
            quantity: 1,
            sections: [
              { slot: 'LEFT', menuItemId: 'flavor-1' },
              { slot: 'RIGHT', menuItemId: 'flavor-2' },
            ],
          },
        ],
        orderTime: '2026-03-24T19:30:00.000Z',
      },
    );

    expect(result.data.items[0]).toEqual(
      expect.objectContaining({
        variationId: 'var-large',
        variationName: 'Large',
        unitPrice: 1700,
      }),
    );
  });

  it('rejects a branch-disabled split section variation', async () => {
    const prisma = {
      branch: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'branch-1',
          tenantId: 'tenant-1',
          restaurantId: 'restaurant-1',
          settings: {
            allowedOrderTypes: ['DELIVERY'],
            allowedPaymentMethods: ['COD'],
            deliveryConfig: {
              radiusKm: 5,
              minOrderAmount: 0,
              deliveryFee: 0,
              isFreeDelivery: false,
              freeDeliveryThreshold: 0,
            },
            taxation: {
              taxPercentage: 0,
            },
          },
        }),
      },
      menuItem: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'menu-parent',
          name: 'Half And Half Pizza',
          restaurantId: 'restaurant-1',
          basePrice: new Prisma.Decimal(900),
          depositAmount: new Prisma.Decimal(0),
          dietaryFlags: ['__SPLIT_PIZZA_ENABLED__'],
          category: { id: 'cat-pizza', variations: [] },
          modifierLinks: [],
          branchOverrides: [],
        }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'flavor-1',
            name: 'Pizza',
            restaurantId: 'restaurant-1',
            basePrice: new Prisma.Decimal(1000),
            dietaryFlags: [],
            category: { id: 'cat-pizza', variations: [] },
            modifierLinks: [],
            branchOverrides: [],
          },
          {
            id: 'flavor-2',
            name: 'Pepperoni Pizza',
            restaurantId: 'restaurant-1',
            basePrice: new Prisma.Decimal(1100),
            dietaryFlags: [],
            category: {
              id: 'cat-pizza',
              variations: [
                {
                  id: 'var-large',
                  name: 'Large',
                  price: new Prisma.Decimal(1500),
                  itemPriceOverrides: [],
                },
              ],
            },
            modifierLinks: [],
            branchOverrides: [],
            branchVariationOverrides: [],
            branchVariationAvailabilityOverrides: [
              { variationId: 'var-large', isAvailable: false },
            ],
          },
        ]),
      },
      address: {
        findFirst: jest.fn().mockResolvedValue({
          lat: new Prisma.Decimal('31.5204'),
          lng: new Prisma.Decimal('74.3587'),
        }),
      },
      user: {
        findFirst: jest.fn(),
      },
    };
    const service = new OrdersService(
      prisma as never,
      {} as never,
      { validateForCheckout: jest.fn() } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        calculateQuoteBenefits: jest.fn().mockResolvedValue({
          walletAppliedAmount: new Prisma.Decimal(0),
          loyaltyDiscountAmount: new Prisma.Decimal(0),
          loyaltyPointsRedeemed: 0,
          totalAmount: new Prisma.Decimal(1500),
        }),
      } as never,
    );

    await expect(
      service.quote(
        {
          uid: 'customer-1',
          tid: 'tenant-1',
          rid: 'restaurant-1',
          role: UserRoleEnum.CUSTOMER,
        },
        {
          branchId: 'branch-1',
          orderType: OrderTypeEnum.DELIVERY,
          deliveryAddressId: 'address-1',
          items: [
            {
              menuItemId: 'menu-parent',
              variationId: 'var-large',
              quantity: 1,
              sections: [
                { slot: 'LEFT', menuItemId: 'flavor-1' },
                { slot: 'RIGHT', menuItemId: 'flavor-2' },
              ],
            },
          ],
          orderTime: '2026-03-24T19:30:00.000Z',
        },
      ),
    ).rejects.toThrow('Split section variation unavailable at branch');
  });

  it('enforces selected menu membership and timed availability only when restaurantMenuId is provided', async () => {
    const prisma = {
      branch: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'branch-1',
          tenantId: 'tenant-1',
          restaurantId: 'restaurant-1',
          settings: {
            ordering: {
              allowedOrderTypes: ['DELIVERY'],
              allowedPaymentMethods: ['COD'],
            },
            deliveryConfig: {
              radiusKm: 5,
              minOrderAmount: 0,
              deliveryFee: 150,
              isFreeDelivery: false,
              freeDeliveryThreshold: 0,
            },
            taxation: {
              taxPercentage: 0,
            },
          },
        }),
      },
      restaurantMenu: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'menu-1',
          isTimed: true,
          timingConfig: {
            timezone: 'Asia/Karachi',
            windows: [{ day: 'MONDAY', start: '12:00', end: '16:00' }],
          },
          items: [{ menuItemId: 'menu-1' }],
          categories: [],
        }),
      },
      menuItem: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'menu-1',
          name: 'Burger',
          restaurantId: 'restaurant-1',
          basePrice: new Prisma.Decimal(500),
          depositAmount: new Prisma.Decimal(0),
          category: { id: 'cat-1' },
          variations: [],
          modifierLinks: [],
          branchOverrides: [],
        }),
      },
      address: {
        findFirst: jest.fn().mockResolvedValue({
          lat: new Prisma.Decimal('31.5204'),
          lng: new Prisma.Decimal('74.3587'),
        }),
      },
      user: {
        findFirst: jest.fn(),
      },
    };
    const service = new OrdersService(
      prisma as never,
      {} as never,
      { validateForCheckout: jest.fn() } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        calculateQuoteBenefits: jest.fn().mockResolvedValue({
          walletAppliedAmount: new Prisma.Decimal(0),
          loyaltyDiscountAmount: new Prisma.Decimal(0),
          loyaltyPointsRedeemed: 0,
          totalAmount: new Prisma.Decimal(650),
        }),
      } as never,
    );

    const result = await service.quote(
      {
        uid: 'customer-1',
        tid: 'tenant-1',
        rid: 'restaurant-1',
        role: UserRoleEnum.CUSTOMER,
      },
      {
        branchId: 'branch-1',
        restaurantMenuId: 'menu-1',
        orderType: OrderTypeEnum.DELIVERY,
        deliveryAddressId: 'address-1',
        items: [{ menuItemId: 'menu-1', quantity: 1 }],
        orderTime: '2026-04-20T08:00:00.000Z',
      },
    );

    const [[restaurantMenuFindFirstArgs]] = prisma.restaurantMenu.findFirst.mock
      .calls as Array<[{ where: { id: string } }]>;

    expect(restaurantMenuFindFirstArgs.where.id).toBe('menu-1');
    expect(result.data.restaurantMenuId).toBe('menu-1');
  });

  it('rejects selected menus outside their timed window', async () => {
    const prisma = {
      branch: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'branch-1',
          tenantId: 'tenant-1',
          restaurantId: 'restaurant-1',
          settings: {
            ordering: {
              allowedOrderTypes: ['DELIVERY'],
              allowedPaymentMethods: ['COD'],
            },
            deliveryConfig: {
              radiusKm: 5,
              minOrderAmount: 0,
              deliveryFee: 150,
              isFreeDelivery: false,
              freeDeliveryThreshold: 0,
            },
            taxation: {
              taxPercentage: 0,
            },
          },
        }),
      },
      restaurantMenu: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'menu-1',
          isTimed: true,
          timingConfig: {
            timezone: 'Asia/Karachi',
            windows: [{ day: 'MONDAY', start: '12:00', end: '16:00' }],
          },
          items: [{ menuItemId: 'menu-1' }],
          categories: [],
        }),
      },
      menuItem: {
        findFirst: jest.fn(),
      },
      address: {
        findFirst: jest.fn(),
      },
      user: {
        findFirst: jest.fn(),
      },
    };
    const service = new OrdersService(
      prisma as never,
      {} as never,
      { validateForCheckout: jest.fn() } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        calculateQuoteBenefits: jest.fn(),
      } as never,
    );

    await expect(
      service.quote(
        {
          uid: 'customer-1',
          tid: 'tenant-1',
          rid: 'restaurant-1',
          role: UserRoleEnum.CUSTOMER,
        },
        {
          branchId: 'branch-1',
          restaurantMenuId: 'menu-1',
          orderType: OrderTypeEnum.DELIVERY,
          deliveryAddressId: 'address-1',
          items: [{ menuItemId: 'menu-1', quantity: 1 }],
          orderTime: '2026-04-20T04:00:00.000Z',
        },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.menuItem.findFirst).not.toHaveBeenCalled();
  });
});

describe('OrdersService - restaurant ordering controls', () => {
  const user = {
    uid: 'super-admin-1',
    role: UserRoleEnum.SUPER_ADMIN,
  } as never;

  const makeService = (settings: Record<string, unknown>) =>
    new OrdersService(
      {
        branch: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'branch-1',
            tenantId: 'tenant-1',
            restaurantId: 'restaurant-1',
            settings: {},
            restaurant: { settings },
          }),
        },
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

  const baseDto = {
    branchId: 'branch-1',
    orderType: OrderTypeEnum.TAKEAWAY,
    items: [{ menuItemId: 'item-1', quantity: 1 }],
  };

  it('rejects scheduled and future cart quotes when preorders are disabled', async () => {
    const service = makeService({
      ordering: { preorderEnabled: false, tipsEnabled: true },
    });

    await expect(
      service.quote(user, { ...baseDto, isScheduled: true } as never),
    ).rejects.toThrow('Preorders are disabled for this restaurant');
    await expect(
      service.quote(user, {
        ...baseDto,
        orderTime: '2099-01-01T00:00:00.000Z',
      } as never),
    ).rejects.toThrow('Preorders are disabled for this restaurant');
  });

  it('rejects a positive checkout tip when tips are disabled', async () => {
    const service = makeService({
      ordering: { preorderEnabled: true, tipsEnabled: false },
    });

    await expect(
      service.create(user, { ...baseDto, tipAmount: 1 } as never),
    ).rejects.toThrow('Tips are disabled for this restaurant');
  });

  it('accepts zero or omitted tips and immediate orders at the shared gate', () => {
    const service = makeService({
      ordering: { preorderEnabled: false, tipsEnabled: false },
    });
    const assertOrderingSettings = (
      service as unknown as {
        assertRestaurantOrderingSettings: (
          settings: Prisma.JsonValue | null,
          dto: { isScheduled?: boolean; tipAmount?: number },
          orderTime: string | null,
        ) => void;
      }
    ).assertRestaurantOrderingSettings.bind(service);

    expect(() =>
      assertOrderingSettings(
        { ordering: { preorderEnabled: false, tipsEnabled: false } },
        { isScheduled: false, tipAmount: 0 },
        null,
      ),
    ).not.toThrow();
    expect(() =>
      assertOrderingSettings(
        { ordering: { preorderEnabled: false, tipsEnabled: false } },
        {},
        null,
      ),
    ).not.toThrow();
  });
});

describe('OrdersService - atomic batch acceptance', () => {
  const orderTime = '2026-12-15T15:00:00.000Z';

  const makeBatchService = (result: {
    committed: boolean;
    results: unknown[];
  }) => {
    const repository = {
      acceptPlacedOrdersAtomically: jest.fn().mockResolvedValue(result),
    };
    const notifications = {
      notifyOrderStatusChanged: jest.fn().mockResolvedValue(undefined),
    };
    const service = new OrdersService(
      {} as never,
      repository as never,
      {} as never,
      notifications as never,
      {} as never,
      {} as never,
    );
    return { service, repository, notifications };
  };

  it('returns every committed order for UI reconciliation and notifies changed rows once', async () => {
    const result = {
      committed: true,
      results: [
        { orderId: 'order-1', outcome: 'UPDATED', status: 'CONFIRMED' },
        {
          orderId: 'order-2',
          outcome: 'ALREADY_APPLIED',
          status: 'CONFIRMED',
        },
      ],
    };
    const { service, repository, notifications } = makeBatchService(result);

    await expect(
      service.acceptBatch(
        {
          uid: 'staff-1',
          role: UserRoleEnum.STAFF,
          actorType: 'STAFF',
          tid: 'tenant-1',
          rid: 'restaurant-1',
          bid: 'branch-1',
        },
        {
          orders: [
            { orderId: 'order-1', orderTime },
            { orderId: 'order-2', orderTime },
          ],
        },
      ),
    ).resolves.toEqual({
      data: { atomic: true, committed: true, results: result.results },
      message: 'Orders accepted successfully',
    });
    expect(repository.acceptPlacedOrdersAtomically).toHaveBeenCalledWith(
      [
        { orderId: 'order-1', orderTime: new Date(orderTime) },
        { orderId: 'order-2', orderTime: new Date(orderTime) },
      ],
      {
        tenantId: 'tenant-1',
        restaurantIds: ['restaurant-1'],
        branchIds: ['branch-1'],
      },
    );
    expect(notifications.notifyOrderStatusChanged).toHaveBeenCalledTimes(1);
    expect(notifications.notifyOrderStatusChanged).toHaveBeenCalledWith(
      'order-1',
    );
  });

  it('returns an atomic conflict with per-order failures and no side effects', async () => {
    const result = {
      committed: false,
      results: [
        { orderId: 'order-1', outcome: 'FAILED', code: 'BATCH_ABORTED' },
        { orderId: 'order-2', outcome: 'FAILED', code: 'INVALID_STATUS' },
      ],
    };
    const { service, notifications } = makeBatchService(result);

    await expect(
      service.acceptBatch(
        {
          uid: 'branch-admin-1',
          role: UserRoleEnum.BRANCH_ADMIN,
          tid: 'tenant-1',
          rid: 'restaurant-1',
          bid: 'branch-1',
        },
        {
          orders: [
            { orderId: 'order-1', orderTime },
            { orderId: 'order-2', orderTime },
          ],
        },
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'BATCH_ORDER_ACCEPTANCE_FAILED',
        details: {
          atomic: true,
          results: result.results,
        },
      },
    });
    expect(notifications.notifyOrderStatusChanged).not.toHaveBeenCalled();
  });

  it('rejects POS staff without tenant and branch scope before querying orders', async () => {
    const { service, repository } = makeBatchService({
      committed: true,
      results: [],
    });

    await expect(
      service.acceptBatch(
        {
          uid: 'staff-1',
          role: UserRoleEnum.STAFF,
          actorType: 'STAFF',
          rid: 'restaurant-1',
        },
        { orders: [{ orderId: 'order-1', orderTime }] },
      ),
    ).rejects.toThrow('Tenant context is required');
    expect(repository.acceptPlacedOrdersAtomically).not.toHaveBeenCalled();
  });
});
