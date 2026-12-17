-- Migration: 012-freelancer-availability-indexes.sql
-- Purpose: Add performance indexes to support availability-based filtering
--          and sorting in freelancer discovery queries (GET /api/freelancers).
--
-- Notes:
--   * Availability data is stored on the users table:
--       - availability_status        TEXT  (e.g. 'available', 'busy', 'unavailable')
--       - weekly_working_hours       INTEGER
--       - next_available_date        DATE
--       - timezone                   TEXT
--       - max_concurrent_projects    INTEGER
--   * These indexes are additive and safe to run on existing data; existing
--     freelancer accounts receive documented defaults via the availability
--     migration, so no backfill is required here.

-- Partial index supporting the availability filter in GET /api/freelancers.
-- Only freelancer-capable accounts are indexed, keeping the index small and
-- focused on rows that can appear in discovery results.
CREATE INDEX IF NOT EXISTS idx_users_freelancer_availability_status
    ON users (availability_status)
    WHERE user_type IN ('freelancer', 'both');

-- Composite index supporting filtered + sorted discovery queries, e.g.
--   SELECT ... FROM users
--   WHERE user_type IN ('freelancer', 'both')
--     AND availability_status = $1
--   ORDER BY rating DESC NULLS LAST;
-- NULLS LAST matches the default discovery sort so the index can be used
-- directly for ordered scans.
CREATE INDEX IF NOT EXISTS idx_users_freelancer_availability_rating
    ON users (availability_status, rating DESC NULLS LAST)
    WHERE user_type IN ('freelancer', 'both');