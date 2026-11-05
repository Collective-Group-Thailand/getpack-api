import { type Actor } from '@common/context/actor';
import { RequestContext } from '@common/context/request-context';
import { DomainException } from '@common/errors/domain.exception';
import { PrismaService, type Tx } from '@database/prisma.service';
import {
  applyDecorators,
  type CanActivate,
  type ExecutionContext,
  Injectable,
  SetMetadata,
  UseGuards,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { type LoyaltySurfacesSetting } from '@platform/settings/setting-keys';
import { SettingNotFoundError, SettingsService } from '@platform/settings/settings.service';

import { LoyaltyRolloutService } from './loyalty-rollout.service';

/** The seven flags a store response may carry — never `capacityDeals` (D-440, P4-PLAN §0.1 item 2). */
export const STORE_SURFACE_KEYS = [
  'deals',
  'dealsLiff',
  'redeem',
  'tierPerks',
  'checklist',
  'pointsLiff',
  'quoteRecovery',
] as const;
export type StoreSurfaces = Record<(typeof STORE_SURFACE_KEYS)[number], boolean>;
/** `params.surface` of `loyalty.feature_disabled`. */
export type GuardedSurface = 'deals' | 'redeem' | 'tierPerks' | 'checklist' | 'capacityDeals';

/** Before the setting exists (an environment not seeded yet): every surface on, as before P4. */
export const SURFACES_ON: LoyaltySurfacesSetting = {
  deals: true,
  dealsLiff: true,
  redeem: true,
  tierPerks: true,
  capacityDeals: true,
  checklist: true,
  pointsLiff: true,
  quoteRecovery: true,
};

export const featureDisabled = (surface: GuardedSurface) =>
  new DomainException('loyalty.feature_disabled', { params: { surface } });

/** The store view of the flags (the seven keys only). */
export function storeView(flags: LoyaltySurfacesSetting, open: boolean): StoreSurfaces {
  return Object.fromEntries(STORE_SURFACE_KEYS.map((k) => [k, open && flags[k]])) as StoreSurfaces;
}

/**
 * D-509 loyalty surfaces per caller: `effective` = the setting ∧ the rollout cohort (D-510). Anonymous callers get the
 * setting only when the rollout stage is `all`. No deploy is needed to toggle (settings are cached 30 s).
 */
@Injectable()
export class LoyaltySurfacesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly rollout: LoyaltyRolloutService,
  ) {}

  async flags(db?: Tx): Promise<LoyaltySurfacesSetting> {
    try {
      return (await this.settings.at('loyalty.surfaces', db ? { tx: db } : {})).value;
    } catch (error) {
      if (error instanceof SettingNotFoundError) return SURFACES_ON;
      throw error;
    }
  }

  /** One flag of the setting alone (workers and admin paths). */
  async enabled(surface: keyof LoyaltySurfacesSetting, db?: Tx): Promise<boolean> {
    return (await this.flags(db))[surface];
  }

  /** The seven store flags for a customer (null: anonymous view). */
  async effective(userId: bigint | null, db: Tx = this.prisma): Promise<StoreSurfaces> {
    const flags = await this.flags(db);
    if (userId === null) return storeView(flags, (await this.rollout.setting(db)).stage === 'all');
    return storeView(flags, await this.rollout.inCohort(db, userId));
  }

  /** Whether the customer is in the rollout cohort (D-510). */
  inCohort(userId: bigint, db: Tx = this.prisma): Promise<boolean> {
    return this.rollout.inCohort(db, userId);
  }

  /** Whether a surface is open for the caller (flag ∧ cohort). */
  async openFor(userId: bigint | null, surface: Exclude<GuardedSurface, 'capacityDeals'>, db?: Tx) {
    return (await this.effective(userId, db))[surface];
  }

  /** `loyalty.feature_disabled` (404) when the surface is off for the caller. */
  async assert(actor: Actor | undefined, surface: GuardedSurface): Promise<void> {
    if (surface === 'capacityDeals') {
      if (!(await this.enabled('capacityDeals'))) throw featureDisabled(surface);
      return;
    }
    const userId = actor?.type === 'user' && actor.audience === 'customer' ? actor.userId : null;
    if (!(await this.openFor(userId, surface))) throw featureDisabled(surface);
  }
}

const SURFACE_KEY = 'getpack:loyalty-surface';

/** Runs after authentication: the route answers `loyalty.feature_disabled` when its surface is off for the caller. */
@Injectable()
export class LoyaltySurfaceGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly surfaces: LoyaltySurfacesService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const surface = this.reflector.get<GuardedSurface | undefined>(SURFACE_KEY, context.getHandler());
    if (surface) await this.surfaces.assert(RequestContext.actor(), surface);
    return true;
  }
}

/** D-509: the store endpoint belongs to a loyalty surface (`loyalty.feature_disabled` while it is off for the caller). */
export const LoyaltySurface = (surface: Exclude<GuardedSurface, 'capacityDeals'>) =>
  applyDecorators(SetMetadata(SURFACE_KEY, surface), UseGuards(LoyaltySurfaceGuard));
