import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, StaffAccountType } from '@prisma/client';
import { AuthUserContext } from '../../../common/decorators';
import { UserRoleEnum } from '../../../common/enums';
import { BranchOverrideRepository } from './branch-override.repository';
import { BranchOverrideService } from './branch-override.service';
import { StaffMenuAccessService } from '../staff-menu-access.service';

const now = new Date('2026-12-15T12:00:00.000Z');

function itemScope(input?: {
  tenantId?: string;
  restaurantId?: string;
  deletedAt?: Date | null;
  baseOverride?: string | null;
  revision?: number;
  isAvailable?: boolean;
  isActive?: boolean;
}) {
  const baseOverride = input?.baseOverride;
  return {
    id: 'item-1',
    name: 'Pizza',
    restaurantId: input?.restaurantId ?? 'restaurant-1',
    categoryId: 'category-1',
    basePrice: new Prisma.Decimal('10.00'),
    isActive: input?.isActive ?? true,
    updatedAt: now,
    deletedAt: input?.deletedAt ?? null,
    restaurant: { tenantId: input?.tenantId ?? 'tenant-1' },
    branchOverrides:
      baseOverride === undefined
        ? []
        : [
            {
              isAvailable: input?.isAvailable ?? true,
              priceOverride:
                baseOverride === null ? null : new Prisma.Decimal(baseOverride),
              revision: input?.revision ?? 1,
              updatedAt: now,
            },
          ],
  };
}

function branchScope(input?: {
  id?: string;
  tenantId?: string;
  restaurantId?: string;
}) {
  return {
    id: input?.id ?? 'branch-1',
    tenantId: input?.tenantId ?? 'tenant-1',
    restaurantId: input?.restaurantId ?? 'restaurant-1',
    isActive: true,
    deletedAt: null,
  };
}

function businessUser(input?: Partial<AuthUserContext>): AuthUserContext {
  return {
    uid: 'user-1',
    role: UserRoleEnum.BUSINESS_ADMIN,
    tid: 'tenant-1',
    rid: 'restaurant-1',
    ...input,
  };
}

describe('BranchOverrideService branch price contract', () => {
  let repository: {
    findItemScope: jest.Mock;
    findBranchScope: jest.Mock;
    listVariationPrices: jest.Mock;
    listApplicableVariationIds: jest.Mock;
    replaceItemPrices: jest.Mock;
  };
  let service: BranchOverrideService;

  beforeEach(() => {
    repository = {
      findItemScope: jest.fn().mockResolvedValue(itemScope()),
      findBranchScope: jest.fn().mockResolvedValue(branchScope()),
      listVariationPrices: jest.fn().mockResolvedValue({
        invalidCursor: false,
        items: [],
        hasMore: false,
        nextCursor: null,
      }),
      listApplicableVariationIds: jest.fn().mockResolvedValue([]),
      replaceItemPrices: jest
        .fn()
        .mockResolvedValue({ status: 'UPDATED', revision: 1 }),
    };
    const staffAccess = {
      isStaff: jest.fn().mockReturnValue(false),
      assertCanAccessBranch: jest.fn(),
    };
    service = new BranchOverrideService(
      repository as unknown as BranchOverrideRepository,
      staffAccess as unknown as StaffMenuAccessService,
    );
  });

  it('returns decimal-string effective fallback prices and bounded cursor metadata', async () => {
    repository.listVariationPrices.mockResolvedValue({
      invalidCursor: false,
      items: [
        {
          id: 'variation-1',
          name: 'Large',
          price: new Prisma.Decimal('3.00'),
          sortOrder: 1,
          isActive: true,
          updatedAt: now,
          itemPriceOverrides: [
            { price: new Prisma.Decimal('3.50'), updatedAt: now },
          ],
          branchPriceOverrides: [],
        },
      ],
      hasMore: true,
      nextCursor: 'variation-1',
    });

    const result = await service.getItemPrices(businessUser(), 'item-1', {
      branchId: 'branch-1',
      limit: 1,
    });

    expect(result.data.menuItem).toMatchObject({
      basePrice: '10.00',
      overridePrice: null,
      effectivePrice: '10.00',
      priceSource: 'BASE',
    });
    expect(result.data.variations[0]).toMatchObject({
      basePrice: '3.50',
      overridePrice: null,
      effectivePrice: '3.50',
      priceSource: 'BASE',
    });
    expect(result.data.revision).toBe(0);
    expect(result.meta).toEqual({
      cursor: 'variation-1',
      hasMore: true,
      limit: 1,
    });
    expect(repository.listVariationPrices).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 1 }),
    );
  });

  it('keeps branch-deactivated entries visible with effective status metadata', async () => {
    repository.findItemScope.mockResolvedValue(
      itemScope({ baseOverride: null, isAvailable: false }),
    );
    repository.listVariationPrices.mockResolvedValue({
      invalidCursor: false,
      items: [
        {
          id: 'variation-1',
          name: 'Large',
          price: new Prisma.Decimal('3.00'),
          sortOrder: 1,
          isActive: true,
          updatedAt: now,
          itemPriceOverrides: [],
          branchPriceOverrides: [],
          branchAvailabilityOverrides: [{ isAvailable: false, updatedAt: now }],
        },
      ],
      hasMore: false,
      nextCursor: null,
    });

    const result = await service.getItemPrices(businessUser(), 'item-1', {
      branchId: 'branch-1',
      limit: 50,
    });

    expect(result.data.menuItem).toMatchObject({
      availabilityOverride: false,
      effectiveAvailability: false,
      availabilitySource: 'BRANCH_OVERRIDE',
    });
    expect(result.data.variations[0]).toMatchObject({
      availabilityOverride: false,
      effectiveAvailability: false,
      availabilitySource: 'BRANCH_OVERRIDE',
    });
  });

  it('allows a POS printer only for its assigned branch scope', async () => {
    const staffAccess = {
      isStaff: jest.fn().mockReturnValue(true),
      assertCanAccessBranch: jest.fn(),
    };
    service = new BranchOverrideService(
      repository as unknown as BranchOverrideRepository,
      staffAccess as unknown as StaffMenuAccessService,
    );
    const posUser = businessUser({
      role: UserRoleEnum.STAFF,
      actorType: 'STAFF',
      accountType: StaffAccountType.POS_PRINTER,
      bid: 'branch-1',
    });

    await expect(
      service.getItemPrices(posUser, 'item-1', { limit: 50 }),
    ).resolves.toMatchObject({ data: { branchId: 'branch-1' } });

    repository.findItemScope.mockResolvedValueOnce(itemScope());
    repository.findBranchScope.mockResolvedValueOnce(
      branchScope({ id: 'branch-2' }),
    );
    await expect(
      service.getItemPrices(posUser, 'item-1', {
        branchId: 'branch-2',
        limit: 50,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(staffAccess.assertCanAccessBranch).not.toHaveBeenCalled();
  });

  it('allows a tenant Business Admin without a restaurant claim', async () => {
    const result = await service.getItemPrices(
      businessUser({ rid: undefined }),
      'item-1',
      {
        branchId: 'branch-1',
        limit: 50,
      },
    );

    expect(result.data.branchId).toBe('branch-1');
    expect(repository.findItemScope).toHaveBeenCalledWith('item-1', 'branch-1');
  });

  it('rejects a Business Admin without a tenant claim', async () => {
    await expect(
      service.getItemPrices(
        businessUser({ tid: undefined, rid: undefined }),
        'item-1',
        {
          branchId: 'branch-1',
          limit: 50,
        },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('keeps overrides isolated between two branches', async () => {
    repository.findItemScope.mockImplementation(
      (_itemId: string, branchId: string) =>
        Promise.resolve(
          itemScope({
            baseOverride: branchId === 'branch-1' ? '11.00' : '12.00',
            revision: branchId === 'branch-1' ? 2 : 4,
          }),
        ),
    );
    repository.findBranchScope.mockImplementation((branchId: string) =>
      Promise.resolve(branchScope({ id: branchId })),
    );

    const first = await service.getItemPrices(businessUser(), 'item-1', {
      branchId: 'branch-1',
      limit: 50,
    });
    const second = await service.getItemPrices(businessUser(), 'item-1', {
      branchId: 'branch-2',
      limit: 50,
    });

    expect(first.data.menuItem.effectivePrice).toBe('11.00');
    expect(first.data.revision).toBe(2);
    expect(second.data.menuItem.effectivePrice).toBe('12.00');
    expect(second.data.revision).toBe(4);
  });

  it('rejects a second tenant and a different restaurant branch', async () => {
    repository.findBranchScope.mockResolvedValueOnce(
      branchScope({ tenantId: 'tenant-2' }),
    );
    await expect(
      service.getItemPrices(businessUser(), 'item-1', {
        branchId: 'branch-1',
        limit: 50,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    repository.findBranchScope.mockResolvedValueOnce(
      branchScope({ restaurantId: 'restaurant-2' }),
    );
    await expect(
      service.getItemPrices(businessUser(), 'item-1', {
        branchId: 'branch-1',
        limit: 50,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('writes base and all active variation overrides in one repository operation', async () => {
    repository.listApplicableVariationIds.mockResolvedValue([
      { id: 'variation-1' },
      { id: 'variation-2' },
    ]);

    const result = await service.replaceItemPrices(businessUser(), 'item-1', {
      branchId: 'branch-1',
      expectedRevision: 0,
      basePriceOverride: '10.25',
      itemAvailabilityOverride: false,
      variationOverrides: [
        {
          variationId: 'variation-1',
          priceOverride: '3.15',
          availabilityOverride: true,
        },
        {
          variationId: 'variation-2',
          priceOverride: null,
          availabilityOverride: false,
        },
      ],
    });

    expect(repository.replaceItemPrices).toHaveBeenCalledTimes(1);
    const calls = repository.replaceItemPrices.mock.calls as unknown as Array<
      [
        {
          basePriceOverride: Prisma.Decimal;
          variationOverrides: Array<{
            variationId: string;
            priceOverride: Prisma.Decimal | null;
          }>;
        },
      ]
    >;
    const write = calls[0][0];
    expect(write.basePriceOverride.toFixed(2)).toBe('10.25');
    expect(write.variationOverrides[0].priceOverride?.toFixed(2)).toBe('3.15');
    expect(write.variationOverrides[1].priceOverride).toBeNull();
    expect(result.data).toMatchObject({ revision: 1, idempotentReplay: false });
  });

  it('returns 409 with the current revision for a stale write', async () => {
    repository.replaceItemPrices.mockResolvedValue({
      status: 'CONFLICT',
      revision: 3,
    });

    await expect(
      service.replaceItemPrices(businessUser(), 'item-1', {
        branchId: 'branch-1',
        expectedRevision: 1,
        basePriceOverride: null,
        itemAvailabilityOverride: true,
        variationOverrides: [],
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('acknowledges an identical retry without another revision', async () => {
    repository.replaceItemPrices.mockResolvedValue({
      status: 'REPLAY',
      revision: 2,
    });

    const result = await service.replaceItemPrices(businessUser(), 'item-1', {
      branchId: 'branch-1',
      expectedRevision: 1,
      basePriceOverride: null,
      itemAvailabilityOverride: true,
      variationOverrides: [],
    });

    expect(result.data).toMatchObject({ revision: 2, idempotentReplay: true });
  });

  it('rejects deleted items and inactive or deleted variation identifiers', async () => {
    repository.findItemScope.mockResolvedValueOnce(
      itemScope({ deletedAt: now }),
    );
    await expect(
      service.getItemPrices(businessUser(), 'item-1', {
        branchId: 'branch-1',
        limit: 50,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);

    repository.replaceItemPrices.mockResolvedValueOnce({
      status: 'INVALID_VARIATIONS',
    });
    await expect(
      service.replaceItemPrices(businessUser(), 'item-1', {
        branchId: 'branch-1',
        expectedRevision: 0,
        basePriceOverride: null,
        itemAvailabilityOverride: true,
        variationOverrides: [
          {
            variationId: 'inactive-or-deleted',
            priceOverride: '2.00',
            availabilityOverride: true,
          },
        ],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(repository.replaceItemPrices).toHaveBeenCalledTimes(1);
  });
});
