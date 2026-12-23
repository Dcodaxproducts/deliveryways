import { ForbiddenException } from '@nestjs/common';
import { StaffMenuAccessService } from './staff-menu-access.service';
import { UserRoleEnum } from '../../common/enums';

describe('StaffMenuAccessService', () => {
  const makeService = (staff: unknown) => {
    const repository = {
      findStaffAccessById: jest.fn().mockResolvedValue(staff),
    };

    return {
      service: new StaffMenuAccessService(repository as never),
      repository,
    };
  };

  const user = {
    uid: 'staff-1',
    role: UserRoleEnum.STAFF,
    actorType: 'STAFF' as const,
  };

  it('allows staff menu writes when permission and restaurant assignment match', async () => {
    const { service } = makeService({
      id: 'staff-1',
      restaurantId: null,
      branchId: null,
      restaurantAccess: { restaurantIds: ['restaurant-1'], branchIds: [] },
      isActive: true,
      deletedAt: null,
      staffRole: {
        permissions: [{ access: 'menu', operations: ['write'] }],
        restaurantAccess: { restaurantIds: ['restaurant-1'], branchIds: [] },
        isActive: true,
        deletedAt: null,
      },
    });

    await expect(
      service.assertCanAccessRestaurant(user, 'restaurant-1', 'write'),
    ).resolves.toBeUndefined();
  });

  it('allows granular update permission for aggregate reads and updates', async () => {
    const { service } = makeService({
      id: 'staff-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      restaurantAccess: {
        restaurantIds: ['restaurant-1'],
        branchIds: ['branch-1'],
      },
      isActive: true,
      deletedAt: null,
      staffRole: {
        permissions: [{ access: 'menu-management', operations: ['update'] }],
        restaurantAccess: null,
        isActive: true,
        deletedAt: null,
      },
    });

    await expect(
      service.assertCanAccessBranch(user, 'branch-1', 'restaurant-1', 'read'),
    ).resolves.toBeUndefined();
    await expect(
      service.assertCanAccessBranch(user, 'branch-1', 'restaurant-1', 'update'),
    ).resolves.toBeUndefined();
  });

  it('rejects POS-only permission for ordinary staff aggregate access', async () => {
    const { service } = makeService({
      id: 'staff-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      restaurantAccess: {
        restaurantIds: ['restaurant-1'],
        branchIds: ['branch-1'],
      },
      isActive: true,
      deletedAt: null,
      staffRole: {
        permissions: [{ access: 'auto-printing-pos', operations: ['update'] }],
        restaurantAccess: null,
        isActive: true,
        deletedAt: null,
      },
    });

    await expect(
      service.assertCanAccessBranch(user, 'branch-1', 'restaurant-1', 'update'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('denies staff menu writes without write permission', async () => {
    const { service } = makeService({
      id: 'staff-1',
      restaurantId: null,
      branchId: null,
      restaurantAccess: { restaurantIds: ['restaurant-1'], branchIds: [] },
      isActive: true,
      deletedAt: null,
      staffRole: {
        permissions: [{ access: 'menu', operations: ['read'] }],
        restaurantAccess: { restaurantIds: ['restaurant-1'], branchIds: [] },
        isActive: true,
        deletedAt: null,
      },
    });

    await expect(
      service.assertCanAccessRestaurant(user, 'restaurant-1', 'write'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('denies staff menu access outside assigned restaurants', async () => {
    const { service } = makeService({
      id: 'staff-1',
      restaurantId: null,
      branchId: null,
      restaurantAccess: { restaurantIds: ['restaurant-1'], branchIds: [] },
      isActive: true,
      deletedAt: null,
      staffRole: {
        permissions: [{ access: 'menu', operations: ['read', 'write'] }],
        restaurantAccess: { restaurantIds: ['restaurant-1'], branchIds: [] },
        isActive: true,
        deletedAt: null,
      },
    });

    await expect(
      service.assertCanAccessRestaurant(user, 'restaurant-2', 'read'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('allows staff menu access to any restaurant with all-restaurants scope', async () => {
    const { service } = makeService({
      id: 'staff-1',
      restaurantId: null,
      branchId: null,
      restaurantAccess: {
        restaurantIds: [],
        branchIds: [],
        allRestaurants: true,
      },
      isActive: true,
      deletedAt: null,
      staffRole: {
        permissions: [{ access: 'menu', operations: ['read'] }],
        restaurantAccess: null,
        isActive: true,
        deletedAt: null,
      },
    });

    await expect(
      service.assertCanAccessRestaurant(user, 'future-restaurant', 'read'),
    ).resolves.toBeUndefined();
  });
});
