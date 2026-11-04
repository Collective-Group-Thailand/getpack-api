import { MoneyDecimal, type MoneyValue } from '@common/money/money';
import { type Tx } from '@database/prisma.service';
import { type CapacityService } from '@modules/partners/capacity/capacity.service';

/**
 * D-502 capacity outlook per product type. The provider sums every factory's D-101 weekly capacity (version or
 * override) and live bookings for one product type and returns the free share; no factory id, name or count ever leaves
 * it. `null` when no capacity is configured for the product type.
 */
export interface WeekOutlook {
  capacity: string;
  booked: string;
  freePct: string;
}

export interface CapacityOutlookProvider {
  readonly name: string;
  weekOutlook(db: Tx, productTypeId: bigint, weekStart: string): Promise<WeekOutlook | null>;
}

/** Free share in percent, 2 decimals, rounded down (never overstates what is free). */
export function freePctOf(capacity: MoneyValue, booked: MoneyValue): string {
  if (capacity.lte(0)) return '0.00';
  const free = MoneyDecimal.max(capacity.sub(booked), new MoneyDecimal(0));
  return free.div(capacity).mul(100).toDecimalPlaces(2, MoneyDecimal.ROUND_DOWN).toFixed(2);
}

/** Default provider: D-101 weekly capacity − `capacity_bookings`, summed over factories, per product type. */
export class CapacityBookingsOutlook implements CapacityOutlookProvider {
  readonly name = 'capacity_bookings';

  constructor(private readonly capacity: CapacityService) {}

  async weekOutlook(db: Tx, productTypeId: bigint, weekStart: string): Promise<WeekOutlook | null> {
    const factories = await db.factoryCapacity.findMany({
      where: { productTypeId, factory: { status: 'active' } },
      select: { factoryId: true },
    });
    let capacity = new MoneyDecimal(0);
    let booked = new MoneyDecimal(0);
    let configured = false;
    for (const { factoryId } of factories) {
      const [week] = await this.capacity.weeks(factoryId, productTypeId, weekStart, 1, db);
      if (!week) continue;
      configured = true;
      capacity = capacity.add(week.capacity.toString());
      booked = booked.add(week.booked.toString());
    }
    if (!configured) return null;
    return { capacity: capacity.toFixed(3), booked: booked.toFixed(3), freePct: freePctOf(capacity, booked) };
  }
}

/** `promotions.capacity_deal.enabled = false`: no outlook at all. */
export class DisabledCapacityOutlook implements CapacityOutlookProvider {
  readonly name = 'disabled';

  weekOutlook(): Promise<WeekOutlook | null> {
    return Promise.resolve(null);
  }
}

export interface CapacityDealSetting {
  enabled: boolean;
  minFreePct: number;
  discountPct: number;
  leadTimeDaysSaved: number;
  horizonWeeks: number;
  minWeeklyCapacityUnits: number;
  validityDays: number;
}

/** D-502: whether a week's outlook warrants a draft. */
export function qualifies(o: WeekOutlook | null, s: CapacityDealSetting): boolean {
  if (!o) return false;
  if (new MoneyDecimal(o.capacity).lt(s.minWeeklyCapacityUnits)) return false;
  return new MoneyDecimal(o.freePct).gte(s.minFreePct);
}

/** The draft's customer copy: product type and discount; the lead-time line only when the calendar allows it. */
export function capacityDealDisplay(
  typeName: { th: string; en: string },
  s: CapacityDealSetting,
  leadTimeAllowed: boolean,
) {
  return {
    headline: {
      th: `สั่ง${typeName.th}สัปดาห์นี้ ลด ${s.discountPct}%`,
      en: `Order ${typeName.en} this week: ${s.discountPct}% off`,
    },
    subline:
      leadTimeAllowed && s.leadTimeDaysSaved > 0
        ? {
            th: `คิวผลิตว่าง รับงานเร็วขึ้นสูงสุด ${s.leadTimeDaysSaved} วัน`,
            en: `Open production slots: up to ${s.leadTimeDaysSaved} days sooner`,
          }
        : null,
    terms: {
      th: `ส่วนลด ${s.discountPct}% สำหรับ${typeName.th}ที่สั่งภายในสัปดาห์นี้ ราคารวม VAT แล้ว`,
      en: `${s.discountPct}% off ${typeName.en} ordered this week; prices include VAT`,
    },
    badge: null,
    featured: false,
  };
}
