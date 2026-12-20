export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { createSession, setSessionCookies } from '@/lib/auth/session'
import {
  Sep10ConfigError,
  verifySep10Challenge,
  type Sep10FailureCode,
} from '@/lib/auth/sep10'
import { consumeSep10Challenge } from '@/lib/auth/store'
import { enforceRateLimit, buildRateLimitKey } from '@/lib/security/rateLimit'
import { parseJson } from '@/lib/security/validation'
import { isValidStellarAddress, normalizeWalletAddress } from '@/lib/auth/stellar'
import { z } from 'zod'

const verifyBodySchema = z.object({
  walletAddress: z.string().trim().min(1).max(56),
  // Base64-encoded transaction envelope. Challenges are small (~400 chars);
  // the ceiling only bounds abuse.
  signedChallengeXdr: z.string().trim().min(1).max(16_384),
})

// Coarse, client-actionable messages. They never explain which signature
// component or bound failed, so attackers get no oracle for free.
const FAILURE_MESSAGES: Record<Sep10FailureCode, string> = {
  SEP10_NOT_CONFIGURED: 'SEP-10 authentication is not available',
  INVALID_WALLET_ADDRESS: 'Invalid wallet address',
  MALFORMED_CHALLENGE: 'The signed challenge is malformed. Request a new challenge and sign it again.',
  WRONG_SERVER_ACCOUNT: 'The challenge was not issued by TaskChain. Request a new challenge.',
  WRONG_SEQUENCE: 'The challenge was modified. Request a new challenge.',
  INVALID_OPERATION: 'The challenge was modified. Request a new challenge.',
  ACCOUNT_MISMATCH: 'The challenge was issued for a different account. Sign with the wallet you registered.',
  DOMAIN_MISMATCH: 'The challenge was issued for a different service domain. Request a new challenge.',
  NETWORK_MISMATCH: 'The challenge is for a different Stellar network. Switch your wallet to Testnet and retry.',
  INVALID_TIME_BOUNDS: 'The challenge time bounds are invalid. Request a new challenge.',
  CHALLENGE_EXPIRED: 'The challenge expired. Request a new challenge and sign it promptly.',
  MISSING_SERVER_SIGNATURE: 'The challenge is not signed by TaskChain. Request a new challenge.',
  INVALID_SERVER_SIGNATURE: 'The challenge is not signed by TaskChain. Request a new challenge.',
  MISSING_CLIENT_SIGNATURE: 'The challenge is not signed by your wallet. Approve the signature request.',
  INVALID_CLIENT_SIGNATURE: 'The wallet signature is invalid. Request a new challenge and sign it again.',
  CHALLENGE_NOT_RECOGNIZED: 'The challenge was not issued by TaskChain or has expired. Request a new challenge.',
  CHALLENGE_ALREADY_USED: 'The challenge has already been used. Request a new challenge.',
}

const STATUS_BY_CODE: Partial<Record<Sep10FailureCode, number>> = {
  SEP10_NOT_CONFIGURED: 503,
  INVALID_WALLET_ADDRESS: 400,
  MALFORMED_CHALLENGE: 400,
  WRONG_SERVER_ACCOUNT: 401,
  WRONG_SEQUENCE: 401,
  INVALID_OPERATION: 401,
  ACCOUNT_MISMATCH: 401,
  DOMAIN_MISMATCH: 401,
  NETWORK_MISMATCH: 401,
  INVALID_TIME_BOUNDS: 401,
  CHALLENGE_EXPIRED: 401,
  MISSING_SERVER_SIGNATURE: 401,
  INVALID_SERVER_SIGNATURE: 401,
  MISSING_CLIENT_SIGNATURE: 401,
  INVALID_CLIENT_SIGNATURE: 401,
  CHALLENGE_NOT_RECOGNIZED: 401,
  CHALLENGE_ALREADY_USED: 401,
}

function failureResponse(code: Sep10FailureCode): NextResponse {
  return NextResponse.json(
    { error: FAILURE_MESSAGES[code], code },
    { status: STATUS_BY_CODE[code] ?? 401 }
  )
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const parsed = await parseJson(request, verifyBodySchema)
    if ('response' in parsed) return parsed.response
    const body = parsed.data

    const limited = await enforceRateLimit(request, {
      key: buildRateLimitKey(request, 'auth:sep10:verify', body.walletAddress),
      limit: 10,
      windowMs: 60_000,
    })
    if (limited) return limited

    if (!isValidStellarAddress(body.walletAddress)) {
      return NextResponse.json(
        { error: 'Invalid wallet address', code: 'INVALID_WALLET_ADDRESS' },
        { status: 400 }
      )
    }

    let verification
    try {
      verification = verifySep10Challenge({
        walletAddress: body.walletAddress,
        signedChallengeXdr: body.signedChallengeXdr,
      })
    } catch (error) {
      if (error instanceof Sep10ConfigError) {
        return failureResponse(error.code)
      }
      return failureResponse('MALFORMED_CHALLENGE')
    }

    if (!verification.ok) {
      return failureResponse(verification.code)
    }

    // Exactly-once consumption: the guarded UPDATE flips a single row, so
    // concurrent submissions of the same signed challenge cannot mint a
    // second session.
    const consumed = await consumeSep10Challenge({
      walletAddress: verification.walletAddress,
      challengeHash: verification.challengeHash,
    })
    if (!consumed) {
      return failureResponse('CHALLENGE_NOT_RECOGNIZED')
    }

    // Session creation follows the existing TaskChain session-security rules
    // (JWT access/refresh pair, hashed refresh tokens, rotation on refresh).
    const session = await createSession(request, verification.walletAddress)
    const response = NextResponse.json(
      {
        walletAddress: normalizeWalletAddress(verification.walletAddress),
        accessToken: session.accessToken,
        accessTokenExpiresAt: session.accessTokenExpiresAt.toISOString(),
        refreshTokenExpiresAt: session.refreshTokenExpiresAt.toISOString(),
      },
      { status: 200 }
    )
    setSessionCookies(response, session)
    return response
  } catch {
    return NextResponse.json(
      { error: 'Authentication failed', code: 'SEP10_VERIFICATION_FAILED' },
      { status: 500 }
    )
  }
}
