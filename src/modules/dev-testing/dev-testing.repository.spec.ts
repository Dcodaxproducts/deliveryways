import 'reflect-metadata';
import { DevTestingRepository } from './dev-testing.repository';

describe('DevTestingRepository', () => {
  it('deletes customer dependencies in the established transaction order', async () => {
    const calls: string[] = [];
    const operation = (name: string, result: unknown = { count: 0 }) =>
      jest.fn(() => {
        calls.push(name);
        return Promise.resolve(result);
      });
    const paymentTransactionFind = operation('paymentTransaction.findMany', [
      { id: 'payment-1' },
    ]);
    const paymentTransactionDelete = operation('paymentTransaction.deleteMany');
    const tx = {
      order: {
        findMany: operation('order.findMany', [{ id: 'order-1' }]),
        deleteMany: operation('order.deleteMany'),
      },
      paymentTransaction: {
        findMany: paymentTransactionFind,
        deleteMany: paymentTransactionDelete,
      },
      notification: { deleteMany: operation('notification.deleteMany') },
      chatMessage: { deleteMany: operation('chatMessage.deleteMany') },
      chatThread: { deleteMany: operation('chatThread.deleteMany') },
      groupOrderParticipant: {
        deleteMany: operation('groupOrderParticipant.deleteMany'),
      },
      groupOrderSession: {
        deleteMany: operation('groupOrderSession.deleteMany'),
      },
      posOrderDraft: { deleteMany: operation('posOrderDraft.deleteMany') },
      couponUsage: { deleteMany: operation('couponUsage.deleteMany') },
      walletTransaction: {
        deleteMany: operation('walletTransaction.deleteMany'),
      },
      loyaltyTransaction: {
        deleteMany: operation('loyaltyTransaction.deleteMany'),
      },
      orderItem: { deleteMany: operation('orderItem.deleteMany') },
      walletAccount: { deleteMany: operation('walletAccount.deleteMany') },
      loyaltyAccount: { deleteMany: operation('loyaltyAccount.deleteMany') },
      cart: { deleteMany: operation('cart.deleteMany') },
      address: { deleteMany: operation('address.deleteMany') },
      profile: { deleteMany: operation('profile.deleteMany') },
      user: { delete: operation('user.delete') },
    };
    const prisma = {
      $transaction: jest.fn(
        async (callback: (client: never) => Promise<unknown>) =>
          callback(tx as never),
      ),
    };
    const repository = new DevTestingRepository(prisma as never);

    await repository.deleteCustomerWithDependencies('customer-1');

    expect(calls).toEqual([
      'order.findMany',
      'paymentTransaction.findMany',
      'notification.deleteMany',
      'chatMessage.deleteMany',
      'chatThread.deleteMany',
      'groupOrderParticipant.deleteMany',
      'groupOrderSession.deleteMany',
      'posOrderDraft.deleteMany',
      'couponUsage.deleteMany',
      'walletTransaction.deleteMany',
      'loyaltyTransaction.deleteMany',
      'paymentTransaction.deleteMany',
      'orderItem.deleteMany',
      'order.deleteMany',
      'walletAccount.deleteMany',
      'loyaltyAccount.deleteMany',
      'cart.deleteMany',
      'address.deleteMany',
      'profile.deleteMany',
      'user.delete',
    ]);
  });
});
