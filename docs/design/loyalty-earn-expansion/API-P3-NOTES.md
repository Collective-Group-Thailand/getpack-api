# P3 — API build notes (catalogue, tiers, campaigns, capacity deals)

Branch `feat/loyalty-p3-catalogue-tiers` (getpack-api) · 2026-11-05 · not pushed, not merged.
Contract: `API-CHANGES-P3.md` (deviations at its top, dated 2026-11-05). Plan: `plans/P3-PLAN.md`.
Decisions: D-478, D-479, D-485, D-497…D-503 and **D-504** (owner, added during the build). **No e2e (D-503).**

## What was built

| # | Commit | Item |
|---|---|---|
| 1 | `1e20869e` | Migrations `20270101000007_loyalty_p3_enums` (Platinum, `admin_rule` / `anniversary`, `discount_source.points_reward`, reward / credit-origin / uplift-mode / promotion-origin enums; guarded `DO $$ … duplicate_object`) and `20270101000008_loyalty_p3_catalogue_tiers` (`reward_catalog_items`, `reward_redemptions` with an append-only trigger and the catalogue ⇔ ledger-entry check, `tier_perk_grants` unique user × tier × quarter × perk, `capacity_deal_drafts` unique type × week; columns on `loyalty_campaigns`, `company_credit_limits`, `company_credit_limit_versions`, `promotions` (existing `system_key` rows → `system`), `orders` (priority production + reason check); one catalogue redeem / reversal per redemption in the ledger). Commented DOWN in both. Prisma schema to match; both clients regenerate. |
| 2 | `abb3230a` | Settings: `loyalty.tiers` + Platinum (C11 amendment while absent), `loyalty.tier_perks`, `loyalty.rewards`, `loyalty.order_multipliers` + anniversary / earlyPay / campaigns (amendment per missing key), `promotions.free_rush`, `promotions.capacity_deal`, `b2b.credit_tier_uplift` (disabled). `setting-keys.ts`, `SETTINGS-REVIEW.md`. |
| 3 | `0372facc` | Benefit schema v2 (schemas, `version_required`, `unknown_addon`), engine (`free_sample` on sample orders, `free_addon` delta, `free_rush` / `revision_round` perks, capped free shipping), summaries, deal words, `PromotionDto` `benefitSchemaVersion` / `origin` / `capacityDeal`, `?origin=`; checkout: reward coupons → `points_reward` + the 20 % cap with points (`points_cap`), free rush → shorter promise + `priority_production`, revision rounds → design request `freeRounds`, reward coupons → `used`. |
| 4 | `5a099782` | **D-504 margin guard** (owner): cost basis extension (order 60) uses a reorder's actual job cost; stack guard (order 320) refuses the first discount that takes the order below the floor (`promotions.margin_floor`); approved memo / CS / company / sample-credit discounts held to a non-negative margin. P3 error codes with th / en texts. |
| 5 | `c994ce15` | Reward catalogue: `RewardsService` (list, redeem, listMine, cancel, issueCoupon, expire, remind), store + admin controllers, jobs `rewards.expire` (hourly) / `rewards.remind_expiring` (10:00), realtime `reward.redeemed`; posting P11 (catalogue), P09 v2 (`points_reward` → 4930, seed amendment), new **P12C**; ledger `reward` block. |
| 6 | `b78b63d0` | Campaigns: best single admin-rule campaign + anniversary ×2 in `earnForOrder`, early pay ×1.2 at credit (as an `earn_bonus` `early_pay`), ×3.00 over every factor; `admin.loyaltyCampaigns.create/get/update/cancel`; store campaigns with the virtual anniversary item; preview `campaign` / `anniversary` / `earlyPay` / `earlyPayBonus`. |
| 7 | `defd4d8e` | Platinum + `tier_perk_grants` + perk coupons inside `recalculateTiers` (per-customer transaction, ON CONFLICT DO NOTHING); `loyalty.perk_granted` + realtime; `tier.free_shipping` system promotion; Platinum slot on `order.placed`; CS inbox `prioritySupport`; `store.loyalty.get` / `admin.loyalty.get` perks, next-tier perks, active multipliers, anniversary month, reward coupons. |
| 8 | `310f991f` | Credit uplift: `CreditUpliftService`, job `b2b.credit_tier_uplift` (03:10), `admin.companyCredit.setUpliftMode`, `admin.creditUplifts.list`, `company.credit_limit_uplifted` + `credit_limit.tier_uplift`, uplift block and version origin on `admin.companyCredit.get`. |
| 9 | `e5be60fa` | Capacity deals: `CapacityOutlookProvider` (`CapacityBookingsOutlook`, `DisabledCapacityOutlook`), worker `promotions.capacity_deals` (07:20), policy `capacity_deal_publish`, `request_publish` action, publish guard `approval_required`, approval outcome → active / ended, `admin.capacityDeals.list`. |
| 10 | `423e6d6b` | `/deals` points tab: reward cards (`kind: reward`), `counts.points`. |
| 11 | `055120fa` | Notification rows `reward.redeemed`, `reward.coupon_expiring`, `loyalty.perk_granted`, `loyalty.tier_changed` (Platinum), `credit_limit.tier_uplift` (Finance), `capacity_deal.drafted` (Marketing); inbox labels and links. |
| 12 | `5ea8927f` | `contract/openapi.json` regenerated (1515 paths, 18 new operations), spectral clean; confidentiality spec over every new store response and the new copy. |
| 13 | `fd3af737`, `a29e6dc5` | UAT seed `prisma/seed/uat/uat-p3.ts` (8 items, Platinum customer with this quarter's perk, company with a ฿200,000 base + uplift enabled on UAT, admin campaign ×1.5 corrugated, capacity deal draft with its request); `SETTINGS-REVIEW.md` lists the new policy. |

Unit tests added: `promotion-schemas.spec`, engine v2 cases, `addon-config.spec`, `benefit-summary` v2, `margin-guard.spec`,
`rewards.spec` (blocked reasons, 1 per 3 months, min order / `cap_floor`, FIFO lots, reversal to the same lots, expired
lots not revived, refusals, idempotent replay, expiry, no cash path), `posting-rules` (P11 catalogue, P11R, P09
`points_reward`, P12C, the 4930 roll-forward), `points-math` P3 (best-of campaign, anniversary, early pay, the cap),
`loyalty-campaigns.spec`, `tier-perks.spec` (Platinum, grant once, upgrade, next quarter, downgrade keeps coupons),
`credit-uplift.spec` (×1.5 / ×2, cap 1,000,000, base ≥ cap, frozen / off / disabled, downgrade, the above-cap path),
`capacity-deals.spec` (threshold, aggregation, idempotency, disabled provider, draft + hidden, publish refused, requester),
`deals.spec` points tab, `inbox-links` P3, `seed-data` P3, `uat-p3-seed.spec` (second run adds nothing).

## Contract deviations

The 11 notes at the top of `API-CHANGES-P3.md`. Implementation choices behind them, and others the web can ignore:
- `free_rush` feasibility: working days between `CapacityService.nextAvailable`'s first day and the standard promise,
  less one production day, at most 5; orders without a producer or promise get 0 (`rush_unavailable`).
- `free_addon`: the finish is found by its catalogue code or kind among the finish ids of the quote input; the delta is
  the line net less the quote engine's product amount for the same quantity without it (VAT removed) — the engine's
  best option, which may differ from the producer chosen; an unpriceable configuration gives no addon.
- Revision rounds: the perk's order index is mapped to the placed order's public id in the redemption snapshot; the
  design service adds those rounds to `design.free_revision_rounds`.
- A capacity deal's lead-time line appears only when some producer of the type can start a one-unit job at least
  `leadTimeDaysSaved` days before the week ends.
- An admin campaign cancelled before an order completes does not count for it (as P2: cancelled campaigns never do).
- A reward item whose value or constraints change gets a new backing promotion `reward.<code>.v<n>`; issued coupons
  keep the old one.
- Tier-perk coupons use the catalogue item of the same code (`free_shipping`, `free_rush`); without one the perk is
  skipped and logged.

## Gates

| Gate | Result |
|---|---|
| `prisma validate` / `format` | pass |
| Prisma clients (`scripts/prisma-clients.mjs`, Linux prisma helper) | pass (core 474 models, erp 116) |
| Typecheck (changed files + their import graph, temporary config per commit) | pass — full `tsc` skipped: out of heap here (as P1.5 / P2) |
| ESLint (every changed file, temporary tsconfig) | pass |
| Prettier (every changed file) | pass |
| Unit tests (full suite, Node 24, 10 chunks) | pass — 249 suites |
| Contract build (no-check emit + `contract-build.js`) / spectral `contract:lint` | pass / pass — 1515 paths, no warnings |
| e2e | **skipped — owner instruction (D-503)**; none written |
| Migrations on a database, drift check (`prisma migrate diff`) | skipped — no PostgreSQL / shadow database here |

## Commands for the Mac

```bash
pnpm prisma:generate
pnpm typecheck && pnpm lint
pnpm test                                  # unit
pnpm contract:build && pnpm contract:lint  # commit contract/openapi.json if it differs (no-check emit here)
pnpm exec prisma migrate diff --from-migrations prisma/migrations --to-schema prisma/schema --exit-code
pnpm db:migrate && pnpm db:seed && pnpm db:seed          # second run: nothing new (P12C, P09 v2, tier.free_shipping, policy)
UAT_SEED_CONFIRM=uat-only pnpm db:seed:uat && UAT_SEED_CONFIRM=uat-only pnpm db:seed:uat   # P3 layer idempotent
pnpm launch:settings                       # SETTINGS-REVIEW.md should not change
```

## Open issues

- e2e debt (D-503): redeem → coupon at checkout → P09; cancel → P11R; expiry → P12C; perk grant on the nightly run;
  uplift run on UAT; capacity draft → request → approve → publish; points tab; margin-guard refusal.
- ~~A reward coupon is marked `used` when the order is placed; cancelling that order does not give the coupon back.~~
  Resolved at integration by D-505 (below).
- The uplift reads the company's completed orders; the UAT company has none, so the nightly run keeps it at its base
  until orders exist (the rehearsal shows the mode switch and the list; seed orders to see an uplift).
- The quarterly perks need catalogue items `free_shipping` and `free_rush` in production (seeded on UAT only).
- `contract/openapi.json` is a no-check emit; re-run `pnpm contract:build` on the Mac.
- Migration 08's CHECKs, the partial unique on active `sort_order`, the ledger expression index and the trigger are not
  declared in Prisma (as P1 / P1.5 / P2).
- ~~D-504 is recorded in this repo's `docs/decisions.md`; copy the same row to getpack-web's.~~ Done at integration.

## Integration (2026-11-05)

- **`store.rewards.preview`** (`GET /v1/store/rewards/{itemId}/preview`, customer): `{ costPoints, balanceAfter,
  eligible, reason }` from the same rules as `redeem` (`customerContext` + `blocked`), writing nothing; the pure
  `rewardPreviewOf` in `rewards.ts`. getpack-web's confirm sheet asked for the balance after a redeem
  (WEB-P3-NOTES §3.3) so that it no longer subtracts the cost from the balance: it now shows this `balanceAfter`.
- **`cancelWindowDays`** on every `RewardItemDto` of `store.rewards.list` (`loyalty.rewards`, read once per list;
  WEB-P3-NOTES §3.2). API-CHANGES-P3 note 12 records both additions.
- **D-505 — a reward coupon comes back when its order is cancelled before production** (owner). Consumer
  `rewards.coupon_return` on `order.cancelled`: for each `used` redemption of the order (by `used_order_id` or by the
  coupon on its discounts) that no live order of the group still carries — unexpired: `issued` again, same
  `expires_at`, `used_at` / `used_order_id` cleared, the coupon code `active` with `used_count` 0, event
  `reward.coupon_returned`; past its end (`couponReturnOf`): a catalogue redemption is reversed — `redeem_reversal` to
  the unexpired lots (P11R), any lapsed share P12C, `cancelled` with reason `order_cancelled`,
  `reward.redemption_cancelled` — and a tier perk (or a redemption whose every lot expired) becomes `expired` with
  `reward.coupon_expired` (P12C at its value; 0 for a perk). An order whose production started is left alone.
  `promotions.reverse` (same event) still releases the budget, the usage counters and the coupon's `used_count`; both
  orders of the two consumers leave the same coupon state. `cancel` and the return share `writeReversal`. Migration
  `20270101000009_loyalty_p3_coupon_return` replaces `reward_redemptions_guard` so `used` may move to `issued`,
  `cancelled` or `expired` (nothing else changes; DOWN in the file). D-505 is the same row in both repos'
  `docs/decisions.md`.
- **Fixed on the way:** the P3 capacity-deal walker in `storefront-factory-confidentiality.spec.ts` did not
  type-check (a type predicate over `Object.values` of a mixed record); it filters `unknown[]` now.
- **Web adoption.** getpack-web pinned this branch's `contract/openapi.json` (2f0248f9) and moved every P3 call to the
  generated client (WEB-P3-NOTES §7). No P3 contract request remains open.
- **Gates here** (Linux VM, Node 24): targeted `tsc` (rewards controller / service / spec, the confidentiality spec and
  their import graph; temporary config, removed) PASS; ESLint (temporary tsconfig) PASS; Prettier PASS; unit
  `rewards.spec.ts` (7 new tests: preview ×2, cancel window, return / reverse / keep, the outcome rule),
  `storefront-factory-confidentiality.spec.ts`, `tier-perks.spec.ts`, `uat-p3-seed.spec.ts`, `subscriber-registry.spec.ts`,
  `spectral-ruleset.spec.ts`, `status-words`, `terminology`, `storefront-truthfulness`, partner identity / price
  protection, `dieline-vendor` — PASS. Contract: no-check emit in two time-boxed chunks + `contract-build.js` (1516
  paths) and spectral `contract:lint` PASS (no warnings); `dist/` removed. e2e: none (D-503). Migration 09 on a
  database: SKIPPED (no PostgreSQL) — `pnpm db:migrate` on the Mac.

