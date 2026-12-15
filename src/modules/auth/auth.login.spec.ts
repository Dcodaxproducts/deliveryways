import 'reflect-metadata';
import {
  BadRequestException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { StaffAccountType } from '@prisma/client';
import { AuthService } from './auth.service';
import { UserRoleEnum } from '../../common/enums';
import { UsersService } from '../users/users.service';
import { StaffManagementRepository } from '../staff-management/staff-management.repository';

describe('AuthService login', () => {
  let service: AuthService;
  let usersService: Partial<Record<keyof UsersService, jest.Mock>>;
  let staffManagementRepository: Partial<
    Record<keyof StaffManagementRepository, jest.Mock>
  >;
  let prismaService: {
    branch: { findFirst: jest.Mock };
    tenantSubscription: { findFirst: jest.Mock };
    deliveryman: {
      findFirst: jest.Mock;
      findUnique: jest.Mock;
      update: jest.Mock;
    };
  };
  let jwtService: { signAsync: jest.Mock; verifyAsync: jest.Mock };

  beforeEach(() => {
    usersService = {
      findByEmail: jest.fn(),
      findByEmailIncludingDeleted: jest.fn(),
      findManyForDevResolution: jest.fn(),
      findById: jest.fn(),
      cancelDeleteUser: jest.fn(),
      setRefreshTokenHash: jest.fn(),
    };

    staffManagementRepository = {
      findById: jest.fn(),
      findByEmail: jest.fn(),
      findPosPrinterByLoginIdentifier: jest.fn(),
      update: jest.fn(),
    };

    prismaService = {
      branch: {
        findFirst: jest.fn(),
      },
      tenantSubscription: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
      deliveryman: {
        findFirst: jest.fn(),
        findUnique: jest.fn(),
        update: jest.fn(),
      },
    };

    jwtService = {
      signAsync: jest
        .fn()
        .mockResolvedValueOnce('access-token')
        .mockResolvedValueOnce('refresh-token')
        .mockResolvedValueOnce('access-token-2')
        .mockResolvedValueOnce('refresh-token-2'),
      verifyAsync: jest.fn(),
    };

    service = new AuthService(
      prismaService as never,
      jwtService as never,
      {} as never,
      {} as never,
      {} as never,
      usersService as unknown as UsersService,
      { sendEmail: jest.fn().mockResolvedValue(undefined) } as never,
      staffManagementRepository as never,
    );

    jest.spyOn(bcrypt, 'compare').mockResolvedValue(true as never);
    jest.spyOn(bcrypt, 'hash').mockResolvedValue('hashed-refresh' as never);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('requires restaurantId for customer login', async () => {
    usersService.findManyForDevResolution!.mockResolvedValue([
      {
        id: 'customer-1',
        email: 'customer@example.com',
        password: 'hashed-password',
        role: UserRoleEnum.CUSTOMER,
        tenantId: 'tenant-1',
        restaurantId: 'restaurant-1',
        branchId: null,
        isVerified: true,
        isApproved: true,
        isActive: true,
        isGuest: false,
        deletedAt: null,
        deleteAfter: null,
        profile: null,
      },
    ]);

    await expect(
      service.login({
        email: 'customer@example.com',
        password: 'Password@123',
      }),
    ).rejects.toThrow(BadRequestException);

    expect(usersService.findManyForDevResolution).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'customer@example.com',
        includeDeleted: true,
      }),
    );
  });

  it('uses restaurantId when customer logs in', async () => {
    usersService.findByEmailIncludingDeleted!.mockResolvedValue({
      id: 'customer-1',
      email: 'customer@example.com',
      password: 'hashed-password',
      role: UserRoleEnum.CUSTOMER,
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: null,
      isVerified: true,
      isApproved: true,
      isActive: true,
      isGuest: false,
      deletedAt: null,
      deleteAfter: null,
      profile: null,
    });

    const result = await service.login({
      email: 'customer@example.com',
      password: 'Password@123',
      restaurantId: 'restaurant-1',
    });

    expect(usersService.findByEmailIncludingDeleted).toHaveBeenCalledWith(
      'customer@example.com',
      'restaurant-1',
    );
    expect(result.data.accessToken).toBe('access-token');
    expect(result.data.user.deletionScheduled).toBe(false);
    expect(usersService.setRefreshTokenHash).toHaveBeenCalledWith(
      'customer-1',
      'hashed-refresh',
    );
  });

  it('returns scheduled-deletion metadata on login only for actual account deletion', async () => {
    usersService.findByEmailIncludingDeleted!.mockResolvedValue({
      id: 'customer-1',
      email: 'customer@example.com',
      password: 'hashed-password',
      role: UserRoleEnum.CUSTOMER,
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: null,
      isVerified: true,
      isApproved: true,
      isActive: false,
      isGuest: false,
      deletedAt: new Date('2026-04-09T00:00:00.000Z'),
      deleteAfter: new Date('2099-05-09T00:00:00.000Z'),
      profile: null,
    });

    const result = await service.login({
      email: 'customer@example.com',
      password: 'Password@123',
      restaurantId: 'restaurant-1',
    });

    expect(result.message).toBe(
      'Your account is scheduled to delete. Request cancel deletion in order to cancel.',
    );
    expect(result.data.user.deletionScheduled).toBe(true);
    expect(result.data.user.canCancelDeletion).toBe(true);
    expect(result.data.deletionState).toMatchObject({
      reason: 'ACCOUNT_DELETION_SCHEDULED',
      canCancelDeletion: true,
    });
  });

  it('allows account deletion cancellation by login credentials', async () => {
    usersService.findByEmailIncludingDeleted!.mockResolvedValue({
      id: 'customer-1',
      email: 'customer@example.com',
      password: 'hashed-password',
      role: UserRoleEnum.CUSTOMER,
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: null,
      isVerified: true,
      isApproved: true,
      isActive: false,
      isGuest: false,
      deletedAt: new Date('2026-04-09T00:00:00.000Z'),
      deleteAfter: new Date('2099-05-09T00:00:00.000Z'),
      profile: null,
    });

    const result = await service.cancelDeletionByLogin({
      email: 'customer@example.com',
      password: 'Password@123',
      restaurantId: 'restaurant-1',
    });

    expect(usersService.cancelDeleteUser).toHaveBeenCalledWith('customer-1');
    expect(result.data.accessToken).toBe('access-token');
    expect(result.message).toBe('Account deletion cancelled successfully');
  });

  it('rejects branch-admin login with assigned deleted branch as branch state, not account deletion state', async () => {
    usersService.findManyForDevResolution!.mockResolvedValue([
      {
        id: 'branch-admin-1',
        email: 'branch.admin@example.com',
        password: 'hashed-password',
        role: UserRoleEnum.BRANCH_ADMIN,
        tenantId: 'tenant-1',
        restaurantId: 'restaurant-1',
        branchId: 'branch-1',
        isVerified: true,
        isApproved: true,
        isActive: true,
        isGuest: false,
        deletedAt: null,
        deleteAfter: null,
        profile: null,
      },
    ]);
    prismaService.branch.findFirst.mockResolvedValue({
      id: 'branch-1',
      deletedAt: new Date('2026-04-09T00:00:00.000Z'),
      isActive: true,
    });

    await expect(
      service.login({
        email: 'branch.admin@example.com',
        password: 'Password@123',
      }),
    ).rejects.toMatchObject({
      response: {
        message:
          'Assigned branch is soft-deleted. Restore branch to continue login.',
        error: 'ASSIGNED_BRANCH_SOFT_DELETED',
        details: {
          deletionScheduled: false,
          canRestore: true,
        },
      },
      status: 403,
    });
  });

  it('uses role to resolve business admin when email is shared with branch admin', async () => {
    usersService.findManyForDevResolution!.mockResolvedValue([
      {
        id: 'business-admin-1',
        email: 'shared.admin@example.com',
        password: 'hashed-password',
        role: UserRoleEnum.BUSINESS_ADMIN,
        tenantId: 'tenant-1',
        restaurantId: null,
        branchId: null,
        isVerified: true,
        isApproved: true,
        isActive: true,
        isGuest: false,
        deletedAt: null,
        deleteAfter: null,
        profile: null,
      },
    ]);

    const result = await service.login({
      email: 'shared.admin@example.com',
      password: 'Password@123',
      role: UserRoleEnum.BUSINESS_ADMIN,
    });

    expect(usersService.findManyForDevResolution).toHaveBeenCalledWith({
      email: 'shared.admin@example.com',
      role: UserRoleEnum.BUSINESS_ADMIN,
      restaurantId: undefined,
      includeDeleted: true,
    });
    expect(result.data.user.role).toBe(UserRoleEnum.BUSINESS_ADMIN);
    expect(result.data.user.restaurantId).toBeNull();
    expect(result.data.user.branchId).toBeNull();
  });

  it('rejects business admin login when registration verification is pending', async () => {
    usersService.findManyForDevResolution!.mockResolvedValue([
      {
        id: 'business-admin-1',
        email: 'owner@example.com',
        password: 'hashed-password',
        role: UserRoleEnum.BUSINESS_ADMIN,
        tenantId: 'tenant-1',
        restaurantId: null,
        branchId: null,
        isVerified: false,
        isApproved: true,
        isActive: true,
        isGuest: false,
        deletedAt: null,
        deleteAfter: null,
        profile: null,
      },
    ]);

    await expect(
      service.login({
        email: 'owner@example.com',
        password: 'Password@123',
        role: UserRoleEnum.BUSINESS_ADMIN,
      }),
    ).rejects.toThrow('Your tenant profile is pending verification');

    expect(usersService.setRefreshTokenHash).not.toHaveBeenCalled();
  });

  it('rejects business admin login when super admin approval is pending', async () => {
    usersService.findManyForDevResolution!.mockResolvedValue([
      {
        id: 'business-admin-1',
        email: 'owner@example.com',
        password: 'hashed-password',
        role: UserRoleEnum.BUSINESS_ADMIN,
        tenantId: 'tenant-1',
        restaurantId: null,
        branchId: null,
        isVerified: true,
        isApproved: false,
        isActive: true,
        isGuest: false,
        deletedAt: null,
        deleteAfter: null,
        profile: null,
      },
    ]);

    await expect(
      service.login({
        email: 'owner@example.com',
        password: 'Password@123',
        role: UserRoleEnum.BUSINESS_ADMIN,
      }),
    ).rejects.toThrow('Your tenant profile is pending super admin approval');

    expect(usersService.setRefreshTokenHash).not.toHaveBeenCalled();
  });

  it('rejects business admin login when platform access is inactive', async () => {
    usersService.findManyForDevResolution!.mockResolvedValue([
      {
        id: 'business-admin-1',
        email: 'owner@example.com',
        password: 'hashed-password',
        role: UserRoleEnum.BUSINESS_ADMIN,
        tenantId: 'tenant-1',
        restaurantId: null,
        branchId: null,
        isVerified: true,
        isApproved: true,
        isActive: false,
        isGuest: false,
        deletedAt: null,
        deleteAfter: null,
        profile: null,
      },
    ]);

    await expect(
      service.login({
        email: 'owner@example.com',
        password: 'Password@123',
        role: UserRoleEnum.BUSINESS_ADMIN,
      }),
    ).rejects.toThrow('Your account is inactive');

    expect(usersService.setRefreshTokenHash).not.toHaveBeenCalled();
  });

  it('uses role to resolve branch admin when email is shared with business admin', async () => {
    usersService.findManyForDevResolution!.mockResolvedValue([
      {
        id: 'branch-admin-1',
        email: 'shared.admin@example.com',
        password: 'hashed-password',
        role: UserRoleEnum.BRANCH_ADMIN,
        tenantId: 'tenant-1',
        restaurantId: 'restaurant-1',
        branchId: 'branch-1',
        isVerified: true,
        isApproved: true,
        isActive: true,
        isGuest: false,
        deletedAt: null,
        deleteAfter: null,
        profile: null,
      },
    ]);
    prismaService.branch.findFirst.mockResolvedValue({
      id: 'branch-1',
      deletedAt: null,
      isActive: true,
    });

    const result = await service.login({
      email: 'shared.admin@example.com',
      password: 'Password@123',
      role: UserRoleEnum.BRANCH_ADMIN,
    });

    expect(usersService.findManyForDevResolution).toHaveBeenCalledWith({
      email: 'shared.admin@example.com',
      role: UserRoleEnum.BRANCH_ADMIN,
      restaurantId: undefined,
      includeDeleted: true,
    });
    expect(result.data.user.role).toBe(UserRoleEnum.BRANCH_ADMIN);
    expect(result.data.user.restaurantId).toBe('restaurant-1');
    expect(result.data.user.branchId).toBe('branch-1');
  });

  it('returns a generic authentication error when an email is ambiguous', async () => {
    usersService.findManyForDevResolution!.mockResolvedValue([
      {
        id: 'branch-admin-1',
        email: 'shared.admin@example.com',
        password: 'hashed-password',
        role: UserRoleEnum.BRANCH_ADMIN,
        tenantId: 'tenant-1',
        restaurantId: 'restaurant-1',
        branchId: 'branch-1',
        isVerified: true,
        isApproved: true,
        isActive: true,
        isGuest: false,
        deletedAt: null,
        deleteAfter: null,
        profile: null,
      },
      {
        id: 'business-admin-1',
        email: 'shared.admin@example.com',
        password: 'hashed-password',
        role: UserRoleEnum.BUSINESS_ADMIN,
        tenantId: 'tenant-1',
        restaurantId: null,
        branchId: null,
        isVerified: true,
        isApproved: true,
        isActive: true,
        isGuest: false,
        deletedAt: null,
        deleteAfter: null,
        profile: null,
      },
    ]);

    await expect(
      service.login({
        email: 'shared.admin@example.com',
        password: 'Password@123',
      }),
    ).rejects.toThrow('Invalid credentials');
    expect(bcrypt.compare).toHaveBeenCalledWith(
      'Password@123',
      expect.stringMatching(/^\$2[aby]\$/),
    );
  });

  it('rejects invalid credentials', async () => {
    usersService.findByEmailIncludingDeleted!.mockResolvedValue(null);

    await expect(
      service.login({
        email: 'missing@example.com',
        password: 'Password@123',
        restaurantId: 'restaurant-1',
      }),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('allows staff login through the dedicated endpoint', async () => {
    staffManagementRepository.findByEmail!.mockResolvedValue({
      id: 'staff-1',
      email: 'staff@example.com',
      password: 'hashed-password',
      ownerUserId: 'admin-1',
      staffRoleId: 'role-1',
      panelType: 'BUSINESS_ADMIN',
      tenantId: 'tenant-1',
      restaurantId: null,
      branchId: null,
      restaurantAccess: {
        allRestaurants: true,
        restaurantIds: [],
        branchIds: [],
      },
      isVerified: true,
      isApproved: true,
      isActive: true,
      deletedAt: null,
      firstName: 'Staff',
      lastName: 'User',
      phone: null,
      avatarUrl: null,
      bio: null,
      staffRole: {
        id: 'role-1',
        isActive: true,
        deletedAt: null,
        permissions: [{ access: 'orders', operations: ['read'] }],
        restaurantAccess: null,
      },
    });

    const result = await service.loginStaff({
      email: 'staff@example.com',
      password: 'Password@123',
    });

    expect(staffManagementRepository.findByEmail).toHaveBeenCalledWith(
      'staff@example.com',
    );
    expect(result.data.user.actorType).toBe('STAFF');
    expect(result.data.user.restaurantAccess).toEqual(
      expect.objectContaining({ allRestaurants: true }),
    );
    expect(staffManagementRepository.update).toHaveBeenCalledWith('staff-1', {
      refreshTokenHash: 'hashed-refresh',
    });
  });

  it('rejects staff login when assigned role is inactive', async () => {
    staffManagementRepository.findByEmail!.mockResolvedValue({
      id: 'staff-1',
      email: 'staff@example.com',
      password: 'hashed-password',
      ownerUserId: 'admin-1',
      staffRoleId: 'role-1',
      panelType: 'BUSINESS_ADMIN',
      tenantId: 'tenant-1',
      restaurantId: null,
      branchId: null,
      isVerified: true,
      isApproved: true,
      isActive: true,
      deletedAt: null,
      firstName: 'Staff',
      lastName: 'User',
      phone: null,
      avatarUrl: null,
      bio: null,
      staffRole: {
        id: 'role-1',
        isActive: false,
        deletedAt: null,
        permissions: [],
      },
    });

    await expect(
      service.loginStaff({
        email: 'staff@example.com',
        password: 'Password@123',
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('rejects POS printer accounts on the generic staff login endpoint', async () => {
    staffManagementRepository.findByEmail!.mockResolvedValue({
      id: 'printer-1',
      email: 'printer@example.com',
      password: 'hashed-password',
      accountType: StaffAccountType.POS_PRINTER,
      deletedAt: null,
    });

    await expect(
      service.loginStaff({
        email: 'printer@example.com',
        password: 'Password@123',
      }),
    ).rejects.toThrow('Invalid credentials');
  });

  it('rejects standard staff on the POS printer login endpoint', async () => {
    staffManagementRepository.findPosPrinterByLoginIdentifier!.mockResolvedValue(
      {
        id: 'staff-1',
        email: 'staff@example.com',
        accountType: StaffAccountType.STANDARD,
        deletedAt: null,
      },
    );

    await expect(
      service.loginPosPrinter({
        usernameOrEmail: 'staff@example.com',
        password: 'Password@123',
      }),
    ).rejects.toThrow('Invalid credentials');
  });

  it('issues a branch-scoped token to a POS printer account', async () => {
    staffManagementRepository.findPosPrinterByLoginIdentifier!.mockResolvedValue(
      {
        id: 'printer-1',
        email: 'printer@example.com',
        password: 'hashed-password',
        ownerUserId: 'admin-1',
        staffRoleId: 'role-1',
        panelType: 'BUSINESS_ADMIN',
        accountType: StaffAccountType.POS_PRINTER,
        tenantId: 'tenant-1',
        restaurantId: 'restaurant-1',
        branchId: 'branch-1',
        isActive: true,
        deletedAt: null,
        staffRole: { isActive: true, deletedAt: null },
      },
    );

    const result = await service.loginPosPrinter({
      usernameOrEmail: 'printer@example.com',
      password: 'Password@123',
    });

    expect(jwtService.signAsync).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        accountType: StaffAccountType.POS_PRINTER,
        tid: 'tenant-1',
        rid: 'restaurant-1',
        bid: 'branch-1',
      }),
    );
    expect(result.data.user.permissions).toEqual([
      'order-management',
      'table-reservations',
    ]);
    expect(result.data.user.subscriptionFeatures).toEqual({
      tableBooking: true,
    });
  });

  it('does not advertise table reservations when the canonical plan feature is disabled', async () => {
    staffManagementRepository.findPosPrinterByLoginIdentifier!.mockResolvedValue(
      {
        id: 'printer-1',
        email: 'printer@example.com',
        password: 'hashed-password',
        ownerUserId: 'admin-1',
        staffRoleId: 'role-1',
        panelType: 'BUSINESS_ADMIN',
        accountType: StaffAccountType.POS_PRINTER,
        authVersion: 0,
        tenantId: 'tenant-1',
        restaurantId: 'restaurant-1',
        branchId: 'branch-1',
        isActive: true,
        deletedAt: null,
        staffRole: { isActive: true, deletedAt: null },
      },
    );
    prismaService.tenantSubscription.findFirst.mockResolvedValue({
      packagePlan: { features: { tableBooking: false } },
    });

    const result = await service.loginPosPrinter({
      usernameOrEmail: 'printer@example.com',
      password: 'Password@123',
    });

    expect(prismaService.tenantSubscription.findFirst).toHaveBeenCalled();
    expect(result.data.user.permissions).toEqual(['order-management']);
    expect(result.data.user.subscriptionFeatures).toEqual({
      tableBooking: false,
    });
  });

  it('accepts the legacy email field for existing POS printer accounts', async () => {
    staffManagementRepository.findPosPrinterByLoginIdentifier!.mockResolvedValue(
      {
        id: 'printer-1',
        email: 'printer@example.com',
        password: 'hashed-password',
        ownerUserId: 'admin-1',
        staffRoleId: 'role-1',
        panelType: 'BUSINESS_ADMIN',
        accountType: StaffAccountType.POS_PRINTER,
        authVersion: 0,
        tenantId: 'tenant-1',
        restaurantId: 'restaurant-1',
        branchId: 'branch-1',
        isActive: true,
        deletedAt: null,
        staffRole: { isActive: true, deletedAt: null },
      },
    );

    await service.loginPosPrinter({
      email: 'printer@example.com',
      password: 'Password@123',
    });

    expect(
      staffManagementRepository.findPosPrinterByLoginIdentifier,
    ).toHaveBeenCalledWith('printer@example.com');
  });

  it('logs in deliveryman with the password stored on the deliveryman record', async () => {
    prismaService.deliveryman.findFirst.mockResolvedValue({
      id: 'deliveryman-1',
      email: 'rider@example.com',
      password: 'hashed-rider-password',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      isActive: true,
      deletedAt: null,
      firstName: 'Rider',
      lastName: 'User',
      phone: '03000000000',
      vehicleType: 'bike',
      vehicleNumber: 'RDR-1',
      twoFactorEnabled: false,
    });

    const result = await service.loginDeliveryman({
      email: 'rider@example.com',
      password: 'Rider@123',
    });

    expect(prismaService.deliveryman.findFirst).toHaveBeenCalledWith({
      where: {
        email: 'rider@example.com',
        deletedAt: null,
      },
    });
    expect(bcrypt.compare).toHaveBeenCalledWith(
      'Rider@123',
      'hashed-rider-password',
    );
    expect(prismaService.deliveryman.update).toHaveBeenCalledWith({
      where: { id: 'deliveryman-1' },
      data: { refreshTokenHash: 'hashed-refresh' },
    });
    expect(result.message).toBe('Deliveryman login successful');
    const loginData = result.data as {
      user: { vehicle: { type: string | null; number: string | null } };
    };
    expect(loginData.user.vehicle).toEqual({
      type: 'bike',
      number: 'RDR-1',
    });
  });

  it('requires OTP verification when deliveryman 2FA is enabled', async () => {
    prismaService.deliveryman.findFirst.mockResolvedValue({
      id: 'deliveryman-1',
      email: 'rider@example.com',
      password: 'hashed-rider-password',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      isActive: true,
      deletedAt: null,
      firstName: 'Rider',
      lastName: 'User',
      phone: '03000000000',
      vehicleType: 'bike',
      vehicleNumber: 'RDR-1',
      twoFactorEnabled: true,
    });

    const result = await service.loginDeliveryman({
      email: 'rider@example.com',
      password: 'Rider@123',
    });

    expect(prismaService.deliveryman.update).toHaveBeenCalledWith({
      where: { id: 'deliveryman-1' },
      data: {
        twoFactorOtp: expect.any(String) as unknown as string,
        twoFactorOtpExpiresAt: expect.any(Date) as unknown as Date,
        twoFactorOtpAttempts: 0,
      },
    });
    expect(result.data).toEqual(
      expect.objectContaining({
        requiresTwoFactor: true,
        twoFactorToken: 'access-token',
      }),
    );
  });

  it('verifies deliveryman 2FA OTP and issues auth tokens', async () => {
    jwtService.verifyAsync.mockResolvedValue({
      uid: 'deliveryman-1',
      actorType: 'DELIVERYMAN',
      purpose: 'DELIVERYMAN_2FA',
    });
    prismaService.deliveryman.findUnique.mockResolvedValue({
      id: 'deliveryman-1',
      email: 'rider@example.com',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      isActive: true,
      deletedAt: null,
      firstName: 'Rider',
      lastName: 'User',
      phone: '03000000000',
      vehicleType: 'bike',
      vehicleNumber: 'RDR-1',
      twoFactorEnabled: true,
      twoFactorOtp: '123456',
      twoFactorOtpExpiresAt: new Date(Date.now() + 60_000),
      twoFactorOtpAttempts: 0,
    });

    const result = await service.verifyDeliverymanTwoFactor({
      twoFactorToken: '2fa-token',
      otp: '123456',
    });

    expect(prismaService.deliveryman.update).toHaveBeenNthCalledWith(1, {
      where: { id: 'deliveryman-1' },
      data: {
        twoFactorOtp: null,
        twoFactorOtpExpiresAt: null,
        twoFactorOtpAttempts: 0,
      },
    });
    expect(prismaService.deliveryman.update).toHaveBeenNthCalledWith(2, {
      where: { id: 'deliveryman-1' },
      data: { refreshTokenHash: 'hashed-refresh' },
    });
    expect(result.data.accessToken).toBe('access-token');
    expect(result.data.user.twoFactorEnabled).toBe(true);
  });

  it('refreshes a freshly issued unscoped business admin token when the stored user remains scoped', async () => {
    const businessAdmin = {
      id: 'business-admin-1',
      email: 'owner@example.com',
      password: 'hashed-password',
      role: UserRoleEnum.BUSINESS_ADMIN,
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      refreshTokenHash: null as string | null,
      authVersion: 4,
      isVerified: true,
      isApproved: true,
      isActive: true,
      isGuest: false,
      deletedAt: null,
      deleteAfter: null,
      profile: null,
    };
    usersService.findManyForDevResolution!.mockResolvedValue([businessAdmin]);
    usersService.setRefreshTokenHash!.mockImplementation(
      (_userId: string, refreshTokenHash: string | null) => {
        businessAdmin.refreshTokenHash = refreshTokenHash;
        return Promise.resolve();
      },
    );
    usersService.findById!.mockImplementation(() =>
      Promise.resolve(businessAdmin),
    );
    jwtService.verifyAsync.mockResolvedValue({
      uid: businessAdmin.id,
      type: 'refresh',
      actorType: 'USER',
      role: UserRoleEnum.BUSINESS_ADMIN,
      tid: businessAdmin.tenantId,
      rid: null,
      bid: null,
      ver: businessAdmin.authVersion,
    });

    const loginResult = await service.login({
      email: businessAdmin.email,
      password: 'Password@123',
      role: UserRoleEnum.BUSINESS_ADMIN,
    });

    expect(loginResult.data.refreshToken).toBe('refresh-token');
    expect(businessAdmin.refreshTokenHash).toBe('hashed-refresh');

    const refreshResult = await service.refreshTokens({
      refreshToken: loginResult.data.refreshToken,
    });

    expect(usersService.findById).toHaveBeenCalledWith(businessAdmin.id);
    expect(bcrypt.compare).toHaveBeenLastCalledWith(
      'refresh-token',
      'hashed-refresh',
    );
    expect(refreshResult.data).toEqual({
      accessToken: 'access-token-2',
      refreshToken: 'refresh-token',
    });
    expect(usersService.setRefreshTokenHash).toHaveBeenCalledTimes(1);
    expect(usersService.setRefreshTokenHash).toHaveBeenCalledWith(
      businessAdmin.id,
      'hashed-refresh',
    );
  });

  it('keeps concurrent POS refreshes valid without rotating the shared token', async () => {
    const printer = {
      id: 'printer-1',
      ownerUserId: 'admin-1',
      staffRoleId: 'role-1',
      panelType: 'BUSINESS_ADMIN',
      accountType: StaffAccountType.POS_PRINTER,
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      refreshTokenHash: 'hashed-refresh',
      authVersion: 3,
      isActive: true,
      deletedAt: null,
      staffRole: { isActive: true, deletedAt: null },
    };
    jwtService.verifyAsync.mockResolvedValue({
      uid: printer.id,
      type: 'refresh',
      actorType: 'STAFF',
      role: UserRoleEnum.STAFF,
      tid: printer.tenantId,
      rid: printer.restaurantId,
      bid: printer.branchId,
      ownerUserId: printer.ownerUserId,
      staffRoleId: printer.staffRoleId,
      panelType: printer.panelType,
      accountType: printer.accountType,
      ver: printer.authVersion,
    });
    staffManagementRepository.findById = jest.fn().mockResolvedValue(printer);

    const results = await Promise.all([
      service.refreshTokens({ refreshToken: 'refresh-token' }),
      service.refreshTokens({ refreshToken: 'refresh-token' }),
    ]);

    expect(results.map((result) => result.data.refreshToken)).toEqual([
      'refresh-token',
      'refresh-token',
    ]);
    expect(staffManagementRepository.update).not.toHaveBeenCalled();
    expect(bcrypt.hash).not.toHaveBeenCalled();
  });

  it('rejects an access token submitted to the refresh endpoint', async () => {
    jwtService.verifyAsync.mockResolvedValue({
      uid: 'printer-1',
      actorType: 'STAFF',
      role: UserRoleEnum.STAFF,
      ver: 0,
    });

    await expect(
      service.refreshTokens({ refreshToken: 'access-token' }),
    ).rejects.toThrow('Invalid refresh token');
    expect(staffManagementRepository.findById).not.toHaveBeenCalled();
  });

  it.each([
    { rid: 'other-restaurant', bid: null, claim: 'restaurant' },
    { rid: null, bid: 'other-branch', claim: 'branch' },
  ])(
    'rejects a business admin refresh token with a mismatched non-null $claim claim',
    async ({ rid, bid }) => {
      usersService.findById!.mockResolvedValue({
        id: 'business-admin-1',
        role: UserRoleEnum.BUSINESS_ADMIN,
        tenantId: 'tenant-1',
        restaurantId: 'restaurant-1',
        branchId: 'branch-1',
        refreshTokenHash: 'hashed-refresh',
        authVersion: 4,
        isActive: true,
        isGuest: false,
      });
      jwtService.verifyAsync.mockResolvedValue({
        uid: 'business-admin-1',
        type: 'refresh',
        actorType: 'USER',
        role: UserRoleEnum.BUSINESS_ADMIN,
        tid: 'tenant-1',
        rid,
        bid,
        ver: 4,
      });

      await expect(
        service.refreshTokens({ refreshToken: 'refresh-token' }),
      ).rejects.toThrow('Invalid refresh token');
      expect(bcrypt.compare).not.toHaveBeenCalled();
    },
  );

  it('keeps exact restaurant and branch scope matching for non-business users', async () => {
    usersService.findById!.mockResolvedValue({
      id: 'branch-admin-1',
      role: UserRoleEnum.BRANCH_ADMIN,
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      refreshTokenHash: 'hashed-refresh',
      authVersion: 2,
      isActive: true,
      isGuest: false,
    });
    jwtService.verifyAsync.mockResolvedValue({
      uid: 'branch-admin-1',
      type: 'refresh',
      actorType: 'USER',
      role: UserRoleEnum.BRANCH_ADMIN,
      tid: 'tenant-1',
      rid: null,
      bid: null,
      ver: 2,
    });

    await expect(
      service.refreshTokens({ refreshToken: 'refresh-token' }),
    ).rejects.toThrow('Invalid refresh token');
    expect(bcrypt.compare).not.toHaveBeenCalled();
  });

  it('refreshes deliveryman tokens with the deliveryman actor store', async () => {
    jwtService.verifyAsync.mockResolvedValue({
      uid: 'deliveryman-1',
      type: 'refresh',
      actorType: 'DELIVERYMAN',
      role: 'DELIVERYMAN',
      tid: 'tenant-1',
      rid: 'restaurant-1',
      bid: 'branch-1',
      ver: 0,
    });
    prismaService.deliveryman.findUnique.mockResolvedValue({
      id: 'deliveryman-1',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      refreshTokenHash: 'hashed-refresh',
      authVersion: 0,
      isActive: true,
      deletedAt: null,
    });

    const result = await service.refreshTokens({
      refreshToken: 'refresh-token',
    });

    expect(prismaService.deliveryman.findUnique).toHaveBeenCalledWith({
      where: { id: 'deliveryman-1' },
    });
    expect(prismaService.deliveryman.update).not.toHaveBeenCalled();
    expect(result.data.accessToken).toBe('access-token');
    expect(result.data.refreshToken).toBe('refresh-token');
  });

  it('performs a dummy password comparison for an unknown generic login', async () => {
    usersService.findManyForDevResolution!.mockResolvedValue([]);

    await expect(
      service.login({
        email: 'missing@example.com',
        password: 'Password@123',
      }),
    ).rejects.toThrow('Invalid credentials');

    expect(bcrypt.compare).toHaveBeenCalledWith(
      'Password@123',
      expect.stringMatching(/^\$2[aby]\$/),
    );
  });

  it('performs a dummy password comparison for an unknown POS login', async () => {
    staffManagementRepository.findPosPrinterByLoginIdentifier!.mockResolvedValue(
      null,
    );

    await expect(
      service.loginPosPrinter({
        usernameOrEmail: 'missing-printer@example.com',
        password: 'Password@123',
      }),
    ).rejects.toThrow('Invalid credentials');

    expect(bcrypt.compare).toHaveBeenCalledWith(
      'Password@123',
      expect.stringMatching(/^\$2[aby]\$/),
    );
  });

  it('rejects refresh after delivery scope changes', async () => {
    jwtService.verifyAsync.mockResolvedValue({
      uid: 'deliveryman-1',
      type: 'refresh',
      actorType: 'DELIVERYMAN',
      role: 'DELIVERYMAN',
      tid: 'tenant-1',
      rid: 'restaurant-1',
      bid: 'old-branch',
      ver: 0,
    });
    prismaService.deliveryman.findUnique.mockResolvedValue({
      id: 'deliveryman-1',
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      refreshTokenHash: 'hashed-refresh',
      authVersion: 0,
      isActive: true,
      deletedAt: null,
    });

    await expect(
      service.refreshTokens({ refreshToken: 'refresh-token' }),
    ).rejects.toThrow('Invalid refresh token');
    expect(bcrypt.compare).not.toHaveBeenCalled();
  });
});
