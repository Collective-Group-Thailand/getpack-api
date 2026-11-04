-- Loyalty P2 — new earn types (PLAN §2.2, D-490…D-493; plans/P2-PLAN.md §3.1).
-- Kept apart from 20270101000006_loyalty_p2_lifecycle, which uses the values in indexes and checks: PostgreSQL refuses a
-- new enum value in the transaction that added it ("unsafe use of new value", P1 open issue). Prisma applies each
-- migration file in its own transaction, so the next migration sees the committed values.

-- AlterEnum
ALTER TYPE "points_entry_type" ADD VALUE IF NOT EXISTS 'earn_review_photo';
ALTER TYPE "points_entry_type" ADD VALUE IF NOT EXISTS 'earn_first_sample';
ALTER TYPE "points_entry_type" ADD VALUE IF NOT EXISTS 'earn_survey';
ALTER TYPE "points_entry_type" ADD VALUE IF NOT EXISTS 'earn_showcase_consent';
ALTER TYPE "points_entry_type" ADD VALUE IF NOT EXISTS 'earn_data_refresh';

-- =====================================================================================================
-- DOWN (manual; Prisma has no down migrations). Enum values cannot be dropped in PostgreSQL: they stay, unused, after
-- 20270101000006 is rolled back. Nothing to run here.
-- =====================================================================================================
