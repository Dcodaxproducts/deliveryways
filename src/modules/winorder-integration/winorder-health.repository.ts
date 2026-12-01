import { Injectable } from '@nestjs/common';
import { WinOrderExportState, WinOrderStatusEventResult } from '@prisma/client';
import { PrismaService } from '../../database';
import { WinOrderConnectionScope } from './winorder-connection.repository';

@Injectable()
export class WinOrderHealthRepository {
  constructor(private readonly prisma: PrismaService) {}

  async get(scope: WinOrderConnectionScope, connectionId: string) {
    const [exportCounts, recentEvents, acknowledgementsWithoutLifecycleStatus] =
      await Promise.all([
        this.prisma.winOrderOrderExport.groupBy({
          by: ['state'],
          where: { ...scope, connectionId },
          _count: { _all: true },
        }),
        this.prisma.winOrderStatusEvent.findMany({
          where: { ...scope, connectionId },
          orderBy: [{ processedAt: 'desc' }],
          take: 20,
          select: {
            id: true,
            orderId: true,
            trackingStatus: true,
            result: true,
            errorMessage: true,
            processedAt: true,
          },
        }),
        this.prisma.winOrderOrderExport.findMany({
          where: {
            ...scope,
            connectionId,
            state: WinOrderExportState.ACKNOWLEDGED,
            statusEvents: {
              none: {
                result: WinOrderStatusEventResult.PROCESSED,
                trackingStatus: {
                  in: ['1', '2', '3', '4', '5', '6', '7', '10'],
                },
              },
            },
          },
          orderBy: [{ acknowledgedAt: 'asc' }, { id: 'asc' }],
          take: 20,
          select: { orderId: true, acknowledgedAt: true },
        }),
      ]);
    return {
      exportCounts: Object.fromEntries(
        exportCounts.map((item) => [item.state, item._count._all]),
      ),
      recentEvents,
      acknowledgementsWithoutLifecycleStatus,
    };
  }

  async retryFailed(
    scope: WinOrderConnectionScope,
    connectionId: string,
  ): Promise<number> {
    const result = await this.prisma.winOrderOrderExport.updateMany({
      where: {
        ...scope,
        connectionId,
        state: WinOrderExportState.FAILED,
        acknowledgedAt: null,
      },
      data: {
        state: WinOrderExportState.PENDING,
        leaseToken: null,
        leaseExpiresAt: null,
        failedAt: null,
        lastError: null,
      },
    });
    return result.count;
  }
}
