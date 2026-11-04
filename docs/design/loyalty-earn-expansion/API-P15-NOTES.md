# P1.5 — API build notes (deals surface)

Branch `feat/loyalty-p15-deals-surface` (getpack-api) · 2026-11-04 · not pushed, not merged.
Contract: `API-CHANGES-P15.md` (deviations listed at its top, dated 2026-11-04). Decisions: D-481, D-484, D-486,
D-053, D-452, D-220, D-051; implementation choices recorded as **D-487**.

## What was built

| # | Item | Where |
|---|---|---|
| 1 | Migration `20270101000004_promotions_deals_surface` (hand-written guards, commented DOWN): `promotion_visibility` enum (default `hidden`), `promotions.display` jsonb + `display_schema_version`, `slug` (partial unique among non-hidden), `hero_image_file_id`, `system_key`; `coupon_codes.expires_at`; `promotion_ref_attributions` (agent × deal × visitor, expression unique index, hashed device session); `promotion_daily_stats` (views); `quote_recovery_states` (sends 0–2 in order, coupon only with the 2nd, stop reason). Prisma schema to match. Setting `promotions.quote_recovery` `{day1:3, day2:6, coupon:'free_shipping', couponValidityDays:7, enabled:false}` (Marketing, D-484/D-051); the UAT seed adds one effective-dated version with `enabled: true`. `SETTINGS-REVIEW.md` regenerated. | `prisma/…`, `prisma/seed/data/settings.ts`, `prisma/seed/uat/uat-deals.ts` |
| 2 | Store: `store.promotions.listPublic` (tabs, `productTypeCode`, `?ref`, Redis 60 s + `Cache-Control: public, max-age=60` for visitors, `myStatus` when signed in), `store.promotions.getPublic` (by slug, public or unlisted, FAQ, counts a view), `store.promotions.save`, `store.cart.applicableCodes` (each held code priced by `CheckoutService.price(…, { probeCouponCodeIds })` — the same candidates, `couponReason`, usage limits, engine and margin guard as manual entry), `store.quotes.ladder` (quotation options only, promo hint). DTOs with examples. | `src/modules/promotions/deals*.ts`, `src/modules/quotes/quote-ladder*.ts`, `checkout.service.ts`, `promotion-checkout.extension.ts` |
| 3 | Admin: `admin.promotions.update` accepts `visibility` + `display`; publish guard (`promotion-display.ts`: active, slug, th headline + terms, blocked words, system promotions stay hidden) also on activate; config audit row + `promotion.visibility_changed` on every visibility change; `promotions.slug_taken`; `admin.promotions.setHeroImage` (files pipeline, served by `/v1/store/catalog/images/{id}` only while the deal is visible and active); `PromotionDto` deals fields; `usage.views/saves`; report `uses/views/saves/refAgents`. | `promotions-admin.service.ts`, `promotions.controller.ts`, `promotions.dto.ts`, `store-media.service.ts` |
| 4 | `QuoteRecoveryService` under `@ScheduledJob promotions.quote_recovery` (cron `0 10 * * *` Bangkok); pure `recoveryStep`; system promotion `quote_recovery.free_shipping` (reference seed, hidden); matrix rows `quotation.recovery_1/2` (marketing, e-mail + LINE); inbox label `quotation`, store link `/account/quotes`. | `quote-recovery*.ts`, `notification-matrix.ts`, `reference-seed.ts` |
| 5 | UAT seed: 6 hidden, active deals in the Stitch copy (BOX10, SHIP5K, LABEL8, WELCOME300, points ×2, pouch tiers), "UAT · " names, idempotent by slug and code. | `prisma/seed/uat/uat-deals.ts` |
| 6 | Tests: `test/e2e/deals.e2e-spec.ts` (7 cases), `test/e2e/quote-recovery.e2e-spec.ts` (6 cases), unit `promotion-display.spec.ts`, `deals.spec.ts`, `quote-recovery.spec.ts`, `quote-ladder.spec.ts`, confidentiality spec extended (operations, DTOs, examples, generated words). | — |
| 7 | `contract/openapi.json` regenerated (1481 paths, includes the P1 operations that were missing) — spectral clean. | `contract/openapi.json` |

Also fixed a **P1 boot bug**: `LoyaltyModule` did not export `PackagingProfileService`, so `StoreApiModule` (and every
e2e boot) failed with `UnknownDependenciesException` — found by the contract build (`fix(loyalty)` commit).

## Contract deviations (all written at the top of API-CHANGES-P15.md)

1. Ladder: `GET /v1/store/quotes/{quoteId}/ladder` — `store.quotes.ladder` (every store quotation route lives under `/quotes`); `?quantity=`, `?anonymousId=`; no `/pricing/ladder` (configurator has `store.quotes.calculate*` options). Rows always carry `current` and `savingPct` (nullable).
2. Error codes in the existing namespace: `promotions.already_saved`, `promotions.not_saveable`, `promotions.not_publishable` (422, `errors[]`), `promotions.slug_taken`.
3. `benefit.kind` adds `tiered` and `perk`.
4. `unlisted` served by `getPublic` only.
5. Slug and hero image are columns; admin writes `display.slug`; hero body `{ heroImageFileId }` (`{ fileId }` would duplicate `SetBrandMarkDto`, spectral rule); `admin.promotions.setHeroImage`.
6. applicable-codes items add `stacking`, `onCart`; notYet adds `promotionId`; `saving` is VAT-exclusive (the checkout discount amount).
7. No separate `quotation.recovery_sent` event: `quotation.recovery_1/2` are the sent facts.

## Assumptions (D-487, most conservative option)

- **Opt-out** = for both e-mail and LINE, marketing switched off or the latest marketing consent not granted. A customer
  who never consented gets no recovery message and no coupon (PDPA, D-144); the state is stopped `opted_out` for good.
- **One recovery message per customer per run** (newest quotation first); never both messages for one quotation on the
  same Bangkok day (late enablement). Day count = Bangkok calendar days since the quotation was saved (`created_at`).
- **Recovery coupon**: per-customer code (`SHIP…`, `usage_limit` 1, `expires_at` +7 d) of the hidden system promotion;
  a customer who holds an unused, unexpired one is not given a second. If the system promotion is missing/inactive the
  second message is not sent (logged).
- **myStatus**: `claimable` only for a deal with exactly one shared code (single batch or seed code); automatic deals
  give `null` unless `used` / `not_eligible`. `not_eligible` from `firstOrderOnly` / `segments` with the checkout's
  definition of returning customer.
- **PDP filter**: a deal with no product condition matches every type; one limited to catalogue products never matches.
- **Ladder promo hint**: percent deals only; the estimate is the option's product gross less the percent (capped by
  `maxAmount`), labelled as before the margin guard.
- **Blocked words** (publish guard): โรงงาน, factory/factories, partner, พาร์ตเนอร์/พาร์ทเนอร์, กำไร, margin, มาร์จิ้น,
  ทันที, นับถอยหลัง, countdown, flash sale, แฟลชเซล, วงล้อ, spin — in every display text, th and en.
- **Attribution** never fails a page; unknown or inactive agent codes and visitors without account or device id record
  nothing. It does not create a D-417 agent link (the agent claim flow stays the agents module's).

## Open issues

- e2e not run here (no Postgres/Redis). Hero-image serving is not covered by e2e (the upload helper cannot make a real
  image for purpose `image`); the SQL clause is in `store-media.service.ts`.
- `prisma migrate diff --from-migrations … --to-schema …` (drift) not run (needs a shadow database). The expression
  index `ux_promotion_ref_attributions__visitor` and the CHECKs are not declared in Prisma (as in P1).
- `contract/openapi.json` was built with a **no-check emit** (`program.emit` with `noCheck`, the tsconfig-paths and
  `@nestjs/swagger` before-hooks `nest build` uses) because `nest build` needs > 3.4 GB here. Re-run `pnpm contract:build`
  on the Mac and commit if it differs (it should not).
- Web: admin promotion editor (Visibility + Display tab, hero upload with purpose `image`), report columns, `/deals`,
  PDP badge + ladder, cart picker (`applicable-codes`), `/account/quotes` link target for the recovery notifications.

## Gate results here (Linux VM, no Docker/Postgres, 3.9 GB RAM)

| Gate | Result |
|---|---|
| `prisma format` / `validate` / client generation | **pass** |
| Targeted `tsc --noEmit` over every changed `.ts` (+ imports); e2e specs against stubs of `test/support/commerce-e2e.ts` | **pass** |
| ESLint (changed files; e2e specs with the test overrides) | **pass** |
| Prettier (changed files) | **pass** |
| Unit tests (all 232 suites, Node 24, in 8 chunks) | **pass** (incl. confidentiality "in the committed contract") |
| Contract build (no-check emit + `dist/scripts/contract-build.js`) / spectral `contract:lint` | **pass** / **pass** |
| Full `tsc` | **skipped** — out of heap (> 3.4 GB) |
| e2e / integration, migration on a real database, drift check | **not run** (no Postgres/Redis) |

## Commands for the owner (Mac, Node 24, Docker up)

```bash
cd getpack-api && git fetch && git checkout feat/loyalty-p15-deals-surface   # or work in the -p1 clone
pnpm install
docker compose up -d
pnpm db:migrate                         # applies 20270101000004_promotions_deals_surface
pnpm exec prisma migrate diff --from-migrations prisma/migrations --to-schema prisma/schema --exit-code
pnpm db:seed && pnpm db:seed            # second run adds nothing (system promotion, setting)
UAT_SEED_CONFIRM=uat-only pnpm db:seed:uat && UAT_SEED_CONFIRM=uat-only pnpm db:seed:uat   # 6 hidden deals + recovery on, idempotent
pnpm typecheck && pnpm lint
pnpm contract:build && pnpm contract:lint   # commit contract/openapi.json if it changed
pnpm test
pnpm test:e2e -- test/e2e/deals.e2e-spec.ts test/e2e/quote-recovery.e2e-spec.ts
pnpm test:e2e -- test/e2e/promotions-checkout.e2e-spec.ts test/e2e/promotions-admin.e2e-spec.ts test/e2e/loyalty.e2e-spec.ts
pnpm build
```
