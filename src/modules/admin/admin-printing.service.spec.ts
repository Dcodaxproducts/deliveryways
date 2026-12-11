import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { AdminPrintingService } from './admin-printing.service';

describe('AdminPrintingService', () => {
  it('returns branch settings with restaurant fallback for branch admin', async () => {
    const repository = {
      getRestaurantWithSettings: jest.fn().mockResolvedValue({
        id: 'restaurant-1',
        tenantId: 'tenant-1',
        settings: {
          printing: {
            enabled: true,
            autoPrintOnNewOrder: true,
            printKitchenTicket: true,
            paperSize: 'A5',
            printerName: 'Restaurant Printer',
          },
        },
      }),
      getBranchWithSettings: jest.fn().mockResolvedValue({
        id: 'branch-1',
        tenantId: 'tenant-1',
        restaurantId: 'restaurant-1',
        settings: {
          printing: {
            printerName: 'Branch Printer',
          },
        },
      }),
    };
    const metrics = {
      getIntegrationLogs: jest.fn().mockReturnValue({ items: [] }),
    };
    const service = new AdminPrintingService(
      repository as never,
      metrics as never,
    );

    await expect(
      service.getSettings(
        {
          uid: 'branch-admin-1',
          tid: 'tenant-1',
          rid: 'restaurant-1',
          bid: 'branch-1',
          role: 'BRANCH_ADMIN',
        } as never,
        {},
      ),
    ).resolves.toEqual({
      data: {
        scope: {
          tenantId: 'tenant-1',
          restaurantId: 'restaurant-1',
          branchId: 'branch-1',
        },
        settings: {
          enabled: true,
          autoPrintOnNewOrder: true,
          autoPrintOnStatusChange: false,
          printCustomerReceipt: false,
          printKitchenTicket: true,
          connectionType: null,
          paperSize: 'A5',
          printMode: 'PIXEL_HTML',
          printerName: 'Branch Printer',
          printerTarget: null,
          deviceId: null,
          ipAddress: null,
          queueName: null,
        },
        source: 'branch',
        inheritedFromRestaurant: false,
      },
      message: 'Admin printing settings fetched successfully',
    });
  });

  it.each(['58MM', '80MM', 'A5', 'A4'] as const)(
    'returns the configured %s paper size without coercing it to 80MM',
    async (paperSize) => {
      const repository = {
        getRestaurantWithSettings: jest.fn().mockResolvedValue({
          id: 'restaurant-1',
          tenantId: 'tenant-1',
          settings: { printing: { paperSize } },
        }),
      };
      const service = new AdminPrintingService(
        repository as never,
        {
          getIntegrationLogs: jest.fn().mockReturnValue({ items: [] }),
        } as never,
      );

      const result = await service.getSettings(
        {
          uid: 'business-1',
          tid: 'tenant-1',
          rid: 'restaurant-1',
          role: 'BUSINESS_ADMIN',
        } as never,
        {},
      );

      expect(result.data.settings.paperSize).toBe(paperSize);
    },
  );

  it.each(['A5', 'A4'] as const)(
    'round-trips %s through update, read and JSON serialization',
    async (paperSize) => {
      const repository = {
        getRestaurantWithSettings: jest
          .fn()
          .mockResolvedValueOnce({
            id: 'restaurant-1',
            tenantId: 'tenant-1',
            settings: {},
          })
          .mockResolvedValueOnce({
            id: 'restaurant-1',
            tenantId: 'tenant-1',
            settings: { printing: { paperSize } },
          }),
        updateRestaurantSettings: jest
          .fn()
          .mockResolvedValue({ id: 'restaurant-1' }),
      };
      const service = new AdminPrintingService(
        repository as never,
        {
          getIntegrationLogs: jest.fn().mockReturnValue({ items: [] }),
        } as never,
      );
      const user = {
        uid: 'business-1',
        tid: 'tenant-1',
        rid: 'restaurant-1',
        role: 'BUSINESS_ADMIN',
      } as never;

      const response = await service.updateSettings(user, {}, { paperSize });
      const serialized = JSON.parse(JSON.stringify(response)) as {
        data: { settings: { paperSize: string } };
      };

      expect(repository.updateRestaurantSettings).toHaveBeenCalledWith(
        'restaurant-1',
        { printing: { paperSize } },
      );
      expect(serialized.data.settings.paperSize).toBe(paperSize);
    },
  );

  it('updates restaurant printing settings for business admin restaurant scope', async () => {
    const repository = {
      getRestaurantWithSettings: jest
        .fn()
        .mockResolvedValueOnce({
          id: 'restaurant-1',
          tenantId: 'tenant-1',
          settings: {},
        })
        .mockResolvedValueOnce({
          id: 'restaurant-1',
          tenantId: 'tenant-1',
          settings: {
            printing: {
              enabled: true,
              autoPrintOnNewOrder: true,
              connectionType: 'LAN',
              paperSize: '58MM',
              printMode: 'ESC_POS',
              printerName: 'Kitchen LAN',
            },
          },
        }),
      updateRestaurantSettings: jest.fn().mockResolvedValue({
        id: 'restaurant-1',
        tenantId: 'tenant-1',
        settings: {
          printing: {
            enabled: true,
            autoPrintOnNewOrder: true,
            connectionType: 'LAN',
            paperSize: '58MM',
            printMode: 'ESC_POS',
            printerName: 'Kitchen LAN',
          },
        },
      }),
    };
    const metrics = {
      getIntegrationLogs: jest.fn().mockReturnValue({ items: [] }),
    };
    const service = new AdminPrintingService(
      repository as never,
      metrics as never,
    );

    await expect(
      (
        service as unknown as {
          updateSettings: (
            user: unknown,
            scope: Record<string, never>,
            dto: {
              enabled: boolean;
              autoPrintOnNewOrder: boolean;
              connectionType: 'LAN';
              paperSize: '58MM';
              printMode: 'ESC_POS';
              printerName: string;
            },
          ) => Promise<unknown>;
        }
      ).updateSettings(
        {
          uid: 'business-1',
          tid: 'tenant-1',
          rid: 'restaurant-1',
          role: 'BUSINESS_ADMIN',
        } as never,
        {},
        {
          enabled: true,
          autoPrintOnNewOrder: true,
          connectionType: 'LAN',
          paperSize: '58MM',
          printMode: 'ESC_POS',
          printerName: 'Kitchen LAN',
        },
      ),
    ).resolves.toMatchObject({
      data: {
        settings: {
          printerName: 'Kitchen LAN',
        },
        source: 'restaurant',
      },
    });
    expect(repository.updateRestaurantSettings).toHaveBeenCalledWith(
      'restaurant-1',
      {
        printing: {
          enabled: true,
          autoPrintOnNewOrder: true,
          connectionType: 'LAN',
          paperSize: '58MM',
          printMode: 'ESC_POS',
          printerName: 'Kitchen LAN',
        },
      },
    );
  });

  it('filters printer logs to branch scope when building status', async () => {
    const repository = {
      getRestaurantWithSettings: jest.fn().mockResolvedValue({
        id: 'restaurant-1',
        tenantId: 'tenant-1',
        settings: {},
      }),
      getBranchWithSettings: jest.fn().mockResolvedValue({
        id: 'branch-1',
        tenantId: 'tenant-1',
        restaurantId: 'restaurant-1',
        settings: {},
      }),
    };
    const metrics = {
      getIntegrationLogs: jest.fn().mockReturnValue({
        items: [
          {
            id: 'log-1',
            type: 'printer',
            status: 'failed',
            message: 'Printer offline',
            timestamp: '2026-04-23T05:00:00.000Z',
            meta: { restaurantId: 'restaurant-1', branchId: 'branch-1' },
          },
          {
            id: 'log-2',
            type: 'printer',
            status: 'success',
            message: 'Printed kitchen ticket',
            timestamp: '2026-04-23T04:00:00.000Z',
            meta: { restaurantId: 'restaurant-1', branchId: 'branch-1' },
          },
          {
            id: 'log-3',
            type: 'printer',
            status: 'warning',
            message: 'Other branch warning',
            timestamp: '2026-04-23T03:00:00.000Z',
            meta: { restaurantId: 'restaurant-1', branchId: 'branch-2' },
          },
          {
            id: 'log-4',
            type: 'printer',
            status: 'warning',
            message: 'Unscoped printer warning',
            timestamp: '2026-04-23T02:00:00.000Z',
          },
          {
            id: 'log-5',
            type: 'printer',
            status: 'failed',
            message: 'Wrong tenant printer failure',
            timestamp: '2026-04-23T01:00:00.000Z',
            meta: {
              tenantId: 'tenant-2',
              restaurantId: 'restaurant-1',
              branchId: 'branch-1',
            },
          },
        ],
      }),
    };
    const service = new AdminPrintingService(
      repository as never,
      metrics as never,
    );

    const result = await service.getStatus(
      {
        uid: 'branch-admin-1',
        tid: 'tenant-1',
        rid: 'restaurant-1',
        bid: 'branch-1',
        role: 'BRANCH_ADMIN',
      } as never,
      {},
    );

    expect(result.data.health.totalEvents).toBe(2);
    expect(result.data.health.latest?.id).toBe('log-1');
    expect(result.data.health.latestErrorMessage).toBe('Printer offline');
  });

  it('rejects ESC/POS printing with sheet paper', async () => {
    const repository = {
      getRestaurantWithSettings: jest.fn().mockResolvedValue({
        id: 'restaurant-1',
        tenantId: 'tenant-1',
        settings: {},
      }),
    };
    const service = new AdminPrintingService(
      repository as never,
      {
        getIntegrationLogs: jest.fn().mockReturnValue({ items: [] }),
      } as never,
    );

    await expect(
      service.updateSettings(
        {
          uid: 'business-1',
          tid: 'tenant-1',
          rid: 'restaurant-1',
          role: 'BUSINESS_ADMIN',
        } as never,
        {},
        {
          printMode: 'ESC_POS',
          paperSize: 'A4',
        },
      ),
    ).rejects.toThrow('ESC/POS printing requires 58MM or 80MM paper');
  });

  it('forbids branch admin from querying another branch logs', async () => {
    const service = new AdminPrintingService(
      {} as never,
      {
        getIntegrationLogs: jest.fn(),
      } as never,
    );

    await expect(
      service.getLogs(
        {
          uid: 'branch-admin-1',
          tid: 'tenant-1',
          rid: 'restaurant-1',
          bid: 'branch-1',
          role: 'BRANCH_ADMIN',
        } as never,
        { branchId: 'branch-2', limit: 20 },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects local printing settings without a selected printer', async () => {
    const repository = {
      getRestaurantWithSettings: jest.fn().mockResolvedValue({
        id: 'restaurant-1',
        tenantId: 'tenant-1',
        settings: {},
      }),
      updateRestaurantSettings: jest.fn(),
    };
    const service = new AdminPrintingService(
      repository as never,
      { getIntegrationLogs: jest.fn() } as never,
    );

    await expect(
      service.updateSettings(
        {
          uid: 'business-1',
          tid: 'tenant-1',
          rid: 'restaurant-1',
          role: 'BUSINESS_ADMIN',
        } as never,
        {},
        { connectionType: 'USB' },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(repository.updateRestaurantSettings).not.toHaveBeenCalled();
  });

  it('records scoped local printer test events', async () => {
    const metrics = {
      recordIntegrationLog: jest.fn(),
    };
    const service = new AdminPrintingService({} as never, metrics as never);

    await service.reportEvent(
      {
        uid: 'branch-admin-1',
        tid: 'tenant-1',
        rid: 'restaurant-1',
        bid: 'branch-1',
        role: 'BRANCH_ADMIN',
      } as never,
      {},
      {
        event: 'test_print',
        status: 'success',
        message: 'Test print completed',
        printerName: 'Kitchen USB',
      },
    );

    expect(metrics.recordIntegrationLog).toHaveBeenCalledWith('printer', {
      status: 'success',
      message: 'Test print completed',
      meta: {
        tenantId: 'tenant-1',
        restaurantId: 'restaurant-1',
        branchId: 'branch-1',
        event: 'test_print',
        printerName: 'Kitchen USB',
      },
    });
  });

  it('forces POS printer settings to JWT restaurant and branch scope', async () => {
    const repository = {
      findBranchScope: jest.fn(),
      findRestaurantScope: jest.fn(),
      getRestaurantWithSettings: jest.fn().mockResolvedValue({
        id: 'restaurant-1',
        tenantId: 'tenant-1',
        settings: {},
      }),
      getBranchWithSettings: jest.fn().mockResolvedValue({
        id: 'branch-1',
        tenantId: 'tenant-1',
        restaurantId: 'restaurant-1',
        settings: {},
      }),
    };
    const service = new AdminPrintingService(
      repository as never,
      { getIntegrationLogs: jest.fn().mockReturnValue({ items: [] }) } as never,
    );

    await expect(
      service.getSettings(
        {
          uid: 'printer-1',
          tid: 'tenant-1',
          rid: 'restaurant-1',
          bid: 'branch-1',
          role: 'STAFF',
          accountType: 'POS_PRINTER',
        } as never,
        {},
      ),
    ).resolves.toMatchObject({
      data: {
        scope: {
          tenantId: 'tenant-1',
          restaurantId: 'restaurant-1',
          branchId: 'branch-1',
        },
      },
    });
    expect(repository.findBranchScope).not.toHaveBeenCalled();
    expect(repository.findRestaurantScope).not.toHaveBeenCalled();
  });

  it.each([
    [{ restaurantId: 'restaurant-2' }, 'another restaurant'],
    [{ branchId: 'branch-2' }, 'another branch'],
  ])(
    'rejects POS printer cross-scope request before repository lookup: %s',
    async (query, message) => {
      const repository = {
        findBranchScope: jest.fn(),
        findRestaurantScope: jest.fn(),
        getRestaurantWithSettings: jest.fn(),
        getBranchWithSettings: jest.fn(),
      };
      const service = new AdminPrintingService(
        repository as never,
        { getIntegrationLogs: jest.fn() } as never,
      );

      await expect(
        service.getSettings(
          {
            uid: 'printer-1',
            tid: 'tenant-1',
            rid: 'restaurant-1',
            bid: 'branch-1',
            role: 'STAFF',
            accountType: 'POS_PRINTER',
          } as never,
          query,
        ),
      ).rejects.toThrow(message);
      expect(repository.findBranchScope).not.toHaveBeenCalled();
      expect(repository.findRestaurantScope).not.toHaveBeenCalled();
      expect(repository.getRestaurantWithSettings).not.toHaveBeenCalled();
      expect(repository.getBranchWithSettings).not.toHaveBeenCalled();
    },
  );
});
