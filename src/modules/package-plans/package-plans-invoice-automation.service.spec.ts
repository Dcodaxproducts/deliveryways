import { PackagePlansInvoiceAutomationService } from './package-plans-invoice-automation.service';

describe('PackagePlansInvoiceAutomationService', () => {
  it('runs payout recovery, due payouts, and subscription invoices', async () => {
    const packagePlansService = {
      emailDueSubscriptionInvoices: jest
        .fn()
        .mockResolvedValue({ sent: 1, skipped: 0 }),
      retryDuePayoutInvoiceEmails: jest.fn().mockResolvedValue({
        sent: 0,
        failed: 0,
        skipped: 0,
        unknown: 0,
        recovered: 0,
      }),
      emailDuePayoutInvoices: jest
        .fn()
        .mockResolvedValue({ sent: 0, skipped: 0 }),
    };
    const service = new PackagePlansInvoiceAutomationService(
      packagePlansService as never,
      { get: jest.fn().mockReturnValue('true') } as never,
    );

    await service.processInvoiceAutomation();

    expect(
      packagePlansService.emailDueSubscriptionInvoices,
    ).toHaveBeenCalledTimes(1);
    expect(
      packagePlansService.retryDuePayoutInvoiceEmails,
    ).toHaveBeenCalledTimes(1);
    expect(packagePlansService.emailDuePayoutInvoices).toHaveBeenCalledTimes(1);
  });

  it('holds all automatic and queued delivery when the gate is unset', async () => {
    const packagePlansService = {
      emailDueSubscriptionInvoices: jest.fn(),
      retryDuePayoutInvoiceEmails: jest.fn(),
      emailDuePayoutInvoices: jest.fn(),
    };
    const service = new PackagePlansInvoiceAutomationService(
      packagePlansService as never,
      { get: jest.fn().mockReturnValue(undefined) } as never,
    );

    await expect(service.processInvoiceAutomation()).resolves.toEqual({
      deliveryState: 'HELD',
      automaticDeliveryEnabled: false,
    });
    expect(
      packagePlansService.retryDuePayoutInvoiceEmails,
    ).not.toHaveBeenCalled();
    expect(packagePlansService.emailDuePayoutInvoices).not.toHaveBeenCalled();
    expect(
      packagePlansService.emailDueSubscriptionInvoices,
    ).not.toHaveBeenCalled();
  });
});
