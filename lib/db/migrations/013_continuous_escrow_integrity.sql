CREATE TABLE escrow_integrity_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  initiated_by UUID REFERENCES users (id) ON DELETE RESTRICT,
  status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'completed_with_rpc_errors', 'failed')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  batch_limit INTEGER NOT NULL,
  scanned_count INTEGER NOT NULL DEFAULT 0,
  discrepancy_count INTEGER NOT NULL DEFAULT 0,
  rpc_error_count INTEGER NOT NULL DEFAULT 0,
  rpc_errors JSONB NOT NULL DEFAULT '[]'::jsonb,
  ledger_sequence BIGINT
);

CREATE UNIQUE INDEX idx_escrow_integrity_single_active_run
  ON escrow_integrity_runs ((true))
  WHERE status = 'running';

CREATE INDEX idx_escrow_integrity_runs_started
  ON escrow_integrity_runs (started_at DESC);

CREATE TABLE escrow_integrity_contract_scans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id UUID NOT NULL REFERENCES escrow_integrity_runs (id) ON DELETE RESTRICT,
  contract_id UUID NOT NULL REFERENCES contracts (id) ON DELETE RESTRICT,
  outcome TEXT NOT NULL CHECK (outcome IN ('matched', 'findings', 'rpc_error')),
  ledger_sequence BIGINT,
  error_message TEXT,
  observed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_escrow_integrity_scans_contract
  ON escrow_integrity_contract_scans (contract_id, observed_at DESC);

CREATE TABLE escrow_integrity_findings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  finding_fingerprint TEXT NOT NULL UNIQUE,
  run_id UUID NOT NULL REFERENCES escrow_integrity_runs (id) ON DELETE RESTRICT,
  contract_id UUID NOT NULL REFERENCES contracts (id) ON DELETE RESTRICT,
  escrow_address TEXT NOT NULL,
  reason_code TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('low', 'medium', 'high', 'critical')),
  description TEXT NOT NULL,
  application_data JSONB NOT NULL,
  blockchain_data JSONB NOT NULL,
  observed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_escrow_integrity_findings_contract
  ON escrow_integrity_findings (contract_id, created_at DESC);
CREATE INDEX idx_escrow_integrity_findings_reason
  ON escrow_integrity_findings (reason_code, created_at DESC);

CREATE TABLE escrow_integrity_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  finding_id UUID NOT NULL REFERENCES escrow_integrity_findings (id) ON DELETE RESTRICT,
  reviewer_user_id UUID NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  status TEXT NOT NULL CHECK (status IN ('open', 'investigating', 'resolved')),
  notes TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_escrow_integrity_reviews_finding
  ON escrow_integrity_reviews (finding_id, created_at DESC);

CREATE FUNCTION prevent_escrow_integrity_history_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'Escrow integrity evidence and reviews are append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER escrow_integrity_findings_immutable
  BEFORE UPDATE OR DELETE ON escrow_integrity_findings
  FOR EACH ROW EXECUTE FUNCTION prevent_escrow_integrity_history_mutation();

CREATE TRIGGER escrow_integrity_reviews_immutable
  BEFORE UPDATE OR DELETE ON escrow_integrity_reviews
  FOR EACH ROW EXECUTE FUNCTION prevent_escrow_integrity_history_mutation();

CREATE TRIGGER escrow_integrity_scans_immutable
  BEFORE UPDATE OR DELETE ON escrow_integrity_contract_scans
  FOR EACH ROW EXECUTE FUNCTION prevent_escrow_integrity_history_mutation();

CREATE FUNCTION prevent_escrow_integrity_run_mutation()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE'
     OR OLD.status <> 'running'
     OR NEW.status NOT IN ('completed', 'completed_with_rpc_errors', 'failed')
     OR NEW.id IS DISTINCT FROM OLD.id
     OR NEW.initiated_by IS DISTINCT FROM OLD.initiated_by
     OR NEW.batch_limit IS DISTINCT FROM OLD.batch_limit
     OR NEW.started_at IS DISTINCT FROM OLD.started_at THEN
    RAISE EXCEPTION 'Escrow integrity runs are immutable after completion';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER escrow_integrity_runs_immutable
  BEFORE UPDATE OR DELETE ON escrow_integrity_runs
  FOR EACH ROW EXECUTE FUNCTION prevent_escrow_integrity_run_mutation();
