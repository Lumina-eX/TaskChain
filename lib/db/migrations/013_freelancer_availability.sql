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
