import {
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { AuthUserContext } from '../decorators';
import { CurrentSessionRepository } from './current-session.repository';

@Injectable()
export class CurrentSessionValidator {
  constructor(private readonly repository: CurrentSessionRepository) {}

  async assertCurrentSession(
    user: AuthUserContext,
    allowSoftDeleted = false,
  ): Promise<void> {
    if (!user.uid || !Number.isInteger(user.ver)) {
      throw new UnauthorizedException('Session is no longer valid');
    }

    if (user.actorType === 'STAFF') {
      await this.assertStaffSession(user, allowSoftDeleted);
      return;
    }

    if (user.actorType === 'DELIVERYMAN' || user.role === 'DELIVERYMAN') {
      await this.assertDeliverymanSession(user, allowSoftDeleted);
      return;
    }

    await this.assertUserSession(user, allowSoftDeleted);
  }

  private async assertStaffSession(
    user: AuthUserContext,
    allowSoftDeleted: boolean,
  ): Promise<void> {
    const staff = await this.repository.findStaff(user.uid);

    if (
      !staff ||
      staff.authVersion !== user.ver ||
      !staff.isActive ||
      staff.tenantId !== (user.tid ?? null) ||
      staff.restaurantId !== (user.rid ?? null) ||
      staff.branchId !== (user.bid ?? null) ||
      staff.ownerUserId !== user.ownerUserId ||
      staff.staffRoleId !== user.staffRoleId ||
      staff.panelType !== user.panelType ||
      staff.accountType !== user.accountType ||
      !staff.staffRole.isActive ||
      staff.staffRole.deletedAt
    ) {
      throw new UnauthorizedException('Session is no longer valid');
    }

    if (staff.deletedAt && !allowSoftDeleted) {
      throw new ForbiddenException({
        message: 'Staff account has been deleted',
        error: 'ACCOUNT_DELETED',
        details: {
          deletionScheduled: false,
          canCancelDeletion: false,
        },
      });
    }
  }

  private async assertDeliverymanSession(
    user: AuthUserContext,
    allowSoftDeleted: boolean,
  ): Promise<void> {
    const deliveryman = await this.repository.findDeliveryman(user.uid);

    if (
      !deliveryman ||
      deliveryman.authVersion !== user.ver ||
      !deliveryman.isActive ||
      deliveryman.tenantId !== user.tid ||
      deliveryman.restaurantId !== user.rid ||
      deliveryman.branchId !== user.bid
    ) {
      throw new UnauthorizedException('Session is no longer valid');
    }

    if (deliveryman.deletedAt && !allowSoftDeleted) {
      throw new ForbiddenException({
        message: 'Deliveryman account has been deleted',
        error: 'ACCOUNT_DELETED',
        details: {
          deletionScheduled: false,
          canCancelDeletion: false,
        },
      });
    }
  }

  private async assertUserSession(
    user: AuthUserContext,
    allowSoftDeleted: boolean,
  ): Promise<void> {
    const dbUser = await this.repository.findUser(user.uid);

    const isBusinessAdmin =
      dbUser?.role === 'BUSINESS_ADMIN' &&
      String(user.role) === 'BUSINESS_ADMIN';
    const restaurantScopeMatches = isBusinessAdmin
      ? user.rid === null || dbUser?.restaurantId === user.rid
      : dbUser?.restaurantId === (user.rid ?? null);
    const branchScopeMatches = isBusinessAdmin
      ? user.bid === null || dbUser?.branchId === user.bid
      : dbUser?.branchId === (user.bid ?? null);

    if (
      !dbUser ||
      dbUser.authVersion !== user.ver ||
      !dbUser.isActive ||
      String(dbUser.role) !== String(user.role) ||
      dbUser.tenantId !== (user.tid ?? null) ||
      !restaurantScopeMatches ||
      !branchScopeMatches
    ) {
      throw new UnauthorizedException('Session is no longer valid');
    }

    if (allowSoftDeleted) return;

    if (dbUser.deletedAt) {
      if (dbUser.deleteAfter && dbUser.deleteAfter > new Date()) {
        throw new ForbiddenException({
          message:
            'Your account is scheduled to delete. Request cancel deletion in order to cancel.',
          error: 'ACCOUNT_DELETION_SCHEDULED',
          details: {
            deletionScheduled: true,
            canCancelDeletion: true,
            deleteAfter: dbUser.deleteAfter.toISOString(),
          },
        });
      }

      throw new ForbiddenException({
        message: 'Account has been deleted',
        error: 'ACCOUNT_DELETED',
        details: {
          deletionScheduled: false,
          canCancelDeletion: false,
        },
      });
    }

    if (
      dbUser.role === 'BRANCH_ADMIN' &&
      dbUser.branchId &&
      dbUser.tenantId &&
      dbUser.restaurantId
    ) {
      const branch = await this.repository.findScopedBranch({
        id: dbUser.branchId,
        tenantId: dbUser.tenantId,
        restaurantId: dbUser.restaurantId,
      });

      if (branch?.deletedAt) {
        throw new ForbiddenException({
          message:
            'Your account is scheduled to delete. Request cancel deletion in order to cancel.',
          error: 'ACCOUNT_DELETION_SCHEDULED',
          details: {
            deletionScheduled: true,
            canCancelDeletion: true,
            deleteAfter: null,
            reason: 'ASSIGNED_BRANCH_SOFT_DELETED',
          },
        });
      }
    }
  }
}
