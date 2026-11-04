-- Loyalty P1 — onboarding activity rewards and the earn checklist (D-475, D-476, D-477; PLAN §2.1, §7 Phase 1).
-- New one-off earn types, `points_ledger.meta` (identity-link provider, review hold), the one-off unique index per
-- provider, the widened sign check, a held reward that waits for Marketing without an `available_at`, the profile
-- completeness stamp and the customer's packaging profile (internal demand data, PDPA purpose on the form).
--
-- The new enum values are used further down in this file, as 20261111000001_target_price_levers does: Prisma runs the
-- statements of a migration without an enclosing transaction on PostgreSQL 18 (no "unsafe use of new value").

-- AlterEnum
ALTER TYPE "points_entry_type" ADD VALUE 'earn_identity_link';
ALTER TYPE "points_entry_type" ADD VALUE 'earn_phone_verified';
ALTER TYPE "points_entry_type" ADD VALUE 'earn_profile_completed';
ALTER TYPE "points_entry_type" ADD VALUE 'earn_tax_profile';
ALTER TYPE "points_entry_type" ADD VALUE 'earn_address';
ALTER TYPE "points_entry_type" ADD VALUE 'earn_brand_kit';
ALTER TYPE "points_entry_type" ADD VALUE 'earn_first_design';
ALTER TYPE "points_entry_type" ADD VALUE 'earn_team_invite';
ALTER TYPE "points_entry_type" ADD VALUE 'earn_packaging_profile';
ALTER TYPE "points_entry_type" ADD VALUE 'earn_line_oa_friend';

-- AlterTable
ALTER TABLE "points_ledger" ADD COLUMN     "meta" JSONB;

-- AlterTable
ALTER TABLE "customer_profiles" ADD COLUMN     "profile_details_completed_at" TIMESTAMPTZ(6);

-- CreateTable
CREATE TABLE "packaging_profiles" (
    "user_id" BIGINT NOT NULL,
    "monthly_box_volume" TEXT NOT NULL,
    "product_categories" TEXT[],
    "ship_to_regions" TEXT[],
    "peak_months" SMALLINT[],
    "purpose_accepted_at" TIMESTAMPTZ(6) NOT NULL,
    "completed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "row_version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "pk_packaging_profiles" PRIMARY KEY ("user_id")
);

-- CreateIndex
CREATE INDEX "ix_packaging_profiles__product_categories" ON "packaging_profiles" USING GIN ("product_categories");

-- CreateIndex
CREATE INDEX "ix_packaging_profiles__ship_to_regions" ON "packaging_profiles" USING GIN ("ship_to_regions");

-- AddForeignKey
ALTER TABLE "packaging_profiles" ADD CONSTRAINT "fk_packaging_profiles__user_id" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- =====================================================================================================
-- Hand-written: one-off rewards, sign, held rewards, append-only meta, packaging profile values
-- =====================================================================================================

-- --- one reward per account; identity links once per provider (D-475, D-477) -----------------------
-- `earn_line_link` stays in the list for the rows written before P1 (new LINE links write `earn_identity_link`
-- with meta.provider = 'line'; the service also refuses a LINE link reward when an `earn_line_link` row exists).
DROP INDEX "ux_points_ledger__one_off_rewards";
CREATE UNIQUE INDEX "ux_points_ledger__one_off_rewards"
  ON "points_ledger" ("user_id", "entry_type", (COALESCE("meta" ->> 'provider', '')))
  WHERE ("entry_type" = ANY (ARRAY[
    'earn_signup'::points_entry_type, 'earn_line_link'::points_entry_type, 'earn_identity_link'::points_entry_type,
    'earn_phone_verified'::points_entry_type, 'earn_profile_completed'::points_entry_type,
    'earn_tax_profile'::points_entry_type, 'earn_address'::points_entry_type, 'earn_brand_kit'::points_entry_type,
    'earn_first_design'::points_entry_type, 'earn_team_invite'::points_entry_type,
    'earn_packaging_profile'::points_entry_type, 'earn_line_oa_friend'::points_entry_type
  ]));

-- --- earnings are positive (widened for the new earn types; historical rows are unaffected) ---------
ALTER TABLE points_ledger DROP CONSTRAINT ck_points_ledger__sign;
ALTER TABLE points_ledger
  ADD CONSTRAINT ck_points_ledger__sign CHECK (
    CASE
      WHEN entry_type IN ('earn_order', 'earn_signup', 'earn_line_link', 'earn_review', 'earn_referral', 'earn_bonus',
                          'earn_identity_link', 'earn_phone_verified', 'earn_profile_completed', 'earn_tax_profile',
                          'earn_address', 'earn_brand_kit', 'earn_first_design', 'earn_team_invite',
                          'earn_packaging_profile', 'earn_line_oa_friend', 'redeem_reversal')
        THEN points > 0
      WHEN entry_type IN ('redeem', 'reversal_claim_refund', 'expire') THEN points < 0
      ELSE TRUE
    END
  );

-- --- a reward held for Marketing (D-477) has no credit date: the hourly credit job never picks it up --
ALTER TABLE points_ledger DROP CONSTRAINT ck_points_ledger__pending;
ALTER TABLE points_ledger
  ADD CONSTRAINT ck_points_ledger__pending CHECK (
    status <> 'pending' OR available_at IS NOT NULL OR meta ->> 'reason' = 'held_duplicate_identity'
  ),
  ADD CONSTRAINT ck_points_ledger__meta CHECK (meta IS NULL OR jsonb_typeof(meta) = 'object');

-- --- append-only guard: meta is fixed once written ---------------------------------------------------
CREATE OR REPLACE FUNCTION tg_points_ledger__guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'points_ledger rows are never deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF (NEW.id, NEW.public_id, NEW.user_id, NEW.entry_type, NEW.points, NEW.point_value,
      NEW.point_value_setting_version_id, NEW.baht_value, NEW.order_id, NEW.order_group_id, NEW.review_id,
      NEW.referral_attribution_id, NEW.reverses_entry_id, NEW.reason, NEW.domain_event_id, NEW.created_at,
      NEW.created_by, NEW.meta)
     IS DISTINCT FROM
     (OLD.id, OLD.public_id, OLD.user_id, OLD.entry_type, OLD.points, OLD.point_value,
      OLD.point_value_setting_version_id, OLD.baht_value, OLD.order_id, OLD.order_group_id, OLD.review_id,
      OLD.referral_attribution_id, OLD.reverses_entry_id, OLD.reason, OLD.domain_event_id, OLD.created_at,
      OLD.created_by, OLD.meta) THEN
    RAISE EXCEPTION 'points_ledger is append-only (only an earning''s status may move)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'pending' AND NEW.status IN ('available', 'reversed'))
    OR (OLD.status = 'available' AND NEW.status = 'expired')
  ) THEN
    RAISE EXCEPTION 'points status % → % is not allowed', OLD.status, NEW.status USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status <> 'pending' AND (NEW.available_at, NEW.expires_at) IS DISTINCT FROM (OLD.available_at, OLD.expires_at) THEN
    RAISE EXCEPTION 'dates of a credited points entry are fixed' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$$;

-- --- packaging profile values (API-CHANGES-P1.md) -------------------------------------------------
ALTER TABLE packaging_profiles
  ADD CONSTRAINT ck_packaging_profiles__monthly_box_volume
    CHECK (monthly_box_volume IN ('lt_500', '500_2000', '2000_10000', 'gt_10000')),
  ADD CONSTRAINT ck_packaging_profiles__product_categories CHECK (
    product_categories IS NOT NULL AND cardinality(product_categories) BETWEEN 1 AND 8
    AND product_categories <@ ARRAY['food', 'beverage', 'cosmetics', 'apparel', 'electronics', 'ecommerce',
                                    'industrial', 'other']::text[]),
  ADD CONSTRAINT ck_packaging_profiles__ship_to_regions CHECK (
    ship_to_regions IS NOT NULL AND cardinality(ship_to_regions) BETWEEN 1 AND 7
    AND ship_to_regions <@ ARRAY['bangkok_metro', 'central', 'north', 'northeast', 'east', 'west', 'south']::text[]),
  ADD CONSTRAINT ck_packaging_profiles__peak_months CHECK (
    peak_months IS NOT NULL AND cardinality(peak_months) <= 12
    AND peak_months <@ ARRAY[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]::smallint[]);


-- =====================================================================================================
-- DOWN (manual; Prisma has no down migrations). Run only before any P1 reward was written — enum values
-- cannot be dropped in PostgreSQL, so they stay (unused) after a rollback.
-- =====================================================================================================
-- DROP TABLE packaging_profiles;
-- ALTER TABLE customer_profiles DROP COLUMN profile_details_completed_at;
-- ALTER TABLE points_ledger DROP CONSTRAINT ck_points_ledger__meta;
-- ALTER TABLE points_ledger DROP CONSTRAINT ck_points_ledger__pending;
-- ALTER TABLE points_ledger ADD CONSTRAINT ck_points_ledger__pending CHECK (status <> 'pending' OR available_at IS NOT NULL);
-- ALTER TABLE points_ledger DROP CONSTRAINT ck_points_ledger__sign;
-- ALTER TABLE points_ledger ADD CONSTRAINT ck_points_ledger__sign CHECK (
--   CASE
--     WHEN entry_type IN ('earn_order', 'earn_signup', 'earn_line_link', 'earn_review', 'earn_referral', 'earn_bonus', 'redeem_reversal')
--       THEN points > 0
--     WHEN entry_type IN ('redeem', 'reversal_claim_refund', 'expire') THEN points < 0
--     ELSE TRUE
--   END
-- );
-- DROP INDEX ux_points_ledger__one_off_rewards;
-- CREATE UNIQUE INDEX "ux_points_ledger__one_off_rewards" ON "points_ledger"("user_id", "entry_type")
--   WHERE (entry_type = ANY (ARRAY['earn_signup'::points_entry_type, 'earn_line_link'::points_entry_type]));
-- (re-create tg_points_ledger__guard() from 20261008000001_commerce_loyalty, without meta)
-- ALTER TABLE points_ledger DROP COLUMN meta;
