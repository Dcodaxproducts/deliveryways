import { Injectable, NotFoundException } from '@nestjs/common';
import { AuthUserContext } from '../../common/decorators';
import { WinOrderConnectionRepository } from './winorder-connection.repository';
import { WinOrderConnectionService } from './winorder-connection.service';
import { WinOrderHealthRepository } from './winorder-health.repository';

@Injectable()
export class WinOrderHealthService {
  constructor(
    private readonly connectionService: WinOrderConnectionService,
    private readonly connectionRepository: WinOrderConnectionRepository,
    private readonly healthRepository: WinOrderHealthRepository,
  ) {}

  async get(user: AuthUserContext, branchId: string) {
    const scope = await this.connectionService.resolveAdminScope(
      user,
      branchId,
    );
    const connection = await this.connectionRepository.findByBranch(scope);
    if (!connection) {
      throw new NotFoundException('WinOrder connection not found');
    }
    const health = await this.healthRepository.get(scope, connection.id);
    const callbackDiagnostic = health.acknowledgementsWithoutLifecycleStatus
      .length
      ? {
          code: 'WINORDER_STATUS_CALLBACK_MISSING',
          message:
            'WinOrder acknowledged exported orders with status 0 but sent no lifecycle status (1-7/10). Configure the active WinOrder EShop/REST interface to call this connection SendTrackingStatus URL with the same Basic credentials; acknowledgement or item mapping alone does not confirm an order.',
          callbackUrl: this.callbackUrl(connection.storeId),
        }
      : null;
    return {
      data: {
        connection,
        ...health,
        callbackDiagnostic,
      },
      message: 'WinOrder health fetched successfully',
    };
  }

  private callbackUrl(storeId: number | null): string {
    const suffix = storeId === null ? '' : `/${storeId}`;
    return `/api/v1/winorder${suffix}/SendTrackingStatus`;
  }

  async retryFailed(user: AuthUserContext, branchId: string) {
    const scope = await this.connectionService.resolveAdminScope(
      user,
      branchId,
      true,
    );
    const connection = await this.connectionRepository.findByBranch(scope);
    if (!connection) {
      throw new NotFoundException('WinOrder connection not found');
    }
    const count = await this.healthRepository.retryFailed(scope, connection.id);
    return {
      data: { retried: count },
      message: 'Eligible WinOrder exports queued for retry',
    };
  }
}
