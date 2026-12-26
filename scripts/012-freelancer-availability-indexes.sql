-- Migration: 012-freelancer-availability-indexes.sql
-- Purpose: performance indexes for availability-based filtering and sorting
--          in freelancer discovery queries (GET /api/freelancers).
--
-- Availability data is stored in the `freelancer_availability` table (one row
-- per freelancer, keyed by users.id) and LEFT JOINed by discovery queries:
--   - status                  VARCHAR(20) ('available'|'busy'|'unavailable')
--   - weekly_hours            INTEGER (0–168)
--   - next_available_date      DATE
--   - timezone                TEXT (IANA identifier, default 'UTC')
--   - max_concurrent_projects  INTEGER (1–20)
--
-- These statements are additive and idempotent. Existing freelancer accounts
-- receive the documented defaults (status 'available', 40 weekly hours,
-- timezone 'UTC', 3 concurrent projects) through COALESCE/defaults at read
-- time, so no backfill is required here.

-- Filter index: serves `WHERE COALESCE(fa.status, 'available') = $1` and the
-- per-user availability lookups performed by the update path.
CREATE INDEX IF NOT EXISTS idx_freelancer_availability_status
  ON freelancer_availability (status);

CREATE INDEX IF NOT EXISTS idx_freelancer_availability_status_user
  ON freelancer_availability (status, user_id);

-- Date-based "available on or before" discovery filters.
CREATE INDEX IF NOT EXISTS idx_freelancer_availability_next_available_date
  ON freelancer_availability (next_available_date)
  WHERE next_available_date IS NOT NULL;

-- Partial index keeping discovery scans on freelancer-capable accounts only;
-- pairs with the composite availability index above for filtered + sorted
-- queries (ORDER BY u.rating DESC NULLS LAST is served by the users-side
-- rating index created in scripts/010-freelancer-discovery-indexes.sql).
CREATE INDEX IF NOT EXISTS idx_users_freelancer_availability_user_type
  ON users (user_type)
  WHERE user_type IN ('freelancer', 'both');
