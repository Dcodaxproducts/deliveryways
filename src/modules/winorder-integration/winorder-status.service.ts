import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma, WinOrderStatusEventResult } from '@prisma/client';
import { createHash } from 'node:crypto';
import {
  IntegrationOrderStatus,
  ORDERS_INTEGRATION_PORT,
  OrdersIntegrationPort,
} from '../orders';
import { WinOrderTrackingStatusDto } from './dto';
import { WinOrderConnectionService } from './winorder-connection.service';
import { WinOrderMachineContext } from './winorder-machine-context';
import { WinOrderStatusRepository } from './winorder-status.repository';

@Injectable()
export class WinOrderStatusService {
  private readonly logger = new Logger(WinOrderStatusService.name);

  constructor(
    @Inject(ORDERS_INTEGRATION_PORT)
    private readonly orders: OrdersIntegrationPort,
    private readonly connections: WinOrderConnectionService,
    private readonly repository: WinOrderStatusRepository,
  ) {}

  async process(
    machine: WinOrderMachineContext,
    duplicateUsername: string | undefined,
    duplicatePassword: string | undefined,
    dto: WinOrderTrackingStatusDto,
  ) {
    if (Boolean(duplicateUsername) !== Boolean(duplicatePassword)) {
      throw new UnauthorizedException('Invalid integration credentials');
    }
    if (duplicateUsername && duplicatePassword) {
      const duplicateAuth = await this.connections.authenticate(
        duplicateUsername,
        duplicatePassword,
      );
      if (duplicateAuth.connectionId !== machine.connectionId) {
        throw new UnauthorizedException('Invalid integration credentials');
      }
    }

    const callback = this.normalize(dto);
    const fingerprint = this.fingerprint(callback);
    const existingEvent = await this.repository.findEvent(machine, fingerprint);
    const orderExport = await this.repository.findExport(
      machine,
      callback.ordersid,
    );
    if (!orderExport) {
      throw new NotFoundException('Exported order not found');
    }

    const normalizedStatus = callback.trackingstatus;
    try {
      if (
        normalizedStatus === '0' ||
        normalizedStatus === 'OK' ||
        normalizedStatus === 'SAVED'
      ) {
        if (
          existingEvent &&
          existingEvent.result !== WinOrderStatusEventResult.FAILED
        ) {
          return { success: true };
        }
        await this.repository.acknowledge(machine, orderExport.id);
        await this.record(
          machine,
          orderExport.id,
          fingerprint,
          callback,
          WinOrderStatusEventResult.PROCESSED,
        );
        return { success: true };
      }

      const target = this.orderStatus(normalizedStatus);
      if (target) {
        await this.orders.applyStatus({
          tenantId: machine.tenantId,
          restaurantId: machine.restaurantId,
          branchId: machine.branchId,
          orderId: callback.ordersid,
          status: target,
          estimatedPreparationMinutes: callback.deliver_minutes,
          estimatedCompletionAt: callback.deliver_eta
            ? new Date(callback.deliver_eta)
            : undefined,
        });
      }

      if (
        existingEvent &&
        existingEvent.result !== WinOrderStatusEventResult.FAILED
      ) {
        this.logger.debug(
          `Reconciled replayed WinOrder status ${normalizedStatus} for order ${callback.ordersid}`,
        );
        return { success: true };
      }

      const result =
        normalizedStatus === '9'
          ? WinOrderStatusEventResult.FAILED
          : target
            ? WinOrderStatusEventResult.PROCESSED
            : WinOrderStatusEventResult.IGNORED;
      await this.record(machine, orderExport.id, fingerprint, callback, result);
      if (result === WinOrderStatusEventResult.FAILED) {
        await this.repository.recordConnectionError(
          machine,
          callback.message ?? 'WinOrder import error',
        );
      }
      return { success: true };
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Status processing failed';
      await this.repository.recordConnectionError(machine, message);
      await this.record(
        machine,
        orderExport.id,
        fingerprint,
        callback,
        WinOrderStatusEventResult.FAILED,
        message,
      );
      throw error;
    }
  }

  private normalize(dto: WinOrderTrackingStatusDto): NormalizedTrackingStatus {
    const ordersid = this.aliasValue('order ID', dto.ordersid, dto.OrdersID);
    const trackingstatus = this.aliasValue(
      'tracking status',
      dto.trackingstatus,
      dto.TrackingStatus,
    ).toUpperCase();

    return {
      ordersid,
      trackingstatus,
      message: dto.message,
      deliver_minutes: dto.deliver_minutes,
      deliver_eta: dto.deliver_eta,
      reject_reason: dto.reject_reason,
    };
  }

  private aliasValue(
    label: string,
    canonical: string | undefined,
    pascalCase: string | undefined,
  ): string {
    const first = canonical?.trim();
    const second = pascalCase?.trim();
    if (!first && !second) {
      throw new BadRequestException(`Missing WinOrder ${label}`);
    }
    if (first && second && first !== second) {
      throw new BadRequestException(`Conflicting WinOrder ${label} aliases`);
    }
    return (first ?? second) as string;
  }

  private orderStatus(status: string): IntegrationOrderStatus | null {
    const mapping: Record<string, IntegrationOrderStatus | null> = {
      '1': 'CONFIRMED',
      '2': 'PREPARING',
      '3': 'PREPARING',
      '4': 'PREPARING',
      '5': 'OUT_FOR_DELIVERY',
      '6': 'COMPLETED',
      '7': 'REJECTED',
      '8': null,
      '9': null,
      '10': 'CANCELLED',
      '11': null,
    };
    if (!(status in mapping)) {
      throw new BadRequestException('Unsupported WinOrder tracking status');
    }
    return mapping[status];
  }

  private fingerprint(dto: NormalizedTrackingStatus): string {
    return createHash('sha256')
      .update(
        [
          dto.ordersid,
          dto.trackingstatus,
          dto.message ?? '',
          dto.deliver_minutes ?? '',
          dto.deliver_eta ?? '',
          dto.reject_reason ?? '',
        ].join('|'),
      )
      .digest('hex');
  }

  private record(
    machine: WinOrderMachineContext,
    exportId: string,
    fingerprint: string,
    dto: NormalizedTrackingStatus,
    result: WinOrderStatusEventResult,
    errorMessage?: string,
  ) {
    return this.repository.record({
      machine,
      exportId,
      orderId: dto.ordersid,
      fingerprint,
      trackingStatus: dto.trackingstatus,
      message: dto.message,
      deliverMinutes: dto.deliver_minutes,
      deliverEta: dto.deliver_eta ? new Date(dto.deliver_eta) : undefined,
      rejectReason: dto.reject_reason,
      rawPayload: dto as unknown as Prisma.InputJsonValue,
      result,
      errorMessage,
    });
  }
}

type NormalizedTrackingStatus = {
  ordersid: string;
  trackingstatus: string;
  message?: string;
  deliver_minutes?: number;
  deliver_eta?: string;
  reject_reason?: string;
};
