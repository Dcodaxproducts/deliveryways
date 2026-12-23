import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, StaffAccountType } from '@prisma/client';
import { AuthUserContext } from '../../../common/decorators';
import { UserRoleEnum } from '../../../common/enums';
import {
  GetBranchMenuItemPricesDto,
  MAX_BRANCH_PRICE_VARIATIONS,
  ReplaceBranchMenuItemPricesDto,
  UpsertBranchCategoryOverrideDto,
  UpsertBranchMenuItemOverrideDto,
} from './dto';
import { StaffMenuAccessService } from '../staff-menu-access.service';
import { BranchOverrideRepository } from './branch-override.repository';

@Injectable()
export class BranchOverrideService {
  constructor(
    private readonly branchOverrideRepository: BranchOverrideRepository,
    private readonly staffMenuAccessService: StaffMenuAccessService,
  ) {}

  async getItemPrices(
    user: AuthUserContext,
    menuItemId: string,
    query: GetBranchMenuItemPricesDto,
  ) {
    const scope = await this.resolvePriceScope(
      user,
      menuItemId,
      query.branchId,
      'read',
    );
    const page = await this.branchOverrideRepository.listVariationPrices({
      branchId: scope.branch.id,
      menuItemId: scope.item.id,
      restaurantId: scope.item.restaurantId,
      categoryId: scope.item.categoryId,
      cursor: query.cursor,
      limit: query.limit,
    });
    if (page.invalidCursor) {
      throw new BadRequestException('Invalid variation cursor');
    }

    const itemOverride = scope.item.branchOverrides[0] ?? null;
    const itemBasePrice = this.money(scope.item.basePrice);
    const itemOverridePrice = itemOverride?.priceOverride
      ? this.money(itemOverride.priceOverride)
      : null;
    return {
      data: {
        branchId: scope.branch.id,
        menuItem: {
          id: scope.item.id,
          name: scope.item.name,
          isActive: scope.item.isActive,
          baseAvailability: scope.item.isActive,
          availabilityOverride: itemOverride?.isAvailable ?? null,
          effectiveAvailability:
            scope.item.isActive && (itemOverride?.isAvailable ?? true),
          availabilitySource: itemOverride ? 'BRANCH_OVERRIDE' : 'BASE',
          basePrice: itemBasePrice,
          overridePrice: itemOverridePrice,
          effectivePrice: itemOverridePrice ?? itemBasePrice,
          priceSource: itemOverridePrice ? 'BRANCH_OVERRIDE' : 'BASE',
          baseUpdatedAt: scope.item.updatedAt,
        },
        variations: page.items.map((variation) => {
          const itemPrice = variation.itemPriceOverrides[0] ?? null;
          const branchPrice = variation.branchPriceOverrides[0] ?? null;
          const branchAvailability =
            variation.branchAvailabilityOverrides?.[0] ?? null;
          const basePrice = this.money(itemPrice?.price ?? variation.price);
          const overridePrice = branchPrice
            ? branchPrice.priceOverride
              ? this.money(branchPrice.priceOverride)
              : null
            : null;
          return {
            id: variation.id,
            name: variation.name,
            isActive: variation.isActive,
            baseAvailability: variation.isActive,
            availabilityOverride: branchAvailability?.isAvailable ?? null,
            effectiveAvailability:
              variation.isActive && (branchAvailability?.isAvailable ?? true),
            availabilitySource:
              branchAvailability?.isAvailable === undefined
                ? 'BASE'
                : 'BRANCH_OVERRIDE',
            basePrice,
            overridePrice,
            effectivePrice: overridePrice ?? basePrice,
            priceSource: overridePrice ? 'BRANCH_OVERRIDE' : 'BASE',
            baseUpdatedAt: itemPrice?.updatedAt ?? variation.updatedAt,
            overrideUpdatedAt: branchPrice?.updatedAt ?? null,
          };
        }),
        revision: itemOverride?.revision ?? 0,
        overrideUpdatedAt: itemOverride?.updatedAt ?? null,
      },
      meta: {
        cursor: page.nextCursor,
        hasMore: page.hasMore,
        limit: query.limit,
      },
    };
  }

  async replaceItemPrices(
    user: AuthUserContext,
    menuItemId: string,
    dto: ReplaceBranchMenuItemPricesDto,
  ) {
    const scope = await this.resolvePriceScope(
      user,
      menuItemId,
      dto.branchId,
      'write',
    );
    try {
      const result = await this.branchOverrideRepository.replaceItemPrices({
        branchId: scope.branch.id,
        menuItemId: scope.item.id,
        restaurantId: scope.item.restaurantId,
        categoryId: scope.item.categoryId,
        maximumVariations: MAX_BRANCH_PRICE_VARIATIONS,
        expectedRevision: dto.expectedRevision,
        basePriceOverride:
          dto.basePriceOverride === null
            ? null
            : new Prisma.Decimal(dto.basePriceOverride),
        isAvailable: dto.itemAvailabilityOverride,
        variationOverrides: dto.variationOverrides.map((override) => ({
          variationId: override.variationId,
          priceOverride:
            override.priceOverride === null
              ? null
              : new Prisma.Decimal(override.priceOverride),
          isAvailable: override.availabilityOverride,
        })),
      });
      if (result.status === 'TOO_MANY_VARIATIONS') {
        throw new BadRequestException(
          'Menu item has too many active variations for an atomic price update',
        );
      }
      if (result.status === 'INVALID_VARIATIONS') {
        throw new BadRequestException(
          'variationOverrides must include every active variation exactly once',
        );
      }
      if (result.status === 'SCOPE_CHANGED') {
        throw new ConflictException({
          code: 'BRANCH_MENU_SCOPE_CHANGED',
          message: 'Menu item or branch scope changed; refresh and retry',
        });
      }
      if (result.status === 'CONFLICT') {
        throw new ConflictException({
          code: 'BRANCH_MENU_PRICE_REVISION_CONFLICT',
          message: 'Branch menu prices changed; refresh and retry',
          currentRevision: result.revision,
        });
      }
      return {
        data: {
          branchId: scope.branch.id,
          menuItemId: scope.item.id,
          revision: result.revision,
          idempotentReplay: result.status === 'REPLAY',
        },
        message: 'Branch menu prices saved successfully',
      };
    } catch (error) {
      if (error instanceof ConflictException) {
        throw error;
      }
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        (error.code === 'P2002' || error.code === 'P2034')
      ) {
        throw new ConflictException({
          code: 'BRANCH_MENU_PRICE_REVISION_CONFLICT',
          message: 'Branch menu prices changed; refresh and retry',
        });
      }
      throw error;
    }
  }

  async upsertItemOverride(
    user: AuthUserContext,
    dto: UpsertBranchMenuItemOverrideDto,
  ) {
    const item = await this.branchOverrideRepository.findMenuItem(
      dto.menuItemId,
    );
    if (!item || item.deletedAt) {
      throw new NotFoundException('Menu item not found');
    }

    const branchId = await this.resolveBranchId(
      user,
      dto.branchId,
      item.restaurantId,
    );

    const data = await this.branchOverrideRepository.upsertItemOverride(
      branchId,
      dto.menuItemId,
      {
        isAvailable: dto.isAvailable ?? true,
        priceOverride:
          dto.priceOverride !== undefined
            ? new Prisma.Decimal(dto.priceOverride)
            : undefined,
      },
    );

    return { data, message: 'Branch menu item override saved successfully' };
  }

  async upsertCategoryOverride(
    user: AuthUserContext,
    dto: UpsertBranchCategoryOverrideDto,
  ) {
    const category = await this.branchOverrideRepository.findCategory(
      dto.menuCategoryId,
    );

    if (!category || category.deletedAt) {
      throw new NotFoundException('Menu category not found');
    }

    const branchId = await this.resolveBranchId(
      user,
      dto.branchId,
      category.restaurantId,
    );

    const data = await this.branchOverrideRepository.upsertCategoryOverride(
      branchId,
      dto.menuCategoryId,
      dto.isVisible ?? true,
    );

    return { data, message: 'Branch category override saved successfully' };
  }

  private async resolvePriceScope(
    user: AuthUserContext,
    menuItemId: string,
    requestedBranchId: string | undefined,
    operation: 'read' | 'write',
  ) {
    const branchId = requestedBranchId ?? user.bid ?? user.branchId;
    if (!branchId) {
      throw new BadRequestException('branchId is required');
    }
    const [item, branch] = await Promise.all([
      this.branchOverrideRepository.findItemScope(menuItemId, branchId),
      this.branchOverrideRepository.findBranchScope(branchId),
    ]);
    if (!item || item.deletedAt) {
      throw new NotFoundException('Menu item not found');
    }
    if (!branch || branch.deletedAt || !branch.isActive) {
      throw new NotFoundException('Branch not found');
    }
    if (branch.restaurantId !== item.restaurantId) {
      throw new ForbiddenException(
        'Branch and menu item must belong to the same restaurant',
      );
    }
    if (
      user.role !== UserRoleEnum.SUPER_ADMIN &&
      user.tid &&
      (user.tid !== branch.tenantId || user.tid !== item.restaurant.tenantId)
    ) {
      throw new ForbiddenException(
        'You cannot access resources outside your tenant',
      );
    }

    if (this.staffMenuAccessService.isStaff(user)) {
      if (user.accountType === StaffAccountType.POS_PRINTER) {
        if (
          user.bid !== branch.id ||
          user.rid !== item.restaurantId ||
          user.tid !== branch.tenantId
        ) {
          throw new ForbiddenException(
            'POS printer accounts can only manage their assigned branch',
          );
        }
      } else {
        await this.staffMenuAccessService.assertCanAccessBranch(
          user,
          branch.id,
          item.restaurantId,
          operation,
        );
      }
    } else if (user.role === UserRoleEnum.BRANCH_ADMIN) {
      if (user.bid !== branch.id) {
        throw new ForbiddenException(
          'Branch admins can only access their own branch',
        );
      }
    } else if (user.role === UserRoleEnum.BUSINESS_ADMIN) {
      if (
        !user.tid ||
        user.tid !== branch.tenantId ||
        user.tid !== item.restaurant.tenantId
      ) {
        throw new ForbiddenException(
          'You cannot access resources outside your tenant',
        );
      }
    } else if (user.role !== UserRoleEnum.SUPER_ADMIN) {
      throw new ForbiddenException(
        'Insufficient permissions for branch override',
      );
    }
    return { item, branch };
  }

  private money(value: Prisma.Decimal) {
    return value.toFixed(2);
  }

  private async resolveBranchId(
    user: AuthUserContext,
    requestedBranchId: string | undefined,
    restaurantId: string,
  ) {
    if (
      typeof this.staffMenuAccessService?.isStaff === 'function' &&
      this.staffMenuAccessService.isStaff(user)
    ) {
      if (!requestedBranchId && !user.bid) {
        throw new BadRequestException('branchId is required');
      }

      const branchId = requestedBranchId ?? user.bid!;
      const branch = await this.branchOverrideRepository.findBranch(branchId);
      if (!branch || branch.deletedAt) {
        throw new NotFoundException('Branch not found');
      }

      if (branch.restaurantId !== restaurantId) {
        throw new BadRequestException(
          'Branch does not belong to item/category restaurant',
        );
      }

      await this.staffMenuAccessService.assertCanAccessBranch(
        user,
        branch.id,
        restaurantId,
        'write',
      );

      return branch.id;
    }

    if (user.role === UserRoleEnum.BRANCH_ADMIN) {
      if (!user.bid) {
        throw new ForbiddenException('Branch context is required');
      }

      const branch = await this.branchOverrideRepository.findBranch(user.bid);
      if (!branch || branch.deletedAt) {
        throw new NotFoundException('Branch not found');
      }

      if (branch.restaurantId !== restaurantId) {
        throw new BadRequestException(
          'Item/category does not belong to branch restaurant',
        );
      }

      return user.bid;
    }

    if (
      user.role === UserRoleEnum.BUSINESS_ADMIN ||
      user.role === UserRoleEnum.SUPER_ADMIN
    ) {
      if (!requestedBranchId) {
        throw new BadRequestException('branchId is required');
      }

      const branch =
        await this.branchOverrideRepository.findBranch(requestedBranchId);
      if (!branch || branch.deletedAt) {
        throw new NotFoundException('Branch not found');
      }

      if (branch.restaurantId !== restaurantId) {
        throw new BadRequestException(
          'Branch does not belong to item/category restaurant',
        );
      }

      if (
        user.role === UserRoleEnum.BUSINESS_ADMIN &&
        (!user.tid || user.tid !== branch.tenantId)
      ) {
        throw new ForbiddenException(
          'You cannot access resources outside your tenant',
        );
      }

      return requestedBranchId;
    }

    throw new ForbiddenException(
      'Insufficient permissions for branch override',
    );
  }
}
