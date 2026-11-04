-- Loyalty P3 — enum additions (plans/P3-PLAN.md §3; API-CHANGES-P3.md; D-497…D-503, D-478, D-479, D-485).
-- Kept apart from 20270101000008_loyalty_p3_catalogue_tiers, which uses the values in tables, checks and indexes:
-- PostgreSQL refuses a new enum value in the transaction that added it ("unsafe use of new value"). Prisma applies each
-- migration file in its own transaction, so the next migration sees the committed values (as P2 05 / 06).

-- AlterEnum: Platinum (D-478, D-500)
ALTER TYPE "loyalty_tier" ADD VALUE IF NOT EXISTS 'platinum';

-- AlterEnum: admin-rule and anniversary campaigns (D-499). The P2 value `admin` stays, unused.
ALTER TYPE "loyalty_campaign_kind" ADD VALUE IF NOT EXISTS 'admin_rule';
ALTER TYPE "loyalty_campaign_kind" ADD VALUE IF NOT EXISTS 'anniversary';

-- AlterEnum: a reward coupon's discount is a points reward (P09 → 4930, D-498)
ALTER TYPE "discount_source" ADD VALUE IF NOT EXISTS 'points_reward';

-- CreateEnum: reward catalogue (D-498)
DO $$ BEGIN
  CREATE TYPE "reward_item_kind" AS ENUM ('cash_off', 'free_shipping', 'free_sample', 'free_rush', 'free_addon', 'revision_round');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE "reward_item_status" AS ENUM ('draft', 'active', 'paused', 'archived');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE "reward_redemption_status" AS ENUM ('issued', 'used', 'cancelled', 'expired');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE "reward_redemption_source" AS ENUM ('catalogue', 'tier_perk');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- CreateEnum: credit-limit tier uplift (D-485, D-501)
DO $$ BEGIN
  CREATE TYPE "credit_limit_origin" AS ENUM ('request', 'tier_uplift', 'tier_uplift_override');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE "credit_uplift_mode" AS ENUM ('auto', 'frozen', 'off');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- CreateEnum: who made a promotion (D-502)
DO $$ BEGIN
  CREATE TYPE "promotion_origin" AS ENUM ('manual', 'system', 'capacity_deal');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- =====================================================================================================
-- DOWN (manual; Prisma has no down migrations). Run only after 20270101000008 has been rolled back:
--   DROP TYPE IF EXISTS "promotion_origin";
--   DROP TYPE IF EXISTS "credit_uplift_mode";
--   DROP TYPE IF EXISTS "credit_limit_origin";
--   DROP TYPE IF EXISTS "reward_redemption_source";
--   DROP TYPE IF EXISTS "reward_redemption_status";
--   DROP TYPE IF EXISTS "reward_item_status";
--   DROP TYPE IF EXISTS "reward_item_kind";
-- Values added to existing enums (`loyalty_tier.platinum`, `loyalty_campaign_kind.admin_rule` / `anniversary`,
-- `discount_source.points_reward`) cannot be dropped in PostgreSQL: they stay, unused. Move any `platinum` membership
-- back to `gold` before rolling the application back.
-- =====================================================================================================
