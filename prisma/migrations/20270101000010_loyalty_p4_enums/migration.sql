-- Loyalty P4 — enum additions (plans/P4-PLAN.md §3; API-CHANGES-P4.md; D-506…D-510).
-- Kept apart from 20270101000011_loyalty_p4_cofunding_controls, which uses the values in tables, checks and indexes:
-- PostgreSQL refuses a new enum value in the transaction that added it ("unsafe use of new value"). Prisma applies each
-- migration file in its own transaction, so the next migration sees the committed values (as P2 05 / 06, P3 07 / 08).

-- CreateEnum: voluntary factory co-funding of capacity deals (D-506)
DO $$ BEGIN
  CREATE TYPE "cofunding_share_mode" AS ENUM ('pct_of_discount', 'fixed_per_order');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE "cofunding_offer_status" AS ENUM ('proposed', 'accepted', 'declined', 'withdrawn', 'expired', 'ended');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE "cofunding_contribution_status" AS ENUM ('accrued', 'netted', 'reversed', 'refunded');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE "cofunding_reverse_reason" AS ENUM (
    'order_cancelled', 'order_refunded', 'job_reassigned', 'job_rejected', 'offer_withdrawn_before_job', 'no_payable'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AlterEnum: the payable that gives a netted share back after a cancel / full refund (D-506, P20FR)
ALTER TYPE "payable_source" ADD VALUE IF NOT EXISTS 'cofunding_refund';

-- =====================================================================================================
-- DOWN (manual; Prisma has no down migrations). Run only after 20270101000011 has been rolled back:
--   DROP TYPE IF EXISTS "cofunding_reverse_reason";
--   DROP TYPE IF EXISTS "cofunding_contribution_status";
--   DROP TYPE IF EXISTS "cofunding_offer_status";
--   DROP TYPE IF EXISTS "cofunding_share_mode";
-- `payable_source.cofunding_refund` cannot be dropped in PostgreSQL: it stays, unused.
-- =====================================================================================================
