import { WinOrderHealthService } from './winorder-health.service';

describe('WinOrderHealthService', () => {
  const user = { id: 'user-1' };
  const scope = {
    tenantId: 'tenant-1',
    restaurantId: 'restaurant-1',
    branchId: 'branch-1',
  };
  const connection = { id: 'connection-1', storeId: 41 };

  const makeService = (missingLifecycle = true) => {
    const connectionService = {
      resolveAdminScope: jest.fn().mockResolvedValue(scope),
    };
    const connectionRepository = {
      findByBranch: jest.fn().mockResolvedValue(connection),
    };
    const healthRepository = {
      get: jest.fn().mockResolvedValue({
        exportCounts: { ACKNOWLEDGED: 1 },
        recentEvents: [],
        acknowledgementsWithoutLifecycleStatus: missingLifecycle
          ? [
              {
                orderId: 'order-1',
                acknowledgedAt: new Date('2026-12-01T10:00:00.000Z'),
              },
            ]
          : [],
      }),
      retryFailed: jest.fn(),
    };
    return new WinOrderHealthService(
      connectionService as never,
      connectionRepository as never,
      healthRepository as never,
    );
  };

  it('reports the exact callback endpoint when acknowledgement has no lifecycle status', async () => {
    const result = await makeService().get(user as never, scope.branchId);

    expect(result.data.callbackDiagnostic).toEqual(
      expect.objectContaining({
        code: 'WINORDER_STATUS_CALLBACK_MISSING',
        callbackUrl: '/api/v1/winorder/41/SendTrackingStatus',
      }),
    );
  });

  it('does not report a callback configuration problem after lifecycle status arrives', async () => {
    const result = await makeService(false).get(user as never, scope.branchId);

    expect(result.data.callbackDiagnostic).toBeNull();
  });
});
