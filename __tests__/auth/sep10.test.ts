// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { randomBytes } from 'crypto'
import {
  xdr as StellarSdkXdr,
  Networks,
  Operation,
  TransactionBuilder,
  Account,
  Keypair,
  Transaction,
} from '@stellar/stellar-sdk'

import {
  buildSep10Challenge,
  buildManageDataKey,
  getSep10Config,
  verifySep10Challenge,
  Sep10ConfigError,
  type Sep10FailureCode,
} from '@/lib/auth/sep10'

const SERVER = Keypair.random()
const CLIENT = Keypair.random()
const OTHER = Keypair.random()

const ENV_KEYS = [
  'SEP10_HOME_DOMAIN',
  'SEP10_WEB_AUTH_DOMAIN',
  'SEP10_SERVER_SECRET',
  'SEP10_SERVER_ACCOUNT_ID',
  'SEP10_CHALLENGE_TTL_SECONDS',
  'STELLAR_NETWORK_PASSPHRASE',
] as const

const savedEnv: Record<string, string | undefined> = {}

function setEnv(overrides: Record<string, string | undefined> = {}) {
  const base: Record<string, string | undefined> = {
    SEP10_HOME_DOMAIN: 'taskchain.test',
    SEP10_SERVER_SECRET: SERVER.secret(),
    STELLAR_NETWORK_PASSPHRASE: Networks.TESTNET,
    SEP10_CHALLENGE_TTL_SECONDS: undefined,
    SEP10_WEB_AUTH_DOMAIN: undefined,
    SEP10_SERVER_ACCOUNT_ID: undefined,
    ...overrides,
  }
  for (const key of ENV_KEYS) {
    if (base[key] === undefined) delete process.env[key]
    else process.env[key] = base[key] as string
  }
}

type ChallengeOverrides = {
  homeDomain?: string
  networkPassphrase?: string
  opKey?: string
  opSource?: string
  sequence?: string
  extraOp?: boolean
  lifetimeSeconds?: number
  serverAccount?: string
  serverSigner?: Keypair | null
  clientSigner?: Keypair | null
  nonceBytes?: number
  now?: Date
}

/** Builds a wallet-style signed challenge envelope directly from primitives. */
function craftSignedChallenge(overrides: ChallengeOverrides = {}): string {
  const {
    homeDomain = 'taskchain.test',
    networkPassphrase = Networks.TESTNET,
    opKey = `${homeDomain} auth`,
    opSource = CLIENT.publicKey(),
    sequence = '-1',
    extraOp = false,
    lifetimeSeconds = 300,
    serverAccount = SERVER.publicKey(),
    serverSigner = SERVER,
    clientSigner = CLIENT,
    nonceBytes = 48,
    now = new Date(),
  } = overrides

  const builder = new TransactionBuilder(new Account(serverAccount, sequence), {
    fee: '100',
    networkPassphrase,
    timebounds: {
      minTime: 0,
      maxTime: Math.floor(now.getTime() / 1000) + lifetimeSeconds,
    },
  })

  builder.addOperation(
    Operation.manageData({
      name: opKey,
      value: Buffer.alloc(nonceBytes, 7),
      source: opSource,
    })
  )
  if (extraOp) {
    builder.addOperation(Operation.manageData({ name: 'extra', value: 'x' }))
  }

  const transaction = builder.build()
  if (serverSigner) transaction.sign(serverSigner)
  if (clientSigner) transaction.sign(clientSigner)
  return transaction.toXDR()
}


const verifyCode = (
  args: Parameters<typeof verifySep10Challenge>[0]
): Sep10FailureCode => {
  const result = verifySep10Challenge(args)
  if (result.ok) throw new Error('expected the challenge to be rejected')
  return result.code
}

beforeAll(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key]
})

afterAll(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key]
    else process.env[key] = savedEnv[key]
  }
})

describe('SEP-10 configuration', () => {
  beforeEach(() => setEnv())

  it('resolves the server account from the secret key', () => {
    const config = getSep10Config()
    expect(config.serverAccountId).toBe(SERVER.publicKey())
    expect(config.homeDomain).toBe('taskchain.test')
    expect(config.networkPassphrase).toBe(Networks.TESTNET)
    expect(config.challengeTtlSeconds).toBe(300)
  })

  it('defaults the network passphrase to Testnet and web-auth domain to home domain', () => {
    delete process.env.STELLAR_NETWORK_PASSPHRASE
    delete process.env.SEP10_WEB_AUTH_DOMAIN
    const config = getSep10Config()
    expect(config.networkPassphrase).toBe(Networks.TESTNET)
    expect(config.webAuthDomain).toBe('taskchain.test')
  })

  it('clamps the challenge TTL into [30, 300] seconds', () => {
    process.env.SEP10_CHALLENGE_TTL_SECONDS = '9999'
    expect(getSep10Config().challengeTtlSeconds).toBe(300)
    process.env.SEP10_CHALLENGE_TTL_SECONDS = '1'
    expect(getSep10Config().challengeTtlSeconds).toBe(30)
    process.env.SEP10_CHALLENGE_TTL_SECONDS = '120'
    expect(getSep10Config().challengeTtlSeconds).toBe(120)
  })

  it('fails closed when the server secret is missing or invalid', () => {
    delete process.env.SEP10_SERVER_SECRET
    expect(() => getSep10Config()).toThrow(Sep10ConfigError)

    process.env.SEP10_SERVER_SECRET = 'not-a-secret-key'
    expect(() => getSep10Config()).toThrow(Sep10ConfigError)
  })

  it('fails closed when the home domain is missing', () => {
    delete process.env.SEP10_HOME_DOMAIN
    expect(() => getSep10Config()).toThrow(Sep10ConfigError)
  })

  it('rejects a server account id that contradicts the secret', () => {
    process.env.SEP10_SERVER_ACCOUNT_ID = OTHER.publicKey()
    expect(() => getSep10Config()).toThrow(Sep10ConfigError)
  })

  it('config errors never embed secret key material', () => {
    process.env.SEP10_SERVER_SECRET = 'not-a-secret-key'
    try {
      getSep10Config()
      expect.unreachable('should have thrown')
    } catch (error) {
      expect((error as Error).message).not.toContain('not-a-secret-key')
    }
  })
})

describe('buildSep10Challenge', () => {
  beforeEach(() => setEnv())

  it('issues a SEP-10 compliant, server-signed challenge envelope', () => {
    const challenge = buildSep10Challenge({ walletAddress: CLIENT.publicKey() })

    const transaction = TransactionBuilder.fromXDR(
      challenge.challengeXdr,
      Networks.TESTNET
    ) as Transaction

    expect(transaction.source).toBe(SERVER.publicKey())
    expect(String(transaction.sequence)).toBe('0')
    expect(transaction.operations).toHaveLength(1)

    const operation = transaction.operations[0] as {
      type: string
      name: string
      value: Buffer
      source?: string
    }
    expect(operation.type).toBe('manageData')
    expect(operation.name).toBe(buildManageDataKey('taskchain.test'))
    expect(operation.source).toBe(CLIENT.publicKey())
    expect(operation.value).toHaveLength(48)

    const maxTime = Number(transaction.timeBounds?.maxTime)
    expect(maxTime).toBeGreaterThan(Math.floor(Date.now() / 1000))
    expect(maxTime).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 300)

    const serverSignature = transaction.signatures.find(
      (candidate) =>
        candidate.hint().toString('hex') ===
        SERVER.rawPublicKey().subarray(28).toString('hex')
    )
    expect(serverSignature).toBeDefined()
    expect(SERVER.verify(transaction.hash(), serverSignature!.signature())).toBe(true)

    expect(challenge.walletAddress).toBe(CLIENT.publicKey())
    expect(challenge.challengeHash).toMatch(/^[0-9a-f]{64}$/)
    expect(challenge.nonceHash).toMatch(/^[0-9a-f]{64}$/)
    expect(JSON.stringify(challenge)).not.toContain(SERVER.secret())
  })

  it('issues distinct nonces per challenge', () => {
    const a = buildSep10Challenge({ walletAddress: CLIENT.publicKey() })
    const b = buildSep10Challenge({ walletAddress: CLIENT.publicKey() })
    expect(a.challengeHash).not.toBe(b.challengeHash)
    expect(a.nonceHash).not.toBe(b.nonceHash)
  })

  it('rejects invalid wallet addresses', () => {
    expect(() => buildSep10Challenge({ walletAddress: 'GABC' })).toThrow()
  })

  it('fails closed when not configured', () => {
    delete process.env.SEP10_SERVER_SECRET
    expect(() => buildSep10Challenge({ walletAddress: CLIENT.publicKey() })).toThrow(
      Sep10ConfigError
    )
  })
})

describe('verifySep10Challenge', () => {
  beforeEach(() => setEnv())

  it('accepts a valid SEP-10 success vector', () => {
    const signed = craftSignedChallenge()
    const result = verifySep10Challenge({
      walletAddress: CLIENT.publicKey(),
      signedChallengeXdr: signed,
    })

    expect(result).toEqual({
      ok: true,
      walletAddress: CLIENT.publicKey(),
      challengeHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      nonceHash: expect.stringMatching(/^[0-9a-f]{64}$/),
    })
  })

  it('accepts a challenge built and signed through the production builder', () => {
    const challenge = buildSep10Challenge({ walletAddress: CLIENT.publicKey() })
    const transaction = TransactionBuilder.fromXDR(
      challenge.challengeXdr,
      Networks.TESTNET
    ) as Transaction
    transaction.sign(CLIENT)

    const result = verifySep10Challenge({
      walletAddress: CLIENT.publicKey(),
      signedChallengeXdr: transaction.toXDR(),
    })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.challengeHash).toBe(challenge.challengeHash)
      expect(result.nonceHash).toBe(challenge.nonceHash)
    }
  })

  it('rejects malformed envelopes', () => {
    expect(
      verifyCode({
        walletAddress: CLIENT.publicKey(),
        signedChallengeXdr: 'not-an-envelope',
      })
    ).toBe('MALFORMED_CHALLENGE')

    const unsigned = craftSignedChallenge({ clientSigner: null, serverSigner: SERVER })
    const base64 = unsigned.replace(/.{10}$/, '!!!!')
    expect(
      verifyCode({
        walletAddress: CLIENT.publicKey(),
        signedChallengeXdr: base64,
      })
    ).toBe('MALFORMED_CHALLENGE')
  })

  it('rejects challenges sourced from a foreign server account', () => {
    const signed = craftSignedChallenge({
      serverAccount: OTHER.publicKey(),
      serverSigner: OTHER,
    })
    expect(
      verifyCode({
        walletAddress: CLIENT.publicKey(),
        signedChallengeXdr: signed,
      })
    ).toBe('WRONG_SERVER_ACCOUNT')
  })

  it('rejects a non-zero sequence number', () => {
    const signed = craftSignedChallenge({ sequence: '0' })
    expect(
      verifyCode({
        walletAddress: CLIENT.publicKey(),
        signedChallengeXdr: signed,
      })
    ).toBe('WRONG_SEQUENCE')
  })

  it('rejects challenges with extra operations', () => {
    const signed = craftSignedChallenge({ extraOp: true })
    expect(
      verifyCode({
        walletAddress: CLIENT.publicKey(),
        signedChallengeXdr: signed,
      })
    ).toBe('INVALID_OPERATION')
  })

  it('rejects challenges whose operation is sourced from another account', () => {
    const signed = craftSignedChallenge({ opSource: OTHER.publicKey() })
    expect(
      verifyCode({
        walletAddress: CLIENT.publicKey(),
        signedChallengeXdr: signed,
      })
    ).toBe('ACCOUNT_MISMATCH')
  })

  it('rejects challenges carrying the wrong home domain key', () => {
    const signed = craftSignedChallenge({ opKey: 'evil.example auth' })
    expect(
      verifyCode({
        walletAddress: CLIENT.publicKey(),
        signedChallengeXdr: signed,
      })
    ).toBe('DOMAIN_MISMATCH')
  })

  it('rejects challenges built and signed for a different network', () => {
    const signed = craftSignedChallenge({ networkPassphrase: Networks.PUBLIC })
    expect(
      verifyCode({
        walletAddress: CLIENT.publicKey(),
        signedChallengeXdr: signed,
      })
    ).toBe('INVALID_SERVER_SIGNATURE')
  })

  it('rejects challenges whose wallet signature was made for a different network', () => {
    const serverSigned = craftSignedChallenge({ clientSigner: null })

    // Server signature is valid for Testnet; client re-hashes the envelope
    // with the mainnet passphrase, producing an invalid wallet signature.
    const transaction = TransactionBuilder.fromXDR(
      serverSigned,
      Networks.TESTNET
    ) as Transaction
    const mainnetClone = TransactionBuilder.fromXDR(
      serverSigned,
      Networks.PUBLIC
    ) as Transaction
    mainnetClone.sign(CLIENT)
    for (const signature of mainnetClone.signatures) {
      transaction.signatures.push(signature)
    }

    expect(
      verifyCode({
        walletAddress: CLIENT.publicKey(),
        signedChallengeXdr: transaction.toXDR(),
      })
    ).toBe('INVALID_CLIENT_SIGNATURE')
  })

  it('rejects expired challenges', () => {
    const issued = new Date(Date.now() - 10 * 60 * 1000)
    const signed = craftSignedChallenge({ now: issued })
    expect(
      verifyCode({
        walletAddress: CLIENT.publicKey(),
        signedChallengeXdr: signed,
      })
    ).toBe('CHALLENGE_EXPIRED')
  })

  it('rejects challenges with an oversized lifetime', () => {
    const signed = craftSignedChallenge({ lifetimeSeconds: 24 * 60 * 60 })
    expect(
      verifyCode({
        walletAddress: CLIENT.publicKey(),
        signedChallengeXdr: signed,
      })
    ).toBe('INVALID_TIME_BOUNDS')
  })

  it('rejects a nonce that is not 48 bytes', () => {
    const signed = craftSignedChallenge({ nonceBytes: 16 })
    expect(
      verifyCode({
        walletAddress: CLIENT.publicKey(),
        signedChallengeXdr: signed,
      })
    ).toBe('INVALID_OPERATION')
  })

  it('rejects challenges missing the server signature', () => {
    const signed = craftSignedChallenge({ serverSigner: OTHER })
    // Rebuild without any server signature but the right source account.
    const builder = new TransactionBuilder(new Account(SERVER.publicKey(), '-1'), {
      fee: '100',
      networkPassphrase: Networks.TESTNET,
      timebounds: { minTime: 0, maxTime: Math.floor(Date.now() / 1000) + 300 },
    })
    builder.addOperation(
      Operation.manageData({
        name: 'taskchain.test auth',
        value: Buffer.alloc(48, 7),
        source: CLIENT.publicKey(),
      })
    )
    const transaction = builder.build()
    transaction.sign(CLIENT)

    expect(
      verifyCode({
        walletAddress: CLIENT.publicKey(),
        signedChallengeXdr: transaction.toXDR(),
      })
    ).toBe('MISSING_SERVER_SIGNATURE')
  })

  it('rejects a forged server signature', () => {
    const signed = craftSignedChallenge({
      clientSigner: null,
      serverSigner: null,
    })
    const transaction = TransactionBuilder.fromXDR(
      signed,
      Networks.TESTNET
    ) as Transaction
    transaction.sign(CLIENT)
    // Transplant a signature that carries the server hint but garbage bytes.
    transaction.signatures.push(
      new StellarSdkXdr.DecoratedSignature({
        hint: SERVER.rawPublicKey().subarray(28),
        signature: randomBytes(64),
      })
    )
    expect(
      verifyCode({
        walletAddress: CLIENT.publicKey(),
        signedChallengeXdr: transaction.toXDR(),
      })
    ).toBe('INVALID_SERVER_SIGNATURE')
  })

  it('rejects challenges missing the wallet signature', () => {
    const signed = craftSignedChallenge({ clientSigner: null })
    expect(
      verifyCode({
        walletAddress: CLIENT.publicKey(),
        signedChallengeXdr: signed,
      })
    ).toBe('MISSING_CLIENT_SIGNATURE')
  })

  it('rejects an invalid wallet signature', () => {
    // Server-signed envelope carrying a wallet-signature hint with forged
    // signature bytes: structure and hints look right, the signature does not.
    const signed = craftSignedChallenge({ clientSigner: null })
    const transaction = TransactionBuilder.fromXDR(
      signed,
      Networks.TESTNET
    ) as Transaction
    transaction.signatures.push(
      new StellarSdkXdr.DecoratedSignature({
        hint: CLIENT.rawPublicKey().subarray(28),
        signature: randomBytes(64),
      })
    )
    expect(
      verifyCode({
        walletAddress: CLIENT.publicKey(),
        signedChallengeXdr: transaction.toXDR(),
      })
    ).toBe('INVALID_CLIENT_SIGNATURE')
  })

  it('rejects invalid wallet addresses', () => {
    const signed = craftSignedChallenge()
    expect(
      verifyCode({
        walletAddress: 'GABC',
        signedChallengeXdr: signed,
      })
    ).toBe('INVALID_WALLET_ADDRESS')
  })
})
