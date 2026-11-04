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

/** Every event the activity handler subscribes to. */
export const ACTIVITY_EVENTS: readonly string[] = [
  ...new Set(ACTIVITY_RULES.flatMap((r) => r.events).filter((e) => e !== 'customer.identity_linked')),
];

export function rulesFor(eventType: string): ActivityRule[] {
  return ACTIVITY_RULES.filter((r) => r.events.includes(eventType));
}

/** One-off entry types (the partial unique index of migration 20261104000001 covers the same list). */
export const ONE_OFF_ENTRY_TYPES: readonly PointsEntryType[] = [
  'earn_signup',
  'earn_line_link',
  ...ACTIVITY_RULES.map((r) => r.entryType),
];

/**
 * D-476: entry types the 12-month activity cap counts — activity rewards (sign-up, links, review, the P1 onboarding
 * rewards) and bonuses. Order and referral earnings are never counted.
 */
export const CAPPED_ENTRY_TYPES: readonly PointsEntryType[] = [
  ...ONE_OFF_ENTRY_TYPES,
  'earn_review',
  'earn_bonus',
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
};

export type TaskStatus = 'todo' | 'held' | 'done';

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
}): EarnChecklist {
  const byCode = new Map<TaskCode, TaskEntry>();
  for (const e of input.entries) {
    const code = taskCodeOf(e.entryType, metaOf(e.meta).provider);
    if (!code) continue;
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
      });
      continue;
    }
    if (configured <= 0) continue;
    const held = entry?.status === 'pending' && metaOf(entry.meta).reason === HELD_REASON;
    tasks.push({
      code,
      points: held ? entry.points : configured,
      status: held ? 'held' : 'todo',
      doneAt: null,
      heldReason: held ? 'duplicate_identity' : null,
      recommended: false,
    });
  }
  const order = (c: TaskCode) => TASK_CODES.indexOf(c);
  const open = tasks
    .filter((t) => t.status !== 'done')
    .sort((a, b) => b.points - a.points || order(a.code) - order(b.code));
  const done = tasks
    .filter((t) => t.status === 'done')
    .sort((a, b) => b.doneAt!.getTime() - a.doneAt!.getTime() || order(a.code) - order(b.code));
  const firstTodo = open.find((t) => t.status === 'todo');
  if (firstTodo) firstTodo.recommended = true;
  const capRemainingPoints = Math.max(input.capPoints - input.capUsedPoints, 0);
  const todoPoints = open.filter((t) => t.status === 'todo').reduce((a, t) => a + t.points, 0);
  return {
    tasks: [...open, ...done],
    earnedPoints: done.reduce((a, t) => a + t.points, 0),
    remainingPoints: Math.min(todoPoints, capRemainingPoints),
    capPoints: input.capPoints,
    capRemainingPoints,
  };
}
