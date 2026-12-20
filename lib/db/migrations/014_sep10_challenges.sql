-- SEP-10 Web Authentication challenge tracking (issue #289).
--
-- One row per challenge transaction issued by the backend. A challenge may
-- be consumed at most once: `consumed_at` is flipped inside a single atomic
-- UPDATE, so concurrent verification attempts can create at most one session.
-- `challenge_hash` is the SHA-256 of the challenge transaction itself (the
-- Stellar transaction hash, hex encoded), which pins the exact envelope the
-- client signed.

CREATE TABLE IF NOT EXISTS auth_sep10_challenges (
  id             BIGSERIAL   PRIMARY KEY,
  wallet_address TEXT        NOT NULL,
  challenge_hash TEXT        NOT NULL UNIQUE,    -- hex of tx hash (64 chars)
  nonce_hash     TEXT        NOT NULL,           -- SHA-256 of the 48-byte nonce
  server_account TEXT        NOT NULL,
  expires_at     TIMESTAMPTZ NOT NULL,
  consumed_at    TIMESTAMPTZ,                    -- NULL = unused
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Hot path: consume an unconsumed, unexpired challenge for a wallet.
CREATE INDEX IF NOT EXISTS idx_auth_sep10_consume
  ON auth_sep10_challenges (wallet_address, challenge_hash)
  WHERE consumed_at IS NULL;

-- Cleanup sweep: find expired challenges for pruning.
CREATE INDEX IF NOT EXISTS idx_auth_sep10_expires_at
  ON auth_sep10_challenges (expires_at);
