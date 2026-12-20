//
// SEP-10 Web Authentication (issue #289).
//
// Standards-compliant Stellar web auth:
//   1. The server builds a challenge transaction sourced from its own signing
//      account, containing a single manageData operation whose source is the
//      requesting client account, with key `<home domain> auth` and a random
//      48-byte nonce, valid for a short time bound, signed by the server
//      account, and hashed with the configured network passphrase.
//   2. The wallet signs the challenge transaction (Freighter's
//      signTransaction) and returns the signed envelope.
//   3. The server verifies the envelope: server authorization, account
//      identity, home domain, network passphrase, sequence number, time
//      bounds, server signature and client signature.
//
// Security notes:
//   - The server signing secret is read from the environment, kept in memory
//     only for the lifetime of the process, and never logged or returned.
//   - Verification failures are reported with coarse, client-actionable codes
//     that do not disclose which exact byte failed verification.

import { randomBytes } from 'crypto'
import {
  Account,
  Keypair,
  Networks,
  Operation,
  Transaction,
  TransactionBuilder,
} from '@stellar/stellar-sdk'
import { sha256Hex } from '@/lib/auth/crypto'
import { isValidStellarAddress, normalizeWalletAddress } from '@/lib/auth/stellar'

export const SEP10_NONCE_BYTES = 48
export const SEP10_MIN_CHALLENGE_TTL_SECONDS = 30
export const SEP10_MAX_CHALLENGE_TTL_SECONDS = 5 * 60
export const SEP10_DEFAULT_CHALLENGE_TTL_SECONDS = 5 * 60

/** Reason codes surfaced to clients. Coarse by design. */
export type Sep10FailureCode =
  | 'SEP10_NOT_CONFIGURED'
  | 'INVALID_WALLET_ADDRESS'
  | 'MALFORMED_CHALLENGE'
  | 'WRONG_SERVER_ACCOUNT'
  | 'WRONG_SEQUENCE'
  | 'INVALID_OPERATION'
  | 'ACCOUNT_MISMATCH'
  | 'DOMAIN_MISMATCH'
  | 'NETWORK_MISMATCH'
  | 'INVALID_TIME_BOUNDS'
  | 'CHALLENGE_EXPIRED'
  | 'MISSING_SERVER_SIGNATURE'
  | 'INVALID_SERVER_SIGNATURE'
  | 'MISSING_CLIENT_SIGNATURE'
  | 'INVALID_CLIENT_SIGNATURE'
  | 'CHALLENGE_NOT_RECOGNIZED'
  | 'CHALLENGE_ALREADY_USED'

export type Sep10Config = {
  networkPassphrase: string
  homeDomain: string
  webAuthDomain: string
  serverAccountId: string
  serverKeypair: Keypair
  challengeTtlSeconds: number
}

export class Sep10ConfigError extends Error {
  readonly code = 'SEP10_NOT_CONFIGURED' as const
}

export type Sep10Challenge = {
  walletAddress: string
  serverAccountId: string
  homeDomain: string
  webAuthDomain: string
  networkPassphrase: string
  challengeXdr: string
  /** Hex-encoded SHA-256 of the challenge transaction (Stellar tx hash). */
  challengeHash: string
  /** Hex-encoded SHA-256 of the raw nonce bytes. */
  nonceHash: string
  expiresAt: Date
}

function readEnv(name: string): string | undefined {
  const value = process.env[name]
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length === 0 ? undefined : trimmed
}

function parseTtlSeconds(raw: string | undefined): number {
  const parsed = Number(raw ?? SEP10_DEFAULT_CHALLENGE_TTL_SECONDS)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return SEP10_DEFAULT_CHALLENGE_TTL_SECONDS
  }
  return Math.min(
    Math.max(Math.floor(parsed), SEP10_MIN_CHALLENGE_TTL_SECONDS),
    SEP10_MAX_CHALLENGE_TTL_SECONDS
  )
}

/**
 * Resolves SEP-10 server configuration. Throws Sep10ConfigError when the
 * deployment has not been provisioned, which callers translate into a
 * fail-closed 503. Error messages name the missing variable only — never a
 * secret value.
 */
export function getSep10Config(env: NodeJS.ProcessEnv = process.env): Sep10Config {
  const networkPassphrase = readEnv('STELLAR_NETWORK_PASSPHRASE') ?? Networks.TESTNET
  if (networkPassphrase.length > 64) {
    throw new Sep10ConfigError('STELLAR_NETWORK_PASSPHRASE must be a valid network passphrase')
  }

  const homeDomain = readEnv('SEP10_HOME_DOMAIN')
  if (!homeDomain || homeDomain.length > 253) {
    throw new Sep10ConfigError('SEP10_HOME_DOMAIN must be set to the TaskChain home domain')
  }

  const webAuthDomain = readEnv('SEP10_WEB_AUTH_DOMAIN') ?? homeDomain

  const serverSecret = readEnv('SEP10_SERVER_SECRET')
  if (!serverSecret) {
    throw new Sep10ConfigError('SEP10_SERVER_SECRET must be set to the SEP-10 server signing account secret key')
  }

  let serverKeypair: Keypair
  try {
    serverKeypair = Keypair.fromSecret(serverSecret)
  } catch {
    throw new Sep10ConfigError('SEP10_SERVER_SECRET is not a valid Stellar secret key')
  }

  const declaredServerAccount = readEnv('SEP10_SERVER_ACCOUNT_ID')
  if (declaredServerAccount && declaredServerAccount !== serverKeypair.publicKey()) {
    throw new Sep10ConfigError('SEP10_SERVER_ACCOUNT_ID does not match SEP10_SERVER_SECRET')
  }

  return {
    networkPassphrase,
    homeDomain,
    webAuthDomain,
    serverAccountId: serverKeypair.publicKey(),
    serverKeypair,
    challengeTtlSeconds: parseTtlSeconds(readEnv('SEP10_CHALLENGE_TTL_SECONDS')),
  }
}

export function buildManageDataKey(homeDomain: string): string {
  return `${homeDomain} auth`
}

/**
 * Builds a signed SEP-10 challenge transaction for `walletAddress`.
 */
export function buildSep10Challenge({
  walletAddress,
  now = new Date(),
}: {
  walletAddress: string
  now?: Date
}): Sep10Challenge {
  if (!isValidStellarAddress(walletAddress)) {
    throw new Sep10ConfigError('wallet address must be a valid Stellar account')
  }

  const config = getSep10Config()
  const clientAccount = normalizeWalletAddress(walletAddress)
  const nonce = randomBytes(SEP10_NONCE_BYTES)

  const transaction = new TransactionBuilder(
    // Sequence 0 in the final envelope: SEP-10 challenges are never submitted
    // to the network, so the builder starts one below zero.
    new Account(config.serverAccountId, '-1'),
    {
      fee: '100',
      networkPassphrase: config.networkPassphrase,
      timebounds: {
        minTime: 0,
        maxTime: Math.floor(now.getTime() / 1000) + config.challengeTtlSeconds,
      },
    }
  )
    .addOperation(
      Operation.manageData({
        name: buildManageDataKey(config.homeDomain),
        value: nonce,
        source: clientAccount,
      })
    )
    .build()

  transaction.sign(config.serverKeypair)

  const challengeXdr = transaction.toXDR()
  const challengeHash = transaction.hash().toString('hex')

  return {
    walletAddress: clientAccount,
    serverAccountId: config.serverAccountId,
    homeDomain: config.homeDomain,
    webAuthDomain: config.webAuthDomain,
    networkPassphrase: config.networkPassphrase,
    challengeXdr,
    challengeHash,
    nonceHash: sha256Hex(nonce.toString('base64')),
    expiresAt: new Date(now.getTime() + config.challengeTtlSeconds * 1000),
  }
}

export type Sep10Verification =
  | { ok: true; walletAddress: string; challengeHash: string; nonceHash: string }
  | { ok: false; code: Sep10FailureCode }

function signatureHint(keypair: Keypair): string {
  return keypair.rawPublicKey().subarray(28).toString('hex')
}

function hasValidSignature(
  transaction: Transaction,
  keypair: Keypair,
  message: Buffer
): { present: boolean; valid: boolean } {
  const hint = signatureHint(keypair)
  const decorated = transaction.signatures.find(
    (candidate) => candidate.hint().toString('hex') === hint
  )
  if (!decorated) {
    return { present: false, valid: false }
  }

  try {
    return { present: true, valid: keypair.verify(message, decorated.signature()) }
  } catch {
    return { present: true, valid: false }
  }
}

/**
 * Verifies a wallet-signed SEP-10 challenge envelope against the server's
 * configuration. Pure check: persistence (single-use consumption) is handled
 * by the store layer so verification and consumption stay atomic.
 */
export function verifySep10Challenge({
  walletAddress,
  signedChallengeXdr,
  now = new Date(),
}: {
  walletAddress: string
  signedChallengeXdr: string
  now?: Date
}): Sep10Verification {
  if (!isValidStellarAddress(walletAddress)) {
    return { ok: false, code: 'INVALID_WALLET_ADDRESS' }
  }

  const config = getSep10Config()
  const clientAccount = normalizeWalletAddress(walletAddress)
  const clientKeypair = Keypair.fromPublicKey(clientAccount)

  let transaction: Transaction
  try {
    const parsed = TransactionBuilder.fromXDR(
      signedChallengeXdr,
      config.networkPassphrase
    )
    if (!(parsed instanceof Transaction)) {
      return { ok: false, code: 'MALFORMED_CHALLENGE' }
    }
    transaction = parsed
  } catch {
    return { ok: false, code: 'MALFORMED_CHALLENGE' }
  }

  // Server authorization: the envelope must be sourced from the configured
  // SEP-10 server signing account.
  if (normalizeWalletAddress(transaction.source) !== config.serverAccountId) {
    return { ok: false, code: 'WRONG_SERVER_ACCOUNT' }
  }

  if (String(transaction.sequence) !== '0') {
    return { ok: false, code: 'WRONG_SEQUENCE' }
  }

  // Structure: exactly one manageData operation issued by this server. The
  // server never issues SEP-10 client-domain operations, so any extra
  // operation is unexpected input.
  if (transaction.operations.length !== 1) {
    return { ok: false, code: 'INVALID_OPERATION' }
  }

  const operation = transaction.operations[0] as {
    type?: string
    name?: string
    value?: Buffer | null
    source?: string
  }

  if (operation.type !== 'manageData') {
    return { ok: false, code: 'INVALID_OPERATION' }
  }

  if (
    !operation.source ||
    normalizeWalletAddress(operation.source) !== clientAccount
  ) {
    return { ok: false, code: 'ACCOUNT_MISMATCH' }
  }

  const expectedKey = buildManageDataKey(config.homeDomain)
  if (operation.name !== expectedKey) {
    return { ok: false, code: 'DOMAIN_MISMATCH' }
  }

  const nonce = operation.value
  if (!nonce || nonce.length !== SEP10_NONCE_BYTES) {
    return { ok: false, code: 'INVALID_OPERATION' }
  }

  const timeBounds = transaction.timeBounds
  if (!timeBounds) {
    return { ok: false, code: 'INVALID_TIME_BOUNDS' }
  }

  const nowSeconds = Math.floor(now.getTime() / 1000)
  const maxTime = Number(timeBounds.maxTime)
  const minTime = Number(timeBounds.minTime)
  if (!Number.isFinite(maxTime) || !Number.isFinite(minTime)) {
    return { ok: false, code: 'INVALID_TIME_BOUNDS' }
  }

  if (maxTime <= nowSeconds) {
    return { ok: false, code: 'CHALLENGE_EXPIRED' }
  }

  // The challenge may not outlive the configured issuance window: its upper
  // time bound must remain within the challenge TTL (plus clock skew), and
  // it must already be valid (min bound in the past or zero).
  if (minTime > nowSeconds) {
    return { ok: false, code: 'INVALID_TIME_BOUNDS' }
  }

  const maxLifetime = config.challengeTtlSeconds + 60
  if (maxTime - nowSeconds > maxLifetime) {
    return { ok: false, code: 'INVALID_TIME_BOUNDS' }
  }

  // Network + authorization: signatures are checked against the hash of the
  // envelope computed with the configured network passphrase. A challenge
  // built or signed for a different network produces a different hash and
  // fails here.
  const hash = transaction.hash()

  const serverSignature = hasValidSignature(transaction, config.serverKeypair, hash)
  if (!serverSignature.present) {
    return { ok: false, code: 'MISSING_SERVER_SIGNATURE' }
  }
  if (!serverSignature.valid) {
    return { ok: false, code: 'INVALID_SERVER_SIGNATURE' }
  }

  const clientSignature = hasValidSignature(transaction, clientKeypair, hash)
  if (!clientSignature.present) {
    return { ok: false, code: 'MISSING_CLIENT_SIGNATURE' }
  }
  if (!clientSignature.valid) {
    return { ok: false, code: 'INVALID_CLIENT_SIGNATURE' }
  }

  return {
    ok: true,
    walletAddress: clientAccount,
    challengeHash: hash.toString('hex'),
    nonceHash: sha256Hex(nonce.toString('base64')),
  }
}
