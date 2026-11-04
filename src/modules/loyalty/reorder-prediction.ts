import { addCalendarDays } from '@common/time/bangkok';

/** One earlier order of a SKU on a Bangkok calendar date (oldest first). */
export interface PredictionOrder {
  orderedOn: string;
  quantity: number;
}

export interface PredictionRules {
  minOrders: number;
  floorDays: number;
  remindDaysBefore: number;
}

export interface Prediction {
  orderCount: number;
  /** Pieces per day, 4 decimals. */
  avgDailyUsage: string;
  coverDays: number;
  predictedStockOutOn: string;
  remindOn: string;
}

const DAY_MS = 86_400_000;
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

/**
 * D-492, pure. With ≥ `minOrders` orders of a SKU: the daily usage of each earlier interval is that order's quantity ÷
 * the days to the next order (intervals of 0 days — two orders the same day — are ignored); the average daily usage is
 * their mean; the predicted stock-out is the last order date + max(`floorDays`, ⌊last quantity ÷ average daily
 * usage⌋), and the reminder goes `remindDaysBefore` days before it (never before the last order). Null without enough
 * orders or without a usable interval.
 */
export function predictStockOut(
  orders: readonly PredictionOrder[],
  rules: PredictionRules,
): Prediction | null {
  if (orders.length < Math.max(2, rules.minOrders)) return null;
  const usages: number[] = [];
  for (let i = 0; i < orders.length - 1; i++) {
    const days = daysBetween(orders[i]!.orderedOn, orders[i + 1]!.orderedOn);
    if (days <= 0 || orders[i]!.quantity <= 0) continue;
    usages.push(orders[i]!.quantity / days);
  }
  if (usages.length === 0) return null;
  const avg = usages.reduce((a, u) => a + u, 0) / usages.length;
  const last = orders.at(-1)!;
  const cover = Math.max(rules.floorDays, Math.floor(last.quantity / avg), 1);
  const predicted = addCalendarDays(last.orderedOn, cover);
  const remind = addCalendarDays(predicted, -rules.remindDaysBefore);
  return {
    orderCount: orders.length,
    avgDailyUsage: avg.toFixed(4),
    coverDays: cover,
    predictedStockOutOn: predicted,
    remindOn: remind < last.orderedOn ? last.orderedOn : remind,
  };
}

export type ReminderSkip = 'opted_out' | 'already_reminded' | 'dismissed' | 'reordered' | 'disabled';

/** Why a due reminder is not sent (checked in this order), or null to send it (D-492 "one message per cycle"). */
export function reminderSkip(input: {
  enabled: boolean;
  newerOrder: boolean;
  suggestionDismissed: boolean;
  d288Reminded: boolean;
  canReceiveMarketing: boolean;
}): ReminderSkip | null {
  if (!input.enabled) return 'disabled';
  if (input.newerOrder) return 'reordered';
  if (input.suggestionDismissed) return 'dismissed';
  if (input.d288Reminded) return 'already_reminded';
  if (!input.canReceiveMarketing) return 'opted_out';
  return null;
}

/**
 * D-493 win-back eligibility: the last placed order is more than `inactiveDays` old, no win-back in the last
 * `minDaysBetween` days, and the customer can receive marketing on e-mail or LINE.
 */
export function winbackEligible(input: {
  lastOrderAt: Date | null;
  lastWinbackAt: Date | null;
  canReceiveMarketing: boolean;
  inactiveDays: number;
  minDaysBetween: number;
  now: Date;
}): boolean {
  if (!input.lastOrderAt || !input.canReceiveMarketing) return false;
  if (input.now.getTime() - input.lastOrderAt.getTime() <= input.inactiveDays * DAY_MS) return false;
  if (
    input.lastWinbackAt &&
    input.now.getTime() - input.lastWinbackAt.getTime() < input.minDaysBetween * DAY_MS
  )
    return false;
  return true;
}
