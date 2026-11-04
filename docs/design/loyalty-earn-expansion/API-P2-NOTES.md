# P2 — API build notes (engagement, lifecycle, segments, analytics)

Branch `feat/loyalty-p2-lifecycle` (getpack-api) · 2026-11-04 · not pushed, not merged.
Contract: `API-CHANGES-P2.md` (deviations listed at its top, dated 2026-11-04). Plan: `plans/P2-PLAN.md`.
Decisions: D-480, D-482, D-487, D-488…D-495.

## What was built

| # | Commit | Item |
|---|---|---|
| 1 | `cb1c2a20` | Migrations `20270101000005_loyalty_p2_entry_types` (5 `earn_*` values) and `20270101000006_loyalty_p2_lifecycle` (campaign, reminder, survey and showcase enums; `customer_profiles.data_confirmed_at`; tables `reorder_reminders`, `loyalty_campaigns`, `survey_templates`, `survey_instances`, `survey_responses`, `order_review_photos`, `showcase_consents`; one-off index widened to first sample + showcase; unique review-photo, survey-instance, first-order and win-back-cycle indexes; `ix_points_ledger__earn_available`; immutable published templates, append-only responses, ≤ 4 photos, scope check, schema-version checks; commented DOWN). Prisma schema to match, both clients regenerated. |
| 2 | `5ec5189d` | Settings: `loyalty.activity_rewards` P2 keys (review 10.00 → 25.00 only while the P2 keys are missing), `loyalty.data_refresh`, `loyalty.order_multipliers` (1.20 for `scb_qr`, `scb_qr_cross_bank`, `bank_transfer_slip`; `maxCombined` 3.00), `loyalty.lifecycle_bonuses`, `loyalty.reorder_reminder`, `surveys.rules`, `loyalty.analytics`. `SETTINGS-REVIEW.md` regenerated. |
| 3 | `9d061c56` | D-488 liability fix: `points-liability.ts` counts every earning (activity rewards included) at `coalesce(available_at, created_at)`; operations report uses it; rewards write `available_at`. |
| 4 | `7856beb6` | §2.2 earn types: review photos (`store.reviews.addPhotos`, `photoFileIds` on submit, scrubbed files only), first paid sample (`sample.delivered`), data refresh (`store.loyalty.getDataRefresh` / `confirmDataRefresh`), showcase consent (`store.loyalty.getShowcaseConsent` / `updateShowcaseConsent`, policy `showcase_consent_review`, `admin.showcaseConsents.list`); tasks `data_refresh`, `showcase_consent`, `first_sample` with `nextDueAt`; D-476 cap and D-477 hold on every new type. |
| 5 | `3dca703b` | Surveys module: `store.surveys.next/get/markSeen/dismiss/submit`, `admin.surveys.listTemplates/createTemplate/getTemplate/updateTemplate/templateAction/results`; job `surveys.open_due` (08:00); `survey.available` realtime. |
| 6 | `81a21fd2` | Order multipliers: tier × payment × reorder campaign × best promotion, capped at ×3.00 (`meta.multipliers`); promotion bonus points (pending `earn_bonus` `promotion`); preview `multipliers`, `paymentBonus`, `toEarnWithPaymentBonus`; ledger `bonusReason`, `multipliers`; summary `bonusLots`, `activeCampaigns`. |
| 7 | `b90a20c4` | Lifecycle: first-order bonus (+120 pending with the order), win-back lot (+40, expires end of day +30, once per 180 days, marketing consent required), reorder prediction + reminder + ×1.5 campaign for 14 days (`store.loyalty.campaigns`, `admin.loyaltyCampaigns.list`, reorder suggestions `predictedStockOutOn` + `bonus`); jobs `loyalty.reorder_reminders` 09:40, `loyalty.campaigns_end` hourly, `loyalty.winback` 10:30, `loyalty.data_refresh_remind` 11:00. **D-288**: the reorders cron moves to 09:50 and skips a cycle P2 already reminded. |
| 8 | `84cce1aa` | Conditions v2 (audience, `cartProductTypeCountGte`, bundle pairing), engine reasons `audience` / `product_type_count`, display v2 (`listing`, `bundle`), publish guard `bundle_items` / `bundle_unpriceable` / `audience_words`, real "สำหรับคุณ" tab with `forYou` / `forYouReason`, `matching_only` filtering, `store.promotions.addBundle`, `admin.promotions.estimateAudience`. |
| 9 | `115cba99` | Agent share-link performance: `refAgents[]` signups / customers / order groups / gross / discount / redemptions; `admin.promotions.agentPerformance`; export resource `promotion_agent_performance`. |
| 10 | `4c85ec14` | `admin.loyaltyAnalytics.get` (liability at the D-480 rate reconciled to 2330, movement, breakage, earn vs redeem, retention, k-anonymity) and the P&L `pointsLiability` memo (outside `lines` / `totals`). |
| 11 | `80daad1b` | Notification rows `reorder.reminder`, `loyalty.winback_bonus`, `survey.available`, `loyalty.data_refresh_due`, `showcase_consent.decided`, `showcase_consent.submitted` (Marketing); customer copy says "แต้ม". |
| 12 | `a8b5ba56` | `contract/openapi.json` regenerated (1501 paths), spectral clean; confidentiality spec covers every P2 store surface; posting-rules spec pins P2 earnings to P10; accounting note (§5). **Posting rules:** no new money movement — every new `earn_*` and `earn_bonus` posts through P10 (2330 at the D-480 rate), so no rule version was added. |
| 13 | `ce59daea`, `5d287375` | e2e specs (written, not run here): `loyalty-p2`, `surveys`, `reorder-reminder`, `winback`, `loyalty-analytics` (with the P&L memo); `deals` gains matching_only / for-you / estimate / add-bundle; P1 `loyalty` review reward 4 → 10 points. Helper `test/support/loyalty-e2e.ts`. |
| 14 | `9519c807` | UAT seed `prisma/seed/uat/uat-p2.ts` (idempotent): 2 published templates (4 questions each), hidden bundle deal (corrugated + label), hidden `matching_only` Silver/Gold deal, a customer with an active campaign, one with a win-back lot, one pending showcase consent. Unit `uat-p2-seed.spec.ts`. |
| 15 | `691f1f37` | Lint + prettier over every P2 file; `loyalty.analytics` owner `finance_manager`; staff showcase text without a policy key. |

Unit tests added: activity rewards (every P2 type, DEC-4 cap with the new types and capped bonus reasons, holds),
points math (payment, campaign and promotion multipliers, ×3.00 cap, rounding), reorder prediction, win-back (once per 180 days),
surveys, audience, bundle, deals, promotion display, loyalty analytics, liability, operations reports.

## Contract deviations

The 11 items at the top of `API-CHANGES-P2.md`: synchronous data-refresh and survey rewards; no payment bonus in
`toEarn` (offered separately); bundle required by the publish guard, not on save; addBundle quotations then one cart
transaction; survey `order_id` and quarterly opening; showcase re-grant withdraws the approved consent; win-back
cycle = last order; one promotion bonus per order × promotion; audience estimate rounded to tens, company facts =
customer; reused schema names (`EntryMultipliersDto`, `B2bCompanyDto`, `TemplateVersionStatus`); `loyalty.analytics`
owned by `finance_manager`. Also: `shape.ts` named in the plan does not exist (rules live in `promotion-schemas.ts`);
an `earn_bonus` with no `meta.reason` is not cap-counted.

## Gates

| Gate | Result |
|---|---|
| `prisma validate` / `format` | pass |
| Prisma clients (`scripts/prisma-clients.mjs`) | pass (core 470 models) |
| Typecheck (changed files, temporary config) | pass — surface modules and e2e specs skipped: they load the whole program and tsc runs out of memory here (3.9 GB) |
| ESLint (all P2 files) | pass |
| Prettier (all P2 files) | pass |
| Unit tests (full suite, 8 chunks) | pass — 240 suites, 1808 tests |
| Contract build + spectral (`contract:lint`) | pass — no-check emit (as P1.5), 1501 paths, no warnings |
| e2e | skipped — no PostgreSQL / Redis here |
| Migration drift (`prisma migrate diff`) | skipped — needs a shadow database |

## Commands for the Mac

```bash
pnpm install --frozen-lockfile        # only if the lockfile changed (it did not)
pnpm prisma:generate
pnpm typecheck && pnpm lint
pnpm test                              # unit
pnpm contract:build && pnpm contract:lint   # commit contract/openapi.json if it differs
pnpm db:migrate && pnpm db:seed && pnpm db:seed:uat
pnpm test:int
pnpm test:e2e -- loyalty-p2 surveys reorder-reminder winback deals loyalty-analytics loyalty
pnpm launch:settings                   # SETTINGS-REVIEW.md should not change
```

## Open issues

- e2e were written against the code but never run; expect small fixes (fixtures such as delivered dates and the
  sample delivery event).
- The finance roles hold no `loyalty.read`, so Finance cannot open `admin.loyaltyAnalytics.get` (Admin, C-level, CS
  and CS Lead can). Granting it is an RBAC decision for the owner.
- UAT bundle presets have empty configurations: Marketing completes them before publishing (`bundle_unpriceable`).
- `contract/openapi.json` comes from a no-check emit; re-run `pnpm contract:build` on the Mac.
- The expression indexes and CHECKs of migration 06 are not declared in Prisma (as in P1 / P1.5).

## Integration (2026-11-04)

- **D-496 — Finance reads loyalty analytics; read-only** (owner-delegated). The open issue above was wrong: `finance`
  and `finance_manager` already held `loyalty.read` (since the IAM catalogue of 2026-09-27) and no loyalty write. The
  RBAC model gates by resource and `analytics.*` is the B6.1 sales-analytics domain, so no narrower permission was
  added: `loyalty.read` now says it includes the loyalty analytics (D-496 in its `decisionRefs`), `docs/rbac.md` was
  updated by hand to the renderer's exact output (`rbac:build` needs `build:fast` — `rbac-doc.spec.ts` compares the
  committed file with `renderRbacDoc()` and passes), `roles.catalog.spec.ts` pins "loyalty.read and nothing else" for
  both finance roles, and the analytics e2e signs in as the Finance Manager (analytics + campaigns 200). The contract
  is unchanged (`x-required-permissions` stays `loyalty.read`; permission descriptions are not in it), so no
  regeneration or `contract:lint` was needed. D-496 is the same row in both repos' `docs/decisions.md`.
- **Web adoption.** getpack-web pinned this branch's `contract/openapi.json` (09338241) and moved every P2 call to the
  generated client; WEB-P2-NOTES §7 lists what it followed. Two web asks stay open as contract requests for the API:
  `store.reviews.reward-preview` (review / photo reward before a review exists) and `store.orders.reviewable` (an
  `order.review` next action or `reviewable` flag). Survey template code uniqueness is already served
  (`validation.failed`, `code` · `taken`).
- **Gates here** (Linux VM): targeted `tsc` (IAM catalogue + spec; the e2e spec against a stub of
  `test/support/commerce-e2e.ts`, as P1.5) PASS; ESLint (temporary tsconfig limited to the files — the project service
  runs out of memory here) PASS; Prettier PASS; unit `src/modules/iam` + `seed-data.spec.ts` (7 suites, 38 tests,
  Node 24) PASS. e2e not run (no PostgreSQL / Redis): `pnpm test:e2e -- loyalty-analytics` on the Mac.
