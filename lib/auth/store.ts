import { sql } from '@/lib/db'

export async function saveNonce({
  walletAddress,
  nonceHash,
  expiresAt,
}: {
  walletAddress: string
  nonceHash: string
  expiresAt: Date
}): Promise<void> {
  await sql`
    INSERT INTO auth_nonces (wallet_address, nonce_hash, expires_at)
    VALUES (${walletAddress}, ${nonceHash}, ${expiresAt.toISOString()})
  `
}

export async function hasActiveNonce({
  walletAddress,
  nonceHash,
}: {
  walletAddress: string
  nonceHash: string
}): Promise<boolean> {
  const rows = await sql<{ id: number }[]>`
    SELECT id
    FROM auth_nonces
    WHERE wallet_address = ${walletAddress}
      AND nonce_hash = ${nonceHash}
      AND used_at IS NULL
      AND expires_at > NOW()
    ORDER BY created_at DESC
    LIMIT 1
  `

  return rows.length > 0
}

export async function consumeNonce({
  walletAddress,
  nonceHash,
}: {
  walletAddress: string
  nonceHash: string
}): Promise<boolean> {
  const rows = await sql<{ id: number }[]>`
    WITH target AS (
      SELECT id
      FROM auth_nonces
      WHERE wallet_address = ${walletAddress}
        AND nonce_hash = ${nonceHash}
        AND used_at IS NULL
        AND expires_at > NOW()
      ORDER BY created_at DESC
      LIMIT 1
    )
    UPDATE auth_nonces
    SET used_at = NOW()
    WHERE id IN (SELECT id FROM target)
    RETURNING id
  `

  return rows.length > 0
}

// ── SEP-10 challenges (issue #289) ────────────────────────────────────────────

export async function saveSep10Challenge({
  walletAddress,
  challengeHash,
  nonceHash,
  serverAccount,
  expiresAt,
}: {
  walletAddress: string
  challengeHash: string
  nonceHash: string
  serverAccount: string
  expiresAt: Date
}): Promise<void> {
  await sql`
    INSERT INTO auth_sep10_challenges (
      wallet_address,
      challenge_hash,
      nonce_hash,
      server_account,
      expires_at
    )
    VALUES (
      ${walletAddress},
      ${challengeHash},
      ${nonceHash},
      ${serverAccount},
      ${expiresAt.toISOString()}
    )
  `
}

/**
 * Atomically consumes an unconsumed, unexpired challenge. The UPDATE guard
 * means concurrent verify calls for the same challenge flip exactly one row,
 * so at most one application session can be created from a challenge.
 */
export async function consumeSep10Challenge({
  walletAddress,
  challengeHash,
}: {
  walletAddress: string
  challengeHash: string
}): Promise<boolean> {
  const rows = await sql<{ id: number }[]>`
    UPDATE auth_sep10_challenges
    SET consumed_at = NOW()
    WHERE wallet_address = ${walletAddress}
      AND challenge_hash = ${challengeHash}
      AND consumed_at IS NULL
      AND expires_at > NOW()
    RETURNING id
  `

  return rows.length > 0
}

export async function storeRefreshToken({
  walletAddress,
  jti,
  tokenHash,
  expiresAt,
  userAgent,
  ipAddress,
}: {
  walletAddress: string
  jti: string
  tokenHash: string
  expiresAt: Date
  userAgent: string | null
  ipAddress: string | null
}): Promise<void> {
  await sql`
    INSERT INTO auth_refresh_tokens (
      wallet_address,
      jti,
      token_hash,
      expires_at,
      user_agent,
      ip_address
    )
    VALUES (
      ${walletAddress},
      ${jti},
      ${tokenHash},
      ${expiresAt.toISOString()},
      ${userAgent},
      ${ipAddress}
    )
  `
}

export async function revokeRefreshToken({
  jti,
  replacedByJti,
}: {
  jti: string
  replacedByJti?: string
}): Promise<void> {
  await sql`
    UPDATE auth_refresh_tokens
    SET revoked_at = NOW(),
        replaced_by_jti = COALESCE(${replacedByJti ?? null}, replaced_by_jti)
    WHERE jti = ${jti}
      AND revoked_at IS NULL
  `
}

export async function touchRefreshToken(jti: string): Promise<void> {
  await sql`
    UPDATE auth_refresh_tokens
    SET last_used_at = NOW()
    WHERE jti = ${jti}
  `
}

export async function findValidRefreshToken({
  walletAddress,
  jti,
  tokenHash,
}: {
  walletAddress: string
  jti: string
  tokenHash: string
}): Promise<boolean> {
  const rows = await sql<{ id: number }[]>`
    SELECT id
    FROM auth_refresh_tokens
    WHERE wallet_address = ${walletAddress}
      AND jti = ${jti}
      AND token_hash = ${tokenHash}
      AND revoked_at IS NULL
      AND expires_at > NOW()
    LIMIT 1
  `

  return rows.length > 0
}

export async function rotateRefreshToken({
  walletAddress,
  currentJti,
  currentTokenHash,
  newJti,
  newTokenHash,
  newExpiresAt,
  userAgent,
  ipAddress,
}: {
  walletAddress: string
  currentJti: string
  currentTokenHash: string
  newJti: string
  newTokenHash: string
  newExpiresAt: Date
  userAgent: string | null
  ipAddress: string | null
}): Promise<boolean> {
  const rows = await sql<{ rotated: string | number }[]>`
    WITH old AS (
      SELECT id
      FROM auth_refresh_tokens
      WHERE wallet_address = ${walletAddress}
        AND jti = ${currentJti}
        AND token_hash = ${currentTokenHash}
        AND revoked_at IS NULL
        AND expires_at > NOW()
      FOR UPDATE
    ),
    ins AS (
      INSERT INTO auth_refresh_tokens (
        wallet_address,
        jti,
        token_hash,
        expires_at,
        user_agent,
        ip_address
      )
      SELECT
        ${walletAddress},
        ${newJti},
        ${newTokenHash},
        ${newExpiresAt.toISOString()},
        ${userAgent},
        ${ipAddress}
      WHERE EXISTS (SELECT 1 FROM old)
      RETURNING jti
    ),
    upd AS (
      UPDATE auth_refresh_tokens
      SET revoked_at = NOW(),
          replaced_by_jti = (SELECT jti FROM ins),
          last_used_at = NOW()
      WHERE id IN (SELECT id FROM old)
      RETURNING id
    )
    SELECT (SELECT COUNT(*) FROM upd) AS rotated
  `

  return Number(rows[0]?.rotated ?? 0) === 1
}
