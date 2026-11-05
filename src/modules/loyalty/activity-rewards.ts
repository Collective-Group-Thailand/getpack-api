import { type PointsEntryType } from '@generated/prisma/client';
import { type SettingValues } from '@platform/settings/setting-keys';

import { pointsForBaht } from './points-math';

/**
 * Onboarding activity rewards (D-475…D-477, PLAN §2.1, API-CHANGES-P1.md), pure: the rules map from entry type to the
 * event that earns it, the baht setting key and what "once" means, and the earn checklist built from settings and the
 * ledger. The service (`ActivityRewardsService`) resolves the customer behind an event and writes the entry.
 */

export type ActivityRewards = SettingValues['loyalty.activity_rewards'];
export type BahtKey = Exclude<keyof ActivityRewards, 'lineLinkingBaht'>;

/** Calendar months later (UTC), as `LoyaltyService` counts lot expiry and the data-refresh period. */
export function monthsAfter(at: Date, months: number): Date {
  const d = new Date(at.getTime());
  d.setUTCMonth(d.getUTCMonth() + months);
  return d;
}

/** Identity providers that earn a link reward, by `customer.identity_linked` payload provider. */
export const IDENTITY_PROVIDERS = {
  line: 'line',
  firebase_google: 'google',
  firebase_apple: 'apple',
} as const;
export type RewardProvider = (typeof IDENTITY_PROVIDERS)[keyof typeof IDENTITY_PROVIDERS];

/** Checklist task codes in the contract's order (also the tie-break order of `recommended`). */
export const TASK_CODES = [
  'signup',
  'line_link',
  'google_link',
  'apple_link',
  'phone_verified',
  'profile_completed',
  'tax_profile',
  'address',
  'brand_kit',
  'first_design',
  'team_invite',
  'packaging_profile',
  'line_oa_friend',
  // P2 (D-490): yearly data refresh, showcase consent and the first sample.
  'data_refresh',
  'showcase_consent',
  'first_sample',
] as const;
export type TaskCode = (typeof TASK_CODES)[number];

export interface ActivityRule {
  entryType: PointsEntryType;
  /** Domain events that may earn it (the service resolves the customer and applies the filter). */
  events: readonly string[];
  bahtKey: BahtKey;
  /** `account`: one per account; `provider`: one per account and identity provider (`meta.provider`). */
  oncePer: 'account' | 'provider';
}

/** The rules map (D-475). `earn_signup` keeps its own handler (`customer.registered`, not via CS). */
export const ACTIVITY_RULES: readonly ActivityRule[] = [
  {
    entryType: 'earn_identity_link',
    events: ['customer.identity_linked'],
    bahtKey: 'identityLinkBaht',
    oncePer: 'provider',
  },
  {
    entryType: 'earn_phone_verified',
    events: ['customer.phone_verified'],
    bahtKey: 'phoneVerifiedBaht',
    oncePer: 'account',
  },
  {
    entryType: 'earn_profile_completed',
    events: ['customer.profile_completed'],
    bahtKey: 'profileCompletedBaht',
    oncePer: 'account',
  },
  {
    entryType: 'earn_tax_profile',
    events: ['customer.tax_profile_created'],
    bahtKey: 'taxProfileBaht',
    oncePer: 'account',
  },
  {
    entryType: 'earn_address',
    events: ['customer.address_created'],
    bahtKey: 'addressBaht',
    oncePer: 'account',
  },
  {
    entryType: 'earn_brand_kit',
    events: ['brand_kit.created', 'company.brand_asset_added'],
    bahtKey: 'brandKitBaht',
    oncePer: 'account',
  },
  {
    entryType: 'earn_first_design',
    events: ['design.created', 'design.saved'],
    bahtKey: 'firstDesignBaht',
    oncePer: 'account',
  },
  {
    entryType: 'earn_team_invite',
    events: ['company.member_joined'],
    bahtKey: 'teamInviteBaht',
    oncePer: 'account',
  },
  {
    entryType: 'earn_packaging_profile',
    events: ['customer.packaging_profile_completed'],
    bahtKey: 'packagingProfileBaht',
    oncePer: 'account',
  },
  {
    entryType: 'earn_line_oa_friend',
    // A LINE user who followed the OA before linking earns it when the link arrives.
    events: ['customer.line_oa_followed', 'customer.identity_linked'],
    bahtKey: 'lineOaFriendBaht',
    oncePer: 'account',
  },
];

/**
 * P2 engagement rewards (D-490, API-CHANGES-P2.md "Earn rules"): the entry type, what triggers it, its baht key, what
 * "once" means, and whether the D-477 duplicate-identity hold applies (it does for the P2 activity types; the review
 * reward keeps its pre-P2 behaviour and a showcase reward was already reviewed by Marketing). All are under the D-476
 * cap. The handlers live in `ActivityRewardsService` (events) and the reviews / surveys / showcase services.
 */
export interface EngagementRule {
  entryType: PointsEntryType;
  trigger: string;
  bahtKey: BahtKey;
  oncePer: 'review' | 'account' | 'instance' | 'period';
  hold: boolean;
}

export const ENGAGEMENT_RULES: readonly EngagementRule[] = [
  {
    entryType: 'earn_review',
    trigger: 'store.reviews.submit',
    bahtKey: 'reviewBaht',
    oncePer: 'review',
    hold: false,
  },
  {
    entryType: 'earn_review_photo',
    trigger: 'review.photos_added',
    bahtKey: 'reviewPhotoBaht',
    oncePer: 'review',
    hold: true,
  },
  {
    entryType: 'earn_first_sample',
    trigger: 'sample.delivered',
    bahtKey: 'firstSampleBaht',
    oncePer: 'account',
    hold: true,
  },
  {
    entryType: 'earn_survey',
    trigger: 'survey.completed',
    bahtKey: 'surveyBaht',
    oncePer: 'instance',
    hold: true,
  },
  {
    entryType: 'earn_showcase_consent',
    trigger: 'approval.approved',
    bahtKey: 'showcaseConsentBaht',
    oncePer: 'account',
    hold: false,
  },
  {
    entryType: 'earn_data_refresh',
    // Earned in the transaction of `store.loyalty.confirmDataRefresh`, which emits `customer.data_refreshed`.
    trigger: 'customer.data_refreshed',
    bahtKey: 'dataRefreshBaht',
    oncePer: 'period',
    hold: true,
  },
];

/** The baht setting key of every reward written through `ActivityRewardsService.earn` (P1 rules + P2 engagement). */
export function bahtKeyOf(entryType: PointsEntryType): BahtKey | null {
  return (
    ACTIVITY_RULES.find((r) => r.entryType === entryType)?.bahtKey ??
    ENGAGEMENT_RULES.find((r) => r.entryType === entryType)?.bahtKey ??
    null
  );
}

/** Whether the D-477 hold applies to a reward of this type (every P1 activity type and the P2 ones marked `hold`). */
export function holdApplies(entryType: PointsEntryType): boolean {
  if (ACTIVITY_RULES.some((r) => r.entryType === entryType)) return true;
  return ENGAGEMENT_RULES.find((r) => r.entryType === entryType)?.hold ?? false;
}

/** Reasons of an `earn_bonus` (meta.reason): `first_order` and `winback` are capped (D-476), `promotion` is not (D-495). */
export const BONUS_REASONS = ['first_order', 'winback', 'promotion', 'early_pay'] as const;
export type BonusReason = (typeof BONUS_REASONS)[number];
export const CAPPED_BONUS_REASONS: readonly BonusReason[] = ['first_order', 'winback'];

/** Every event the activity handler subscribes to. */
export const ACTIVITY_EVENTS: readonly string[] = [
  ...new Set(ACTIVITY_RULES.flatMap((r) => r.events).filter((e) => e !== 'customer.identity_linked')),
];

export function rulesFor(eventType: string): ActivityRule[] {
  return ACTIVITY_RULES.filter((r) => r.events.includes(eventType));
}

/**
 * One-off entry types (the partial unique index `ux_points_ledger__one_off_rewards`, last recreated by migration
 * 20270101000006, covers the same list): the P1 onboarding rewards, the first sample and the showcase consent.
 */
export const ONE_OFF_ENTRY_TYPES: readonly PointsEntryType[] = [
  'earn_signup',
  'earn_line_link',
  ...ACTIVITY_RULES.map((r) => r.entryType),
  ...ENGAGEMENT_RULES.filter((r) => r.oncePer === 'account').map((r) => r.entryType),
];

/**
 * D-476 / D-495: entry types the 12-month activity cap counts — activity rewards (sign-up, links, review, the P1
 * onboarding rewards, every P2 engagement reward) and the `first_order` / `winback` bonuses (`CAPPED_BONUS_REASONS`;
 * a promotion's bonus points are order-linked and not capped). Order and referral earnings and the order multipliers
 * are never counted.
 */
export const CAPPED_ENTRY_TYPES: readonly PointsEntryType[] = [
  ...new Set<PointsEntryType>([
    ...ONE_OFF_ENTRY_TYPES,
    'earn_review',
    ...ENGAGEMENT_RULES.map((r) => r.entryType),
    'earn_bonus',
  ]),
];

/** Meta reason of a reward held for Marketing review (D-477). */
export const HELD_REASON = 'held_duplicate_identity';

/** The baht value of a reward, `lineLinkingBaht` read as the identity-link value of versions written before P1. */
export function bahtFor(rewards: ActivityRewards, key: BahtKey | 'signupBaht'): string {
  const value =
    key === 'identityLinkBaht' ? (rewards.identityLinkBaht ?? rewards.lineLinkingBaht) : rewards[key];
  return value ?? '0';
}

/** The checklist task an entry belongs to (null for entries that are not tasks). */
export function taskCodeOf(entryType: PointsEntryType, provider?: string | null): TaskCode | null {
  switch (entryType) {
    case 'earn_signup':
      return 'signup';
    case 'earn_line_link':
      return 'line_link';
    case 'earn_identity_link':
      return provider === 'google' ? 'google_link' : provider === 'apple' ? 'apple_link' : 'line_link';
    case 'earn_phone_verified':
      return 'phone_verified';
    case 'earn_profile_completed':
      return 'profile_completed';
    case 'earn_tax_profile':
      return 'tax_profile';
    case 'earn_address':
      return 'address';
    case 'earn_brand_kit':
      return 'brand_kit';
    case 'earn_first_design':
      return 'first_design';
    case 'earn_team_invite':
      return 'team_invite';
    case 'earn_packaging_profile':
      return 'packaging_profile';
    case 'earn_line_oa_friend':
      return 'line_oa_friend';
    case 'earn_data_refresh':
      return 'data_refresh';
    case 'earn_showcase_consent':
      return 'showcase_consent';
    case 'earn_first_sample':
      return 'first_sample';
    default:
      return null;
  }
}

const TASK_BAHT: Record<TaskCode, BahtKey | 'signupBaht'> = {
  signup: 'signupBaht',
  line_link: 'identityLinkBaht',
  google_link: 'identityLinkBaht',
  apple_link: 'identityLinkBaht',
  phone_verified: 'phoneVerifiedBaht',
  profile_completed: 'profileCompletedBaht',
  tax_profile: 'taxProfileBaht',
  address: 'addressBaht',
  brand_kit: 'brandKitBaht',
  first_design: 'firstDesignBaht',
  team_invite: 'teamInviteBaht',
  packaging_profile: 'packagingProfileBaht',
  line_oa_friend: 'lineOaFriendBaht',
  data_refresh: 'dataRefreshBaht',
  showcase_consent: 'showcaseConsentBaht',
  first_sample: 'firstSampleBaht',
};

/** D-508 `claimed_by_company`: a colleague of a verified company already earned this one-off reward for it. */
export type TaskStatus = 'todo' | 'held' | 'done' | 'claimed_by_company';

export interface TaskEntry {
  entryType: PointsEntryType;
  status: 'pending' | 'available' | 'expired' | 'reversed';
  points: number;
  meta: unknown;
  createdAt: Date;
}

export interface EarnTask {
  code: TaskCode;
  points: number;
  status: TaskStatus;
  doneAt: Date | null;
  heldReason: 'duplicate_identity' | null;
  recommended: boolean;
  /** P2: when the yearly data refresh is due again (only for `data_refresh` once done). */
  nextDueAt: Date | null;
}

export interface EarnChecklist {
  tasks: EarnTask[];
  earnedPoints: number;
  remainingPoints: number;
  capPoints: number;
  capRemainingPoints: number;
}

function metaOf(meta: unknown): { provider?: string; reason?: string } {
  return meta && typeof meta === 'object' ? meta : {};
}

/**
 * The earn checklist (API-CHANGES-P1.md `store.loyalty.tasks`): one task per code whose reward is above 0 points,
 * `done` from an available/expired entry (its points), `held` from a pending entry held for review, `todo` otherwise.
 * A rejected (reversed) one-off reward can never be earned again, so its task is left out. Sorted todo and held by
 * points desc (ties in contract order), then done by `doneAt` desc; `recommended` marks the first todo.
 */
export function buildChecklist(input: {
  rewards: ActivityRewards;
  pointValue: string;
  entries: readonly TaskEntry[];
  capPoints: number;
  capUsedPoints: number;
  lineOaConfigured: boolean;
  /** P2 data refresh (D-490): a confirmation counts as done for this many months (`loyalty.data_refresh`). */
  dataRefreshMonths?: number;
  /** D-508: task codes a verified company of mine already claimed (a colleague earned them). */
  claimedByCompany?: ReadonlySet<TaskCode>;
  now?: Date;
}): EarnChecklist {
  const now = input.now ?? new Date();
  const refreshMonths = input.dataRefreshMonths ?? 12;
  const byCode = new Map<TaskCode, TaskEntry>();
  for (const e of input.entries) {
    const code = taskCodeOf(e.entryType, metaOf(e.meta).provider);
    if (!code) continue;
    // The data refresh repeats: only a reward within the period makes the task done (or held) now.
    if (code === 'data_refresh' && e.status !== 'pending' && monthsAfter(e.createdAt, refreshMonths) <= now)
      continue;
    const seen = byCode.get(code);
    // A credited entry wins over a held one, a held one over a reversed one.
    const rank = (x: TaskEntry) => (x.status === 'reversed' ? 0 : x.status === 'pending' ? 1 : 2);
    if (!seen || rank(e) > rank(seen)) byCode.set(code, e);
  }
  const tasks: EarnTask[] = [];
  for (const code of TASK_CODES) {
    if (code === 'line_oa_friend' && !input.lineOaConfigured) continue;
    const configured = pointsForBaht(bahtFor(input.rewards, TASK_BAHT[code]), input.pointValue);
    const entry = byCode.get(code);
    if (entry?.status === 'reversed') continue;
    if (entry && (entry.status === 'available' || entry.status === 'expired')) {
      tasks.push({
        code,
        points: entry.points,
        status: 'done',
        doneAt: entry.createdAt,
        heldReason: null,
        recommended: false,
        nextDueAt: code === 'data_refresh' ? monthsAfter(entry.createdAt, refreshMonths) : null,
      });
      continue;
    }
    if (configured <= 0) continue;
    const held = entry?.status === 'pending' && metaOf(entry.meta).reason === HELD_REASON;
    if (!held && input.claimedByCompany?.has(code)) {
      tasks.push({
        code,
        points: configured,
        status: 'claimed_by_company',
        doneAt: null,
        heldReason: null,
        recommended: false,
        nextDueAt: null,
      });
      continue;
    }
    tasks.push({
      code,
      points: held ? entry.points : configured,
      status: held ? 'held' : 'todo',
      doneAt: null,
      heldReason: held ? 'duplicate_identity' : null,
      recommended: false,
      nextDueAt: null,
    });
  }
  const order = (c: TaskCode) => TASK_CODES.indexOf(c);
  const open = tasks
    .filter((t) => t.status === 'todo' || t.status === 'held')
    .sort((a, b) => b.points - a.points || order(a.code) - order(b.code));
  // D-508: after the todo / held tasks, never counted in `remainingPoints`, never naming who claimed them.
  const claimed = tasks
    .filter((t) => t.status === 'claimed_by_company')
    .sort((a, b) => order(a.code) - order(b.code));
  const done = tasks
    .filter((t) => t.status === 'done')
    .sort((a, b) => b.doneAt!.getTime() - a.doneAt!.getTime() || order(a.code) - order(b.code));
  const firstTodo = open.find((t) => t.status === 'todo');
  if (firstTodo) firstTodo.recommended = true;
  const capRemainingPoints = Math.max(input.capPoints - input.capUsedPoints, 0);
  const todoPoints = open.filter((t) => t.status === 'todo').reduce((a, t) => a + t.points, 0);
  return {
    tasks: [...open, ...claimed, ...done],
    earnedPoints: done.reduce((a, t) => a + t.points, 0),
    remainingPoints: Math.min(todoPoints, capRemainingPoints),
    capPoints: input.capPoints,
    capRemainingPoints,
  };
}
