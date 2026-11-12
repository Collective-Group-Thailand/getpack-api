-- D-466: a freelance agent is approved before its payout profile; the vendor and the tax id come when Finance
-- verifies the profile (AgentPayoutProfilesService). The check of 20261208000001 required both at approval, so the
-- two-step approval failed (23514). A freelance agent with a vendor still needs its tax id; an employee agent is
-- unchanged.
ALTER TABLE "sales_agents"
  DROP CONSTRAINT "ck_sales_agents__kind",
  ADD CONSTRAINT "ck_sales_agents__kind" CHECK (
    (kind = 'freelance' AND (vendor_id IS NULL OR tax_id IS NOT NULL))
    OR (kind = 'employee' AND vendor_id IS NULL AND employee_code IS NOT NULL));
