-- Loyalty P2 — engagement, lifecycle, segments, analytics (PLAN §2.2, §2.3, §3.5.5, §6; plans/P2-PLAN.md §3.2;
-- API-CHANGES-P2.md; D-488…D-495).
-- * Ledger: the sign check and the one-off index cover the P2 earn types; one photo reward per review, one survey
--   reward per survey instance, one first-order bonus per account, one win-back bonus per inactivity cycle; an index on
--   the moment an earning counts in the liability (D-488: coalesce(available_at, created_at)).
-- * `reorder_reminders` (one per SKU cycle, D-492) and `loyalty_campaigns` (×1.5 on `earn_order` for a reorder of the
--   reminded SKU within 7 days; one campaign per reminder).
-- * Surveys (D-491): versioned templates of 3–5 questions (one published per trigger, published rows immutable),
--   instances (once per user × template × trigger key) and append-only responses.
-- * `order_review_photos` (≤ 4 per review), `showcase_consents` (one open or approved per customer),
--   `customer_profiles.data_confirmed_at` (D-490 data refresh).
-- * `promotions.conditions_schema_version` / `display_schema_version` ∈ {1, 2} (D-494).
-- Uses the enum values committed by 20270101000005_loyalty_p2_entry_types.

-- CreateEnum
CREATE TYPE "loyalty_campaign_kind" AS ENUM ('reorder_bonus', 'winback', 'admin');
CREATE TYPE "loyalty_campaign_status" AS ENUM ('active', 'ended', 'cancelled');
CREATE TYPE "reorder_reminder_status" AS ENUM ('scheduled', 'sent', 'skipped', 'converted', 'expired');
CREATE TYPE "survey_trigger" AS ENUM ('post_delivery', 'quarterly');
CREATE TYPE "survey_template_status" AS ENUM ('draft', 'published', 'retired');
CREATE TYPE "survey_instance_status" AS ENUM ('open', 'seen', 'completed', 'dismissed', 'expired');
CREATE TYPE "showcase_consent_status" AS ENUM ('requested', 'approved', 'rejected', 'withdrawn');

-- AlterTable
ALTER TABLE "customer_profiles" ADD COLUMN     "data_confirmed_at" TIMESTAMPTZ(6);

-- CreateTable
CREATE TABLE "reorder_reminders" (
    "id" BIGINT GENERATED ALWAYS AS IDENTITY,
    "public_id" UUID NOT NULL DEFAULT uuidv7(),
    "sku_key" TEXT NOT NULL,
    "last_order_id" BIGINT NOT NULL,
    "customer_user_id" BIGINT NOT NULL,
    "company_id" BIGINT,
    "product_type_id" BIGINT NOT NULL,
    "order_count" INTEGER NOT NULL,
    "avg_daily_usage" DECIMAL(12,4) NOT NULL,
    "cover_days" INTEGER NOT NULL,
    "predicted_stock_out_on" DATE NOT NULL,
    "remind_on" DATE NOT NULL,
    "status" "reorder_reminder_status" NOT NULL DEFAULT 'scheduled',
    "skip_reason" TEXT,
    "sent_at" TIMESTAMPTZ(6),
    "converted_order_id" BIGINT,
    "setting_version_id" BIGINT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pk_reorder_reminders" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "loyalty_campaigns" (
    "id" BIGINT GENERATED ALWAYS AS IDENTITY,
    "public_id" UUID NOT NULL DEFAULT uuidv7(),
    "user_id" BIGINT,
    "kind" "loyalty_campaign_kind" NOT NULL,
    "multiplier" DECIMAL(4,2) NOT NULL,
    "applies_to" TEXT NOT NULL DEFAULT 'earn_order',
    "sku_key" TEXT,
    "reorder_reminder_id" BIGINT,
    "starts_at" TIMESTAMPTZ(6) NOT NULL,
    "ends_at" TIMESTAMPTZ(6) NOT NULL,
    "status" "loyalty_campaign_status" NOT NULL DEFAULT 'active',
    "reason" TEXT,
    "setting_version_id" BIGINT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" BIGINT,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pk_loyalty_campaigns" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "survey_templates" (
    "id" BIGINT GENERATED ALWAYS AS IDENTITY,
    "public_id" UUID NOT NULL DEFAULT uuidv7(),
    "code" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "trigger" "survey_trigger" NOT NULL,
    "status" "survey_template_status" NOT NULL DEFAULT 'draft',
    "title" JSONB NOT NULL,
    "questions" JSONB NOT NULL,
    "reward_enabled" BOOLEAN NOT NULL DEFAULT true,
    "published_at" TIMESTAMPTZ(6),
    "retired_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" BIGINT,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "row_version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "pk_survey_templates" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "survey_instances" (
    "id" BIGINT GENERATED ALWAYS AS IDENTITY,
    "public_id" UUID NOT NULL DEFAULT uuidv7(),
    "template_id" BIGINT NOT NULL,
    "user_id" BIGINT NOT NULL,
    "order_id" BIGINT,
    "trigger_key" TEXT NOT NULL,
    "status" "survey_instance_status" NOT NULL DEFAULT 'open',
    "opened_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "seen_at" TIMESTAMPTZ(6),
    "completed_at" TIMESTAMPTZ(6),
    "dismissed_at" TIMESTAMPTZ(6),
    "expires_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "pk_survey_instances" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "survey_responses" (
    "instance_id" BIGINT NOT NULL,
    "answers" JSONB NOT NULL,
    "submitted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pk_survey_responses" PRIMARY KEY ("instance_id")
);

-- CreateTable
CREATE TABLE "order_review_photos" (
    "id" BIGINT GENERATED ALWAYS AS IDENTITY,
    "review_id" BIGINT NOT NULL,
    "file_id" BIGINT NOT NULL,
    "sort" SMALLINT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pk_order_review_photos" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "showcase_consents" (
    "id" BIGINT GENERATED ALWAYS AS IDENTITY,
    "public_id" UUID NOT NULL DEFAULT uuidv7(),
    "user_id" BIGINT NOT NULL,
    "company_id" BIGINT,
    "scope" TEXT[],
    "status" "showcase_consent_status" NOT NULL DEFAULT 'requested',
    "consent_text_version" TEXT NOT NULL,
    "approval_request_id" BIGINT,
    "requested_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_at" TIMESTAMPTZ(6),
    "decided_by" BIGINT,
    "withdrawn_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "row_version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "pk_showcase_consents" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ux_reorder_reminders__public_id" ON "reorder_reminders"("public_id");
CREATE UNIQUE INDEX "ux_reorder_reminders__sku_key__last_order_id" ON "reorder_reminders"("sku_key", "last_order_id");
CREATE INDEX "ix_reorder_reminders__status__remind_on" ON "reorder_reminders"("status", "remind_on");
CREATE INDEX "ix_reorder_reminders__last_order_id" ON "reorder_reminders"("last_order_id");
CREATE INDEX "ix_reorder_reminders__customer_user_id" ON "reorder_reminders"("customer_user_id");
CREATE INDEX "ix_reorder_reminders__company_id" ON "reorder_reminders"("company_id");
CREATE INDEX "ix_reorder_reminders__product_type_id" ON "reorder_reminders"("product_type_id");
CREATE INDEX "ix_reorder_reminders__converted_order_id" ON "reorder_reminders"("converted_order_id");

CREATE UNIQUE INDEX "ux_loyalty_campaigns__public_id" ON "loyalty_campaigns"("public_id");
CREATE UNIQUE INDEX "ux_loyalty_campaigns__reorder_reminder_id" ON "loyalty_campaigns"("reorder_reminder_id");
CREATE INDEX "ix_loyalty_campaigns__user_id__status" ON "loyalty_campaigns"("user_id", "status");
CREATE INDEX "ix_loyalty_campaigns__status__ends_at" ON "loyalty_campaigns"("status", "ends_at");
CREATE INDEX "ix_loyalty_campaigns__created_by" ON "loyalty_campaigns"("created_by");

CREATE UNIQUE INDEX "ux_survey_templates__public_id" ON "survey_templates"("public_id");
CREATE UNIQUE INDEX "ux_survey_templates__code__version" ON "survey_templates"("code", "version");
CREATE UNIQUE INDEX "ux_survey_templates__trigger__published" ON "survey_templates"("trigger") WHERE ("status" = 'published'::survey_template_status);
CREATE INDEX "ix_survey_templates__created_by" ON "survey_templates"("created_by");

CREATE UNIQUE INDEX "ux_survey_instances__public_id" ON "survey_instances"("public_id");
CREATE UNIQUE INDEX "ux_survey_instances__user_id__template_id__trigger_key" ON "survey_instances"("user_id", "template_id", "trigger_key");
CREATE INDEX "ix_survey_instances__user_id__status" ON "survey_instances"("user_id", "status");
CREATE INDEX "ix_survey_instances__template_id" ON "survey_instances"("template_id");
CREATE INDEX "ix_survey_instances__order_id" ON "survey_instances"("order_id");
CREATE INDEX "ix_survey_instances__status__expires_at" ON "survey_instances"("status", "expires_at");

CREATE UNIQUE INDEX "ux_order_review_photos__review_id__file_id" ON "order_review_photos"("review_id", "file_id");
CREATE INDEX "ix_order_review_photos__file_id" ON "order_review_photos"("file_id");

CREATE UNIQUE INDEX "ux_showcase_consents__public_id" ON "showcase_consents"("public_id");
CREATE UNIQUE INDEX "ux_showcase_consents__user_id__open" ON "showcase_consents"("user_id") WHERE ("status" = ANY (ARRAY['requested'::showcase_consent_status, 'approved'::showcase_consent_status]));
CREATE INDEX "ix_showcase_consents__user_id" ON "showcase_consents"("user_id");
CREATE INDEX "ix_showcase_consents__company_id" ON "showcase_consents"("company_id");
CREATE INDEX "ix_showcase_consents__decided_by" ON "showcase_consents"("decided_by");
CREATE INDEX "ix_showcase_consents__status" ON "showcase_consents"("status");

-- AddForeignKey
ALTER TABLE "reorder_reminders" ADD CONSTRAINT "fk_reorder_reminders__last_order_id" FOREIGN KEY ("last_order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "reorder_reminders" ADD CONSTRAINT "fk_reorder_reminders__customer_user_id" FOREIGN KEY ("customer_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "reorder_reminders" ADD CONSTRAINT "fk_reorder_reminders__company_id" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "reorder_reminders" ADD CONSTRAINT "fk_reorder_reminders__product_type_id" FOREIGN KEY ("product_type_id") REFERENCES "product_types"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "reorder_reminders" ADD CONSTRAINT "fk_reorder_reminders__converted_order_id" FOREIGN KEY ("converted_order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "loyalty_campaigns" ADD CONSTRAINT "fk_loyalty_campaigns__user_id" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "loyalty_campaigns" ADD CONSTRAINT "fk_loyalty_campaigns__reorder_reminder_id" FOREIGN KEY ("reorder_reminder_id") REFERENCES "reorder_reminders"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "loyalty_campaigns" ADD CONSTRAINT "fk_loyalty_campaigns__created_by" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "survey_templates" ADD CONSTRAINT "fk_survey_templates__created_by" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "survey_instances" ADD CONSTRAINT "fk_survey_instances__template_id" FOREIGN KEY ("template_id") REFERENCES "survey_templates"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "survey_instances" ADD CONSTRAINT "fk_survey_instances__user_id" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "survey_instances" ADD CONSTRAINT "fk_survey_instances__order_id" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "survey_responses" ADD CONSTRAINT "fk_survey_responses__instance_id" FOREIGN KEY ("instance_id") REFERENCES "survey_instances"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "order_review_photos" ADD CONSTRAINT "fk_order_review_photos__review_id" FOREIGN KEY ("review_id") REFERENCES "order_reviews"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "order_review_photos" ADD CONSTRAINT "fk_order_review_photos__file_id" FOREIGN KEY ("file_id") REFERENCES "file_objects"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "showcase_consents" ADD CONSTRAINT "fk_showcase_consents__user_id" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "showcase_consents" ADD CONSTRAINT "fk_showcase_consents__company_id" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "showcase_consents" ADD CONSTRAINT "fk_showcase_consents__decided_by" FOREIGN KEY ("decided_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- =====================================================================================================
-- Hand-written: ledger guards, value checks, immutability and append-only triggers
-- =====================================================================================================

-- --- earnings are positive (widened for the P2 earn types; historical rows are unaffected) -----------
ALTER TABLE points_ledger DROP CONSTRAINT ck_points_ledger__sign;
ALTER TABLE points_ledger
  ADD CONSTRAINT ck_points_ledger__sign CHECK (
    CASE
      WHEN entry_type IN ('earn_order', 'earn_signup', 'earn_line_link', 'earn_review', 'earn_referral', 'earn_bonus',
                          'earn_identity_link', 'earn_phone_verified', 'earn_profile_completed', 'earn_tax_profile',
                          'earn_address', 'earn_brand_kit', 'earn_first_design', 'earn_team_invite',
                          'earn_packaging_profile', 'earn_line_oa_friend', 'earn_review_photo', 'earn_first_sample',
                          'earn_survey', 'earn_showcase_consent', 'earn_data_refresh', 'redeem_reversal')
        THEN points > 0
      WHEN entry_type IN ('redeem', 'reversal_claim_refund', 'expire') THEN points < 0
      ELSE TRUE
    END
  );

-- --- one-off rewards: first sample and showcase consent once per account (D-490) ----------------------
DROP INDEX "ux_points_ledger__one_off_rewards";
CREATE UNIQUE INDEX "ux_points_ledger__one_off_rewards"
  ON "points_ledger" ("user_id", "entry_type", (COALESCE("meta" ->> 'provider', '')))
  WHERE ("entry_type" = ANY (ARRAY[
    'earn_signup'::points_entry_type, 'earn_line_link'::points_entry_type, 'earn_identity_link'::points_entry_type,
    'earn_phone_verified'::points_entry_type, 'earn_profile_completed'::points_entry_type,
    'earn_tax_profile'::points_entry_type, 'earn_address'::points_entry_type, 'earn_brand_kit'::points_entry_type,
    'earn_first_design'::points_entry_type, 'earn_team_invite'::points_entry_type,
    'earn_packaging_profile'::points_entry_type, 'earn_line_oa_friend'::points_entry_type,
    'earn_first_sample'::points_entry_type, 'earn_showcase_consent'::points_entry_type
  ]));

-- --- once per review / survey instance / account / inactivity cycle (D-490, D-491, D-493) ------------
CREATE UNIQUE INDEX "ux_points_ledger__review_photo_reward" ON "points_ledger" ("review_id")
  WHERE ("entry_type" = 'earn_review_photo'::points_entry_type);
CREATE UNIQUE INDEX "ux_points_ledger__survey_reward" ON "points_ledger" ((("meta" ->> 'surveyInstanceId')))
  WHERE ("entry_type" = 'earn_survey'::points_entry_type);
CREATE UNIQUE INDEX "ux_points_ledger__first_order_bonus" ON "points_ledger" ("user_id")
  WHERE ("entry_type" = 'earn_bonus'::points_entry_type AND ("meta" ->> 'reason') = 'first_order');
CREATE UNIQUE INDEX "ux_points_ledger__winback_bonus" ON "points_ledger" ("user_id", (("meta" ->> 'cycle')))
  WHERE ("entry_type" = 'earn_bonus'::points_entry_type AND ("meta" ->> 'reason') = 'winback');
-- A survey reward names its instance; a P2 bonus names its reason.
ALTER TABLE points_ledger
  ADD CONSTRAINT ck_points_ledger__survey_instance CHECK (
    entry_type <> 'earn_survey' OR (meta ->> 'surveyInstanceId') IS NOT NULL
  );

-- --- the moment an earning counts in the liability (D-488) ---------------------------------------------
-- Every earn_* type at this point, listed: an enum-to-text cast (`entry_type::text LIKE 'earn%'`) is not immutable
-- and PostgreSQL refuses it in an index predicate (42P17).
CREATE INDEX "ix_points_ledger__earn_available" ON "points_ledger" ((COALESCE("available_at", "created_at")))
  WHERE ("entry_type" = ANY (ARRAY[
    'earn_order'::points_entry_type, 'earn_signup'::points_entry_type, 'earn_line_link'::points_entry_type,
    'earn_review'::points_entry_type, 'earn_referral'::points_entry_type, 'earn_bonus'::points_entry_type,
    'earn_identity_link'::points_entry_type, 'earn_phone_verified'::points_entry_type,
    'earn_profile_completed'::points_entry_type, 'earn_tax_profile'::points_entry_type,
    'earn_address'::points_entry_type, 'earn_brand_kit'::points_entry_type, 'earn_first_design'::points_entry_type,
    'earn_team_invite'::points_entry_type, 'earn_packaging_profile'::points_entry_type,
    'earn_line_oa_friend'::points_entry_type, 'earn_review_photo'::points_entry_type,
    'earn_first_sample'::points_entry_type, 'earn_survey'::points_entry_type,
    'earn_showcase_consent'::points_entry_type, 'earn_data_refresh'::points_entry_type
  ]));

-- --- reorder reminders (D-492) -------------------------------------------------------------------------
ALTER TABLE reorder_reminders
  ADD CONSTRAINT ck_reorder_reminders__cover_days CHECK (cover_days >= 1),
  ADD CONSTRAINT ck_reorder_reminders__order_count CHECK (order_count >= 2),
  ADD CONSTRAINT ck_reorder_reminders__avg_daily_usage CHECK (avg_daily_usage > 0),
  ADD CONSTRAINT ck_reorder_reminders__remind_on CHECK (remind_on <= predicted_stock_out_on),
  ADD CONSTRAINT ck_reorder_reminders__sent CHECK (
    (status NOT IN ('sent', 'converted') OR sent_at IS NOT NULL) AND (status <> 'scheduled' OR sent_at IS NULL)
  ),
  ADD CONSTRAINT ck_reorder_reminders__skip_reason CHECK ((status = 'skipped') = (skip_reason IS NOT NULL));

-- --- loyalty campaigns (D-492, D-495) ------------------------------------------------------------------
ALTER TABLE loyalty_campaigns
  ADD CONSTRAINT ck_loyalty_campaigns__multiplier CHECK (multiplier > 1 AND multiplier <= 5),
  ADD CONSTRAINT ck_loyalty_campaigns__applies_to CHECK (applies_to = 'earn_order'),
  ADD CONSTRAINT ck_loyalty_campaigns__window CHECK (ends_at > starts_at),
  ADD CONSTRAINT ck_loyalty_campaigns__reorder_bonus CHECK (
    kind <> 'reorder_bonus' OR (user_id IS NOT NULL AND sku_key IS NOT NULL AND reorder_reminder_id IS NOT NULL)
  );

-- --- surveys (D-491) -----------------------------------------------------------------------------------
ALTER TABLE survey_templates
  ADD CONSTRAINT ck_survey_templates__questions CHECK (
    jsonb_typeof(questions) = 'array' AND jsonb_array_length(questions) BETWEEN 3 AND 5),
  ADD CONSTRAINT ck_survey_templates__title CHECK (jsonb_typeof(title) = 'object' AND (title ->> 'th') IS NOT NULL),
  ADD CONSTRAINT ck_survey_templates__version CHECK (version >= 1),
  ADD CONSTRAINT ck_survey_templates__published CHECK ((status = 'draft') = (published_at IS NULL));

-- A published (or retired) template never changes: only published → retired, with its date.
CREATE OR REPLACE FUNCTION tg_survey_templates__immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'a published survey template is never deleted' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'draft' THEN RETURN NEW; END IF;
  IF (NEW.code, NEW.version, NEW.trigger, NEW.title, NEW.questions, NEW.reward_enabled, NEW.published_at,
      NEW.created_at, NEW.created_by)
     IS DISTINCT FROM
     (OLD.code, OLD.version, OLD.trigger, OLD.title, OLD.questions, OLD.reward_enabled, OLD.published_at,
      OLD.created_at, OLD.created_by)
     OR NOT (NEW.status = OLD.status OR (OLD.status = 'published' AND NEW.status = 'retired')) THEN
    RAISE EXCEPTION 'survey template % is published: only retiring it is allowed', OLD.public_id
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER tg_survey_templates__immutable BEFORE UPDATE OR DELETE ON survey_templates
  FOR EACH ROW EXECUTE FUNCTION tg_survey_templates__immutable();

ALTER TABLE survey_instances
  ADD CONSTRAINT ck_survey_instances__expires CHECK (expires_at > opened_at),
  ADD CONSTRAINT ck_survey_instances__completed CHECK ((status = 'completed') = (completed_at IS NOT NULL));

ALTER TABLE survey_responses
  ADD CONSTRAINT ck_survey_responses__answers CHECK (jsonb_typeof(answers) = 'object');

CREATE OR REPLACE FUNCTION tg_survey_responses__append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'survey_responses are append-only' USING ERRCODE = 'restrict_violation';
END
$$;
CREATE TRIGGER tg_survey_responses__append_only BEFORE UPDATE OR DELETE ON survey_responses
  FOR EACH ROW EXECUTE FUNCTION tg_survey_responses__append_only();

-- --- review photos: at most 4 per review (D-490) -------------------------------------------------------
ALTER TABLE order_review_photos ADD CONSTRAINT ck_order_review_photos__sort CHECK (sort BETWEEN 0 AND 3);
CREATE OR REPLACE FUNCTION tg_order_review_photos__limit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM order_reviews WHERE id = NEW.review_id FOR UPDATE;
  IF (SELECT count(*) FROM order_review_photos WHERE review_id = NEW.review_id) >= 4 THEN
    RAISE EXCEPTION 'a review has at most 4 photos' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER tg_order_review_photos__limit BEFORE INSERT ON order_review_photos
  FOR EACH ROW EXECUTE FUNCTION tg_order_review_photos__limit();

-- --- showcase consents (D-490) -------------------------------------------------------------------------
ALTER TABLE showcase_consents
  ADD CONSTRAINT ck_showcase_consents__scope CHECK (
    scope IS NOT NULL AND cardinality(scope) BETWEEN 1 AND 4
    AND scope <@ ARRAY['brand_name', 'logo', 'packaging_photos', 'review_quote']::text[]),
  ADD CONSTRAINT ck_showcase_consents__decided CHECK (
    status NOT IN ('approved', 'rejected') OR decided_at IS NOT NULL),
  ADD CONSTRAINT ck_showcase_consents__withdrawn CHECK ((status = 'withdrawn') = (withdrawn_at IS NOT NULL));

-- --- promotions: conditions and display schema versions 1 and 2 (D-494) --------------------------------
-- Replaces the `> 0` check of 20270101000004.
ALTER TABLE promotions
  DROP CONSTRAINT IF EXISTS ck_promotions__display_schema_version,
  ADD CONSTRAINT ck_promotions__conditions_schema_version CHECK (conditions_schema_version IN (1, 2)),
  ADD CONSTRAINT ck_promotions__display_schema_version CHECK (display_schema_version IN (1, 2));


-- =====================================================================================================
-- DOWN (manual; Prisma has no down migrations). Run only before any P2 reward, survey, reminder or campaign was
-- written; the enum values of 20270101000005 stay (unused).
-- =====================================================================================================
-- ALTER TABLE promotions DROP CONSTRAINT ck_promotions__display_schema_version;
-- ALTER TABLE promotions ADD CONSTRAINT ck_promotions__display_schema_version CHECK (display_schema_version > 0);
-- ALTER TABLE promotions DROP CONSTRAINT ck_promotions__conditions_schema_version;
-- DROP TABLE showcase_consents;
-- DROP TRIGGER tg_order_review_photos__limit ON order_review_photos; DROP FUNCTION tg_order_review_photos__limit();
-- DROP TABLE order_review_photos;
-- DROP TRIGGER tg_survey_responses__append_only ON survey_responses; DROP FUNCTION tg_survey_responses__append_only();
-- DROP TABLE survey_responses;
-- DROP TABLE survey_instances;
-- DROP TRIGGER tg_survey_templates__immutable ON survey_templates; DROP FUNCTION tg_survey_templates__immutable();
-- DROP TABLE survey_templates;
-- DROP TABLE loyalty_campaigns;
-- DROP TABLE reorder_reminders;
-- DROP INDEX ix_points_ledger__earn_available;
-- ALTER TABLE points_ledger DROP CONSTRAINT ck_points_ledger__survey_instance;
-- DROP INDEX ux_points_ledger__winback_bonus; DROP INDEX ux_points_ledger__first_order_bonus;
-- DROP INDEX ux_points_ledger__survey_reward; DROP INDEX ux_points_ledger__review_photo_reward;
-- DROP INDEX ux_points_ledger__one_off_rewards;
-- CREATE UNIQUE INDEX ux_points_ledger__one_off_rewards ON points_ledger (user_id, entry_type, (COALESCE(meta ->> 'provider', '')))
--   WHERE (entry_type = ANY (ARRAY[ … the twelve P1 types of 20270101000003 … ]));
-- ALTER TABLE points_ledger DROP CONSTRAINT ck_points_ledger__sign;
-- ALTER TABLE points_ledger ADD CONSTRAINT ck_points_ledger__sign CHECK ( … the P1 list of 20270101000003 … );
-- ALTER TABLE customer_profiles DROP COLUMN data_confirmed_at;
-- DROP TYPE showcase_consent_status; DROP TYPE survey_instance_status; DROP TYPE survey_template_status;
-- DROP TYPE survey_trigger; DROP TYPE reorder_reminder_status; DROP TYPE loyalty_campaign_status;
-- DROP TYPE loyalty_campaign_kind;
