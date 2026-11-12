-- Fails while a freelance agent without a verified payout profile exists.
ALTER TABLE "sales_agents"
  DROP CONSTRAINT "ck_sales_agents__kind",
  ADD CONSTRAINT "ck_sales_agents__kind" CHECK (
    (kind = 'freelance' AND vendor_id IS NOT NULL AND tax_id IS NOT NULL)
    OR (kind = 'employee' AND vendor_id IS NULL AND employee_code IS NOT NULL));
