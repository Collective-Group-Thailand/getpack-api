-- Promotions P1.5 — the deals surface (PLAN §3.5, §7 Phase 1.5; API-CHANGES-P15.md; D-481, D-484, D-486).
-- * `promotions.visibility` (public | unlisted | hidden, default hidden: every existing promotion stays off the store),
--   `display` jsonb + `display_schema_version` (headline / subline / badge / terms per locale, featured), `slug`
--   (unique among non-hidden promotions), `hero_image_file_id` (published image through the files pipeline) and
--   `system_key` (promotions the system owns, e.g. the quote-recovery free-shipping coupon of D-484).
-- * `coupon_codes.expires_at`: a code's own validity (the D-484 coupon is valid 7 days from issue).
-- * `promotion_ref_attributions`: an agent's `?ref=` code seen on a deal (session or customer, first/last seen).
-- * `promotion_daily_stats`: views of a deal page per Bangkok day (report column).
-- * `quote_recovery_states`: per quotation, the reminders sent (max 2), the coupon issued and why it stopped.

-- CreateEnum
CREATE TYPE "promotion_visibility" AS ENUM ('public', 'unlisted', 'hidden');

-- AlterTable
ALTER TABLE "promotions" ADD COLUMN     "visibility" "promotion_visibility" NOT NULL DEFAULT 'hidden',
ADD COLUMN     "display" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "display_schema_version" SMALLINT NOT NULL DEFAULT 1,
ADD COLUMN     "slug" TEXT,
ADD COLUMN     "hero_image_file_id" BIGINT,
ADD COLUMN     "system_key" TEXT;

-- AlterTable
ALTER TABLE "coupon_codes" ADD COLUMN     "expires_at" TIMESTAMPTZ(6);

-- CreateTable
CREATE TABLE "promotion_ref_attributions" (
    "id" BIGINT GENERATED ALWAYS AS IDENTITY,
    "public_id" UUID NOT NULL DEFAULT uuidv7(),
    "promotion_id" BIGINT,
    "agent_id" BIGINT NOT NULL,
    "agent_code" TEXT NOT NULL,
    "customer_user_id" BIGINT,
    "session_hash" BYTEA,
    "hits" INTEGER NOT NULL DEFAULT 1,
    "first_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pk_promotion_ref_attributions" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "promotion_daily_stats" (
    "promotion_id" BIGINT NOT NULL,
    "day" DATE NOT NULL,
    "views" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "pk_promotion_daily_stats" PRIMARY KEY ("promotion_id","day")
);

-- CreateTable
CREATE TABLE "quote_recovery_states" (
    "quote_id" BIGINT NOT NULL,
    "customer_user_id" BIGINT NOT NULL,
    "sends" SMALLINT NOT NULL DEFAULT 0,
    "first_sent_at" TIMESTAMPTZ(6),
    "second_sent_at" TIMESTAMPTZ(6),
    "coupon_code_id" BIGINT,
    "stopped_at" TIMESTAMPTZ(6),
    "stopped_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pk_quote_recovery_states" PRIMARY KEY ("quote_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ux_promotions__slug__shown" ON "promotions"("slug") WHERE (visibility <> 'hidden'::promotion_visibility);

-- CreateIndex
CREATE UNIQUE INDEX "ux_promotions__system_key" ON "promotions"("system_key");

-- CreateIndex
CREATE INDEX "ix_promotions__visibility__status" ON "promotions"("visibility", "status");

-- CreateIndex
CREATE INDEX "ix_promotions__hero_image_file_id" ON "promotions"("hero_image_file_id");

-- CreateIndex
CREATE UNIQUE INDEX "ux_promotion_ref_attributions__public_id" ON "promotion_ref_attributions"("public_id");

-- CreateIndex
CREATE INDEX "ix_promotion_ref_attributions__promotion_id" ON "promotion_ref_attributions"("promotion_id");

-- CreateIndex
CREATE INDEX "ix_promotion_ref_attributions__agent_id" ON "promotion_ref_attributions"("agent_id");

-- CreateIndex
CREATE INDEX "ix_promotion_ref_attributions__customer_user_id" ON "promotion_ref_attributions"("customer_user_id");

-- CreateIndex
CREATE INDEX "ix_quote_recovery_states__customer_user_id" ON "quote_recovery_states"("customer_user_id");

-- CreateIndex
CREATE INDEX "ix_quote_recovery_states__coupon_code_id" ON "quote_recovery_states"("coupon_code_id");

-- AddForeignKey
ALTER TABLE "promotions" ADD CONSTRAINT "fk_promotions__hero_image_file_id" FOREIGN KEY ("hero_image_file_id") REFERENCES "file_objects"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "promotion_ref_attributions" ADD CONSTRAINT "fk_promotion_ref_attributions__promotion_id" FOREIGN KEY ("promotion_id") REFERENCES "promotions"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "promotion_ref_attributions" ADD CONSTRAINT "fk_promotion_ref_attributions__agent_id" FOREIGN KEY ("agent_id") REFERENCES "sales_agents"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "promotion_ref_attributions" ADD CONSTRAINT "fk_promotion_ref_attributions__customer_user_id" FOREIGN KEY ("customer_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "promotion_daily_stats" ADD CONSTRAINT "fk_promotion_daily_stats__promotion_id" FOREIGN KEY ("promotion_id") REFERENCES "promotions"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "quote_recovery_states" ADD CONSTRAINT "fk_quote_recovery_states__quote_id" FOREIGN KEY ("quote_id") REFERENCES "quotes"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "quote_recovery_states" ADD CONSTRAINT "fk_quote_recovery_states__customer_user_id" FOREIGN KEY ("customer_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "quote_recovery_states" ADD CONSTRAINT "fk_quote_recovery_states__coupon_code_id" FOREIGN KEY ("coupon_code_id") REFERENCES "coupon_codes"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ---------------------------------------------------------------------------------------------------------------------
-- Hand-written guards (not expressible in Prisma).
-- ---------------------------------------------------------------------------------------------------------------------

-- A deal page needs a slug; `display` is an object of schema version ≥ 1; system promotions are never shown.
ALTER TABLE "promotions"
  ADD CONSTRAINT ck_promotions__display_object CHECK (jsonb_typeof(display) = 'object'),
  ADD CONSTRAINT ck_promotions__display_schema_version CHECK (display_schema_version > 0),
  ADD CONSTRAINT ck_promotions__slug CHECK (slug IS NULL OR (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(slug) BETWEEN 3 AND 80)),
  ADD CONSTRAINT ck_promotions__shown_needs_slug CHECK (visibility = 'hidden' OR slug IS NOT NULL),
  ADD CONSTRAINT ck_promotions__system_hidden CHECK (system_key IS NULL OR visibility = 'hidden'),
  ADD CONSTRAINT ck_promotions__system_key CHECK (system_key IS NULL OR system_key ~ '^[a-z][a-z0-9_.]{2,59}$');

-- One row per agent × deal × visitor (customer or hashed session); the service upserts on this index.
CREATE UNIQUE INDEX ux_promotion_ref_attributions__visitor ON promotion_ref_attributions (
  agent_id, (COALESCE(promotion_id, 0)), (COALESCE(customer_user_id, 0)), (COALESCE(session_hash, ''::bytea)));
ALTER TABLE "promotion_ref_attributions"
  ADD CONSTRAINT ck_promotion_ref_attributions__visitor CHECK (customer_user_id IS NOT NULL OR session_hash IS NOT NULL),
  ADD CONSTRAINT ck_promotion_ref_attributions__agent_code CHECK (btrim(agent_code) <> ''),
  ADD CONSTRAINT ck_promotion_ref_attributions__hits CHECK (hits > 0),
  ADD CONSTRAINT ck_promotion_ref_attributions__seen CHECK (last_seen_at >= first_seen_at);

ALTER TABLE "promotion_daily_stats"
  ADD CONSTRAINT ck_promotion_daily_stats__views CHECK (views >= 0);

-- At most two reminders (D-484 / PLAN §3.5.4), stamped in order; the coupon only with the second; a stop has a reason.
ALTER TABLE "quote_recovery_states"
  ADD CONSTRAINT ck_quote_recovery_states__sends CHECK (sends BETWEEN 0 AND 2),
  ADD CONSTRAINT ck_quote_recovery_states__first CHECK ((sends >= 1) = (first_sent_at IS NOT NULL)),
  ADD CONSTRAINT ck_quote_recovery_states__second CHECK ((sends = 2) = (second_sent_at IS NOT NULL)),
  ADD CONSTRAINT ck_quote_recovery_states__order CHECK (second_sent_at IS NULL OR second_sent_at >= first_sent_at),
  ADD CONSTRAINT ck_quote_recovery_states__coupon CHECK (coupon_code_id IS NULL OR sends = 2),
  ADD CONSTRAINT ck_quote_recovery_states__stopped CHECK ((stopped_at IS NULL) = (stopped_reason IS NULL)),
  ADD CONSTRAINT ck_quote_recovery_states__reason CHECK (
    stopped_reason IS NULL OR stopped_reason IN ('ordered', 'expired', 'closed', 'opted_out', 'completed'));

-- =====================================================================================================================
-- DOWN (manual; Prisma has no down migrations). Safe while no deal was made public and no recovery coupon issued;
-- afterwards export the three new tables first (they are evidence for the report and the D-484 coupon).
-- =====================================================================================================================
-- DROP TABLE quote_recovery_states;
-- DROP TABLE promotion_daily_stats;
-- DROP TABLE promotion_ref_attributions;
-- ALTER TABLE coupon_codes DROP COLUMN expires_at;
-- DROP INDEX ux_promotions__slug__shown;
-- DROP INDEX ux_promotions__system_key;
-- DROP INDEX ix_promotions__visibility__status;
-- DROP INDEX ix_promotions__hero_image_file_id;
-- ALTER TABLE promotions DROP CONSTRAINT fk_promotions__hero_image_file_id,
--   DROP CONSTRAINT ck_promotions__display_object, DROP CONSTRAINT ck_promotions__display_schema_version,
--   DROP CONSTRAINT ck_promotions__slug, DROP CONSTRAINT ck_promotions__shown_needs_slug,
--   DROP CONSTRAINT ck_promotions__system_hidden, DROP CONSTRAINT ck_promotions__system_key,
--   DROP COLUMN visibility, DROP COLUMN display, DROP COLUMN display_schema_version, DROP COLUMN slug,
--   DROP COLUMN hero_image_file_id, DROP COLUMN system_key;
-- DROP TYPE promotion_visibility;
-- DELETE FROM _prisma_migrations WHERE migration_name = '20270101000004_promotions_deals_surface';
