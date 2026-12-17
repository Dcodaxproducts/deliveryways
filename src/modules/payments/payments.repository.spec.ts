import { PaymentStatus, PaymentTransactionType } from '@prisma/client';
import { PaymentsRepository } from './payments.repository';

describe('PaymentsRepository transition locking', () => {
  it('locks the order before re-reading the authoritative payment and order state', async () => {
    const queryRaw = jest.fn().mockResolvedValue([{ id: 'order-1' }]);
    const findUnique = jest.fn().mockResolvedValue({
      id: 'payment-1',
      order: { id: 'order-1' },
    });
    const tx = {
      $queryRaw: queryRaw,
      paymentTransaction: { findUnique },
    };
    const repository = new PaymentsRepository({} as never);

    await repository.lockOrderPaymentForUpdate(
      'order-1',
      'payment-1',
      tx as never,
    );

    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(findUnique).toHaveBeenCalledWith({
      where: { id: 'payment-1' },
      include: {
        order: {
          select: {
            id: true,
            customerId: true,
            restaurantId: true,
            branchId: true,
            totalAmount: true,
            paymentStatus: true,
            paymentMethod: true,
            status: true,
            statusBeforeCancellation: true,
            cancelledByUserId: true,
          },
        },
      },
    });
    expect(queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      findUnique.mock.invocationCallOrder[0],
    );
  });

  it('finds a different paid charge while the caller holds the order lock', async () => {
    const findFirst = jest.fn().mockResolvedValue({ id: 'payment-winner' });
    const repository = new PaymentsRepository({} as never);

    await repository.findPaidChargeByOrderIdExcluding(
      'order-1',
      'payment-loser',
      { paymentTransaction: { findFirst } } as never,
    );

    expect(findFirst).toHaveBeenCalledWith({
      where: {
        orderId: 'order-1',
        id: { not: 'payment-loser' },
        type: PaymentTransactionType.CHARGE,
        status: PaymentStatus.PAID,
      },
      select: { id: true },
    });
  });
});
