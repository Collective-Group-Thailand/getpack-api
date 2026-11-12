# P4 — API build notes (factory co-funding, programme budget, company one-offs, surfaces, rollout)

Branch `feat/loyalty-p4-cofunding-controls` (getpack-api) · 2026-11-05 · not pushed, not merged.
Contract: `API-CHANGES-P4.md` (deviations at its top, dated 2026-11-05). Plan: `plans/P4-PLAN.md`.
Decisions: **D-506…D-511** (owner delegated). **No e2e (D-511)**: none written or run.

## What was built

| # | Commit | Item |
|---|---|---|
| 1 | `53a39020` | Migrations `20270101000010_loyalty_p4_enums` (share mode, offer / contribution status, reverse reason — `no_payable` added in #4 —, `payable_source.cofunding_refund`) and `20270101000011_loyalty_p4_cofunding_controls` (`cofunding_offers` with the capacity-deal-only and fixed-terms trigger and the live partial unique; `cofunding_contributions` with the transition guard and the live partial unique; `programme_budget_alerts` append-only, unique month × threshold × budget; statement-line / payable links and CHECKs; `points_ledger.company_id` / `company_tax_id`, the extended append-only guard and the two company-scoped partial unique indexes). DOWN in comments. Prisma schema to match. |
| 2 | `add6b181` | Settings `loyalty.programme_budget` (approval `programme_budget_override` via the new seed field `approvalPolicy`), `loyalty.surfaces`, `loyalty.rollout`, `promotions.cofunding` (`pending_cpa`); `setting-rules.ts`; `settings.dedicated_editor` for `loyalty.rollout` and an approval-policy override for dedicated editors; policies `programme_budget_override` (Finance Manager → C-Level) and `loyalty_rollout_advance` (Finance Manager); permissions `loyalty.programme.manage`, `factory_cofunding.read` / `.decide`; error codes and th / en texts; `SETTINGS-REVIEW.md` and `rbac.md` regenerated. |
| 3 | `7abd420e` | Account **4915**, posting rules **P20F** / **P20FR** (`pending CPA` in the descriptions, `decisionRefs: ['D-506']`), `cofunding_refund` payables paid as a balance (P17); `accounting-design.md` §5 note and §10 ⚖ item. |
| 4 | `229a5b6d` | `promotions/cofunding/` (offers, contributions, views, DTOs, controllers, job `promotions.cofunding_offers` :35); the goods-receipt netting inside `purchasing.service.ts`; statement line kind / totals and statement-of-account kind `cofunding`; `funding` on `admin.capacityDeals.list`, `admin.promotions.get` and the `capacity_deal_publish` payload. `ProgrammeBudgetService` (spend SQL, state, 60 s exhaustion cache, alerts job `loyalty.programme_budget` */15), the guards (publish guard `budget_exhausted`, `loyalty.budget_exhausted` on reward activation and campaign creation, capacity-deal approval deferred) and the campaign-type multipliers at 1.00 (`budgetCapped`) in `earnForOrder` and the checkout preview. `LoyaltySurfacesService` + `@LoyaltySurface` guard (deals, rewards, checklist), perks / campaigns gated, workers (`promotions.capacity_deals`, `promotions.quote_recovery`, tier perk grants, checkout `tier.free_shipping`), `store.loyalty.surfaces`, `publicConfig.loyaltySurfaces`. `LoyaltyRolloutService` (cohort, baseline earning, audit `loyalty.reward_skipped_rollout`) and `LoyaltyProgrammeAdminService` (budget override, rollout get / advance / rollback / cohort, gates, `loyalty.rollout_changed`). `CompanyClaimsService` (D-508 check, stamp, audit `loyalty.reward_skipped_company`), checklist `claimed_by_company`, staff ledger `companyClaim`. `admin.loyaltyAnalytics.funding`. |
| 5 | `f61cc358` | Notification rows (staff Marketing / Finance, factory owners; no customer row), inbox labels and links. |
| 6 | `ef3847f9` | Unit specs (below). |
| 7 | `8f445858` | UAT seed `prisma/seed/uat/uat-p4.ts` + `uat-p4-seed.spec.ts`. |
| 8 | `9eee3a52` | `contract/openapi.json` regenerated (1532 paths, 17 new operations), spectral clean; confidentiality spec P4 block. |
| 9 | (this commit) | Deviations at the top of `API-CHANGES-P4.md`, these notes, `PROGRESS.md` entry. |

Unit tests added: `cofunding.spec` (share, cap, reversal frees the cap, netting bounded by the payable, window, words,
next actions, offer problems), `cofunding-offers.spec` (capacity deals only, one live offer, window, surface off,
factory answer + permission + scope + respond-by, withdraw with If-Match, expire job, routing never imports
co-funding), `cofunding-contributions.spec` (accrue for the funding factory only, nothing before acceptance / for a
cancelled order / after withdrawal, cap + `cap_reached`, reverse on reassignment and cancel, refund payable + P20FR
facts, net bounded by the payable + P20F facts, `no_payable`, idempotent replays), `programme-budget.spec` (month,
override, state, thresholds, guards, deferral, alerts once per budget and re-armed), `company-one-off.spec`,
`loyalty-surfaces.spec`, `loyalty-rollout.spec` (stable monotone bucket, keys, allowlists, baseline, audit,
advance / rollback, dedicated editor, gates), `loyalty-analytics.spec` (funding split), `payables-views.spec`
(line kind, totals, account kind), `posting-rules.spec` (P20F / P20FR, 4915 roll-forward, refund through P17),
`seed-data.spec` (P4 settings and rules, policies), `capacity-deals.spec` (funding snapshot, no capacity figure),
`inbox-links.spec`, `storefront-factory-confidentiality.spec` (P4 block), `uat-p4-seed.spec`.

## Contract deviations

The 14 notes at the top of `API-CHANGES-P4.md`. Implementation choices behind them, and others the web can ignore:
- A share's discount is Σ (`amount − capped_amount`) of the order's discounts of the deal on the job's line (all of the
  order's deal discount when the job or the discount has no line). The offer row is locked (`FOR UPDATE`) while the cap
  is applied; `accrued_amount` is the cache of live shares (a reversal or a netting cut gives the room back).
- "Fully refunded" = the order's own succeeded refunds plus its gross share of group refunds cover its gross.
- The netting runs after the balance payable and before the statement: the payable's `open_net_amount` and
  `wht_base_hire` go down by the share (its `net_amount` stays the receipt's balance), the statement's net and gross
  include the negative line.
- Rollback withdraws an open advance on behalf of whoever rolls back (`ApprovalsService.withdrawInTx` option
  `onBehalf`), audited as that person.
- Out of the cohort the account also gets no early-pay bonus, no reorder-reminder campaign (`skipped`,
  `out_of_cohort`), no promotion bonus points and no perk grants; pending entries are still credited (D-510).
- The cohort key of order earning is the order's company; for other rewards the user's earliest active membership of
  a company that is not closed.
- Gates: redemption = points redeemed ÷ points earned of in-cohort accounts over 92 days; margin = Σ
  `orders.margin_amount` ÷ Σ (`net_amount − discount_amount`) of orders placed in 92 days, not cancelled, with a margin;
  both `unknown` below 10 customers / orders.
- New services take their P4 dependencies as `@Optional()` so earlier unit harnesses keep working; in the app they are
  always present (global loyalty and promotions modules; the loyalty module imports `SettingsAdminModule`).

## Gates

| Gate | Result |
|---|---|
| `prisma format` / `validate` | pass |
| Prisma clients (`scripts/prisma-clients.mjs`, Linux prisma helper) | pass (core 477 models, erp 116) |
| Typecheck (changed files + their import graph, temporary config, in 6 groups) | pass — full `tsc` skipped: out of heap here (as P1.5…P3) |
| ESLint (every changed file, temporary tsconfig) | pass |
| Prettier (every changed file) | pass |
| Unit tests (full suite, Node 24, 12 chunks) | pass — 257 suites |
| Contract build (no-check emit + `contract-build.js`) / spectral `contract:lint` | pass / pass — 1532 paths, 17 new operations, no warnings |
| Seed data (`seed-data.spec`, `uat-p4-seed.spec`, `SETTINGS-REVIEW` / `rbac` doc specs) | pass |
| e2e | **skipped — owner instruction (D-511)**; none written |
| Migrations on a database, drift check (`prisma migrate diff`) | skipped — no PostgreSQL / shadow database here |

## Commands for the Mac

```bash
pnpm prisma:generate
pnpm typecheck && pnpm lint
pnpm test                                  # unit
pnpm contract:build && pnpm contract:lint  # commit contract/openapi.json if it differs (no-check emit here)
pnpm exec prisma migrate diff --from-migrations prisma/migrations --to-schema prisma/schema --exit-code
pnpm db:migrate && pnpm db:seed && pnpm db:seed          # second run: nothing new (4915, P20F / P20FR, policies, settings)
UAT_SEED_CONFIRM=uat-only pnpm db:seed:uat && UAT_SEED_CONFIRM=uat-only pnpm db:seed:uat   # P4 layer idempotent
pnpm launch:settings && pnpm rbac:build    # SETTINGS-REVIEW.md and rbac.md should not change
```

Local development: `pnpm db:seed` starts `loyalty.rollout` at `internal` (no loyalty surface for anyone not
allowlisted). Run `pnpm db:seed:uat`, or roll the stage to `all` with `admin.loyaltyRollout.advance` (approval) to see
the surfaces locally.

## Open issues

- e2e debt (D-511): offer → accept → job accepted → GR netting → P20F; cancel after netting → refund payable → payout
  (P17) → P20FR; budget at 100 % refusing activation, deferring an approved capacity deal and capping multipliers;
  surfaces off answering `loyalty.feature_disabled`; rollout advance approval and rollback; company second member.
- ⚖ The co-funding treatment (contra discount, VAT 0, WHT base reduced) waits for the CPA (`pending_cpa`); the
  alternatives need new rule versions and, for a supplier discount, a factory credit note.
- The UAT netted share appends a line to an existing billing statement of factory B and lowers its totals; it is
  seeded only when `pnpm uat:populate` left a delivered job with a statement (otherwise only the accrued share).
- `contract/openapi.json` is a no-check emit; re-run `pnpm contract:build` on the Mac.
- Migration 11's triggers, CHECKs and partial unique indexes are not declared in Prisma (as P1…P3).
- The budget's points part uses the expected redemption rate in force now, not per credit time (API-CHANGES-P4
  note 11); revisit if the rate changes mid-year.
- ~~`admin.cofundingContributions.list` is `promotions.read` only~~ — resolved by D-512 (Integration below).

## Integration (2026-11-05)

- **D-512 — Finance reads the co-funding shares, read-only** (head of team). The shares are netted from factory
  payouts, so `admin.cofundingContributions.list` accepts `promotions.read` (Marketing, Finance Manager) **or**
  `payables.read` (Finance, Finance Manager) through the new `@CanAny` decorator (`src/common/auth/can.decorator.ts`;
  contract `x-required-permissions-any`). `PermissionGuard` requires every `@Can` permission and at least one `@CanAny`
  permission; a denial audits the any-of list as `missing`. `@CanAny` is for reads only. `admin.loyaltyAnalytics.funding`
  stays `loyalty.read`, which both finance roles hold (D-496). No role gains a permission; support (`cs`, `loyalty.read`
  only) still cannot list the shares. API-CHANGES-P4 note 2 rewritten; D-512 is the same row in both repos'
  `docs/decisions.md`.
- **Unit spec** `src/modules/iam/permission.guard.spec.ts` runs the real guard over the real role grants: finance,
  finance_manager and marketing open both reads, finance roles hold no promotion write and no `factory_cofunding.*`, `cs`
  is refused and audited, and an any-of list does not replace a `@Can` permission.
- **Contract** regenerated at b965da5e (no-check emit in one time-boxed chunk + `contract-build.js`, 1532 paths): the
  only differences from 9eee3a52 are the contributions list's `x-required-permissions-any` and the two descriptions.
  Spectral `contract:lint` PASS (no warnings); `dist/` removed.
- **Web adoption.** getpack-web pinned this branch's `contract/openapi.json` (b965da5e) and moved every P4 call to the
  generated client, followed the 14 deviations and took the P4 permissions from this `docs/rbac.md` with `gen:rbac`
  (WEB-P4-NOTES §7). No P4 contract request remains open.
- **Gates here** (Linux VM, Node 24): targeted `tsc` (decorator, guard, spec, both controllers and their import graph;
  temporary config, removed) PASS; ESLint PASS; Prettier PASS; unit `permission.guard.spec`, `roles.catalog.spec`,
  `rbac-doc.spec`, `customer-file-access.spec`, `cofunding*.spec` (3), `loyalty-analytics.spec`,
  `storefront-factory-confidentiality.spec`, `controller-docs`, `openapi-decorators`, `release-hygiene`, `launch-docs`
  PASS. `spectral-ruleset.spec` did not finish inside the 175 s call limit (the lint itself passed). e2e: none (D-511).

