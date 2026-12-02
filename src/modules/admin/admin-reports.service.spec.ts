import { AdminReportsService } from './admin-reports.service';

describe('AdminReportsService', () => {
  it('exports menu csv for business admin token restaurant scope', async () => {
    const repository = {
      exportMenu: jest.fn().mockResolvedValue([
        {
          id: 'item-1',
          name: 'Burger',
          slug: 'burger',
          sku: 'BRG-1',
          pricingMode: 'SINGLE',
          basePrice: 450,
          deliveryPriceAdjustment: 0,
          takeawayPriceAdjustment: 0,
          depositAmount: null,
          prepTimeMinutes: 15,
          isActive: true,
          createdAt: new Date('2026-04-22T00:00:00.000Z'),
          category: {
            id: 'category-1',
            name: 'Burgers',
            slug: 'burgers',
            variations: [{ id: 'var-1' }],
          },
          menuLinks: [{ restaurantMenu: { id: 'menu-1', name: 'Main Menu' } }],
          _count: { modifierLinks: 2 },
        },
      ]),
    };

    const service = new AdminReportsService(repository as never);

    const result = await service.exportMenuCsv(
      {
        uid: 'business-1',
        tid: 'tenant-1',
        rid: 'restaurant-1',
        role: 'BUSINESS_ADMIN',
      } as never,
      {},
    );

    expect(repository.exportMenu).toHaveBeenCalledWith(
      {
        tenantId: 'tenant-1',
        restaurantId: 'restaurant-1',
      },
      expect.objectContaining({ restaurantId: 'restaurant-1' }),
    );
    expect(result.data.fileName).toContain('menu-export-restaurant-1');
    expect(result.data.content).toContain('Burger');
  });

  it('returns orders report with branch scope for branch admin', async () => {
    const repository = {
      getOrdersReport: jest.fn().mockResolvedValue({
        totalOrders: 12,
        totalRevenue: 18000,
        averageOrderValue: 1500,
        totalDeliveryFee: 500,
        totalDiscount: 300,
        statusBreakdown: [{ key: 'DELIVERED', count: 8 }],
        orderTypeBreakdown: [{ key: 'DELIVERY', count: 9 }],
        paymentStatusBreakdown: [{ key: 'PAID', count: 10 }],
        topItems: [
          {
            menuItemId: 'item-1',
            menuItemName: 'Burger',
            quantity: 7,
            revenue: 3150,
          },
        ],
      }),
    };

    const service = new AdminReportsService(repository as never);

    const result = await service.getOrdersReport(
      {
        uid: 'branch-1',
        tid: 'tenant-1',
        rid: 'restaurant-1',
        bid: 'branch-1',
        role: 'BRANCH_ADMIN',
      } as never,
      {},
    );

    expect(repository.getOrdersReport).toHaveBeenCalledWith(
      {
        tenantId: 'tenant-1',
        restaurantId: 'restaurant-1',
        branchId: 'branch-1',
      },
      expect.objectContaining({
        branchId: 'branch-1',
        restaurantId: 'restaurant-1',
      }),
    );
    expect(result.data.totalOrders).toBe(12);
    expect(result.message).toBe('Orders report fetched successfully');
  });

  it('loads selected-period financial summaries for every authorized owner restaurant without all-history payout work', async () => {
    const summaries = new Map([
      ['american-corner', { totalOrders: 4, grossRevenue: 120 }],
      ['shop-two', { totalOrders: 2, grossRevenue: 55 }],
      ['empty-shop', { totalOrders: 0, grossRevenue: 0 }],
    ]);
    const repository = {
      findRestaurantScope: jest.fn((restaurantId: string, tenantId: string) =>
        Promise.resolve(
          summaries.has(restaurantId) && tenantId === 'tenant-1'
            ? { id: restaurantId, tenantId }
            : null,
        ),
      ),
      getFinancialReport: jest.fn((scope: { restaurantId: string }) =>
        Promise.resolve(summaries.get(scope.restaurantId)),
      ),
    };
    const packagePlansService = {
      getRestaurantPayoutBalanceSummary: jest
        .fn()
        .mockRejectedValue(new Error('legacy payout summary failed')),
    };
    const service = new AdminReportsService(
      repository as never,
      undefined,
      undefined,
      undefined,
      packagePlansService as never,
    );
    const user = {
      uid: 'owner-1',
      tid: 'tenant-1',
      rid: 'american-corner',
      role: 'BUSINESS_ADMIN',
    } as never;
    const period = { fromDate: '2026-10-01', toDate: '2026-10-16' };

    const results = await Promise.all(
      [...summaries.keys()].map((restaurantId) =>
        service.getFinancialReport(user, { restaurantId, ...period }),
      ),
    );

    expect(results.map((result) => result.data.totalOrders)).toEqual([4, 2, 0]);
    expect(results[2].data).toMatchObject({
      grossRevenue: 0,
      payoutSummary: null,
      availablePayoutAmount: null,
    });
    expect(
      packagePlansService.getRestaurantPayoutBalanceSummary,
    ).not.toHaveBeenCalled();
    expect(repository.getFinancialReport).toHaveBeenCalledTimes(3);
    expect(repository.getFinancialReport).toHaveBeenCalledWith(
      { tenantId: 'tenant-1', restaurantId: 'shop-two' },
      expect.objectContaining({
        restaurantId: 'shop-two',
        branchId: undefined,
        ...period,
      }),
    );
  });

  it('uses the Business Admin selected American Corner scope across report endpoints', async () => {
    const repository = {
      findRestaurantScope: jest.fn((restaurantId: string, tenantId: string) =>
        Promise.resolve(
          restaurantId === 'american-corner' && tenantId === 'tenant-1'
            ? { id: restaurantId, tenantId }
            : null,
        ),
      ),
      getFinancialReport: jest.fn().mockResolvedValue({ totalOrders: 4 }),
      getOrdersReport: jest.fn().mockResolvedValue({ totalOrders: 4 }),
      listGeneratedInvoices: jest
        .fn()
        .mockResolvedValue({ items: [], total: 0 }),
    };
    const service = new AdminReportsService(repository as never);
    const user = {
      uid: 'owner-1',
      tid: 'tenant-1',
      rid: 'previously-selected-shop',
      role: 'BUSINESS_ADMIN',
    } as never;

    await service.getFinancialReport(user, {
      restaurantId: 'american-corner',
      fromDate: '2026-11-09',
      toDate: '2026-11-15',
    });
    await service.getOrdersReport(user, {
      restaurantId: 'american-corner',
    });
    await service.listGeneratedInvoices(user, {
      restaurantId: 'american-corner',
      kind: 'WEEKLY_PAYOUT',
    } as never);

    const expectedScope = {
      tenantId: 'tenant-1',
      restaurantId: 'american-corner',
    };
    expect(repository.findRestaurantScope).toHaveBeenCalledTimes(3);
    expect(repository.getFinancialReport).toHaveBeenCalledWith(
      expectedScope,
      expect.objectContaining({ restaurantId: 'american-corner' }),
    );
    expect(repository.getOrdersReport).toHaveBeenCalledWith(
      expectedScope,
      expect.objectContaining({ restaurantId: 'american-corner' }),
    );
    expect(repository.listGeneratedInvoices).toHaveBeenCalledWith(
      expectedScope,
      expect.objectContaining({
        restaurantId: 'american-corner',
        kind: 'WEEKLY_PAYOUT',
      }),
    );
  });

  it('keeps selected-period financial reports tenant and branch scoped', async () => {
    const repository = {
      findRestaurantScope: jest.fn().mockResolvedValue(null),
      getFinancialReport: jest.fn().mockResolvedValue({
        totalOrders: 1,
        grossRevenue: 20,
      }),
    };
    const packagePlansService = {
      getRestaurantPayoutBalanceSummary: jest.fn(),
    };
    const service = new AdminReportsService(
      repository as never,
      undefined,
      undefined,
      undefined,
      packagePlansService as never,
    );

    await expect(
      service.getFinancialReport(
        {
          uid: 'owner-1',
          tid: 'tenant-1',
          rid: 'shop-one',
          role: 'BUSINESS_ADMIN',
        } as never,
        {
          restaurantId: 'other-tenant-shop',
          fromDate: '2026-10-01',
          toDate: '2026-10-16',
        },
      ),
    ).rejects.toThrow('outside your tenant restaurants');
    expect(repository.getFinancialReport).not.toHaveBeenCalled();

    const branchResult = await service.getFinancialReport(
      {
        uid: 'branch-admin-1',
        tid: 'tenant-1',
        rid: 'shop-two',
        bid: 'branch-two',
        role: 'BRANCH_ADMIN',
      } as never,
      { fromDate: '2026-10-01', toDate: '2026-10-16' },
    );

    expect(repository.getFinancialReport).toHaveBeenCalledWith(
      {
        tenantId: 'tenant-1',
        restaurantId: 'shop-two',
        branchId: 'branch-two',
      },
      expect.objectContaining({
        restaurantId: 'shop-two',
        branchId: 'branch-two',
      }),
    );
    expect(branchResult.data.totalOrders).toBe(1);
    expect(
      packagePlansService.getRestaurantPayoutBalanceSummary,
    ).not.toHaveBeenCalled();
  });

  it('returns tenant-wide order totals for staff with all-restaurant access', async () => {
    const repository = {
      getOrdersReport: jest.fn().mockResolvedValue({
        totalOrders: 7,
        totalRevenue: 245,
        averageOrderValue: 35,
        statusBreakdown: [],
        orderTypeBreakdown: [],
        paymentStatusBreakdown: [],
        topItems: [],
      }),
    };
    const service = new AdminReportsService(repository as never);

    const result = await service.getOrdersReport(
      {
        uid: 'staff-1',
        tid: 'tenant-1',
        role: 'STAFF',
        actorType: 'STAFF',
        restaurantAccess: {
          allRestaurants: true,
          restaurantIds: [],
        },
      } as never,
      {},
    );

    expect(repository.getOrdersReport).toHaveBeenCalledWith(
      { tenantId: 'tenant-1' },
      expect.objectContaining({
        restaurantId: undefined,
        branchId: undefined,
      }),
    );
    expect(result.data).toMatchObject({
      totalOrders: 7,
      totalRevenue: 245,
    });
  });

  it('returns global order totals for staff assigned to the super-admin panel', async () => {
    const repository = {
      getOrdersReport: jest.fn().mockResolvedValue({
        totalOrders: 45,
        totalRevenue: 1557,
        averageOrderValue: 34.6,
        statusBreakdown: [],
        orderTypeBreakdown: [],
        paymentStatusBreakdown: [],
        topItems: [],
      }),
    };
    const service = new AdminReportsService(repository as never);

    const result = await service.getOrdersReport(
      {
        uid: 'staff-1',
        role: 'STAFF',
        actorType: 'STAFF',
        panelType: 'SUPER_ADMIN',
      } as never,
      {},
    );

    expect(repository.getOrdersReport).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        restaurantId: undefined,
        branchId: undefined,
      }),
    );
    expect(result.data.totalOrders).toBe(45);
  });

  it('returns an empty date-scoped report for super-admin staff and the selected restaurant', async () => {
    const repository = {
      findRestaurantScope: jest.fn().mockResolvedValue({
        id: 'restaurant-1',
        tenantId: 'tenant-1',
      }),
      getOrdersReport: jest.fn().mockResolvedValue({
        totalOrders: 0,
        successfulOrders: 0,
        totalRevenue: 0,
        averageOrderValue: 0,
        statusBreakdown: [],
        orderTypeBreakdown: [],
        paymentStatusBreakdown: [],
        topItems: [],
        orders: [],
        payoutActivity: [],
      }),
    };
    const service = new AdminReportsService(repository as never);
    const query = {
      restaurantId: 'restaurant-1',
      fromDate: '2026-09-27T22:00:00.000Z',
      toDate: '2026-09-28T09:18:00.000Z',
    };

    const result = await service.getOrdersReport(
      {
        uid: 'staff-1',
        role: 'STAFF',
        actorType: 'STAFF',
        panelType: 'SUPER_ADMIN',
      } as never,
      query,
    );

    expect(repository.findRestaurantScope).toHaveBeenCalledWith('restaurant-1');
    expect(repository.getOrdersReport).toHaveBeenCalledWith(
      { tenantId: 'tenant-1', restaurantId: 'restaurant-1' },
      expect.objectContaining(query),
    );
    expect(result.data).toMatchObject({
      totalOrders: 0,
      orders: [],
      filters: query,
    });
  });

  it('lists generated invoices for business admin scope', async () => {
    const repository = {
      listInvoices: jest.fn().mockResolvedValue([
        {
          id: 'order-12345678',
          restaurantId: 'restaurant-1',
          branchId: 'branch-1',
          orderType: 'DELIVERY',
          status: 'DELIVERED',
          paymentStatus: 'PAID',
          paymentMethod: 'CARD',
          subtotal: 1000,
          taxAmount: 50,
          deliveryFee: 100,
          discountAmount: 25,
          walletAppliedAmount: 0,
          loyaltyDiscountAmount: 0,
          totalAmount: 1125,
          paidAt: new Date('2026-05-12T10:00:00.000Z'),
          createdAt: new Date('2026-05-12T09:55:00.000Z'),
          orderTime: new Date('2026-05-12T09:55:00.000Z'),
          restaurant: {
            id: 'restaurant-1',
            name: 'Restaurant',
            slug: 'restaurant',
          },
          branch: { id: 'branch-1', name: 'Main' },
          customer: {
            id: 'customer-1',
            email: 'customer@test.com',
            profile: { firstName: 'Ali', lastName: 'Khan', phone: '123' },
          },
          transactions: [
            {
              id: 'txn-1',
              type: 'CHARGE',
              status: 'PAID',
              amount: 1125,
              currency: 'PKR',
              paymentMethod: 'CARD',
              providerRef: 'ref-1',
              processedAt: new Date('2026-05-12T10:00:00.000Z'),
              createdAt: new Date('2026-05-12T10:00:00.000Z'),
            },
          ],
          _count: { items: 2 },
        },
      ]),
    };

    const service = new AdminReportsService(repository as never);

    const result = await service.listInvoices(
      {
        uid: 'business-1',
        tid: 'tenant-1',
        rid: 'restaurant-1',
        role: 'BUSINESS_ADMIN',
      } as never,
      {},
    );

    expect(repository.listInvoices).toHaveBeenCalledWith(
      { tenantId: 'tenant-1', restaurantId: 'restaurant-1' },
      expect.objectContaining({ restaurantId: 'restaurant-1' }),
    );
    expect(result.data[0]).toEqual(
      expect.objectContaining({
        invoiceNumber: 'INV-12345678',
        totalAmount: 1125,
        itemsCount: 2,
      }),
    );
  });

  it('lists safe generated invoice audit metadata for business admin scope', async () => {
    const repository = {
      listGeneratedInvoices: jest.fn().mockResolvedValue({
        items: [
          {
            id: 'generated-1',
            invoiceNumber: 'SUB-INV-12345678-20260701',
            kind: 'SUBSCRIPTION',
            status: 'SENT',
            tenantId: 'tenant-1',
            restaurantId: 'restaurant-1',
            branchId: null,
            customerId: null,
            orderId: null,
            subscriptionId: 'subscription-1',
            periodFrom: new Date('2026-06-01T00:00:00.000Z'),
            periodTo: new Date('2026-07-01T00:00:00.000Z'),
            currency: 'PKR',
            totalAmount: 1250,
            snapshot: {
              locale: 'de',
              generation: {
                source: 'MANUAL',
                reason: 'Corrected payout period',
                idempotencyKey: 'must-not-leak',
              },
            },
            generatedById: 'actor-1',
            events: [
              {
                id: 'event-1',
                eventType: 'GENERATED',
                actorId: 'actor-1',
                createdAt: new Date('2026-07-01T00:30:00.000Z'),
              },
            ],
            sentCount: 1,
            downloadedCount: 0,
            lastSentAt: new Date('2026-07-01T01:00:00.000Z'),
            lastSentTo: 'billing@restaurant.test',
            createdAt: new Date('2026-07-01T00:30:00.000Z'),
            updatedAt: new Date('2026-07-01T01:00:00.000Z'),
          },
        ],
        total: 1,
      }),
      listGeneratedInvoiceActors: jest.fn().mockResolvedValue([
        {
          id: 'actor-1',
          email: 'auditor@example.test',
          profile: { firstName: 'Ada', lastName: 'Lovelace' },
        },
      ]),
      listGeneratedInvoiceRestaurants: jest.fn().mockResolvedValue([
        {
          id: 'restaurant-1',
          name: 'Pizza House',
          tenant: { id: 'tenant-1', name: 'Tenant One' },
        },
      ]),
    };

    const service = new AdminReportsService(repository as never);

    const result = await service.listGeneratedInvoices(
      {
        uid: 'business-1',
        tid: 'tenant-1',
        rid: 'restaurant-1',
        role: 'BUSINESS_ADMIN',
      } as never,
      { kind: 'SUBSCRIPTION' } as never,
    );

    expect(repository.listGeneratedInvoices).toHaveBeenCalledWith(
      { tenantId: 'tenant-1', restaurantId: 'restaurant-1' },
      expect.objectContaining({
        restaurantId: 'restaurant-1',
        kind: 'SUBSCRIPTION',
      }),
    );
    expect(repository.listGeneratedInvoiceActors).toHaveBeenCalledWith([
      'actor-1',
    ]);
    expect(result.data[0]).toEqual(
      expect.objectContaining({
        invoiceNumber: 'SUB-INV-12345678-20260701',
        kind: 'SUBSCRIPTION',
        totalAmount: 1250,
        documentType: 'INVOICE',
        restaurant: { id: 'restaurant-1', name: 'Pizza House' },
        tenant: { id: 'tenant-1', name: 'Tenant One' },
        generationSource: 'MANUAL',
        generatedBy: {
          id: 'actor-1',
          displayName: 'Ada Lovelace',
          email: 'auditor@example.test',
        },
        generationReason: 'Corrected payout period',
        locale: 'de',
        generatedAt: new Date('2026-07-01T00:30:00.000Z'),
        auditEvents: [
          {
            id: 'event-1',
            type: 'GENERATED',
            occurredAt: new Date('2026-07-01T00:30:00.000Z'),
            actor: {
              id: 'actor-1',
              displayName: 'Ada Lovelace',
              email: 'auditor@example.test',
            },
          },
        ],
      }),
    );
    expect(result.data[0]).not.toHaveProperty('snapshot');
    expect(result.data[0]).not.toHaveProperty('sourceKey');
    expect(JSON.stringify(result.data[0])).not.toContain('must-not-leak');
  });

  it('lets a super admin cancel an issued generated invoice', async () => {
    const issued = {
      id: 'generated-1',
      invoiceNumber: 'WPO-INV-1',
      kind: 'WEEKLY_PAYOUT',
      status: 'ISSUED',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: null,
      customerId: null,
      orderId: null,
      subscriptionId: null,
      periodFrom: new Date('2026-08-03T00:00:00.000Z'),
      periodTo: new Date('2026-08-10T00:00:00.000Z'),
      currency: 'EUR',
      totalAmount: 100,
      sentCount: 0,
      downloadedCount: 0,
      lastSentAt: null,
      lastSentTo: null,
      createdAt: new Date('2026-08-10T00:30:00.000Z'),
      updatedAt: new Date('2026-08-10T00:30:00.000Z'),
      snapshot: { restaurant: { name: 'Pizza House' } },
    };
    const repository = {
      findGeneratedInvoiceByIdUnscoped: jest.fn().mockResolvedValue(issued),
      cancelGeneratedInvoice: jest
        .fn()
        .mockResolvedValue({ ...issued, status: 'CANCELLED' }),
    };
    const service = new AdminReportsService(repository as never);

    const result = await service.cancelGeneratedInvoice(
      { uid: 'super-1', role: 'SUPER_ADMIN' } as never,
      issued.id,
    );

    expect(repository.cancelGeneratedInvoice).toHaveBeenCalledWith(
      issued.id,
      'super-1',
    );
    expect(result.data.status).toBe('CANCELLED');
  });

  it('recreates a cancelled generated invoice as a new immutable record', async () => {
    const cancelled = {
      id: 'generated-1',
      invoiceNumber: 'WPO-INV-1',
      sourceKey: 'weekly:restaurant-1:2026-08-03',
      kind: 'WEEKLY_PAYOUT',
      status: 'CANCELLED',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: null,
      customerId: null,
      orderId: null,
      subscriptionId: null,
      periodFrom: new Date('2026-08-03T00:00:00.000Z'),
      periodTo: new Date('2026-08-10T00:00:00.000Z'),
      currency: 'EUR',
      totalAmount: 100,
      sentCount: 0,
      downloadedCount: 0,
      lastSentAt: null,
      lastSentTo: null,
      createdAt: new Date('2026-08-10T00:30:00.000Z'),
      updatedAt: new Date('2026-08-10T00:30:00.000Z'),
      snapshot: { restaurant: { name: 'Pizza House' } },
    };
    const repository = {
      findGeneratedInvoiceByIdUnscoped: jest.fn().mockResolvedValue(cancelled),
      recreateGeneratedInvoice: jest
        .fn()
        .mockImplementation(
          (input: { invoiceNumber: string; sourceKey: string }) =>
            Promise.resolve({
              ...cancelled,
              id: 'generated-2',
              invoiceNumber: input.invoiceNumber,
              sourceKey: input.sourceKey,
              status: 'ISSUED',
            }),
        ),
    };
    const service = new AdminReportsService(repository as never);

    const result = await service.recreateGeneratedInvoice(
      { uid: 'super-1', role: 'SUPER_ADMIN' } as never,
      cancelled.id,
    );

    expect(repository.recreateGeneratedInvoice).toHaveBeenCalledWith(
      expect.objectContaining({
        cancelledInvoiceId: cancelled.id,
        actorId: 'super-1',
      }),
    );
    expect(result.data.id).toBe('generated-2');
    expect(result.data.invoiceNumber).toMatch(/^WPO-INV-1-R-/);
  });

  it('resends a reviewed payout attachment in its persisted locale', async () => {
    const invoice = {
      id: 'generated-1',
      invoiceNumber: 'PAY-INV-1',
      sourceKey: 'payout-1:period-1',
      kind: 'WEEKLY_PAYOUT',
      status: 'ISSUED',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: null,
      customerId: null,
      orderId: null,
      subscriptionId: 'subscription-1',
      periodFrom: new Date('2026-08-01T00:00:00.000Z'),
      periodTo: new Date('2026-09-01T00:00:00.000Z'),
      currency: 'EUR',
      totalAmount: 125,
      sentCount: 0,
      downloadedCount: 0,
      lastSentAt: null,
      lastSentTo: null,
      createdAt: new Date('2026-09-01T00:00:00.000Z'),
      updatedAt: new Date('2026-09-01T00:00:00.000Z'),
      snapshot: {
        locale: 'de',
        restaurant: {
          name: 'Pizza House',
          billingEmail: 'billing@pizza.de',
        },
      },
    };
    const repository = {
      findGeneratedInvoiceByIdUnscoped: jest.fn().mockResolvedValue(invoice),
    };
    const mailer = { sendEmail: jest.fn().mockResolvedValue(undefined) };
    const invoiceRecords = {
      recordEmail: jest
        .fn()
        .mockResolvedValue({ ...invoice, status: 'SENT', sentCount: 1 }),
    };
    const packagePlans = {
      resolveRestaurantInvoiceRecipient: jest
        .fn()
        .mockResolvedValue('owner@pizza.de'),
      generateStoredInvoicePdf: jest.fn().mockReturnValue(Buffer.from('pdf')),
    };
    const service = new AdminReportsService(
      repository as never,
      mailer as never,
      undefined,
      invoiceRecords as never,
      packagePlans as never,
    );

    const result = await service.resendGeneratedInvoice(
      { uid: 'super-1', role: 'SUPER_ADMIN' } as never,
      invoice.id,
    );

    expect(packagePlans.generateStoredInvoicePdf).toHaveBeenCalledWith(
      'WEEKLY_PAYOUT',
      invoice.snapshot,
    );
    expect(mailer.sendEmail).toHaveBeenCalledWith(
      'owner@pizza.de',
      expect.stringContaining(invoice.invoiceNumber),
      expect.any(String),
      expect.objectContaining({ attachments: [expect.any(Object)] }),
    );
    expect(invoiceRecords.recordEmail).toHaveBeenCalledWith(
      invoice.id,
      'owner@pizza.de',
      'super-1',
    );
    expect(result.data.status).toBe('SENT');
  });

  it('does not resend a cancelled generated invoice', async () => {
    const repository = {
      findGeneratedInvoiceByIdUnscoped: jest.fn().mockResolvedValue({
        id: 'generated-1',
        status: 'CANCELLED',
      }),
    };
    const service = new AdminReportsService(repository as never);

    await expect(
      service.resendGeneratedInvoice(
        { uid: 'super-1', role: 'SUPER_ADMIN' } as never,
        'generated-1',
      ),
    ).rejects.toThrow('must be recreated before sending');
  });

  it('lists generated invoice history for permission-authorized staff scope', async () => {
    const repository = {
      listGeneratedInvoices: jest
        .fn()
        .mockResolvedValue({ items: [], total: 0 }),
    };
    const service = new AdminReportsService(repository as never);

    await service.listGeneratedInvoices(
      {
        uid: 'staff-1',
        actorType: 'STAFF',
        role: 'STAFF',
        tid: 'tenant-1',
        rid: 'restaurant-1',
      } as never,
      {
        restaurantId: 'restaurant-1',
        kind: 'SUBSCRIPTION',
      } as never,
    );

    expect(repository.listGeneratedInvoices).toHaveBeenCalledWith(
      { tenantId: 'tenant-1', restaurantId: 'restaurant-1' },
      expect.objectContaining({
        restaurantId: 'restaurant-1',
        kind: 'SUBSCRIPTION',
      }),
    );
  });

  it('returns generated invoice details for branch admin scope', async () => {
    const repository = {
      findInvoiceOrder: jest.fn().mockResolvedValue({
        id: 'order-12345678',
        tenantId: 'tenant-1',
        restaurantId: 'restaurant-1',
        branchId: 'branch-1',
        orderType: 'TAKEAWAY',
        status: 'DELIVERED',
        paymentStatus: 'PAID',
        paymentMethod: 'CASH',
        subtotal: 500,
        taxAmount: 0,
        deliveryFee: 0,
        discountAmount: 0,
        walletAppliedAmount: 0,
        loyaltyDiscountAmount: 0,
        totalAmount: 500,
        paidAt: new Date('2026-05-12T10:00:00.000Z'),
        createdAt: new Date('2026-05-12T09:55:00.000Z'),
        orderTime: new Date('2026-05-12T09:55:00.000Z'),
        restaurant: {
          id: 'restaurant-1',
          name: 'Restaurant',
          slug: 'restaurant',
          supportContact: { email: 'billing@restaurant.test', phone: '555' },
          settings: {
            invoice: {
              businessName: 'Restaurant GmbH',
              taxNumber: 'VAT-123',
              billingAddress: {
                street: 'Main Street 1,',
                city: 'Berlin',
                country: 'Germany',
              },
              bankDetails: {
                accountHolder: 'Restaurant GmbH',
                bankName: 'Demo Bank',
                iban: 'DE123',
              },
            },
          },
        },
        branch: {
          id: 'branch-1',
          name: 'Main',
          settings: { contact: { phone: '+49 201 123456' } },
        },
        customer: {
          id: 'customer-1',
          email: 'customer@test.com',
          profile: null,
        },
        coupon: null,
        deliveryAddress: {
          id: 'address-1',
          street: 'Customer Street 2,',
          area: ' , ',
          postalCode: '10115',
          city: 'Berlin',
          state: 'BE',
          country: 'Germany',
        },
        items: [
          {
            id: 'order-item-1',
            menuItemId: 'item-1',
            menuItemName: 'Burger',
            variationId: null,
            variationName: null,
            unitPrice: 500,
            quantity: 1,
            lineTotal: 500,
            note: null,
            snapshotModifiers: null,
            createdAt: new Date('2026-05-12T09:55:00.000Z'),
          },
        ],
        transactions: [],
      }),
    };

    const service = new AdminReportsService(repository as never);

    const result = await service.getInvoice(
      {
        uid: 'branch-admin-1',
        tid: 'tenant-1',
        rid: 'restaurant-1',
        bid: 'branch-1',
        role: 'BRANCH_ADMIN',
      } as never,
      'order-12345678',
      {},
    );

    expect(repository.findInvoiceOrder).toHaveBeenCalledWith(
      {
        tenantId: 'tenant-1',
        restaurantId: 'restaurant-1',
        branchId: 'branch-1',
      },
      'order-12345678',
      { restaurantId: 'restaurant-1', branchId: 'branch-1' },
    );
    expect(result.data.items[0]).toEqual(
      expect.objectContaining({ menuItemName: 'Burger', lineTotal: 500 }),
    );
    expect(result.data.business).toEqual(
      expect.objectContaining({
        name: 'Restaurant GmbH',
        phone: '+49 201 123456',
        taxNumber: 'VAT-123',
      }),
    );
    expect(result.data.business.billingAddress.formatted).toBe(
      'Main Street 1, Berlin, Germany',
    );
    expect(result.data.business.bankDetails.iban).toBe('DE123');
    expect(result.data.customerBillingAddress.formatted).toBe(
      'Customer Street 2, 10115 Berlin, BE, Germany',
    );
    expect(result.data.taxBreakdown).toEqual({
      label: 'VAT/Tax (inclusive)',
      taxableAmount: 500,
      taxAmount: 0,
      ratePercentage: 0,
    });
    expect(result.data.payment).toEqual(
      expect.objectContaining({ currency: 'PKR', providerReference: null }),
    );
    expect(result.message).toBe('Invoice fetched successfully');
  });

  it('downloads a tenant-scoped subscription invoice from generated history', async () => {
    const repository = {
      findGeneratedInvoiceById: jest.fn().mockResolvedValue({
        id: 'generated-1',
        invoiceNumber: 'SUB-INV-202607',
        kind: 'SUBSCRIPTION',
        status: 'ISSUED',
        tenantId: 'tenant-1',
        restaurantId: 'restaurant-1',
        branchId: null,
        orderId: null,
        currency: 'EUR',
        totalAmount: 125,
        periodFrom: new Date('2026-07-01T00:00:00.000Z'),
        periodTo: new Date('2026-07-31T23:59:59.000Z'),
        createdAt: new Date('2026-07-28T00:00:00.000Z'),
        snapshot: {
          tenant: { name: 'Tenant One' },
          restaurant: { name: 'Pizza House' },
          totals: { subscriptionFee: 125 },
        },
      }),
    };
    const invoiceRecordsService = {
      recordDownload: jest.fn().mockResolvedValue(undefined),
    };
    const packagePlansService = {
      generateStoredInvoicePdf: jest
        .fn()
        .mockReturnValue(Buffer.from('%PDF-1.4\nOrder Payment Details')),
    };
    const service = new AdminReportsService(
      repository as never,
      undefined,
      undefined,
      invoiceRecordsService as never,
      packagePlansService as never,
    );

    const result = await service.downloadGeneratedInvoicePdf(
      {
        uid: 'business-1',
        tid: 'tenant-1',
        rid: 'restaurant-1',
        role: 'BUSINESS_ADMIN',
      } as never,
      'generated-1',
      { locale: 'de' },
    );

    expect(repository.findGeneratedInvoiceById).toHaveBeenCalledWith(
      { tenantId: 'tenant-1', restaurantId: 'restaurant-1' },
      'generated-1',
    );
    expect(result.fileName).toBe('SUB-INV-202607.pdf');
    expect(result.content.toString('utf8')).toContain('Order Payment Details');
    expect(packagePlansService.generateStoredInvoicePdf).toHaveBeenCalledWith(
      'SUBSCRIPTION',
      expect.objectContaining({ totals: { subscriptionFee: 125 } }),
      'de',
    );
    expect(invoiceRecordsService.recordDownload).toHaveBeenCalledWith(
      'generated-1',
      'business-1',
    );
  });

  it('downloads historical payout snapshots with one bounded invoice lookup', async () => {
    const invoice = {
      id: 'payout-history-1',
      invoiceNumber: 'WPO-INV-1',
      kind: 'WEEKLY_PAYOUT',
      status: 'ISSUED',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: null,
      orderId: null,
      snapshot: { locale: 'de', lineItems: [] },
    };
    const repository = {
      findGeneratedInvoiceById: jest.fn().mockResolvedValue(invoice),
    };
    const invoiceRecordsService = {
      recordDownload: jest.fn().mockResolvedValue(undefined),
    };
    const packagePlansService = {
      generateStoredInvoicePdf: jest.fn().mockResolvedValue(Buffer.from('pdf')),
    };
    const service = new AdminReportsService(
      repository as never,
      undefined,
      undefined,
      invoiceRecordsService as never,
      packagePlansService as never,
    );

    await service.downloadGeneratedInvoicePdf(
      {
        uid: 'business-1',
        tid: 'tenant-1',
        rid: 'restaurant-1',
        role: 'BUSINESS_ADMIN',
      } as never,
      invoice.id,
      { locale: 'en' },
    );

    expect(repository.findGeneratedInvoiceById).toHaveBeenCalledTimes(1);
    expect(repository.findGeneratedInvoiceById).toHaveBeenCalledWith(
      { tenantId: 'tenant-1', restaurantId: 'restaurant-1' },
      invoice.id,
    );
    expect(packagePlansService.generateStoredInvoicePdf).toHaveBeenCalledTimes(
      1,
    );
    expect(packagePlansService.generateStoredInvoicePdf).toHaveBeenCalledWith(
      'WEEKLY_PAYOUT',
      invoice.snapshot,
      'en',
    );
    expect(invoiceRecordsService.recordDownload).toHaveBeenCalledTimes(1);
  });

  it('does not expose a generated invoice outside the actor scope', async () => {
    const repository = {
      findGeneratedInvoiceById: jest.fn().mockResolvedValue(null),
    };
    const service = new AdminReportsService(repository as never);

    await expect(
      service.downloadGeneratedInvoicePdf(
        {
          uid: 'branch-admin-1',
          tid: 'tenant-1',
          rid: 'restaurant-1',
          bid: 'branch-1',
          role: 'BRANCH_ADMIN',
        } as never,
        'another-tenant-invoice',
        {},
      ),
    ).rejects.toThrow('Generated invoice not found');
    expect(repository.findGeneratedInvoiceById).toHaveBeenCalledWith(
      {
        tenantId: 'tenant-1',
        restaurantId: 'restaurant-1',
        branchId: 'branch-1',
      },
      'another-tenant-invoice',
    );
  });

  it('does not expose a generated invoice under a different requested kind', async () => {
    const repository = {
      findGeneratedInvoiceById: jest.fn().mockResolvedValue({
        id: 'generated-1',
        kind: 'SUBSCRIPTION',
      }),
    };
    const service = new AdminReportsService(repository as never);

    await expect(
      service.downloadGeneratedInvoicePdf(
        {
          uid: 'staff-1',
          tid: 'tenant-1',
          rid: 'restaurant-1',
          role: 'STAFF',
          actorType: 'STAFF',
        } as never,
        'generated-1',
        { kind: 'ORDER' } as never,
      ),
    ).rejects.toThrow('Generated invoice not found');
  });

  it('returns generated invoice PDF content for download', async () => {
    const repository = {
      findInvoiceOrder: jest.fn().mockResolvedValue({
        id: 'order-12345678',
        tenantId: 'tenant-1',
        restaurantId: 'restaurant-1',
        branchId: 'branch-1',
        orderType: 'DELIVERY',
        status: 'DELIVERED',
        paymentStatus: 'PAID',
        paymentMethod: 'CARD',
        subtotal: 1000,
        taxAmount: 50,
        deliveryFee: 100,
        discountAmount: 25,
        walletAppliedAmount: 0,
        loyaltyDiscountAmount: 0,
        totalAmount: 1125,
        paidAt: new Date('2026-05-12T10:00:00.000Z'),
        deliveredAt: new Date('2026-05-12T10:20:00.000Z'),
        createdAt: new Date('2026-05-12T09:55:00.000Z'),
        orderTime: new Date('2026-05-12T09:55:00.000Z'),
        restaurant: {
          id: 'restaurant-1',
          name: 'Restaurant',
          slug: 'restaurant',
          supportContact: null,
          settings: {
            invoice: {
              businessName: 'Restaurant GmbH',
              taxNumber: 'VAT-123',
              bankDetails: { bankName: 'Demo Bank', iban: 'DE123' },
            },
          },
        },
        branch: { id: 'branch-1', name: 'Main', settings: null },
        customer: {
          id: 'customer-1',
          email: 'customer@test.com',
          profile: { firstName: 'Ali', lastName: 'Khan', phone: '123' },
        },
        coupon: null,
        deliveryAddress: null,
        items: [
          {
            id: 'order-item-1',
            menuItemId: 'item-1',
            menuItemName: 'Deal component',
            variationId: null,
            variationName: null,
            unitPrice: 0,
            quantity: 1,
            lineTotal: 35.4,
            note: null,
            snapshotModifiers: {
              dealId: 'deal-1',
              dealName: 'Family Deal',
              dealSnapshotVersion: 1,
              dealQuantity: 1,
              dealUnitPrice: 35.4,
              dealTotal: 35.4,
              modifiers: [
                {
                  modifierId: 'paid-extra',
                  name: 'Paid extras',
                  quantity: 1,
                  chargedQuantity: 1,
                  unitPrice: 10.5,
                },
              ],
            },
            createdAt: new Date('2026-05-12T09:55:00.000Z'),
          },
        ],
        transactions: [],
      }),
    };
    const invoiceRecordsService = {
      persist: jest.fn().mockResolvedValue({ id: 'invoice-record-1' }),
    };
    const service = new AdminReportsService(
      repository as never,
      undefined,
      { getDefaultCurrencyCode: jest.fn().mockResolvedValue('EUR') } as never,
      invoiceRecordsService as never,
    );

    const result = await service.downloadInvoicePdf(
      {
        uid: 'business-1',
        tid: 'tenant-1',
        rid: 'restaurant-1',
        role: 'BUSINESS_ADMIN',
      } as never,
      'order-12345678',
      {},
    );

    expect(result.fileName).toBe('INV-12345678.pdf');
    expect(result.mimeType).toBe('application/pdf');
    expect(result.content.toString('utf8')).toContain('%PDF-1.4');
    expect(result.content.toString('utf8')).toContain(
      'VAT/Tax \\(inclusive\\) \\(5%\\):',
    );
    expect(result.content.toString('utf8')).toContain('(50.00) Tj');
    expect(result.content.toString('utf8')).not.toContain('Payment Status');
    expect(result.content.toString('utf8')).toContain('Family Deal');
    expect(result.content.toString('utf8')).toContain('35.40 EUR');
    expect(result.content.toString('utf8')).toContain('Paid extras');
    expect(result.content.toString('utf8')).not.toContain(
      'Deal component x1 @ 0.00',
    );
    expect(result.content.toString('utf8')).not.toContain(
      'Restaurant GmbH · Main',
    );
    expect(invoiceRecordsService.persist).toHaveBeenCalledWith(
      expect.objectContaining({
        invoiceNumber: 'INV-12345678',
        orderId: 'order-12345678',
        eventType: 'DOWNLOADED',
      }),
    );

    const germanResult = await service.downloadInvoicePdf(
      {
        uid: 'business-1',
        tid: 'tenant-1',
        rid: 'restaurant-1',
        role: 'BUSINESS_ADMIN',
      } as never,
      'order-12345678',
      { locale: 'de' },
    );
    const germanPdf = germanResult.content.toString('utf8');

    expect(germanPdf).toContain('Bestellrechnung');
    expect(germanPdf).toContain('Rechnungsnr.');
    expect(germanPdf).toContain('W\\344hrung');
    expect(germanPdf).toContain('Liefergeb\\374hr');
    expect(germanPdf).not.toContain('Payment Status');
    expect(germanPdf).not.toContain('Zahlungsstatus');
  });

  it('generates report export CSV and sends it to email', async () => {
    const repository = {
      exportOrders: jest.fn().mockResolvedValue([
        {
          id: 'order-1',
          restaurantId: 'restaurant-1',
          branchId: 'branch-1',
          orderType: 'DELIVERY',
          status: 'DELIVERED',
          paymentStatus: 'PAID',
          paymentMethod: 'CARD',
          subtotal: 1000,
          taxAmount: 50,
          deliveryFee: 100,
          discountAmount: 25,
          totalAmount: 1125,
          createdAt: new Date('2026-05-12T09:55:00.000Z'),
          orderTime: new Date('2026-05-12T09:55:00.000Z'),
          branch: { id: 'branch-1', name: 'Main' },
          customer: {
            id: 'customer-1',
            email: 'customer@test.com',
            profile: { firstName: 'Ali', lastName: 'Khan', phone: '123' },
          },
          items: [
            {
              menuItemName: 'Burger',
              variationName: null,
              quantity: 1,
            },
          ],
          coupon: null,
          deliveryman: null,
        },
      ]),
    };
    const sendEmail = jest.fn<
      Promise<void>,
      [string, string, string, unknown]
    >();
    sendEmail.mockResolvedValue(undefined);
    const mailerService = { sendEmail };
    const service = new AdminReportsService(
      repository as never,
      mailerService as never,
    );

    const result = await service.sendExportEmail(
      {
        uid: 'business-1',
        tid: 'tenant-1',
        rid: 'restaurant-1',
        role: 'BUSINESS_ADMIN',
      } as never,
      {
        type: 'orders',
        email: 'manager@test.com',
      } as never,
    );

    expect(repository.exportOrders).toHaveBeenCalledWith(
      { tenantId: 'tenant-1', restaurantId: 'restaurant-1' },
      expect.objectContaining({ restaurantId: 'restaurant-1' }),
    );
    const expectedFileName = `orders-export-restaurant-1-${new Date()
      .toISOString()
      .slice(0, 10)}.csv`;
    expect(mailerService.sendEmail).toHaveBeenCalledWith(
      'manager@test.com',
      'DeliveryWays orders export',
      'Hi,\n\nYour orders export is attached.\nRows: 1\nFile: ' +
        expectedFileName +
        '\n\nDeliveryWays',
      {
        attachments: [
          {
            filename: expectedFileName,
            content: Buffer.from(
              'orderId,restaurantId,branchId,branchName,customerId,customerName,customerEmail,customerPhone,orderType,status,paymentStatus,paymentMethod,itemsCount,itemsSummary,subtotal,taxAmount,deliveryFee,discountAmount,totalAmount,couponCode,deliverymanName,createdAt,orderTime\norder-1,restaurant-1,branch-1,Main,customer-1,Ali Khan,customer@test.com,123,DELIVERY,DELIVERED,PAID,CARD,1,Burger x1,1000,50,100,25,1125,,,2026-05-12T09:55:00.000Z,2026-05-12T09:55:00.000Z',
              'utf8',
            ),
            contentType: 'text/csv',
          },
        ],
      },
    );
    expect(result.data.type).toBe('orders');
    expect(result.data.sentTo).toBe('manager@test.com');
    expect(result.data.mimeType).toBe('text/csv');
    expect(result.data.rowCount).toBe(1);
    expect(result.message).toBe(
      'Report export generated and sent successfully',
    );
  });

  it('generates invoice PDF and sends it to customer email', async () => {
    const repository = {
      findInvoiceOrder: jest.fn().mockResolvedValue({
        id: 'order-12345678',
        tenantId: 'tenant-1',
        restaurantId: 'restaurant-1',
        branchId: 'branch-1',
        orderType: 'DELIVERY',
        status: 'DELIVERED',
        paymentStatus: 'PAID',
        paymentMethod: 'CARD',
        subtotal: 1000,
        taxAmount: 50,
        deliveryFee: 100,
        discountAmount: 25,
        walletAppliedAmount: 0,
        loyaltyDiscountAmount: 0,
        totalAmount: 1125,
        paidAt: new Date('2026-05-12T10:00:00.000Z'),
        createdAt: new Date('2026-05-12T09:55:00.000Z'),
        orderTime: new Date('2026-05-12T09:55:00.000Z'),
        restaurant: {
          id: 'restaurant-1',
          name: 'Restaurant',
          slug: 'restaurant',
        },
        branch: { id: 'branch-1', name: 'Main' },
        customer: {
          id: 'customer-1',
          email: 'customer@test.com',
          profile: { firstName: 'Ali', lastName: 'Khan', phone: '123' },
        },
        coupon: null,
        items: [
          {
            id: 'order-item-1',
            menuItemId: 'item-1',
            menuItemName: 'Burger',
            variationId: null,
            variationName: null,
            unitPrice: 1000,
            quantity: 1,
            lineTotal: 1000,
            note: null,
            snapshotModifiers: null,
            createdAt: new Date('2026-05-12T09:55:00.000Z'),
          },
        ],
        transactions: [
          {
            id: 'txn-1',
            type: 'CHARGE',
            status: 'PAID',
            amount: 1125,
            currency: 'PKR',
            paymentMethod: 'CARD',
            providerRef: 'ref-1',
            processedAt: new Date('2026-05-12T10:00:00.000Z'),
            createdAt: new Date('2026-05-12T10:00:00.000Z'),
          },
        ],
      }),
    };
    const mailerService = { sendEmail: jest.fn().mockResolvedValue(undefined) };
    const service = new AdminReportsService(
      repository as never,
      mailerService as never,
    );

    const result = await service.sendInvoiceEmail(
      {
        uid: 'business-1',
        tid: 'tenant-1',
        rid: 'restaurant-1',
        role: 'BUSINESS_ADMIN',
      } as never,
      'order-12345678',
      {},
    );

    expect(repository.findInvoiceOrder).toHaveBeenCalledWith(
      { tenantId: 'tenant-1', restaurantId: 'restaurant-1' },
      'order-12345678',
      { restaurantId: 'restaurant-1', branchId: undefined },
    );
    expect(mailerService.sendEmail).toHaveBeenCalledWith(
      'customer@test.com',
      'Invoice INV-12345678 for order order-12345678',
      expect.stringContaining('Please find attached invoice INV-12345678'),
      {
        attachments: [
          expect.objectContaining({
            filename: 'INV-12345678.pdf',
            contentType: 'application/pdf',
          }),
        ],
      },
    );
    expect(result).toEqual({
      data: {
        invoiceNumber: 'INV-12345678',
        orderId: 'order-12345678',
        sentTo: 'customer@test.com',
        fileName: 'INV-12345678.pdf',
        mimeType: 'application/pdf',
      },
      message: 'Invoice generated and sent successfully',
    });
  });
  it('returns cursor meta, branch display data, and restaurant-local inclusive day bounds', async () => {
    const invoice = (id: string, branchId: string | null) => ({
      id,
      invoiceNumber: `INV-${id}`,
      kind: 'SUBSCRIPTION',
      status: 'ISSUED',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId,
      customerId: null,
      orderId: null,
      subscriptionId: 'subscription-1',
      periodFrom: null,
      periodTo: null,
      currency: 'EUR',
      totalAmount: 100,
      sentCount: 0,
      downloadedCount: 0,
      lastSentAt: null,
      lastSentTo: null,
      createdAt: new Date('2026-03-29T12:00:00.000Z'),
      updatedAt: new Date('2026-03-29T12:00:00.000Z'),
    });
    const repository = {
      listGeneratedInvoices: jest.fn().mockResolvedValue({
        items: [invoice('3', 'branch-1'), invoice('2', null)],
        total: 44,
      }),
      listGeneratedInvoiceBranches: jest
        .fn()
        .mockResolvedValue([{ id: 'branch-1', name: 'Main Branch' }]),
      listGeneratedInvoiceRestaurants: jest.fn().mockResolvedValue([
        {
          id: 'restaurant-1',
          name: 'Pizza House',
          tenant: { id: 'tenant-1', name: 'Tenant One' },
        },
      ]),
      findGeneratedInvoiceTimezoneScope: jest.fn().mockResolvedValue({
        settings: { timezone: 'Europe/Berlin' },
      }),
    };
    const service = new AdminReportsService(repository as never);

    const result = await service.listGeneratedInvoices(
      {
        uid: 'business-1',
        tid: 'tenant-1',
        rid: 'restaurant-1',
        role: 'BUSINESS_ADMIN',
      } as never,
      {
        kinds: ['SUBSCRIPTION', 'WEEKLY_PAYOUT'],
        fromDate: '2026-03-29',
        toDate: '2026-03-29',
        limit: 2,
      } as never,
    );

    expect(repository.listGeneratedInvoices).toHaveBeenCalledWith(
      { tenantId: 'tenant-1', restaurantId: 'restaurant-1' },
      expect.objectContaining({
        kinds: ['SUBSCRIPTION', 'WEEKLY_PAYOUT'],
        restaurantId: 'restaurant-1',
      }),
      {
        from: new Date('2026-03-28T23:00:00.000Z'),
        toExclusive: new Date('2026-03-29T22:00:00.000Z'),
      },
    );
    expect(result.meta).toEqual({
      page: 1,
      total: 44,
      totalPages: 22,
      hasMore: true,
      hasNextPage: true,
      hasPreviousPage: false,
      limit: 2,
    });
    expect(result.data[0].branch).toEqual({
      id: 'branch-1',
      name: 'Main Branch',
    });
    expect(repository.listGeneratedInvoiceBranches).toHaveBeenCalledTimes(1);
  });

  it('returns 14 rows on page three for a 44-document invoice history', async () => {
    const invoices = Array.from({ length: 14 }, (_, index) => ({
      id: 'invoice-' + (index + 1),
      invoiceNumber: index === 0 ? 'CRN-AMERICAN-1' : 'WPO-INV-' + (index + 1),
      kind: index === 0 ? 'SUBSCRIPTION' : 'WEEKLY_PAYOUT',
      status: 'SENT',
      tenantId: 'tenant-1',
      restaurantId: 'american-corner',
      branchId: null,
      customerId: null,
      orderId: null,
      subscriptionId: 'subscription-1',
      periodFrom: new Date('2026-11-08T23:00:00.000Z'),
      periodTo: new Date('2026-11-15T23:00:00.000Z'),
      currency: 'EUR',
      totalAmount: 100,
      sentCount: 1,
      downloadedCount: 0,
      lastSentAt: null,
      lastSentTo: null,
      createdAt: new Date('2026-11-20T10:00:00.000Z'),
      updatedAt: new Date('2026-11-20T10:00:00.000Z'),
    }));
    const repository = {
      listGeneratedInvoices: jest
        .fn()
        .mockResolvedValue({ items: invoices, total: 44 }),
      listGeneratedInvoiceRestaurants: jest.fn().mockResolvedValue([
        {
          id: 'american-corner',
          name: 'American Corner',
          tenant: { id: 'tenant-1', name: 'DeliveryWay Tenant' },
        },
      ]),
    };
    const service = new AdminReportsService(repository as never);

    const result = await service.listGeneratedInvoices(
      {
        uid: 'owner-1',
        tid: 'tenant-1',
        rid: 'american-corner',
        role: 'BUSINESS_ADMIN',
      } as never,
      { kind: 'WEEKLY_PAYOUT', page: 3, limit: 15 } as never,
    );

    expect(result.data).toHaveLength(14);
    expect(result.meta).toEqual({
      page: 3,
      total: 44,
      totalPages: 3,
      hasMore: false,
      hasNextPage: false,
      hasPreviousPage: true,
      limit: 15,
    });
    expect(result.data[0]).toMatchObject({
      documentType: 'CREDIT_NOTE',
      restaurant: { id: 'american-corner', name: 'American Corner' },
      tenant: { id: 'tenant-1', name: 'DeliveryWay Tenant' },
    });
    expect(repository.listGeneratedInvoiceRestaurants).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result)).not.toContain('snapshot');
  });
});
