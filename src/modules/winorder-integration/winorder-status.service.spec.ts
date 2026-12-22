import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { WinOrderStatusEventResult } from '@prisma/client';
import { WinOrderStatusService } from './winorder-status.service';

describe('WinOrderStatusService', () => {
  const machine = {
    connectionId: 'connection-1',
    tenantId: 'tenant-1',
    restaurantId: 'restaurant-1',
    branchId: 'branch-1',
    storeId: 41,
  };

  const makeService = () => {
    const orders = { applyStatus: jest.fn() };
    const connections = { authenticate: jest.fn().mockResolvedValue(machine) };
    const repository = {
      findEvent: jest.fn().mockResolvedValue(null),
      findExport: jest.fn().mockResolvedValue({ id: 'export-1' }),
      record: jest.fn(),
      acknowledge: jest.fn(),
      recordConnectionError: jest.fn(),
    };
    return {
      service: new WinOrderStatusService(
        orders as never,
        connections as never,
        repository as never,
      ),
      orders,
      connections,
      repository,
    };
  };

  it.each(['0', 'OK'])(
    'acknowledges legacy export status %s without mutating order lifecycle',
    async (trackingstatus) => {
      const { service, orders, repository } = makeService();
      await service.process(machine, 'wo_user', 'secret', {
        ordersid: 'order-1',
        trackingstatus,
      });

      expect(repository.acknowledge).toHaveBeenCalledWith(machine, 'export-1');
      expect(orders.applyStatus).not.toHaveBeenCalled();
      expect(repository.record).toHaveBeenCalledWith(
        expect.objectContaining({
          result: WinOrderStatusEventResult.PROCESSED,
          trackingStatus: trackingstatus,
        }),
      );
    },
  );

  it('acknowledges WinOrder 2026 SAVED without changing lifecycle state', async () => {
    const { service, orders, repository } = makeService();

    await service.process(machine, undefined, undefined, {
      OrdersID: 'cmxydsyz3000t07p9cwi31rrx',
      TrackingStatus: 'SAVED',
    });

    expect(repository.acknowledge).toHaveBeenCalledWith(machine, 'export-1');
    expect(orders.applyStatus).not.toHaveBeenCalled();
    expect(repository.recordConnectionError).not.toHaveBeenCalled();
    expect(repository.record).toHaveBeenCalledWith(
      expect.objectContaining({
        orderId: 'cmxydsyz3000t07p9cwi31rrx',
        trackingStatus: 'SAVED',
        result: WinOrderStatusEventResult.PROCESSED,
      }),
    );
  });

  it('handles a repeated SAVED callback idempotently', async () => {
    const { service, orders, repository } = makeService();
    repository.findEvent.mockResolvedValue({
      id: 'event-1',
      result: WinOrderStatusEventResult.PROCESSED,
    });

    await service.process(machine, undefined, undefined, {
      ordersid: 'cmxydsyz3000t07p9cwi31rrx',
      trackingstatus: ' saved ',
    });

    expect(repository.acknowledge).not.toHaveBeenCalled();
    expect(repository.record).not.toHaveBeenCalled();
    expect(orders.applyStatus).not.toHaveBeenCalled();
  });

  it.each([
    ['1', 'CONFIRMED'],
    ['2', 'PREPARING'],
    ['3', 'PREPARING'],
    ['4', 'PREPARING'],
    ['5', 'OUT_FOR_DELIVERY'],
    ['6', 'COMPLETED'],
    ['7', 'REJECTED'],
    ['10', 'CANCELLED'],
  ])('maps WinOrder status %s to %s', async (trackingstatus, status) => {
    const { service, orders, connections } = makeService();

    await service.process(machine, undefined, undefined, {
      ordersid: 'order-1',
      trackingstatus,
      deliver_minutes: 25,
    });

    expect(connections.authenticate).not.toHaveBeenCalled();
    expect(orders.applyStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        orderId: 'order-1',
        status,
        estimatedPreparationMinutes: 25,
      }),
    );
  });

  it('rejects an incomplete duplicate credential pair', async () => {
    const { service } = makeService();

    await expect(
      service.process(machine, 'wo_user', undefined, {
        ordersid: 'order-1',
        trackingstatus: '1',
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('reconciles processed duplicate callbacks without repeating audit writes', async () => {
    const { service, orders, repository } = makeService();
    repository.findEvent.mockResolvedValue({
      id: 'event-1',
      result: WinOrderStatusEventResult.PROCESSED,
    });

    await service.process(machine, 'wo_user', 'secret', {
      ordersid: 'order-1',
      trackingstatus: '6',
    });

    expect(repository.findExport).toHaveBeenCalledWith(machine, 'order-1');
    expect(orders.applyStatus).toHaveBeenCalledWith(
      expect.objectContaining({ orderId: 'order-1', status: 'COMPLETED' }),
    );
    expect(repository.record).not.toHaveBeenCalled();
  });

  it('replays a previously failed callback and records the successful retry', async () => {
    const { service, orders, repository } = makeService();
    repository.findEvent.mockResolvedValue({
      id: 'event-1',
      result: WinOrderStatusEventResult.FAILED,
    });

    await service.process(machine, undefined, undefined, {
      ordersid: 'order-1',
      trackingstatus: '2',
    });

    expect(orders.applyStatus).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'PREPARING' }),
    );
    expect(repository.record).toHaveBeenCalledWith(
      expect.objectContaining({ result: WinOrderStatusEventResult.PROCESSED }),
    );
  });

  it('audits status 9 as failed and records the scoped connection error', async () => {
    const { service, orders, repository } = makeService();

    await service.process(machine, undefined, undefined, {
      ordersid: 'order-1',
      trackingstatus: '9',
      message: 'Import rejected by WinOrder',
    });

    expect(orders.applyStatus).not.toHaveBeenCalled();
    expect(repository.recordConnectionError).toHaveBeenCalledWith(
      machine,
      'Import rejected by WinOrder',
    );
    expect(repository.record).toHaveBeenCalledWith(
      expect.objectContaining({
        machine,
        result: WinOrderStatusEventResult.FAILED,
        trackingStatus: '9',
      }),
    );
  });

  it.each(['8', '11'])(
    'audits informational status %s as ignored without lifecycle mutation',
    async (trackingstatus) => {
      const { service, orders, repository } = makeService();

      await service.process(machine, undefined, undefined, {
        ordersid: 'order-1',
        trackingstatus,
      });

      expect(orders.applyStatus).not.toHaveBeenCalled();
      expect(repository.recordConnectionError).not.toHaveBeenCalled();
      expect(repository.record).toHaveBeenCalledWith(
        expect.objectContaining({
          machine,
          result: WinOrderStatusEventResult.IGNORED,
          trackingStatus: trackingstatus,
        }),
      );
    },
  );

  it('accepts the published PascalCase WinOrder callback field names', async () => {
    const { service, orders, repository } = makeService();

    await service.process(machine, undefined, undefined, {
      OrdersID: 'order-1',
      TrackingStatus: ' 1 ',
    });

    expect(orders.applyStatus).toHaveBeenCalledWith(
      expect.objectContaining({ orderId: 'order-1', status: 'CONFIRMED' }),
    );
    expect(repository.record).toHaveBeenCalledWith(
      expect.objectContaining({
        orderId: 'order-1',
        trackingStatus: '1',
        result: WinOrderStatusEventResult.PROCESSED,
      }),
    );
  });

  it('rejects conflicting callback aliases', async () => {
    const { service, orders, repository } = makeService();

    await expect(
      service.process(machine, undefined, undefined, {
        ordersid: 'order-1',
        OrdersID: 'spoofed-order',
        trackingstatus: '1',
        TrackingStatus: '1',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(repository.findExport).not.toHaveBeenCalled();
    expect(orders.applyStatus).not.toHaveBeenCalled();
  });

  it('rejects unknown tracking states without changing the order', async () => {
    const { service, orders, repository } = makeService();

    await expect(
      service.process(machine, undefined, undefined, {
        ordersid: 'order-1',
        trackingstatus: 'SAVED_LATER',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(orders.applyStatus).not.toHaveBeenCalled();
    expect(repository.record).toHaveBeenCalledWith(
      expect.objectContaining({ result: WinOrderStatusEventResult.FAILED }),
    );
  });
});
