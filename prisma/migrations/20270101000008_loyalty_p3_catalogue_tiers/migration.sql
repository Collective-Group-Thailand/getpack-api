-- Loyalty P3 — reward catalogue, tiers and perks, admin campaigns, credit-limit uplift, capacity deals
-- (PLAN §2.3, §3.5.6; plans/P3-PLAN.md §3; API-CHANGES-P3.md; D-478, D-479, D-485, D-497…D-503).
-- * `reward_catalog_items` (each backed by one hidden system promotion) and `reward_redemptions` (one single-use coupon
--   each; catalogue redemptions point at their `redeem` ledger row, cancellations at their `redeem_reversal`).
-- * `tier_perk_grants`: one per user × tier × quarter × perk — the idempotency key of the quarterly perks (D-500).
-- * `capacity_deal_drafts`: one hidden automatic promotion per product type × week (internal only, D-502).
-- * Columns: admin-rule campaigns, credit uplift mode and version origin, promotion origin, order priority production.
-- Uses the enum values committed by 20270101000007_loyalty_p3_enums.

-- AlterTable: admin-rule campaigns (D-499)
ALTER TABLE "loyalty_campaigns"
  ADD COLUMN IF NOT EXISTS "name" TEXT,
  ADD COLUMN IF NOT EXISTS "product_type_codes" TEXT[],
  ADD COLUMN IF NOT EXISTS "audience" JSONB,
  ADD COLUMN IF NOT EXISTS "audience_schema_version" SMALLINT,
  ADD COLUMN IF NOT EXISTS "cancelled_by" BIGINT,
  ADD COLUMN IF NOT EXISTS "row_version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable: credit-limit uplift (D-485, D-501)
ALTER TABLE "company_credit_limits"
  ADD COLUMN IF NOT EXISTS "uplift_mode" "credit_uplift_mode" NOT NULL DEFAULT 'auto',
  ADD COLUMN IF NOT EXISTS "uplift_mode_reason" TEXT,
  ADD COLUMN IF NOT EXISTS "uplift_mode_set_by" BIGINT,
  ADD COLUMN IF NOT EXISTS "uplift_mode_set_at" TIMESTAMPTZ(6);
ALTER TABLE "company_credit_limit_versions"
  ADD COLUMN IF NOT EXISTS "origin" "credit_limit_origin" NOT NULL DEFAULT 'request',
  ADD COLUMN IF NOT EXISTS "base_version_id" BIGINT,
  ADD COLUMN IF NOT EXISTS "uplift_factor" DECIMAL(4,2),
  ADD COLUMN IF NOT EXISTS "company_tier" "loyalty_tier",
  ADD COLUMN IF NOT EXISTS "company_spend_12m" DECIMAL(14,2),
  ADD COLUMN IF NOT EXISTS "above_cap_target" DECIMAL(14,2);

-- AlterTable: promotion origin (D-502); the existing system promotions become `system`
ALTER TABLE "promotions" ADD COLUMN IF NOT EXISTS "origin" "promotion_origin" NOT NULL DEFAULT 'manual';
UPDATE "promotions" SET "origin" = 'system' WHERE "system_key" IS NOT NULL AND "origin" = 'manual';

-- AlterTable: priority production (free rush D-497, Platinum slot D-500)
ALTER TABLE "orders"
  ADD COLUMN IF NOT EXISTS "priority_production" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "priority_reason" TEXT;

-- CreateTable
CREATE TABLE IF NOT EXISTS "reward_catalog_items" (
    "id" BIGINT GENERATED ALWAYS AS IDENTITY,
    "public_id" UUID NOT NULL DEFAULT uuidv7(),
    "code" TEXT NOT NULL,
    "kind" "reward_item_kind" NOT NULL,
    "name" JSONB NOT NULL,
    "description" JSONB NOT NULL DEFAULT '{}',
    "cost_points" INTEGER NOT NULL,
    "value" JSONB NOT NULL,
    "constraints" JSONB NOT NULL DEFAULT '{}',
    "tier_required" "loyalty_tier",
    "validity_days" SMALLINT NOT NULL,
    "active_from" TIMESTAMPTZ(6) NOT NULL,
    "active_to" TIMESTAMPTZ(6),
    "status" "reward_item_status" NOT NULL DEFAULT 'draft',
    "sort_order" INTEGER NOT NULL DEFAULT 100,
    "promotion_id" BIGINT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" BIGINT,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" BIGINT,
    "row_version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "pk_reward_catalog_items" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "reward_redemptions" (
    "id" BIGINT GENERATED ALWAYS AS IDENTITY,
    "public_id" UUID NOT NULL DEFAULT uuidv7(),
    "user_id" BIGINT NOT NULL,
    "item_id" BIGINT NOT NULL,
    "source" "reward_redemption_source" NOT NULL,
    "points_spent" INTEGER NOT NULL,
    "baht_value" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "points_entry_id" BIGINT,
    "reversal_entry_id" BIGINT,
    "coupon_code_id" BIGINT NOT NULL,
    "status" "reward_redemption_status" NOT NULL DEFAULT 'issued',
    "cancellable_until" TIMESTAMPTZ(6),
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "used_order_id" BIGINT,
    "used_at" TIMESTAMPTZ(6),
    "cancelled_at" TIMESTAMPTZ(6),
    "cancelled_by" BIGINT,
    "cancel_reason" TEXT,
    "expired_at" TIMESTAMPTZ(6),
    "reminded_at" TIMESTAMPTZ(6),
    "perk_period" TEXT,
    "idempotency_key" TEXT,
    "item_snapshot" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pk_reward_redemptions" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "tier_perk_grants" (
    "id" BIGINT GENERATED ALWAYS AS IDENTITY,
    "user_id" BIGINT NOT NULL,
    "tier" "loyalty_tier" NOT NULL,
    "period" TEXT NOT NULL,
    "perk_code" TEXT NOT NULL,
    "redemption_id" BIGINT,
    "granted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pk_tier_perk_grants" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "capacity_deal_drafts" (
    "id" BIGINT GENERATED ALWAYS AS IDENTITY,
    "product_type_id" BIGINT NOT NULL,
    "week_start" DATE NOT NULL,
    "free_pct" DECIMAL(5,2) NOT NULL,
    "promotion_id" BIGINT NOT NULL,
    "approval_request_id" BIGINT,
    "provider" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pk_capacity_deal_drafts" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "ux_reward_catalog_items__public_id" ON "reward_catalog_items"("public_id");
CREATE UNIQUE INDEX IF NOT EXISTS "ux_reward_catalog_items__code" ON "reward_catalog_items"("code");
CREATE UNIQUE INDEX IF NOT EXISTS "ux_reward_catalog_items__promotion_id" ON "reward_catalog_items"("promotion_id");
CREATE INDEX IF NOT EXISTS "ix_reward_catalog_items__status__sort_order" ON "reward_catalog_items"("status", "sort_order");
CREATE INDEX IF NOT EXISTS "ix_reward_catalog_items__created_by" ON "reward_catalog_items"("created_by");
CREATE INDEX IF NOT EXISTS "ix_reward_catalog_items__updated_by" ON "reward_catalog_items"("updated_by");

CREATE UNIQUE INDEX IF NOT EXISTS "ux_reward_redemptions__public_id" ON "reward_redemptions"("public_id");
CREATE UNIQUE INDEX IF NOT EXISTS "ux_reward_redemptions__points_entry_id" ON "reward_redemptions"("points_entry_id");
CREATE UNIQUE INDEX IF NOT EXISTS "ux_reward_redemptions__reversal_entry_id" ON "reward_redemptions"("reversal_entry_id");
CREATE UNIQUE INDEX IF NOT EXISTS "ux_reward_redemptions__coupon_code_id" ON "reward_redemptions"("coupon_code_id");
CREATE UNIQUE INDEX IF NOT EXISTS "ux_reward_redemptions__user_id__idempotency_key" ON "reward_redemptions"("user_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "ix_reward_redemptions__user_id__item_id__created_at" ON "reward_redemptions"("user_id", "item_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "ix_reward_redemptions__status__expires_at" ON "reward_redemptions"("status", "expires_at");
CREATE INDEX IF NOT EXISTS "ix_reward_redemptions__item_id" ON "reward_redemptions"("item_id");
CREATE INDEX IF NOT EXISTS "ix_reward_redemptions__used_order_id" ON "reward_redemptions"("used_order_id");
CREATE INDEX IF NOT EXISTS "ix_reward_redemptions__cancelled_by" ON "reward_redemptions"("cancelled_by");

CREATE UNIQUE INDEX IF NOT EXISTS "ux_tier_perk_grants__user_id__tier__period__perk_code" ON "tier_perk_grants"("user_id", "tier", "period", "perk_code");
CREATE UNIQUE INDEX IF NOT EXISTS "ux_tier_perk_grants__redemption_id" ON "tier_perk_grants"("redemption_id");

CREATE UNIQUE INDEX IF NOT EXISTS "ux_capacity_deal_drafts__product_type_id__week_start" ON "capacity_deal_drafts"("product_type_id", "week_start");
CREATE UNIQUE INDEX IF NOT EXISTS "ux_capacity_deal_drafts__promotion_id" ON "capacity_deal_drafts"("promotion_id");
CREATE INDEX IF NOT EXISTS "ix_capacity_deal_drafts__approval_request_id" ON "capacity_deal_drafts"("approval_request_id");

CREATE INDEX IF NOT EXISTS "ix_loyalty_campaigns__kind__status__starts_at" ON "loyalty_campaigns"("kind", "status", "starts_at");
CREATE INDEX IF NOT EXISTS "ix_loyalty_campaigns__cancelled_by" ON "loyalty_campaigns"("cancelled_by");
CREATE INDEX IF NOT EXISTS "ix_company_credit_limits__uplift_mode_set_by" ON "company_credit_limits"("uplift_mode_set_by");
CREATE INDEX IF NOT EXISTS "ix_company_credit_limit_versions__base_version_id" ON "company_credit_limit_versions"("base_version_id");
CREATE INDEX IF NOT EXISTS "ix_company_credit_limit_versions__origin" ON "company_credit_limit_versions"("origin");
CREATE INDEX IF NOT EXISTS "ix_promotions__origin" ON "promotions"("origin");

-- AddForeignKey
ALTER TABLE "reward_catalog_items" ADD CONSTRAINT "fk_reward_catalog_items__promotion_id" FOREIGN KEY ("promotion_id") REFERENCES "promotions"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "reward_catalog_items" ADD CONSTRAINT "fk_reward_catalog_items__created_by" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "reward_catalog_items" ADD CONSTRAINT "fk_reward_catalog_items__updated_by" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "reward_redemptions" ADD CONSTRAINT "fk_reward_redemptions__user_id" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "reward_redemptions" ADD CONSTRAINT "fk_reward_redemptions__item_id" FOREIGN KEY ("item_id") REFERENCES "reward_catalog_items"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "reward_redemptions" ADD CONSTRAINT "fk_reward_redemptions__points_entry_id" FOREIGN KEY ("points_entry_id") REFERENCES "points_ledger"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "reward_redemptions" ADD CONSTRAINT "fk_reward_redemptions__reversal_entry_id" FOREIGN KEY ("reversal_entry_id") REFERENCES "points_ledger"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "reward_redemptions" ADD CONSTRAINT "fk_reward_redemptions__coupon_code_id" FOREIGN KEY ("coupon_code_id") REFERENCES "coupon_codes"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "reward_redemptions" ADD CONSTRAINT "fk_reward_redemptions__used_order_id" FOREIGN KEY ("used_order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "reward_redemptions" ADD CONSTRAINT "fk_reward_redemptions__cancelled_by" FOREIGN KEY ("cancelled_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "tier_perk_grants" ADD CONSTRAINT "fk_tier_perk_grants__user_id" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "tier_perk_grants" ADD CONSTRAINT "fk_tier_perk_grants__redemption_id" FOREIGN KEY ("redemption_id") REFERENCES "reward_redemptions"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "capacity_deal_drafts" ADD CONSTRAINT "fk_capacity_deal_drafts__product_type_id" FOREIGN KEY ("product_type_id") REFERENCES "product_types"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "capacity_deal_drafts" ADD CONSTRAINT "fk_capacity_deal_drafts__promotion_id" FOREIGN KEY ("promotion_id") REFERENCES "promotions"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "capacity_deal_drafts" ADD CONSTRAINT "fk_capacity_deal_drafts__approval_request_id" FOREIGN KEY ("approval_request_id") REFERENCES "approval_requests"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "loyalty_campaigns" ADD CONSTRAINT "fk_loyalty_campaigns__cancelled_by" FOREIGN KEY ("cancelled_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "company_credit_limits" ADD CONSTRAINT "fk_company_credit_limits__uplift_mode_set_by" FOREIGN KEY ("uplift_mode_set_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "company_credit_limit_versions" ADD CONSTRAINT "fk_company_credit_limit_versions__base_version_id" FOREIGN KEY ("base_version_id") REFERENCES "company_credit_limit_versions"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- =====================================================================================================
-- Hand-written: value checks, idempotency keys, append-only guard
-- =====================================================================================================

-- --- catalogue items (D-498) ---------------------------------------------------------------------------
ALTER TABLE reward_catalog_items
  ADD CONSTRAINT ck_reward_catalog_items__code CHECK (code ~ '^[a-z0-9_]{3,40}$'),
  ADD CONSTRAINT ck_reward_catalog_items__cost_points CHECK (cost_points BETWEEN 1 AND 100000),
  ADD CONSTRAINT ck_reward_catalog_items__validity_days CHECK (validity_days BETWEEN 7 AND 365),
  ADD CONSTRAINT ck_reward_catalog_items__window CHECK (active_to IS NULL OR active_to > active_from),
  ADD CONSTRAINT ck_reward_catalog_items__name CHECK (jsonb_typeof(name) = 'object' AND (name ->> 'th') IS NOT NULL);
-- Two active items never share a place in the list.
CREATE UNIQUE INDEX IF NOT EXISTS "ux_reward_catalog_items__sort_order__active" ON "reward_catalog_items" ("sort_order")
  WHERE ("status" = 'active'::reward_item_status);

-- --- redemptions (D-498, D-500) ------------------------------------------------------------------------
ALTER TABLE reward_redemptions
  ADD CONSTRAINT ck_reward_redemptions__points_spent CHECK (points_spent >= 0),
  ADD CONSTRAINT ck_reward_redemptions__source_entry CHECK ((source = 'catalogue') = (points_entry_id IS NOT NULL)),
  ADD CONSTRAINT ck_reward_redemptions__perk_free CHECK (source = 'catalogue' OR points_spent = 0),
  ADD CONSTRAINT ck_reward_redemptions__cancelled CHECK (
    status <> 'cancelled' OR source <> 'catalogue' OR reversal_entry_id IS NOT NULL
  ),
  ADD CONSTRAINT ck_reward_redemptions__used CHECK (status <> 'used' OR used_at IS NOT NULL),
  ADD CONSTRAINT ck_reward_redemptions__perk_period CHECK (
    perk_period IS NULL OR perk_period ~ '^[0-9]{4}-Q[1-4]$'
  );
-- Append-only: only the status-transition columns may change, and a finished redemption never moves again.
CREATE OR REPLACE FUNCTION reward_redemptions_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'reward_redemptions are append-only' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.user_id <> OLD.user_id OR NEW.item_id <> OLD.item_id OR NEW.source <> OLD.source
     OR NEW.points_spent <> OLD.points_spent OR NEW.baht_value <> OLD.baht_value
     OR NEW.points_entry_id IS DISTINCT FROM OLD.points_entry_id OR NEW.coupon_code_id <> OLD.coupon_code_id
     OR NEW.expires_at <> OLD.expires_at OR NEW.item_snapshot <> OLD.item_snapshot
     OR NEW.created_at <> OLD.created_at OR NEW.public_id <> OLD.public_id
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.perk_period IS DISTINCT FROM OLD.perk_period THEN
    RAISE EXCEPTION 'reward_redemptions: only status columns may change' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status <> 'issued' AND NEW.status <> OLD.status THEN
    RAISE EXCEPTION 'reward_redemptions: % is final', OLD.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_reward_redemptions_guard ON reward_redemptions;
CREATE TRIGGER trg_reward_redemptions_guard BEFORE UPDATE OR DELETE ON reward_redemptions
  FOR EACH ROW EXECUTE FUNCTION reward_redemptions_guard();

-- --- tier perks: one per user × tier × quarter × perk (D-500) ------------------------------------------
ALTER TABLE tier_perk_grants
  ADD CONSTRAINT ck_tier_perk_grants__period CHECK (period ~ '^[0-9]{4}-Q[1-4]$'),
  ADD CONSTRAINT ck_tier_perk_grants__perk_code CHECK (perk_code ~ '^[a-z_]{3,40}$');

-- --- capacity deals (D-502) ----------------------------------------------------------------------------
ALTER TABLE capacity_deal_drafts
  ADD CONSTRAINT ck_capacity_deal_drafts__free_pct CHECK (free_pct BETWEEN 0 AND 100),
  ADD CONSTRAINT ck_capacity_deal_drafts__week_start CHECK (EXTRACT(ISODOW FROM week_start) = 1);

-- --- admin campaigns (D-499): no customer, a reason; the multiplier bound of P2 is kept ---------------
ALTER TABLE loyalty_campaigns
  ADD CONSTRAINT ck_loyalty_campaigns__admin_rule CHECK (
    kind <> 'admin_rule' OR (user_id IS NULL AND reason IS NOT NULL AND name IS NOT NULL)
  ),
  ADD CONSTRAINT ck_loyalty_campaigns__audience_version CHECK (
    audience IS NULL OR audience_schema_version = 2
  );

-- --- credit-limit versions (D-501): a request version has no base, an uplift version has one ---------------
ALTER TABLE company_credit_limit_versions
  ADD CONSTRAINT ck_company_credit_limit_versions__origin_base CHECK (
    (origin = 'request') = (base_version_id IS NULL)
  ),
  ADD CONSTRAINT ck_company_credit_limit_versions__uplift_factor CHECK (
    uplift_factor IS NULL OR (uplift_factor >= 1 AND uplift_factor <= 5)
  );

-- --- orders: a priority flag always says why (D-497, D-500) --------------------------------------------
ALTER TABLE orders
  ADD CONSTRAINT ck_orders__priority_reason CHECK (
    (priority_production = (priority_reason IS NOT NULL))
    AND (priority_reason IS NULL OR priority_reason IN ('free_rush', 'platinum_slot'))
  );

-- --- ledger: one catalogue redeem and one reversal per redemption (D-498) -----------------------------
CREATE UNIQUE INDEX IF NOT EXISTS "ux_points_ledger__reward_redemption" ON "points_ledger" ("entry_type", (("meta" ->> 'rewardRedemptionId')))
  WHERE ("entry_type" = ANY (ARRAY['redeem'::points_entry_type, 'redeem_reversal'::points_entry_type])
         AND ("meta" ->> 'rewardRedemptionId') IS NOT NULL);

-- =====================================================================================================
-- DOWN (manual; Prisma has no down migrations), in this order, then 20270101000007's DOWN:
--   DROP INDEX IF EXISTS "ux_points_ledger__reward_redemption";
--   ALTER TABLE orders DROP CONSTRAINT IF EXISTS ck_orders__priority_reason,
--     DROP COLUMN IF EXISTS priority_reason, DROP COLUMN IF EXISTS priority_production;
--   DROP TABLE IF EXISTS capacity_deal_drafts;
--   DROP TABLE IF EXISTS tier_perk_grants;
--   DROP TRIGGER IF EXISTS trg_reward_redemptions_guard ON reward_redemptions;
--   DROP FUNCTION IF EXISTS reward_redemptions_guard();
--   DROP TABLE IF EXISTS reward_redemptions;
--   DROP TABLE IF EXISTS reward_catalog_items;   -- the backing system promotions stay (hidden, `origin = system`)
--   DROP INDEX IF EXISTS ix_promotions__origin; ALTER TABLE promotions DROP COLUMN IF EXISTS origin;
--   ALTER TABLE company_credit_limit_versions DROP CONSTRAINT IF EXISTS ck_company_credit_limit_versions__origin_base,
--     DROP CONSTRAINT IF EXISTS ck_company_credit_limit_versions__uplift_factor,
--     DROP COLUMN IF EXISTS above_cap_target, DROP COLUMN IF EXISTS company_spend_12m, DROP COLUMN IF EXISTS company_tier,
--     DROP COLUMN IF EXISTS uplift_factor, DROP COLUMN IF EXISTS base_version_id, DROP COLUMN IF EXISTS origin;
--     -- uplift versions stay as plain approved versions; supersede them with a `request` version first if needed
--   ALTER TABLE company_credit_limits DROP COLUMN IF EXISTS uplift_mode_set_at, DROP COLUMN IF EXISTS uplift_mode_set_by,
--     DROP COLUMN IF EXISTS uplift_mode_reason, DROP COLUMN IF EXISTS uplift_mode;
--   ALTER TABLE loyalty_campaigns DROP CONSTRAINT IF EXISTS ck_loyalty_campaigns__admin_rule,
--     DROP CONSTRAINT IF EXISTS ck_loyalty_campaigns__audience_version, DROP COLUMN IF EXISTS row_version,
--     DROP COLUMN IF EXISTS cancelled_by, DROP COLUMN IF EXISTS audience_schema_version, DROP COLUMN IF EXISTS audience,
--     DROP COLUMN IF EXISTS product_type_codes, DROP COLUMN IF EXISTS name;
--   -- admin_rule campaign rows must be deleted (or their kind changed) before the CHECK is dropped and the code rolled back
-- =====================================================================================================
