-- Migration 014: freelancer availability timezone + widened hours constraint
--
-- Applies the availability additions from issue #287 to databases that already
-- recorded 013_freelancer_availability.sql (the runner skips recorded
-- filenames). Everything here is idempotent:
--   * adds the `timezone` column (IANA identifier, default 'UTC');
--   * widens the weekly-hours CHECK from 1–168 to the documented 0–168 range
--     (0 means "not accepting work right now");
--   * creates the discovery/filter indexes for availability-based queries.
--
-- Documented defaults for existing freelancer accounts are provided at read
-- time via COALESCE/defaults, so no data backfill is required.

ALTER TABLE freelancer_availability
  ADD COLUMN IF NOT EXISTS timezone TEXT NOT NULL DEFAULT 'UTC';

DO $$
BEGIN
  ALTER TABLE freelancer_availability
    DROP CONSTRAINT IF EXISTS freelancer_availability_weekly_hours_check;
  ALTER TABLE freelancer_availability
    ADD CONSTRAINT freelancer_availability_weekly_hours_check
      CHECK (weekly_hours BETWEEN 0 AND 168);
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS idx_freelancer_availability_status
  ON freelancer_availability (status);

CREATE INDEX IF NOT EXISTS idx_freelancer_availability_status_user
  ON freelancer_availability (status, user_id);

CREATE INDEX IF NOT EXISTS idx_freelancer_availability_next_available_date
  ON freelancer_availability (next_available_date)
  WHERE next_available_date IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_users_freelancer_availability_user_type
  ON users (user_type)
  WHERE user_type IN ('freelancer', 'both');
