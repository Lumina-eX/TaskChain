CREATE TABLE IF NOT EXISTS stellar_asset_allowlist (
  network_passphrase TEXT NOT NULL,
  code TEXT NOT NULL,
  contract_address TEXT NOT NULL,
  decimals SMALLINT NOT NULL,
  enabled BOOLEAN NOT NOT NULL DEFAULT TRUE,
  updated_by TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (network_passphrase, code)
);

CREATE TABLE IF NOT EXISTS stellar_asset_allowlist_audit (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  network_passphrase TEXT NOT NULL,
  code TEXT NOT NOT NULL,
  contract_address TEXT NOT NULL,
  decimals SMALLINT NOT NULL,
  enabled BOOLEAN NOT NOT NULL,
  actor_user_id TEXT NOT NULL,
  actor_wallet TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_asset_allowlist_audit_network_code
  ON stellar_asset_allowlist_audit(network_passphrase, code, created_at DESC);
