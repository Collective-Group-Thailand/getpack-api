import { formatMoney, MoneyDecimal } from '@common/money/money';
import { type Tx } from '@database/prisma.service';
import { Prisma } from '@generated/prisma/client';

/**
 * Agent share-link performance (P2, D-495; API-CHANGES-P2.md `admin.promotions.report` `refAgents[]` and
 * `admin.promotions.agentPerformance`), from `promotion_ref_attributions`:
 * - `visitors` / `visits`: attribution rows (a customer or a device session) and their hits;
 * - `signups`: visitors whose account was created after their first visit;
 * - `customers` / `orderGroups` / `grossAmount`: paid order groups (not waiting for payment or approval, not cancelled)
 *   the attributed customers placed after their first visit and within `agents.rules.linkCookieDays`;
 * - `redemptions` / `discountAmount`: redemptions of the promotion itself on those groups.
 * Customers stay ids here; the DTOs carry codes and names only (no personal data).
 */
export interface AgentPerformanceRow {
  agentCode: string;
  promotionId: bigint | null;
  visitors: number;
  visits: number;
  signups: number;
  customers: number;
  orderGroups: number;
  grossAmount: string;
  discountAmount: string;
  redemptions: number;
}

export interface AgentPerformanceFilter {
  promotionIds: bigint[];
  from?: Date;
  to?: Date;
  agentCode?: string;
  /** One row per agent × promotion (true) or per agent over the promotions (false). */
  byPromotion: boolean;
  cookieDays: number;
}

/** `agents.rules.linkCookieDays` in force (30 when the setting is not readable). */
export async function linkCookieDays(db: Tx, at = new Date()): Promise<number> {
  const v = await db.settingVersion.findFirst({
    where: {
      setting: { key: 'agents.rules', scopeType: 'platform' },
      status: 'approved',
      effectiveFrom: { lte: at },
    },
    orderBy: [{ effectiveFrom: 'desc' }, { versionNo: 'desc' }],
    select: { value: true },
  });
  const days = (v?.value as { linkCookieDays?: unknown } | null)?.linkCookieDays;
  return typeof days === 'number' && days > 0 ? days : 30;
}

export async function agentPerformance(db: Tx, f: AgentPerformanceFilter): Promise<AgentPerformanceRow[]> {
  if (f.promotionIds.length === 0) return [];
  const pid = f.byPromotion ? Prisma.sql`a.promotion_id` : Prisma.sql`NULL::bigint`;
  const rows = await db.$queryRaw<
    {
      agent_code: string;
      pid: bigint | null;
      visitors: bigint;
      visits: bigint | null;
      signups: bigint;
      customers: bigint | null;
      groups: bigint | null;
      gross: string | null;
      redemptions: bigint | null;
      discount: string | null;
    }[]
  >`
    WITH att AS (
      SELECT a.id, a.agent_code, ${pid} AS pid, a.promotion_id, a.customer_user_id, a.first_seen_at, a.hits
        FROM promotion_ref_attributions a
       WHERE a.promotion_id IN (${Prisma.join(f.promotionIds)})
         ${f.agentCode ? Prisma.sql`AND a.agent_code = ${f.agentCode.toUpperCase()}` : Prisma.empty}
         ${f.from ? Prisma.sql`AND a.first_seen_at >= ${f.from}` : Prisma.empty}
         ${f.to ? Prisma.sql`AND a.first_seen_at < ${f.to}` : Prisma.empty}
    ),
    visits AS (
      SELECT att.agent_code, att.pid, count(*) AS visitors, sum(att.hits) AS visits,
             count(DISTINCT att.customer_user_id) FILTER (WHERE u.created_at > att.first_seen_at) AS signups
        FROM att LEFT JOIN users u ON u.id = att.customer_user_id
       GROUP BY 1, 2
    ),
    conv AS (
      SELECT DISTINCT att.agent_code, att.pid, att.promotion_id, att.customer_user_id, g.id AS group_id,
             g.gross_amount
        FROM att JOIN order_groups g ON g.customer_user_id = att.customer_user_id
       WHERE g.created_at >= att.first_seen_at
         AND g.created_at < att.first_seen_at + make_interval(days => ${f.cookieDays})
         AND g.status NOT IN ('waiting_payment', 'pending_company_approval', 'cancelled')
    ),
    groups AS (
      SELECT DISTINCT agent_code, pid, customer_user_id, group_id, gross_amount FROM conv
    ),
    sales AS (
      SELECT agent_code, pid, count(DISTINCT customer_user_id) AS customers, count(DISTINCT group_id) AS groups,
             sum(gross_amount)::text AS gross
        FROM groups GROUP BY 1, 2
    ),
    red AS (
      SELECT x.agent_code, x.pid, count(*) AS redemptions, sum(x.amount)::text AS discount
        FROM (SELECT DISTINCT conv.agent_code, conv.pid, r.id, r.amount
                FROM conv JOIN promotion_redemptions r
                  ON r.order_group_id = conv.group_id AND r.promotion_id = conv.promotion_id
                 AND r.status IN ('reserved', 'applied')) x
       GROUP BY 1, 2
    )
    SELECT v.agent_code, v.pid, v.visitors, v.visits, v.signups, s.customers, s.groups, s.gross,
           r.redemptions, r.discount
      FROM visits v
      LEFT JOIN sales s ON s.agent_code = v.agent_code AND s.pid IS NOT DISTINCT FROM v.pid
      LEFT JOIN red r ON r.agent_code = v.agent_code AND r.pid IS NOT DISTINCT FROM v.pid
     ORDER BY v.agent_code, v.pid`;
  return rows.map((r) => ({
    agentCode: r.agent_code,
    promotionId: r.pid,
    visitors: Number(r.visitors),
    visits: Number(r.visits ?? 0),
    signups: Number(r.signups),
    customers: Number(r.customers ?? 0),
    orderGroups: Number(r.groups ?? 0),
    grossAmount: formatMoney(new MoneyDecimal(r.gross ?? '0')),
    discountAmount: formatMoney(new MoneyDecimal(r.discount ?? '0')),
    redemptions: Number(r.redemptions ?? 0),
  }));
}
