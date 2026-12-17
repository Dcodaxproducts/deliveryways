import {
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  Prisma,
} from '@prisma/client';
import { OrdersRepository } from './orders.repository';

type OrderSearchWhere = {
  restaurantId?: string;
  status?: { not?: OrderStatus; in?: OrderStatus[] };
  createdAt?: { gte?: Date; lte?: Date };
  orderTime?: { gte?: Date; lte?: Date };
  isScheduled?: boolean;
  NOT?: {
    paymentMethod: { in: PaymentMethod[] };
    status: OrderStatus;
    paymentStatus: PaymentStatus;
  };
  OR?: Array<{
    id?: { contains: string; mode: string };
    customer?: {
      is: {
        email?: { contains: string; mode: string };
        profile?: {
          is: {
            AND: Array<{
              OR: Array<{
                firstName?: { contains: string; mode: string };
                lastName?: { contains: string; mode: string };
              }>;
            }>;
          };
        };
      };
    };
  }>;
};

type OrderFindManyArgs = {
  where?: OrderSearchWhere;
  skip?: number;
  take?: number;
};

type OrderCountArgs = {
  where?: OrderSearchWhere;
};

type IntegrationOrderFindManyArgs = {
  where: {
    status: { in: OrderStatus[] };
    createdAt: { gte: Date };
    winOrderExports: {
      none: { state: string };
    };
  };
};

type OrderUpdateArgs = {
  where: { id: string };
  data: {
    status?: string;
    orderTime?: Date;
    isScheduled?: boolean;
  };
};

describe('OrdersRepository', () => {
  beforeEach(() => {
    jest.useRealTimers();
  });

  it('keeps new auto-accepted orders eligible without replaying orders before the cutoff', async () => {
    const findMany = jest
      .fn<Promise<unknown[]>, [IntegrationOrderFindManyArgs]>()
      .mockResolvedValue([]);
    const repository = new OrdersRepository({ order: { findMany } } as never);
    const exportCutoff = new Date('2026-09-22T08:00:00.000Z');

    await repository.findIntegrationExportCandidates(
      {
        tenantId: 'tenant-1',
        restaurantId: 'restaurant-1',
        branchId: 'branch-1',
      },
      25,
      exportCutoff,
    );

    const [query] = findMany.mock.calls[0];

    expect(query.where.status.in).toEqual([
      OrderStatus.PLACED,
      OrderStatus.CONFIRMED,
    ]);
    expect(query.where.winOrderExports.none.state).toBe('ACKNOWLEDGED');
    expect(query.where.createdAt.gte).toEqual(exportCutoff);
  });

  it('stores the prior status when cancelling an unchanged order', async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const findUnique = jest.fn().mockResolvedValue({
      id: 'order-1',
      status: OrderStatus.CANCELLED,
    });
    const repository = new OrdersRepository({
      order: { updateMany, findUnique },
    } as never);

    await repository.cancel('order-1', 'super-admin-1', OrderStatus.PREPARING);

    const updateCalls = updateMany.mock.calls as unknown as Array<
      [
        {
          where: { id: string; status: OrderStatus };
          data: {
            status: OrderStatus;
            statusBeforeCancellation: OrderStatus;
            cancelledByUserId: string;
            cancelledAt: Date;
          };
        },
      ]
    >;
    const updateArgs = updateCalls[0][0];
    expect(updateArgs).toEqual({
      where: { id: 'order-1', status: OrderStatus.PREPARING },
      data: {
        status: OrderStatus.CANCELLED,
        statusBeforeCancellation: OrderStatus.PREPARING,
        cancelledByUserId: 'super-admin-1',
        cancelledAt: updateArgs.data.cancelledAt,
      },
    });
    expect(updateArgs.data.cancelledAt).toBeInstanceOf(Date);
    expect(findUnique).toHaveBeenCalledWith({ where: { id: 'order-1' } });
  });

  it('does not cancel when the order status changed concurrently', async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 0 });
    const findUnique = jest.fn();
    const repository = new OrdersRepository({
      order: { updateMany, findUnique },
    } as never);

    await expect(
      repository.cancel('order-1', 'user-1', OrderStatus.PAYMENT_PENDING),
    ).resolves.toBeNull();
    expect(findUnique).not.toHaveBeenCalled();
  });

  it('clears cancellation metadata when restoring an order', async () => {
    const update = jest.fn().mockResolvedValue({
      id: 'order-1',
      status: OrderStatus.CONFIRMED,
    });
    const repository = new OrdersRepository({ order: { update } } as never);

    await repository.uncancel('order-1', OrderStatus.CONFIRMED);

    expect(update).toHaveBeenCalledWith({
      where: { id: 'order-1' },
      data: {
        status: OrderStatus.CONFIRMED,
        statusBeforeCancellation: null,
        cancelledAt: null,
        cancelledByUserId: null,
      },
    });
  });

  it('filters order list search by order id and customer identity', async () => {
    const prisma = {
      $transaction: jest.fn().mockResolvedValue([[], 0]),
      order: {
        findMany: jest.fn(),
        count: jest.fn(),
      },
    };
    prisma.order.findMany.mockReturnValue('findManyResult');
    prisma.order.count.mockReturnValue('countResult');

    const repository = new OrdersRepository(prisma as never);

    await repository.list('restaurant-1', {
      page: 1,
      limit: 10,
      sortBy: 'createdAt',
      sortOrder: 'DESC',
      search: 'Ali Khan',
    } as never);

    const findManyCalls = prisma.order.findMany.mock.calls as Array<
      [OrderFindManyArgs]
    >;
    const countCalls = prisma.order.count.mock.calls as Array<[OrderCountArgs]>;

    expect(findManyCalls[0][0].where).toEqual(
      expect.objectContaining({
        restaurantId: 'restaurant-1',
        OR: [
          {
            id: { contains: 'Ali Khan', mode: 'insensitive' },
          },
          {
            customer: {
              is: {
                email: { contains: 'Ali Khan', mode: 'insensitive' },
              },
            },
          },
          {
            customer: {
              is: {
                profile: {
                  is: {
                    AND: [
                      {
                        OR: [
                          {
                            firstName: {
                              contains: 'Ali',
                              mode: 'insensitive',
                            },
                          },
                          {
                            lastName: {
                              contains: 'Ali',
                              mode: 'insensitive',
                            },
                          },
                        ],
                      },
                      {
                        OR: [
                          {
                            firstName: {
                              contains: 'Khan',
                              mode: 'insensitive',
                            },
                          },
                          {
                            lastName: {
                              contains: 'Khan',
                              mode: 'insensitive',
                            },
                          },
                        ],
                      },
                    ],
                  },
                },
              },
            },
          },
        ],
      }),
    );
    expect(countCalls[0][0].where).toEqual(
      expect.objectContaining({
        restaurantId: 'restaurant-1',
        OR: [
          {
            id: { contains: 'Ali Khan', mode: 'insensitive' },
          },
          {
            customer: {
              is: {
                email: { contains: 'Ali Khan', mode: 'insensitive' },
              },
            },
          },
          {
            customer: {
              is: {
                profile: {
                  is: {
                    AND: [
                      {
                        OR: [
                          {
                            firstName: {
                              contains: 'Ali',
                              mode: 'insensitive',
                            },
                          },
                          {
                            lastName: {
                              contains: 'Ali',
                              mode: 'insensitive',
                            },
                          },
                        ],
                      },
                      {
                        OR: [
                          {
                            firstName: {
                              contains: 'Khan',
                              mode: 'insensitive',
                            },
                          },
                          {
                            lastName: {
                              contains: 'Khan',
                              mode: 'insensitive',
                            },
                          },
                        ],
                      },
                    ],
                  },
                },
              },
            },
          },
        ],
      }),
    );
  });

  it('excludes unpaid Stripe and PayPal pending orders when requested', async () => {
    const prisma = {
      $transaction: jest.fn().mockResolvedValue([[], 0]),
      order: {
        findMany: jest.fn(),
        count: jest.fn(),
      },
    };
    prisma.order.findMany.mockReturnValue('findManyResult');
    prisma.order.count.mockReturnValue('countResult');

    const repository = new OrdersRepository(prisma as never);

    await repository.list(
      'restaurant-1',
      {
        page: 1,
        limit: 10,
        sortBy: 'createdAt',
        sortOrder: 'DESC',
      } as never,
      undefined,
      undefined,
      true,
    );

    const findManyCalls = prisma.order.findMany.mock.calls as Array<
      [OrderFindManyArgs]
    >;
    const countCalls = prisma.order.count.mock.calls as Array<[OrderCountArgs]>;

    expect(findManyCalls[0][0].where?.NOT).toEqual({
      paymentMethod: {
        in: [PaymentMethod.STRIPE, PaymentMethod.PAYPAL],
      },
      status: OrderStatus.PAYMENT_PENDING,
      paymentStatus: PaymentStatus.PENDING,
    });
    expect(countCalls[0][0].where?.NOT).toEqual({
      paymentMethod: {
        in: [PaymentMethod.STRIPE, PaymentMethod.PAYPAL],
      },
      status: OrderStatus.PAYMENT_PENDING,
      paymentStatus: PaymentStatus.PENDING,
    });
  });

  it('keeps unpaid Stripe pending orders visible by default', async () => {
    const prisma = {
      $transaction: jest.fn().mockResolvedValue([[], 0]),
      order: {
        findMany: jest.fn(),
        count: jest.fn(),
      },
    };
    prisma.order.findMany.mockReturnValue('findManyResult');
    prisma.order.count.mockReturnValue('countResult');

    const repository = new OrdersRepository(prisma as never);

    await repository.list('restaurant-1', {
      page: 1,
      limit: 10,
      sortBy: 'createdAt',
      sortOrder: 'DESC',
    } as never);

    const findManyCalls = prisma.order.findMany.mock.calls as Array<
      [OrderFindManyArgs]
    >;
    const countCalls = prisma.order.count.mock.calls as Array<[OrderCountArgs]>;

    expect(findManyCalls[0][0].where?.NOT).toBeUndefined();
    expect(countCalls[0][0].where?.NOT).toBeUndefined();
  });

  it('applies status and date filters before both pagination and count', async () => {
    const prisma = {
      $transaction: jest.fn().mockResolvedValue([[], 0]),
      order: {
        findMany: jest.fn().mockReturnValue('findManyResult'),
        count: jest.fn().mockReturnValue('countResult'),
      },
    };
    const repository = new OrdersRepository(prisma as never);

    await repository.list('restaurant-1', {
      page: 2,
      limit: 10,
      sortBy: 'createdAt',
      sortOrder: 'DESC',
      excludeStatus: OrderStatus.PAYMENT_PENDING,
      createdFrom: '2026-08-21T00:00:00.000Z',
      createdTo: '2026-08-21T23:59:59.999Z',
      orderTimeFrom: '2026-08-22T00:00:00.000Z',
      orderTimeTo: '2026-08-22T23:59:59.999Z',
      isScheduled: true,
    } as never);

    const expectedWhere: OrderSearchWhere = {
      restaurantId: 'restaurant-1',
      status: { not: OrderStatus.PAYMENT_PENDING },
      createdAt: {
        gte: new Date('2026-08-21T00:00:00.000Z'),
        lte: new Date('2026-08-21T23:59:59.999Z'),
      },
      orderTime: {
        gte: new Date('2026-08-22T00:00:00.000Z'),
        lte: new Date('2026-08-22T23:59:59.999Z'),
      },
      isScheduled: true,
    };
    const findManyCalls = prisma.order.findMany.mock.calls as Array<
      [OrderFindManyArgs]
    >;
    const countCalls = prisma.order.count.mock.calls as Array<[OrderCountArgs]>;
    const findManyCall = findManyCalls[0]?.[0];
    const countCall = countCalls[0]?.[0];

    expect(findManyCall?.where).toEqual(expectedWhere);
    expect(findManyCall?.skip).toBe(10);
    expect(findManyCall?.take).toBe(10);
    expect(countCall?.where).toEqual(expectedWhere);
  });

  it('lists only successful orders when requested', async () => {
    const prisma = {
      $transaction: jest.fn().mockResolvedValue([[], 0]),
      order: {
        findMany: jest.fn().mockReturnValue('findManyResult'),
        count: jest.fn().mockReturnValue('countResult'),
      },
    };
    const repository = new OrdersRepository(prisma as never);

    await repository.list('restaurant-1', {
      page: 1,
      limit: 10,
      sortBy: 'createdAt',
      sortOrder: 'DESC',
      successfulOnly: true,
    } as never);

    const findManyCalls = prisma.order.findMany.mock.calls as unknown as Array<
      [OrderFindManyArgs]
    >;
    const countCalls = prisma.order.count.mock.calls as unknown as Array<
      [OrderCountArgs]
    >;
    const findManyCall = findManyCalls[0]?.[0];
    const countCall = countCalls[0]?.[0];

    expect(findManyCall?.where?.status?.in).toEqual(
      expect.arrayContaining([OrderStatus.CONFIRMED, OrderStatus.DELIVERED]),
    );
    expect(countCall?.where?.status).toEqual(findManyCall?.where?.status);
  });

  it('persists branch-provided order time without changing ASAP scheduling', async () => {
    const prisma = {
      order: {
        update: jest.fn().mockResolvedValue({ id: 'order-1' }),
      },
    };
    const repository = new OrdersRepository(prisma as never);
    const orderTime = new Date('2026-03-24T19:30:00.000Z');

    await repository.updateStatus('order-1', 'CONFIRMED' as never, orderTime);

    const updateCalls = prisma.order.update.mock.calls as Array<
      [OrderUpdateArgs]
    >;

    expect(updateCalls[0][0]).toMatchObject({
      where: { id: 'order-1' },
      data: {
        status: 'CONFIRMED',
        orderTime,
      },
    });
    expect(updateCalls[0][0].data).not.toHaveProperty('isScheduled');
  });

  it('preserves scheduling when an integration updates status and ready time', async () => {
    const prisma = {
      order: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const repository = new OrdersRepository(prisma as never);
    const orderTime = new Date('2026-03-24T19:30:00.000Z');

    await repository.updateIntegrationStatus(
      'order-1',
      {
        tenantId: 'tenant-1',
        restaurantId: 'restaurant-1',
        branchId: 'branch-1',
      },
      'PLACED' as never,
      'CONFIRMED' as never,
      orderTime,
    );

    const updateCalls = prisma.order.updateMany.mock.calls as Array<
      [OrderUpdateArgs]
    >;

    expect(updateCalls[0][0]).toMatchObject({
      where: {
        id: 'order-1',
        tenantId: 'tenant-1',
        restaurantId: 'restaurant-1',
        branchId: 'branch-1',
        status: 'PLACED',
      },
      data: {
        status: 'CONFIRMED',
        orderTime,
      },
    });
    expect(updateCalls[0][0].data).not.toHaveProperty('isScheduled');
  });

  it('accepts every selected placed order in one scoped serializable transaction', async () => {
    const firstTime = new Date('2026-12-15T15:00:00.000Z');
    const secondTime = new Date('2026-12-15T15:10:00.000Z');
    const updatedAt = new Date('2026-12-15T14:50:00.000Z');
    const tx = {
      order: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([
            {
              id: 'order-1',
              status: OrderStatus.PLACED,
              orderTime: null,
              updatedAt,
            },
            {
              id: 'order-2',
              status: OrderStatus.PLACED,
              orderTime: null,
              updatedAt,
            },
          ])
          .mockResolvedValueOnce([
            {
              id: 'order-1',
              status: OrderStatus.CONFIRMED,
              orderTime: firstTime,
              updatedAt,
            },
            {
              id: 'order-2',
              status: OrderStatus.CONFIRMED,
              orderTime: secondTime,
              updatedAt,
            },
          ]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const prisma = {
      $transaction: jest.fn(
        async (
          callback: (client: typeof tx) => Promise<unknown>,
          options?: { isolationLevel?: string },
        ) => {
          void options;
          return callback(tx);
        },
      ),
    };
    const repository = new OrdersRepository(prisma as never);

    const result = await repository.acceptPlacedOrdersAtomically(
      [
        { orderId: 'order-1', orderTime: firstTime },
        { orderId: 'order-2', orderTime: secondTime },
      ],
      {
        tenantId: 'tenant-1',
        restaurantIds: ['restaurant-1'],
        branchIds: ['branch-1'],
      },
    );

    expect(result).toMatchObject({
      committed: true,
      results: [
        { orderId: 'order-1', outcome: 'UPDATED', status: 'CONFIRMED' },
        { orderId: 'order-2', outcome: 'UPDATED', status: 'CONFIRMED' },
      ],
    });
    expect(tx.order.updateMany).toHaveBeenCalledTimes(2);
    expect(tx.order.updateMany).toHaveBeenNthCalledWith(1, {
      where: {
        id: 'order-1',
        tenantId: 'tenant-1',
        restaurantId: { in: ['restaurant-1'] },
        branchId: { in: ['branch-1'] },
        status: OrderStatus.PLACED,
      },
      data: { status: OrderStatus.CONFIRMED, orderTime: firstTime },
    });
    expect(prisma.$transaction.mock.calls[0][1]).toEqual({
      isolationLevel: 'Serializable',
    });
  });

  it('rejects the whole batch with per-order results before changing any row', async () => {
    const orderTime = new Date('2026-12-15T15:00:00.000Z');
    const tx = {
      order: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'order-1',
            status: OrderStatus.PLACED,
            orderTime: null,
            updatedAt: orderTime,
          },
          {
            id: 'order-2',
            status: OrderStatus.PREPARING,
            orderTime,
            updatedAt: orderTime,
          },
        ]),
        updateMany: jest.fn(),
      },
    };
    const repository = new OrdersRepository({
      $transaction: async (callback: (client: typeof tx) => Promise<unknown>) =>
        callback(tx),
    } as never);

    const result = await repository.acceptPlacedOrdersAtomically(
      [
        { orderId: 'order-1', orderTime },
        { orderId: 'order-2', orderTime },
        { orderId: 'outside-scope', orderTime },
      ],
      { tenantId: 'tenant-1', branchIds: ['branch-1'] },
    );

    expect(result).toMatchObject({
      committed: false,
      results: [
        { orderId: 'order-1', outcome: 'FAILED', code: 'BATCH_ABORTED' },
        { orderId: 'order-2', outcome: 'FAILED', code: 'INVALID_STATUS' },
        {
          orderId: 'outside-scope',
          outcome: 'FAILED',
          code: 'ORDER_NOT_FOUND_OR_FORBIDDEN',
        },
      ],
    });
    expect(tx.order.updateMany).not.toHaveBeenCalled();
  });

  it('makes an exact confirmed retry idempotent without another update', async () => {
    const orderTime = new Date('2026-12-15T15:00:00.000Z');
    const row = {
      id: 'order-1',
      status: OrderStatus.CONFIRMED,
      orderTime,
      updatedAt: orderTime,
    };
    const tx = {
      order: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([row])
          .mockResolvedValueOnce([row]),
        updateMany: jest.fn(),
      },
    };
    const repository = new OrdersRepository({
      $transaction: async (callback: (client: typeof tx) => Promise<unknown>) =>
        callback(tx),
    } as never);

    const result = await repository.acceptPlacedOrdersAtomically(
      [{ orderId: 'order-1', orderTime }],
      { tenantId: 'tenant-1', branchIds: ['branch-1'] },
    );

    expect(result.results[0]).toMatchObject({
      orderId: 'order-1',
      outcome: 'ALREADY_APPLIED',
      status: OrderStatus.CONFIRMED,
    });
    expect(tx.order.updateMany).not.toHaveBeenCalled();
  });

  it('rolls back a racing batch and identifies the concurrent order', async () => {
    const orderTime = new Date('2026-12-15T15:00:00.000Z');
    const tx = {
      order: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'order-1',
            status: OrderStatus.PLACED,
            orderTime: null,
            updatedAt: orderTime,
          },
          {
            id: 'order-2',
            status: OrderStatus.PLACED,
            orderTime: null,
            updatedAt: orderTime,
          },
        ]),
        updateMany: jest
          .fn()
          .mockResolvedValueOnce({ count: 1 })
          .mockResolvedValueOnce({ count: 0 }),
      },
    };
    const repository = new OrdersRepository({
      $transaction: async (callback: (client: typeof tx) => Promise<unknown>) =>
        callback(tx),
    } as never);

    const result = await repository.acceptPlacedOrdersAtomically(
      [
        { orderId: 'order-1', orderTime },
        { orderId: 'order-2', orderTime },
      ],
      { tenantId: 'tenant-1', branchIds: ['branch-1'] },
    );

    expect(result).toEqual({
      committed: false,
      results: [
        { orderId: 'order-1', outcome: 'FAILED', code: 'BATCH_ABORTED' },
        {
          orderId: 'order-2',
          outcome: 'FAILED',
          code: 'CONCURRENT_MODIFICATION',
        },
      ],
    });
  });

  it('returns explicit failures when PostgreSQL aborts a serializable race', async () => {
    const repository = new OrdersRepository({
      $transaction: jest.fn().mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('transaction conflict', {
          code: 'P2034',
          clientVersion: '7.2.0',
        }),
      ),
    } as never);
    const orderTime = new Date('2026-12-15T15:00:00.000Z');

    await expect(
      repository.acceptPlacedOrdersAtomically(
        [
          { orderId: 'order-1', orderTime },
          { orderId: 'order-2', orderTime },
        ],
        { tenantId: 'tenant-1', branchIds: ['branch-1'] },
      ),
    ).resolves.toEqual({
      committed: false,
      results: [
        {
          orderId: 'order-1',
          outcome: 'FAILED',
          code: 'CONCURRENT_MODIFICATION',
        },
        {
          orderId: 'order-2',
          outcome: 'FAILED',
          code: 'CONCURRENT_MODIFICATION',
        },
      ],
    });
  });
});
