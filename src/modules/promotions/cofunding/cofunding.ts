import { MoneyDecimal, type MoneyValue } from '@common/money/money';

/**
 * D-506 voluntary factory co-funding of capacity deals — pure share and cap math, the counting window, the terms in
 * words and the partner's next actions. No I/O. Money in, money out (2 dp, half up).
 */
export const SHARE_MODES = ['pct_of_discount', 'fixed_per_order'] as const;
export const OFFER_STATUSES = ['proposed', 'accepted', 'declined', 'withdrawn', 'expired', 'ended'] as const;
export const CONTRIBUTION_STATUSES = ['accrued', 'netted', 'reversed', 'refunded'] as const;
export const REVERSE_REASONS = [
  'order_cancelled',
  'order_refunded',
  'job_reassigned',
  'job_rejected',
  'offer_withdrawn_before_job',
  'no_payable',
] as const;
/** The billing-statement line and the account entry (th; the statement shows it as is). */
export const COFUNDING_LINE_TH = 'ส่วนร่วมส่วนลด (co-funding)';
export const COFUNDING_REFUND_TH = 'คืนส่วนร่วมส่วนลด (co-funding)';

type Amount = MoneyValue | string | number | { toString(): string };
const D = (v: Amount) => new MoneyDecimal(v.toString());
const round2 = (v: MoneyValue) => v.toDecimalPlaces(2, MoneyDecimal.ROUND_HALF_UP);

export interface OfferTerms {
  mode: (typeof SHARE_MODES)[number];
  sharePct: Amount | null;
  fixedAmount: Amount | null;
  capAmount: Amount;
}

/** The share of one order's deal discount before the cap: pct → round2(discount × pct / 100); fixed → min(fixed, discount). */
export function shareOf(terms: OfferTerms, discount: Amount): MoneyValue {
  const d = MoneyDecimal.max(D(discount), 0);
  if (terms.mode === 'pct_of_discount') return round2(d.mul(D(terms.sharePct ?? 0)).div(100));
  return MoneyDecimal.min(D(terms.fixedAmount ?? 0), d);
}

/** The share cut to the room left under the offer cap; `capped` when cut. Never below 0. */
export function withinCap(
  share: Amount,
  capAmount: Amount,
  accrued: Amount,
): { share: MoneyValue; capped: boolean } {
  const room = MoneyDecimal.max(D(capAmount).sub(D(accrued)), 0);
  const s = D(share);
  return s.gt(room) ? { share: room, capped: true } : { share: s, capped: false };
}

/** Netting is bounded by the order's own payable: the share is cut to it (`capped`), never carried elsewhere. */
export function nettable(share: Amount, payableOpenNet: Amount): { share: MoneyValue; capped: boolean } {
  const room = MoneyDecimal.max(D(payableOpenNet), 0);
  const s = D(share);
  return s.gt(room) ? { share: room, capped: true } : { share: s, capped: false };
}

/** The accrual of one order: share, then the cap; nothing when the result is 0. */
export function accrualOf(
  terms: OfferTerms,
  discount: Amount,
  accrued: Amount,
): { discount: string; share: string; capped: boolean } | null {
  const raw = shareOf(terms, discount);
  const cut = withinCap(raw, terms.capAmount, accrued);
  if (!cut.share.gt(0)) return null;
  return { discount: round2(D(discount)).toFixed(2), share: cut.share.toFixed(2), capped: cut.capped };
}

/** Whether the cap is reached after this accrual. */
export function capReached(capAmount: Amount, accrued: Amount): boolean {
  return D(accrued).gte(D(capAmount));
}

export interface CountingWindow {
  answeredAt: Date | null;
  validFrom: Date;
  validTo: Date;
  withdrawnAt: Date | null;
}

/** An order counts when placed in [max(answeredAt, validFrom), min(validTo, withdrawnAt ?? ∞)]. */
export function countsOrder(w: CountingWindow, placedAt: Date): boolean {
  if (!w.answeredAt) return false;
  const from = Math.max(w.answeredAt.getTime(), w.validFrom.getTime());
  const to = Math.min(w.validTo.getTime(), w.withdrawnAt?.getTime() ?? Number.POSITIVE_INFINITY);
  return placedAt.getTime() >= from && placedAt.getTime() <= to;
}

/** "฿20,000" / "฿150.50": Thai baht, thousands separators, decimals only when not whole. */
export function baht(v: Amount): string {
  const d = round2(D(v));
  const whole = d.isInteger();
  const [int, frac] = d.toFixed(2).split('.') as [string, string];
  return `฿${int.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${whole ? '' : `.${frac}`}`;
}

/** The terms in Thai, composed once by the API: "40 % ของส่วนลดดีล สูงสุด ฿20,000" / "฿150 ต่อออเดอร์ สูงสุด ฿20,000". */
export function termsText(terms: OfferTerms): string {
  const cap = `สูงสุด ${baht(terms.capAmount)}`;
  if (terms.mode === 'pct_of_discount') {
    const pct = D(terms.sharePct ?? 0);
    return `${pct.isInteger() ? pct.toFixed(0) : pct.toFixed(2)} % ของส่วนลดดีล ${cap}`;
  }
  return `${baht(terms.fixedAmount ?? 0)} ต่อออเดอร์ ${cap}`;
}

/** The partner's next actions: accept / decline only while proposed, before `respondBy`, with the permission. */
export function partnerNextActions(
  offer: { status: string; respondBy: Date },
  now: Date,
  canDecide: boolean,
): ('accept' | 'decline')[] {
  return offer.status === 'proposed' && now <= offer.respondBy && canDecide ? ['accept', 'decline'] : [];
}

export interface OfferInput {
  mode: string;
  sharePct: string | null;
  fixedAmount: string | null;
  capAmount: string;
  validFrom: Date;
  validTo: Date;
  respondBy: Date;
}

/** A `validation.failed` code for an offer the setting and the deal window refuse, or null. */
export function offerProblem(
  input: OfferInput,
  deal: { startsAt: Date; endsAt: Date | null },
  limits: { maxFixedPerOrder: string; maxCapAmount: string },
  now: Date,
): { path: string; code: string } | null {
  if (input.mode === 'pct_of_discount') {
    if (input.sharePct === null || input.fixedAmount !== null)
      return { path: 'sharePct', code: 'mode_value_mismatch' };
    const pct = D(input.sharePct);
    if (pct.lt(1) || pct.gt(100) || pct.decimalPlaces() > 2) return { path: 'sharePct', code: 'above_max' };
  } else if (input.mode === 'fixed_per_order') {
    if (input.fixedAmount === null || input.sharePct !== null)
      return { path: 'fixedAmount', code: 'mode_value_mismatch' };
    const f = D(input.fixedAmount);
    if (f.lt(1) || f.gt(limits.maxFixedPerOrder)) return { path: 'fixedAmount', code: 'above_max' };
  } else return { path: 'mode', code: 'mode_value_mismatch' };
  const cap = D(input.capAmount);
  if (cap.lt(1) || cap.gt(limits.maxCapAmount)) return { path: 'capAmount', code: 'above_max' };
  if (
    input.validTo <= input.validFrom ||
    input.validFrom < deal.startsAt ||
    (deal.endsAt !== null && input.validTo > deal.endsAt)
  )
    return { path: 'validFrom', code: 'out_of_deal_window' };
  if (input.respondBy > input.validTo || input.respondBy < new Date(now.getTime() - 60_000))
    return { path: 'respondBy', code: 'respond_by_after_end' };
  return null;
}
