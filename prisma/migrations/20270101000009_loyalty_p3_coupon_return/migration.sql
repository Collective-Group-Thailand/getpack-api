-- Loyalty P3 — a reward coupon comes back when its order is cancelled before production (D-505).
-- `reward_redemptions_guard` (20270101000008) made every status but `issued` final. D-505 lets a `used` redemption
-- move once more, only when the order it was used on is cancelled before production:
-- * `used → issued`: the coupon is unexpired and usable again (same `expires_at`; `used_at` / `used_order_id` cleared);
-- * `used → cancelled`: it is past its end and its points come back (`redeem_reversal`, P11R);
-- * `used → expired`: it is past its end and nothing can come back (a tier perk, or every lot expired; P12C).
-- `cancelled` and `expired` stay final; the immutable columns are unchanged.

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
  IF OLD.status <> 'issued' AND NEW.status <> OLD.status
     AND NOT (OLD.status = 'used' AND NEW.status IN ('issued', 'cancelled', 'expired')) THEN
    RAISE EXCEPTION 'reward_redemptions: % is final', OLD.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- =====================================================================================================
-- DOWN (manual): re-run the function body of 20270101000008 (`used` final again). Redemptions returned meanwhile keep
-- their status.
-- =====================================================================================================
