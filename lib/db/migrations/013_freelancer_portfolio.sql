CREATE TABLE freelancer_portfolio_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  freelancer_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  title VARCHAR(120) NOT NULL,
  description TEXT NOT NULL,
  technologies TEXT[] NOT NULL DEFAULT '{}',
  media JSONB NOT NULL DEFAULT '[]'::jsonb,
  external_links JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_published BOOLEAN NOT NULL DEFAULT FALSE,
  display_order INTEGER NOT NULL CHECK (display_order >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_freelancer_portfolio_position
    UNIQUE (freelancer_id, display_order)
    DEFERRABLE INITIALLY DEFERRED
);

CREATE INDEX idx_freelancer_portfolio_public
  ON freelancer_portfolio_entries (freelancer_id, is_published, display_order, created_at, id);

CREATE TRIGGER freelancer_portfolio_updated_at
  BEFORE UPDATE ON freelancer_portfolio_entries
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
