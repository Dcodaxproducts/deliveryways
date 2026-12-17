import {
  OrderStatus,
  OrderType,
  PaymentMethod,
  PaymentStatus,
  PaymentTransactionType,
  PackagePayoutCycle,
  Prisma,
  RestaurantPayoutRequestStatus,
  RestaurantWalletTransactionType,
} from '@prisma/client';
import { BadRequestException } from '@nestjs/common';
import { UserRoleEnum } from '../../common/enums';
import { PaypalPayoutEnvironment, RestaurantPayoutProvider } from './dto';
import { PaymentsService } from './payments.service';

describe('PaymentsService', () => {
  type RestaurantStripeSettingsUpdateArgs = {
    where: { id: string };
    data: {
      settings: {
        payments: {
          stripe: {
            accountId?: string | null;
            payoutsEnabled?: boolean;
            chargesEnabled?: boolean;
            onboardingComplete?: boolean;
            note?: string | null;
            updatedBy?: string | null;
            lastTransfer?: {
              id?: string;
              amount?: number;
              currency?: string;
              destinationAccountId?: string;
              createdBy?: string;
            };
          };
          methods?: {
            allowedPaymentMethods?: string[];
            customerPaymentMethods?: string[];
            walletEnabled?: boolean;
            note?: string | null;
            updatedBy?: string | null;
          };
        };
      };
    };
  };

  const makeService = (
    deploymentEnvironment = 'development',
    payoutBalanceSummary?: {
      totalOrderAmount?: number;
      platformCollectedAmount?: number;
      grossAmount: number;
      platformCommissionAmount: number;
      platformCommissionNetAmount?: number;
      restaurantTransactionFeeAmount?: number;
      restaurantTransactionFeeNetAmount?: number;
      taxRatePercentage?: number;
      billingMonth?: string;
      payoutPeriod?: { from: Date; to: Date };
      payoutPeriodSummary?: {
        ordersCount: number;
        totalOrderAmount: number;
        platformCollectedAmount: number;
        platformHeldAmount: number;
        platformCommissionAmount: number;
        platformCommissionNetAmount: number;
        platformCommissionTaxIncluded: boolean;
        restaurantTransactionFeeAmount: number;
        restaurantTransactionFeeNetAmount: number;
        restaurantTransactionFeesTaxIncluded: boolean;
        previousPayoutAmount: number;
      };
      monthlyFeeAmount?: number;
      monthlyFeeDeductedBefore?: number;
      serviceFeeNetAmount?: number;
      serviceFeeAmount?: number;
      serviceFeeDeductedNetAmount?: number;
      serviceFeeDeductedAmount?: number;
      serviceFeeTaxIncluded?: boolean;
      monthlyFeeDeductedThisMonth?: number;
      monthlyFeeOutstandingAmount?: number;
      previousPayoutAmount?: number;
      priorPeriodEligiblePayoutAmount?: number;
      currentPeriodEligiblePayoutAmount?: number;
      availabilityAdjustmentAmount?: number;
      availabilityLimitingReason?: string | null;
      totalDeductionsAmount?: number;
      availablePayoutAmount?: number;
      restaurantPayoutAmount: number;
      currency: string;
      payoutCycle?: string | null;
      payoutTimezone?: string | null;
      nextPayoutAt?: Date | null;
      activePlan?: {
        subscriptionId: string;
        id: string;
        name: string;
        billingModel: string;
        commissionType: string;
        commissionPercentage: number;
        commissionFixedAmount: number;
        commissionCapAmount: number | null;
        vatPercentage?: number;
        payoutCycle: string;
      };
    },
  ) => {
    const paymentsRepository = {
      create: jest.fn(),
      createUnchecked: jest.fn(),
      updateStatus: jest.fn(),
      updateChargePaymentMethod: jest.fn(),
      updateOrderPaymentStatus: jest.fn(),
      updateOrderState: jest.fn(),
      findByProviderRef: jest.fn(),
      lockOrderPaymentForUpdate: jest.fn(),
      lockOrderForPaymentAttempt: jest.fn(),
      findReplaceableOnlineCharges: jest.fn().mockResolvedValue([]),
      findPendingOnlineChargeByOrderId: jest.fn().mockResolvedValue(null),
      findPaidChargeByOrderIdExcluding: jest.fn().mockResolvedValue(null),
      supersedeOnlineCharges: jest.fn().mockResolvedValue({ count: 0 }),
      findLatestPendingChargeByOrderId: jest.fn(),
      findById: jest.fn(),
      list: jest.fn(),
      listRestaurantTransactions: jest.fn(),
      summarizeRestaurantTransactions: jest.fn(),
      summarizeRestaurantWallets: jest.fn(),
      sumSuccessfulRefunds: jest.fn(),
      findRestaurantCheckoutDomain: jest.fn().mockResolvedValue({
        subdomain: 'american-corner',
        customDomain: null,
        customDomainVerifiedAt: null,
      }),
      findRestaurantScope: jest.fn().mockResolvedValue({ id: 'restaurant-1' }),
      updateRestaurantSettings: jest
        .fn()
        .mockImplementation((id: string, settings: Prisma.InputJsonValue) =>
          Promise.resolve({ id, settings }),
        ),
    };

    const transactionTx = {
      order: {
        update: jest.fn(),
        findUnique: jest.fn(),
      },
      tenantSubscription: {
        update: jest.fn(),
      },
      coupon: {
        create: jest.fn(),
      },
      restaurantWalletAccount: {
        upsert: jest.fn().mockResolvedValue({
          id: 'wallet-1',
          balance: new Prisma.Decimal(0),
        }),
        update: jest.fn(),
      },
      restaurantWalletTransaction: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn(),
      },
    };

    const prisma = {
      order: {
        findUnique: jest.fn(),
        findFirst: jest.fn(),
      },
      tenantSubscription: {
        findUnique: jest.fn(),
        update: jest.fn(),
      },
      branch: {
        findFirst: jest.fn(),
      },
      coupon: {
        findUnique: jest.fn(),
      },
      restaurant: {
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        update: jest.fn(),
      },
      restaurantWalletAccount: {
        upsert: jest.fn(),
        update: jest.fn(),
      },
      restaurantWalletTransaction: {
        findMany: jest.fn(),
        findUnique: jest.fn(),
        create: jest.fn(),
      },
      walletAccount: {
        aggregate: jest.fn().mockResolvedValue({
          _count: { _all: 0 },
          _sum: { balance: null },
        }),
      },
      automaticPayoutTransfer: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
      restaurantPayoutRequest: {
        create: jest.fn(),
        findFirst: jest.fn(),
        findMany: jest.fn(),
        count: jest.fn(),
        update: jest.fn(),
        findUnique: jest.fn(),
      },
      $transaction: jest.fn((input: unknown) => {
        if (Array.isArray(input)) {
          return Promise.all(input);
        }

        return Promise.resolve(
          (input as (tx: unknown) => unknown)(transactionTx),
        );
      }),
    };
    paymentsRepository.lockOrderForPaymentAttempt.mockImplementation(
      () =>
        prisma.order.findUnique() as Promise<Record<string, unknown> | null>,
    );
    paymentsRepository.lockOrderPaymentForUpdate.mockImplementation(
      async (orderId: string) => {
        type LockedPaymentFixture = {
          order?: Record<string, unknown> | null;
          paymentMethod?: PaymentMethod;
          [key: string]: unknown;
        };
        const results = paymentsRepository.findByProviderRef.mock.results;
        const findPromise = results[results.length - 1]?.value as
          | Promise<LockedPaymentFixture | undefined>
          | undefined;
        const createResults = paymentsRepository.create.mock.results;
        const createPromise = createResults[createResults.length - 1]?.value as
          | Promise<LockedPaymentFixture | undefined>
          | undefined;
        const findByIdResults = paymentsRepository.findById.mock.results;
        const findByIdPromise = findByIdResults[findByIdResults.length - 1]
          ?.value as Promise<LockedPaymentFixture | undefined> | undefined;
        const current = await (findPromise ?? createPromise ?? findByIdPromise);
        if (!current) return current;
        const transactionOrder = (await transactionTx.order.findUnique()) as
          | Record<string, unknown>
          | undefined;
        const persistedOrder = (await prisma.order.findUnique()) as
          | Record<string, unknown>
          | undefined;
        const lockedOrder = current.order ??
          transactionOrder ??
          persistedOrder ?? {
            id: orderId,
            status: OrderStatus.PAYMENT_PENDING,
            statusBeforeCancellation: null,
            cancelledByUserId: null,
            paymentStatus: PaymentStatus.PENDING,
            paymentMethod: current.paymentMethod ?? PaymentMethod.STRIPE,
          };
        const providerRef =
          typeof current.providerRef === 'string'
            ? current.providerRef
            : (
                paymentsRepository.findByProviderRef.mock.calls as Array<
                  [string]
                >
              ).at(-1)?.[0];
        return {
          status: PaymentStatus.PENDING,
          paymentMethod: PaymentMethod.STRIPE,
          ...current,
          providerRef,
          order: { id: orderId, ...lockedOrder },
        };
      },
    );

    const notificationsService = {
      notifyPaymentAttemptCreated: jest.fn(),
      notifyPaymentStatusChanged: jest.fn(),
      notifyOrderPlaced: jest.fn(),
    };

    const stripePaymentsService = {
      getDefaultCurrency: jest.fn().mockReturnValue('PKR'),
      getPublishableKey: jest.fn().mockReturnValue('pk_test_123'),
      isConfigured: jest.fn().mockReturnValue(true),
      verifyCredentials: jest.fn(),
      createPaymentIntent: jest.fn(),
      createTransfer: jest.fn(),
      constructWebhookEvent: jest.fn(),
      retrievePaymentIntent: jest.fn().mockResolvedValue({
        id: 'pi_pending',
        status: 'requires_payment_method',
      }),
      cancelPaymentIntent: jest.fn(),
      refundPaymentIntent: jest.fn(),
    };
    const paypalPayoutsService = {
      createPayout: jest.fn(),
      verifyCredentials: jest.fn(),
    };
    const paypalOrdersService = {
      createOrder: jest.fn(),
      captureOrder: jest.fn(),
      retrieveOrder: jest.fn(),
      refundCapture: jest.fn(),
      getReturnUrl: jest
        .fn()
        .mockReturnValue('https://shop.test/paypal/return'),
      getCancelUrl: jest.fn().mockReturnValue('https://shop.test/checkout'),
    };
    const payoutCredentialsService = {
      encrypt: jest.fn().mockReturnValue('encrypted-credentials'),
      decrypt: jest.fn<
        Record<string, string>,
        [string, RestaurantPayoutProvider]
      >((_scope: string, provider: RestaurantPayoutProvider) =>
        provider === RestaurantPayoutProvider.STRIPE
          ? ({
              secretKey: 'sk_test_platform',
              publishableKey: 'pk_test_123',
              webhookSecret: 'whsec_platform',
            } as Record<string, string>)
          : ({
              clientId: 'paypal-platform-client',
              clientSecret: 'paypal-platform-secret',
              environment: PaypalPayoutEnvironment.SANDBOX,
            } as Record<string, string>),
      ),
    };

    const loyaltyWalletService = {
      awardPointsForPaidOrder: jest.fn(),
      restoreOrderBenefits: jest.fn(),
      applyWalletTopUp: jest.fn(),
      applyOrderBenefits: jest.fn(),
      reserveOrderBenefitsForRetry: jest.fn(),
      areOrderBenefitsReserved: jest.fn().mockResolvedValue(true),
    };
    const globalSettingsService = {
      getDefaultCurrencyCode: jest.fn().mockResolvedValue('PKR'),
      getPayoutProviderSettings: jest.fn().mockResolvedValue({
        configurations: {
          STRIPE: {
            provider: RestaurantPayoutProvider.STRIPE,
            enabled: true,
            publicDetails: {},
            encryptedCredentials: 'encrypted-platform-stripe',
            updatedAt: '2026-08-03T00:00:00.000Z',
            updatedBy: 'super-admin-1',
          },
          PAYPAL: {
            provider: RestaurantPayoutProvider.PAYPAL,
            enabled: true,
            publicDetails: {},
            encryptedCredentials: 'encrypted-platform-paypal',
            updatedAt: '2026-08-03T00:00:00.000Z',
            updatedBy: 'super-admin-1',
          },
        },
      }),
      updatePayoutProviderSettings: jest.fn(),
      getPaymentMethods: jest.fn().mockResolvedValue({
        data: [
          { code: PaymentMethod.COD, label: 'Cash', isActive: true },
          { code: PaymentMethod.STRIPE, label: 'Stripe', isActive: true },
          { code: PaymentMethod.WALLET, label: 'Wallet', isActive: true },
          { code: PaymentMethod.BANK_TRANSFER, label: 'Bank', isActive: false },
        ],
      }),
    };
    const mailerService = {
      sendEmail: jest.fn().mockResolvedValue(undefined),
      sendTransactionalEmail: jest.fn().mockResolvedValue(undefined),
    };
    const packagePlansService = payoutBalanceSummary
      ? {
          getRestaurantPayoutBalanceSummary: jest
            .fn()
            .mockResolvedValue(payoutBalanceSummary),
          acquireRestaurantPayoutCompletionLock: jest.fn().mockResolvedValue({
            lockToken: 'schedule-lock-1',
            eligibleFromAt: new Date('2026-07-01T00:00:00.000Z'),
            lastFinalizedAt: new Date('2026-07-01T00:00:00.000Z'),
          }),
          releaseRestaurantPayoutCompletionLock: jest.fn(),
          persistSpecialPayoutInvoiceForPaidRequest: jest.fn(),
        }
      : undefined;
    const configService = {
      get: jest.fn().mockImplementation((key: string) => {
        if (key === 'app.deploymentEnvironment') return deploymentEnvironment;
        if (key === 'PUBLIC_CUSTOMER_URL') return 'https://delivery-way.de';
        if (key === 'CUSTOMER_APP_BASE_DOMAIN') return 'delivery-way.de';
        return undefined;
      }),
    };
    const automaticPayoutDispatcher = {
      executeManualPayout: jest.fn(),
      listUnknownPayouts: jest.fn(),
      reconcileUnknownPayout: jest.fn(),
    };

    const service = new PaymentsService(
      paymentsRepository as never,
      prisma as never,
      notificationsService as never,
      stripePaymentsService as never,
      paypalPayoutsService as never,
      payoutCredentialsService as never,
      loyaltyWalletService as never,
      globalSettingsService as never,
      mailerService as never,
      packagePlansService as never,
      paypalOrdersService as never,
      configService as never,
      undefined,
      automaticPayoutDispatcher as never,
    );

    return {
      service,
      paymentsRepository,
      prisma,
      notificationsService,
      stripePaymentsService,
      paypalPayoutsService,
      paypalOrdersService,
      payoutCredentialsService,
      automaticPayoutDispatcher,
      loyaltyWalletService,
      globalSettingsService,
      mailerService,
      packagePlansService,
      configService,
      transactionTx,
    };
  };

  it('stores and returns only redacted global Stripe credentials', async () => {
    const {
      service,
      globalSettingsService,
      payoutCredentialsService,
      stripePaymentsService,
    } = makeService();

    payoutCredentialsService.encrypt.mockReturnValue('encrypted-stripe');

    const result = await service.configureGlobalPayoutProvider(
      {
        uid: 'super-admin-1',
        role: UserRoleEnum.SUPER_ADMIN,
      } as never,
      {
        provider: RestaurantPayoutProvider.STRIPE,
        stripeSecretKey: 'sk_test_secret1234',
        stripePublishableKey: 'pk_test_public5678',
        stripeWebhookSecret: 'whsec_webhook9012',
      },
    );

    expect(payoutCredentialsService.encrypt).toHaveBeenCalledWith(
      'GLOBAL',
      RestaurantPayoutProvider.STRIPE,
      {
        secretKey: 'sk_test_secret1234',
        publishableKey: 'pk_test_public5678',
        webhookSecret: 'whsec_webhook9012',
      },
    );
    expect(stripePaymentsService.verifyCredentials).toHaveBeenCalledWith({
      secretKey: 'sk_test_secret1234',
      publishableKey: 'pk_test_public5678',
      webhookSecret: 'whsec_webhook9012',
    });
    expect(
      globalSettingsService.updatePayoutProviderSettings,
    ).toHaveBeenCalled();
    expect(result.data.configurations[0]).toMatchObject({
      provider: RestaurantPayoutProvider.STRIPE,
      credentialsConfigured: true,
      publicDetails: {
        secretKeyLast4: '1234',
        publishableKeyLast4: '5678',
        webhookConfigured: true,
      },
    });
    expect(result.data.deploymentEnvironment).toBe('development');
    expect(JSON.stringify(result)).not.toContain('sk_test_secret1234');
  });

  it('rejects live Stripe keys outside production', async () => {
    const { service, stripePaymentsService } = makeService('staging');

    await expect(
      service.configureGlobalPayoutProvider(
        {
          uid: 'super-admin-1',
          role: UserRoleEnum.SUPER_ADMIN,
        } as never,
        {
          provider: RestaurantPayoutProvider.STRIPE,
          stripeSecretKey: 'sk_live_secret1234',
          stripePublishableKey: 'pk_live_public5678',
          stripeWebhookSecret: 'whsec_webhook9012',
        },
      ),
    ).rejects.toThrow(
      'staging requires Stripe test secret and publishable keys',
    );
    expect(stripePaymentsService.verifyCredentials).not.toHaveBeenCalled();
  });

  it('rejects Stripe test keys in production', async () => {
    const { service } = makeService('production');

    await expect(
      service.configureGlobalPayoutProvider(
        {
          uid: 'super-admin-1',
          role: UserRoleEnum.SUPER_ADMIN,
        } as never,
        {
          provider: RestaurantPayoutProvider.STRIPE,
          stripeSecretKey: 'sk_test_secret1234',
          stripePublishableKey: 'pk_test_public5678',
          stripeWebhookSecret: 'whsec_webhook9012',
        },
      ),
    ).rejects.toThrow(
      'Production requires Stripe live secret and publishable keys',
    );
  });

  it('requires PayPal Sandbox credentials outside production', async () => {
    const { service, paypalPayoutsService } = makeService('development');

    await expect(
      service.configureGlobalPayoutProvider(
        {
          uid: 'super-admin-1',
          role: UserRoleEnum.SUPER_ADMIN,
        } as never,
        {
          provider: RestaurantPayoutProvider.PAYPAL,
          paypalClientId: 'live-client',
          paypalClientSecret: 'live-secret',
          paypalEnvironment: PaypalPayoutEnvironment.LIVE,
        },
      ),
    ).rejects.toThrow('development requires PayPal SANDBOX credentials');
    expect(paypalPayoutsService.verifyCredentials).not.toHaveBeenCalled();
  });

  it('accepts live global credentials in production', async () => {
    const { service, stripePaymentsService } = makeService('production');

    await service.configureGlobalPayoutProvider(
      {
        uid: 'super-admin-1',
        role: UserRoleEnum.SUPER_ADMIN,
      } as never,
      {
        provider: RestaurantPayoutProvider.STRIPE,
        stripeSecretKey: 'sk_live_secret1234',
        stripePublishableKey: 'pk_live_public5678',
        stripeWebhookSecret: 'whsec_webhook9012',
      },
    );

    expect(stripePaymentsService.verifyCredentials).toHaveBeenCalledWith({
      secretKey: 'sk_live_secret1234',
      publishableKey: 'pk_live_public5678',
      webhookSecret: 'whsec_webhook9012',
    });
  });

  it('preserves stored global PayPal credentials when masked fields stay blank', async () => {
    const {
      service,
      globalSettingsService,
      payoutCredentialsService,
      paypalPayoutsService,
    } = makeService();

    globalSettingsService.getPayoutProviderSettings.mockResolvedValue({
      configurations: {
        PAYPAL: {
          provider: RestaurantPayoutProvider.PAYPAL,
          enabled: true,
          publicDetails: {
            clientIdLast4: '1234',
            environment: PaypalPayoutEnvironment.SANDBOX,
          },
          encryptedCredentials: 'stored-paypal',
          updatedAt: '2026-07-29T00:00:00.000Z',
          updatedBy: 'super-admin-old',
        },
      },
    });
    payoutCredentialsService.decrypt.mockReturnValue({
      clientId: 'paypal-client-1234',
      clientSecret: 'paypal-secret-5678',
      environment: PaypalPayoutEnvironment.SANDBOX,
    });

    await service.configureGlobalPayoutProvider(
      {
        uid: 'super-admin-1',
        role: UserRoleEnum.SUPER_ADMIN,
      } as never,
      {
        provider: RestaurantPayoutProvider.PAYPAL,
        enabled: false,
      },
    );

    expect(paypalPayoutsService.verifyCredentials).toHaveBeenCalledWith(
      expect.objectContaining({
        clientId: 'paypal-client-1234',
        clientSecret: 'paypal-secret-5678',
        environment: PaypalPayoutEnvironment.SANDBOX,
      }),
    );
    expect(payoutCredentialsService.encrypt).toHaveBeenCalledWith(
      'GLOBAL',
      RestaurantPayoutProvider.PAYPAL,
      {
        clientId: 'paypal-client-1234',
        clientSecret: 'paypal-secret-5678',
        environment: PaypalPayoutEnvironment.SANDBOX,
      },
    );
  });

  it('rejects global payout configuration from non-super-admin users', async () => {
    const { service } = makeService();

    await expect(
      service.getGlobalPayoutProviders({
        uid: 'business-admin-1',
        role: UserRoleEnum.BUSINESS_ADMIN,
      } as never),
    ).rejects.toThrow(
      'Only super admins can manage restaurant payment configuration',
    );
  });

  it('creates a Stripe payment intent for stripe attempts', async () => {
    const {
      service,
      prisma,
      paymentsRepository,
      stripePaymentsService,
      notificationsService,
    } = makeService();

    prisma.order.findUnique.mockResolvedValue({
      id: 'order-1',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      customerId: 'customer-1',
      totalAmount: new Prisma.Decimal(1250),
      paymentMethod: PaymentMethod.STRIPE,
      paymentStatus: PaymentStatus.PENDING,
      status: OrderStatus.PAYMENT_PENDING,
      branch: { settings: { allowedPaymentMethods: [PaymentMethod.STRIPE] } },
      restaurant: { settings: {} },
    });
    prisma.restaurant.findUnique.mockResolvedValue({
      settings: { currency: 'USD' },
    });
    paymentsRepository.findReplaceableOnlineCharges.mockResolvedValue([
      {
        id: 'payment-1',
        paymentMethod: PaymentMethod.STRIPE,
        providerRef: null,
      },
    ]);
    paymentsRepository.create.mockResolvedValue({
      id: 'payment-2',
      orderId: 'order-1',
      status: PaymentStatus.PENDING,
    });
    stripePaymentsService.createPaymentIntent.mockResolvedValue({
      id: 'pi_123',
      client_secret: 'pi_123_secret_abc',
    });
    paymentsRepository.updateStatus.mockResolvedValue({
      id: 'payment-2',
      orderId: 'order-1',
      providerRef: 'pi_123',
      providerData: {},
    });

    const result = await service.createAttempt(
      {
        uid: 'customer-1',
        rid: 'restaurant-1',
        role: UserRoleEnum.CUSTOMER,
      } as never,
      'order-1',
      { paymentMethod: PaymentMethod.STRIPE },
    );

    expect(stripePaymentsService.createPaymentIntent).toHaveBeenCalled();
    expect(paymentsRepository.updateStatus).toHaveBeenCalledWith(
      'payment-2',
      expect.objectContaining({
        providerRef: 'pi_123',
      }),
      expect.anything(),
    );
    expect(stripePaymentsService.createPaymentIntent).toHaveBeenCalledWith(
      expect.objectContaining({ currency: 'PKR' }),
      expect.objectContaining({ secretKey: 'sk_test_platform' }),
    );
    expect(result.paymentSession).toEqual({
      provider: 'stripe',
      clientSecret: 'pi_123_secret_abc',
      publishableKey: 'pk_test_123',
      paymentIntentId: 'pi_123',
    });
    expect(
      notificationsService.notifyPaymentAttemptCreated,
    ).not.toHaveBeenCalled();
    expect(paymentsRepository.create).toHaveBeenCalledTimes(1);
    expect(paymentsRepository.updateChargePaymentMethod).not.toHaveBeenCalled();
  });

  it('does not create a provider attempt when benefits cannot be re-reserved', async () => {
    const {
      service,
      prisma,
      paymentsRepository,
      stripePaymentsService,
      loyaltyWalletService,
    } = makeService();
    prisma.order.findUnique.mockResolvedValue({
      id: 'order-1',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      customerId: 'customer-1',
      totalAmount: new Prisma.Decimal(20),
      paymentMethod: PaymentMethod.STRIPE,
      paymentStatus: PaymentStatus.FAILED,
      status: OrderStatus.CANCELLED,
      statusBeforeCancellation: OrderStatus.PAYMENT_PENDING,
      cancelledByUserId: 'stripe:webhook',
      branch: { settings: { allowedPaymentMethods: [PaymentMethod.STRIPE] } },
      restaurant: { settings: {} },
    });
    loyaltyWalletService.reserveOrderBenefitsForRetry.mockRejectedValue(
      new BadRequestException('Insufficient wallet balance'),
    );

    await expect(
      service.createAttempt(
        {
          uid: 'customer-1',
          rid: 'restaurant-1',
          role: UserRoleEnum.CUSTOMER,
        } as never,
        'order-1',
        { paymentMethod: PaymentMethod.STRIPE },
      ),
    ).rejects.toThrow('Insufficient wallet balance');

    expect(paymentsRepository.create).not.toHaveBeenCalled();
    expect(stripePaymentsService.createPaymentIntent).not.toHaveBeenCalled();
  });

  it('creates a PayPal approval session without placing the pending order', async () => {
    const {
      service,
      prisma,
      paymentsRepository,
      paypalOrdersService,
      notificationsService,
      globalSettingsService,
    } = makeService();

    globalSettingsService.getPaymentMethods.mockResolvedValue({
      data: [{ code: PaymentMethod.PAYPAL, label: 'PayPal', isActive: true }],
    });

    prisma.order.findUnique.mockResolvedValue({
      id: 'order-1',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      customerId: 'customer-1',
      totalAmount: new Prisma.Decimal(25),
      paymentMethod: PaymentMethod.PAYPAL,
      orderType: 'TAKEAWAY',
      paymentStatus: PaymentStatus.PENDING,
      status: OrderStatus.PAYMENT_PENDING,
      branch: { settings: { allowedPaymentMethods: [PaymentMethod.COD] } },
      restaurant: {
        settings: {
          payments: {
            payoutProviders: {
              configurations: {
                PAYPAL: {
                  enabled: true,
                  encryptedCredentials: 'restaurant-payout-only',
                },
              },
            },
          },
        },
      },
    });
    prisma.restaurant.findUnique.mockResolvedValue({ settings: {} });
    paymentsRepository.findLatestPendingChargeByOrderId.mockResolvedValue(null);
    paymentsRepository.create.mockResolvedValue({
      id: 'payment-1',
      orderId: 'order-1',
    });
    paypalOrdersService.createOrder.mockResolvedValue({
      id: 'paypal-order-1',
      approvalUrl: 'https://paypal.test/approve',
    });
    paymentsRepository.updateStatus.mockResolvedValue({
      id: 'payment-1',
      orderId: 'order-1',
      providerRef: 'paypal-order-1',
    });

    const result = await service.createAttempt(
      {
        uid: 'customer-1',
        rid: 'restaurant-1',
        role: UserRoleEnum.CUSTOMER,
      } as never,
      'order-1',
      { paymentMethod: PaymentMethod.PAYPAL },
    );

    expect(result.paymentSession).toEqual({
      provider: 'paypal',
      paypalOrderId: 'paypal-order-1',
      approvalUrl: 'https://paypal.test/approve',
    });
    expect(paypalOrdersService.createOrder).toHaveBeenCalledWith(
      expect.objectContaining({
        collectShippingAddress: false,
        credentials: {
          clientId: 'paypal-platform-client',
          clientSecret: 'paypal-platform-secret',
          environment: PaypalPayoutEnvironment.SANDBOX,
        },
      }),
    );
    expect(paypalOrdersService.getReturnUrl).toHaveBeenCalledWith('payment-1');
    expect(paypalOrdersService.getCancelUrl).toHaveBeenCalledWith('payment-1');
    expect(notificationsService.notifyOrderPlaced).not.toHaveBeenCalled();
    expect(
      notificationsService.notifyPaymentAttemptCreated,
    ).not.toHaveBeenCalled();
  });

  it('fences two concurrent PayPal attempts with distinct transactions', async () => {
    const {
      service,
      prisma,
      paymentsRepository,
      paypalOrdersService,
      globalSettingsService,
    } = makeService();
    const order = {
      id: 'order-1',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      customerId: 'customer-1',
      totalAmount: new Prisma.Decimal(25),
      paymentMethod: PaymentMethod.PAYPAL,
      orderType: OrderType.TAKEAWAY,
      paymentStatus: PaymentStatus.PENDING,
      status: OrderStatus.PAYMENT_PENDING,
      statusBeforeCancellation: null,
      cancelledByUserId: null,
      branch: { settings: { allowedPaymentMethods: [PaymentMethod.PAYPAL] } },
      restaurant: { settings: {} },
    };
    prisma.order.findUnique.mockResolvedValue(order);
    globalSettingsService.getPaymentMethods.mockResolvedValue({
      data: [{ code: PaymentMethod.PAYPAL, label: 'PayPal', isActive: true }],
    });
    paymentsRepository.create
      .mockResolvedValueOnce({ id: 'payment-a', orderId: order.id })
      .mockResolvedValueOnce({ id: 'payment-b', orderId: order.id });
    paymentsRepository.findReplaceableOnlineCharges
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          id: 'payment-a',
          paymentMethod: PaymentMethod.PAYPAL,
          providerRef: null,
        },
      ]);

    let releaseAttemptA: (() => void) | undefined;
    let markAttemptAStarted: (() => void) | undefined;
    const attemptAStarted = new Promise<void>((resolve) => {
      markAttemptAStarted = resolve;
    });
    paypalOrdersService.createOrder.mockImplementation(
      (input: { paymentTransactionId: string }) => {
        if (input.paymentTransactionId === 'payment-a') {
          markAttemptAStarted?.();
          return new Promise((resolve) => {
            releaseAttemptA = () =>
              resolve({
                id: 'paypal-a',
                approvalUrl: 'https://paypal.test/a',
              });
          });
        }
        return Promise.resolve({
          id: 'paypal-b',
          approvalUrl: 'https://paypal.test/b',
        });
      },
    );
    paymentsRepository.lockOrderPaymentForUpdate.mockImplementation(
      (_orderId: string, paymentId: string) => ({
        id: paymentId,
        orderId: order.id,
        paymentMethod: PaymentMethod.PAYPAL,
        status:
          paymentId === 'payment-a'
            ? PaymentStatus.CANCELLED
            : PaymentStatus.PENDING,
        providerRef: null,
        processedAt: null,
        order,
      }),
    );
    paymentsRepository.updateStatus.mockImplementation(
      (id: string, payload: Record<string, unknown>) => ({
        id,
        ...payload,
      }),
    );

    const user = {
      uid: 'customer-1',
      rid: 'restaurant-1',
      role: UserRoleEnum.CUSTOMER,
    } as never;
    const attemptA = service.createAttempt(user, order.id, {
      paymentMethod: PaymentMethod.PAYPAL,
    });
    await attemptAStarted;
    const attemptB = service.createAttempt(user, order.id, {
      paymentMethod: PaymentMethod.PAYPAL,
    });
    const attemptBResult = (await attemptB) as { data: { id: string } };
    expect(attemptBResult.data.id).toBe('payment-b');
    releaseAttemptA?.();
    await expect(attemptA).rejects.toThrow(
      'PayPal payment attempt was superseded before it became active',
    );

    expect(paymentsRepository.create).toHaveBeenCalledTimes(2);
    expect(paymentsRepository.supersedeOnlineCharges).toHaveBeenLastCalledWith(
      ['payment-a'],
      'payment-b',
      expect.anything(),
    );
    expect(paymentsRepository.updateChargePaymentMethod).not.toHaveBeenCalled();
  });

  it('reconciles a succeeded Stripe intent immediately after client confirmation', async () => {
    const {
      service,
      prisma,
      paymentsRepository,
      stripePaymentsService,
      notificationsService,
    } = makeService();

    paymentsRepository.findByProviderRef.mockResolvedValue({
      id: 'payment-1',
      orderId: 'order-1',
      paymentMethod: PaymentMethod.STRIPE,
      status: PaymentStatus.PENDING,
      amount: new Prisma.Decimal(31),
      currency: 'EUR',
      providerData: {},
      order: {
        id: 'order-1',
        customerId: 'customer-1',
        restaurantId: 'restaurant-1',
        branchId: 'branch-1',
        totalAmount: new Prisma.Decimal(31),
        paymentStatus: PaymentStatus.PENDING,
        paymentMethod: PaymentMethod.STRIPE,
        status: OrderStatus.PAYMENT_PENDING,
      },
    });
    stripePaymentsService.retrievePaymentIntent.mockResolvedValue({
      id: 'pi_succeeded',
      status: 'succeeded',
    });
    prisma.order.findUnique.mockResolvedValue({
      status: OrderStatus.PLACED,
      paymentStatus: PaymentStatus.PAID,
    });

    const result = await service.reconcileStripeOrder(
      {
        uid: 'customer-1',
        rid: 'restaurant-1',
        role: UserRoleEnum.CUSTOMER,
      } as never,
      'order-1',
      { paymentIntentId: 'pi_succeeded' },
    );

    expect(paymentsRepository.updateStatus).toHaveBeenCalledWith(
      'payment-1',
      expect.objectContaining({ status: PaymentStatus.PAID }),
      expect.anything(),
    );
    expect(notificationsService.notifyOrderPlaced).toHaveBeenCalledWith(
      'order-1',
    );
    expect(result.data).toEqual(
      expect.objectContaining({
        orderStatus: OrderStatus.PLACED,
        paymentStatus: PaymentStatus.PAID,
        providerStatus: 'succeeded',
      }),
    );
  });

  it('reconciles a completed Stripe intent instead of overwriting it when switching methods', async () => {
    const { service, prisma, paymentsRepository, stripePaymentsService } =
      makeService();

    prisma.order.findUnique.mockResolvedValue({
      id: 'order-1',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      customerId: 'customer-1',
      totalAmount: new Prisma.Decimal(31),
      paymentMethod: PaymentMethod.STRIPE,
      orderType: OrderType.TAKEAWAY,
      paymentStatus: PaymentStatus.PENDING,
      status: OrderStatus.PAYMENT_PENDING,
      branch: { settings: { allowedPaymentMethods: [PaymentMethod.PAYPAL] } },
      restaurant: { settings: {} },
    });
    paymentsRepository.findLatestPendingChargeByOrderId.mockResolvedValue({
      id: 'payment-1',
      orderId: 'order-1',
      paymentMethod: PaymentMethod.STRIPE,
      providerRef: 'pi_succeeded',
    });
    stripePaymentsService.retrievePaymentIntent.mockResolvedValue({
      id: 'pi_succeeded',
      status: 'succeeded',
    });
    paymentsRepository.findByProviderRef.mockResolvedValue({
      id: 'payment-1',
      orderId: 'order-1',
      paymentMethod: PaymentMethod.STRIPE,
      status: PaymentStatus.PENDING,
      providerData: {},
    });
    prisma.order.findFirst.mockResolvedValue({ id: 'order-1' });

    await expect(
      service.createAttempt(
        {
          uid: 'customer-1',
          rid: 'restaurant-1',
          role: UserRoleEnum.CUSTOMER,
        } as never,
        'order-1',
        { paymentMethod: PaymentMethod.COD },
      ),
    ).rejects.toThrow(
      'Stripe payment already succeeded and the order was reconciled',
    );

    expect(paymentsRepository.updateStatus).toHaveBeenCalledWith(
      'payment-1',
      expect.objectContaining({ status: PaymentStatus.PAID }),
      expect.anything(),
    );
    expect(paymentsRepository.updateChargePaymentMethod).not.toHaveBeenCalled();
  });

  it('places and credits a PayPal order only after a verified capture', async () => {
    const {
      service,
      paymentsRepository,
      paypalOrdersService,
      loyaltyWalletService,
      notificationsService,
      prisma,
      transactionTx,
    } = makeService();
    let transactionActive = false;
    prisma.$transaction.mockImplementation(async (input: unknown) => {
      const callback = input as (tx: unknown) => Promise<unknown>;
      transactionActive = true;
      try {
        return await callback(transactionTx);
      } finally {
        transactionActive = false;
      }
    });
    const payment = {
      id: 'payment-1',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      orderId: 'order-1',
      paymentMethod: PaymentMethod.PAYPAL,
      type: PaymentTransactionType.CHARGE,
      status: PaymentStatus.PENDING,
      amount: new Prisma.Decimal(25),
      currency: 'EUR',
      providerRef: 'paypal-order-1',
      order: {
        id: 'order-1',
        customerId: 'customer-1',
        restaurantId: 'restaurant-1',
        branchId: 'branch-1',
        totalAmount: new Prisma.Decimal(25),
        paymentStatus: PaymentStatus.PENDING,
        paymentMethod: PaymentMethod.PAYPAL,
        status: OrderStatus.PAYMENT_PENDING,
      },
    };
    paymentsRepository.findByProviderRef.mockResolvedValue(payment);
    paypalOrdersService.captureOrder.mockImplementation(() => {
      expect(transactionActive).toBe(false);
      return {
        status: 'COMPLETED',
        customId: 'payment-1',
        captureId: 'capture-1',
        amount: '25.00',
        currency: 'EUR',
        payload: { status: 'COMPLETED' },
      };
    });
    paymentsRepository.updateStatus.mockResolvedValue({
      ...payment,
      status: PaymentStatus.PAID,
    });

    await service.capturePaypalOrder(
      {
        uid: 'customer-1',
        rid: 'restaurant-1',
        role: UserRoleEnum.CUSTOMER,
      } as never,
      'order-1',
      { paypalOrderId: 'paypal-order-1' },
    );

    expect(paymentsRepository.updateOrderState).toHaveBeenCalledWith(
      'order-1',
      {
        status: OrderStatus.PLACED,
        statusBeforeCancellation: null,
        cancelledAt: null,
        cancelledByUserId: null,
      },
      expect.anything(),
    );
    expect(loyaltyWalletService.awardPointsForPaidOrder).toHaveBeenCalledWith(
      'order-1',
      'payment-1',
      'paypal:capture',
    );
    expect(notificationsService.notifyOrderPlaced).toHaveBeenCalledWith(
      'order-1',
    );
    expect(paypalOrdersService.captureOrder).toHaveBeenCalledWith(
      expect.objectContaining({
        credentials: {
          clientId: 'paypal-platform-client',
          clientSecret: 'paypal-platform-secret',
          environment: PaypalPayoutEnvironment.SANDBOX,
        },
      }),
    );
  });

  it('does not settle PayPal twice when another callback wins after capture', async () => {
    const {
      service,
      paymentsRepository,
      paypalOrdersService,
      loyaltyWalletService,
      notificationsService,
    } = makeService();
    const payment = {
      id: 'payment-concurrent',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      orderId: 'order-1',
      paymentMethod: PaymentMethod.PAYPAL,
      type: PaymentTransactionType.CHARGE,
      status: PaymentStatus.PENDING,
      amount: new Prisma.Decimal(25),
      currency: 'EUR',
      providerRef: 'paypal-order-concurrent',
      providerData: {},
      order: {
        id: 'order-1',
        customerId: 'customer-1',
        restaurantId: 'restaurant-1',
        branchId: 'branch-1',
        totalAmount: new Prisma.Decimal(25),
        paymentStatus: PaymentStatus.PENDING,
        paymentMethod: PaymentMethod.PAYPAL,
        status: OrderStatus.PAYMENT_PENDING,
        statusBeforeCancellation: null,
        cancelledByUserId: null,
      },
    };
    paymentsRepository.findByProviderRef.mockResolvedValue(payment);
    paymentsRepository.lockOrderPaymentForUpdate
      .mockResolvedValueOnce(payment)
      .mockResolvedValueOnce({
        ...payment,
        status: PaymentStatus.PAID,
        order: { ...payment.order, paymentStatus: PaymentStatus.PAID },
      });
    paypalOrdersService.captureOrder.mockResolvedValue({
      status: 'COMPLETED',
      customId: payment.id,
      captureId: 'capture-concurrent',
      amount: '25.00',
      currency: 'EUR',
      payload: { status: 'COMPLETED' },
    });

    await service.capturePaypalOrder(
      {
        uid: 'customer-1',
        rid: 'restaurant-1',
        role: UserRoleEnum.CUSTOMER,
      } as never,
      payment.orderId,
      { paypalOrderId: payment.providerRef },
    );

    expect(paypalOrdersService.captureOrder).toHaveBeenCalledTimes(1);
    expect(paymentsRepository.updateStatus).not.toHaveBeenCalled();
    expect(paymentsRepository.updateOrderPaymentStatus).not.toHaveBeenCalled();
    expect(loyaltyWalletService.awardPointsForPaidOrder).not.toHaveBeenCalled();
    expect(notificationsService.notifyOrderPlaced).not.toHaveBeenCalled();
  });

  it('captures a shared PayPal callback and returns to the restaurant subdomain', async () => {
    const {
      service,
      paymentsRepository,
      paypalOrdersService,
      notificationsService,
    } = makeService();
    const payment = {
      id: 'payment-1',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      orderId: 'order-1',
      paymentMethod: PaymentMethod.PAYPAL,
      type: PaymentTransactionType.CHARGE,
      status: PaymentStatus.PENDING,
      amount: new Prisma.Decimal(25),
      currency: 'EUR',
      providerRef: 'paypal-order-1',
      order: {
        id: 'order-1',
        customerId: 'customer-1',
        restaurantId: 'restaurant-1',
        branchId: 'branch-1',
        totalAmount: new Prisma.Decimal(25),
        paymentStatus: PaymentStatus.PENDING,
        paymentMethod: PaymentMethod.PAYPAL,
        status: OrderStatus.PAYMENT_PENDING,
      },
    };
    paymentsRepository.findByProviderRef.mockResolvedValue(payment);
    paymentsRepository.updateStatus.mockResolvedValue({
      ...payment,
      status: PaymentStatus.PAID,
    });
    paypalOrdersService.captureOrder.mockResolvedValue({
      status: 'COMPLETED',
      customId: 'payment-1',
      captureId: 'capture-1',
      amount: '25.00',
      currency: 'EUR',
      payload: { status: 'COMPLETED' },
    });

    const redirectUrl = await service.handlePaypalReturn({
      paypalOrderId: 'paypal-order-1',
      paymentId: 'payment-1',
    });

    expect(redirectUrl).toBe(
      'https://american-corner.delivery-way.de/order?success=true&orderId=order-1',
    );
    expect(notificationsService.notifyOrderPlaced).toHaveBeenCalledWith(
      'order-1',
    );
  });

  it('returns PayPal success after core settlement when one follow-up effect fails', async () => {
    const {
      service,
      paymentsRepository,
      paypalOrdersService,
      loyaltyWalletService,
      notificationsService,
    } = makeService();
    const payment = {
      id: 'payment-1',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      orderId: 'order-1',
      paymentMethod: PaymentMethod.PAYPAL,
      type: PaymentTransactionType.CHARGE,
      status: PaymentStatus.PENDING,
      amount: new Prisma.Decimal(25),
      currency: 'EUR',
      providerRef: 'paypal-order-1',
      order: {
        id: 'order-1',
        customerId: 'customer-1',
        restaurantId: 'restaurant-1',
        branchId: 'branch-1',
        totalAmount: new Prisma.Decimal(25),
        paymentStatus: PaymentStatus.PENDING,
        paymentMethod: PaymentMethod.PAYPAL,
        status: OrderStatus.PAYMENT_PENDING,
      },
    };
    paymentsRepository.findByProviderRef.mockResolvedValue(payment);
    paymentsRepository.updateStatus.mockResolvedValue({
      ...payment,
      status: PaymentStatus.PAID,
    });
    paypalOrdersService.captureOrder.mockResolvedValue({
      status: 'COMPLETED',
      customId: 'payment-1',
      captureId: 'capture-1',
      amount: '25.00',
      currency: 'EUR',
      payload: { status: 'COMPLETED' },
    });
    loyaltyWalletService.awardPointsForPaidOrder.mockRejectedValue(
      new Error('temporary loyalty failure'),
    );

    await expect(
      service.handlePaypalReturn({
        paypalOrderId: 'paypal-order-1',
        paymentId: 'payment-1',
      }),
    ).resolves.toBe(
      'https://american-corner.delivery-way.de/order?success=true&orderId=order-1',
    );
    expect(notificationsService.notifyPaymentStatusChanged).toHaveBeenCalled();
    expect(notificationsService.notifyOrderPlaced).toHaveBeenCalledWith(
      'order-1',
    );
  });

  it('redirects PayPal cancellation to a verified custom domain without capture', async () => {
    const { service, paymentsRepository, paypalOrdersService } = makeService();
    paymentsRepository.findById.mockResolvedValue({
      id: 'payment-1',
      restaurantId: 'restaurant-1',
      orderId: 'order-1',
      order: { id: 'order-1' },
    });
    paymentsRepository.findRestaurantCheckoutDomain.mockResolvedValue({
      subdomain: 'american-corner',
      customDomain: 'orders.american-corner.de',
      customDomainVerifiedAt: new Date(),
    });

    const redirectUrl = await service.handlePaypalReturn({
      paymentId: 'payment-1',
      cancelled: true,
    });

    expect(redirectUrl).toBe(
      'https://orders.american-corner.de/checkout?paypal=cancelled&orderId=order-1',
    );
    expect(paypalOrdersService.captureOrder).not.toHaveBeenCalled();
  });

  it('switches a payment-pending Stripe order to COD', async () => {
    const {
      service,
      prisma,
      paymentsRepository,
      stripePaymentsService,
      notificationsService,
    } = makeService();

    prisma.order.findUnique.mockResolvedValue({
      id: 'order-1',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      customerId: 'customer-1',
      totalAmount: new Prisma.Decimal(1250),
      paymentMethod: PaymentMethod.STRIPE,
      paymentStatus: PaymentStatus.PENDING,
      status: OrderStatus.PAYMENT_PENDING,
      branch: { settings: { allowedPaymentMethods: [PaymentMethod.COD] } },
      restaurant: { settings: {} },
    });
    prisma.restaurant.findUnique.mockResolvedValue({ settings: {} });
    paymentsRepository.findLatestPendingChargeByOrderId.mockResolvedValue({
      id: 'payment-1',
      orderId: 'order-1',
      paymentMethod: PaymentMethod.STRIPE,
      providerRef: 'pi_123',
    });
    paymentsRepository.updateChargePaymentMethod.mockResolvedValue({
      id: 'payment-1',
      orderId: 'order-1',
      paymentMethod: PaymentMethod.COD,
      status: PaymentStatus.PENDING,
    });

    const result = await service.createAttempt(
      {
        uid: 'customer-1',
        rid: 'restaurant-1',
        role: UserRoleEnum.CUSTOMER,
      } as never,
      'order-1',
      { paymentMethod: PaymentMethod.COD },
    );

    expect(stripePaymentsService.cancelPaymentIntent).toHaveBeenCalledWith(
      'pi_123',
      expect.objectContaining({ secretKey: 'sk_test_platform' }),
    );
    expect(paymentsRepository.updateChargePaymentMethod).toHaveBeenCalledWith(
      'payment-1',
      expect.objectContaining({
        paymentMethod: PaymentMethod.COD,
        status: PaymentStatus.PENDING,
        providerRef: null,
        providerData: null,
      }),
      expect.anything(),
    );
    expect(paymentsRepository.updateOrderState).toHaveBeenCalledWith(
      'order-1',
      expect.objectContaining({
        paymentMethod: PaymentMethod.COD,
        status: OrderStatus.PLACED,
        paymentStatus: PaymentStatus.PENDING,
      }),
      expect.anything(),
    );
    expect(notificationsService.notifyOrderPlaced).toHaveBeenCalledWith(
      'order-1',
    );
    expect(result.message).toBe('Order payment method updated successfully');
  });

  it('switches a payment-pending Stripe order to wallet when wallet covers total', async () => {
    const {
      service,
      prisma,
      paymentsRepository,
      loyaltyWalletService,
      notificationsService,
    } = makeService();

    prisma.order.findUnique.mockResolvedValue({
      id: 'order-1',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      customerId: 'customer-1',
      totalAmount: new Prisma.Decimal(1250),
      paymentMethod: PaymentMethod.STRIPE,
      paymentStatus: PaymentStatus.PENDING,
      status: OrderStatus.PAYMENT_PENDING,
      branch: { settings: { allowedPaymentMethods: [PaymentMethod.WALLET] } },
      restaurant: { settings: {} },
    });
    prisma.restaurant.findUnique.mockResolvedValue({ settings: {} });
    paymentsRepository.findLatestPendingChargeByOrderId.mockResolvedValue(null);
    paymentsRepository.create.mockResolvedValue({
      id: 'payment-1',
      orderId: 'order-1',
      paymentMethod: PaymentMethod.WALLET,
      status: PaymentStatus.PAID,
    });

    await service.createAttempt(
      {
        uid: 'customer-1',
        rid: 'restaurant-1',
        role: UserRoleEnum.CUSTOMER,
      } as never,
      'order-1',
      { paymentMethod: PaymentMethod.WALLET },
    );

    expect(loyaltyWalletService.applyOrderBenefits).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ customerId: 'customer-1' }),
      expect.objectContaining({
        id: 'order-1',
        walletAppliedAmount: new Prisma.Decimal(1250),
      }),
      'customer-1',
    );
    expect(paymentsRepository.updateOrderState).toHaveBeenCalledWith(
      'order-1',
      expect.objectContaining({
        paymentMethod: PaymentMethod.WALLET,
        status: OrderStatus.PLACED,
        paymentStatus: PaymentStatus.PAID,
        walletAppliedAmount: { increment: new Prisma.Decimal(1250) },
        totalAmount: new Prisma.Decimal(0),
      }),
      expect.anything(),
    );
    expect(loyaltyWalletService.awardPointsForPaidOrder).toHaveBeenCalledWith(
      'order-1',
      'payment-1',
      'customer-1',
    );
    expect(
      notificationsService.notifyPaymentStatusChanged,
    ).toHaveBeenCalledWith('payment-1');
    expect(notificationsService.notifyOrderPlaced).toHaveBeenCalledWith(
      'order-1',
    );
  });

  it('creates a Stripe payment intent for subscription payment attempts', async () => {
    const {
      service,
      prisma,
      paymentsRepository,
      stripePaymentsService,
      notificationsService,
    } = makeService();

    prisma.tenantSubscription.findUnique.mockResolvedValue({
      id: 'subscription-1',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      packagePlanId: 'plan-1',
      paymentStatus: PaymentStatus.PENDING,
      planSnapshot: {
        name: 'Growth',
        planPrice: 100,
        vatPercentage: 15,
        currency: 'USD',
      },
      packagePlan: {
        id: 'plan-1',
        name: 'Growth',
        billingInterval: 'MONTHLY',
        planPrice: new Prisma.Decimal(100),
        vatPercentage: new Prisma.Decimal(15),
        currency: 'USD',
      },
    });
    prisma.restaurant.findFirst.mockResolvedValue({
      id: 'restaurant-1',
      tenantId: 'tenant-1',
    });
    prisma.branch.findFirst.mockResolvedValue({ id: 'branch-1' });
    paymentsRepository.createUnchecked.mockResolvedValue({
      id: 'payment-subscription-1',
    });
    stripePaymentsService.createPaymentIntent.mockResolvedValue({
      id: 'pi_subscription_123',
      client_secret: 'pi_subscription_123_secret',
    });
    paymentsRepository.updateStatus.mockResolvedValue({
      id: 'payment-subscription-1',
      providerRef: 'pi_subscription_123',
    });

    const result = await service.createSubscriptionAttempt(
      {
        uid: 'owner-1',
        tid: 'tenant-1',
        role: UserRoleEnum.BUSINESS_ADMIN,
      } as never,
      'subscription-1',
      { note: 'Initial plan payment' },
    );

    expect(paymentsRepository.createUnchecked).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: 'tenant-1',
        restaurantId: 'restaurant-1',
        branchId: 'branch-1',
        amount: new Prisma.Decimal(115),
        currency: 'USD',
        paymentMethod: PaymentMethod.STRIPE,
      }),
    );
    expect(stripePaymentsService.createPaymentIntent).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 115,
        currency: 'USD',
      }),
      expect.objectContaining({ secretKey: 'sk_test_platform' }),
    );
    const createPaymentIntentMock =
      stripePaymentsService.createPaymentIntent as jest.Mock<
        unknown,
        [{ metadata: Record<string, unknown> }]
      >;
    const paymentIntentInput = createPaymentIntentMock.mock.calls[0]?.[0];
    expect(paymentIntentInput.metadata).toMatchObject({
      paymentTransactionId: 'payment-subscription-1',
      subscriptionId: 'subscription-1',
      target: 'TENANT_SUBSCRIPTION',
    });
    expect(result.paymentSession).toEqual({
      provider: 'stripe',
      clientSecret: 'pi_subscription_123_secret',
      publishableKey: 'pk_test_123',
      paymentIntentId: 'pi_subscription_123',
    });
    expect(
      notificationsService.notifyPaymentAttemptCreated,
    ).toHaveBeenCalledWith('payment-subscription-1');
  });

  it('updates restaurant Stripe account settings', async () => {
    const { service, prisma, paymentsRepository, stripePaymentsService } =
      makeService();
    prisma.restaurant.findFirst.mockResolvedValue({
      id: 'restaurant-1',
      tenantId: 'tenant-1',
      settings: {
        payments: {
          stripe: {
            accountId: 'acct_old',
            payoutsEnabled: false,
          },
        },
      },
    });
    prisma.restaurant.update.mockResolvedValue({
      id: 'restaurant-1',
      settings: {
        payments: {
          stripe: {
            accountId: 'acct_new',
            payoutsEnabled: true,
            chargesEnabled: true,
            onboardingComplete: true,
            dashboardUrl: null,
            note: 'Connected',
            updatedAt: '2026-06-22T00:00:00.000Z',
            updatedBy: 'admin-1',
          },
        },
      },
    });

    const result = await service.updateRestaurantStripeAccount(
      {
        uid: 'super-1',
        role: UserRoleEnum.SUPER_ADMIN,
      } as never,
      'restaurant-1',
      {
        accountId: ' acct_new ',
        payoutsEnabled: true,
        chargesEnabled: true,
        onboardingComplete: true,
        note: 'Connected',
      },
    );

    expect(prisma.restaurant.findFirst).toHaveBeenCalledWith({
      where: { id: 'restaurant-1', deletedAt: null },
      select: { id: true, tenantId: true, settings: true },
    });
    const updateCall = paymentsRepository.updateRestaurantSettings.mock
      .calls[0] as unknown as [
      string,
      RestaurantStripeSettingsUpdateArgs['data']['settings'],
    ];
    const settings = updateCall[1];
    expect(paymentsRepository.updateRestaurantSettings).toHaveBeenCalledWith(
      'restaurant-1',
      expect.any(Object),
    );
    expect(settings.payments.stripe).toEqual(
      expect.objectContaining({
        accountId: 'acct_new',
        payoutsEnabled: true,
        chargesEnabled: true,
        onboardingComplete: true,
        note: 'Connected',
        updatedBy: 'super-1',
      }),
    );
    expect(stripePaymentsService.createTransfer).not.toHaveBeenCalled();
    expect(result.data.stripe.accountId).toBe('acct_new');
  });

  it('rejects restaurant admin Stripe account updates', async () => {
    const { service, prisma } = makeService();

    await expect(
      service.updateRestaurantStripeAccount(
        {
          uid: 'admin-1',
          tid: 'tenant-1',
          role: UserRoleEnum.BUSINESS_ADMIN,
        } as never,
        'restaurant-1',
        { accountId: 'acct_new' },
      ),
    ).rejects.toThrow(
      'Only super admins can manage restaurant payment configuration',
    );
    expect(prisma.restaurant.findFirst).not.toHaveBeenCalled();
    expect(prisma.restaurant.update).not.toHaveBeenCalled();
  });

  it('routes the legacy Stripe transfer endpoint through wallet settlement', async () => {
    const { service } = makeService();
    const createProviderPayout = jest
      .spyOn(service, 'createRestaurantProviderPayout')
      .mockResolvedValue({
        data: { id: 'request-1' },
        message: 'Restaurant provider payout completed successfully',
      } as never);
    const user = {
      uid: 'super-1',
      role: UserRoleEnum.SUPER_ADMIN,
    } as never;

    await service.createRestaurantStripeTransfer(user, 'restaurant-1', {
      amount: 125.5,
      currency: 'EUR',
      description: 'Weekly payout',
      idempotencyKey: 'legacy-payout-1',
    });

    expect(createProviderPayout).toHaveBeenCalledWith(user, 'restaurant-1', {
      provider: RestaurantPayoutProvider.STRIPE,
      amount: 125.5,
      currency: 'EUR',
      description: 'Weekly payout',
      idempotencyKey: 'legacy-payout-1',
    });
  });

  it('fails closed when the legacy Stripe transfer key is missing', async () => {
    const { service } = makeService();
    const createProviderPayout = jest.spyOn(
      service,
      'createRestaurantProviderPayout',
    );

    await expect(
      service.createRestaurantStripeTransfer(
        { uid: 'super-1', role: UserRoleEnum.SUPER_ADMIN } as never,
        'restaurant-1',
        { amount: 125 } as never,
      ),
    ).rejects.toThrow(
      'A stable idempotency key is required for provider payouts',
    );
    expect(createProviderPayout).not.toHaveBeenCalled();
  });

  it('reuses the same logical payout after a lost legacy Stripe response', async () => {
    const { service } = makeService();
    const delivered = {
      data: { id: 'request-1', paymentReference: 'tr_123' },
      message: 'Restaurant provider payout completed successfully',
    };
    const createProviderPayout = jest
      .spyOn(service, 'createRestaurantProviderPayout')
      .mockResolvedValue(delivered as never);
    const user = {
      uid: 'super-1',
      role: UserRoleEnum.SUPER_ADMIN,
    } as never;
    const dto = {
      amount: 125,
      currency: 'EUR',
      idempotencyKey: 'response-loss-2026-11-20',
    };

    await service.createRestaurantStripeTransfer(user, 'restaurant-1', dto);
    const replay = await service.createRestaurantStripeTransfer(
      user,
      'restaurant-1',
      dto,
    );

    expect(createProviderPayout).toHaveBeenCalledTimes(2);
    expect(createProviderPayout).toHaveBeenNthCalledWith(
      1,
      user,
      'restaurant-1',
      expect.objectContaining({ idempotencyKey: dto.idempotencyKey }),
    );
    expect(createProviderPayout).toHaveBeenNthCalledWith(
      2,
      user,
      'restaurant-1',
      expect.objectContaining({ idempotencyKey: dto.idempotencyKey }),
    );
    expect(replay).toEqual(delivered);
  });

  it('debits the restaurant wallet when a platform-collected order is refunded', async () => {
    const {
      service,
      paymentsRepository,
      stripePaymentsService,
      transactionTx,
    } = makeService();

    paymentsRepository.findById.mockResolvedValue({
      id: 'payment-1',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      orderId: 'order-1',
      paymentMethod: PaymentMethod.STRIPE,
      type: PaymentTransactionType.CHARGE,
      status: PaymentStatus.PAID,
      amount: new Prisma.Decimal(23),
      currency: 'EUR',
      providerRef: 'pi_123',
      order: {
        id: 'order-1',
        restaurantId: 'restaurant-1',
        customerId: 'customer-1',
      },
    });
    paymentsRepository.sumSuccessfulRefunds.mockResolvedValue(
      new Prisma.Decimal(0),
    );
    paymentsRepository.create.mockResolvedValue({
      id: 'refund-1',
      status: PaymentStatus.REFUNDED,
    });
    transactionTx.restaurantWalletAccount.upsert.mockResolvedValue({
      id: 'wallet-1',
      balance: new Prisma.Decimal(23),
    });
    transactionTx.restaurantWalletTransaction.findUnique.mockImplementation(
      (args: { where: { paymentTransactionId: string } }) =>
        Promise.resolve(
          args.where.paymentTransactionId === 'payment-1'
            ? { id: 'wallet-credit-1' }
            : null,
        ),
    );

    await service.refund(
      {
        uid: 'super-admin-1',
        role: UserRoleEnum.SUPER_ADMIN,
      } as never,
      'payment-1',
      { amount: 10 },
    );

    expect(stripePaymentsService.refundPaymentIntent).toHaveBeenCalledWith(
      'pi_123',
      10,
      expect.objectContaining({ secretKey: 'sk_test_platform' }),
    );
    expect(transactionTx.restaurantWalletAccount.update).toHaveBeenCalledWith({
      where: { id: 'wallet-1' },
      data: { balance: { decrement: new Prisma.Decimal(10) } },
    });
    expect(
      transactionTx.restaurantWalletTransaction.create,
    ).toHaveBeenCalledWith({
      // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
      data: expect.objectContaining({
        paymentTransactionId: 'refund-1',
        type: RestaurantWalletTransactionType.REFUND_DEBIT,
        amount: new Prisma.Decimal(10),
        balanceAfter: new Prisma.Decimal(13),
        currency: 'EUR',
      }),
    });
  });

  it('completes a PayPal provider refund before recording it locally', async () => {
    const {
      service,
      paymentsRepository,
      paypalOrdersService,
      stripePaymentsService,
      transactionTx,
    } = makeService();

    paymentsRepository.findById.mockResolvedValue({
      id: 'payment-paypal-1',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      orderId: 'order-1',
      paymentMethod: PaymentMethod.PAYPAL,
      type: PaymentTransactionType.CHARGE,
      status: PaymentStatus.PAID,
      amount: new Prisma.Decimal(23),
      currency: 'EUR',
      providerRef: 'paypal-order-1',
      providerData: {
        purchase_units: [
          { payments: { captures: [{ id: 'paypal-capture-1' }] } },
        ],
      },
      order: {
        id: 'order-1',
        restaurantId: 'restaurant-1',
        customerId: 'customer-1',
      },
    });
    paymentsRepository.sumSuccessfulRefunds.mockResolvedValue(
      new Prisma.Decimal(0),
    );
    paypalOrdersService.refundCapture.mockResolvedValue({
      id: 'paypal-refund-1',
      status: 'COMPLETED',
      payload: { id: 'paypal-refund-1', status: 'COMPLETED' },
    });
    paymentsRepository.create.mockResolvedValue({
      id: 'refund-paypal-1',
      status: PaymentStatus.REFUNDED,
    });
    transactionTx.restaurantWalletAccount.upsert.mockResolvedValue({
      id: 'wallet-1',
      balance: new Prisma.Decimal(23),
    });
    transactionTx.restaurantWalletTransaction.findUnique.mockImplementation(
      (args: { where: { paymentTransactionId: string } }) =>
        Promise.resolve(
          args.where.paymentTransactionId === 'payment-paypal-1'
            ? { id: 'wallet-credit-1' }
            : null,
        ),
    );

    await service.refund(
      {
        uid: 'super-admin-1',
        role: UserRoleEnum.SUPER_ADMIN,
      } as never,
      'payment-paypal-1',
      { amount: 10 },
    );

    expect(paypalOrdersService.refundCapture).toHaveBeenCalledWith({
      captureId: 'paypal-capture-1',
      amount: 10,
      currency: 'EUR',
      // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
      idempotencyKey: expect.stringMatching(/^[a-f0-9]{32}$/),
      // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
      credentials: expect.objectContaining({
        clientId: 'paypal-platform-client',
        environment: PaypalPayoutEnvironment.SANDBOX,
      }),
    });
    expect(stripePaymentsService.refundPaymentIntent).not.toHaveBeenCalled();
    expect(paymentsRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        providerRef: 'paypal-refund-1',
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        providerData: expect.objectContaining({
          provider: 'paypal',
          captureId: 'paypal-capture-1',
        }),
      }),
      transactionTx,
    );
  });

  it('keeps local payment state unchanged when PayPal rejects a refund', async () => {
    const { service, paymentsRepository, paypalOrdersService, transactionTx } =
      makeService();

    paymentsRepository.findById.mockResolvedValue({
      id: 'payment-paypal-1',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      orderId: 'order-1',
      paymentMethod: PaymentMethod.PAYPAL,
      type: PaymentTransactionType.CHARGE,
      status: PaymentStatus.PAID,
      amount: new Prisma.Decimal(23),
      currency: 'EUR',
      providerRef: 'paypal-order-1',
      providerData: { captureId: 'paypal-capture-1' },
      order: {
        id: 'order-1',
        restaurantId: 'restaurant-1',
        customerId: 'customer-1',
      },
    });
    paymentsRepository.sumSuccessfulRefunds.mockResolvedValue(
      new Prisma.Decimal(0),
    );
    paypalOrdersService.refundCapture.mockRejectedValue(
      new Error('PayPal refund failed'),
    );

    await expect(
      service.refund(
        {
          uid: 'super-admin-1',
          role: UserRoleEnum.SUPER_ADMIN,
        } as never,
        'payment-paypal-1',
        { amount: 10 },
      ),
    ).rejects.toThrow('PayPal refund failed');

    expect(paymentsRepository.create).not.toHaveBeenCalled();
    expect(transactionTx.order.update).not.toHaveBeenCalled();
  });

  it('does not debit the restaurant wallet for cash order refunds', async () => {
    const { service, paymentsRepository, transactionTx } = makeService();

    paymentsRepository.findById.mockResolvedValue({
      id: 'payment-cash-1',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      orderId: 'order-1',
      paymentMethod: PaymentMethod.COD,
      type: PaymentTransactionType.CHARGE,
      status: PaymentStatus.PAID,
      amount: new Prisma.Decimal(23),
      currency: 'EUR',
      providerRef: null,
      order: {
        id: 'order-1',
        restaurantId: 'restaurant-1',
        customerId: 'customer-1',
      },
    });
    paymentsRepository.sumSuccessfulRefunds.mockResolvedValue(
      new Prisma.Decimal(0),
    );
    paymentsRepository.create.mockResolvedValue({
      id: 'refund-cash-1',
      status: PaymentStatus.REFUNDED,
    });

    await service.refund(
      {
        uid: 'super-admin-1',
        role: UserRoleEnum.SUPER_ADMIN,
      } as never,
      'payment-cash-1',
      { amount: 10 },
    );

    expect(transactionTx.restaurantWalletAccount.upsert).not.toHaveBeenCalled();
    expect(
      transactionTx.restaurantWalletTransaction.create,
    ).not.toHaveBeenCalled();
  });

  it('fetches restaurant payment management summary', async () => {
    const { service, prisma, paymentsRepository, stripePaymentsService } =
      makeService('development', {
        totalOrderAmount: 1400,
        platformCollectedAmount: 900,
        grossAmount: 900,
        platformCommissionAmount: 0,
        restaurantTransactionFeeAmount: 20,
        payoutPeriodSummary: {
          ordersCount: 4,
          totalOrderAmount: 1400,
          platformCollectedAmount: 900,
          platformHeldAmount: 900,
          platformCommissionNetAmount: 0,
          platformCommissionAmount: 0,
          platformCommissionTaxIncluded: true,
          restaurantTransactionFeeNetAmount: 20,
          restaurantTransactionFeeAmount: 20,
          restaurantTransactionFeesTaxIncluded: true,
          previousPayoutAmount: 0,
        },
        previousPayoutAmount: 0,
        totalDeductionsAmount: 130.9,
        restaurantPayoutAmount: 769.1,
        currency: 'PKR',
        activePlan: {
          subscriptionId: 'subscription-1',
          id: 'plan-1',
          name: 'Commission Plan',
          billingModel: 'COMMISSION',
          commissionType: 'PERCENTAGE',
          commissionPercentage: 10,
          commissionFixedAmount: 0,
          commissionCapAmount: null,
          vatPercentage: 19,
          payoutCycle: 'WEEKLY',
        },
      });
    prisma.restaurant.findFirst.mockResolvedValue({
      id: 'restaurant-1',
      tenantId: 'tenant-1',
      settings: {
        payments: {
          stripe: {
            accountId: 'acct_123',
            payoutsEnabled: true,
          },
          methods: {
            allowedPaymentMethods: ['COD', 'STRIPE', 'WALLET'],
            walletEnabled: true,
          },
        },
      },
    });
    prisma.restaurant.findUnique.mockResolvedValue({ settings: null });
    paymentsRepository.summarizeRestaurantTransactions.mockResolvedValue({
      paidCharges: {
        _sum: { amount: new Prisma.Decimal(1000) },
        _count: { _all: 4 },
      },
      pendingCharges: {
        _sum: { amount: new Prisma.Decimal(200) },
        _count: { _all: 1 },
      },
      failedCharges: {
        _sum: { amount: new Prisma.Decimal(50) },
        _count: { _all: 1 },
      },
      refundedAmount: {
        _sum: { amount: new Prisma.Decimal(100) },
        _count: { _all: 1 },
      },
      transactionCount: 7,
    });
    paymentsRepository.summarizeRestaurantWallets.mockResolvedValue({
      accountCount: 3,
      totalBalance: new Prisma.Decimal(250),
    });
    prisma.restaurantWalletAccount.upsert.mockResolvedValue({
      id: 'restaurant-wallet-1',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      balance: new Prisma.Decimal(900),
      currency: 'PKR',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    paymentsRepository.listRestaurantTransactions.mockResolvedValue({
      items: [{ id: 'payment-1' }],
      total: 1,
    });

    const result = await service.getRestaurantPaymentManagement(
      {
        uid: 'admin-1',
        tid: 'tenant-1',
        role: UserRoleEnum.BUSINESS_ADMIN,
      } as never,
      'restaurant-1',
      { page: 1, limit: 10, sortBy: 'createdAt', sortOrder: 'DESC' },
    );

    expect(
      paymentsRepository.summarizeRestaurantTransactions,
    ).toHaveBeenCalledWith('restaurant-1', undefined);
    expect(result.data.payments.summary).toEqual(
      expect.objectContaining({
        paidChargeAmount: 1000,
        refundedAmount: 100,
        estimatedAvailableBalance: 900,
      }),
    );
    expect(result.data.payments.wallet).toMatchObject({
      type: 'RESTAURANT_WALLET',
      balance: 900,
      ledgerBalance: 900,
      totalOrderAmount: 1400,
      platformCollectedAmount: 900,
      platformHeldAmount: 900,
      grossCollectedAmount: 900,
      restaurantTransactionFeeAmount: 20,
      restaurantTransactionFeesTaxIncluded: true,
      commissionLiabilityAmount: null,
      commissionLiabilityNetAmount: null,
      commissionTaxIncluded: null,
      vatPercentage: null,
      vatAmount: 0,
      billingMonth: null,
      payoutPeriod: null,
      billingPeriod: null,
      monthlyFeeAmount: null,
      monthlyFeeDeductedBefore: null,
      serviceFeeNetAmount: null,
      serviceFeeAmount: null,
      serviceFeeDeductedNetAmount: null,
      serviceFeeDeductedAmount: null,
      serviceFeeTaxIncluded: null,
      monthlyFeeDeductedThisMonth: null,
      monthlyFeeScheduledToDate: null,
      monthlyFeeDeductedAmount: 0,
      monthlyFeeVatAmount: 0,
      monthlyFeeOutstandingAmount: 0,
      monthlyFeeDueNextPayoutAmount: 0,
      monthlyFee: { dueNextPayoutAmount: 0 },
      previousPayoutAmount: 0,
      priorPeriodEligiblePayoutAmount: null,
      currentPeriodEligiblePayoutAmount: null,
      availabilityAdjustmentAmount: null,
      availabilityLimitingReason: null,
      totalDeductionsAmount: 130.9,
      currentPeriodNetContributionAmount: null,
      carryForwardAvailableAmount: null,
      availablePayoutBalance: 769.1,
      activePlan: {
        subscriptionId: 'subscription-1',
        id: 'plan-1',
        name: 'Commission Plan',
        billingModel: 'COMMISSION',
        commissionType: 'PERCENTAGE',
        commissionPercentage: 10,
        commissionFixedAmount: 0,
        commissionCapAmount: null,
        vatPercentage: 19,
        payoutCycle: 'WEEKLY',
      },
      payoutCycle: null,
      nextPayoutAt: null,
      currency: 'PKR',
      customerWalletExposure: {
        accountCount: 3,
        totalBalance: 250,
      },
    });
    expect(result.data.payments.methods.activePlatformMethods).toEqual([
      PaymentMethod.COD,
      PaymentMethod.STRIPE,
      PaymentMethod.WALLET,
    ]);
    expect(result.data.payments.stripe).toEqual(
      expect.objectContaining({
        accountId: 'acct_123',
        publishableKey: 'pk_test_123',
        configured: true,
      }),
    );
    expect(stripePaymentsService.createTransfer).not.toHaveBeenCalled();
  });

  it('updates restaurant payment method settings without clearing stripe settings', async () => {
    const { service, prisma, paymentsRepository } = makeService();
    prisma.restaurant.findFirst.mockResolvedValue({
      id: 'restaurant-1',
      tenantId: 'tenant-1',
      settings: {
        payments: {
          stripe: {
            accountId: 'acct_123',
            payoutsEnabled: true,
          },
          methods: {
            allowedPaymentMethods: ['COD'],
            customerPaymentMethods: [PaymentMethod.STRIPE],
            walletEnabled: false,
            note: 'Old note',
          },
        },
      },
    });

    const result = await service.updateRestaurantPaymentMethods(
      {
        uid: 'super-1',
        role: UserRoleEnum.SUPER_ADMIN,
      } as never,
      'restaurant-1',
      {
        allowedPaymentMethods: [
          PaymentMethod.COD,
          PaymentMethod.STRIPE,
          PaymentMethod.STRIPE,
        ],
        walletEnabled: false,
        note: 'Use cash and card',
      },
    );

    const updateCall = paymentsRepository.updateRestaurantSettings.mock
      .calls[0] as unknown as [
      string,
      RestaurantStripeSettingsUpdateArgs['data']['settings'],
    ];
    const settings = updateCall[1];
    expect(settings.payments.stripe).toEqual(
      expect.objectContaining({
        accountId: 'acct_123',
        payoutsEnabled: true,
      }),
    );
    expect(settings.payments.methods).toEqual(
      expect.objectContaining({
        allowedPaymentMethods: [PaymentMethod.COD, PaymentMethod.STRIPE],
        customerPaymentMethods: [PaymentMethod.COD, PaymentMethod.STRIPE],
        walletEnabled: false,
        note: 'Use cash and card',
        updatedBy: 'super-1',
      }),
    );
    expect(result.data.methods.allowedPaymentMethods).toEqual([
      PaymentMethod.COD,
      PaymentMethod.STRIPE,
    ]);
    expect(result.data.methods.customerPaymentMethods).toEqual([
      PaymentMethod.COD,
      PaymentMethod.STRIPE,
    ]);
  });

  it('lets a business admin choose the restaurant-wide customer methods', async () => {
    const { service, prisma } = makeService();
    prisma.restaurant.findFirst.mockResolvedValue({
      id: 'restaurant-1',
      tenantId: 'tenant-1',
      settings: {
        payments: {
          methods: {
            allowedPaymentMethods: [PaymentMethod.COD, PaymentMethod.STRIPE],
          },
        },
      },
    });

    const result = await service.updateRestaurantCustomerPaymentMethods(
      {
        uid: 'admin-1',
        tid: 'tenant-1',
        role: UserRoleEnum.BUSINESS_ADMIN,
      } as never,
      'restaurant-1',
      { customerPaymentMethods: [PaymentMethod.STRIPE] },
    );

    expect(result.data.methods.allowedPaymentMethods).toEqual([
      PaymentMethod.COD,
      PaymentMethod.STRIPE,
    ]);
    expect(result.data.methods.customerPaymentMethods).toEqual([
      PaymentMethod.STRIPE,
    ]);
  });

  it('rejects customer methods not assigned by Super Admin', async () => {
    const { service, prisma } = makeService();
    prisma.restaurant.findFirst.mockResolvedValue({
      id: 'restaurant-1',
      tenantId: 'tenant-1',
      settings: {
        payments: {
          methods: { allowedPaymentMethods: [PaymentMethod.COD] },
        },
      },
    });

    await expect(
      service.updateRestaurantCustomerPaymentMethods(
        {
          uid: 'admin-1',
          tid: 'tenant-1',
          role: UserRoleEnum.BUSINESS_ADMIN,
        } as never,
        'restaurant-1',
        { customerPaymentMethods: [PaymentMethod.PAYPAL] },
      ),
    ).rejects.toThrow(
      'Payment methods are not available to this restaurant: PAYPAL',
    );
    expect(prisma.restaurant.update).not.toHaveBeenCalled();
  });

  it('rejects restaurant payment methods that are inactive globally', async () => {
    const { service, prisma } = makeService();

    await expect(
      service.updateRestaurantPaymentMethods(
        {
          uid: 'super-1',
          role: UserRoleEnum.SUPER_ADMIN,
        } as never,
        'restaurant-1',
        {
          allowedPaymentMethods: [PaymentMethod.BANK_TRANSFER],
          walletEnabled: false,
        },
      ),
    ).rejects.toThrow(
      'Payment methods are not active on the platform: BANK_TRANSFER',
    );
    expect(prisma.restaurant.findFirst).not.toHaveBeenCalled();
    expect(prisma.restaurant.update).not.toHaveBeenCalled();
  });

  it('blocks a restaurant admin from updating payment methods', async () => {
    const { service, prisma } = makeService();
    prisma.restaurant.findFirst.mockResolvedValue({
      id: 'restaurant-1',
      tenantId: 'tenant-1',
      settings: {},
    });
    prisma.restaurant.update.mockImplementation(
      (args: RestaurantStripeSettingsUpdateArgs) =>
        Promise.resolve({
          id: args.where.id,
          settings: args.data.settings,
        }),
    );

    await expect(
      service.updateRestaurantPaymentMethods(
        {
          uid: 'admin-1',
          tid: 'tenant-1',
          role: UserRoleEnum.BUSINESS_ADMIN,
        } as never,
        'restaurant-1',
        {
          allowedPaymentMethods: [PaymentMethod.COD],
          walletEnabled: false,
        },
      ),
    ).rejects.toThrow('Only Super Admin can update restaurant payment methods');
    expect(prisma.restaurant.update).not.toHaveBeenCalled();
  });

  it('blocks Payment Settings staff from updating an assigned restaurant', async () => {
    const { service, prisma } = makeService();
    prisma.restaurant.findFirst.mockResolvedValue({
      id: 'restaurant-1',
      tenantId: 'tenant-1',
      settings: {},
    });
    prisma.restaurant.update.mockImplementation(
      (args: RestaurantStripeSettingsUpdateArgs) =>
        Promise.resolve({
          id: args.where.id,
          settings: args.data.settings,
        }),
    );

    await expect(
      service.updateRestaurantPaymentMethods(
        {
          uid: 'staff-1',
          tid: 'tenant-1',
          role: UserRoleEnum.STAFF,
          actorType: 'STAFF',
          restaurantAccess: {
            restaurantIds: ['restaurant-1'],
            allRestaurants: false,
          },
        },
        'restaurant-1',
        {
          allowedPaymentMethods: [PaymentMethod.COD],
          walletEnabled: false,
        },
      ),
    ).rejects.toThrow('Only Super Admin can update restaurant payment methods');
  });

  it('returns an explicit availability adjustment when available is below current-period eligibility', async () => {
    const nextPayoutAt = new Date('2026-07-08T00:00:00.000Z');
    const { service, prisma } = makeService('development', {
      grossAmount: 1000,
      totalOrderAmount: 1000,
      platformCollectedAmount: 800,
      platformCommissionNetAmount: 40,
      platformCommissionAmount: 47.6,
      restaurantTransactionFeeNetAmount: 10,
      restaurantTransactionFeeAmount: 11.9,
      taxRatePercentage: 19,
      payoutPeriodSummary: {
        ordersCount: 2,
        totalOrderAmount: 1000,
        platformCollectedAmount: 800,
        platformHeldAmount: 800,
        platformCommissionNetAmount: 40,
        platformCommissionAmount: 47.6,
        platformCommissionTaxIncluded: true,
        restaurantTransactionFeeNetAmount: 10,
        restaurantTransactionFeeAmount: 11.9,
        restaurantTransactionFeesTaxIncluded: true,
        previousPayoutAmount: 0,
      },
      monthlyFeeAmount: 159,
      monthlyFeeDeductedBefore: 39.75,
      serviceFeeNetAmount: 159,
      serviceFeeAmount: 189.21,
      serviceFeeDeductedNetAmount: 39.75,
      serviceFeeDeductedAmount: 47.3,
      serviceFeeTaxIncluded: true,
      monthlyFeeDeductedThisMonth: 39.75,
      priorPeriodEligiblePayoutAmount: 100,
      currentPeriodEligiblePayoutAmount: 740.5,
      availabilityAdjustmentAmount: -240.5,
      availabilityLimitingReason: 'LEDGER_BALANCE_LIMIT',
      availablePayoutAmount: 650,
      restaurantPayoutAmount: 600,
      currency: 'EUR',
      payoutCycle: PackagePayoutCycle.WEEKLY,
      payoutTimezone: 'Europe/Berlin',
      nextPayoutAt,
    });
    prisma.restaurant.findFirst.mockResolvedValue({
      id: 'restaurant-1',
      tenantId: 'tenant-1',
      settings: {
        payments: {
          payoutProviders: {
            configurations: {
              STRIPE: {
                provider: RestaurantPayoutProvider.STRIPE,
                enabled: true,
                approvedAt: '2026-06-01T00:00:00.000Z',
                approvedBy: 'super-admin-1',
                publicDetails: { accountId: 'acct_123' },
              },
            },
          },
        },
      },
    });
    prisma.restaurantWalletAccount.upsert.mockResolvedValue({
      id: 'wallet-1',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      balance: new Prisma.Decimal(1200),
      currency: 'EUR',
    });
    prisma.restaurantWalletTransaction.findMany.mockResolvedValue([]);
    prisma.walletAccount.aggregate.mockResolvedValue({
      _count: { _all: 3 },
      _sum: { balance: new Prisma.Decimal(125) },
    });
    prisma.automaticPayoutTransfer.findFirst.mockResolvedValue(null);

    const result = await service.getRestaurantWallet(
      { uid: 'admin-1', role: UserRoleEnum.SUPER_ADMIN } as never,
      'restaurant-1',
    );

    expect(result.data).toMatchObject({
      ledgerBalance: 1200,
      availablePayout: 650,
      customerWalletExposure: { accountCount: 3, totalBalance: 125 },
      carryForwardAvailableAmount: 100,
      priorPeriodEligiblePayoutAmount: 100,
      currentPeriodEligiblePayoutAmount: 740.5,
      availabilityAdjustmentAmount: -240.5,
      availabilityLimitingReason: 'LEDGER_BALANCE_LIMIT',
      payoutReconciliation: {
        priorPeriodEligibleAmount: 100,
        currentPeriodEligibleAmount: 740.5,
        availabilityAdjustmentAmount: -240.5,
        availablePayoutAmount: 650,
        limitingReason: 'LEDGER_BALANCE_LIMIT',
      },
      payoutCycle: PackagePayoutCycle.WEEKLY,
      payoutTimezone: 'Europe/Berlin',
      nextPayoutAt,
      automaticPayout: {
        enabled: true,
        provider: RestaurantPayoutProvider.STRIPE,
        status: 'READY',
        reason: null,
      },
      serviceFee: {
        configuredNetAmount: 159,
        deductedNetAmount: 39.75,
        deductedGrossAmount: 47.3,
        taxIncluded: true,
        deductedThisMonthAmount: 39.75,
      },
    });
    expect(prisma.restaurantWalletTransaction.findMany).toHaveBeenCalledWith({
      where: { walletAccountId: 'wallet-1' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 20,
    });
    expect(prisma.walletAccount.aggregate).toHaveBeenCalledTimes(1);
    expect(prisma.automaticPayoutTransfer.findFirst).toHaveBeenCalledTimes(1);
  });

  it('blocks Payment Settings staff outside assigned restaurants', async () => {
    const { service } = makeService();

    await expect(
      service.getRestaurantWallet(
        {
          uid: 'staff-1',
          tid: 'tenant-1',
          role: UserRoleEnum.STAFF,
          actorType: 'STAFF',
          restaurantAccess: {
            restaurantIds: ['restaurant-1'],
            allRestaurants: false,
          },
        },
        'restaurant-2',
      ),
    ).rejects.toThrow(
      'You cannot access resources outside your assigned restaurants',
    );
  });

  it('marks payment paid from stripe webhook success', async () => {
    const {
      service,
      stripePaymentsService,
      paymentsRepository,
      loyaltyWalletService,
      notificationsService,
    } = makeService();

    stripePaymentsService.constructWebhookEvent.mockReturnValue({
      type: 'payment_intent.succeeded',
      data: {
        object: {
          id: 'pi_123',
          metadata: { paymentTransactionId: 'payment-1' },
        },
      },
    });
    paymentsRepository.findByProviderRef.mockResolvedValue({
      id: 'payment-1',
      orderId: 'order-1',
      status: PaymentStatus.PENDING,
    });

    const result = await service.handleStripeWebhook(
      Buffer.from('{}'),
      'sig_123',
    );

    expect(paymentsRepository.updateStatus).toHaveBeenCalledWith(
      'payment-1',
      expect.objectContaining({
        status: PaymentStatus.PAID,
        providerRef: 'pi_123',
      }),
      expect.anything(),
    );
    expect(loyaltyWalletService.awardPointsForPaidOrder).toHaveBeenCalledWith(
      'order-1',
      'payment-1',
      'stripe:webhook',
    );
    expect(
      notificationsService.notifyPaymentStatusChanged,
    ).toHaveBeenCalledWith('payment-1');
    expect(result.received).toBe(true);
  });

  it('moves payment-pending Stripe order to placed after webhook success', async () => {
    const {
      service,
      prisma,
      stripePaymentsService,
      paymentsRepository,
      notificationsService,
    } = makeService();

    stripePaymentsService.constructWebhookEvent.mockReturnValue({
      type: 'payment_intent.succeeded',
      data: {
        object: {
          id: 'pi_pending_order_123',
          metadata: { paymentTransactionId: 'payment-1' },
        },
      },
    });
    paymentsRepository.findByProviderRef.mockResolvedValue({
      id: 'payment-1',
      orderId: 'order-1',
      status: PaymentStatus.PENDING,
    });
    prisma.order.findUnique.mockResolvedValue({
      status: OrderStatus.PAYMENT_PENDING,
      statusBeforeCancellation: null,
      cancelledByUserId: null,
      paymentStatus: PaymentStatus.PENDING,
      paymentMethod: PaymentMethod.STRIPE,
    });

    await service.handleStripeWebhook(Buffer.from('{}'), 'sig_123');

    expect(paymentsRepository.lockOrderPaymentForUpdate).toHaveBeenCalledWith(
      'order-1',
      'payment-1',
      expect.anything(),
    );
    expect(paymentsRepository.updateOrderState).toHaveBeenCalledWith(
      'order-1',
      {
        status: OrderStatus.PLACED,
        statusBeforeCancellation: null,
        cancelledAt: null,
        cancelledByUserId: null,
      },
      expect.anything(),
    );
    expect(notificationsService.notifyOrderPlaced).toHaveBeenCalledWith(
      'order-1',
    );
  });

  it.each([PaymentStatus.FAILED])(
    'places a provider-cancelled order after a %s Stripe attempt succeeds',
    async (priorPaymentStatus) => {
      const {
        service,
        prisma,
        stripePaymentsService,
        paymentsRepository,
        notificationsService,
      } = makeService();

      stripePaymentsService.constructWebhookEvent.mockReturnValue({
        type: 'payment_intent.succeeded',
        data: { object: { id: 'pi_retry_success' } },
      });
      paymentsRepository.findByProviderRef.mockResolvedValue({
        id: 'payment-retry',
        orderId: 'order-1',
        status: priorPaymentStatus,
      });
      prisma.order.findUnique.mockResolvedValue({
        status: OrderStatus.CANCELLED,
        statusBeforeCancellation: OrderStatus.PAYMENT_PENDING,
        cancelledByUserId: 'stripe:webhook',
        paymentStatus: priorPaymentStatus,
        paymentMethod: PaymentMethod.STRIPE,
      });

      await service.handleStripeWebhook(Buffer.from('{}'), 'sig_retry');

      expect(paymentsRepository.updateOrderPaymentStatus).toHaveBeenCalledWith(
        'order-1',
        PaymentStatus.PAID,
        expect.anything(),
      );
      expect(paymentsRepository.updateOrderState).toHaveBeenCalledWith(
        'order-1',
        {
          status: OrderStatus.PLACED,
          statusBeforeCancellation: null,
          cancelledAt: null,
          cancelledByUserId: null,
        },
        expect.anything(),
      );
      expect(notificationsService.notifyOrderPlaced).toHaveBeenCalledTimes(1);
    },
  );

  it('refunds a failed Stripe success when order benefits are no longer reserved', async () => {
    const {
      service,
      stripePaymentsService,
      paymentsRepository,
      loyaltyWalletService,
    } = makeService();
    const payment = {
      id: 'payment-unreserved',
      orderId: 'order-1',
      status: PaymentStatus.FAILED,
      paymentMethod: PaymentMethod.STRIPE,
      amount: new Prisma.Decimal(20),
      currency: 'EUR',
      providerRef: 'pi_unreserved',
      providerData: {},
      order: {
        id: 'order-1',
        status: OrderStatus.CANCELLED,
        statusBeforeCancellation: OrderStatus.PAYMENT_PENDING,
        cancelledByUserId: 'stripe:webhook',
        paymentStatus: PaymentStatus.FAILED,
        paymentMethod: PaymentMethod.STRIPE,
      },
    };
    stripePaymentsService.constructWebhookEvent.mockReturnValue({
      type: 'payment_intent.succeeded',
      data: { object: { id: payment.providerRef } },
    });
    paymentsRepository.findByProviderRef.mockResolvedValue(payment);
    paymentsRepository.lockOrderPaymentForUpdate.mockResolvedValue(payment);
    loyaltyWalletService.areOrderBenefitsReserved.mockResolvedValue(false);
    stripePaymentsService.refundPaymentIntent.mockResolvedValue({
      id: 're_unreserved',
    });
    paymentsRepository.updateStatus.mockResolvedValue({
      ...payment,
      status: PaymentStatus.REFUNDED,
    });

    await service.handleStripeWebhook(Buffer.from('{}'), 'sig_unreserved');

    const [, refundUpdate] = paymentsRepository.updateStatus.mock.calls.at(
      -1,
    ) as unknown as [
      string,
      { status: PaymentStatus; providerData: Record<string, unknown> },
    ];
    expect(refundUpdate.status).toBe(PaymentStatus.REFUNDED);
    expect(refundUpdate.providerData.automaticRefundReason).toBe(
      'BENEFITS_NOT_RESERVED',
    );
    expect(paymentsRepository.updateOrderPaymentStatus).toHaveBeenCalledWith(
      'order-1',
      PaymentStatus.REFUNDED,
      expect.anything(),
    );
  });

  it('refunds a failed Stripe attempt that succeeds after a newer retry', async () => {
    const {
      service,
      stripePaymentsService,
      paymentsRepository,
      notificationsService,
    } = makeService();
    const payment = {
      id: 'payment-superseded',
      orderId: 'order-1',
      status: PaymentStatus.FAILED,
      paymentMethod: PaymentMethod.STRIPE,
      amount: new Prisma.Decimal(25),
      currency: 'EUR',
      providerRef: 'pi_superseded',
      providerData: {},
      order: {
        id: 'order-1',
        status: OrderStatus.PAYMENT_PENDING,
        statusBeforeCancellation: null,
        cancelledByUserId: null,
        paymentStatus: PaymentStatus.PENDING,
        paymentMethod: PaymentMethod.STRIPE,
      },
    };
    stripePaymentsService.constructWebhookEvent.mockReturnValue({
      type: 'payment_intent.succeeded',
      data: { object: { id: payment.providerRef } },
    });
    paymentsRepository.findByProviderRef.mockResolvedValue(payment);
    paymentsRepository.lockOrderPaymentForUpdate.mockResolvedValue(payment);
    paymentsRepository.findPendingOnlineChargeByOrderId.mockResolvedValue({
      id: 'payment-new-retry',
    });
    stripePaymentsService.refundPaymentIntent.mockResolvedValue({
      id: 're_superseded',
      status: 'succeeded',
    });
    paymentsRepository.updateStatus.mockResolvedValue({
      ...payment,
      status: PaymentStatus.REFUNDED,
    });

    await service.handleStripeWebhook(Buffer.from('{}'), 'sig_superseded');

    expect(stripePaymentsService.refundPaymentIntent).toHaveBeenCalledWith(
      payment.providerRef,
      undefined,
      expect.anything(),
      expect.any(String),
    );
    const [, stripeRefundPayload] =
      paymentsRepository.updateStatus.mock.calls.at(-1) as unknown as [
        string,
        { status: PaymentStatus; providerData: Record<string, unknown> },
      ];
    expect(stripeRefundPayload.status).toBe(PaymentStatus.REFUNDED);
    expect(stripeRefundPayload.providerData.automaticRefundReason).toBe(
      'SUPERSEDED_ATTEMPT',
    );
    expect(paymentsRepository.updateOrderPaymentStatus).not.toHaveBeenCalled();
    expect(notificationsService.notifyOrderPlaced).not.toHaveBeenCalled();
  });

  it('marks a manually cancelled order refunded after a late Stripe capture so uncancel stays blocked', async () => {
    const {
      service,
      prisma,
      stripePaymentsService,
      paymentsRepository,
      notificationsService,
      loyaltyWalletService,
      transactionTx,
    } = makeService();
    let transactionActive = false;
    prisma.$transaction.mockImplementation(async (input: unknown) => {
      const callback = input as (tx: unknown) => Promise<unknown>;
      transactionActive = true;
      try {
        return await callback(transactionTx);
      } finally {
        transactionActive = false;
      }
    });

    stripePaymentsService.constructWebhookEvent.mockReturnValue({
      type: 'payment_intent.succeeded',
      data: { object: { id: 'pi_manual_cancel' } },
    });
    paymentsRepository.findByProviderRef.mockResolvedValue({
      id: 'payment-manual-cancel',
      orderId: 'order-1',
      status: PaymentStatus.PENDING,
      paymentMethod: PaymentMethod.STRIPE,
      amount: new Prisma.Decimal(25),
      currency: 'EUR',
      providerRef: 'pi_manual_cancel',
      providerData: {},
    });
    paymentsRepository.updateStatus.mockResolvedValue({
      id: 'payment-manual-cancel',
      status: PaymentStatus.REFUNDED,
    });
    stripePaymentsService.refundPaymentIntent.mockImplementation(() => {
      expect(transactionActive).toBe(false);
      return { id: 're_manual_cancel', status: 'succeeded' };
    });
    prisma.order.findUnique.mockResolvedValue({
      status: OrderStatus.CANCELLED,
      statusBeforeCancellation: OrderStatus.PLACED,
      cancelledByUserId: 'customer-1',
      paymentStatus: PaymentStatus.CANCELLED,
      paymentMethod: PaymentMethod.STRIPE,
    });

    await service.handleStripeWebhook(Buffer.from('{}'), 'sig_manual');

    expect(stripePaymentsService.refundPaymentIntent).toHaveBeenCalledWith(
      'pi_manual_cancel',
      undefined,
      expect.anything(),
      expect.any(String),
    );
    expect(paymentsRepository.updateStatus).toHaveBeenCalledWith(
      'payment-manual-cancel',
      expect.objectContaining({
        status: PaymentStatus.REFUNDED,
        note: 'Captured Stripe payment automatically refunded',
      }),
      expect.anything(),
    );
    expect(
      paymentsRepository.findPaidChargeByOrderIdExcluding,
    ).toHaveBeenCalledWith('order-1', 'payment-manual-cancel', transactionTx);
    expect(paymentsRepository.updateOrderPaymentStatus).toHaveBeenCalledWith(
      'order-1',
      PaymentStatus.REFUNDED,
      transactionTx,
    );
    expect(paymentsRepository.updateOrderState).not.toHaveBeenCalled();
    expect(loyaltyWalletService.restoreOrderBenefits).not.toHaveBeenCalled();
    expect(notificationsService.notifyOrderPlaced).not.toHaveBeenCalled();
  });

  it('keeps a late Stripe payment retryable when provider refund fails', async () => {
    const {
      service,
      prisma,
      stripePaymentsService,
      paymentsRepository,
      notificationsService,
    } = makeService();
    stripePaymentsService.constructWebhookEvent.mockReturnValue({
      type: 'payment_intent.succeeded',
      data: { object: { id: 'pi_refund_retry' } },
    });
    paymentsRepository.findByProviderRef.mockResolvedValue({
      id: 'payment-refund-retry',
      orderId: 'order-1',
      status: PaymentStatus.PENDING,
      paymentMethod: PaymentMethod.STRIPE,
      amount: new Prisma.Decimal(25),
      currency: 'EUR',
      providerData: {},
    });
    prisma.order.findUnique.mockResolvedValue({
      id: 'order-1',
      status: OrderStatus.CANCELLED,
      statusBeforeCancellation: OrderStatus.PLACED,
      cancelledByUserId: 'customer-1',
      paymentStatus: PaymentStatus.CANCELLED,
      paymentMethod: PaymentMethod.STRIPE,
    });
    stripePaymentsService.refundPaymentIntent.mockRejectedValue(
      new Error('temporary Stripe outage'),
    );

    await expect(
      service.handleStripeWebhook(Buffer.from('{}'), 'sig_refund_retry'),
    ).rejects.toThrow('temporary Stripe outage');

    expect(paymentsRepository.updateStatus).not.toHaveBeenCalled();
    expect(paymentsRepository.updateOrderPaymentStatus).not.toHaveBeenCalled();
    expect(
      notificationsService.notifyPaymentStatusChanged,
    ).not.toHaveBeenCalled();
  });

  it.each(['payment_intent.payment_failed', 'payment_intent.canceled'])(
    'ignores stale %s callbacks after a retry has paid the order',
    async (eventType) => {
      const {
        service,
        stripePaymentsService,
        paymentsRepository,
        notificationsService,
        loyaltyWalletService,
        transactionTx,
      } = makeService();

      stripePaymentsService.constructWebhookEvent.mockReturnValue({
        type: eventType,
        data: { object: { id: 'pi_old_attempt' } },
      });
      paymentsRepository.findByProviderRef.mockResolvedValue({
        id: 'payment-old-attempt',
        orderId: 'order-1',
        status: PaymentStatus.FAILED,
      });
      transactionTx.order.findUnique.mockResolvedValue({
        status: OrderStatus.PLACED,
        paymentStatus: PaymentStatus.PAID,
        cancelledByUserId: null,
      });

      await service.handleStripeWebhook(Buffer.from('{}'), 'sig_stale');

      expect(paymentsRepository.updateStatus).not.toHaveBeenCalled();
      expect(
        paymentsRepository.updateOrderPaymentStatus,
      ).not.toHaveBeenCalled();
      expect(paymentsRepository.updateOrderState).not.toHaveBeenCalled();
      expect(loyaltyWalletService.restoreOrderBenefits).not.toHaveBeenCalled();
      expect(
        notificationsService.notifyPaymentStatusChanged,
      ).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['payment_intent.payment_failed', PaymentStatus.FAILED],
    ['payment_intent.canceled', PaymentStatus.CANCELLED],
  ])(
    'ignores delayed duplicate %s callbacks from superseded terminal attempts',
    async (eventType, previousStatus) => {
      const {
        service,
        stripePaymentsService,
        paymentsRepository,
        notificationsService,
        loyaltyWalletService,
      } = makeService();

      stripePaymentsService.constructWebhookEvent.mockReturnValue({
        type: eventType,
        data: { object: { id: 'pi_superseded_terminal' } },
      });
      paymentsRepository.findByProviderRef.mockResolvedValue({
        id: 'payment-superseded-terminal',
        orderId: 'order-1',
        status: previousStatus,
        order: {
          id: 'order-1',
          status: OrderStatus.PAYMENT_PENDING,
          paymentStatus: PaymentStatus.PENDING,
          paymentMethod: PaymentMethod.STRIPE,
          cancelledByUserId: null,
        },
      });

      await service.handleStripeWebhook(Buffer.from('{}'), 'sig_delayed');

      expect(paymentsRepository.updateStatus).not.toHaveBeenCalled();
      expect(
        paymentsRepository.updateOrderPaymentStatus,
      ).not.toHaveBeenCalled();
      expect(paymentsRepository.updateOrderState).not.toHaveBeenCalled();
      expect(loyaltyWalletService.restoreOrderBenefits).not.toHaveBeenCalled();
      expect(
        notificationsService.notifyPaymentStatusChanged,
      ).not.toHaveBeenCalled();
    },
  );

  it('lets success win before a locked pending-attempt failure callback', async () => {
    const {
      service,
      stripePaymentsService,
      paymentsRepository,
      notificationsService,
      loyaltyWalletService,
    } = makeService();

    stripePaymentsService.constructWebhookEvent.mockReturnValue({
      type: 'payment_intent.payment_failed',
      data: { object: { id: 'pi_failure_after_success' } },
    });
    paymentsRepository.findByProviderRef.mockResolvedValue({
      id: 'payment-failure-after-success',
      orderId: 'order-1',
      status: PaymentStatus.PENDING,
    });
    paymentsRepository.lockOrderPaymentForUpdate.mockResolvedValue({
      id: 'payment-failure-after-success',
      status: PaymentStatus.PENDING,
      order: {
        id: 'order-1',
        status: OrderStatus.PLACED,
        paymentStatus: PaymentStatus.PAID,
        paymentMethod: PaymentMethod.STRIPE,
        cancelledByUserId: null,
      },
    });

    await service.handleStripeWebhook(Buffer.from('{}'), 'sig_after_success');

    expect(paymentsRepository.updateStatus).not.toHaveBeenCalled();
    expect(paymentsRepository.updateOrderPaymentStatus).not.toHaveBeenCalled();
    expect(loyaltyWalletService.restoreOrderBenefits).not.toHaveBeenCalled();
    expect(
      notificationsService.notifyPaymentStatusChanged,
    ).not.toHaveBeenCalled();
  });

  it('restores benefits inside the locked failure transaction', async () => {
    const {
      service,
      prisma,
      stripePaymentsService,
      paymentsRepository,
      loyaltyWalletService,
      transactionTx,
    } = makeService();
    let transactionActive = false;
    prisma.$transaction.mockImplementation(async (input: unknown) => {
      transactionActive = true;
      try {
        return await (input as (tx: unknown) => Promise<unknown>)(
          transactionTx,
        );
      } finally {
        transactionActive = false;
      }
    });
    stripePaymentsService.constructWebhookEvent.mockReturnValue({
      type: 'payment_intent.payment_failed',
      data: { object: { id: 'pi_atomic_failure' } },
    });
    paymentsRepository.findByProviderRef.mockResolvedValue({
      id: 'payment-atomic-failure',
      orderId: 'order-1',
      status: PaymentStatus.PENDING,
    });
    paymentsRepository.updateStatus.mockResolvedValue({
      id: 'payment-atomic-failure',
      status: PaymentStatus.FAILED,
    });
    loyaltyWalletService.restoreOrderBenefits.mockImplementation(() => {
      expect(transactionActive).toBe(true);
    });

    await service.handleStripeWebhook(Buffer.from('{}'), 'sig_atomic');

    expect(loyaltyWalletService.restoreOrderBenefits).toHaveBeenCalledWith(
      'order-1',
      'PAYMENT_REVERSAL',
      'stripe:webhook',
      transactionTx,
    );
  });

  it('settles and notifies only once for a duplicate Stripe success callback', async () => {
    const {
      service,
      prisma,
      stripePaymentsService,
      paymentsRepository,
      notificationsService,
      loyaltyWalletService,
    } = makeService();

    stripePaymentsService.constructWebhookEvent.mockReturnValue({
      type: 'payment_intent.succeeded',
      data: { object: { id: 'pi_duplicate_success' } },
    });
    paymentsRepository.findByProviderRef
      .mockResolvedValueOnce({
        id: 'payment-duplicate',
        orderId: 'order-1',
        status: PaymentStatus.PENDING,
      })
      .mockResolvedValueOnce({
        id: 'payment-duplicate',
        orderId: 'order-1',
        status: PaymentStatus.PAID,
      });
    prisma.order.findUnique.mockResolvedValue({
      status: OrderStatus.PAYMENT_PENDING,
      statusBeforeCancellation: null,
      cancelledByUserId: null,
      paymentStatus: PaymentStatus.PENDING,
      paymentMethod: PaymentMethod.STRIPE,
    });

    await service.handleStripeWebhook(Buffer.from('{}'), 'sig_duplicate');
    await service.handleStripeWebhook(Buffer.from('{}'), 'sig_duplicate');

    expect(paymentsRepository.updateStatus).toHaveBeenCalledTimes(1);
    expect(paymentsRepository.updateOrderPaymentStatus).toHaveBeenCalledTimes(
      1,
    );
    expect(notificationsService.notifyOrderPlaced).toHaveBeenCalledTimes(1);
    expect(
      notificationsService.notifyPaymentStatusChanged,
    ).toHaveBeenCalledTimes(1);
    expect(loyaltyWalletService.awardPointsForPaidOrder).toHaveBeenCalledTimes(
      1,
    );
  });

  it('keeps an order paid when a different Stripe loser attempt is refunded', async () => {
    const {
      service,
      prisma,
      stripePaymentsService,
      paymentsRepository,
      loyaltyWalletService,
    } = makeService();
    stripePaymentsService.constructWebhookEvent.mockReturnValue({
      type: 'payment_intent.succeeded',
      data: { object: { id: 'pi_late_attempt' } },
    });
    paymentsRepository.findByProviderRef.mockResolvedValue({
      id: 'payment-late',
      orderId: 'order-1',
      status: PaymentStatus.PENDING,
      paymentMethod: PaymentMethod.STRIPE,
      amount: new Prisma.Decimal(20),
      currency: 'EUR',
      providerData: {},
    });
    prisma.order.findUnique.mockResolvedValue({
      id: 'order-1',
      status: OrderStatus.PLACED,
      paymentStatus: PaymentStatus.PAID,
      paymentMethod: PaymentMethod.STRIPE,
      cancelledByUserId: null,
    });
    stripePaymentsService.refundPaymentIntent.mockResolvedValue({
      id: 're_late',
    });
    paymentsRepository.updateStatus.mockResolvedValue({
      id: 'payment-late',
      status: PaymentStatus.REFUNDED,
    });

    await service.handleStripeWebhook(Buffer.from('{}'), 'sig_late');

    expect(stripePaymentsService.refundPaymentIntent).toHaveBeenCalledWith(
      'pi_late_attempt',
      undefined,
      expect.anything(),
      expect.any(String),
    );
    expect(
      paymentsRepository.findPaidChargeByOrderIdExcluding,
    ).not.toHaveBeenCalled();
    expect(paymentsRepository.updateOrderPaymentStatus).not.toHaveBeenCalled();
    expect(loyaltyWalletService.awardPointsForPaidOrder).not.toHaveBeenCalled();
  });

  it('refunds a PayPal attempt superseded while capture is in flight', async () => {
    const { service, paymentsRepository, paypalOrdersService } = makeService();
    const payment = {
      id: 'payment-old',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      orderId: 'order-1',
      paymentMethod: PaymentMethod.PAYPAL,
      type: PaymentTransactionType.CHARGE,
      status: PaymentStatus.PENDING,
      amount: new Prisma.Decimal(25),
      currency: 'EUR',
      providerRef: 'paypal-old',
      providerData: {},
      order: {
        id: 'order-1',
        customerId: 'customer-1',
        restaurantId: 'restaurant-1',
        branchId: 'branch-1',
        totalAmount: new Prisma.Decimal(25),
        paymentStatus: PaymentStatus.PENDING,
        paymentMethod: PaymentMethod.PAYPAL,
        status: OrderStatus.PAYMENT_PENDING,
        statusBeforeCancellation: null,
        cancelledByUserId: null,
      },
    };
    paymentsRepository.findByProviderRef.mockResolvedValue(payment);
    paymentsRepository.lockOrderPaymentForUpdate
      .mockResolvedValueOnce(payment)
      .mockResolvedValueOnce({ ...payment, status: PaymentStatus.CANCELLED })
      .mockResolvedValueOnce({ ...payment, status: PaymentStatus.CANCELLED });
    paypalOrdersService.captureOrder.mockResolvedValue({
      status: 'COMPLETED',
      customId: payment.id,
      captureId: 'capture-old',
      amount: '25.00',
      currency: 'EUR',
      payload: { status: 'COMPLETED' },
    });
    paypalOrdersService.refundCapture.mockResolvedValue({
      payload: { id: 'refund-old', status: 'COMPLETED' },
    });
    paymentsRepository.updateStatus.mockResolvedValue({
      ...payment,
      status: PaymentStatus.REFUNDED,
    });

    await expect(
      service.capturePaypalOrder(
        {
          uid: 'customer-1',
          rid: 'restaurant-1',
          role: UserRoleEnum.CUSTOMER,
        } as never,
        payment.orderId,
        { paypalOrderId: payment.providerRef },
      ),
    ).rejects.toThrow(
      'Captured PayPal payment was refunded because the order cannot be settled',
    );

    expect(paypalOrdersService.refundCapture).toHaveBeenCalledTimes(1);
    const [, paypalRefundPayload] =
      paymentsRepository.updateStatus.mock.calls.at(-1) as unknown as [
        string,
        { status: PaymentStatus; providerData: Record<string, unknown> },
      ];
    expect(paypalRefundPayload.status).toBe(PaymentStatus.REFUNDED);
    expect(paypalRefundPayload.providerData.automaticRefundReason).toBe(
      'SUPERSEDED_ATTEMPT',
    );
    expect(paymentsRepository.updateOrderPaymentStatus).not.toHaveBeenCalled();
  });

  it('rejects and refunds a captured PayPal provider identity mismatch', async () => {
    const { service, paymentsRepository, paypalOrdersService } = makeService();
    const payment = {
      id: 'payment-mismatch',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      orderId: 'order-1',
      paymentMethod: PaymentMethod.PAYPAL,
      type: PaymentTransactionType.CHARGE,
      status: PaymentStatus.PENDING,
      amount: new Prisma.Decimal(25),
      currency: 'EUR',
      providerRef: 'paypal-callback',
      providerData: {},
      order: {
        id: 'order-1',
        customerId: 'customer-1',
        restaurantId: 'restaurant-1',
        branchId: 'branch-1',
        totalAmount: new Prisma.Decimal(25),
        paymentStatus: PaymentStatus.PENDING,
        paymentMethod: PaymentMethod.PAYPAL,
        status: OrderStatus.PAYMENT_PENDING,
        statusBeforeCancellation: null,
        cancelledByUserId: null,
      },
    };
    paymentsRepository.findByProviderRef.mockResolvedValue(payment);
    paymentsRepository.lockOrderPaymentForUpdate
      .mockResolvedValueOnce({ ...payment, providerRef: 'paypal-other' })
      .mockResolvedValueOnce({ ...payment, providerRef: 'paypal-other' });
    paypalOrdersService.retrieveOrder.mockResolvedValue({
      status: 'COMPLETED',
      captureId: 'capture-mismatch',
      amount: '25.00',
      currency: 'EUR',
      payload: { status: 'COMPLETED' },
    });
    paypalOrdersService.refundCapture.mockResolvedValue({
      payload: { id: 'refund-mismatch', status: 'COMPLETED' },
    });
    paymentsRepository.updateStatus.mockResolvedValue({
      ...payment,
      status: PaymentStatus.REFUNDED,
    });

    await expect(
      service.capturePaypalOrder(
        {
          uid: 'customer-1',
          rid: 'restaurant-1',
          role: UserRoleEnum.CUSTOMER,
        } as never,
        payment.orderId,
        { paypalOrderId: payment.providerRef },
      ),
    ).rejects.toThrow(
      'Captured PayPal payment was refunded because the order cannot be settled',
    );

    expect(paypalOrdersService.captureOrder).not.toHaveBeenCalled();
    expect(paypalOrdersService.refundCapture).toHaveBeenCalledTimes(1);
    const [, mismatchRefundPayload] =
      paymentsRepository.updateStatus.mock.calls.at(-1) as unknown as [
        string,
        { providerData: Record<string, unknown> },
      ];
    expect(mismatchRefundPayload.providerData.automaticRefundReason).toBe(
      'SUPERSEDED_ATTEMPT',
    );
  });

  it('does not capture and refunds an already captured PayPal order after manual cancellation', async () => {
    const {
      service,
      paymentsRepository,
      paypalOrdersService,
      prisma,
      transactionTx,
    } = makeService();
    let transactionActive = false;
    prisma.$transaction.mockImplementation(async (input: unknown) => {
      const callback = input as (tx: unknown) => Promise<unknown>;
      transactionActive = true;
      try {
        return await callback(transactionTx);
      } finally {
        transactionActive = false;
      }
    });
    const payment = {
      id: 'payment-paypal-late',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      orderId: 'order-1',
      paymentMethod: PaymentMethod.PAYPAL,
      type: PaymentTransactionType.CHARGE,
      status: PaymentStatus.PENDING,
      amount: new Prisma.Decimal(25),
      currency: 'EUR',
      providerRef: 'paypal-order-late',
      providerData: {},
      order: {
        id: 'order-1',
        customerId: 'customer-1',
        restaurantId: 'restaurant-1',
        branchId: 'branch-1',
        totalAmount: new Prisma.Decimal(25),
        paymentStatus: PaymentStatus.CANCELLED,
        paymentMethod: PaymentMethod.PAYPAL,
        status: OrderStatus.CANCELLED,
        statusBeforeCancellation: OrderStatus.PAYMENT_PENDING,
        cancelledByUserId: 'customer-1',
      },
    };
    paymentsRepository.findByProviderRef.mockResolvedValue(payment);
    prisma.order.findUnique.mockResolvedValue(payment.order);
    paypalOrdersService.retrieveOrder.mockImplementation(() => {
      expect(transactionActive).toBe(false);
      return {
        status: 'COMPLETED',
        captureId: 'capture-late',
        amount: '25.00',
        currency: 'EUR',
      };
    });
    paypalOrdersService.refundCapture.mockImplementation(() => {
      expect(transactionActive).toBe(false);
      return {
        id: 'refund-late',
        status: 'COMPLETED',
        payload: { id: 'refund-late', status: 'COMPLETED' },
      };
    });
    paymentsRepository.updateStatus.mockResolvedValue({
      id: payment.id,
      status: PaymentStatus.REFUNDED,
    });

    await expect(
      service.capturePaypalOrder(
        {
          uid: 'customer-1',
          rid: 'restaurant-1',
          role: UserRoleEnum.CUSTOMER,
        } as never,
        'order-1',
        { paypalOrderId: 'paypal-order-late' },
      ),
    ).rejects.toThrow('Captured PayPal payment was refunded');

    expect(paypalOrdersService.captureOrder).not.toHaveBeenCalled();
    expect(paypalOrdersService.refundCapture).toHaveBeenCalledWith(
      expect.objectContaining({
        captureId: 'capture-late',
        amount: 25,
        currency: 'EUR',
        idempotencyKey: expect.any(String) as string,
      }),
    );
    expect(
      paymentsRepository.findPaidChargeByOrderIdExcluding,
    ).toHaveBeenCalledWith('order-1', 'payment-paypal-late', transactionTx);
    expect(paymentsRepository.updateOrderPaymentStatus).toHaveBeenCalledWith(
      'order-1',
      PaymentStatus.REFUNDED,
      transactionTx,
    );
    expect(paymentsRepository.updateOrderState).not.toHaveBeenCalled();
  });

  it('marks subscription paid from stripe webhook success', async () => {
    const {
      service,
      stripePaymentsService,
      paymentsRepository,
      notificationsService,
      transactionTx,
    } = makeService();

    stripePaymentsService.constructWebhookEvent.mockReturnValue({
      type: 'payment_intent.succeeded',
      data: {
        object: {
          id: 'pi_subscription_123',
        },
      },
    });
    paymentsRepository.findByProviderRef.mockResolvedValue({
      id: 'payment-subscription-1',
      orderId: null,
      status: PaymentStatus.PENDING,
      providerData: {
        target: 'TENANT_SUBSCRIPTION',
        subscriptionId: 'subscription-1',
      },
    });

    const result = await service.handleStripeWebhook(
      Buffer.from('{}'),
      'sig_123',
    );

    expect(paymentsRepository.updateStatus).toHaveBeenCalledWith(
      'payment-subscription-1',
      expect.objectContaining({
        status: PaymentStatus.PAID,
        providerRef: 'pi_subscription_123',
      }),
      expect.anything(),
    );
    expect(transactionTx.tenantSubscription.update).toHaveBeenCalledWith({
      where: { id: 'subscription-1' },
      data: {
        paymentStatus: PaymentStatus.PAID,
        status: 'ACTIVE',
        updatedBy: 'stripe:webhook',
      },
    });
    expect(
      notificationsService.notifyPaymentStatusChanged,
    ).toHaveBeenCalledWith('payment-subscription-1');
    expect(result.received).toBe(true);
  });

  it('fulfills a guest gift card and emails the recipient after Stripe success', async () => {
    const {
      service,
      stripePaymentsService,
      paymentsRepository,
      notificationsService,
      transactionTx,
      mailerService,
    } = makeService();
    const pendingPayment = {
      id: 'payment-gift-1',
      orderId: null,
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      amount: new Prisma.Decimal(50),
      currency: 'EUR',
      providerRef: 'pi_gift_123',
      providerData: {
        target: 'GUEST_GIFT_CARD_PURCHASE',
        buyerEmail: 'buyer@example.com',
        buyerName: 'Buyer Name',
        recipientEmail: 'recipient@example.com',
        title: 'Birthday',
        message: 'Enjoy your meal',
      },
      status: PaymentStatus.PENDING,
    };
    const fulfilledPayment = {
      ...pendingPayment,
      status: PaymentStatus.PAID,
      providerData: {
        ...pendingPayment.providerData,
        giftCardId: 'gift-card-1',
        giftCardCode: 'GIFT-ABC123',
      },
      processedAt: new Date('2026-07-30T10:00:00.000Z'),
    };

    stripePaymentsService.constructWebhookEvent.mockReturnValue({
      type: 'payment_intent.succeeded',
      data: { object: { id: 'pi_gift_123' } },
    });
    paymentsRepository.findByProviderRef
      .mockResolvedValueOnce(pendingPayment)
      .mockResolvedValueOnce(fulfilledPayment);
    transactionTx.coupon.create.mockResolvedValue({ id: 'gift-card-1' });

    await service.handleStripeWebhook(Buffer.from('{}'), 'sig_123');

    expect(transactionTx.coupon.create).toHaveBeenCalledTimes(1);
    expect(mailerService.sendTransactionalEmail).toHaveBeenCalledWith(
      'recipient@example.com',
      expect.objectContaining({
        template: 'giftCard',
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        variables: expect.objectContaining({
          code: 'GIFT-ABC123',
        }),
      }),
    );
    expect(paymentsRepository.updateStatus).toHaveBeenLastCalledWith(
      'payment-gift-1',
      expect.objectContaining({
        status: PaymentStatus.PAID,
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        providerData: expect.objectContaining({
          giftCardEmailRecipient: 'recipient@example.com',
          // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
          giftCardEmailSentAt: expect.any(String),
        }),
      }),
    );
    expect(
      notificationsService.notifyPaymentStatusChanged,
    ).toHaveBeenCalledWith('payment-gift-1');
  });

  it('retries only gift-card email delivery for an already fulfilled payment', async () => {
    const {
      service,
      stripePaymentsService,
      paymentsRepository,
      transactionTx,
      mailerService,
    } = makeService();

    stripePaymentsService.constructWebhookEvent.mockReturnValue({
      type: 'payment_intent.succeeded',
      data: { object: { id: 'pi_gift_retry' } },
    });
    paymentsRepository.findByProviderRef.mockResolvedValue({
      id: 'payment-gift-retry',
      orderId: null,
      amount: new Prisma.Decimal(25),
      currency: 'EUR',
      providerRef: 'pi_gift_retry',
      providerData: {
        target: 'GUEST_GIFT_CARD_PURCHASE',
        buyerEmail: 'buyer@example.com',
        recipientEmail: 'recipient@example.com',
        giftCardId: 'gift-card-existing',
        giftCardCode: 'GIFT-EXISTING',
      },
      status: PaymentStatus.PAID,
      processedAt: new Date('2026-07-30T10:00:00.000Z'),
    });

    await service.handleStripeWebhook(Buffer.from('{}'), 'sig_123');

    expect(transactionTx.coupon.create).not.toHaveBeenCalled();
    expect(mailerService.sendTransactionalEmail).toHaveBeenCalledWith(
      'recipient@example.com',
      expect.objectContaining({
        template: 'giftCard',
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        variables: expect.objectContaining({
          code: 'GIFT-EXISTING',
        }),
      }),
    );
  });

  it('marks subscription failed from stripe webhook failure', async () => {
    const {
      service,
      stripePaymentsService,
      paymentsRepository,
      transactionTx,
    } = makeService();

    stripePaymentsService.constructWebhookEvent.mockReturnValue({
      type: 'payment_intent.payment_failed',
      data: {
        object: {
          id: 'pi_subscription_123',
        },
      },
    });
    paymentsRepository.findByProviderRef.mockResolvedValue({
      id: 'payment-subscription-1',
      orderId: null,
      status: PaymentStatus.PENDING,
      providerData: {
        target: 'TENANT_SUBSCRIPTION',
        subscriptionId: 'subscription-1',
      },
    });

    const result = await service.handleStripeWebhook(
      Buffer.from('{}'),
      'sig_123',
    );

    expect(paymentsRepository.updateStatus).toHaveBeenCalledWith(
      'payment-subscription-1',
      expect.objectContaining({
        status: PaymentStatus.FAILED,
        note: 'Stripe payment failed',
      }),
      expect.anything(),
    );
    expect(transactionTx.tenantSubscription.update).toHaveBeenCalledWith({
      where: { id: 'subscription-1' },
      data: {
        paymentStatus: PaymentStatus.FAILED,
        updatedBy: 'stripe:webhook',
      },
    });
    expect(result.received).toBe(true);
  });

  it('credits wallet from stripe webhook success for top-up payments', async () => {
    const {
      service,
      stripePaymentsService,
      paymentsRepository,
      loyaltyWalletService,
    } = makeService();

    stripePaymentsService.constructWebhookEvent.mockReturnValue({
      type: 'payment_intent.succeeded',
      data: {
        object: {
          id: 'pi_wallet_123',
        },
      },
    });
    paymentsRepository.findByProviderRef.mockResolvedValue({
      id: 'payment-wallet-1',
      orderId: null,
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      amount: new Prisma.Decimal(500),
      providerData: {
        customerId: 'customer-1',
        target: 'WALLET_TOP_UP',
      },
      status: PaymentStatus.PENDING,
    });

    const result = await service.handleStripeWebhook(
      Buffer.from('{}'),
      'sig_123',
    );

    expect(loyaltyWalletService.applyWalletTopUp).toHaveBeenCalledWith(
      {
        customerId: 'customer-1',
        tenantId: 'tenant-1',
        restaurantId: 'restaurant-1',
        branchId: 'branch-1',
      },
      500,
      'payment-wallet-1',
      'Wallet top-up via Stripe',
      'stripe:webhook',
    );
    expect(result.received).toBe(true);
  });

  it('creates wallet top-up even when customer is not tied to a branch', async () => {
    const { service, prisma, paymentsRepository, stripePaymentsService } =
      makeService();

    prisma.branch.findFirst.mockResolvedValue({
      id: 'branch-main-1',
    });
    prisma.restaurant.findUnique.mockResolvedValue({
      settings: { currency: 'USD' },
    });
    paymentsRepository.createUnchecked.mockResolvedValue({
      id: 'payment-wallet-1',
      providerData: {},
    });
    stripePaymentsService.createPaymentIntent.mockResolvedValue({
      id: 'pi_wallet_123',
      client_secret: 'pi_wallet_123_secret',
    });
    paymentsRepository.updateStatus.mockResolvedValue({
      id: 'payment-wallet-1',
      providerRef: 'pi_wallet_123',
      providerData: {},
    });

    const result = await service.createWalletTopUpAttempt(
      {
        uid: 'customer-1',
        rid: 'restaurant-1',
        role: UserRoleEnum.CUSTOMER,
      } as never,
      {
        customerId: 'customer-1',
        tenantId: 'tenant-1',
        restaurantId: 'restaurant-1',
      },
      {
        amount: 500,
        currency: 'PKR',
        note: 'Wallet top-up',
      },
    );

    expect(prisma.branch.findFirst).toHaveBeenCalledWith({
      where: {
        tenantId: 'tenant-1',
        restaurantId: 'restaurant-1',
        deletedAt: null,
      },
      select: {
        id: true,
      },
      orderBy: [{ isMain: 'desc' }, { createdAt: 'asc' }],
    });
    expect(paymentsRepository.createUnchecked).toHaveBeenCalledWith(
      expect.objectContaining({
        branchId: 'branch-main-1',
        currency: 'PKR',
      }),
    );
    expect(result.paymentSession).toEqual({
      provider: 'stripe',
      clientSecret: 'pi_wallet_123_secret',
      publishableKey: 'pk_test_123',
      paymentIntentId: 'pi_wallet_123',
    });
  });

  it('creates guest gift cards through online Stripe payment only', async () => {
    const { service, prisma, paymentsRepository, stripePaymentsService } =
      makeService();

    prisma.branch.findFirst.mockResolvedValue({ id: 'branch-main-1' });
    prisma.restaurant.findUnique.mockResolvedValue({ settings: {} });
    paymentsRepository.createUnchecked.mockResolvedValue({
      id: 'payment-gift-1',
    });
    stripePaymentsService.createPaymentIntent.mockResolvedValue({
      id: 'pi_gift_123',
      client_secret: 'pi_gift_123_secret',
    });
    paymentsRepository.updateStatus.mockResolvedValue({
      id: 'payment-gift-1',
      providerRef: 'pi_gift_123',
    });

    const result = await service.createGuestGiftCardPurchaseAttempt(
      {
        tenantId: 'tenant-1',
        restaurantId: 'restaurant-1',
      },
      {
        amount: 50,
        buyerEmail: 'guest@example.com',
        recipientEmail: 'recipient@example.com',
        title: 'Birthday',
      },
    );

    expect(paymentsRepository.createUnchecked).toHaveBeenCalledWith(
      expect.objectContaining({
        branchId: 'branch-main-1',
        paymentMethod: PaymentMethod.STRIPE,
        type: 'CHARGE',
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        providerData: expect.objectContaining({
          target: 'GUEST_GIFT_CARD_PURCHASE',
          buyerEmail: 'guest@example.com',
          recipientEmail: 'recipient@example.com',
        }),
      }),
    );
    expect(stripePaymentsService.createPaymentIntent).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 50,
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        metadata: expect.objectContaining({
          giftCardPurchase: 'true',
          buyerEmail: 'guest@example.com',
          recipientEmail: 'recipient@example.com',
        }),
      }),
      expect.objectContaining({ secretKey: 'sk_test_platform' }),
    );
    expect(result.paymentSession).toEqual({
      provider: 'stripe',
      clientSecret: 'pi_gift_123_secret',
      publishableKey: 'pk_test_123',
      paymentIntentId: 'pi_gift_123',
    });
  });

  it('allows admin to fetch wallet top-up payment details', async () => {
    const { service, paymentsRepository } = makeService();

    paymentsRepository.findById.mockResolvedValue({
      id: 'payment-wallet-1',
      orderId: null,
      restaurantId: 'restaurant-1',
      providerData: {
        customerId: 'customer-1',
        target: 'WALLET_TOP_UP',
      },
    });

    const result = await service.details(
      {
        uid: 'admin-1',
        role: UserRoleEnum.SUPER_ADMIN,
      } as never,
      'payment-wallet-1',
    );

    expect(result.message).toBe('Payment fetched successfully');
    expect(result.data.id).toBe('payment-wallet-1');
  });

  it('rejects admin failure after provider settlement has paid the order', async () => {
    const {
      service,
      paymentsRepository,
      loyaltyWalletService,
      notificationsService,
    } = makeService();
    const payment = {
      id: 'payment-paid',
      orderId: 'order-1',
      restaurantId: 'restaurant-1',
      paymentMethod: PaymentMethod.COD,
      status: PaymentStatus.PENDING,
      type: PaymentTransactionType.CHARGE,
      order: {
        id: 'order-1',
        restaurantId: 'restaurant-1',
        customerId: 'customer-1',
        paymentStatus: PaymentStatus.PENDING,
      },
    };
    paymentsRepository.findById.mockResolvedValue(payment);
    paymentsRepository.lockOrderPaymentForUpdate.mockResolvedValue({
      ...payment,
      status: PaymentStatus.PAID,
      order: { ...payment.order, paymentStatus: PaymentStatus.PAID },
    });

    await expect(
      service.fail(
        { uid: 'super-1', role: UserRoleEnum.SUPER_ADMIN } as never,
        payment.id,
        {} as never,
      ),
    ).rejects.toThrow('Paid or refunded payments cannot be changed manually');
    expect(paymentsRepository.updateStatus).not.toHaveBeenCalled();
    expect(loyaltyWalletService.restoreOrderBenefits).not.toHaveBeenCalled();
    expect(
      notificationsService.notifyPaymentStatusChanged,
    ).not.toHaveBeenCalled();
  });

  it.each([PaymentMethod.STRIPE, PaymentMethod.PAYPAL])(
    'rejects manual admin transitions for online %s attempts',
    async (paymentMethod) => {
      const { service, paymentsRepository, stripePaymentsService } =
        makeService();
      const payment = {
        id: 'payment-online',
        orderId: 'order-1',
        restaurantId: 'restaurant-1',
        paymentMethod,
        providerRef: 'provider-1',
        status: PaymentStatus.PENDING,
        type: PaymentTransactionType.CHARGE,
        order: {
          id: 'order-1',
          restaurantId: 'restaurant-1',
          customerId: 'customer-1',
          paymentStatus: PaymentStatus.PENDING,
        },
      };
      paymentsRepository.findById.mockResolvedValue(payment);

      await expect(
        service.cancel(
          { uid: 'super-1', role: UserRoleEnum.SUPER_ADMIN } as never,
          payment.id,
          {} as never,
        ),
      ).rejects.toThrow(
        'Online payment status is controlled by the payment provider',
      );
      expect(stripePaymentsService.cancelPaymentIntent).not.toHaveBeenCalled();
      expect(paymentsRepository.updateStatus).not.toHaveBeenCalled();
    },
  );

  it('marks an offline payment paid once and makes a repeat idempotent', async () => {
    const {
      service,
      paymentsRepository,
      loyaltyWalletService,
      notificationsService,
    } = makeService();
    const payment = {
      id: 'payment-offline',
      orderId: 'order-1',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      paymentMethod: PaymentMethod.COD,
      status: PaymentStatus.PENDING,
      type: PaymentTransactionType.CHARGE,
      amount: new Prisma.Decimal(20),
      currency: 'EUR',
      order: {
        id: 'order-1',
        restaurantId: 'restaurant-1',
        customerId: 'customer-1',
        paymentStatus: PaymentStatus.PENDING,
      },
    };
    const paid = {
      ...payment,
      status: PaymentStatus.PAID,
      order: { ...payment.order, paymentStatus: PaymentStatus.PAID },
    };
    paymentsRepository.findById.mockResolvedValue(payment);
    paymentsRepository.lockOrderPaymentForUpdate
      .mockResolvedValueOnce(payment)
      .mockResolvedValueOnce(paid);
    paymentsRepository.updateStatus.mockResolvedValue(paid);

    const admin = {
      uid: 'super-1',
      role: UserRoleEnum.SUPER_ADMIN,
    } as never;
    await service.markPaid(admin, payment.id, {} as never);
    await service.markPaid(admin, payment.id, {} as never);

    expect(paymentsRepository.updateStatus).toHaveBeenCalledTimes(1);
    expect(paymentsRepository.updateOrderPaymentStatus).toHaveBeenCalledTimes(
      1,
    );
    expect(loyaltyWalletService.awardPointsForPaidOrder).toHaveBeenCalledTimes(
      1,
    );
    expect(
      notificationsService.notifyPaymentStatusChanged,
    ).toHaveBeenCalledTimes(1);
  });

  it('restores offline failed-payment benefits inside the locked transaction', async () => {
    const {
      service,
      prisma,
      paymentsRepository,
      loyaltyWalletService,
      transactionTx,
    } = makeService();
    let transactionActive = false;
    prisma.$transaction.mockImplementation(async (input: unknown) => {
      transactionActive = true;
      try {
        return await (input as (tx: unknown) => Promise<unknown>)(
          transactionTx,
        );
      } finally {
        transactionActive = false;
      }
    });
    const payment = {
      id: 'payment-offline-fail',
      orderId: 'order-1',
      restaurantId: 'restaurant-1',
      paymentMethod: PaymentMethod.BANK_TRANSFER,
      status: PaymentStatus.PENDING,
      type: PaymentTransactionType.CHARGE,
      order: {
        id: 'order-1',
        restaurantId: 'restaurant-1',
        customerId: 'customer-1',
        paymentStatus: PaymentStatus.PENDING,
      },
    };
    paymentsRepository.findById.mockResolvedValue(payment);
    paymentsRepository.lockOrderPaymentForUpdate.mockResolvedValue(payment);
    paymentsRepository.updateStatus.mockResolvedValue({
      ...payment,
      status: PaymentStatus.FAILED,
    });
    loyaltyWalletService.restoreOrderBenefits.mockImplementation(() => {
      expect(transactionActive).toBe(true);
    });

    await service.fail(
      { uid: 'super-1', role: UserRoleEnum.SUPER_ADMIN } as never,
      payment.id,
      {} as never,
    );

    expect(loyaltyWalletService.restoreOrderBenefits).toHaveBeenCalledWith(
      'order-1',
      'PAYMENT_REVERSAL',
      'super-1',
      transactionTx,
    );
  });

  it('lets admin mark wallet top-up paid and credit wallet once', async () => {
    const {
      service,
      paymentsRepository,
      loyaltyWalletService,
      notificationsService,
    } = makeService();

    paymentsRepository.findById.mockResolvedValue({
      id: 'payment-wallet-1',
      orderId: null,
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      amount: new Prisma.Decimal(500),
      paymentMethod: PaymentMethod.STRIPE,
      providerRef: 'pi_wallet_123',
      providerData: {
        customerId: 'customer-1',
        target: 'WALLET_TOP_UP',
      },
      status: PaymentStatus.PENDING,
      type: 'CHARGE',
    });
    paymentsRepository.updateStatus.mockResolvedValue({
      id: 'payment-wallet-1',
      status: PaymentStatus.PAID,
    });

    const result = await service.updateStatus(
      {
        uid: 'admin-1',
        role: UserRoleEnum.SUPER_ADMIN,
      } as never,
      'payment-wallet-1',
      {
        status: PaymentStatus.PAID,
        note: 'Admin confirmed payment',
      },
    );

    expect(loyaltyWalletService.applyWalletTopUp).toHaveBeenCalledWith(
      {
        customerId: 'customer-1',
        tenantId: 'tenant-1',
        restaurantId: 'restaurant-1',
        branchId: 'branch-1',
      },
      500,
      'payment-wallet-1',
      'Admin confirmed payment',
      'admin-1',
    );
    expect(
      notificationsService.notifyPaymentStatusChanged,
    ).toHaveBeenCalledWith('payment-wallet-1');
    expect(result.message).toBe('Payment marked as paid successfully');
  });

  it('creates a restaurant payout request against wallet balance', async () => {
    const { service, prisma } = makeService();
    prisma.restaurant.findFirst.mockResolvedValue({
      id: 'restaurant-1',
      tenantId: 'tenant-1',
      settings: {},
    });
    prisma.restaurantWalletAccount.upsert.mockResolvedValue({
      id: 'wallet-1',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      balance: new Prisma.Decimal(1000),
      currency: 'PKR',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    prisma.restaurantPayoutRequest.create.mockResolvedValue({
      id: 'request-1',
      walletAccountId: 'wallet-1',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: null,
      requestedBy: 'admin-1',
      reviewedBy: null,
      paidBy: null,
      status: RestaurantPayoutRequestStatus.REQUESTED,
      amount: new Prisma.Decimal(500),
      currency: 'PKR',
      bankDetails: { bankName: 'HBL' },
      note: 'Need payout',
      rejectionReason: null,
      approvalNote: null,
      paymentReference: null,
      paidNote: null,
      approvedAt: null,
      rejectedAt: null,
      paidAt: null,
      walletTransactionId: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const result = await service.createRestaurantPayoutRequest(
      {
        uid: 'admin-1',
        role: UserRoleEnum.BUSINESS_ADMIN,
        tid: 'tenant-1',
      } as never,
      'restaurant-1',
      {
        amount: 500,
        bankDetails: {
          bankName: ' HBL ',
          accountTitle: ' Pizza House ',
          accountNumber: ' 123456 ',
        },
        note: 'Need payout',
      },
    );

    const payoutCreateCalls = prisma.restaurantPayoutRequest.create.mock
      .calls as Array<
      [{ data: { amount: Prisma.Decimal; bankDetails: unknown } }]
    >;
    const payoutCreateArgs = payoutCreateCalls[0][0];
    expect(payoutCreateArgs.data.amount).toEqual(new Prisma.Decimal(500));
    expect(payoutCreateArgs.data.bankDetails).toEqual({
      bankName: 'HBL',
      accountTitle: 'Pizza House',
      accountNumber: '123456',
    });
    expect(result.message).toBe(
      'Restaurant payout request created successfully',
    );
  });

  it('uses the payout request ID as a descending tie-breaker for equal timestamps', async () => {
    const { service, prisma } = makeService();
    prisma.restaurant.findFirst.mockResolvedValue({
      id: 'restaurant-1',
      tenantId: 'tenant-1',
      settings: {},
    });
    prisma.restaurantPayoutRequest.findMany.mockResolvedValue([]);
    prisma.restaurantPayoutRequest.count.mockResolvedValue(0);

    await service.listRestaurantPayoutRequests(
      {
        uid: 'admin-1',
        role: UserRoleEnum.BUSINESS_ADMIN,
        tid: 'tenant-1',
      } as never,
      'restaurant-1',
      { page: 2, limit: 10 } as never,
    );

    expect(prisma.restaurantPayoutRequest.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        skip: 10,
        take: 10,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
    );
  });

  it('rejects restaurant payout request above wallet balance', async () => {
    const { service, prisma } = makeService();
    prisma.restaurant.findFirst.mockResolvedValue({
      id: 'restaurant-1',
      tenantId: 'tenant-1',
      settings: {},
    });
    prisma.restaurantWalletAccount.upsert.mockResolvedValue({
      id: 'wallet-1',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      balance: new Prisma.Decimal(100),
      currency: 'PKR',
    });

    await expect(
      service.createRestaurantPayoutRequest(
        {
          uid: 'admin-1',
          role: UserRoleEnum.BUSINESS_ADMIN,
          tid: 'tenant-1',
        } as never,
        'restaurant-1',
        {
          amount: 500,
          bankDetails: {
            bankName: 'HBL',
            accountTitle: 'Pizza House',
            accountNumber: '123456',
          },
        },
      ),
    ).rejects.toThrow(
      'Requested amount exceeds available payout balance after deductions',
    );
  });

  it('rejects a payout above the balance available after commission', async () => {
    const { service, prisma } = makeService('development', {
      grossAmount: 100,
      platformCommissionAmount: 20,
      restaurantPayoutAmount: 80,
      currency: 'PKR',
    });
    prisma.restaurant.findFirst.mockResolvedValue({
      id: 'restaurant-1',
      tenantId: 'tenant-1',
      settings: {},
    });
    prisma.restaurantWalletAccount.upsert.mockResolvedValue({
      id: 'wallet-1',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      balance: new Prisma.Decimal(100),
      currency: 'PKR',
    });

    await expect(
      service.createRestaurantPayoutRequest(
        {
          uid: 'admin-1',
          role: UserRoleEnum.BUSINESS_ADMIN,
          tid: 'tenant-1',
        } as never,
        'restaurant-1',
        {
          amount: 90,
          bankDetails: {
            bankName: 'HBL',
            accountTitle: 'Pizza House',
            accountNumber: '123456',
          },
        },
      ),
    ).rejects.toThrow(
      'Requested amount exceeds available payout balance after deductions',
    );
    expect(prisma.restaurantPayoutRequest.create).not.toHaveBeenCalled();
  });

  it('rejects manual bank requests when an automated provider is active', async () => {
    const { service, prisma } = makeService();
    prisma.restaurant.findFirst.mockResolvedValue({
      id: 'restaurant-1',
      tenantId: 'tenant-1',
      settings: {
        payments: {
          payoutProviders: {
            configurations: {
              PAYPAL: {
                provider: 'PAYPAL',
                enabled: true,
                publicDetails: {
                  recipientEmail: 'owner@example.com',
                  environment: 'LIVE',
                },
                encryptedCredentials: 'encrypted-credentials',
                approvedAt: '2026-07-25T00:00:00.000Z',
                approvedBy: 'super-1',
              },
            },
          },
        },
      },
    });

    await expect(
      service.createRestaurantPayoutRequest(
        {
          uid: 'admin-1',
          role: UserRoleEnum.BUSINESS_ADMIN,
          tid: 'tenant-1',
        } as never,
        'restaurant-1',
        {
          amount: 500,
          bankDetails: {
            bankName: 'Bank',
            accountTitle: 'Pizza House',
            accountNumber: '123456',
          },
        },
      ),
    ).rejects.toThrow(
      'Manual bank payout requests are only available without an approved automated payout provider',
    );
    expect(prisma.restaurantPayoutRequest.create).not.toHaveBeenCalled();
  });

  it('deducts restaurant wallet only when approved payout is marked paid', async () => {
    const { service, prisma, transactionTx, packagePlansService } = makeService(
      'development',
      {
        grossAmount: 1000,
        platformCommissionAmount: 0,
        restaurantPayoutAmount: 1000,
        currency: 'PKR',
      },
    );
    Object.assign(transactionTx, {
      restaurantPayoutRequest: prisma.restaurantPayoutRequest,
      restaurantWalletAccount: prisma.restaurantWalletAccount,
      restaurantWalletTransaction: prisma.restaurantWalletTransaction,
    });
    prisma.restaurantPayoutRequest.findUnique.mockResolvedValue({
      id: 'request-1',
      walletAccountId: 'wallet-1',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: null,
      status: RestaurantPayoutRequestStatus.APPROVED,
      amount: new Prisma.Decimal(500),
      currency: 'PKR',
      walletAccount: {
        id: 'wallet-1',
        balance: new Prisma.Decimal(1000),
      },
    });
    prisma.restaurantWalletTransaction.create.mockResolvedValue({
      id: 'wallet-tx-1',
    });
    prisma.restaurantPayoutRequest.update.mockResolvedValue({
      id: 'request-1',
      walletAccountId: 'wallet-1',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: null,
      requestedBy: 'admin-2',
      reviewedBy: 'super-1',
      paidBy: 'super-1',
      status: RestaurantPayoutRequestStatus.PAID,
      amount: new Prisma.Decimal(500),
      currency: 'PKR',
      bankDetails: { bankName: 'HBL' },
      note: null,
      rejectionReason: null,
      approvalNote: null,
      paymentReference: 'BANK-123',
      paidNote: 'sent',
      approvedAt: new Date(),
      rejectedAt: null,
      paidAt: new Date(),
      walletTransactionId: 'wallet-tx-1',
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    await service.markRestaurantPayoutPaid(
      { uid: 'super-1', role: UserRoleEnum.SUPER_ADMIN } as never,
      'request-1',
      { paymentReference: 'BANK-123', note: 'sent' },
    );

    expect(prisma.restaurantWalletAccount.update).toHaveBeenCalledWith({
      where: { id: 'wallet-1' },
      data: { balance: { decrement: new Prisma.Decimal(500) } },
    });
    const walletTransactionCreateCalls = prisma.restaurantWalletTransaction
      .create.mock.calls as Array<
      [
        {
          data: {
            type: RestaurantWalletTransactionType;
            amount: Prisma.Decimal;
            balanceAfter: Prisma.Decimal;
          };
        },
      ]
    >;
    const walletTransactionCreateArgs = walletTransactionCreateCalls[0][0];
    expect(walletTransactionCreateArgs.data).toMatchObject({
      type: RestaurantWalletTransactionType.PAYOUT_DEBIT,
      amount: new Prisma.Decimal(-500),
      balanceAfter: new Prisma.Decimal(500),
    });
    type PersistedPayoutInput = {
      payoutRequestId: string;
      restaurantId: string;
      amount: Prisma.Decimal;
      scheduleLock: { lockToken: string };
    };
    const invoiceCalls = packagePlansService
      ?.persistSpecialPayoutInvoiceForPaidRequest.mock
      .calls as unknown as Array<[PersistedPayoutInput]>;
    const invoiceInput = invoiceCalls[0][0];
    expect(invoiceInput).toMatchObject({
      payoutRequestId: 'request-1',
      restaurantId: 'restaurant-1',
      amount: new Prisma.Decimal(500),
    });
    expect(invoiceInput.scheduleLock.lockToken).toBe('schedule-lock-1');
  });

  it('lets only super admin configure encrypted PayPal credentials and returns redacted details', async () => {
    const { service, prisma, payoutCredentialsService, paypalPayoutsService } =
      makeService();
    prisma.restaurant.findFirst.mockResolvedValue({
      id: 'restaurant-1',
      tenantId: 'tenant-1',
      settings: {},
    });
    prisma.restaurant.update.mockResolvedValue({ id: 'restaurant-1' });
    payoutCredentialsService.decrypt.mockReturnValue({
      clientId: 'paypal-client-1234',
      clientSecret: 'paypal-secret',
      recipientEmail: 'owner@example.com',
      environment: PaypalPayoutEnvironment.LIVE,
    });

    const result = await service.configureRestaurantPayoutProvider(
      {
        uid: 'super-1',
        role: UserRoleEnum.SUPER_ADMIN,
      } as never,
      'restaurant-1',
      {
        provider: RestaurantPayoutProvider.PAYPAL,
        paypalClientId: 'paypal-client-1234',
        paypalClientSecret: 'paypal-secret',
        paypalRecipientEmail: 'owner@example.com',
        paypalEnvironment: PaypalPayoutEnvironment.LIVE,
      },
    );

    expect(payoutCredentialsService.encrypt).toHaveBeenCalledWith(
      'restaurant-1',
      RestaurantPayoutProvider.PAYPAL,
      {
        clientId: 'paypal-client-1234',
        clientSecret: 'paypal-secret',
        recipientEmail: 'owner@example.com',
        environment: PaypalPayoutEnvironment.LIVE,
      },
    );
    expect(paypalPayoutsService.verifyCredentials).toHaveBeenCalledWith({
      clientId: 'paypal-client-1234',
      clientSecret: 'paypal-secret',
      recipientEmail: 'owner@example.com',
      environment: PaypalPayoutEnvironment.LIVE,
    });
    expect(result.data).toEqual(
      expect.objectContaining({
        configurations: [
          expect.objectContaining({
            provider: RestaurantPayoutProvider.PAYPAL,
            enabled: true,
            credentialsConfigured: true,
          }),
        ],
      }),
    );
    expect(JSON.stringify(result.data)).not.toContain('paypal-secret');
    expect(JSON.stringify(result.data)).not.toContain('encrypted-credentials');
  });

  it('rejects restaurant owner payout credential configuration', async () => {
    const { service } = makeService();

    await expect(
      service.configureRestaurantPayoutProvider(
        {
          uid: 'owner-1',
          role: UserRoleEnum.BUSINESS_ADMIN,
          tid: 'tenant-1',
        } as never,
        'restaurant-1',
        {
          provider: RestaurantPayoutProvider.STRIPE,
          stripeAccountId: 'acct_restaurant',
        },
      ),
    ).rejects.toThrow(
      'Only super admins can manage restaurant payment configuration',
    );
  });

  it('lets super admin disable an approved restaurant payout provider', async () => {
    const { service, prisma } = makeService();
    prisma.restaurant.findFirst.mockResolvedValue({
      id: 'restaurant-1',
      tenantId: 'tenant-1',
      settings: {
        payments: {
          payoutProviders: {
            configurations: {
              PAYPAL: {
                provider: 'PAYPAL',
                enabled: true,
                publicDetails: {
                  recipientEmail: 'owner@example.com',
                  environment: 'LIVE',
                },
                encryptedCredentials: 'encrypted-credentials',
                approvedAt: '2026-07-25T00:00:00.000Z',
                approvedBy: 'super-1',
              },
            },
          },
        },
      },
    });
    prisma.restaurant.update.mockResolvedValue({ id: 'restaurant-1' });

    const result = await service.updateRestaurantPayoutProviderConfiguration(
      { uid: 'super-1', role: UserRoleEnum.SUPER_ADMIN } as never,
      'restaurant-1',
      RestaurantPayoutProvider.PAYPAL,
      { enabled: false },
    );
    expect(prisma.restaurant.update).toHaveBeenCalledTimes(1);
    expect(result.data).toEqual({
      provider: RestaurantPayoutProvider.PAYPAL,
      enabled: false,
    });
  });

  it('delegates provider payouts to the durable executor', async () => {
    const { service, prisma, automaticPayoutDispatcher, packagePlansService } =
      makeService('development', {
        grossAmount: 750,
        platformCommissionAmount: 0,
        restaurantPayoutAmount: 750,
        currency: 'EUR',
      });
    const paidRequest = {
      id: 'request-auto-1',
      walletAccountId: 'wallet-1',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: null,
      requestedBy: 'super-1',
      reviewedBy: 'super-1',
      paidBy: 'super-1',
      status: RestaurantPayoutRequestStatus.PAID,
      amount: new Prisma.Decimal(250),
      currency: 'EUR',
      bankDetails: { provider: 'STRIPE' },
      note: null,
      rejectionReason: null,
      approvalNote: null,
      paymentReference: 'tr_123',
      paidNote: 'Provider payout completed',
      approvedAt: new Date(),
      rejectedAt: null,
      paidAt: new Date(),
      walletTransactionId: 'wallet-tx-auto-1',
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    prisma.restaurant.findFirst.mockResolvedValue({
      id: 'restaurant-1',
      tenantId: 'tenant-1',
      settings: {
        payments: {
          payoutProviders: {
            configurations: {
              STRIPE: {
                provider: 'STRIPE',
                enabled: true,
                publicDetails: { accountId: 'acct_123' },
                encryptedCredentials: null,
                approvedAt: '2026-07-25T00:00:00.000Z',
                approvedBy: 'super-1',
              },
            },
          },
        },
      },
    });
    prisma.restaurantWalletAccount.upsert.mockResolvedValue({
      id: 'wallet-1',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      balance: new Prisma.Decimal(1000),
      reservedPayoutBalance: new Prisma.Decimal(0),
      currency: 'EUR',
    });
    automaticPayoutDispatcher.executeManualPayout.mockResolvedValue(
      paidRequest,
    );

    const result = await service.createRestaurantProviderPayout(
      { uid: 'super-1', role: UserRoleEnum.SUPER_ADMIN } as never,
      'restaurant-1',
      {
        provider: RestaurantPayoutProvider.STRIPE,
        amount: 250,
        currency: 'EUR',
        idempotencyKey: 'payout-1',
      },
    );

    expect(automaticPayoutDispatcher.executeManualPayout).toHaveBeenCalledWith(
      expect.objectContaining({
        restaurantId: 'restaurant-1',
        provider: RestaurantPayoutProvider.STRIPE,
        amount: new Prisma.Decimal(250),
        currency: 'EUR',
        idempotencyKey: 'payout-1',
      }),
    );
    type PersistedPayoutInput = {
      payoutRequestId: string;
      restaurantId: string;
      amount: Prisma.Decimal;
      scheduleLock: { lockToken: string };
    };
    const invoiceCalls = packagePlansService
      ?.persistSpecialPayoutInvoiceForPaidRequest.mock
      .calls as unknown as Array<[PersistedPayoutInput]>;
    const invoiceInput = invoiceCalls[0][0];
    expect(invoiceInput).toMatchObject({
      payoutRequestId: 'request-auto-1',
      restaurantId: 'restaurant-1',
      amount: new Prisma.Decimal(250),
    });
    expect(invoiceInput.scheduleLock.lockToken).toBe('schedule-lock-1');
    expect(result.data.status).toBe(RestaurantPayoutRequestStatus.PAID);
    expect(result.message).toBe(
      'Restaurant provider payout completed successfully',
    );
  });

  it('returns the same delivered API contract for an idempotent replay', async () => {
    const { service, prisma, automaticPayoutDispatcher } = makeService();
    prisma.restaurant.findFirst.mockResolvedValue({
      id: 'restaurant-1',
      tenantId: 'tenant-1',
      settings: {
        payments: {
          payoutProviders: {
            configurations: {
              STRIPE: {
                provider: 'STRIPE',
                enabled: true,
                publicDetails: { accountId: 'acct_123' },
                approvedAt: '2026-07-25T00:00:00.000Z',
                approvedBy: 'super-1',
              },
            },
          },
        },
      },
    });
    prisma.restaurantWalletAccount.upsert.mockResolvedValue({
      id: 'wallet-1',
      balance: new Prisma.Decimal(750),
      reservedPayoutBalance: new Prisma.Decimal(0),
      currency: 'EUR',
    });
    automaticPayoutDispatcher.executeManualPayout.mockResolvedValue({
      id: 'request-auto-1',
      walletAccountId: 'wallet-1',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: null,
      requestedBy: 'super-1',
      reviewedBy: 'super-1',
      paidBy: 'super-1',
      status: RestaurantPayoutRequestStatus.PAID,
      amount: new Prisma.Decimal(250),
      currency: 'EUR',
      bankDetails: { provider: 'STRIPE' },
      note: null,
      rejectionReason: null,
      approvalNote: null,
      paymentReference: 'tr_123',
      paidNote: 'Provider payout completed',
      approvedAt: new Date(),
      rejectedAt: null,
      paidAt: new Date(),
      walletTransactionId: 'wallet-tx-auto-1',
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const first = await service.createRestaurantProviderPayout(
      { uid: 'super-1', role: UserRoleEnum.SUPER_ADMIN } as never,
      'restaurant-1',
      {
        provider: RestaurantPayoutProvider.STRIPE,
        amount: 250,
        currency: 'EUR',
        idempotencyKey: 'payout-1',
      },
    );
    prisma.restaurantWalletAccount.upsert.mockResolvedValue({
      id: 'wallet-1',
      balance: new Prisma.Decimal(0),
      reservedPayoutBalance: new Prisma.Decimal(0),
      currency: 'EUR',
    });
    const replay = await service.createRestaurantProviderPayout(
      { uid: 'super-1', role: UserRoleEnum.SUPER_ADMIN } as never,
      'restaurant-1',
      {
        provider: RestaurantPayoutProvider.STRIPE,
        amount: 250,
        currency: 'EUR',
        idempotencyKey: 'payout-1',
      },
    );

    expect(automaticPayoutDispatcher.executeManualPayout).toHaveBeenCalledTimes(
      2,
    );
    expect(first).toEqual(replay);
    expect(replay.data.paymentReference).toBe('tr_123');
  });
});
