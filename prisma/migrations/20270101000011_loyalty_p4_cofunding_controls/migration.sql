-- Loyalty P4 — factory co-funding, programme budget alerts, company one-off rewards
-- (plans/P4-PLAN.md §3; API-CHANGES-P4.md; D-506…D-510).
-- * `cofunding_offers`: one voluntary offer of a factory to share a capacity deal's discount (D-506); only `accepted`
--   offers count. One live (proposed / accepted) offer per deal × factory. Only promotions with origin `capacity_deal`.
-- * `cofunding_contributions`: one share of one order (accrued at job acceptance, netted at goods receipt on the
--   billing statement, reversed before netting, refunded after it). One live share per order × deal.
-- * `billing_statement_lines.cofunding_contribution_id`, `payable_items.cofunding_contribution_id` (the refund payable).
-- * `points_ledger.company_id` / `company_tax_id`: the verified company a one-off reward was claimed for (D-508) and the
--   company-scoped partial unique indexes. No backfill: existing rows stay null (no retroactive clawback).
-- * `programme_budget_alerts`: one row per month × threshold × budget (D-507); a raised budget re-arms the alerts.
-- Uses the enum values committed by 20270101000010_loyalty_p4_enums.

-- CreateTable
CREATE TABLE IF NOT EXISTS "cofunding_offers" (
    "id" BIGINT GENERATED ALWAYS AS IDENTITY,
    "public_id" UUID NOT NULL DEFAULT uuidv7(),
    "entity_id" BIGINT NOT NULL,
    "promotion_id" BIGINT NOT NULL,
    "factory_id" BIGINT NOT NULL,
    "mode" "cofunding_share_mode" NOT NULL,
    "share_pct" DECIMAL(5,2),
    "fixed_amount" DECIMAL(14,2),
    "cap_amount" DECIMAL(14,2) NOT NULL,
    "valid_from" TIMESTAMPTZ(6) NOT NULL,
    "valid_to" TIMESTAMPTZ(6) NOT NULL,
    "respond_by" TIMESTAMPTZ(6) NOT NULL,
    "status" "cofunding_offer_status" NOT NULL DEFAULT 'proposed',
    "note" TEXT,
    "proposed_by" BIGINT NOT NULL,
    "proposed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "answered_by" BIGINT,
    "answered_at" TIMESTAMPTZ(6),
    "decline_reason" TEXT,
    "withdrawn_by" BIGINT,
    "withdrawn_at" TIMESTAMPTZ(6),
    "withdraw_reason" TEXT,
    "ended_at" TIMESTAMPTZ(6),
    "accrued_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "cap_reached_at" TIMESTAMPTZ(6),
    "terms_snapshot" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "row_version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "pk_cofunding_offers" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "cofunding_contributions" (
    "id" BIGINT GENERATED ALWAYS AS IDENTITY,
    "public_id" UUID NOT NULL DEFAULT uuidv7(),
    "entity_id" BIGINT NOT NULL,
    "offer_id" BIGINT NOT NULL,
    "promotion_id" BIGINT NOT NULL,
    "factory_id" BIGINT NOT NULL,
    "order_id" BIGINT NOT NULL,
    "production_job_id" BIGINT NOT NULL,
    "discount_amount" DECIMAL(14,2) NOT NULL,
    "share_amount" DECIMAL(14,2) NOT NULL,
    "capped" BOOLEAN NOT NULL DEFAULT false,
    "status" "cofunding_contribution_status" NOT NULL DEFAULT 'accrued',
    "accrued_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "netted_at" TIMESTAMPTZ(6),
    "goods_receipt_id" BIGINT,
    "billing_statement_line_id" BIGINT,
    "reversed_at" TIMESTAMPTZ(6),
    "reverse_reason" "cofunding_reverse_reason",
    "refunded_at" TIMESTAMPTZ(6),
    "refund_payable_item_id" BIGINT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pk_cofunding_contributions" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "programme_budget_alerts" (
    "id" BIGINT GENERATED ALWAYS AS IDENTITY,
    "month" CHAR(7) NOT NULL,
    "threshold_pct" SMALLINT NOT NULL,
    "budget_amount" DECIMAL(14,2) NOT NULL,
    "spent_amount" DECIMAL(14,2) NOT NULL,
    "setting_version_id" BIGINT NOT NULL,
    "fired_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pk_programme_budget_alerts" PRIMARY KEY ("id")
);

-- AlterTable: the co-funding line of a billing statement and the refund payable (D-506)
ALTER TABLE "billing_statement_lines" ADD COLUMN IF NOT EXISTS "cofunding_contribution_id" BIGINT;
ALTER TABLE "payable_items" ADD COLUMN IF NOT EXISTS "cofunding_contribution_id" BIGINT;

-- AlterTable: the verified company of a one-off reward (D-508)
ALTER TABLE "points_ledger"
  ADD COLUMN IF NOT EXISTS "company_id" BIGINT,
  ADD COLUMN IF NOT EXISTS "company_tax_id" CHAR(13);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "ux_cofunding_offers__public_id" ON "cofunding_offers"("public_id");
CREATE INDEX IF NOT EXISTS "ix_cofunding_offers__factory_id__status" ON "cofunding_offers"("factory_id", "status");
CREATE INDEX IF NOT EXISTS "ix_cofunding_offers__promotion_id" ON "cofunding_offers"("promotion_id");
CREATE INDEX IF NOT EXISTS "ix_cofunding_offers__entity_id" ON "cofunding_offers"("entity_id");
CREATE INDEX IF NOT EXISTS "ix_cofunding_offers__proposed_by" ON "cofunding_offers"("proposed_by");
CREATE INDEX IF NOT EXISTS "ix_cofunding_offers__answered_by" ON "cofunding_offers"("answered_by");
CREATE INDEX IF NOT EXISTS "ix_cofunding_offers__withdrawn_by" ON "cofunding_offers"("withdrawn_by");

CREATE UNIQUE INDEX IF NOT EXISTS "ux_cofunding_contributions__public_id" ON "cofunding_contributions"("public_id");
CREATE UNIQUE INDEX IF NOT EXISTS "ux_cofunding_contributions__billing_statement_line_id" ON "cofunding_contributions"("billing_statement_line_id");
CREATE UNIQUE INDEX IF NOT EXISTS "ux_cofunding_contributions__refund_payable_item_id" ON "cofunding_contributions"("refund_payable_item_id");
CREATE INDEX IF NOT EXISTS "ix_cofunding_contributions__offer_id__status" ON "cofunding_contributions"("offer_id", "status");
CREATE INDEX IF NOT EXISTS "ix_cofunding_contributions__factory_id__status" ON "cofunding_contributions"("factory_id", "status");
CREATE INDEX IF NOT EXISTS "ix_cofunding_contributions__production_job_id" ON "cofunding_contributions"("production_job_id");
CREATE INDEX IF NOT EXISTS "ix_cofunding_contributions__promotion_id" ON "cofunding_contributions"("promotion_id");
CREATE INDEX IF NOT EXISTS "ix_cofunding_contributions__order_id" ON "cofunding_contributions"("order_id");
CREATE INDEX IF NOT EXISTS "ix_cofunding_contributions__goods_receipt_id" ON "cofunding_contributions"("goods_receipt_id");
CREATE INDEX IF NOT EXISTS "ix_cofunding_contributions__entity_id" ON "cofunding_contributions"("entity_id");

CREATE UNIQUE INDEX IF NOT EXISTS "ux_programme_budget_alerts__month__threshold_pct__budget_amount" ON "programme_budget_alerts"("month", "threshold_pct", "budget_amount");
CREATE INDEX IF NOT EXISTS "ix_programme_budget_alerts__setting_version_id" ON "programme_budget_alerts"("setting_version_id");

CREATE UNIQUE INDEX IF NOT EXISTS "ux_billing_statement_lines__cofunding_contribution_id" ON "billing_statement_lines"("cofunding_contribution_id");
CREATE UNIQUE INDEX IF NOT EXISTS "ux_payable_items__cofunding_contribution_id" ON "payable_items"("cofunding_contribution_id");
CREATE INDEX IF NOT EXISTS "ix_points_ledger__company_id" ON "points_ledger"("company_id");

-- AddForeignKey
ALTER TABLE "cofunding_offers" ADD CONSTRAINT "fk_cofunding_offers__entity_id" FOREIGN KEY ("entity_id") REFERENCES "entities"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "cofunding_offers" ADD CONSTRAINT "fk_cofunding_offers__promotion_id" FOREIGN KEY ("promotion_id") REFERENCES "promotions"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "cofunding_offers" ADD CONSTRAINT "fk_cofunding_offers__factory_id" FOREIGN KEY ("factory_id") REFERENCES "factories"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "cofunding_offers" ADD CONSTRAINT "fk_cofunding_offers__proposed_by" FOREIGN KEY ("proposed_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "cofunding_offers" ADD CONSTRAINT "fk_cofunding_offers__answered_by" FOREIGN KEY ("answered_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "cofunding_offers" ADD CONSTRAINT "fk_cofunding_offers__withdrawn_by" FOREIGN KEY ("withdrawn_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "cofunding_contributions" ADD CONSTRAINT "fk_cofunding_contributions__entity_id" FOREIGN KEY ("entity_id") REFERENCES "entities"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "cofunding_contributions" ADD CONSTRAINT "fk_cofunding_contributions__offer_id" FOREIGN KEY ("offer_id") REFERENCES "cofunding_offers"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "cofunding_contributions" ADD CONSTRAINT "fk_cofunding_contributions__promotion_id" FOREIGN KEY ("promotion_id") REFERENCES "promotions"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "cofunding_contributions" ADD CONSTRAINT "fk_cofunding_contributions__factory_id" FOREIGN KEY ("factory_id") REFERENCES "factories"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "cofunding_contributions" ADD CONSTRAINT "fk_cofunding_contributions__order_id" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "cofunding_contributions" ADD CONSTRAINT "fk_cofunding_contributions__production_job_id" FOREIGN KEY ("production_job_id") REFERENCES "production_jobs"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "cofunding_contributions" ADD CONSTRAINT "fk_cofunding_contributions__goods_receipt_id" FOREIGN KEY ("goods_receipt_id") REFERENCES "goods_receipts"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "cofunding_contributions" ADD CONSTRAINT "fk_cofunding_contributions__billing_statement_line_id" FOREIGN KEY ("billing_statement_line_id") REFERENCES "billing_statement_lines"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "cofunding_contributions" ADD CONSTRAINT "fk_cofunding_contributions__refund_payable_item_id" FOREIGN KEY ("refund_payable_item_id") REFERENCES "payable_items"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "programme_budget_alerts" ADD CONSTRAINT "fk_programme_budget_alerts__setting_version_id" FOREIGN KEY ("setting_version_id") REFERENCES "setting_versions"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "billing_statement_lines" ADD CONSTRAINT "fk_billing_statement_lines__cofunding_contribution_id" FOREIGN KEY ("cofunding_contribution_id") REFERENCES "cofunding_contributions"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "payable_items" ADD CONSTRAINT "fk_payable_items__cofunding_contribution_id" FOREIGN KEY ("cofunding_contribution_id") REFERENCES "cofunding_contributions"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "points_ledger" ADD CONSTRAINT "fk_points_ledger__company_id" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- =====================================================================================================
-- Hand-written: value checks, one live offer / share, transition guards, company one-off indexes
-- =====================================================================================================

-- --- offers (D-506) ------------------------------------------------------------------------------------
ALTER TABLE cofunding_offers
  ADD CONSTRAINT ck_cofunding_offers__mode CHECK (
    (mode = 'pct_of_discount' AND share_pct BETWEEN 1 AND 100 AND fixed_amount IS NULL)
    OR (mode = 'fixed_per_order' AND fixed_amount > 0 AND share_pct IS NULL)
  ),
  ADD CONSTRAINT ck_cofunding_offers__cap CHECK (cap_amount > 0),
  ADD CONSTRAINT ck_cofunding_offers__window CHECK (valid_to > valid_from),
  ADD CONSTRAINT ck_cofunding_offers__accrued CHECK (accrued_amount >= 0 AND accrued_amount <= cap_amount),
  ADD CONSTRAINT ck_cofunding_offers__accepted CHECK (status <> 'accepted' OR answered_at IS NOT NULL),
  ADD CONSTRAINT ck_cofunding_offers__declined CHECK (status <> 'declined' OR decline_reason IS NOT NULL),
  ADD CONSTRAINT ck_cofunding_offers__withdrawn CHECK (status <> 'withdrawn' OR withdraw_reason IS NOT NULL);
-- One live offer per deal × factory.
CREATE UNIQUE INDEX IF NOT EXISTS "ux_cofunding_offers__promotion_id__factory_id__live" ON "cofunding_offers" ("promotion_id", "factory_id")
  WHERE ("status" = ANY (ARRAY['proposed'::cofunding_offer_status, 'accepted'::cofunding_offer_status]));
-- Only a capacity deal can be co-funded, and the terms never change after the offer is made.
CREATE OR REPLACE FUNCTION cofunding_offers_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'cofunding_offers are never deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM promotions p WHERE p.id = NEW.promotion_id AND p.origin = 'capacity_deal') THEN
      RAISE EXCEPTION 'cofunding_offers: only a capacity deal can be co-funded (D-506)' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.public_id, NEW.entity_id, NEW.promotion_id, NEW.factory_id, NEW.mode, NEW.share_pct, NEW.fixed_amount,
      NEW.cap_amount, NEW.valid_from, NEW.valid_to, NEW.respond_by, NEW.proposed_by, NEW.proposed_at,
      NEW.terms_snapshot, NEW.created_at)
     IS DISTINCT FROM
     (OLD.public_id, OLD.entity_id, OLD.promotion_id, OLD.factory_id, OLD.mode, OLD.share_pct, OLD.fixed_amount,
      OLD.cap_amount, OLD.valid_from, OLD.valid_to, OLD.respond_by, OLD.proposed_by, OLD.proposed_at,
      OLD.terms_snapshot, OLD.created_at) THEN
    RAISE EXCEPTION 'cofunding_offers: the terms are fixed once proposed' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'proposed' AND NEW.status IN ('accepted', 'declined', 'withdrawn', 'expired'))
    OR (OLD.status = 'accepted' AND NEW.status IN ('withdrawn', 'ended'))
  ) THEN
    RAISE EXCEPTION 'cofunding_offers: % → % is not allowed', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_cofunding_offers_guard ON cofunding_offers;
CREATE TRIGGER trg_cofunding_offers_guard BEFORE INSERT OR UPDATE OR DELETE ON cofunding_offers
  FOR EACH ROW EXECUTE FUNCTION cofunding_offers_guard();

-- --- contributions (D-506) -----------------------------------------------------------------------------
ALTER TABLE cofunding_contributions
  ADD CONSTRAINT ck_cofunding_contributions__share CHECK (share_amount > 0 AND share_amount <= discount_amount),
  ADD CONSTRAINT ck_cofunding_contributions__netted CHECK (
    status <> 'netted' OR (billing_statement_line_id IS NOT NULL AND netted_at IS NOT NULL)
  ),
  ADD CONSTRAINT ck_cofunding_contributions__refunded CHECK (
    status <> 'refunded' OR (netted_at IS NOT NULL AND refund_payable_item_id IS NOT NULL)
  ),
  ADD CONSTRAINT ck_cofunding_contributions__reversed CHECK (
    status <> 'reversed' OR (reverse_reason IS NOT NULL AND netted_at IS NULL)
  );
-- One live share per order × deal.
CREATE UNIQUE INDEX IF NOT EXISTS "ux_cofunding_contributions__order_id__promotion_id__live" ON "cofunding_contributions" ("order_id", "promotion_id")
  WHERE ("status" = ANY (ARRAY['accrued'::cofunding_contribution_status, 'netted'::cofunding_contribution_status]));
-- accrued → netted | reversed, netted → refunded; only the columns of that move change.
CREATE OR REPLACE FUNCTION cofunding_contributions_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'cofunding_contributions are never deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF (NEW.public_id, NEW.entity_id, NEW.offer_id, NEW.promotion_id, NEW.factory_id, NEW.order_id,
      NEW.production_job_id, NEW.discount_amount, NEW.accrued_at, NEW.created_at)
     IS DISTINCT FROM
     (OLD.public_id, OLD.entity_id, OLD.offer_id, OLD.promotion_id, OLD.factory_id, OLD.order_id,
      OLD.production_job_id, OLD.discount_amount, OLD.accrued_at, OLD.created_at) THEN
    RAISE EXCEPTION 'cofunding_contributions: only the status columns may change' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'accrued' AND NEW.status = 'netted' THEN
    -- Netting may cut the share to the order's payable (capped).
    IF (NEW.reversed_at, NEW.reverse_reason, NEW.refunded_at, NEW.refund_payable_item_id)
       IS DISTINCT FROM (OLD.reversed_at, OLD.reverse_reason, OLD.refunded_at, OLD.refund_payable_item_id)
       OR NEW.share_amount > OLD.share_amount THEN
      RAISE EXCEPTION 'cofunding_contributions: netting changes only its own columns' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF OLD.status = 'accrued' AND NEW.status = 'reversed' THEN
    IF (NEW.share_amount, NEW.capped, NEW.netted_at, NEW.goods_receipt_id, NEW.billing_statement_line_id,
        NEW.refunded_at, NEW.refund_payable_item_id)
       IS DISTINCT FROM (OLD.share_amount, OLD.capped, OLD.netted_at, OLD.goods_receipt_id,
        OLD.billing_statement_line_id, OLD.refunded_at, OLD.refund_payable_item_id) THEN
      RAISE EXCEPTION 'cofunding_contributions: a reversal changes only its own columns' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF OLD.status = 'netted' AND NEW.status = 'refunded' THEN
    IF (NEW.share_amount, NEW.capped, NEW.netted_at, NEW.goods_receipt_id, NEW.billing_statement_line_id,
        NEW.reversed_at, NEW.reverse_reason)
       IS DISTINCT FROM (OLD.share_amount, OLD.capped, OLD.netted_at, OLD.goods_receipt_id,
        OLD.billing_statement_line_id, OLD.reversed_at, OLD.reverse_reason) THEN
      RAISE EXCEPTION 'cofunding_contributions: a refund changes only its own columns' USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    RAISE EXCEPTION 'cofunding_contributions: % → % is not allowed', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_cofunding_contributions_guard ON cofunding_contributions;
CREATE TRIGGER trg_cofunding_contributions_guard BEFORE UPDATE OR DELETE ON cofunding_contributions
  FOR EACH ROW EXECUTE FUNCTION cofunding_contributions_guard();

-- --- statement lines and payables ----------------------------------------------------------------------
ALTER TABLE billing_statement_lines
  ADD CONSTRAINT ck_billing_statement_lines__one_source CHECK (
    vendor_deduction_id IS NULL OR cofunding_contribution_id IS NULL
  );
ALTER TABLE payable_items
  ADD CONSTRAINT ck_payable_items__cofunding_refund CHECK (
    (source = 'cofunding_refund') = (cofunding_contribution_id IS NOT NULL)
  );

-- --- programme budget alerts (D-507): append-only ------------------------------------------------------
ALTER TABLE programme_budget_alerts
  ADD CONSTRAINT ck_programme_budget_alerts__month CHECK (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  ADD CONSTRAINT ck_programme_budget_alerts__threshold_pct CHECK (threshold_pct BETWEEN 1 AND 100);
CREATE OR REPLACE FUNCTION programme_budget_alerts_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'programme_budget_alerts are append-only' USING ERRCODE = 'restrict_violation';
END $$;
DROP TRIGGER IF EXISTS trg_programme_budget_alerts_guard ON programme_budget_alerts;
CREATE TRIGGER trg_programme_budget_alerts_guard BEFORE UPDATE OR DELETE ON programme_budget_alerts
  FOR EACH ROW EXECUTE FUNCTION programme_budget_alerts_guard();

-- --- points ledger: the company of a one-off reward (D-508) --------------------------------------------
ALTER TABLE points_ledger
  ADD CONSTRAINT ck_points_ledger__company_claim CHECK ((company_id IS NULL) = (company_tax_id IS NULL));
-- The append-only guard of 20270101000003 with the two company columns fixed after insert.
CREATE OR REPLACE FUNCTION tg_points_ledger__guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'points_ledger rows are never deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF (NEW.id, NEW.public_id, NEW.user_id, NEW.entry_type, NEW.points, NEW.point_value,
      NEW.point_value_setting_version_id, NEW.baht_value, NEW.order_id, NEW.order_group_id, NEW.review_id,
      NEW.referral_attribution_id, NEW.reverses_entry_id, NEW.reason, NEW.domain_event_id, NEW.created_at,
      NEW.created_by, NEW.meta, NEW.company_id, NEW.company_tax_id)
     IS DISTINCT FROM
     (OLD.id, OLD.public_id, OLD.user_id, OLD.entry_type, OLD.points, OLD.point_value,
      OLD.point_value_setting_version_id, OLD.baht_value, OLD.order_id, OLD.order_group_id, OLD.review_id,
      OLD.referral_attribution_id, OLD.reverses_entry_id, OLD.reason, OLD.domain_event_id, OLD.created_at,
      OLD.created_by, OLD.meta, OLD.company_id, OLD.company_tax_id) THEN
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
-- Once per verified company (tax id) for the 14 one-off types of ux_points_ledger__one_off_rewards; a reversed
-- (rejected held) entry frees the company. The per-account indexes are unchanged.
CREATE UNIQUE INDEX IF NOT EXISTS "ux_points_ledger__company_one_off_rewards"
  ON "points_ledger" ("company_tax_id", "entry_type", (COALESCE("meta" ->> 'provider', '')))
  WHERE ("company_tax_id" IS NOT NULL AND "status" <> 'reversed'::points_status AND "entry_type" = ANY (ARRAY[
    'earn_signup'::points_entry_type, 'earn_line_link'::points_entry_type, 'earn_identity_link'::points_entry_type,
    'earn_phone_verified'::points_entry_type, 'earn_profile_completed'::points_entry_type,
    'earn_tax_profile'::points_entry_type, 'earn_address'::points_entry_type, 'earn_brand_kit'::points_entry_type,
    'earn_first_design'::points_entry_type, 'earn_team_invite'::points_entry_type,
    'earn_packaging_profile'::points_entry_type, 'earn_line_oa_friend'::points_entry_type,
    'earn_first_sample'::points_entry_type, 'earn_showcase_consent'::points_entry_type
  ]));
CREATE UNIQUE INDEX IF NOT EXISTS "ux_points_ledger__company_first_order_bonus" ON "points_ledger" ("company_tax_id")
  WHERE ("company_tax_id" IS NOT NULL AND "status" <> 'reversed'::points_status
         AND "entry_type" = 'earn_bonus'::points_entry_type AND ("meta" ->> 'reason') = 'first_order');

-- --- posting rule keys: P20FR (co-funding refunded, D-506) has a two-letter suffix --------------------------
ALTER TABLE posting_rules
  DROP CONSTRAINT IF EXISTS ck_posting_rules__key,
  ADD CONSTRAINT ck_posting_rules__key CHECK (key ~ '^[A-Z]{1,3}[0-9]{2}[A-Z]{0,2}$');

-- =====================================================================================================
-- DOWN (manual; Prisma has no down migrations), in this order, then 20270101000010's DOWN:
--   ALTER TABLE posting_rules DROP CONSTRAINT IF EXISTS ck_posting_rules__key,
--     ADD CONSTRAINT ck_posting_rules__key CHECK (key ~ '^[A-Z]{1,3}[0-9]{2}[A-Z]?$');  -- after removing P20FR
--   DROP INDEX IF EXISTS "ux_points_ledger__company_first_order_bonus";
--   DROP INDEX IF EXISTS "ux_points_ledger__company_one_off_rewards";
--   -- restore tg_points_ledger__guard() from 20270101000003 (without company_id / company_tax_id)
--   ALTER TABLE points_ledger DROP CONSTRAINT IF EXISTS ck_points_ledger__company_claim,
--     DROP CONSTRAINT IF EXISTS fk_points_ledger__company_id, DROP COLUMN IF EXISTS company_tax_id,
--     DROP COLUMN IF EXISTS company_id;
--   DROP TRIGGER IF EXISTS trg_programme_budget_alerts_guard ON programme_budget_alerts;
--   DROP FUNCTION IF EXISTS programme_budget_alerts_guard();
--   DROP TABLE IF EXISTS programme_budget_alerts;
--   ALTER TABLE payable_items DROP CONSTRAINT IF EXISTS ck_payable_items__cofunding_refund,
--     DROP CONSTRAINT IF EXISTS fk_payable_items__cofunding_contribution_id, DROP COLUMN IF EXISTS cofunding_contribution_id;
--   ALTER TABLE billing_statement_lines DROP CONSTRAINT IF EXISTS ck_billing_statement_lines__one_source,
--     DROP CONSTRAINT IF EXISTS fk_billing_statement_lines__cofunding_contribution_id,
--     DROP COLUMN IF EXISTS cofunding_contribution_id;
--   DROP TRIGGER IF EXISTS trg_cofunding_contributions_guard ON cofunding_contributions;
--   DROP FUNCTION IF EXISTS cofunding_contributions_guard();
--   DROP TABLE IF EXISTS cofunding_contributions;
--   DROP TRIGGER IF EXISTS trg_cofunding_offers_guard ON cofunding_offers;
--   DROP FUNCTION IF EXISTS cofunding_offers_guard();
--   DROP TABLE IF EXISTS cofunding_offers;
--   -- netted shares stay in the journals (P20F / P20FR) and on the statements as plain lines
-- =====================================================================================================
