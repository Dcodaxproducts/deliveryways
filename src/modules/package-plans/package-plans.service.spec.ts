import { writeFileSync } from 'node:fs';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import {
  BillingInterval,
  GeneratedInvoiceKind,
  PackageBillingModel,
  PackageCommissionType,
  PackagePayoutCycle,
  PaymentFeePayer,
  PaymentMethod,
  PaymentStatus,
  PaymentTransactionType,
  Prisma,
  SubscriptionAdjustmentDirection,
  SubscriptionAdjustmentSource,
  SubscriptionDeductionStatus,
  SubscriptionDeductionType,
  SubscriptionStatus,
} from '@prisma/client';
import { PackagePlansService } from './package-plans.service';
import {
  PayoutInvoiceEmailReconciliationAction,
  PayoutInvoiceLocale,
} from './dto';
import { legacyAmericanCornerPayoutSnapshot } from './legacy-payout-snapshot.fixture';

describe('PackagePlansService', () => {
  const manualDto = {
    restaurantId: 'restaurant-1',
    periodStart: '2026-11-02T23:00:00.000Z',
    periodEnd: '2026-11-09T23:00:00.000Z',
    locale: 'de',
    idempotencyKey: 'finance-fix-0001',
    reason: 'Correct approved weekly settlement',
  } as never;
  const superAdmin = { uid: 'admin-1', role: 'SUPER_ADMIN' } as never;

  it('restricts manual payout invoice generation to Superadmin', async () => {
    const service = new PackagePlansService({} as never);

    await expect(
      service.generateManualPayoutInvoice(
        { uid: 'business-1', role: 'BUSINESS_ADMIN' } as never,
        manualDto,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('replays a manual payout invoice by its stable idempotency key', async () => {
    const repository = {
      findFinalizedPayoutInvoice: jest.fn().mockResolvedValue({
        id: 'invoice-1',
        invoiceNumber: 'PAY-1',
        status: 'SENT',
        createdAt: new Date('2026-12-01T10:00:00.000Z'),
        periodFrom: new Date('2026-11-02T23:00:00.000Z'),
        periodTo: new Date('2026-11-09T23:00:00.000Z'),
        snapshot: { locale: 'de' },
      }),
    };
    const service = new PackagePlansService(repository as never);

    const result = await service.generateManualPayoutInvoice(
      superAdmin,
      manualDto,
    );

    expect(result.data).toEqual({
      invoiceId: 'invoice-1',
      id: 'invoice-1',
      invoiceNumber: 'PAY-1',
      status: 'SENT',
      createdAt: '2026-12-01T10:00:00.000Z',
      replayed: true,
      dryRun: false,
    });
    expect(repository.findFinalizedPayoutInvoice).toHaveBeenCalledWith(
      'payout:manual:restaurant-1:finance-fix-0001',
    );
  });

  it('matches the frontend generation adapter and requires the same idempotency key in the header', async () => {
    const repository = {
      findFinalizedPayoutInvoice: jest.fn().mockResolvedValue({
        id: 'invoice-1',
        invoiceNumber: 'PAY-1',
        status: 'SENT',
        createdAt: new Date('2026-12-01T10:00:00.000Z'),
        periodFrom: new Date('2026-11-02T23:00:00.000Z'),
        periodTo: new Date('2026-11-09T23:00:00.000Z'),
        snapshot: { locale: 'de' },
      }),
    };
    const service = new PackagePlansService(repository as never);
    const request = {
      restaurantId: 'restaurant-1',
      period: {
        from: '2026-11-02T23:00:00.000Z',
        to: '2026-11-09T23:00:00.000Z',
      },
      locale: PayoutInvoiceLocale.DE,
      idempotencyKey: 'finance-fix-0001',
    };

    await expect(
      service.generatePayoutInvoice(superAdmin, request, 'other-key'),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      service.generatePayoutInvoice(
        superAdmin,
        {
          ...request,
          period: {
            ...request.period,
            to: '2026-11-10T23:00:00.000Z',
          },
        },
        'finance-fix-0001',
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    await expect(
      service.generatePayoutInvoice(superAdmin, request, 'finance-fix-0001'),
    ).resolves.toEqual({
      data: {
        id: 'invoice-1',
        invoiceNumber: 'PAY-1',
        status: 'SENT',
        createdAt: '2026-12-01T10:00:00.000Z',
      },
    });
  });

  it('fails closed when another restaurant payout finalization owns the lock', async () => {
    const repository = {
      findFinalizedPayoutInvoice: jest.fn().mockResolvedValue(null),
      findOverlappingFinalizedPayoutInvoice: jest.fn().mockResolvedValue(null),
      acquireRestaurantPayoutSchedule: jest.fn().mockResolvedValue(null),
    };
    const service = new PackagePlansService(repository as never);

    await expect(
      service.generateManualPayoutInvoice(superAdmin, manualDto),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  const makePlan = (overrides: Record<string, unknown> = {}) => ({
    id: 'plan-1',
    tenantId: null,
    name: 'Hybrid Growth',
    description: null,
    billingModel: PackageBillingModel.HYBRID,
    billingInterval: BillingInterval.MONTHLY,
    planPrice: new Prisma.Decimal(5000),
    commissionType: PackageCommissionType.PERCENTAGE,
    commissionPercentage: new Prisma.Decimal(5),
    commissionFixedAmount: new Prisma.Decimal(0),
    commissionCapAmount: new Prisma.Decimal(250),
    vatPercentage: new Prisma.Decimal(15),
    payoutCycle: PackagePayoutCycle.WEEKLY,
    termsDocumentUrl: 'terms/growth.pdf',
    currency: 'PKR',
    trialDays: 0,
    features: null,
    isActive: true,
    isDefault: false,
    deletedAt: null,
    createdAt: new Date('2026-04-27T00:00:00.000Z'),
    updatedAt: new Date('2026-04-27T00:00:00.000Z'),
    ...overrides,
  });

  const makeSubscription = (overrides: Record<string, unknown> = {}) => ({
    id: 'subscription-12345678',
    tenantId: 'tenant-1',
    restaurantId: 'restaurant-1',
    packagePlanId: 'plan-1',
    status: SubscriptionStatus.ACTIVE,
    paymentStatus: PaymentStatus.PENDING,
    payoutCycleOverride: null,
    startsAt: new Date('2026-06-01T00:00:00.000Z'),
    endsAt: null,
    nextBillingAt: new Date('2026-07-01T00:00:00.000Z'),
    planSnapshot: {
      id: 'plan-1',
      name: 'Hybrid Growth',
      billingModel: PackageBillingModel.HYBRID,
      billingInterval: BillingInterval.MONTHLY,
      planPrice: 5000,
      commissionType: PackageCommissionType.PERCENTAGE,
      commissionPercentage: 5,
      commissionFixedAmount: 0,
      commissionCapAmount: 250,
      vatPercentage: 15,
      payoutCycle: PackagePayoutCycle.WEEKLY,
      currency: 'PKR',
    },
    note: 'June subscription',
    createdBy: 'admin-1',
    updatedBy: 'admin-1',
    createdAt: new Date('2026-06-01T00:00:00.000Z'),
    updatedAt: new Date('2026-06-01T00:00:00.000Z'),
    tenant: {
      id: 'tenant-1',
      name: 'Tenant One',
      slug: 'tenant-one',
      owner: {
        id: 'owner-1',
        email: 'owner@pizza.test',
        role: 'BUSINESS_ADMIN',
        tenantId: 'tenant-1',
        isApproved: true,
        isActive: true,
        deletedAt: null,
        profile: { firstName: 'Mina', lastName: 'Muster' },
      },
    },
    restaurant: {
      id: 'restaurant-1',
      name: 'Pizza House',
      slug: 'pizza-house',
      supportContact: { email: 'support@pizza.test' },
      settings: {
        billing: {
          email: 'owner@pizza.test',
        },
      },
      branches: [
        {
          id: 'branch-1',
          settings: null,
          manager: null,
          users: [],
        },
      ],
    },
    packagePlan: makePlan(),
    ...overrides,
  });

  const makeCommissionOnlySubscription = () =>
    makeSubscription({
      planSnapshot: {
        ...makeSubscription().planSnapshot,
        planPrice: 0,
      },
    });

  const makePaidOrder = (overrides: Record<string, unknown> = {}) => ({
    id: 'order-1',
    branchId: 'branch-1',
    orderType: 'DELIVERY',
    paymentMethod: PaymentMethod.STRIPE,
    paymentStatus: PaymentStatus.PAID,
    subtotal: new Prisma.Decimal(1000),
    taxAmount: new Prisma.Decimal(0),
    deliveryFee: new Prisma.Decimal(0),
    serviceChargeAmount: new Prisma.Decimal(0),
    transactionFeeAmount: new Prisma.Decimal(0),
    transactionFeePayer: null,
    tipAmount: new Prisma.Decimal(0),
    discountAmount: new Prisma.Decimal(0),
    walletAppliedAmount: new Prisma.Decimal(0),
    loyaltyDiscountAmount: new Prisma.Decimal(0),
    totalAmount: new Prisma.Decimal(1000),
    paidAt: new Date('2026-06-09T10:00:00.000Z'),
    deliveredAt: null,
    orderTime: null,
    createdAt: new Date('2026-06-09T09:55:00.000Z'),
    branch: {
      id: 'branch-1',
      name: 'Main',
      settings: {
        address: {
          street: 'Katernberger Str.',
          shopNumber: '7-9',
          postalCode: '45327',
          city: 'Essen',
          country: 'Germany',
        },
      },
      manager: { profile: { firstName: 'Mina', lastName: 'Owner' } },
    },
    transactions: [
      {
        id: 'txn-1',
        amount: new Prisma.Decimal(1000),
        currency: 'PKR',
        paymentMethod: PaymentMethod.STRIPE,
        providerRef: 'pi_123',
        processedAt: new Date('2026-06-09T10:00:00.000Z'),
      },
    ],
    ...overrides,
  });

  const finalizePayoutInvoice = jest.fn(
    (input: { invoiceNumber: string; snapshot: unknown }) =>
      Promise.resolve({
        invoice: {
          id: 'invoice-record-1',
          invoiceNumber: input.invoiceNumber,
          status: 'SENT',
          createdAt: new Date('2026-07-08T10:00:00.000Z'),
          snapshot: input.snapshot,
        },
        outbox: null,
        created: true,
      }),
  );

  it('creates hybrid package plan with fixed fee and commission', async () => {
    const repository = {
      createPlan: jest.fn().mockResolvedValue(makePlan()),
    };
    const service = new PackagePlansService(repository as never);

    const result = await service.createPlan(superAdmin, {
      name: 'Hybrid Growth',
      billingModel: PackageBillingModel.HYBRID,
      planPrice: 5000,
      commissionPercentage: 5,
      commissionType: PackageCommissionType.PERCENTAGE,
      commissionCapAmount: 250,
      commissionFixedAmount: 0,
      vatPercentage: 15,
      payoutCycle: PackagePayoutCycle.WEEKLY,
      termsDocumentUrl: 'terms/growth.pdf',
    });

    expect(repository.createPlan).toHaveBeenCalledWith(
      expect.objectContaining({
        billingModel: PackageBillingModel.HYBRID,
        planPrice: new Prisma.Decimal(5000),
        commissionType: PackageCommissionType.PERCENTAGE,
        commissionPercentage: new Prisma.Decimal(5),
        commissionFixedAmount: new Prisma.Decimal(0),
        commissionCapAmount: new Prisma.Decimal(250),
        vatPercentage: new Prisma.Decimal(15),
        payoutCycle: PackagePayoutCycle.WEEKLY,
        termsDocumentUrl: 'terms/growth.pdf',
      }),
    );
    expect(result.message).toBe('Package plan created successfully');
  });

  it('creates package plan with weekly billing interval', async () => {
    const repository = {
      createPlan: jest
        .fn()
        .mockResolvedValue(
          makePlan({ billingInterval: BillingInterval.WEEKLY }),
        ),
    };
    const service = new PackagePlansService(repository as never);

    const result = await service.createPlan(superAdmin, {
      name: 'Weekly Growth',
      billingModel: PackageBillingModel.PLAN,
      billingInterval: BillingInterval.WEEKLY,
      planPrice: 1250,
    });

    expect(repository.createPlan).toHaveBeenCalledWith(
      expect.objectContaining({
        billingInterval: BillingInterval.WEEKLY,
        planPrice: new Prisma.Decimal(1250),
      }),
    );
    expect(result.data.billingInterval).toBe(BillingInterval.WEEKLY);
  });

  it('creates commission package plan with fixed per-order commission', async () => {
    const repository = {
      createPlan: jest.fn().mockResolvedValue(
        makePlan({
          billingModel: PackageBillingModel.COMMISSION,
          planPrice: new Prisma.Decimal(0),
          commissionType: PackageCommissionType.FIXED,
          commissionPercentage: new Prisma.Decimal(0),
          commissionFixedAmount: new Prisma.Decimal(75),
          commissionCapAmount: null,
        }),
      ),
    };
    const service = new PackagePlansService(repository as never);

    const result = await service.createPlan(superAdmin, {
      name: 'Fixed Per Order',
      billingModel: PackageBillingModel.COMMISSION,
      commissionType: PackageCommissionType.FIXED,
      commissionFixedAmount: 75,
    });

    expect(repository.createPlan).toHaveBeenCalledWith(
      expect.objectContaining({
        billingModel: PackageBillingModel.COMMISSION,
        commissionType: PackageCommissionType.FIXED,
        commissionPercentage: new Prisma.Decimal(0),
        commissionFixedAmount: new Prisma.Decimal(75),
      }),
    );
    expect(result.message).toBe('Package plan created successfully');
  });

  it('rejects commission plan with fixed plan price', async () => {
    const service = new PackagePlansService({} as never);

    await expect(
      service.createPlan(superAdmin, {
        name: 'Commission Only',
        billingModel: PackageBillingModel.COMMISSION,
        planPrice: 1000,
        commissionPercentage: 8,
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects fixed plan with commission cap amount', async () => {
    const service = new PackagePlansService({} as never);

    await expect(
      service.createPlan(superAdmin, {
        name: 'Fixed Only',
        billingModel: PackageBillingModel.PLAN,
        planPrice: 5000,
        commissionCapAmount: 250,
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('returns feature catalog for super admin', () => {
    const service = new PackagePlansService({} as never);

    const result = service.getFeatureCatalog(superAdmin);

    expect(result.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'ORDER_MANAGEMENT',
          key: 'orderManagement',
        }),
        expect.objectContaining({
          code: 'BRANCH_MANAGEMENT',
          key: 'multiBranches',
        }),
        expect.objectContaining({
          code: 'TABLE_BOOKING',
          key: 'tableBooking',
        }),
      ]),
    );
  });

  it('rejects non-super-admin package management', async () => {
    const service = new PackagePlansService({} as never);

    await expect(
      service.listPlans(
        { uid: 'business-1', role: 'BUSINESS_ADMIN' } as never,
        { page: 1, limit: 10, sortBy: 'createdAt', sortOrder: 'DESC' },
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('lists active public package plans without requiring admin context', async () => {
    const repository = {
      listPublicPlans: jest
        .fn()
        .mockResolvedValue({ items: [makePlan()], total: 1 }),
    };
    const service = new PackagePlansService(repository as never);

    const result = await service.listPublicPlans({
      page: 1,
      limit: 10,
      sortBy: 'createdAt',
      sortOrder: 'DESC',
    });

    expect(repository.listPublicPlans).toHaveBeenCalledWith(
      {
        page: 1,
        limit: 10,
        sortBy: 'createdAt',
        sortOrder: 'DESC',
      },
      null,
    );
    expect(result.data).toHaveLength(1);
    expect(result.meta).toEqual({
      page: 1,
      limit: 10,
      total: 1,
      totalPages: 1,
      hasNext: false,
      hasPrevious: false,
    });
  });

  it('passes the explicit landing plan selection to the repository in order', async () => {
    const repository = {
      listPublicPlans: jest.fn().mockResolvedValue({
        items: [makePlan({ id: 'plan-1' }), makePlan({ id: 'plan-3' })],
        total: 2,
      }),
    };
    const globalSettingsService = {
      getLandingPackagePlanIds: jest
        .fn()
        .mockResolvedValue(['plan-3', 'deleted-plan', 'plan-1']),
    };
    const service = new PackagePlansService(
      repository as never,
      undefined,
      globalSettingsService as never,
    );
    const query = {
      page: 1,
      limit: 100,
      sortBy: 'createdAt',
      sortOrder: 'DESC' as const,
      landingOnly: true,
    };

    const result = await service.listPublicPlans(query);

    expect(repository.listPublicPlans).toHaveBeenCalledWith(query, [
      'plan-3',
      'deleted-plan',
      'plan-1',
    ]);
    expect(result.data.map((plan) => plan.id)).toEqual(['plan-3', 'plan-1']);
  });

  it('passes an explicit empty landing selection without falling back', async () => {
    const repository = {
      listPublicPlans: jest.fn().mockResolvedValue({ items: [], total: 0 }),
    };
    const globalSettingsService = {
      getLandingPackagePlanIds: jest.fn().mockResolvedValue([]),
    };
    const service = new PackagePlansService(
      repository as never,
      undefined,
      globalSettingsService as never,
    );
    const query = {
      page: 1,
      limit: 100,
      sortBy: 'createdAt',
      sortOrder: 'DESC' as const,
      landingOnly: true,
    };

    await service.listPublicPlans(query);

    expect(repository.listPublicPlans).toHaveBeenCalledWith(query, []);
  });

  it('cancels existing active subscription when assigning a new package', async () => {
    const repository = {
      findTenantById: jest.fn().mockResolvedValue({ id: 'tenant-1' }),
      findPlanById: jest.fn().mockResolvedValue(makePlan()),
      findActiveSubscription: jest.fn().mockResolvedValue({ id: 'sub-old' }),
      updateSubscription: jest.fn().mockResolvedValue({ id: 'sub-old' }),
      createSubscription: jest.fn().mockResolvedValue({ id: 'sub-new' }),
    };
    const service = new PackagePlansService(repository as never);

    const result = await service.assignSubscription(superAdmin, {
      tenantId: 'tenant-1',
      packagePlanId: 'plan-1',
    });

    expect(repository.updateSubscription).toHaveBeenCalledWith(
      'sub-old',
      expect.objectContaining({ status: SubscriptionStatus.CANCELLED }),
    );
    expect(repository.createSubscription).toHaveBeenCalledWith(
      expect.objectContaining({
        tenant: { connect: { id: 'tenant-1' } },
        packagePlan: { connect: { id: 'plan-1' } },
        paymentStatus: PaymentStatus.PENDING,
      }),
    );
    const createCalls = repository.createSubscription.mock.calls as unknown as [
      {
        planSnapshot?: {
          billingModel?: PackageBillingModel;
          commissionType?: PackageCommissionType;
          commissionCapAmount?: number | null;
          commissionFixedAmount?: number;
          vatPercentage?: number;
          payoutCycle?: PackagePayoutCycle;
        };
      },
    ][];
    expect(createCalls[0]?.[0].planSnapshot).toMatchObject({
      billingModel: PackageBillingModel.HYBRID,
      commissionCapAmount: 250,
      vatPercentage: 15,
      payoutCycle: PackagePayoutCycle.WEEKLY,
    });
    expect(result.message).toBe('Tenant subscription assigned successfully');
  });

  it('uses the configured subscription end as the first invoice boundary', async () => {
    const repository = {
      findTenantById: jest.fn().mockResolvedValue({ id: 'tenant-1' }),
      findPlanById: jest.fn().mockResolvedValue(makePlan()),
      findActiveSubscription: jest.fn().mockResolvedValue(null),
      createSubscription: jest.fn().mockResolvedValue({ id: 'sub-new' }),
    };
    const service = new PackagePlansService(repository as never);

    await service.assignSubscription(superAdmin, {
      tenantId: 'tenant-1',
      packagePlanId: 'plan-1',
      startsAt: '2026-10-01T00:00:00.000Z',
      endsAt: '2026-10-21T00:00:00.000Z',
    });

    expect(repository.createSubscription).toHaveBeenCalledWith(
      expect.objectContaining({
        startsAt: new Date('2026-10-01T00:00:00.000Z'),
        endsAt: new Date('2026-10-21T00:00:00.000Z'),
        nextBillingAt: new Date('2026-10-21T00:00:00.000Z'),
      }),
    );
  });

  it('clamps a January 31 monthly cycle to February and restores the anchor in March', async () => {
    const assignmentRepository = {
      findTenantById: jest.fn().mockResolvedValue({ id: 'tenant-1' }),
      findPlanById: jest
        .fn()
        .mockResolvedValue(
          makePlan({ billingInterval: BillingInterval.MONTHLY }),
        ),
      findActiveSubscription: jest.fn().mockResolvedValue(null),
      createSubscription: jest
        .fn()
        .mockImplementation((input: Prisma.TenantSubscriptionCreateInput) =>
          Promise.resolve({
            ...makeSubscription(),
            startsAt: input.startsAt,
            nextBillingAt: input.nextBillingAt,
          }),
        ),
    };
    const assignmentService = new PackagePlansService(
      assignmentRepository as never,
    );
    await assignmentService.assignSubscription(superAdmin, {
      tenantId: 'tenant-1',
      packagePlanId: 'plan-1',
      startsAt: '2027-01-31T23:30:00.000Z',
    });
    expect(assignmentRepository.createSubscription).toHaveBeenCalledWith(
      expect.objectContaining({
        nextBillingAt: new Date('2027-02-28T23:30:00.000Z'),
      }),
    );

    const subscription = makeSubscription({
      startsAt: new Date('2027-01-31T23:30:00.000Z'),
      nextBillingAt: new Date('2027-02-28T23:30:00.000Z'),
      planSnapshot: {
        ...makeSubscription().planSnapshot,
        billingInterval: BillingInterval.MONTHLY,
      },
    });
    const repository = {
      listDueSubscriptions: jest.fn().mockResolvedValue([subscription]),
      findSubscriptionById: jest.fn().mockResolvedValue(subscription),
      listPaidRestaurantOrders: jest.fn().mockResolvedValue([]),
      settleSubscriptionInvoiceFromWallet: jest.fn().mockResolvedValue({
        appliedAmount: new Prisma.Decimal(0),
        balanceAfter: new Prisma.Decimal(0),
        walletAccountId: 'restaurant-wallet-1',
        walletTransactionId: null,
      }),
      updateSubscription: jest.fn().mockResolvedValue(subscription),
    };
    const service = new PackagePlansService(
      repository as never,
      { sendEmail: jest.fn().mockResolvedValue(undefined) } as never,
      undefined,
      {
        hasEmailed: jest.fn().mockResolvedValue(false),
        persist: jest.fn().mockResolvedValue({ id: 'invoice-record' }),
      } as never,
    );

    await service.emailDueSubscriptionInvoices(
      new Date('2027-03-01T00:00:00.000Z'),
    );

    expect(repository.updateSubscription).toHaveBeenCalledWith(
      subscription.id,
      { nextBillingAt: new Date('2027-03-31T23:30:00.000Z') },
    );
  });

  it('exposes billingCycle and nextInvoiceAt without removing nextBillingAt', async () => {
    const subscription = makeSubscription({
      nextBillingAt: new Date('2027-02-28T23:30:00.000Z'),
    });
    const repository = {
      listSubscriptions: jest.fn().mockResolvedValue({
        items: [subscription],
        total: 1,
      }),
    };
    const service = new PackagePlansService(repository as never);

    const result = await service.listSubscriptions(superAdmin, {
      page: 1,
      limit: 20,
      sortBy: 'createdAt',
      sortOrder: 'DESC',
    });

    expect(result.data[0]).toMatchObject({
      billingCycle: BillingInterval.MONTHLY,
      nextBillingAt: new Date('2027-02-28T23:30:00.000Z'),
      nextInvoiceAt: new Date('2027-02-28T23:30:00.000Z'),
    });
  });

  it('rejects an invoice boundary outside the subscription period', async () => {
    const repository = {
      findTenantById: jest.fn().mockResolvedValue({ id: 'tenant-1' }),
      findPlanById: jest.fn().mockResolvedValue(makePlan()),
    };
    const service = new PackagePlansService(repository as never);

    await expect(
      service.assignSubscription(superAdmin, {
        tenantId: 'tenant-1',
        packagePlanId: 'plan-1',
        startsAt: '2026-10-01T00:00:00.000Z',
        endsAt: '2026-10-21T00:00:00.000Z',
        nextBillingAt: '2026-11-01T00:00:00.000Z',
      }),
    ).rejects.toThrow(
      'Next billing date cannot be after subscription end date',
    );
  });

  it('refreshes plan features when switching an existing subscription', async () => {
    const existing = makeSubscription();
    const nextPlan = makePlan({
      id: 'plan-2',
      name: 'POS Plan',
      features: { orderManagement: false, posCashRegister: true },
    });
    const repository = {
      findSubscriptionById: jest.fn().mockResolvedValue(existing),
      findPlanById: jest.fn().mockResolvedValue(nextPlan),
      updateSubscription: jest.fn().mockResolvedValue({
        ...existing,
        packagePlanId: 'plan-2',
      }),
    };
    const service = new PackagePlansService(repository as never);

    await service.updateSubscription(superAdmin, existing.id, {
      packagePlanId: 'plan-2',
    });

    const updateCalls = repository.updateSubscription.mock.calls as Array<
      [string, unknown]
    >;
    const updateData = updateCalls[0]?.[1] as
      | {
          packagePlan?: { connect?: { id?: string } };
          planSnapshot?: {
            id?: string;
            features?: Record<string, boolean>;
          };
        }
      | undefined;

    expect(updateData?.packagePlan?.connect?.id).toBe('plan-2');
    expect(updateData?.planSnapshot?.id).toBe('plan-2');
    expect(updateData?.planSnapshot?.features).toEqual({
      orderManagement: false,
      posCashRegister: true,
    });
  });

  it('returns restaurant subscription invoice details for super admin', async () => {
    const payoutRequest = {
      id: 'payout-1',
      branchId: 'branch-1',
      status: 'PAID',
      amount: new Prisma.Decimal(400),
      currency: 'PKR',
      note: 'Weekly payout',
      rejectionReason: null,
      approvalNote: 'Approved',
      paymentReference: 'bank-ref-1',
      paidNote: 'Paid by bank',
      createdAt: new Date('2026-06-10T00:00:00.000Z'),
      approvedAt: new Date('2026-06-11T00:00:00.000Z'),
      rejectedAt: null,
      paidAt: new Date('2026-06-12T00:00:00.000Z'),
    };
    const repository = {
      findSubscriptionById: jest.fn().mockResolvedValue(makeSubscription()),
      listPaidRestaurantOrders: jest.fn().mockResolvedValue([makePaidOrder()]),
      listSubscriptionPayoutActivity: jest
        .fn()
        .mockResolvedValue([payoutRequest]),
    };
    const service = new PackagePlansService(repository as never);

    const result = await service.getSubscriptionInvoice(
      superAdmin,
      'subscription-12345678',
    );

    expect(result.data).toMatchObject({
      invoiceNumber: 'SUB-INV-12345678-20260701',
      subscriptionId: 'subscription-12345678',
      restaurant: {
        id: 'restaurant-1',
        billingEmail: 'owner@pizza.test',
      },
      totals: {
        subscriptionFeeAmount: 5000,
        transactionFeeAmount: 50,
        subtotal: 5050,
        vatPercentage: 15,
        vatAmount: 757.5,
        totalFeesAmount: 5807.5,
        onlinePaymentCreditAmount: 1000,
        amountDue: 4807.5,
        creditAmount: 0,
        totalAmount: 4807.5,
        currency: 'PKR',
      },
      payoutActivity: {
        currency: 'PKR',
        summary: {
          requestedCount: 1,
          requestedAmount: 400,
          approvedCount: 1,
          approvedAmount: 400,
          rejectedCount: 0,
          rejectedAmount: 0,
          paidCount: 1,
          paidAmount: 400,
        },
        requests: [
          expect.objectContaining({
            id: 'payout-1',
            status: 'PAID',
            amount: 400,
            paymentReference: 'bank-ref-1',
          }),
        ],
      },
    });
    expect(repository.listPaidRestaurantOrders).toHaveBeenCalledWith(
      'restaurant-1',
      new Date('2026-06-01T00:00:00.000Z'),
      new Date('2026-07-01T00:00:00.000Z'),
      true,
    );
    expect(repository.listSubscriptionPayoutActivity).toHaveBeenCalledWith(
      'tenant-1',
      'restaurant-1',
      new Date('2026-06-01T00:00:00.000Z'),
      new Date('2026-07-01T00:00:00.000Z'),
    );
  });

  it('does not generate an invoice before its billing period closes', async () => {
    const repository = {
      findSubscriptionById: jest.fn().mockResolvedValue(
        makeSubscription({
          startsAt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
          nextBillingAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        }),
      ),
      listPaidRestaurantOrders: jest.fn().mockResolvedValue([]),
    };
    const invoiceRecordsService = { persist: jest.fn() };
    const service = new PackagePlansService(
      repository as never,
      undefined,
      undefined,
      invoiceRecordsService as never,
    );

    await expect(
      service.getSubscriptionInvoice(superAdmin, 'subscription-12345678'),
    ).rejects.toThrow(
      'Invoice will be generated after the billing period closes',
    );
    expect(invoiceRecordsService.persist).not.toHaveBeenCalled();
  });

  it('deducts only canonical restaurant-paid fees from platform-held funds', async () => {
    const repository = {
      findRestaurantPayoutScope: jest.fn().mockResolvedValue({
        id: 'restaurant-1',
        tenantId: 'tenant-1',
        name: 'Pizza House',
        slug: 'pizza-house',
        supportContact: { email: 'support@pizza.test' },
        settings: { billing: { email: 'owner@pizza.test' } },
        tenant: {
          id: 'tenant-1',
          name: 'Tenant One',
          slug: 'tenant-one',
          owner: {
            id: 'owner-1',
            email: 'owner@pizza.test',
            role: 'BUSINESS_ADMIN',
            tenantId: 'tenant-1',
            isApproved: true,
            isActive: true,
            deletedAt: null,
          },
        },
      }),
      findActiveRestaurantSubscription: jest
        .fn()
        .mockResolvedValue(makeCommissionOnlySubscription()),
      listRestaurantWalletPayoutOrders: jest.fn().mockResolvedValue([
        makePaidOrder({
          totalAmount: new Prisma.Decimal(1008),
          transactionFeeAmount: new Prisma.Decimal(10),
          transactionFeePayer: PaymentFeePayer.RESTAURANT,
          transactions: [
            {
              id: 'charge-1',
              type: PaymentTransactionType.CHARGE,
              amount: new Prisma.Decimal(1010),
              currency: 'PKR',
              paymentMethod: PaymentMethod.STRIPE,
              providerRef: 'pi_123',
              processedAt: new Date('2026-06-09T10:00:00.000Z'),
            },
          ],
        }),
        makePaidOrder({
          id: 'order-cod',
          paymentMethod: PaymentMethod.COD,
          paymentStatus: PaymentStatus.PENDING,
          totalAmount: new Prisma.Decimal(200),
          transactions: [],
        }),
        makePaidOrder({
          id: 'order-card-on-delivery',
          paymentMethod: PaymentMethod.CARD_ON_DELIVERY,
          paymentStatus: PaymentStatus.PENDING,
          totalAmount: new Prisma.Decimal(300),
          transactions: [],
        }),
        makePaidOrder({
          id: 'order-wallet',
          paymentMethod: PaymentMethod.WALLET,
          totalAmount: new Prisma.Decimal(100),
          transactions: [],
        }),
        makePaidOrder({
          id: 'order-paypal-customer-fee',
          paymentMethod: PaymentMethod.PAYPAL,
          totalAmount: new Prisma.Decimal(50),
          transactionFeeAmount: new Prisma.Decimal(5),
          transactionFeePayer: PaymentFeePayer.CUSTOMER,
          transactions: [
            {
              id: 'charge-paypal',
              type: PaymentTransactionType.CHARGE,
              amount: new Prisma.Decimal(50),
              currency: 'PKR',
              paymentMethod: PaymentMethod.PAYPAL,
              providerRef: 'paypal-123',
              processedAt: new Date('2026-06-09T10:00:00.000Z'),
            },
          ],
        }),
      ]),
      listRestaurantSpecialPayoutInvoices: jest.fn().mockResolvedValue([]),
      findRestaurantWalletAccount: jest.fn().mockResolvedValue({
        balance: new Prisma.Decimal(1060),
        currency: 'PKR',
      }),
    };
    const service = new PackagePlansService(repository as never);

    const result = await service.getRestaurantPayoutBalanceSummary(
      'restaurant-1',
      new Date('2026-06-15T12:00:00.000Z'),
    );

    expect(result).toMatchObject({
      ordersCount: 5,
      totalOrderAmount: 1658,
      platformCollectedAmount: 1060,
      platformHeldAmount: 1060,
      restaurantCollectedAmount: 600,
      successfulOrders: {
        online: { count: 2, amount: 1060 },
        restaurantCollected: { count: 3, amount: 600 },
        count: 5,
        amount: 1658,
      },
      grossAmount: 1060,
      restaurantTransactionFeeAmount: 10,
      restaurantTransactionFeesTaxIncluded: true,
      platformCommissionAmount: 95.34,
      vatPercentage: 15,
      vatAmount: 0,
      monthlyFeeVatAmount: 0,
      monthlyFeeOutstandingAmount: 0,
      currentPeriodNetContributionAmount: 954.66,
      totalDeductionsAmount: 105.34,
      currentNetAmount: 954.66,
      reconciliationDifferenceAmount: 0,
      restaurantPayoutAmount: 954.66,
      currency: 'PKR',
      activePlan: {
        subscriptionId: 'subscription-12345678',
        id: 'plan-1',
        name: 'Hybrid Growth',
        billingModel: PackageBillingModel.HYBRID,
        commissionType: PackageCommissionType.PERCENTAGE,
        commissionPercentage: 5,
        commissionFixedAmount: 0,
        commissionCapAmount: 250,
        vatPercentage: 15,
        payoutCycle: PackagePayoutCycle.WEEKLY,
      },
    });
    expect(result.billingPeriod).toEqual(result.payoutPeriod);
  });

  it('reconciles successful order totals to cents', async () => {
    const repository = {
      findRestaurantPayoutScope: jest.fn().mockResolvedValue({
        id: 'restaurant-1',
        tenantId: 'tenant-1',
        name: 'Pizza House',
        slug: 'pizza-house',
        supportContact: null,
        settings: null,
        tenant: {
          id: 'tenant-1',
          name: 'Tenant One',
          slug: 'tenant-one',
          owner: {
            id: 'owner-1',
            email: 'owner@pizza.test',
            role: 'BUSINESS_ADMIN',
            tenantId: 'tenant-1',
            isApproved: true,
            isActive: true,
            deletedAt: null,
          },
        },
      }),
      findActiveRestaurantSubscription: jest
        .fn()
        .mockResolvedValue(makeCommissionOnlySubscription()),
      listRestaurantWalletPayoutOrders: jest.fn().mockResolvedValue([
        makePaidOrder({ totalAmount: new Prisma.Decimal('100.10') }),
        makePaidOrder({
          id: 'order-2',
          totalAmount: new Prisma.Decimal('100.10'),
        }),
      ]),
      listRestaurantSpecialPayoutInvoices: jest.fn().mockResolvedValue([]),
      findRestaurantWalletAccount: jest.fn().mockResolvedValue({
        balance: new Prisma.Decimal('200.20'),
        currency: 'PKR',
      }),
    };
    const service = new PackagePlansService(repository as never);

    await expect(
      service.getRestaurantPayoutBalanceSummary(
        'restaurant-1',
        new Date('2026-06-15T12:00:00.000Z'),
      ),
    ).resolves.toMatchObject({
      totalOrderAmount: 200.2,
    });
  });

  it('uses only the normalized restaurant-local calendar payout period', async () => {
    const repository = {
      findRestaurantPayoutScope: jest.fn().mockResolvedValue({
        id: 'restaurant-1',
        tenantId: 'tenant-1',
        name: 'Pizza House',
        slug: 'pizza-house',
        supportContact: null,
        settings: null,
        tenant: {
          id: 'tenant-1',
          name: 'Tenant One',
          slug: 'tenant-one',
          owner: {
            id: 'owner-1',
            email: 'owner@pizza.test',
            role: 'BUSINESS_ADMIN',
            tenantId: 'tenant-1',
            isApproved: true,
            isActive: true,
            deletedAt: null,
          },
        },
      }),
      findActiveRestaurantSubscription: jest.fn().mockResolvedValue(null),
      findRestaurantPayoutSchedule: jest.fn().mockResolvedValue({
        lastFinalizedAt: new Date('2026-08-01T00:00:00.000Z'),
      }),
      listRestaurantWalletPayoutOrders: jest.fn().mockResolvedValue([
        makePaidOrder({
          id: 'order-august',
          totalAmount: new Prisma.Decimal(100),
          paidAt: new Date('2026-08-20T10:00:00.000Z'),
          createdAt: new Date('2026-08-20T09:55:00.000Z'),
          transactions: [
            {
              id: 'txn-august',
              type: PaymentTransactionType.CHARGE,
              amount: new Prisma.Decimal(100),
              currency: 'PKR',
              paymentMethod: PaymentMethod.STRIPE,
              providerRef: 'pi_august',
              processedAt: new Date('2026-08-20T10:00:00.000Z'),
            },
          ],
        }),
        makePaidOrder({
          id: 'order-september',
          totalAmount: new Prisma.Decimal(100),
          paidAt: new Date('2026-09-20T10:00:00.000Z'),
          createdAt: new Date('2026-09-20T09:55:00.000Z'),
          transactions: [
            {
              id: 'txn-september',
              type: PaymentTransactionType.CHARGE,
              amount: new Prisma.Decimal(100),
              currency: 'PKR',
              paymentMethod: PaymentMethod.STRIPE,
              providerRef: 'pi_september',
              processedAt: new Date('2026-09-20T10:00:00.000Z'),
            },
          ],
        }),
      ]),
      listRestaurantSpecialPayoutInvoices: jest.fn().mockResolvedValue([]),
      findRestaurantWalletAccount: jest.fn().mockResolvedValue({
        balance: new Prisma.Decimal(200),
        currency: 'PKR',
      }),
    };
    const service = new PackagePlansService(repository as never);

    const result = await service.getRestaurantPayoutBalanceSummary(
      'restaurant-1',
      new Date('2026-09-21T12:00:00.000Z'),
    );

    expect(result.totalOrderAmount).toBe(100);
    expect(result.payoutPeriod).toEqual({
      from: new Date('2026-08-31T22:00:00.000Z'),
      to: new Date('2026-09-30T22:00:00.000Z'),
    });
    expect(result.payoutPeriodSummary).toMatchObject({
      ordersCount: 1,
      totalOrderAmount: 100,
      platformCollectedAmount: 100,
    });
    expect(result.restaurantPayoutAmount).toBe(100);
    expect(result.availablePayoutAmount).toBe(200);
    expect(result.priorPeriodEligiblePayoutAmount).toBe(0);
    expect(result.currentPeriodEligiblePayoutAmount).toBe(100);
    expect(result.availabilityAdjustmentAmount).toBe(0);
    expect(result.unsettledFrom).toEqual(new Date('2026-08-01T00:00:00.000Z'));
    expect(repository.listRestaurantWalletPayoutOrders).toHaveBeenCalledWith(
      'restaurant-1',
      expect.objectContaining({
        from: new Date('2026-08-01T00:00:00.000Z'),
        to: new Date('2026-09-30T22:00:00.000Z'),
        take: 501,
      }),
    );
  });

  it('deep-equals canonical wallet and invoice fields for the American Corner period', async () => {
    const subscription = makeSubscription({
      nextBillingAt: new Date('2026-10-01T00:00:00.000Z'),
      planSnapshot: {
        ...makeSubscription().planSnapshot,
        planPrice: 99,
        commissionType: PackageCommissionType.FIXED,
        commissionPercentage: 0,
        commissionFixedAmount: 13.01,
        commissionCapAmount: 13.01,
        vatPercentage: 19,
      },
    });
    const repository = {
      findRestaurantPayoutScope: jest.fn().mockResolvedValue({
        id: 'restaurant-1',
        tenantId: 'tenant-1',
        name: 'Pizza House',
        slug: 'pizza-house',
        supportContact: null,
        settings: null,
        tenant: {
          id: 'tenant-1',
          name: 'Tenant One',
          slug: 'tenant-one',
          owner: {
            id: 'owner-1',
            email: 'owner@pizza.test',
            role: 'BUSINESS_ADMIN',
            tenantId: 'tenant-1',
            isApproved: true,
            isActive: true,
            deletedAt: null,
          },
        },
      }),
      findActiveRestaurantSubscription: jest
        .fn()
        .mockResolvedValue(subscription),
      listRestaurantWalletPayoutOrders: jest.fn().mockResolvedValue([
        makePaidOrder({
          totalAmount: new Prisma.Decimal('91.80'),
          transactionFeeAmount: new Prisma.Decimal('3.68'),
          transactionFeePayer: PaymentFeePayer.RESTAURANT,
          paidAt: new Date('2026-09-29T10:00:00.000Z'),
          createdAt: new Date('2026-09-29T09:55:00.000Z'),
          transactions: [
            {
              id: 'txn-1',
              type: PaymentTransactionType.CHARGE,
              amount: new Prisma.Decimal('91.80'),
              currency: 'PKR',
              paymentMethod: PaymentMethod.STRIPE,
              providerRef: 'pi_123',
              processedAt: new Date('2026-09-29T10:00:00.000Z'),
            },
          ],
        }),
      ]),
      listRestaurantSpecialPayoutInvoices: jest.fn().mockResolvedValue([]),
      listRestaurantMonthlyPayoutInvoices: jest.fn().mockResolvedValue([]),
      findRestaurantWalletAccount: jest.fn().mockResolvedValue({
        balance: new Prisma.Decimal('91.80'),
        currency: 'EUR',
      }),
    };
    const service = new PackagePlansService(repository as never, undefined, {
      getDefaultCurrencyCode: jest.fn().mockResolvedValue('EUR'),
      getSettings: jest.fn().mockResolvedValue({ data: {} }),
    } as never);

    const wallet = await service.getRestaurantPayoutBalanceSummary(
      'restaurant-1',
      new Date('2026-09-29T12:00:00.000Z'),
    );
    const invoice = await service.getWeeklyPayoutInvoice(superAdmin, {
      restaurantId: 'restaurant-1',
      fromDate: '2026-08-31T22:00:00.000Z',
      toDate: '2026-09-30T22:00:00.000Z',
    });

    expect(wallet).toMatchObject({
      billingMonth: '2026-09',
      platformHeldAmount: 91.8,
      restaurantTransactionFeeAmount: 3.68,
      platformCommissionAmount: 15.48,
      platformCommissionDeductedAmount: 15.48,
      platformCommissionTreatment: 'DEDUCTED_AS_SERVICE_FEE',
      vatPercentage: 19,
      vatAmount: 0,
      monthlyFeeAmount: 99,
      monthlyFeeDeductedBefore: 0,
      serviceFeeNetAmount: 13.01,
      serviceFeeAmount: 15.48,
      serviceFeeDeductedNetAmount: 13.01,
      serviceFeeDeductedAmount: 15.48,
      serviceFeeTaxIncluded: true,
      serviceFeeTaxRatePercentage: 19,
      monthlyFeeDeductedThisMonth: 0,
      monthlyFeeDeductedAmount: 0,
      monthlyFeeVatAmount: 0,
      monthlyFeeOutstandingAmount: 0,
      monthlyFeeDueNextPayoutAmount: 0,
      monthlyFee: { dueNextPayoutAmount: 0 },
      totalDeductionsAmount: 19.16,
      currentNetAmount: 72.64,
      currentPeriodNetContributionAmount: 72.64,
      restaurantPayoutAmount: 72.64,
      currency: 'EUR',
    });
    expect(wallet.billingPeriod).toEqual(wallet.payoutPeriod);
    expect(wallet.billingPeriodSummary).toEqual(
      expect.objectContaining({
        platformCommissionAmount: 15.48,
        restaurantTransactionFeeAmount: 3.68,
        vatAmount: 0,
      }),
    );
    const walletCanonicalFields = {
      platformCollectedAmount: wallet.platformCollectedAmount,
      restaurantTransactionFeeAmount: wallet.restaurantTransactionFeeAmount,
      serviceFeeDeductedNetAmount: wallet.serviceFeeDeductedNetAmount,
      serviceFeeDeductedAmount: wallet.serviceFeeDeductedAmount,
      totalDeductionsAmount: wallet.totalDeductionsAmount,
      restaurantPayoutAmount: wallet.restaurantPayoutAmount,
      reconciliationDifferenceAmount: wallet.reconciliationDifferenceAmount,
    };
    const invoiceCanonicalFields = {
      platformCollectedAmount: invoice.data.totals.platformCollectedAmount,
      restaurantTransactionFeeAmount:
        invoice.data.totals.restaurantTransactionFeeAmount,
      serviceFeeDeductedNetAmount:
        invoice.data.totals.serviceFeeDeductedNetAmount,
      serviceFeeDeductedAmount: invoice.data.totals.serviceFeeDeductedAmount,
      totalDeductionsAmount: invoice.data.totals.totalDeductionsAmount,
      restaurantPayoutAmount: invoice.data.totals.restaurantPayoutAmount,
      reconciliationDifferenceAmount:
        invoice.data.totals.reconciliationDifferenceAmount,
    };
    expect(invoiceCanonicalFields).toEqual(walletCanonicalFields);
    expect(walletCanonicalFields).toEqual({
      platformCollectedAmount: 91.8,
      restaurantTransactionFeeAmount: 3.68,
      serviceFeeDeductedNetAmount: 13.01,
      serviceFeeDeductedAmount: 15.48,
      totalDeductionsAmount: 19.16,
      restaurantPayoutAmount: 72.64,
      reconciliationDifferenceAmount: 0,
    });
    expect(repository.listRestaurantWalletPayoutOrders).toHaveBeenCalledWith(
      'restaurant-1',
      {
        from: new Date('2026-08-31T22:00:00.000Z'),
        to: new Date('2026-09-30T22:00:00.000Z'),
        cursor: undefined,
        take: 501,
      },
    );
    expect(repository.listRestaurantWalletPayoutOrders).toHaveBeenCalledTimes(
      2,
    );
    expect(
      repository.listRestaurantMonthlyPayoutInvoices,
    ).toHaveBeenCalledTimes(2);
  });

  it('returns identical capped service fees for wallet and invoice screenshot periods', async () => {
    const subscription = makeSubscription({
      startsAt: new Date('2026-12-01T00:00:00.000Z'),
      nextBillingAt: new Date('2027-01-01T00:00:00.000Z'),
      planSnapshot: {
        ...makeSubscription().planSnapshot,
        commissionType: PackageCommissionType.PERCENTAGE,
        commissionPercentage: 10,
        commissionFixedAmount: 0,
        commissionCapAmount: 99,
        vatPercentage: 19,
      },
    });
    const paidAt = new Date('2026-12-10T12:00:00.000Z');
    const amounts = [
      ...Array.from({ length: 84 }, () => new Prisma.Decimal('21.59')),
      new Prisma.Decimal('21.69'),
    ];
    const orders = amounts.map((amount, index) =>
      makePaidOrder({
        id: `screenshot-order-${index + 1}`,
        totalAmount: amount,
        transactionFeeAmount: new Prisma.Decimal(0),
        paidAt,
        createdAt: new Date(paidAt.getTime() - 60_000),
        transactions: [
          {
            ...makePaidOrder().transactions[0],
            id: `screenshot-transaction-${index + 1}`,
            amount,
            currency: 'EUR',
            processedAt: paidAt,
          },
        ],
      }),
    );
    const restaurant = {
      id: 'restaurant-american-corner',
      tenantId: 'tenant-1',
      name: 'American Corner',
      slug: 'american-corner',
      supportContact: { email: 'support@american-corner.test' },
      settings: { timezone: 'Europe/Berlin' },
      tenant: {
        id: 'tenant-1',
        name: 'Tenant One',
        slug: 'tenant-one',
        owner: {
          id: 'owner-1',
          email: 'owner@american-corner.test',
          role: 'BUSINESS_ADMIN',
          tenantId: 'tenant-1',
          isApproved: true,
          isActive: true,
          deletedAt: null,
        },
      },
    };
    const repository = {
      findRestaurantPayoutScope: jest.fn().mockResolvedValue(restaurant),
      findActiveRestaurantSubscription: jest
        .fn()
        .mockResolvedValue(subscription),
      listPaidRestaurantOrders: jest.fn().mockResolvedValue(orders),
      listRestaurantWalletPayoutOrders: jest.fn().mockResolvedValue(orders),
      listRestaurantSpecialPayoutInvoices: jest.fn().mockResolvedValue([]),
      listRestaurantMonthlyPayoutInvoices: jest.fn().mockResolvedValue([]),
      findRestaurantWalletAccount: jest.fn().mockResolvedValue({
        balance: new Prisma.Decimal('1835.25'),
        currency: 'EUR',
      }),
      findRestaurantPayoutSchedule: jest.fn().mockResolvedValue({
        eligibleFromAt: new Date('2026-11-30T23:00:00.000Z'),
        lastFinalizedAt: null,
        automaticAnchorAt: null,
      }),
    };
    const service = new PackagePlansService(repository as never, undefined, {
      getDefaultCurrencyCode: jest.fn().mockResolvedValue('EUR'),
      getSettings: jest.fn().mockResolvedValue({ data: {} }),
    } as never);

    const wallet = await service.getRestaurantPayoutBalanceSummary(
      restaurant.id,
      new Date('2026-12-15T12:00:00.000Z'),
    );
    const invoice = await service.getWeeklyPayoutInvoice(superAdmin, {
      restaurantId: restaurant.id,
      fromDate: '2026-11-30T23:00:00.000Z',
      toDate: '2026-12-15T23:00:00.000Z',
    });

    const walletContract = {
      ordersCount: wallet.ordersCount,
      platformCollectedAmount: wallet.platformCollectedAmount,
      serviceFeeDeductedNetAmount: wallet.serviceFeeDeductedNetAmount,
      serviceFeeDeductedAmount: wallet.serviceFeeDeductedAmount,
      totalDeductionsAmount: wallet.totalDeductionsAmount,
      restaurantPayoutAmount: wallet.restaurantPayoutAmount,
      reconciliationDifferenceAmount: wallet.reconciliationDifferenceAmount,
    };
    const invoiceContract = {
      ordersCount: invoice.data.totals.ordersCount,
      platformCollectedAmount: invoice.data.totals.platformCollectedAmount,
      serviceFeeDeductedNetAmount:
        invoice.data.totals.serviceFeeDeductedNetAmount,
      serviceFeeDeductedAmount: invoice.data.totals.serviceFeeDeductedAmount,
      totalDeductionsAmount: invoice.data.totals.totalDeductionsAmount,
      restaurantPayoutAmount: invoice.data.totals.restaurantPayoutAmount,
      reconciliationDifferenceAmount:
        invoice.data.totals.reconciliationDifferenceAmount,
    };

    expect(invoiceContract).toEqual(walletContract);
    expect(walletContract).toEqual({
      ordersCount: 85,
      platformCollectedAmount: 1835.25,
      serviceFeeDeductedNetAmount: 99,
      serviceFeeDeductedAmount: 117.81,
      totalDeductionsAmount: 117.81,
      restaurantPayoutAmount: 1717.44,
      reconciliationDifferenceAmount: 0,
    });
  });

  it('does not reinterpret legacy separately billed commission snapshots', () => {
    const service = new PackagePlansService({} as never);
    const hydrate = (
      service as unknown as {
        hydrateStoredPayoutInvoiceSnapshot: (snapshot: Prisma.JsonValue) => {
          totals: {
            serviceFeeDeductedNetAmount: number;
            serviceFeeDeductedAmount: number;
            restaurantPayoutAmount: number;
          };
        };
      }
    ).hydrateStoredPayoutInvoiceSnapshot.bind(service);

    const snapshot = hydrate({
      issuedAt: '2026-12-14T12:00:00.000Z',
      period: {
        from: '2026-12-01T00:00:00.000Z',
        to: '2026-12-08T00:00:00.000Z',
      },
      lineItems: [],
      monthlyBilling: { months: [] },
      totals: {
        grossAmount: 91.8,
        platformCommissionAmount: 15.47,
        platformCommissionTreatment: 'BILLED_SEPARATELY_NOT_DEDUCTED',
        restaurantTransactionFeeAmount: 3.68,
        previousPayoutAmount: 0,
        serviceFeeNetAmount: 13,
        serviceFeeAmount: 15.47,
        totalDeductionsAmount: 3.68,
        restaurantPayoutAmount: 88.12,
      },
    } as Prisma.JsonValue);

    expect(snapshot.totals).toMatchObject({
      serviceFeeDeductedNetAmount: 0,
      serviceFeeDeductedAmount: 0,
      restaurantPayoutAmount: 88.12,
    });
  });

  it('reduces provider-collected payout after a refund', async () => {
    const repository = {
      findRestaurantPayoutScope: jest.fn().mockResolvedValue({
        id: 'restaurant-1',
        tenantId: 'tenant-1',
        name: 'Pizza House',
        slug: 'pizza-house',
        supportContact: null,
        settings: null,
        tenant: {
          id: 'tenant-1',
          name: 'Tenant One',
          slug: 'tenant-one',
          owner: {
            id: 'owner-1',
            email: 'owner@pizza.test',
            role: 'BUSINESS_ADMIN',
            tenantId: 'tenant-1',
            isApproved: true,
            isActive: true,
            deletedAt: null,
          },
        },
      }),
      findActiveRestaurantSubscription: jest
        .fn()
        .mockResolvedValue(makeCommissionOnlySubscription()),
      listRestaurantWalletPayoutOrders: jest.fn().mockResolvedValue([
        makePaidOrder({
          totalAmount: new Prisma.Decimal(100),
          transactions: [
            {
              id: 'charge-1',
              type: PaymentTransactionType.CHARGE,
              amount: new Prisma.Decimal(100),
              currency: 'PKR',
              paymentMethod: PaymentMethod.STRIPE,
              providerRef: 'pi_123',
              processedAt: new Date('2026-06-09T10:00:00.000Z'),
            },
            {
              id: 'refund-1',
              type: PaymentTransactionType.REFUND,
              amount: new Prisma.Decimal(40),
              currency: 'PKR',
              paymentMethod: PaymentMethod.STRIPE,
              providerRef: 're_123',
              processedAt: new Date('2026-06-10T10:00:00.000Z'),
            },
          ],
        }),
      ]),
      listRestaurantSpecialPayoutInvoices: jest.fn().mockResolvedValue([]),
      findRestaurantWalletAccount: jest.fn().mockResolvedValue({
        balance: new Prisma.Decimal(60),
        currency: 'PKR',
      }),
    };
    const service = new PackagePlansService(repository as never);

    await expect(
      service.getRestaurantPayoutBalanceSummary(
        'restaurant-1',
        new Date('2026-06-15T12:00:00.000Z'),
      ),
    ).resolves.toMatchObject({
      totalOrderAmount: 60,
      platformCollectedAmount: 60,
      restaurantPayoutAmount: 56.55,
    });
  });

  it('uses only the current billing cycle for a recurring invoice', async () => {
    const repository = {
      findSubscriptionById: jest.fn().mockResolvedValue(
        makeSubscription({
          startsAt: new Date('2026-07-20T00:00:00.000Z'),
          nextBillingAt: new Date('2026-09-20T00:00:00.000Z'),
        }),
      ),
      listPaidRestaurantOrders: jest.fn().mockResolvedValue([]),
    };
    const service = new PackagePlansService(repository as never);

    const result = await service.getSubscriptionInvoice(
      superAdmin,
      'subscription-12345678',
    );

    expect(result.data.servicePeriod).toEqual({
      from: new Date('2026-08-20T00:00:00.000Z'),
      to: new Date('2026-09-20T00:00:00.000Z'),
    });
    expect(repository.listPaidRestaurantOrders).toHaveBeenCalledWith(
      'restaurant-1',
      new Date('2026-08-20T00:00:00.000Z'),
      new Date('2026-09-20T00:00:00.000Z'),
      true,
    );
  });

  it('includes paid order breakdown and only applies online orders as credit', async () => {
    const repository = {
      findSubscriptionById: jest.fn().mockResolvedValue(makeSubscription()),
      listPaidRestaurantOrders: jest.fn().mockResolvedValue([
        makePaidOrder({ totalAmount: new Prisma.Decimal(1000) }),
        makePaidOrder({
          id: 'order-cash-1',
          paymentMethod: PaymentMethod.COD,
          totalAmount: new Prisma.Decimal(500),
          transactions: [],
        }),
      ]),
    };
    const service = new PackagePlansService(repository as never);

    const result = await service.getSubscriptionInvoice(
      superAdmin,
      'subscription-12345678',
    );

    expect(result.data.totals.onlinePaymentCreditAmount).toBe(1000);
    expect(result.data.transactionFee).toEqual({ ordersCount: 2, amount: 75 });
    expect(result.data.orderBreakdown).toMatchObject({
      summary: {
        offlineOrdersCount: 1,
        offlineTotalAmount: 500,
        onlineOrdersCount: 1,
        onlineTotalAmount: 1000,
        totalOrdersCount: 2,
        totalOrdersAmount: 1500,
      },
      orders: [
        expect.objectContaining({
          id: 'order-1',
          paidBy: PaymentMethod.STRIPE,
        }),
        expect.objectContaining({
          id: 'order-cash-1',
          paidBy: PaymentMethod.COD,
        }),
      ],
    });
  });

  it('charges commission at confirmation without crediting unpaid online funds', async () => {
    const repository = {
      findSubscriptionById: jest.fn().mockResolvedValue(makeSubscription()),
      listPaidRestaurantOrders: jest.fn().mockResolvedValue([
        makePaidOrder({
          id: 'order-confirmed-cash',
          paymentMethod: PaymentMethod.COD,
          paymentStatus: PaymentStatus.PENDING,
          paidAt: null,
          totalAmount: new Prisma.Decimal(600),
          transactions: [],
        }),
        makePaidOrder({
          id: 'order-confirmed-online',
          paymentStatus: PaymentStatus.PENDING,
          paidAt: null,
          totalAmount: new Prisma.Decimal(400),
          transactions: [],
        }),
      ]),
    };
    const service = new PackagePlansService(repository as never);

    const result = await service.getSubscriptionInvoice(
      superAdmin,
      'subscription-12345678',
    );

    expect(result.data.transactionFee).toEqual({ ordersCount: 2, amount: 50 });
    expect(result.data.totals.onlinePaymentCreditAmount).toBe(0);
    expect(result.data.orderBreakdown.summary).toMatchObject({
      offlineTotalAmount: 600,
      onlineTotalAmount: 400,
      totalOrdersAmount: 1000,
    });
  });

  it('applies the commission cap once across all paid orders in the subscription period', async () => {
    const repository = {
      findSubscriptionById: jest.fn().mockResolvedValue(makeSubscription()),
      listPaidRestaurantOrders: jest.fn().mockResolvedValue([
        makePaidOrder({ totalAmount: new Prisma.Decimal(4000) }),
        makePaidOrder({
          id: 'order-cash-1',
          paymentMethod: PaymentMethod.COD,
          totalAmount: new Prisma.Decimal(4000),
          transactions: [],
        }),
      ]),
    };
    const service = new PackagePlansService(repository as never);

    const result = await service.getSubscriptionInvoice(
      superAdmin,
      'subscription-12345678',
    );

    expect(result.data.transactionFee).toEqual({
      ordersCount: 2,
      amount: 250,
    });
    expect(result.data.totals.transactionFeeAmount).toBe(250);
    expect(result.data.totals.onlinePaymentCreditAmount).toBe(4000);
  });

  it('reconciles finalized weekly commission and monthly-fee deductions', async () => {
    const repository = {
      findSubscriptionById: jest.fn().mockResolvedValue(makeSubscription()),
      listPaidRestaurantOrders: jest.fn().mockResolvedValue([makePaidOrder()]),
      listRestaurantMonthlyPayoutInvoices: jest.fn().mockResolvedValue([
        {
          id: 'weekly-payout-1',
          sourceKey: 'weekly-payout-1',
          periodFrom: new Date('2026-06-01T00:00:00.000Z'),
          periodTo: new Date('2026-06-08T00:00:00.000Z'),
          snapshot: {
            monthlyBilling: {
              months: [
                {
                  month: '2026-06',
                  commissionDeductedThisPayout: 50,
                  monthlyFeeDeductedThisPayout: 1250,
                },
              ],
            },
          },
        },
      ]),
    };
    const service = new PackagePlansService(repository as never);

    const result = await service.getSubscriptionInvoice(
      superAdmin,
      'subscription-12345678',
    );

    expect(result.data.weeklyPayoutDeductions).toEqual({
      commissionAmount: 50,
      monthlyFeeAmount: 1250,
      totalAmount: 1300,
    });
    expect(result.data.totals).toMatchObject({
      subscriptionFeeAmount: 5000,
      transactionFeeAmount: 50,
      weeklyCommissionDeductedAmount: 50,
      weeklyMonthlyFeeDeductedAmount: 1250,
      onlinePaymentCreditAmount: 1000,
      subtotal: 5050,
      vatAmount: 757.5,
      totalFeesAmount: 5807.5,
      amountDue: 4807.5,
    });
    expect(
      result.data.lineItems.some((item) =>
        item.description.includes('withheld from weekly payouts'),
      ),
    ).toBe(false);
  });

  it('rebuilds the American Corner November invoice from dynamic records', async () => {
    const subscription = makeSubscription({
      id: 'subscription-y1tbw0hz',
      startsAt: new Date('2026-10-25T00:00:00.000Z'),
      nextBillingAt: new Date('2026-11-25T00:00:00.000Z'),
      tenant: {
        ...makeSubscription().tenant,
        name: 'Pizzeria American Corner',
      },
      restaurant: {
        ...makeSubscription().restaurant,
        name: 'American Corner',
      },
      note: null,
      planSnapshot: {
        ...makeSubscription().planSnapshot,
        name: 'Individueller Tarif',
        planPrice: 0,
        commissionType: PackageCommissionType.PERCENTAGE,
        commissionPercentage: 10,
        commissionCapAmount: null,
        vatPercentage: 19,
        currency: 'EUR',
      },
      packagePlan: makePlan({
        name: 'Individueller Tarif',
        planPrice: new Prisma.Decimal(0),
        commissionPercentage: new Prisma.Decimal(10),
        commissionCapAmount: null,
        vatPercentage: new Prisma.Decimal(19),
        currency: 'EUR',
      }),
    });
    const repository = {
      findSubscriptionById: jest.fn().mockResolvedValue(subscription),
      findSubscriptionInvoiceAddress: jest.fn().mockResolvedValue([
        {
          referenceId: 'branch-1',
          street: 'Katernberger Straße',
          area: '12a',
          postalCode: '45327',
          city: 'Essen',
          state: 'Nordrhein-Westfalen',
          country: 'Deutschland',
        },
      ]),
      listPaidRestaurantOrders: jest.fn().mockResolvedValue([
        makePaidOrder({
          id: 'american-corner-order-1',
          paymentMethod: PaymentMethod.COD,
          paymentStatus: PaymentStatus.PAID,
          totalAmount: new Prisma.Decimal('376.70'),
          transactions: [],
        }),
      ]),
      listApplicableDeductions: jest.fn().mockResolvedValue([
        {
          id: 'pos-module-fee',
          title: 'POS Module',
          description: null,
          type: SubscriptionDeductionType.RECURRING,
          status: SubscriptionDeductionStatus.ACTIVE,
          direction: SubscriptionAdjustmentDirection.CHARGE,
          source: SubscriptionAdjustmentSource.MODULE,
          moduleCode: 'POS',
          amount: new Prisma.Decimal(59),
          currency: 'EUR',
        },
      ]),
      listSubscriptionPayoutActivity: jest.fn().mockResolvedValue([
        {
          id: 'payout-request-1',
          status: 'PAID',
          amount: new Prisma.Decimal(25),
          currency: 'EUR',
          createdAt: new Date('2026-11-10T00:00:00.000Z'),
          approvedAt: new Date('2026-11-11T00:00:00.000Z'),
          rejectedAt: null,
          paidAt: new Date('2026-11-12T00:00:00.000Z'),
          paymentReference: 'PAY-1',
        },
      ]),
      listRestaurantMonthlyPayoutInvoices: jest.fn().mockResolvedValue([
        {
          id: 'weekly-payout-1',
          sourceKey: 'weekly-payout-1',
          periodFrom: new Date('2026-11-01T00:00:00.000Z'),
          periodTo: new Date('2026-11-08T00:00:00.000Z'),
          snapshot: {
            monthlyBilling: {
              months: [
                {
                  month: '2026-11',
                  commissionDeductedThisPayout: 22.9,
                  monthlyFeeDeductedThisPayout: 0,
                },
              ],
            },
          },
        },
      ]),
    };
    const service = new PackagePlansService(repository as never);

    const invoice = await service.getSubscriptionInvoice(
      superAdmin,
      'subscription-y1tbw0hz',
    );
    expect(invoice.data.invoiceNumber).toBe('SUB-INV-Y1TBW0HZ-20261125');
    expect(invoice.data.restaurant).toMatchObject({
      ownerName: 'Mina Muster',
      address:
        'Katernberger Straße 12a, 45327 Essen, Nordrhein-Westfalen, Deutschland',
    });
    expect(invoice.data.totals).toMatchObject({
      subscriptionFeeAmount: 0,
      transactionFeeAmount: 37.67,
      additionalChargeAmount: 59,
      subtotal: 96.67,
      vatAmount: 18.37,
      totalFeesAmount: 115.04,
      onlinePaymentCreditAmount: 0,
      amountDue: 115.04,
      totalAmount: 115.04,
      currency: 'EUR',
    });

    const pdf = await service.downloadSubscriptionInvoicePdf(
      superAdmin,
      'subscription-y1tbw0hz',
    );
    const pdfText = pdf.content.toString('utf8');
    if (process.env.INVOICE_PDF_ARTIFACT_PATH) {
      writeFileSync(process.env.INVOICE_PDF_ARTIFACT_PATH, pdf.content);
    }
    expect(pdfText).toContain('/Count 3');
    expect(pdfText).toContain('Inhaber');
    expect(pdfText).toContain('Mina Muster');
    expect(pdfText).toContain('Katernberger Stra\\337e 12a');
    expect(pdfText).toContain('96,67');
    expect(pdfText).toContain('18,37');
    expect(pdfText).toContain('115,04');
    expect(pdfText).toContain('Gutschrift aus Online-Zahlungen');
    expect(pdfText).not.toContain('(-0,00)');
    expect(pdfText).toContain('F\\344lliger Rechnungsbetrag');
    expect(pdfText).not.toContain('Order Payment Details');
    expect(pdfText).not.toContain('Online Payment Credit');
    const orderPage = pdfText.slice(
      pdfText.indexOf('Zahlungsdetails der Bestellungen'),
      pdfText.indexOf('Auszahlungsaktivit'),
    );
    expect(orderPage).toContain('(Bestell-ID)');
    expect(orderPage).toContain('(Datum)');
    expect(orderPage).toContain('(Bezahlt mit)');
    expect(orderPage).toContain('(Gesamt \\(EUR\\))');
    expect(orderPage).not.toContain('(Status)');
    expect(orderPage).not.toContain('(PAID)');
    expect(orderPage).toContain('(Offline-/Barbestellungen:)');
    expect(orderPage).toContain('(Offline-/Barzahlung gesamt:)');
    expect(orderPage).toContain('(Online-Zahlungsbestellungen:)');
    expect(orderPage).toContain('(Online-Zahlungen gesamt:)');
    expect(orderPage).toContain('(Bestellungen gesamt:)');
    expect(orderPage).toContain('(Umsatz gesamt:)');
  });

  it('returns a credit note when online payment credit covers subscription fees', async () => {
    const repository = {
      findSubscriptionById: jest.fn().mockResolvedValue(makeSubscription()),
      listPaidRestaurantOrders: jest
        .fn()
        .mockResolvedValue([
          makePaidOrder({ totalAmount: new Prisma.Decimal(7000) }),
        ]),
    };
    const service = new PackagePlansService(repository as never);

    const result = await service.getSubscriptionInvoice(
      superAdmin,
      'subscription-12345678',
    );

    expect(result.data).toMatchObject({
      documentType: 'CREDIT_NOTE',
      invoiceNumber: 'CRN-12345678-20260701',
      totals: {
        totalFeesAmount: 6037.5,
        onlinePaymentCreditAmount: 7000,
        amountDue: 0,
        creditAmount: 962.5,
        totalAmount: 0,
      },
    });
  });

  it('renders credit note PDF wording and order payments as table columns', async () => {
    const repository = {
      findSubscriptionById: jest.fn().mockResolvedValue(makeSubscription()),
      listPaidRestaurantOrders: jest.fn().mockResolvedValue([
        makePaidOrder({
          id: 'order-card-1',
          totalAmount: new Prisma.Decimal(7000),
        }),
      ]),
    };
    const service = new PackagePlansService(repository as never);

    const result = await service.downloadSubscriptionInvoicePdf(
      superAdmin,
      'subscription-12345678',
    );
    const pdfText = result.content.toString('utf8');

    expect(result.fileName).toBe('CRN-12345678-20260701.pdf');
    expect(pdfText).toContain(
      'Guthaben nach Abzug der DeliveryWay-Geb\\374hren',
    );
    expect(pdfText).toContain('Bestell-ID');
    expect(pdfText).toContain('Bezahlt mit');
    expect(pdfText).toContain('order-card-1');
    expect(pdfText).not.toContain('Order ID');
    expect(pdfText).not.toContain('(PAID)');
  });

  it('generates a subscription invoice PDF without subscription status', async () => {
    const repository = {
      findSubscriptionById: jest.fn().mockResolvedValue(makeSubscription()),
      listPaidRestaurantOrders: jest.fn().mockResolvedValue([]),
      updateSubscription: jest.fn().mockResolvedValue(makeSubscription()),
    };
    const invoiceRecordsService = {
      persist: jest.fn().mockResolvedValue({ id: 'invoice-record-1' }),
    };
    const service = new PackagePlansService(
      repository as never,
      undefined,
      undefined,
      invoiceRecordsService as never,
    );

    const result = await service.downloadSubscriptionInvoicePdf(
      superAdmin,
      'subscription-12345678',
    );

    expect(result.fileName).toBe('SUB-INV-12345678-20260701.pdf');
    expect(result.mimeType).toBe('application/pdf');
    expect(result.content.subarray(0, 8).toString('utf8')).toBe('%PDF-1.4');

    const pdfText = result.content.toString('utf8');
    expect(pdfText).not.toContain('Subscription Status');
    expect(pdfText).not.toContain('Abonnementstatus');
    expect(pdfText).not.toContain(SubscriptionStatus.ACTIVE);
    expect(pdfText).toContain('Zahlungsstatus der Rechnung');
    expect(pdfText).toContain('Ausstehend');
    expect(pdfText).toContain('F\\344lliger Rechnungsbetrag');
    expect(pdfText).toContain('MwSt.');
    expect(pdfText).toContain('750,00');
    expect(pdfText).toContain('Steuernummer');
    expect(pdfText).toContain('Inhaber');
    expect(pdfText).toContain('Mina Muster');
    expect(pdfText).toContain('SUB-INV-12345678-20260701');
    expect(invoiceRecordsService.persist).toHaveBeenCalledWith(
      expect.objectContaining({
        invoiceNumber: 'SUB-INV-12345678-20260701',
        subscriptionId: 'subscription-12345678',
        eventType: 'DOWNLOADED',
      }),
    );
  });

  it('rebuilds a legacy subscription PDF without stored payout activity', async () => {
    const repository = {
      findSubscriptionById: jest.fn().mockResolvedValue(makeSubscription()),
      listPaidRestaurantOrders: jest.fn().mockResolvedValue([makePaidOrder()]),
    };
    const service = new PackagePlansService(repository as never);
    const invoice = await service.getSubscriptionInvoice(
      superAdmin,
      'subscription-12345678',
    );
    const snapshotObject = JSON.parse(JSON.stringify(invoice.data)) as Record<
      string,
      unknown
    >;
    delete snapshotObject.payoutActivity;
    const snapshot = snapshotObject as unknown as Prisma.JsonValue;

    const pdf = await service.generateStoredInvoicePdf(
      GeneratedInvoiceKind.SUBSCRIPTION,
      snapshot,
    );
    const pdfText = pdf.toString('utf8');

    expect(pdfText).toContain('Zahlungsdetails der Bestellungen');
    expect(pdfText).toContain('order-1');
    expect(pdfText).toContain('Umsatz gesamt');
    expect(pdfText).toContain('Keine Auszahlungsanfragen');
  });

  it('sends restaurant subscription invoice to billing email', async () => {
    const repository = {
      findSubscriptionById: jest.fn().mockResolvedValue(makeSubscription()),
      listPaidRestaurantOrders: jest.fn().mockResolvedValue([]),
      updateSubscription: jest.fn().mockResolvedValue(makeSubscription()),
    };
    const mailerService = {
      sendEmail: jest.fn().mockResolvedValue(undefined),
    };
    const invoiceRecordsService = {
      persist: jest.fn().mockResolvedValue({ id: 'invoice-record-1' }),
    };
    const service = new PackagePlansService(
      repository as never,
      mailerService as never,
      undefined,
      invoiceRecordsService as never,
    );

    const result = await service.sendSubscriptionInvoiceEmail(
      superAdmin,
      'subscription-12345678',
      {},
    );

    expect(mailerService.sendEmail).toHaveBeenCalledWith(
      'owner@pizza.test',
      'DeliveryWay invoice SUB-INV-12345678-20260701',
      expect.stringContaining('Please find attached DeliveryWay invoice'),
      expect.objectContaining({
        attachments: [
          expect.objectContaining({
            filename: 'SUB-INV-12345678-20260701.pdf',
            contentType: 'application/pdf',
          }),
        ],
      }),
    );
    expect(result.data.sentTo).toBe('owner@pizza.test');
    expect(invoiceRecordsService.persist).toHaveBeenCalledWith(
      expect.objectContaining({
        invoiceNumber: 'SUB-INV-12345678-20260701',
        eventType: 'EMAILED',
        recipientEmail: 'owner@pizza.test',
        status: 'SENT',
      }),
    );
    expect(repository.updateSubscription).toHaveBeenCalledWith(
      'subscription-12345678',
      { nextBillingAt: new Date('2026-08-01T00:00:00.000Z') },
    );
  });

  it('requires an approved primary Business Owner info email before sending invoice', async () => {
    const repository = {
      findSubscriptionById: jest.fn().mockResolvedValue(
        makeSubscription({
          tenant: {
            id: 'tenant-1',
            name: 'Tenant One',
            slug: 'tenant-one',
            owner: null,
          },
          restaurant: {
            id: 'restaurant-1',
            name: 'Pizza House',
            slug: 'pizza-house',
            supportContact: {},
            settings: {},
          },
        }),
      ),
      listPaidRestaurantOrders: jest.fn().mockResolvedValue([]),
    };
    const service = new PackagePlansService(
      repository as never,
      {
        sendEmail: jest.fn(),
      } as never,
    );

    await expect(
      service.sendSubscriptionInvoiceEmail(
        superAdmin,
        'subscription-12345678',
        {},
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('returns weekly payout invoice with super admin gross and restaurant net payout', async () => {
    const repository = {
      findRestaurantPayoutScope: jest.fn().mockResolvedValue({
        id: 'restaurant-1',
        tenantId: 'tenant-1',
        name: 'Pizza House',
        slug: 'pizza-house',
        supportContact: { email: 'support@pizza.test' },
        settings: { billing: { email: 'owner@pizza.test' } },
        tenant: {
          id: 'tenant-1',
          name: 'Tenant One',
          slug: 'tenant-one',
          owner: {
            id: 'owner-1',
            email: 'owner@pizza.test',
            role: 'BUSINESS_ADMIN',
            tenantId: 'tenant-1',
            isApproved: true,
            isActive: true,
            deletedAt: null,
          },
        },
      }),
      findActiveRestaurantSubscription: jest.fn().mockResolvedValue(
        makeSubscription({
          planSnapshot: {
            ...makeSubscription().planSnapshot,
            planPrice: 0,
          },
        }),
      ),
      listPaidRestaurantOrders: jest.fn().mockResolvedValue([makePaidOrder()]),
    };
    const service = new PackagePlansService(repository as never);

    const result = await service.getWeeklyPayoutInvoice(superAdmin, {
      restaurantId: 'restaurant-1',
      fromDate: '2026-06-04T00:00:00.000Z',
      toDate: '2026-06-11T00:00:00.000Z',
    });

    expect(repository.listPaidRestaurantOrders).toHaveBeenCalledWith(
      'restaurant-1',
      new Date('2026-06-04T00:00:00.000Z'),
      new Date('2026-06-11T00:00:00.000Z'),
      true,
    );
    expect(result.data).toMatchObject({
      restaurant: {
        id: 'restaurant-1',
        billingEmail: 'owner@pizza.test',
      },
      subscription: {
        billingInterval: BillingInterval.MONTHLY,
        payoutCycle: PackagePayoutCycle.WEEKLY,
      },
      totals: {
        ordersCount: 1,
        grossAmount: 1000,
        platformCommissionNetAmount: 50,
        platformCommissionAmount: 57.5,
        taxRatePercentage: 15,
        restaurantPayoutAmount: 942.5,
        currency: 'PKR',
      },
    });
  });

  it('reconciles mixed payment payout totals against all commission and VAT liabilities', async () => {
    const subscription = makeSubscription({
      planSnapshot: {
        ...makeSubscription().planSnapshot,
        planPrice: 0,
        commissionPercentage: 5,
        vatPercentage: 19,
      },
      packagePlan: makePlan({
        planPrice: new Prisma.Decimal(0),
        commissionPercentage: new Prisma.Decimal(5),
        vatPercentage: new Prisma.Decimal(19),
      }),
    });
    const repository = {
      findRestaurantPayoutScope: jest.fn().mockResolvedValue({
        id: 'restaurant-1',
        tenantId: 'tenant-1',
        name: 'Pizza House',
        slug: 'pizza-house',
        supportContact: { email: 'support@pizza.test' },
        settings: { billing: { email: 'owner@pizza.test' } },
        tenant: {
          id: 'tenant-1',
          name: 'Tenant One',
          slug: 'tenant-one',
          owner: {
            id: 'owner-1',
            email: 'owner@pizza.test',
            role: 'BUSINESS_ADMIN',
            tenantId: 'tenant-1',
            isApproved: true,
            isActive: true,
            deletedAt: null,
          },
        },
      }),
      findActiveRestaurantSubscription: jest
        .fn()
        .mockResolvedValue(subscription),
      listPaidRestaurantOrders: jest.fn().mockResolvedValue([
        makePaidOrder({
          totalAmount: new Prisma.Decimal('173.50'),
          transactions: [
            {
              ...makePaidOrder().transactions[0],
              amount: new Prisma.Decimal('173.50'),
            },
          ],
        }),
        makePaidOrder({
          id: 'order-cod',
          paymentMethod: PaymentMethod.COD,
          totalAmount: new Prisma.Decimal('150.60'),
          transactions: [],
        }),
      ]),
    };
    const service = new PackagePlansService(repository as never);

    const result = await service.getWeeklyPayoutInvoice(superAdmin, {
      restaurantId: 'restaurant-1',
      fromDate: '2026-11-09T00:00:00.000Z',
      toDate: '2026-11-16T00:00:00.000Z',
    });

    expect(result.data.totals).toMatchObject({
      totalOrderAmount: 324.1,
      grossAmount: 173.5,
      platformCommissionNetAmount: 16.21,
      platformCommissionAmount: 19.29,
      restaurantPayoutAmount: 154.21,
    });
  });

  it('rounds VAT once on the aggregate service fee for many small orders', async () => {
    const subscription = makeSubscription({
      planSnapshot: {
        ...makeSubscription().planSnapshot,
        planPrice: 0,
        commissionPercentage: 19,
        vatPercentage: 19,
      },
    });
    const orders = Array.from({ length: 100 }, (_, index) =>
      makePaidOrder({
        id: `small-order-${index}`,
        totalAmount: new Prisma.Decimal('0.05'),
        transactionFeeAmount: new Prisma.Decimal('0.01'),
        transactionFeePayer: PaymentFeePayer.RESTAURANT,
        transactions: [
          {
            ...makePaidOrder().transactions[0],
            id: `small-transaction-${index}`,
            amount: new Prisma.Decimal('0.05'),
          },
        ],
      }),
    );
    const repository = {
      findRestaurantPayoutScope: jest.fn().mockResolvedValue({
        id: 'restaurant-1',
        tenantId: 'tenant-1',
        name: 'Pizza House',
        slug: 'pizza-house',
        supportContact: { email: 'support@pizza.test' },
        settings: { billing: { email: 'billing@pizza.test' } },
        tenant: { id: 'tenant-1', name: 'Tenant One', slug: 'tenant-one' },
      }),
      findActiveRestaurantSubscription: jest
        .fn()
        .mockResolvedValue(subscription),
      listPaidRestaurantOrders: jest.fn().mockResolvedValue(orders),
    };
    const service = new PackagePlansService(repository as never);

    const result = await service.getWeeklyPayoutInvoice(superAdmin, {
      restaurantId: 'restaurant-1',
      fromDate: '2026-06-04T00:00:00.000Z',
      toDate: '2026-06-11T00:00:00.000Z',
    });

    expect(result.data.totals).toMatchObject({
      grossAmount: 5,
      restaurantTransactionFeeNetAmount: 1,
      restaurantTransactionFeeAmount: 1,
      serviceFeeDeductedNetAmount: 0.99,
      serviceFeeDeductedAmount: 1.18,
      restaurantPayoutAmount: 2.82,
      reconciliationDifferenceAmount: 0,
    });
    expect(
      result.data.lineItems.reduce(
        (sum, line) => sum + line.transactionFeeAmount,
        0,
      ),
    ).toBeCloseTo(1, 10);
  });

  it('reconciles the exact American Corner weekly previews and combined fees', async () => {
    const previewFor = async (input: {
      grossAmount: string;
      transactionFeeAmount: string;
      commissionAmount: string;
      fromDate: string;
      toDate: string;
    }) => {
      const plan = makePlan({
        billingModel: PackageBillingModel.COMMISSION,
        planPrice: new Prisma.Decimal(0),
        commissionType: PackageCommissionType.FIXED,
        commissionFixedAmount: new Prisma.Decimal(input.commissionAmount),
        commissionPercentage: new Prisma.Decimal(0),
        commissionCapAmount: null,
        vatPercentage: new Prisma.Decimal(0),
        currency: 'EUR',
      });
      const subscription = makeSubscription({
        planSnapshot: {
          ...makeSubscription().planSnapshot,
          billingModel: PackageBillingModel.COMMISSION,
          planPrice: 0,
          commissionType: PackageCommissionType.FIXED,
          commissionFixedAmount: Number(input.commissionAmount),
          commissionPercentage: 0,
          commissionCapAmount: null,
          vatPercentage: 0,
          currency: 'EUR',
        },
        packagePlan: plan,
      });
      const paidAt = new Date(input.fromDate);
      const repository = {
        findRestaurantPayoutScope: jest.fn().mockResolvedValue({
          id: 'restaurant-american-corner',
          tenantId: 'tenant-1',
          name: 'American Corner',
          slug: 'american-corner',
          supportContact: { email: 'support@american-corner.test' },
          settings: { billing: { email: 'owner@american-corner.test' } },
          tenant: { id: 'tenant-1', name: 'Tenant One', slug: 'tenant-one' },
        }),
        findActiveRestaurantSubscription: jest
          .fn()
          .mockResolvedValue(subscription),
        listPaidRestaurantOrders: jest.fn().mockResolvedValue([
          makePaidOrder({
            id: `american-corner-${input.fromDate}`,
            totalAmount: new Prisma.Decimal(input.grossAmount),
            transactionFeeAmount: new Prisma.Decimal(
              input.transactionFeeAmount,
            ),
            transactionFeePayer: PaymentFeePayer.RESTAURANT,
            paidAt,
            createdAt: paidAt,
            transactions: [
              {
                ...makePaidOrder().transactions[0],
                amount: new Prisma.Decimal(input.grossAmount),
                currency: 'EUR',
                processedAt: paidAt,
              },
            ],
          }),
        ]),
      };
      const globalSettingsService = {
        getDefaultCurrencyCode: jest.fn().mockResolvedValue('EUR'),
        getSettings: jest.fn().mockResolvedValue({ data: {} }),
      };
      const service = new PackagePlansService(
        repository as never,
        undefined,
        globalSettingsService as never,
      );

      return service.getWeeklyPayoutInvoice(superAdmin, {
        restaurantId: 'restaurant-american-corner',
        fromDate: input.fromDate,
        toDate: input.toDate,
      });
    };

    const first = await previewFor({
      grossAmount: '23.70',
      transactionFeeAmount: '0.95',
      commissionAmount: '0.22',
      fromDate: '2026-11-30T00:00:00.000Z',
      toDate: '2026-12-07T00:00:00.000Z',
    });
    const second = await previewFor({
      grossAmount: '49.70',
      transactionFeeAmount: '1.99',
      commissionAmount: '6.16',
      fromDate: '2026-12-07T00:00:00.000Z',
      toDate: '2026-12-14T00:00:00.000Z',
    });

    expect(first.data.totals).toMatchObject({
      grossAmount: 23.7,
      platformCollectedAmount: 23.7,
      platformCommissionAmount: 0.22,
      platformCommissionDeductedAmount: 0.22,
      platformCommissionTreatment: 'DEDUCTED_AS_SERVICE_FEE',
      restaurantTransactionFeeAmount: 0.95,
      serviceFeeAmount: 0.22,
      serviceFeeDeductedNetAmount: 0.22,
      serviceFeeDeductedAmount: 0.22,
      previousPayoutAmount: 0,
      totalDeductionsAmount: 1.17,
      restaurantPayoutAmount: 22.53,
      reconciliationDifferenceAmount: 0,
      currency: 'EUR',
    });
    expect(second.data.totals).toMatchObject({
      grossAmount: 49.7,
      platformCollectedAmount: 49.7,
      platformCommissionAmount: 6.16,
      platformCommissionDeductedAmount: 6.16,
      platformCommissionTreatment: 'DEDUCTED_AS_SERVICE_FEE',
      restaurantTransactionFeeAmount: 1.99,
      serviceFeeAmount: 6.16,
      serviceFeeDeductedNetAmount: 6.16,
      serviceFeeDeductedAmount: 6.16,
      previousPayoutAmount: 0,
      totalDeductionsAmount: 8.15,
      restaurantPayoutAmount: 41.55,
      reconciliationDifferenceAmount: 0,
      currency: 'EUR',
    });
    expect(
      first.data.totals.restaurantTransactionFeeAmount +
        second.data.totals.restaurantTransactionFeeAmount,
    ).toBe(2.94);

    const storedService = new PackagePlansService({
      findRestaurantPayoutScope: jest.fn().mockResolvedValue({
        id: 'restaurant-american-corner',
        tenantId: 'tenant-1',
        name: 'American Corner',
        settings: {},
        tenant: { id: 'tenant-1', name: 'Tenant One', slug: 'tenant-one' },
      }),
      findActiveRestaurantSubscription: jest.fn().mockResolvedValue(null),
      findFinalizedPayoutInvoice: jest.fn().mockResolvedValue({
        snapshot: first.data as unknown as Prisma.JsonValue,
      }),
    } as never);
    const stored = await storedService.getWeeklyPayoutInvoice(superAdmin, {
      restaurantId: 'restaurant-american-corner',
      fromDate: '2026-11-30T00:00:00.000Z',
      toDate: '2026-12-07T00:00:00.000Z',
    });

    expect(stored.data.totals).toMatchObject({
      grossAmount: 23.7,
      serviceFeeDeductedNetAmount: 0.22,
      serviceFeeDeductedAmount: 0.22,
      totalDeductionsAmount: 1.17,
      restaurantPayoutAmount: 22.53,
      reconciliationDifferenceAmount: 0,
    });
  });

  it('deducts only the remaining calendar-month commission cap', async () => {
    const order = makePaidOrder({
      totalAmount: new Prisma.Decimal(700),
      paidAt: new Date('2026-06-18T10:00:00.000Z'),
      createdAt: new Date('2026-06-18T09:55:00.000Z'),
      transactions: [
        {
          ...makePaidOrder().transactions[0],
          amount: new Prisma.Decimal(700),
        },
      ],
    });
    const repository = {
      findRestaurantPayoutScope: jest.fn().mockResolvedValue({
        id: 'restaurant-1',
        tenantId: 'tenant-1',
        name: 'Pizza House',
        slug: 'pizza-house',
        supportContact: { email: 'support@pizza.test' },
        settings: { billing: { email: 'owner@pizza.test' } },
        tenant: {
          id: 'tenant-1',
          name: 'Tenant One',
          slug: 'tenant-one',
          owner: {
            id: 'owner-1',
            email: 'owner@pizza.test',
            role: 'BUSINESS_ADMIN',
            tenantId: 'tenant-1',
            isApproved: true,
            isActive: true,
            deletedAt: null,
          },
        },
      }),
      findActiveRestaurantSubscription: jest.fn().mockResolvedValue(
        makeSubscription({
          planSnapshot: {
            ...makeSubscription().planSnapshot,
            planPrice: 0,
            commissionCapAmount: 79,
            vatPercentage: 0,
          },
        }),
      ),
      listPaidRestaurantOrders: jest.fn().mockResolvedValue([order]),
      listRestaurantMonthlyPayoutInvoices: jest.fn().mockResolvedValue([
        {
          id: 'prior-payout',
          sourceKey: 'prior-source',
          periodFrom: new Date('2026-06-01T00:00:00.000Z'),
          periodTo: new Date('2026-06-15T00:00:00.000Z'),
          snapshot: {
            monthlyBilling: {
              months: [
                {
                  month: '2026-06',
                  commissionDeductedThisPayout: 45,
                  monthlyFeeDeductedThisPayout: 0,
                },
              ],
            },
          },
        },
      ]),
    };
    const service = new PackagePlansService(repository as never);

    const result = await service.getWeeklyPayoutInvoice(superAdmin, {
      restaurantId: 'restaurant-1',
      fromDate: '2026-06-15T00:00:00.000Z',
      toDate: '2026-06-22T00:00:00.000Z',
    });

    expect(result.data.totals.platformCommissionAmount).toBe(34);
    expect(result.data.monthlyBilling.months).toEqual([
      expect.objectContaining({
        month: '2026-06',
        commissionDeductedBefore: 45,
        commissionDeductedThisPayout: 34,
        commissionDeductedThisMonth: 79,
        commissionCapRemaining: 0,
      }),
    ]);
  });

  it('deducts no commission after the cap and resets in a new month', async () => {
    const monthlyHistory = {
      id: 'prior-payout',
      sourceKey: 'prior-source',
      periodFrom: new Date('2026-06-01T00:00:00.000Z'),
      periodTo: new Date('2026-06-29T00:00:00.000Z'),
      snapshot: {
        monthlyBilling: {
          months: [
            {
              month: '2026-06',
              commissionDeductedThisPayout: 79,
              monthlyFeeDeductedThisPayout: 0,
            },
          ],
        },
      },
    };
    const orderFor = (amount: number, paidAt: string) =>
      makePaidOrder({
        totalAmount: new Prisma.Decimal(amount),
        paidAt: new Date(paidAt),
        createdAt: new Date(paidAt),
        transactions: [
          {
            ...makePaidOrder().transactions[0],
            amount: new Prisma.Decimal(amount),
            processedAt: new Date(paidAt),
          },
        ],
      });
    const repository = {
      findRestaurantPayoutScope: jest.fn().mockResolvedValue({
        id: 'restaurant-1',
        tenantId: 'tenant-1',
        name: 'Pizza House',
        slug: 'pizza-house',
        supportContact: { email: 'support@pizza.test' },
        settings: { billing: { email: 'owner@pizza.test' } },
        tenant: {
          id: 'tenant-1',
          name: 'Tenant One',
          slug: 'tenant-one',
          owner: {
            id: 'owner-1',
            email: 'owner@pizza.test',
            role: 'BUSINESS_ADMIN',
            tenantId: 'tenant-1',
            isApproved: true,
            isActive: true,
            deletedAt: null,
          },
        },
      }),
      findActiveRestaurantSubscription: jest.fn().mockResolvedValue(
        makeSubscription({
          planSnapshot: {
            ...makeSubscription().planSnapshot,
            planPrice: 0,
            commissionCapAmount: 79,
            vatPercentage: 0,
          },
        }),
      ),
      listPaidRestaurantOrders: jest
        .fn()
        .mockResolvedValueOnce([orderFor(800, '2026-06-30T10:00:00.000Z')])
        .mockResolvedValueOnce([orderFor(400, '2026-07-03T10:00:00.000Z')]),
      listRestaurantMonthlyPayoutInvoices: jest
        .fn()
        .mockImplementation((_restaurantId: string, monthFrom: Date) =>
          Promise.resolve(
            monthFrom.toISOString() === '2026-05-31T22:00:00.000Z'
              ? [monthlyHistory]
              : [],
          ),
        ),
    };
    const service = new PackagePlansService(repository as never);

    const capped = await service.getWeeklyPayoutInvoice(superAdmin, {
      restaurantId: 'restaurant-1',
      fromDate: '2026-06-29T00:00:00.000Z',
      toDate: '2026-07-01T00:00:00.000Z',
    });
    const reset = await service.getWeeklyPayoutInvoice(superAdmin, {
      restaurantId: 'restaurant-1',
      fromDate: '2026-07-01T00:00:00.000Z',
      toDate: '2026-07-08T00:00:00.000Z',
    });

    expect(capped.data.totals.platformCommissionAmount).toBe(0);
    expect(reset.data.totals.platformCommissionAmount).toBe(20);
  });

  it('does not deduct the separately invoiced subscription plan price from payout', async () => {
    const order = makePaidOrder({
      totalAmount: new Prisma.Decimal(100),
      paidAt: new Date('2026-06-10T10:00:00.000Z'),
      createdAt: new Date('2026-06-10T10:00:00.000Z'),
      transactions: [
        {
          ...makePaidOrder().transactions[0],
          amount: new Prisma.Decimal(100),
        },
      ],
    });
    const repository = {
      findRestaurantPayoutScope: jest.fn().mockResolvedValue({
        id: 'restaurant-1',
        tenantId: 'tenant-1',
        name: 'Pizza House',
        slug: 'pizza-house',
        supportContact: { email: 'support@pizza.test' },
        settings: { billing: { email: 'owner@pizza.test' } },
        tenant: {
          id: 'tenant-1',
          name: 'Tenant One',
          slug: 'tenant-one',
          owner: {
            id: 'owner-1',
            email: 'owner@pizza.test',
            role: 'BUSINESS_ADMIN',
            tenantId: 'tenant-1',
            isApproved: true,
            isActive: true,
            deletedAt: null,
          },
        },
      }),
      findActiveRestaurantSubscription: jest.fn().mockResolvedValue(
        makeSubscription({
          planSnapshot: {
            ...makeSubscription().planSnapshot,
            billingModel: PackageBillingModel.PLAN,
            planPrice: 159,
            commissionPercentage: 0,
            commissionCapAmount: null,
            vatPercentage: 0,
          },
        }),
      ),
      listPaidRestaurantOrders: jest.fn().mockResolvedValue([order]),
      listRestaurantMonthlyPayoutInvoices: jest.fn().mockResolvedValue([
        {
          id: 'week-1',
          sourceKey: 'week-1-source',
          periodFrom: new Date('2026-06-01T00:00:00.000Z'),
          periodTo: new Date('2026-06-08T00:00:00.000Z'),
          snapshot: {
            monthlyBilling: {
              months: [
                {
                  month: '2026-06',
                  commissionDeductedThisPayout: 0,
                  monthlyFeeDeductedThisPayout: 20,
                },
              ],
            },
          },
        },
      ]),
    };
    const service = new PackagePlansService(repository as never);

    const result = await service.getWeeklyPayoutInvoice(superAdmin, {
      restaurantId: 'restaurant-1',
      fromDate: '2026-06-08T00:00:00.000Z',
      toDate: '2026-06-15T00:00:00.000Z',
    });

    expect(result.data.totals.serviceFeeNetAmount).toBe(0);
    expect(result.data.totals.serviceFeeDeductedNetAmount).toBe(0);
    expect(result.data.totals.serviceFeeDeductedAmount).toBe(0);
    expect(result.data.lineItems[0]).toMatchObject({
      serviceFeeDeductedNetAmount: 0,
      serviceFeeDeductedAmount: 0,
    });
    expect(result.data.totals.restaurantPayoutAmount).toBe(100);
    expect(result.data.monthlyBilling.months).toEqual([
      expect.objectContaining({
        monthlyFeeAmount: 159,
        monthlyFeeScheduledToDate: 159,
        monthlyFeeDeductedBefore: 20,
        monthlyFeeDeductedThisPayout: 0,
        monthlyFeeDeductedThisMonth: 20,
      }),
    ]);
  });

  it('keeps subscription plan price outside payout regardless of available balance', async () => {
    const makeOrder = (amount: number, paidAt: string) =>
      makePaidOrder({
        totalAmount: new Prisma.Decimal(amount),
        paidAt: new Date(paidAt),
        createdAt: new Date(paidAt),
        transactions: [
          {
            ...makePaidOrder().transactions[0],
            amount: new Prisma.Decimal(amount),
          },
        ],
      });
    const history = (deducted: number) => [
      {
        id: `history-${deducted}`,
        sourceKey: `history-${deducted}`,
        periodFrom: new Date('2026-06-01T00:00:00.000Z'),
        periodTo: new Date('2026-06-29T00:00:00.000Z'),
        snapshot: {
          monthlyBilling: {
            months: [
              {
                month: '2026-06',
                commissionDeductedThisPayout: 0,
                monthlyFeeDeductedThisPayout: deducted,
              },
            ],
          },
        },
      },
    ];
    const repository = {
      findRestaurantPayoutScope: jest.fn().mockResolvedValue({
        id: 'restaurant-1',
        tenantId: 'tenant-1',
        name: 'Pizza House',
        slug: 'pizza-house',
        supportContact: { email: 'support@pizza.test' },
        settings: { billing: { email: 'owner@pizza.test' } },
        tenant: {
          id: 'tenant-1',
          name: 'Tenant One',
          slug: 'tenant-one',
          owner: {
            id: 'owner-1',
            email: 'owner@pizza.test',
            role: 'BUSINESS_ADMIN',
            tenantId: 'tenant-1',
            isApproved: true,
            isActive: true,
            deletedAt: null,
          },
        },
      }),
      findActiveRestaurantSubscription: jest.fn().mockResolvedValue(
        makeSubscription({
          planSnapshot: {
            ...makeSubscription().planSnapshot,
            billingModel: PackageBillingModel.PLAN,
            planPrice: 159,
            commissionPercentage: 0,
            commissionCapAmount: null,
            vatPercentage: 0,
          },
        }),
      ),
      listPaidRestaurantOrders: jest
        .fn()
        .mockResolvedValueOnce([makeOrder(10, '2026-06-05T10:00:00.000Z')])
        .mockResolvedValueOnce([makeOrder(100, '2026-06-30T10:00:00.000Z')]),
      listRestaurantMonthlyPayoutInvoices: jest
        .fn()
        .mockResolvedValueOnce([])
        .mockImplementation((_restaurantId: string, monthFrom: Date) =>
          Promise.resolve(
            monthFrom.toISOString() === '2026-05-31T22:00:00.000Z'
              ? history(159)
              : [],
          ),
        ),
    };
    const service = new PackagePlansService(repository as never);

    const insufficient = await service.getWeeklyPayoutInvoice(superAdmin, {
      restaurantId: 'restaurant-1',
      fromDate: '2026-06-01T00:00:00.000Z',
      toDate: '2026-06-08T00:00:00.000Z',
    });
    const fifth = await service.getWeeklyPayoutInvoice(superAdmin, {
      restaurantId: 'restaurant-1',
      fromDate: '2026-06-29T00:00:00.000Z',
      toDate: '2026-07-01T00:00:00.000Z',
    });

    expect(insufficient.data.totals.serviceFeeNetAmount).toBe(0);
    expect(insufficient.data.totals.restaurantPayoutAmount).toBe(10);
    expect(insufficient.data.totals).not.toHaveProperty(
      'monthlyFeeOutstandingAmount',
    );
    expect(fifth.data.totals.serviceFeeNetAmount).toBe(0);
    expect(fifth.data.totals.restaurantPayoutAmount).toBe(100);
  });

  it('renders payout invoice PDF with order-level reconciliation rows', async () => {
    const repository = {
      findRestaurantPayoutScope: jest.fn().mockResolvedValue({
        id: 'restaurant-1',
        tenantId: 'tenant-1',
        name: 'Pizza House',
        slug: 'pizza-house',
        supportContact: { email: 'support@pizza.test' },
        settings: { billing: { email: 'owner@pizza.test' } },
        tenant: {
          id: 'tenant-1',
          name: 'Tenant One',
          slug: 'tenant-one',
          owner: {
            id: 'owner-1',
            email: 'owner@pizza.test',
            role: 'BUSINESS_ADMIN',
            tenantId: 'tenant-1',
            isApproved: true,
            isActive: true,
            deletedAt: null,
          },
        },
      }),
      findActiveRestaurantSubscription: jest
        .fn()
        .mockResolvedValue(makeSubscription()),
      listPaidRestaurantOrders: jest.fn().mockResolvedValue([
        makePaidOrder({
          paidAt: new Date('2026-11-10T10:00:00.000Z'),
          createdAt: new Date('2026-11-10T09:55:00.000Z'),
        }),
        makePaidOrder({
          id: 'legacy-order-2',
          paidAt: null,
          deliveredAt: new Date('2026-11-10T11:00:00.000Z'),
          orderTime: new Date('2026-11-10T10:30:00.000Z'),
          createdAt: new Date('2026-11-10T10:00:00.000Z'),
        }),
      ]),
    };
    const globalSettingsService = {
      getDefaultCurrencyCode: jest.fn().mockResolvedValue('EUR'),
      getSettings: jest.fn().mockResolvedValue({
        data: {
          landingPageSettings: {
            address: null,
            legalProfile: {
              businessAddress: {
                street: 'Legal Street',
                shopNumber: '9',
                postalCode: '10117',
                city: 'Berlin',
                country: 'Germany',
              },
            },
          },
        },
      }),
    };
    const service = new PackagePlansService(
      repository as never,
      undefined,
      globalSettingsService as never,
    );

    const result = await service.downloadWeeklyPayoutInvoicePdf(superAdmin, {
      restaurantId: 'restaurant-1',
      fromDate: '2026-11-08T23:00:00.000Z',
      toDate: '2026-11-15T23:00:00.000Z',
    });
    const pdfText = result.content.toString('utf8');

    expect(pdfText).toContain('Order Payout Details');
    expect(pdfText).toContain('Order Number');
    expect(pdfText).toContain('order-1');
    expect(result.fileName).toBe(
      'deliveryway-payout_shop-restaurant-1_2026-11-09_to_2026-11-15.pdf',
    );
    expect(result.metadata).toEqual({
      shopId: 'restaurant-1',
      periodFrom: '2026-11-09',
      periodTo: '2026-11-15',
    });
    expect(pdfText).toContain('DeliveryWay Weekly Payout');
    expect(pdfText).toContain('Payout Statement');
    expect(pdfText).toContain('Pizza House');
    expect(pdfText).toContain('Restaurant Commerce Platform');
    expect(pdfText).toContain('Legal Street 9, 10117 Berlin, Germany');
    expect(pdfText).not.toContain('DATEV');
    expect(pdfText).not.toContain('configure legal address');
    expect(pdfText).toContain('Order Number');
    expect(pdfText).toContain('Order Date and Time');
    expect(pdfText).toContain('Paid With');
    expect(pdfText).toContain('Total \\(EUR\\)');
    expect(pdfText).toContain('10.11.2026, 11:00');
    expect(pdfText).toContain('10.11.2026, 12:00');
    expect(pdfText).toContain('Stripe');
    expect(pdfText).toContain('Mina Owner');
    expect(pdfText).toContain('Katernberger Str. 7-9, 45327 Essen');
    expect(pdfText).not.toContain('Germany ·');
    expect(pdfText).toContain('09.11.2026');
    expect(pdfText).toContain('15.11.2026');
    expect(pdfText).not.toContain('DeliveryWays');
    expect(pdfText).toContain('Accounting invariant');
    expect(pdfText).not.toContain('billed separately, not deducted');
    expect(pdfText).toContain('Service Fee - tax included');
    expect(pdfText).toContain('Restaurant Payout Due');
  });

  it('rebuilds a detailed payout PDF from a stored JSON snapshot', async () => {
    const repository = {
      findRestaurantPayoutScope: jest.fn().mockResolvedValue({
        id: 'restaurant-1',
        tenantId: 'tenant-1',
        name: 'Pizza House',
        slug: 'pizza-house',
        supportContact: { email: 'support@pizza.test' },
        settings: { billing: { email: 'owner@pizza.test' } },
        tenant: {
          id: 'tenant-1',
          name: 'Tenant One',
          slug: 'tenant-one',
          owner: {
            id: 'owner-1',
            email: 'owner@pizza.test',
            role: 'BUSINESS_ADMIN',
            tenantId: 'tenant-1',
            isApproved: true,
            isActive: true,
            deletedAt: null,
          },
        },
      }),
      findActiveRestaurantSubscription: jest
        .fn()
        .mockResolvedValue(makeSubscription()),
      listPaidRestaurantOrders: jest.fn().mockResolvedValue([makePaidOrder()]),
    };
    const service = new PackagePlansService(repository as never);
    const invoice = await service.getWeeklyPayoutInvoice(superAdmin, {
      restaurantId: 'restaurant-1',
      fromDate: '2026-06-04T00:00:00.000Z',
      toDate: '2026-06-11T00:00:00.000Z',
    });
    const snapshot = JSON.parse(
      JSON.stringify(invoice.data),
    ) as Prisma.JsonObject;
    snapshot.locale = 'en';
    (snapshot.totals as Prisma.JsonObject).restaurantPayoutAmount = 12.34;
    const immutableSnapshot = JSON.stringify(snapshot);

    const pdf = await service.generateStoredInvoicePdf(
      GeneratedInvoiceKind.WEEKLY_PAYOUT,
      snapshot,
      'en',
    );
    const pdfText = pdf.toString('utf8');

    expect(pdfText).toContain('DeliveryWay Weekly Payout');
    expect(pdfText).toContain('Payout Statement');
    expect(pdfText).toContain('Restaurant Commerce Platform');
    expect(pdfText).toContain('Invoice #');
    expect(pdfText).toContain('Issued');
    expect(pdfText).toContain(invoice.data.invoiceNumber);
    expect(pdfText).toContain('Order Payout Details');
    expect(pdfText).toContain('Order Number');
    expect(pdfText).toContain('order-1');
    expect(pdfText).toContain('Platform Commission');
    expect(pdfText).toContain('12.34');

    const germanPdf = await service.generateStoredInvoicePdf(
      GeneratedInvoiceKind.WEEKLY_PAYOUT,
      snapshot,
      'de',
    );
    const germanText = germanPdf.toString('utf8');
    expect(germanText).toContain('DeliveryWay Auszahlung');
    expect(germanText).toContain('Auszahlungsabrechnung');
    expect(germanText).toContain('Plattform f');
    expect(germanText).toContain('r Restaurant-Handel');
    expect(germanText).toContain('Rechnungsnummer');
    expect(germanText).toContain('Ausgestellt');
    expect(germanText).toContain(invoice.data.invoiceNumber);
    expect(germanText).toContain('Auszahlungszyklus');
    expect(germanText).toContain('chentlich');
    expect(germanText).toContain('Abrechnung');
    expect(germanText).toContain('Plattformprovision');
    expect(germanText).toContain('Filialinhaber');
    expect(germanText).toContain('Pizza House');
    expect(germanText).toContain('Details zur Bestellauszahlung');
    expect(germanText).toContain('Bestellnummer');
    expect(germanText).toContain('Erstellt von DeliveryWay');
    expect(germanText).toContain('12,34');
    expect(germanText).not.toContain('DeliveryWay Weekly Payout');
    expect(germanText).not.toContain('Payout Statement');
    expect(germanText).not.toContain('Restaurant Commerce Platform');
    expect(germanText).not.toContain('Invoice #');
    expect(germanText).not.toContain('Issued');
    expect(germanText).not.toContain('Order Payout Details');
    expect(germanText).not.toContain('Order Number');
    expect(germanText).not.toContain('Platform Commission');
    expect(JSON.stringify(snapshot)).toBe(immutableSnapshot);

    const persistedGermanPdf = await service.generateStoredInvoicePdf(
      GeneratedInvoiceKind.WEEKLY_PAYOUT,
      { ...snapshot, locale: 'de' },
    );
    const persistedGermanText = persistedGermanPdf.toString('utf8');
    expect(persistedGermanText).toContain('DeliveryWay Auszahlung');
    expect(persistedGermanText).toContain('Auszahlungsabrechnung');
    expect(persistedGermanText).not.toContain('Order Payout Details');
  });

  it('renders legacy historical payout snapshots deterministically without live lookups', async () => {
    const snapshot = JSON.parse(
      JSON.stringify(legacyAmericanCornerPayoutSnapshot),
    ) as Prisma.JsonObject;
    delete snapshot.platformLegalAddress;
    const lineItems = snapshot.lineItems as Prisma.JsonObject[];
    lineItems[0].occurredAt = null;

    const findPayoutInvoiceDisplayScope = jest.fn().mockResolvedValue({
      branches: [{ name: 'Current mutable branch' }],
    });
    const findPayoutInvoiceOrderTimestamps = jest.fn().mockResolvedValue([
      {
        id: lineItems[0].orderId,
        paidAt: new Date('2030-01-02T03:04:00.000Z'),
        deliveredAt: null,
        orderTime: null,
        createdAt: new Date('2030-01-02T03:00:00.000Z'),
      },
    ]);
    const repository = {
      findPayoutInvoiceDisplayScope,
      findPayoutInvoiceOrderTimestamps,
    };
    const getSettings = jest.fn().mockResolvedValue({
      data: { landingPageSettings: { address: 'Current Legal Address One' } },
    });
    const service = new PackagePlansService(repository as never, undefined, {
      getSettings,
    } as never);

    const firstEnglish = await service.generateStoredInvoicePdf(
      GeneratedInvoiceKind.WEEKLY_PAYOUT,
      snapshot,
      'en',
    );

    findPayoutInvoiceOrderTimestamps.mockResolvedValue([
      {
        id: lineItems[0].orderId,
        paidAt: new Date('2040-05-06T07:08:00.000Z'),
        deliveredAt: null,
        orderTime: null,
        createdAt: new Date('2040-05-06T07:00:00.000Z'),
      },
    ]);
    getSettings.mockResolvedValue({
      data: { landingPageSettings: { address: 'Current Legal Address Two' } },
    });

    const secondEnglish = await service.generateStoredInvoicePdf(
      GeneratedInvoiceKind.WEEKLY_PAYOUT,
      snapshot,
      'en',
    );
    const german = await service.generateStoredInvoicePdf(
      GeneratedInvoiceKind.WEEKLY_PAYOUT,
      snapshot,
      'de',
    );
    const withStoredLegalIdentity = await service.generateStoredInvoicePdf(
      GeneratedInvoiceKind.WEEKLY_PAYOUT,
      { ...snapshot, platformLegalAddress: 'Snapshot Legal Identity' },
      'en',
    );
    const englishText = firstEnglish.toString('utf8');
    const germanText = german.toString('utf8');

    expect(secondEnglish.equals(firstEnglish)).toBe(true);
    expect(englishText).toContain('Not recorded');
    expect(germanText).toContain('Nicht erfasst');
    expect(englishText).not.toContain('Current Legal Address');
    expect(englishText).not.toContain('02.01.2030');
    expect(englishText).not.toContain('06.05.2040');
    expect(withStoredLegalIdentity.toString('utf8')).toContain(
      'Snapshot Legal Identity',
    );
    expect(findPayoutInvoiceDisplayScope).not.toHaveBeenCalled();
    expect(findPayoutInvoiceOrderTimestamps).not.toHaveBeenCalled();
    expect(getSettings).not.toHaveBeenCalled();
  });

  it('preserves confirmed paid card orders through immutable snapshot and PDF rendering', async () => {
    const repository = {
      findRestaurantPayoutScope: jest.fn().mockResolvedValue({
        id: 'restaurant-1',
        tenantId: 'tenant-1',
        name: 'Pizza House',
        slug: 'pizza-house',
        supportContact: { email: 'support@pizza.test' },
        settings: { billing: { email: 'owner@pizza.test' } },
        tenant: {
          id: 'tenant-1',
          name: 'Tenant One',
          slug: 'tenant-one',
          owner: {
            id: 'owner-1',
            email: 'owner@pizza.test',
            role: 'BUSINESS_ADMIN',
            tenantId: 'tenant-1',
            isApproved: true,
            isActive: true,
            deletedAt: null,
          },
        },
      }),
      findActiveRestaurantSubscription: jest
        .fn()
        .mockResolvedValue(makeSubscription()),
      listPaidRestaurantOrders: jest.fn().mockResolvedValue([
        makePaidOrder({
          id: 'confirmed-paid-stripe',
          paymentMethod: PaymentMethod.STRIPE,
        }),
        makePaidOrder({
          id: 'confirmed-paid-card-on-delivery',
          paymentMethod: PaymentMethod.CARD_ON_DELIVERY,
          transactions: [],
        }),
      ]),
    };
    const service = new PackagePlansService(repository as never);
    const invoice = await service.getWeeklyPayoutInvoice(superAdmin, {
      restaurantId: 'restaurant-1',
      fromDate: '2026-06-04T00:00:00.000Z',
      toDate: '2026-06-11T00:00:00.000Z',
    });

    expect(invoice.data.lineItems.map((item) => item.orderId)).toEqual([
      'confirmed-paid-stripe',
      'confirmed-paid-card-on-delivery',
    ]);
    const snapshot = JSON.parse(
      JSON.stringify(invoice.data),
    ) as Prisma.JsonValue;
    expect(JSON.stringify(snapshot)).toContain('confirmed-paid-stripe');
    expect(JSON.stringify(snapshot)).toContain(
      'confirmed-paid-card-on-delivery',
    );

    const pdf = await service.generateStoredInvoicePdf(
      GeneratedInvoiceKind.WEEKLY_PAYOUT,
      snapshot,
    );
    const pdfText = pdf.toString('utf8');
    expect(pdfText).toContain('confirmed-paid-stripe');
    expect(pdfText).toContain('confirmed-paid-card-on-delivery');
  });

  it('repairs and enriches the finalized legacy American Corner payout only at render time', async () => {
    const snapshot = JSON.parse(
      JSON.stringify(legacyAmericanCornerPayoutSnapshot),
    ) as Prisma.JsonValue;
    const legacyLineItems = (
      snapshot as unknown as {
        lineItems: Array<{ orderId: string; paidAt: string | null }>;
      }
    ).lineItems;
    legacyLineItems[0].paidAt = null;
    const findPayoutInvoiceOrderTimestamps = jest.fn().mockResolvedValue([
      {
        id: legacyLineItems[0].orderId,
        paidAt: null,
        deliveredAt: new Date('2026-11-10T12:34:00.000Z'),
        orderTime: new Date('2026-11-10T12:00:00.000Z'),
        createdAt: new Date('2026-11-10T11:30:00.000Z'),
      },
    ]);
    const findPayoutInvoiceDisplayScope = jest.fn().mockResolvedValue({
      id: 'restaurant-american-corner',
      tenantId: 'tenant-american-corner',
      settings: null,
      users: [{ profile: { firstName: 'Mina', lastName: 'Owner' } }],
      branches: [
        {
          id: 'branch-american-corner',
          name: 'American Corner',
          isMain: true,
          settings: {
            address: {
              street: 'Katernberger Str.',
              shopNumber: '7-9',
              zipCode: '45327',
              city: 'Essen',
              country: 'Deutschland',
            },
          },
          manager: null,
          users: [],
          address: {
            referenceId: 'branch-american-corner',
            street: 'Katernberger Str.',
            area: '7-9',
            postalCode: '45327',
            city: 'Essen',
          },
        },
      ],
    });
    const repository = {
      findRestaurantPayoutScope: jest.fn().mockResolvedValue({
        id: 'restaurant-american-corner',
        settings: { timezone: 'Europe/Berlin' },
      }),
      findActiveRestaurantSubscription: jest.fn().mockResolvedValue(null),
      findFinalizedPayoutInvoice: jest.fn().mockResolvedValue({
        id: 'invoice-american-corner',
        invoiceNumber: legacyAmericanCornerPayoutSnapshot.invoiceNumber,
        snapshot,
      }),
      findPayoutInvoiceDisplayScope,
      findPayoutInvoiceOrderTimestamps,
    };
    const globalSettingsService = {
      getSettings: jest.fn().mockResolvedValue({
        data: {
          landingPageSettings: {
            legalProfile: {
              businessAddress: {
                street: 'DeliveryWay Platz',
                shopNumber: '1',
                postalCode: '10115',
                city: 'Berlin',
                country: 'Deutschland',
              },
            },
          },
        },
      }),
    };
    const invoiceRecordsService = { recordDownload: jest.fn() };
    const service = new PackagePlansService(
      repository as never,
      undefined,
      globalSettingsService as never,
      invoiceRecordsService as never,
    );

    const result = await service.downloadWeeklyPayoutInvoicePdf(superAdmin, {
      restaurantId: 'restaurant-american-corner',
      fromDate: '2026-11-08T23:00:00.000Z',
      toDate: '2026-11-15T23:00:00.000Z',
    });
    const pdfText = result.content.toString('utf8');

    expect(pdfText.match(/154\.21/g)).toHaveLength(2);
    expect(pdfText).not.toContain('(163.19)');
    expect(pdfText).toContain('Katernberger Str. 7-9, 45327 Essen');
    expect(pdfText).not.toContain(
      'Katernberger Str., Essen, 45327, Deutschland',
    );
    expect(pdfText).toContain('Mina Owner');
    expect(pdfText).toContain('DeliveryWay Platz 1, 10115 Berlin, Deutschland');
    expect(pdfText).toContain('10.11.2026, 13:34');
    expect(pdfText).toContain('BT /F1 8.5 Tf 48 766 Td');
    for (const requiredText of [
      'Commission This Payout',
      'Commission Month Total',
      'Commission Cap Left',
      'Service Fee - tax included',
      'Total Successful Order Amount:',
      'Restaurant-paid Transaction Fees - tax included:',
    ]) {
      expect(pdfText).toContain(requiredText);
    }
    for (const truncatedText of [
      'Commission This...',
      'Commission Month...',
      'Commission Cap...',
      'Monthly Fee D...',
      'Monthly Fee O...',
      'Total Successful Order A...',
      'Restaurant-paid Transact...',
    ]) {
      expect(pdfText).not.toContain(truncatedText);
    }
    const rectangles = [
      ...pdfText.matchAll(/0\.5 w ([\d.]+) [\d.]+ ([\d.]+) 18 re B/g),
    ];
    expect(rectangles.length).toBeGreaterThan(0);
    for (const rectangle of rectangles) {
      expect(Number(rectangle[1]) + Number(rectangle[2])).toBeLessThanOrEqual(
        547.01,
      );
    }
    expect(findPayoutInvoiceDisplayScope).toHaveBeenCalledTimes(1);
    expect(findPayoutInvoiceDisplayScope).toHaveBeenCalledWith(
      'restaurant-american-corner',
      'tenant-american-corner',
      ['branch-american-corner'],
    );
    expect(findPayoutInvoiceOrderTimestamps).toHaveBeenCalledWith(
      'restaurant-american-corner',
      'tenant-american-corner',
      legacyLineItems.map((item) => item.orderId),
    );
    expect(invoiceRecordsService.recordDownload).toHaveBeenCalledWith(
      'invoice-american-corner',
      'admin-1',
    );
    expect(
      (snapshot as unknown as { totals: { restaurantPayoutAmount: number } })
        .totals.restaurantPayoutAmount,
    ).toBe(163.19);
  });

  it('invoices monthly plans monthly for every payout cadence', async () => {
    const cycles = [
      PackagePayoutCycle.DAILY,
      PackagePayoutCycle.WEEKLY,
      PackagePayoutCycle.BIWEEKLY,
      PackagePayoutCycle.MONTHLY,
    ];
    const subscriptions = cycles.map((payoutCycle, index) =>
      makeSubscription({
        id: 'subscription-' + String(index + 1).padStart(8, '0'),
        nextBillingAt: new Date('2026-07-01T00:00:00.000Z'),
        payoutCycleOverride: payoutCycle,
        planSnapshot: {
          ...makeSubscription().planSnapshot,
          billingInterval: BillingInterval.MONTHLY,
          payoutCycle,
        },
        packagePlan: makePlan({
          billingInterval: BillingInterval.MONTHLY,
          payoutCycle,
        }),
      }),
    );
    const repository = {
      listDueSubscriptions: jest.fn().mockResolvedValue(subscriptions),
      findSubscriptionById: jest.fn((id: string) =>
        Promise.resolve(subscriptions.find((item) => item.id === id)),
      ),
      listPaidRestaurantOrders: jest.fn().mockResolvedValue([]),
      settleSubscriptionInvoiceFromWallet: jest.fn().mockResolvedValue({
        appliedAmount: new Prisma.Decimal(0),
        balanceAfter: new Prisma.Decimal(0),
        walletAccountId: 'restaurant-wallet-1',
        walletTransactionId: null,
      }),
      updateSubscription: jest
        .fn()
        .mockImplementation((id: string) =>
          Promise.resolve(subscriptions.find((item) => item.id === id)),
        ),
    };
    const service = new PackagePlansService(
      repository as never,
      { sendEmail: jest.fn().mockResolvedValue(undefined) } as never,
      undefined,
      {
        hasEmailed: jest.fn().mockResolvedValue(false),
        persist: jest.fn().mockResolvedValue({ id: 'invoice-record' }),
      } as never,
    );

    await service.emailDueSubscriptionInvoices(
      new Date('2026-07-01T02:00:00.000Z'),
    );

    for (const subscription of subscriptions) {
      expect(repository.updateSubscription).toHaveBeenCalledWith(
        subscription.id,
        { nextBillingAt: new Date('2026-08-01T00:00:00.000Z') },
      );
    }
  });

  it('auto-emails due subscription invoices once and advances next billing date', async () => {
    const subscription = makeSubscription({
      nextBillingAt: new Date('2026-07-01T00:00:00.000Z'),
    });
    const repository = {
      listDueSubscriptions: jest.fn().mockResolvedValue([subscription]),
      findSubscriptionById: jest.fn().mockResolvedValue(subscription),
      listPaidRestaurantOrders: jest.fn().mockResolvedValue([]),
      settleSubscriptionInvoiceFromWallet: jest.fn().mockResolvedValue({
        appliedAmount: new Prisma.Decimal(0),
        balanceAfter: new Prisma.Decimal(0),
        walletAccountId: 'restaurant-wallet-1',
        walletTransactionId: null,
      }),
      updateSubscription: jest.fn().mockResolvedValue(subscription),
    };
    const mailerService = { sendEmail: jest.fn().mockResolvedValue(undefined) };
    const invoiceRecordsService = {
      hasEmailed: jest.fn().mockResolvedValue(false),
      persist: jest.fn().mockResolvedValue({ id: 'invoice-record-1' }),
    };
    const service = new PackagePlansService(
      repository as never,
      mailerService as never,
      undefined,
      invoiceRecordsService as never,
    );

    const result = await service.emailDueSubscriptionInvoices(
      new Date('2026-07-01T02:00:00.000Z'),
    );

    expect(result).toEqual({ sent: 1, skipped: 0 });
    expect(mailerService.sendEmail).toHaveBeenCalledWith(
      'owner@pizza.test',
      'DeliveryWay invoice SUB-INV-12345678-20260701',
      expect.any(String),
      expect.any(Object),
    );
    expect(invoiceRecordsService.hasEmailed).toHaveBeenCalledWith(
      GeneratedInvoiceKind.SUBSCRIPTION,
      'subscription-12345678:2026-06-01T00:00:00.000Z:2026-07-01T00:00:00.000Z',
    );
    expect(repository.updateSubscription).toHaveBeenCalledWith(
      'subscription-12345678',
      { nextBillingAt: new Date('2026-08-01T00:00:00.000Z') },
    );
  });

  it('expires a subscription after generating its final period invoice', async () => {
    const subscription = makeSubscription({
      endsAt: new Date('2026-07-01T00:00:00.000Z'),
      nextBillingAt: new Date('2026-07-01T00:00:00.000Z'),
    });
    const repository = {
      listDueSubscriptions: jest.fn().mockResolvedValue([subscription]),
      findSubscriptionById: jest.fn().mockResolvedValue(subscription),
      listPaidRestaurantOrders: jest.fn().mockResolvedValue([]),
      settleSubscriptionInvoiceFromWallet: jest.fn().mockResolvedValue({
        appliedAmount: new Prisma.Decimal(0),
        balanceAfter: new Prisma.Decimal(0),
        walletAccountId: 'restaurant-wallet-1',
        walletTransactionId: null,
      }),
      updateSubscription: jest.fn().mockResolvedValue(subscription),
    };
    const mailerService = { sendEmail: jest.fn().mockResolvedValue(undefined) };
    const invoiceRecordsService = {
      hasEmailed: jest.fn().mockResolvedValue(false),
      persist: jest.fn().mockResolvedValue({ id: 'invoice-record-1' }),
    };
    const service = new PackagePlansService(
      repository as never,
      mailerService as never,
      undefined,
      invoiceRecordsService as never,
    );

    await service.emailDueSubscriptionInvoices(
      new Date('2026-07-01T02:00:00.000Z'),
    );

    expect(repository.updateSubscription).toHaveBeenCalledWith(
      'subscription-12345678',
      {
        nextBillingAt: null,
        status: SubscriptionStatus.EXPIRED,
      },
    );
  });

  it('recovers an emailed invoice without debiting or emailing it again', async () => {
    const subscription = makeSubscription({
      nextBillingAt: new Date('2026-07-01T00:00:00.000Z'),
    });
    const repository = {
      listDueSubscriptions: jest.fn().mockResolvedValue([subscription]),
      findSubscriptionById: jest.fn().mockResolvedValue(subscription),
      listPaidRestaurantOrders: jest.fn().mockResolvedValue([]),
      settleSubscriptionInvoiceFromWallet: jest.fn(),
      updateSubscription: jest.fn().mockResolvedValue(subscription),
    };
    const mailerService = { sendEmail: jest.fn() };
    const invoiceRecordsService = {
      hasEmailed: jest.fn().mockResolvedValue(true),
      persist: jest.fn(),
    };
    const service = new PackagePlansService(
      repository as never,
      mailerService as never,
      undefined,
      invoiceRecordsService as never,
    );

    const result = await service.emailDueSubscriptionInvoices(
      new Date('2026-07-01T02:00:00.000Z'),
    );

    expect(result).toEqual({ sent: 0, skipped: 1 });
    expect(
      repository.settleSubscriptionInvoiceFromWallet,
    ).not.toHaveBeenCalled();
    expect(mailerService.sendEmail).not.toHaveBeenCalled();
    expect(invoiceRecordsService.persist).not.toHaveBeenCalled();
    expect(repository.updateSubscription).toHaveBeenCalledWith(
      'subscription-12345678',
      { nextBillingAt: new Date('2026-08-01T00:00:00.000Z') },
    );
  });

  it('settles a due subscription fully from the restaurant wallet', async () => {
    const subscription = makeSubscription();
    const repository = {
      listDueSubscriptions: jest.fn().mockResolvedValue([subscription]),
      findSubscriptionById: jest.fn().mockResolvedValue(subscription),
      listPaidRestaurantOrders: jest.fn().mockResolvedValue([]),
      settleSubscriptionInvoiceFromWallet: jest.fn().mockResolvedValue({
        appliedAmount: new Prisma.Decimal(5750),
        balanceAfter: new Prisma.Decimal(1250),
        walletAccountId: 'restaurant-wallet-1',
        walletTransactionId: 'restaurant-wallet-tx-1',
      }),
      updateSubscription: jest.fn().mockResolvedValue(subscription),
      markOneTimeDeductionsApplied: jest.fn().mockResolvedValue({ count: 0 }),
    };
    const mailerService = { sendEmail: jest.fn().mockResolvedValue(undefined) };
    const invoiceRecordsService = {
      hasEmailed: jest.fn().mockResolvedValue(false),
      persist: jest.fn().mockResolvedValue({ id: 'invoice-record-1' }),
    };
    const service = new PackagePlansService(
      repository as never,
      mailerService as never,
      undefined,
      invoiceRecordsService as never,
    );

    const result = await service.emailDueSubscriptionInvoices(
      new Date('2026-07-01T02:00:00.000Z'),
    );

    expect(result).toEqual({ sent: 0, skipped: 0 });
    expect(repository.settleSubscriptionInvoiceFromWallet).toHaveBeenCalledWith(
      expect.objectContaining({
        settlementKey:
          'subscription-12345678:2026-06-01T00:00:00.000Z:2026-07-01T00:00:00.000Z',
        amountDue: new Prisma.Decimal(5750),
      }),
    );
    expect(mailerService.sendEmail).not.toHaveBeenCalled();
    expect(invoiceRecordsService.persist).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: GeneratedInvoiceKind.SUBSCRIPTION,
        totalAmount: 0,
      }),
    );
    expect(repository.updateSubscription).toHaveBeenCalledWith(
      'subscription-12345678',
      {
        nextBillingAt: new Date('2026-08-01T00:00:00.000Z'),
        paymentStatus: PaymentStatus.PAID,
      },
    );
  });

  it('applies a partial wallet settlement and emails only the remainder', async () => {
    const subscription = makeSubscription();
    const repository = {
      listDueSubscriptions: jest.fn().mockResolvedValue([subscription]),
      findSubscriptionById: jest.fn().mockResolvedValue(subscription),
      listPaidRestaurantOrders: jest.fn().mockResolvedValue([]),
      settleSubscriptionInvoiceFromWallet: jest.fn().mockResolvedValue({
        appliedAmount: new Prisma.Decimal(2000),
        balanceAfter: new Prisma.Decimal(0),
        walletAccountId: 'restaurant-wallet-1',
        walletTransactionId: 'restaurant-wallet-tx-1',
      }),
      updateSubscription: jest.fn().mockResolvedValue(subscription),
      markOneTimeDeductionsApplied: jest.fn().mockResolvedValue({ count: 0 }),
    };
    const mailerService = { sendEmail: jest.fn().mockResolvedValue(undefined) };
    const invoiceRecordsService = {
      hasEmailed: jest.fn().mockResolvedValue(false),
      persist: jest.fn().mockResolvedValue({ id: 'invoice-record-1' }),
    };
    const service = new PackagePlansService(
      repository as never,
      mailerService as never,
      undefined,
      invoiceRecordsService as never,
    );

    const result = await service.emailDueSubscriptionInvoices(
      new Date('2026-07-01T02:00:00.000Z'),
    );

    expect(result).toEqual({ sent: 1, skipped: 0 });
    expect(mailerService.sendEmail).toHaveBeenCalledWith(
      'owner@pizza.test',
      expect.any(String),
      expect.stringContaining('Invoice Amount Due: 3750.00 PKR'),
      expect.any(Object),
    );
    expect(invoiceRecordsService.persist).toHaveBeenCalledWith(
      expect.objectContaining({
        totalAmount: 3750,
      }),
    );
  });

  it('applies recurring and one-time subscription deductions on invoices', async () => {
    const repository = {
      findSubscriptionById: jest.fn().mockResolvedValue(makeSubscription()),
      listPaidRestaurantOrders: jest.fn().mockResolvedValue([]),
      listApplicableDeductions: jest.fn().mockResolvedValue([
        {
          id: 'deduction-recurring-1',
          title: 'Marketing credit',
          description: null,
          type: SubscriptionDeductionType.RECURRING,
          status: SubscriptionDeductionStatus.ACTIVE,
          amount: new Prisma.Decimal(300),
          currency: 'PKR',
        },
        {
          id: 'deduction-one-time-1',
          title: 'Service outage credit',
          description: null,
          type: SubscriptionDeductionType.ONE_TIME,
          status: SubscriptionDeductionStatus.ACTIVE,
          amount: new Prisma.Decimal(200),
          currency: 'PKR',
        },
      ]),
    };
    const service = new PackagePlansService(repository as never);

    const result = await service.getSubscriptionInvoice(
      superAdmin,
      'subscription-12345678',
    );

    expect(result.data.deductions).toHaveLength(2);
    expect(result.data.totals).toMatchObject({
      deductionAmount: 500,
      subtotal: 4500,
      vatAmount: 675,
      totalFeesAmount: 5175,
    });
  });

  it('adds module fees and custom charges while keeping credits separate on subscription invoices', async () => {
    const repository = {
      findSubscriptionById: jest.fn().mockResolvedValue(makeSubscription()),
      listPaidRestaurantOrders: jest.fn().mockResolvedValue([]),
      listApplicableDeductions: jest.fn().mockResolvedValue([
        {
          id: 'pos-module-fee-1',
          title: 'POS Module',
          description: null,
          type: SubscriptionDeductionType.RECURRING,
          status: SubscriptionDeductionStatus.ACTIVE,
          direction: SubscriptionAdjustmentDirection.CHARGE,
          source: SubscriptionAdjustmentSource.MODULE,
          moduleCode: 'POS',
          amount: new Prisma.Decimal(600),
          currency: 'PKR',
        },
        {
          id: 'custom-charge-1',
          title: 'Hardware setup',
          description: null,
          type: SubscriptionDeductionType.ONE_TIME,
          status: SubscriptionDeductionStatus.ACTIVE,
          direction: SubscriptionAdjustmentDirection.CHARGE,
          source: SubscriptionAdjustmentSource.CUSTOM,
          moduleCode: null,
          amount: new Prisma.Decimal(100),
          currency: 'PKR',
        },
        {
          id: 'credit-1',
          title: 'Service credit',
          description: null,
          type: SubscriptionDeductionType.ONE_TIME,
          status: SubscriptionDeductionStatus.ACTIVE,
          direction: SubscriptionAdjustmentDirection.CREDIT,
          source: SubscriptionAdjustmentSource.CUSTOM,
          moduleCode: null,
          amount: new Prisma.Decimal(200),
          currency: 'PKR',
        },
      ]),
    };
    const service = new PackagePlansService(repository as never);

    const result = await service.getSubscriptionInvoice(
      superAdmin,
      'subscription-12345678',
    );

    expect(result.data.additionalCharges).toHaveLength(2);
    expect(result.data.deductions).toHaveLength(1);
    expect(
      result.data.lineItems.some((item) => item.description.includes('POS')),
    ).toBe(true);
    expect(
      result.data.lineItems.some((item) =>
        item.description.includes('Hardware setup'),
      ),
    ).toBe(true);
    expect(
      result.data.lineItems.some((item) =>
        item.description.includes('Service credit'),
      ),
    ).toBe(true);
    expect(result.data.totals).toMatchObject({
      additionalChargeAmount: 700,
      deductionAmount: 200,
      subtotal: 5500,
      vatAmount: 825,
      totalFeesAmount: 6325,
    });
  });

  it('rejects module fee adjustments without charge direction and module code', async () => {
    const repository = {
      findTenantById: jest.fn().mockResolvedValue({ id: 'tenant-1' }),
      findRestaurantById: jest.fn().mockResolvedValue({ id: 'restaurant-1' }),
    };
    const service = new PackagePlansService(repository as never);

    await expect(
      service.createDeduction(superAdmin, {
        tenantId: 'tenant-1',
        restaurantId: 'restaurant-1',
        type: SubscriptionDeductionType.RECURRING,
        direction: SubscriptionAdjustmentDirection.CREDIT,
        source: SubscriptionAdjustmentSource.MODULE,
        title: 'POS Module',
        amount: 600,
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('exports monthly invoice records as DATEV placeholder CSV', async () => {
    const repository = {
      listMonthlyGeneratedInvoices: jest.fn().mockResolvedValue([
        {
          invoiceNumber: 'CRN-12345678-20260701',
          kind: 'SUBSCRIPTION',
          restaurantId: 'restaurant-1',
          subscriptionId: 'subscription-12345678',
          orderId: null,
          currency: 'PKR',
          totalAmount: new Prisma.Decimal(0),
          createdAt: new Date('2026-07-01T00:00:00.000Z'),
          snapshot: {
            documentType: 'CREDIT_NOTE',
            restaurant: { name: 'Pizza House' },
          },
        },
      ]),
    };
    const service = new PackagePlansService(repository as never);

    const result = await service.exportMonthlyInvoicesDatevCsv(superAdmin, {
      year: 2026,
      month: 7,
    });
    const csv = result.content.toString('utf8');

    expect(result.fileName).toBe('datev-invoices-2026-07.csv');
    expect(csv).toContain('TODO_REVENUE_ACCOUNT');
    expect(csv).toContain('CRN-12345678-20260701');
    expect(csv).toContain('CREDIT_NOTE');
    expect(csv).toContain('DATEV account numbers are placeholders');
  });

  it('auto-emails weekly payout invoices once for the last completed payout period', async () => {
    const subscription = makeSubscription({
      planSnapshot: {
        ...makeSubscription().planSnapshot,
        planPrice: 0,
      },
    });
    const repository = {
      listActiveRestaurantSubscriptionsForPayouts: jest
        .fn()
        .mockResolvedValue([subscription]),
      findRestaurantPayoutScope: jest.fn().mockResolvedValue({
        id: 'restaurant-1',
        tenantId: 'tenant-1',
        name: 'Pizza House',
        slug: 'pizza-house',
        supportContact: { email: 'support@pizza.test' },
        settings: { billing: { email: 'owner@pizza.test' } },
        tenant: {
          id: 'tenant-1',
          name: 'Tenant One',
          slug: 'tenant-one',
          owner: {
            id: 'owner-1',
            email: 'owner@pizza.test',
            role: 'BUSINESS_ADMIN',
            tenantId: 'tenant-1',
            isApproved: true,
            isActive: true,
            deletedAt: null,
          },
        },
      }),
      findActiveRestaurantSubscription: jest
        .fn()
        .mockResolvedValue(subscription),
      listPaidRestaurantOrders: jest.fn().mockResolvedValue([makePaidOrder()]),
      finalizePayoutInvoice,
    };
    const mailerService = { sendEmail: jest.fn().mockResolvedValue(undefined) };
    const invoiceRecordsService = {
      hasRecord: jest
        .fn()
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(true),
      hasEmailed: jest.fn().mockResolvedValue(false),
      persist: jest.fn().mockResolvedValue({ id: 'invoice-record-1' }),
    };
    const service = new PackagePlansService(
      repository as never,
      mailerService as never,
      undefined,
      invoiceRecordsService as never,
    );

    const result = await service.emailDuePayoutInvoices(
      new Date('2026-07-08T10:00:00.000Z'),
    );

    expect(result).toEqual({ sent: 1, skipped: 0 });
    expect(repository.listPaidRestaurantOrders).toHaveBeenCalledWith(
      'restaurant-1',
      new Date('2026-06-28T22:00:00.000Z'),
      new Date('2026-07-05T22:00:00.000Z'),
      true,
    );
    expect(invoiceRecordsService.hasRecord).toHaveBeenCalledWith(
      'WEEKLY_PAYOUT',
      'payout:regular:restaurant-1:2026-06-28T22:00:00.000Z:2026-07-05T22:00:00.000Z',
    );
    expect(mailerService.sendEmail).toHaveBeenCalledWith(
      'owner@pizza.test',
      expect.stringContaining('payout invoice'),
      expect.any(String),
      expect.any(Object),
    );

    await expect(
      service.emailDuePayoutInvoices(new Date('2026-07-10T10:00:00.000Z')),
    ).resolves.toEqual({ sent: 0, skipped: 1 });
    expect(invoiceRecordsService.hasRecord).toHaveBeenLastCalledWith(
      'WEEKLY_PAYOUT',
      'payout:regular:restaurant-1:2026-06-28T22:00:00.000Z:2026-07-05T22:00:00.000Z',
    );
    expect(mailerService.sendEmail).toHaveBeenCalledTimes(1);
  });

  it('keeps the configured weekday after a manual payout immediately before the run', async () => {
    const subscription = makeCommissionOnlySubscription();
    const acquireRestaurantPayoutSchedule = jest
      .fn()
      .mockResolvedValueOnce({
        lastFinalizedAt: new Date('2026-07-06T22:00:00.000Z'),
        eligibleFromAt: new Date('2026-07-13T21:59:00.000Z'),
      })
      .mockResolvedValueOnce({
        lastFinalizedAt: new Date('2026-07-06T22:00:00.000Z'),
        eligibleFromAt: new Date('2026-07-13T21:59:00.000Z'),
      });
    const finalizedScheduleInputs: Array<{
      restaurantId: string;
      lockToken: string;
      finalizedAt: Date;
    }> = [];
    const repository = {
      listActiveRestaurantSubscriptionsForPayouts: jest
        .fn()
        .mockResolvedValue([subscription]),
      findRestaurantPayoutScope: jest.fn().mockResolvedValue({
        id: 'restaurant-1',
        tenantId: 'tenant-1',
        name: 'Pizza House',
        slug: 'pizza-house',
        supportContact: { email: 'support@pizza.test' },
        settings: {
          timezone: 'Europe/Berlin',
          billing: { email: 'owner@pizza.test' },
        },
        tenant: {
          id: 'tenant-1',
          name: 'Tenant One',
          slug: 'tenant-one',
          owner: {
            id: 'owner-1',
            email: 'owner@pizza.test',
            role: 'BUSINESS_ADMIN',
            tenantId: 'tenant-1',
            isApproved: true,
            isActive: true,
            deletedAt: null,
          },
        },
      }),
      findActiveRestaurantSubscription: jest
        .fn()
        .mockResolvedValue(subscription),
      listPaidRestaurantOrders: jest.fn().mockResolvedValue([makePaidOrder()]),
      acquireRestaurantPayoutSchedule,
      releaseRestaurantPayoutSchedule: jest
        .fn()
        .mockResolvedValue({ count: 1 }),
      finalizePayoutInvoice: jest.fn(
        (input: {
          restaurantId: string;
          lockToken: string;
          finalizedAt: Date;
          invoiceNumber: string;
          snapshot: unknown;
        }) => {
          finalizedScheduleInputs.push(input);
          return finalizePayoutInvoice(input);
        },
      ),
      finalizeRestaurantPayoutSchedule: jest.fn(
        (input: {
          restaurantId: string;
          lockToken: string;
          finalizedAt: Date;
        }) => {
          finalizedScheduleInputs.push(input);
          return Promise.resolve({ count: 1 });
        },
      ),
    };
    const mailerService = { sendEmail: jest.fn().mockResolvedValue(undefined) };
    const invoiceRecordsService = {
      hasRecord: jest.fn().mockResolvedValue(false),
      persist: jest.fn().mockResolvedValue({ id: 'invoice-record-1' }),
    };
    const service = new PackagePlansService(
      repository as never,
      mailerService as never,
      undefined,
      invoiceRecordsService as never,
    );

    await expect(
      service.emailDuePayoutInvoices(new Date('2026-07-11T10:00:00.000Z')),
    ).resolves.toEqual({ sent: 0, skipped: 1 });
    expect(repository.listPaidRestaurantOrders).not.toHaveBeenCalled();

    await expect(
      service.emailDuePayoutInvoices(new Date('2026-07-13T22:00:00.000Z')),
    ).resolves.toEqual({ sent: 1, skipped: 0 });
    expect(repository.listPaidRestaurantOrders).toHaveBeenCalledWith(
      'restaurant-1',
      new Date('2026-07-13T21:59:00.000Z'),
      new Date('2026-07-13T22:00:00.000Z'),
      true,
    );
    expect(finalizedScheduleInputs).toHaveLength(1);
    expect(finalizedScheduleInputs[0]?.restaurantId).toBe('restaurant-1');
    expect(typeof finalizedScheduleInputs[0]?.lockToken).toBe('string');
    expect(finalizedScheduleInputs[0]?.finalizedAt).toEqual(
      new Date('2026-07-13T22:00:00.000Z'),
    );
  });

  it('skips a concurrent scheduler run when the restaurant lock is held', async () => {
    const repository = {
      listActiveRestaurantSubscriptionsForPayouts: jest
        .fn()
        .mockResolvedValue([makeCommissionOnlySubscription()]),
      findRestaurantPayoutScope: jest.fn().mockResolvedValue({
        id: 'restaurant-1',
        settings: {},
      }),
      acquireRestaurantPayoutSchedule: jest.fn().mockResolvedValue(null),
    };
    const service = new PackagePlansService(
      repository as never,
      {} as never,
      undefined,
      { hasRecord: jest.fn(), persist: jest.fn() } as never,
    );

    await expect(
      service.emailDuePayoutInvoices(new Date('2026-07-12T10:00:00.000Z')),
    ).resolves.toEqual({ sent: 0, skipped: 1 });
  });

  it('uses restaurant subscription payout cycle override for automated payout periods', async () => {
    const subscription = makeSubscription({
      payoutCycleOverride: PackagePayoutCycle.MONTHLY,
      planSnapshot: {
        ...makeSubscription().planSnapshot,
        payoutCycle: PackagePayoutCycle.WEEKLY,
      },
    });
    const repository = {
      listActiveRestaurantSubscriptionsForPayouts: jest
        .fn()
        .mockResolvedValue([subscription]),
      findRestaurantPayoutScope: jest.fn().mockResolvedValue({
        id: 'restaurant-1',
        tenantId: 'tenant-1',
        name: 'Pizza House',
        slug: 'pizza-house',
        supportContact: { email: 'support@pizza.test' },
        settings: { billing: { email: 'owner@pizza.test' } },
        tenant: {
          id: 'tenant-1',
          name: 'Tenant One',
          slug: 'tenant-one',
          owner: {
            id: 'owner-1',
            email: 'owner@pizza.test',
            role: 'BUSINESS_ADMIN',
            tenantId: 'tenant-1',
            isApproved: true,
            isActive: true,
            deletedAt: null,
          },
        },
      }),
      findActiveRestaurantSubscription: jest
        .fn()
        .mockResolvedValue(subscription),
      listPaidRestaurantOrders: jest.fn().mockResolvedValue([makePaidOrder()]),
      finalizePayoutInvoice,
    };
    const mailerService = { sendEmail: jest.fn().mockResolvedValue(undefined) };
    const invoiceRecordsService = {
      hasRecord: jest.fn().mockResolvedValue(false),
      hasEmailed: jest.fn().mockResolvedValue(false),
      persist: jest.fn().mockResolvedValue({ id: 'invoice-record-1' }),
    };
    const service = new PackagePlansService(
      repository as never,
      mailerService as never,
      undefined,
      invoiceRecordsService as never,
    );

    await service.emailDuePayoutInvoices(new Date('2026-07-08T10:00:00.000Z'));

    expect(repository.listPaidRestaurantOrders).toHaveBeenCalledWith(
      'restaurant-1',
      new Date('2026-05-31T22:00:00.000Z'),
      new Date('2026-06-30T22:00:00.000Z'),
      true,
    );
  });

  it('excludes amounts already paid by an early special payout from the next scheduled payout', async () => {
    const subscription = makeSubscription({
      planSnapshot: {
        ...makeSubscription().planSnapshot,
        planPrice: 0,
      },
    });
    const repository = {
      listActiveRestaurantSubscriptionsForPayouts: jest
        .fn()
        .mockResolvedValue([subscription]),
      findRestaurantPayoutScope: jest.fn().mockResolvedValue({
        id: 'restaurant-1',
        tenantId: 'tenant-1',
        name: 'Pizza House',
        slug: 'pizza-house',
        supportContact: { email: 'support@pizza.test' },
        settings: { billing: { email: 'owner@pizza.test' } },
        tenant: {
          id: 'tenant-1',
          name: 'Tenant One',
          slug: 'tenant-one',
          owner: {
            id: 'owner-1',
            email: 'owner@pizza.test',
            role: 'BUSINESS_ADMIN',
            tenantId: 'tenant-1',
            isApproved: true,
            isActive: true,
            deletedAt: null,
          },
        },
      }),
      findActiveRestaurantSubscription: jest
        .fn()
        .mockResolvedValue(subscription),
      listPaidRestaurantOrders: jest.fn().mockResolvedValue([
        makePaidOrder({
          id: 'order-early',
          totalAmount: new Prisma.Decimal(1000),
        }),
        makePaidOrder({
          id: 'order-new',
          totalAmount: new Prisma.Decimal(2000),
        }),
      ]),
      listRestaurantSpecialPayoutInvoices: jest.fn().mockResolvedValue([
        {
          id: 'invoice-special-1',
          sourceKey: 'restaurant-1:special:payout-request-1',
          snapshot: {
            lineItems: [
              { orderId: 'order-early', restaurantPayoutAmount: 950 },
            ],
          },
        },
      ]),
      finalizePayoutInvoice,
    };
    const mailerService = { sendEmail: jest.fn().mockResolvedValue(undefined) };
    const invoiceRecordsService = {
      hasRecord: jest.fn().mockResolvedValue(false),
      persist: jest.fn(),
    };
    const service = new PackagePlansService(
      repository as never,
      mailerService as never,
      undefined,
      invoiceRecordsService as never,
    );

    await service.emailDuePayoutInvoices(new Date('2026-07-08T10:00:00.000Z'));

    const persistedInvoice = finalizePayoutInvoice.mock.calls.at(-1)?.[0]
      .snapshot as {
      lineItems: Array<{ orderId: string }>;
    };
    expect(persistedInvoice.lineItems.map((item) => item.orderId)).toEqual([
      'order-early',
      'order-new',
    ]);
  });

  it('persists a finalized zero-value invoice when refunded orders had activity', async () => {
    const subscription = makeSubscription({
      planSnapshot: {
        ...makeSubscription().planSnapshot,
        planPrice: 0,
        commissionPercentage: 0,
        payoutCycle: PackagePayoutCycle.WEEKLY,
      },
    });
    const refundedOrder = makePaidOrder({
      totalAmount: new Prisma.Decimal(100),
      transactions: [
        {
          ...makePaidOrder().transactions[0],
          amount: new Prisma.Decimal(100),
        },
        {
          ...makePaidOrder().transactions[0],
          id: 'refund-1',
          type: PaymentTransactionType.REFUND,
          status: PaymentStatus.REFUNDED,
          amount: new Prisma.Decimal(100),
        },
      ],
    });
    const finalizeRefundedPayoutInvoice = jest.fn(
      (input: { invoiceNumber: string; snapshot: unknown }) =>
        Promise.resolve({
          invoice: {
            id: 'refunded-invoice-record',
            invoiceNumber: input.invoiceNumber,
            status: 'SENT',
            createdAt: new Date('2026-07-13T22:00:00.000Z'),
            snapshot: input.snapshot,
          },
          outbox: null,
          created: true,
        }),
    );
    const repository = {
      listActiveRestaurantSubscriptionsForPayouts: jest
        .fn()
        .mockResolvedValue([subscription]),
      findRestaurantPayoutScope: jest.fn().mockResolvedValue({
        id: 'restaurant-1',
        tenantId: 'tenant-1',
        name: 'Pizza House',
        slug: 'pizza-house',
        supportContact: { email: 'support@pizza.test' },
        settings: {
          timezone: 'Europe/Berlin',
          billing: { email: 'billing@pizza.test' },
        },
        tenant: { id: 'tenant-1', name: 'Tenant One', slug: 'tenant-one' },
      }),
      findActiveRestaurantSubscription: jest
        .fn()
        .mockResolvedValue(subscription),
      listPaidRestaurantOrders: jest.fn().mockResolvedValue([refundedOrder]),
      acquireRestaurantPayoutSchedule: jest.fn().mockResolvedValue({
        lastFinalizedAt: new Date('2026-07-06T22:00:00.000Z'),
        eligibleFromAt: new Date('2026-07-06T22:00:00.000Z'),
      }),
      finalizeRestaurantPayoutSchedule: jest
        .fn()
        .mockResolvedValue({ count: 1 }),
      releaseRestaurantPayoutSchedule: jest
        .fn()
        .mockResolvedValue({ count: 1 }),
      finalizePayoutInvoice: finalizeRefundedPayoutInvoice,
    };
    const persist = jest.fn();
    const service = new PackagePlansService(
      repository as never,
      { sendEmail: jest.fn() } as never,
      undefined,
      { hasRecord: jest.fn(), persist } as never,
    );

    await service.emailDuePayoutInvoices(new Date('2026-07-13T22:00:00.000Z'));

    type PersistedPayout = {
      totalAmount: number;
      snapshot: {
        lineItems: Array<{ orderId: string }>;
        totals: { restaurantPayoutAmount: number };
      };
    };
    const persistCalls = finalizeRefundedPayoutInvoice.mock
      .calls as unknown as Array<[PersistedPayout]>;
    const persisted = persistCalls[0][0];
    expect(Number(persisted.totalAmount)).toBe(0);
    expect(persisted.snapshot.lineItems.map((line) => line.orderId)).toEqual([
      refundedOrder.id,
    ]);
    expect(persisted.snapshot.totals.restaurantPayoutAmount).toBe(0);
  });

  it('skips a truly empty automatic payout and advances only the scheduled boundary', async () => {
    const subscription = makeSubscription({
      planSnapshot: {
        ...makeSubscription().planSnapshot,
        planPrice: 0,
        payoutCycle: PackagePayoutCycle.WEEKLY,
      },
    });
    const finalizeRestaurantPayoutSchedule = jest
      .fn()
      .mockResolvedValue({ count: 1 });
    const repository = {
      listActiveRestaurantSubscriptionsForPayouts: jest
        .fn()
        .mockResolvedValue([subscription]),
      findRestaurantPayoutScope: jest.fn().mockResolvedValue({
        id: 'restaurant-1',
        tenantId: 'tenant-1',
        name: 'Pizza House',
        slug: 'pizza-house',
        supportContact: { email: 'support@pizza.test' },
        settings: {
          timezone: 'Europe/Berlin',
          billing: { email: 'billing@pizza.test' },
        },
        tenant: { id: 'tenant-1', name: 'Tenant One', slug: 'tenant-one' },
      }),
      findActiveRestaurantSubscription: jest
        .fn()
        .mockResolvedValue(subscription),
      listPaidRestaurantOrders: jest.fn().mockResolvedValue([]),
      acquireRestaurantPayoutSchedule: jest.fn().mockResolvedValue({
        lastFinalizedAt: new Date('2026-07-06T22:00:00.000Z'),
        eligibleFromAt: new Date('2026-07-13T21:59:00.000Z'),
      }),
      finalizeRestaurantPayoutSchedule,
      releaseRestaurantPayoutSchedule: jest
        .fn()
        .mockResolvedValue({ count: 1 }),
    };
    const persist = jest.fn();
    const service = new PackagePlansService(
      repository as never,
      { sendEmail: jest.fn() } as never,
      undefined,
      { hasRecord: jest.fn(), persist } as never,
    );

    await expect(
      service.emailDuePayoutInvoices(new Date('2026-07-13T22:00:00.000Z')),
    ).resolves.toEqual({ sent: 0, skipped: 1 });
    expect(persist).not.toHaveBeenCalled();
    expect(finalizeRestaurantPayoutSchedule).toHaveBeenCalledWith(
      expect.objectContaining({
        restaurantId: 'restaurant-1',
        finalizedAt: new Date('2026-07-13T22:00:00.000Z'),
      }),
    );
  });

  it('returns a finalized payout snapshot without rebuilding changed orders', async () => {
    const listPaidRestaurantOrders = jest.fn();
    const snapshot = {
      invoiceNumber: 'PAYOUT-STORED',
      restaurant: {
        id: 'restaurant-1',
        name: 'Original Restaurant',
        timezone: 'Europe/Berlin',
        slug: 'original',
        billingEmail: 'original@example.test',
        address: null,
        taxNumber: null,
      },
      tenant: {
        id: 'tenant-1',
        name: 'Tenant One',
        slug: 'tenant-one',
        owner: {
          id: 'owner-1',
          email: 'owner@pizza.test',
          role: 'BUSINESS_ADMIN',
          tenantId: 'tenant-1',
          isApproved: true,
          isActive: true,
          deletedAt: null,
        },
      },
      subscription: null,
      issuedAt: '2026-07-01T10:00:00.000Z',
      period: {
        from: '2026-06-01T00:00:00.000Z',
        to: '2026-06-08T00:00:00.000Z',
      },
      lineItems: [],
      monthlyBilling: { months: [] },
      totals: {
        ordersCount: 0,
        totalOrderAmount: 0,
        grossAmount: 42,
        platformCommissionAmount: 0,
        restaurantTransactionFeeAmount: 0,
        vatPercentage: 0,
        vatAmount: 0,
        previousPayoutAmount: 0,
        monthlyFeeDeductedAmount: 0,
        monthlyFeeOutstandingAmount: 0,
        restaurantPayoutAmount: 42,
        currency: 'EUR',
      },
      note: 'immutable',
    };
    const repository = {
      findRestaurantPayoutScope: jest.fn().mockResolvedValue({
        id: 'restaurant-1',
        settings: { timezone: 'Europe/Berlin' },
      }),
      findActiveRestaurantSubscription: jest.fn().mockResolvedValue(null),
      findFinalizedPayoutInvoice: jest.fn().mockResolvedValue({
        id: 'invoice-1',
        invoiceNumber: 'PAYOUT-STORED',
        snapshot,
      }),
      listPaidRestaurantOrders,
    };
    const invoiceRecordsService = { persist: jest.fn() };
    const service = new PackagePlansService(
      repository as never,
      undefined,
      undefined,
      invoiceRecordsService as never,
    );

    const result = await service.getWeeklyPayoutInvoice(superAdmin, {
      restaurantId: 'restaurant-1',
      fromDate: '2026-06-01T00:00:00.000Z',
      toDate: '2026-06-08T00:00:00.000Z',
    });

    expect(result.data.invoiceNumber).toBe('PAYOUT-STORED');
    expect(result.data.totals.restaurantPayoutAmount).toBe(42);
    expect(listPaidRestaurantOrders).not.toHaveBeenCalled();
    expect(invoiceRecordsService.persist).not.toHaveBeenCalled();
  });

  it('creates distinct collision-proof invoice numbers for intraday periods', () => {
    const service = new PackagePlansService({} as never);
    const invoiceNumber = (
      service as unknown as {
        buildWeeklyPayoutInvoiceNumber: (
          restaurantId: string,
          from: Date,
          to: Date,
        ) => string;
      }
    ).buildWeeklyPayoutInvoiceNumber.bind(service);
    const first = invoiceNumber(
      'restaurant-1',
      new Date('2026-06-01T10:00:00.000Z'),
      new Date('2026-06-01T12:00:00.000Z'),
    );
    const second = invoiceNumber(
      'restaurant-1',
      new Date('2026-06-01T10:00:00.001Z'),
      new Date('2026-06-01T12:00:00.001Z'),
    );

    expect(first).not.toBe(second);
    expect(first.length).toBeLessThanOrEqual(100);
    expect(second.length).toBeLessThanOrEqual(100);
  });

  it('requires explicit operator reconciliation before resending with the stable provider key', async () => {
    const providerMessageKey = 'payout-invoice-invoice-1@deliveryways.app';
    const repository = {
      findRestaurantPayoutScope: jest.fn().mockResolvedValue({
        id: 'restaurant-1',
        tenant: {
          id: 'tenant-1',
          owner: {
            email: 'owner@example.test',
            role: 'BUSINESS_ADMIN',
            tenantId: 'tenant-1',
            isApproved: true,
            isActive: true,
            deletedAt: null,
          },
        },
      }),
      reconcilePayoutInvoiceEmail: jest.fn().mockResolvedValue({
        id: 'outbox-1',
        generatedInvoiceId: 'invoice-1',
        recipientEmail: 'billing@example.test',
        providerMessageKey,
        deliveryState: 'RETRY_WAIT',
        generatedInvoice: { id: 'invoice-1', snapshot: {} },
      }),
    };
    const service = new PackagePlansService(repository as never);
    const internals = service as unknown as {
      hydrateStoredPayoutInvoiceSnapshot: (snapshot: unknown) => unknown;
      deliverWeeklyPayoutInvoice: (
        user: unknown,
        invoice: unknown,
        recipientEmail: string,
        generatedInvoiceId: string,
      ) => Promise<boolean>;
    };
    jest
      .spyOn(internals, 'hydrateStoredPayoutInvoiceSnapshot')
      .mockReturnValue({
        invoiceNumber: 'PAYOUT-1',
        restaurant: { id: 'restaurant-1' },
      });
    const deliver = jest
      .spyOn(internals, 'deliverWeeklyPayoutInvoice')
      .mockResolvedValue(true);

    await expect(
      service.reconcilePayoutInvoiceEmail(superAdmin, 'invoice-1', {
        action: PayoutInvoiceEmailReconciliationAction.RESEND,
        note: 'Provider confirmed no delivery',
      }),
    ).resolves.toEqual({
      data: {
        generatedInvoiceId: 'invoice-1',
        action: PayoutInvoiceEmailReconciliationAction.RESEND,
        deliveryState: 'SENT',
        providerMessageKey,
      },
    });
    expect(repository.reconcilePayoutInvoiceEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        generatedInvoiceId: 'invoice-1',
        action: PayoutInvoiceEmailReconciliationAction.RESEND,
        actorId: 'admin-1',
      }),
    );
    expect(deliver).toHaveBeenCalledWith(
      superAdmin,
      {
        invoiceNumber: 'PAYOUT-1',
        restaurant: { id: 'restaurant-1' },
      },
      'owner@example.test',
      'invoice-1',
    );
  });

  it('keeps a finalized payout successful when SMTP delivery becomes UNKNOWN', async () => {
    const service = new PackagePlansService(
      {
        findOverlappingFinalizedPayoutInvoice: jest
          .fn()
          .mockResolvedValue(null),
      } as never,
      { sendEmail: jest.fn() } as never,
    );
    const invoice = {
      invoiceNumber: 'PAYOUT-1',
      restaurant: {
        id: 'restaurant-1',
        billingEmail: 'billing@example.test',
      },
      period: {
        from: new Date('2026-07-01T00:00:00.000Z'),
        to: new Date('2026-07-08T00:00:00.000Z'),
      },
    };
    const internals = service as unknown as {
      buildCanonicalPayoutSettlement: () => Promise<unknown>;
      persistWeeklyPayoutInvoice: () => Promise<unknown>;
      hydrateStoredPayoutInvoiceSnapshot: () => unknown;
      deliverWeeklyPayoutInvoice: () => Promise<boolean>;
    };
    jest
      .spyOn(internals, 'buildCanonicalPayoutSettlement')
      .mockResolvedValue(invoice);
    const persist = jest
      .spyOn(internals, 'persistWeeklyPayoutInvoice')
      .mockResolvedValue({ invoice: { id: 'invoice-1', snapshot: invoice } });
    jest
      .spyOn(internals, 'hydrateStoredPayoutInvoiceSnapshot')
      .mockReturnValue(invoice);
    jest
      .spyOn(internals, 'deliverWeeklyPayoutInvoice')
      .mockRejectedValue(new Error('SMTP outcome unknown'));

    await expect(
      service.sendWeeklyPayoutInvoiceEmail(superAdmin, {
        restaurantId: 'restaurant-1',
        fromDate: '2026-07-01T00:00:00.000Z',
        toDate: '2026-07-08T00:00:00.000Z',
      }),
    ).resolves.toMatchObject({
      data: {
        invoiceNumber: 'PAYOUT-1',
        emailDeliveryState: 'UNKNOWN',
      },
      message:
        'Payout invoice finalized; email delivery requires reconciliation',
    });
    expect(persist).toHaveBeenCalledTimes(1);
  });
  it('pages unsettled wallet orders in fixed bounded cursor batches', async () => {
    const firstPage = Array.from({ length: 501 }, (_, index) =>
      makePaidOrder({ id: `order-${index}` }),
    );
    const listRestaurantWalletPayoutOrders = jest
      .fn()
      .mockResolvedValueOnce(firstPage)
      .mockResolvedValueOnce([makePaidOrder({ id: 'order-500' })]);
    const service = new PackagePlansService({
      listRestaurantWalletPayoutOrders,
    } as never);
    const boundedService = service as unknown as {
      listBoundedRestaurantWalletPayoutOrders: (
        restaurantId: string,
        from: Date,
      ) => Promise<Array<{ id: string }>>;
    };
    const from = new Date('2020-01-01T00:00:00.000Z');

    const result = await boundedService.listBoundedRestaurantWalletPayoutOrders(
      'restaurant-1',
      from,
    );

    expect(result).toHaveLength(501);
    expect(listRestaurantWalletPayoutOrders).toHaveBeenNthCalledWith(
      1,
      'restaurant-1',
      { from, cursor: undefined, take: 501 },
    );
    expect(listRestaurantWalletPayoutOrders).toHaveBeenNthCalledWith(
      2,
      'restaurant-1',
      { from, cursor: 'order-499', take: 501 },
    );
    expect(listRestaurantWalletPayoutOrders).toHaveBeenCalledTimes(2);
  });
});
