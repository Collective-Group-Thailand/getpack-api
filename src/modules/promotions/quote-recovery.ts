/**
 * Saved-quotation recovery (PLAN §3.5.4, D-484, API-CHANGES-P15.md "Quote recovery"): what the daily worker does with
 * one locked quotation (D-051) that was not ordered. Pure. At most two messages — day `day1` and day `day2` after the
 * quotation was saved (Bangkok calendar days), never two on the same day — and none once it was ordered, expired or
 * closed, or the customer opted out of marketing.
 */

export const RECOVERY_STOP_REASONS = ['ordered', 'expired', 'closed', 'opted_out', 'completed'] as const;
export type RecoveryStopReason = (typeof RECOVERY_STOP_REASONS)[number];

export interface QuoteRecoverySetting {
  day1: number;
  day2: number;
  coupon: 'free_shipping';
  couponValidityDays: number;
  enabled: boolean;
}

export type RecoveryStep =
  { kind: 'send'; message: 1 | 2 } | { kind: 'stop'; reason: RecoveryStopReason } | { kind: 'wait' };

export interface RecoveryFacts {
  /** Messages already sent for this quotation (0–2). */
  sends: number;
  /** Bangkok days since the quotation was saved. */
  ageDays: number;
  /** Bangkok days since the first message (null before it). */
  daysSinceFirst: number | null;
  ordered: boolean;
  /** `expired` when the lock ended or it was superseded; `closed` when declined or sent to CS as an RFQ. */
  lifecycle: 'live' | 'expired' | 'closed';
  optedOut: boolean;
}

export function recoveryStep(
  setting: Pick<QuoteRecoverySetting, 'day1' | 'day2'>,
  f: RecoveryFacts,
): RecoveryStep {
  if (f.ordered) return { kind: 'stop', reason: 'ordered' };
  if (f.lifecycle !== 'live') return { kind: 'stop', reason: f.lifecycle };
  if (f.sends >= 2) return { kind: 'stop', reason: 'completed' };
  if (f.optedOut) return { kind: 'stop', reason: 'opted_out' };
  if (f.sends === 0 && f.ageDays >= setting.day1) return { kind: 'send', message: 1 };
  if (f.sends === 1 && f.ageDays >= setting.day2 && (f.daysSinceFirst ?? 0) >= 1)
    return { kind: 'send', message: 2 };
  return { kind: 'wait' };
}

/** Whole Bangkok calendar days from `from` to `to` (both `YYYY-MM-DD`). */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** The lifecycle of a quotation for recovery. */
export function lifecycleOf(
  quote: { status: string; validUntil: Date },
  at: Date,
): RecoveryFacts['lifecycle'] {
  if (quote.status === 'declined' || quote.status === 'routed_to_rfq') return 'closed';
  if (!['saved', 'shared'].includes(quote.status) || quote.validUntil <= at) return 'expired';
  return 'live';
}
