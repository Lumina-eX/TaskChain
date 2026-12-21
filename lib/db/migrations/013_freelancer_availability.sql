-- Migration 013: Freelancer availability management
--
-- Adds availability, workload preference, and scheduling context columns to the
-- users table so freelancers can advertise their current capacity and clients
-- can filter discovery results by availability.
--
-- Defaults for existing accounts:
--   * availability_status   = 'available'  (existing freelancers are treated as
--                                           open to new work until they update)
--   * weekly_working_hours  = 40           (standard full-time week)
--   * next_available_date   = NULL         (no specific date advertised)
--   * availability_timezone = 'UTC'        (safe, unambiguous fallback; users
--                                           should update to their IANA zone)
--   * max_concurrent_projects = 3          (conservative default capacity)
--
-- Storage / comparison model:
--   * availability_status is a lowercase text enum validated by CHECK.
--   * weekly_working_hours is an integer count of hours per week (0-168).
--   * next_available_date is a calendar DATE (no time component, no implicit
--     timezone); it is interpreted in the freelancer's availability_timezone
--     when compared against "today".
--   * availability_timezone stores an IANA timezone identifier (e.g.
--     'America/New_York'); 'UTC' is the default.
--   * max_concurrent_projects is an integer cap (1-20).

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS availability_status TEXT NOT NULL DEFAULT 'available'
    CONSTRAINT users_availability_status_check
      CHECK (availability_status IN ('available', 'busy', 'unavailable'));

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS weekly_working_hours INTEGER NOT NULL DEFAULT 40
    CONSTRAINT users_weekly_working_hours_check
      CHECK (weekly_working_hours >= 0 AND weekly_working_hours <= 168);

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS next_available_date DATE;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS availability_timezone TEXT NOT NULL DEFAULT 'UTC';

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS max_concurrent_projects INTEGER NOT NULL DEFAULT 3
    CONSTRAINT users_max_concurrent_projects_check
      CHECK (max_concurrent_projects >= 1 AND max_concurrent_projects <= 20);

-- Partial index supporting availability-based discovery filtering for
-- freelancer and dual-role ("both") accounts only.
CREATE INDEX IF NOT EXISTS idx_users_freelancer_availability_status
  ON users (availability_status)
  WHERE role IN ('freelancer', 'both');

-- Supporting index for date-based "available on or before" discovery filters.
CREATE INDEX IF NOT EXISTS idx_users_freelancer_next_available_date
  ON users (next_available_date)
  WHERE role IN ('freelancer', 'both') AND next_available_date IS NOT NULL;

-- Legacy per-user availability table retained for compatibility with code paths
-- that still read/write it. New code should prefer the users columns above.
CREATE TABLE IF NOT EXISTS freelancer_availability (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  status VARCHAR(20) NOT NULL DEFAULT 'available'
    CHECK (status IN ('available', 'busy', 'unavailable')),
  weekly_hours INTEGER NOT NULL DEFAULT 40
    CHECK (weekly_hours BETWEEN 1 AND 168),
  next_available_date DATE,
  max_concurrent_projects INTEGER NOT NULL DEFAULT 3
    CHECK (max_concurrent_projects BETWEEN 1 AND 20),
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_freelancer_availability_status
  ON freelancer_availability(status);
