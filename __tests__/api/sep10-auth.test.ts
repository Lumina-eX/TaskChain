// @vitest-environment node
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { Keypair, Networks, Transaction, TransactionBuilder } from '@stellar/stellar-sdk'

const { mockSql, createSessionMock, setSessionCookiesMock } = vi.hoisted(() => ({
  mockSql: vi.fn(),
  createSessionMock: vi.fn(),
  setSessionCookiesMock: vi.fn(),
}))

vi.mock('@/lib/db', () => ({
  sql: Object.assign(mockSql, { raw: vi.fn() }),
}))

vi.mock('@/lib/security/rateLimit', () => ({
  enforceRateLimit: vi.fn(async () => null),
  buildRateLimitKey: vi.fn(() => 'test-key'),
}))

vi.mock('@/lib/auth/session', () => ({
  createSession: createSessionMock,
  setSessionCookies: setSessionCookiesMock,
}))

import { POST as postChallenge } from '@/app/api/auth/sep10/challenge/route'
import { POST as postVerify } from '@/app/api/auth/sep10/verify/route'

const SERVER = Keypair.random()
const CLIENT = Keypair.random()

const ENV_KEYS = [
  'SEP10_HOME_DOMAIN',
  'SEP10_SERVER_SECRET',
  'STELLAR_NETWORK_PASSPHRASE',
] as const
const savedEnv: Record<string, string | undefined> = {}

function request(path: string, body: unknown): NextRequest {
  return new NextRequest(`http://localhost${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

function jsonRequest(path: string, rawBody: string): NextRequest {
  return new NextRequest(`http://localhost${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: rawBody,
  })
}

function fixtureSession() {
  return {
    walletAddress: CLIENT.publicKey(),
    accessToken: 'access-token',
    refreshToken: 'refresh-token',
    accessTokenExpiresAt: new Date(Date.now() + 60_000),
    refreshTokenExpiresAt: new Date(Date.now() + 60_000),
    refreshJti: 'jti',
  }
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

beforeEach(() => {
  vi.clearAllMocks()
  process.env.SEP10_HOME_DOMAIN = 'taskchain.test'
  process.env.SEP10_SERVER_SECRET = SERVER.secret()
  process.env.STELLAR_NETWORK_PASSPHRASE = Networks.TESTNET
  createSessionMock.mockResolvedValue(fixtureSession())
  mockSql.mockResolvedValue([])
})

describe('POST /api/auth/sep10/challenge', () => {
  it('issues and persists a challenge without leaking secret material', async () => {
    mockSql.mockResolvedValueOnce([])

    const response = await postChallenge(
      request('/api/auth/sep10/challenge', {
        walletAddress: CLIENT.publicKey(),
      })
    )
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.walletAddress).toBe(CLIENT.publicKey())
    expect(body.networkPassphrase).toBe(Networks.TESTNET)
    expect(body.homeDomain).toBe('taskchain.test')
    expect(body.serverAccountId).toBe(SERVER.publicKey())
    expect(typeof body.challengeTransaction).toBe('string')
    expect(body.expiresAt).toBeDefined()
    expect(JSON.stringify(body)).not.toContain(SERVER.secret())

    // One persistence call for the challenge record.
    expect(mockSql).toHaveBeenCalledTimes(1)

    const transaction = TransactionBuilder.fromXDR(
      body.challengeTransaction,
      Networks.TESTNET
    ) as Transaction
    expect(transaction.source).toBe(SERVER.publicKey())
    expect(String(transaction.sequence)).toBe('0')
    expect(transaction.operations[0]).toMatchObject({
      type: 'manageData',
      name: 'taskchain.test auth',
      source: CLIENT.publicKey(),
    })
  })

  it('rejects invalid wallet addresses with 400', async () => {
    const response = await postChallenge(
      request('/api/auth/sep10/challenge', { walletAddress: 'GABC' })
    )
    expect(response.status).toBe(400)
    const body = await response.json()
    expect(body.code).toBe('INVALID_WALLET_ADDRESS')
  })

  it('rejects invalid JSON bodies with 400', async () => {
    const response = await postChallenge(
      jsonRequest('/api/auth/sep10/challenge', '{not-json')
    )
    expect(response.status).toBe(400)
  })

  it('fails closed with 503 when SEP-10 is not configured', async () => {
    delete process.env.SEP10_SERVER_SECRET

    const response = await postChallenge(
      request('/api/auth/sep10/challenge', {
        walletAddress: CLIENT.publicKey(),
      })
    )
    expect(response.status).toBe(503)
    const body = await response.json()
    expect(body.code).toBe('SEP10_NOT_CONFIGURED')
  })
})

describe('POST /api/auth/sep10/verify', () => {
  async function signedChallengeForWallet(): Promise<string> {
    const challengeResponse = await postChallenge(
      request('/api/auth/sep10/challenge', {
        walletAddress: CLIENT.publicKey(),
      })
    )
    const challengeBody = await challengeResponse.json()
    const transaction = TransactionBuilder.fromXDR(
      challengeBody.challengeTransaction,
      Networks.TESTNET
    ) as Transaction
    transaction.sign(CLIENT)
    return transaction.toXDR()
  }

  it('creates exactly one session for a valid signed challenge', async () => {
    const signedXdr = await signedChallengeForWallet()

    mockSql.mockResolvedValueOnce([{ id: 1 }]) // consume guard succeeds
    const response = await postVerify(
      request('/api/auth/sep10/verify', {
        walletAddress: CLIENT.publicKey(),
        signedChallengeXdr: signedXdr,
      })
    )
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.walletAddress).toBe(CLIENT.publicKey())
    expect(body.accessToken).toBe('access-token')
    expect(createSessionMock).toHaveBeenCalledTimes(1)
    expect(createSessionMock.mock.calls[0][1]).toBe(CLIENT.publicKey())
    expect(setSessionCookiesMock).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(body)).not.toContain(SERVER.secret())
  })

  it('creates a session only after challenge verification passes', async () => {
    const response = await postVerify(
      request('/api/auth/sep10/verify', {
        walletAddress: CLIENT.publicKey(),
        signedChallengeXdr: 'not-an-envelope',
      })
    )

    expect(response.status).toBe(400)
    expect(createSessionMock).not.toHaveBeenCalled()
    expect(mockSql).not.toHaveBeenCalled()
  })

  it('rejects replayed and unrecognized challenges without a second session', async () => {
    const signedXdr = await signedChallengeForWallet()

    // First submission wins the guarded consume; replay finds nothing.
    mockSql.mockResolvedValueOnce([{ id: 1 }])
    mockSql.mockResolvedValueOnce([])

    const first = await postVerify(
      request('/api/auth/sep10/verify', {
        walletAddress: CLIENT.publicKey(),
        signedChallengeXdr: signedXdr,
      })
    )
    const replay = await postVerify(
      request('/api/auth/sep10/verify', {
        walletAddress: CLIENT.publicKey(),
        signedChallengeXdr: signedXdr,
      })
    )

    expect(first.status).toBe(200)
    expect(replay.status).toBe(401)
    const body = await replay.json()
    expect(body.code).toBe('CHALLENGE_NOT_RECOGNIZED')
    expect(createSessionMock).toHaveBeenCalledTimes(1)
  })

  it('rejects concurrent duplicate submissions with at most one session', async () => {
    const signedXdr = await signedChallengeForWallet()

    // Simulate the guarded UPDATE racing: exactly one call returns a row.
    mockSql.mockReset()
    mockSql.mockResolvedValue([])
    let pending: Array<(value: unknown) => void> = []
    mockSql.mockImplementation(
      () =>
        new Promise((resolve) => {
          pending.push(resolve)
          if (pending.length === 2) {
            pending[0]([{ id: 1 }])
            pending[1]([])
            pending = []
          }
        })
    )

    const [first, second] = await Promise.all([
      postVerify(
        request('/api/auth/sep10/verify', {
          walletAddress: CLIENT.publicKey(),
          signedChallengeXdr: signedXdr,
        })
      ),
      postVerify(
        request('/api/auth/sep10/verify', {
          walletAddress: CLIENT.publicKey(),
          signedChallengeXdr: signedXdr,
        })
      ),
    ])

    expect([first.status, second.status].sort()).toEqual([200, 401])
    expect(createSessionMock).toHaveBeenCalledTimes(1)
  })

  it('rejects a wallet mismatch between the request and the signed operation', async () => {
    const signedXdr = await signedChallengeForWallet()

    mockSql.mockResolvedValueOnce([{ id: 1 }])
    const response = await postVerify(
      request('/api/auth/sep10/verify', {
        walletAddress: Keypair.random().publicKey(),
        signedChallengeXdr: signedXdr,
      })
    )

    expect(response.status).toBe(401)
    expect((await response.json()).code).toBe('ACCOUNT_MISMATCH')
    expect(createSessionMock).not.toHaveBeenCalled()
  })

  it('rejects unsigned challenges with an actionable error', async () => {
    const challengeResponse = await postChallenge(
      request('/api/auth/sep10/challenge', {
        walletAddress: CLIENT.publicKey(),
      })
    )
    const challengeBody = await challengeResponse.json()

    const response = await postVerify(
      request('/api/auth/sep10/verify', {
        walletAddress: CLIENT.publicKey(),
        signedChallengeXdr: challengeBody.challengeTransaction,
      })
    )

    expect(response.status).toBe(401)
    expect((await response.json()).code).toBe('MISSING_CLIENT_SIGNATURE')
    expect(createSessionMock).not.toHaveBeenCalled()
  })

  it('rejects invalid bodies with 400', async () => {
    const missing = await postVerify(jsonRequest('/api/auth/sep10/verify', '{}'))
    expect(missing.status).toBe(400)

    const invalidAddress = await postVerify(
      request('/api/auth/sep10/verify', {
        walletAddress: 'GABC',
        signedChallengeXdr: 'AAAA',
      })
    )
    expect(invalidAddress.status).toBe(400)
  })

  it('returns 500 without leaking details when persistence fails', async () => {
    const signedXdr = await signedChallengeForWallet()
    mockSql.mockRejectedValueOnce(new Error('db down: secret-internal-detail'))

    const response = await postVerify(
      request('/api/auth/sep10/verify', {
        walletAddress: CLIENT.publicKey(),
        signedChallengeXdr: signedXdr,
      })
    )

    expect(response.status).toBe(500)
    const body = await response.json()
    expect(body.code).toBe('SEP10_VERIFICATION_FAILED')
    expect(JSON.stringify(body)).not.toContain('secret-internal-detail')
    expect(createSessionMock).not.toHaveBeenCalled()
  })
})
