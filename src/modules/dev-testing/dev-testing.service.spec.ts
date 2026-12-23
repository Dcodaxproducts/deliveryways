import 'reflect-metadata';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { UserRoleEnum } from '../../common/enums';
import { UsersService } from '../users/users.service';
import { DevTestingRepository } from './dev-testing.repository';
import { DevTestingService } from './dev-testing.service';

describe('DevTestingService', () => {
  let service: DevTestingService;
  let usersService: Partial<Record<keyof UsersService, jest.Mock>>;
  let devTestingRepository: Partial<
    Record<keyof DevTestingRepository, jest.Mock>
  >;

  beforeEach(() => {
    usersService = {
      findManyForDevResolution: jest.fn(),
      setApprovalStatus: jest.fn(),
      deleteManyByIds: jest.fn(),
    };

    devTestingRepository = {
      findActivePackagePlan: jest.fn(),
      findAccountsByEmail: jest.fn(),
      deleteCustomerWithDependencies: jest.fn(),
      deleteNonCustomerUser: jest.fn(),
      getBusinessAdminDeletionBlockers: jest.fn(),
    };

    service = new DevTestingService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      usersService as unknown as UsersService,
      devTestingRepository as unknown as DevTestingRepository,
    );
  });

  it('approves a single matched user by email and restaurant scope', async () => {
    usersService.findManyForDevResolution!.mockResolvedValue([
      {
        id: 'customer-1',
        email: 'customer@example.com',
        role: UserRoleEnum.CUSTOMER,
        restaurantId: 'restaurant-1',
        isApproved: false,
      },
    ]);
    usersService.setApprovalStatus!.mockResolvedValue({
      id: 'customer-1',
      email: 'customer@example.com',
      role: UserRoleEnum.CUSTOMER,
      restaurantId: 'restaurant-1',
      isApproved: true,
    });

    const result = await service.approveUser({
      email: 'customer@example.com',
      role: UserRoleEnum.CUSTOMER,
      restaurantId: 'restaurant-1',
    });

    expect(usersService.findManyForDevResolution).toHaveBeenCalledWith({
      id: undefined,
      email: 'customer@example.com',
      role: UserRoleEnum.CUSTOMER,
      restaurantId: 'restaurant-1',
    });
    expect(usersService.setApprovalStatus).toHaveBeenCalledWith(
      'customer-1',
      true,
    );
    expect(result.data.isApproved).toBe(true);
  });

  it('rejects ambiguous email matches', async () => {
    usersService.findManyForDevResolution!.mockResolvedValue([
      {
        id: 'customer-1',
        email: 'shared@example.com',
        role: UserRoleEnum.CUSTOMER,
        restaurantId: 'restaurant-1',
        isApproved: false,
      },
      {
        id: 'customer-2',
        email: 'shared@example.com',
        role: UserRoleEnum.CUSTOMER,
        restaurantId: 'restaurant-2',
        isApproved: false,
      },
    ]);

    await expect(
      service.approveUser({
        email: 'shared@example.com',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('deletes a single matched user by id', async () => {
    usersService.findManyForDevResolution!.mockResolvedValue([
      {
        id: 'branch-admin-1',
        email: 'branch@example.com',
        role: UserRoleEnum.BRANCH_ADMIN,
        restaurantId: 'restaurant-1',
        isApproved: true,
      },
    ]);
    const result = await service.deleteUser({
      id: 'branch-admin-1',
    });

    expect(devTestingRepository.deleteNonCustomerUser).toHaveBeenCalledWith(
      'branch-admin-1',
    );
    expect(result.data.deleted).toBe(true);
  });

  it('throws not found when no user matches', async () => {
    usersService.findManyForDevResolution!.mockResolvedValue([]);

    await expect(
      service.deleteUser({
        email: 'missing@example.com',
      }),
    ).rejects.toThrow(NotFoundException);
  });

  it('returns all accounts linked to an email across user, staff, and deliveryman', async () => {
    devTestingRepository.findAccountsByEmail!.mockResolvedValue({
      users: [
        {
          id: 'user-1',
          email: 'shared@example.com',
          role: UserRoleEnum.CUSTOMER,
          restaurantId: 'restaurant-1',
          isActive: true,
          deletedAt: null,
        },
      ],
      staffUsers: [
        {
          id: 'staff-1',
          email: 'shared@example.com',
          panelType: 'BRANCH_ADMIN',
          restaurantId: 'restaurant-1',
          branchId: 'branch-1',
          isActive: true,
          deletedAt: null,
        },
      ],
      deliverymen: [
        {
          id: 'deliveryman-1',
          email: 'shared@example.com',
          restaurantId: 'restaurant-1',
          branchId: 'branch-1',
          status: 'AVAILABLE',
          isActive: true,
          deletedAt: null,
        },
      ],
    });

    const result = await service.lookupAccountsByEmail('Shared@example.com');

    expect(devTestingRepository.findAccountsByEmail).toHaveBeenCalledWith(
      'shared@example.com',
    );
    expect(result.data.totalAccounts).toBe(3);
    expect(result.data.accounts).toEqual([
      expect.objectContaining({ accountType: 'user', id: 'user-1' }),
      expect.objectContaining({ accountType: 'staff', id: 'staff-1' }),
      expect.objectContaining({
        accountType: 'deliveryman',
        id: 'deliveryman-1',
      }),
    ]);
  });
});
