-- Migration 013: Freelancer availability management
--
-- Adds per-freelancer availability, workload preferences and scheduling
-- context. Storage lives in a dedicated `freelancer_availability` table keyed
-- by `users.id` (one row per freelancer) so availability data never bloats the
-- shared `users` row and can be joined lazily by discovery queries.
--
-- Defaults for existing freelancer accounts (documented contract):
--   * status                  = 'available' (treated as open to new work until
--                                            the freelancer says otherwise)
--   * weekly_hours            = 40          (standard full-time week)
--   * next_available_date     = NULL        (no specific date advertised)
--   * timezone                = 'UTC'       (safe fallback; freelancers should
--                                            set their IANA zone)
--   * max_concurrent_projects = 3           (conservative default capacity)
--
-- Storage / comparison model:
--   * status is a lowercase text enum validated by CHECK and by the shared Zod
--     schema in lib/validations (available | busy | unavailable).
--   * weekly_hours is an integer count of hours per week, 0–168 inclusive.
--     0 means "not accepting work right now".
--   * next_available_date is a calendar DATE with no time component and no
--     implicit timezone; API payloads carry it as YYYY-MM-DD and it is
--     interpreted in the freelancer's timezone when compared against "today".
--     Past dates are rejected at the API boundary.
--   * timezone is an IANA timezone identifier (e.g. 'America/New_York'),
--     validated in the application with Intl.DateTimeFormat rather than a
--     static list, and defaulted to 'UTC'.
--   * max_concurrent_projects is an integer cap, 1–20 inclusive.
--
-- Follow-up migration 014_freelancer_availability_timezone.sql applies the
-- timezone column, the widened weekly-hours constraint and the discovery
-- indexes to databases that already recorded this filename.

CREATE TABLE IF NOT EXISTS freelancer_availability (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  status VARCHAR(20) NOT NULL DEFAULT 'available'
    CHECK (status IN ('available', 'busy', 'unavailable')),
  weekly_hours INTEGER NOT NULL DEFAULT 40
    CONSTRAINT freelancer_availability_weekly_hours_check
      CHECK (weekly_hours BETWEEN 0 AND 168),
  next_available_date DATE,
  timezone TEXT NOT NULL DEFAULT 'UTC',
  max_concurrent_projects INTEGER NOT NULL DEFAULT 3
    CHECK (max_concurrent_projects BETWEEN 1 AND 20),
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Index supporting the availability filter in GET /api/freelancers
-- (COALESCE(fa.status, 'available') = ?) and per-user availability lookups.
CREATE INDEX IF NOT EXISTS idx_freelancer_availability_status
  ON freelancer_availability (status);

CREATE INDEX IF NOT EXISTS idx_freelancer_availability_status_user
  ON freelancer_availability (status, user_id);

-- Partial index restricting discovery scans to freelancer-capable accounts.
CREATE INDEX IF NOT EXISTS idx_users_freelancer_availability_user_type
  ON users (user_type)
  WHERE user_type IN ('freelancer', 'both');
