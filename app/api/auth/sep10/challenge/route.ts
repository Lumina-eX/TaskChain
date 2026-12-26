export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { buildSep10Challenge, Sep10ConfigError } from '@/lib/auth/sep10'
import { saveSep10Challenge } from '@/lib/auth/store'
import { enforceRateLimit, buildRateLimitKey } from '@/lib/security/rateLimit'
import { parseJson } from '@/lib/security/validation'
import { isValidStellarAddress, normalizeWalletAddress } from '@/lib/auth/stellar'
import { z } from 'zod'

const challengeBodySchema = z.object({
  walletAddress: z.string().trim().min(1).max(56),
})

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const parsed = await parseJson(request, challengeBodySchema)
    if ('response' in parsed) return parsed.response

    const walletAddress = parsed.data.walletAddress

    const limited = await enforceRateLimit(request, {
      key: buildRateLimitKey(request, 'auth:sep10:challenge', walletAddress),
      limit: 5,
      windowMs: 60_000,
    })
    if (limited) return limited

    if (!isValidStellarAddress(walletAddress)) {
      return NextResponse.json(
        { error: 'Invalid wallet address', code: 'INVALID_WALLET_ADDRESS' },
        { status: 400 }
      )
    }

    const normalizedWallet = normalizeWalletAddress(walletAddress)

    let challenge
    try {
      challenge = buildSep10Challenge({ walletAddress: normalizedWallet })
    } catch (error) {
      if (error instanceof Sep10ConfigError) {
        return NextResponse.json(
          { error: 'SEP-10 authentication is not configured', code: error.code },
          { status: 503 }
        )
      }
      return NextResponse.json(
        { error: 'Invalid wallet address', code: 'INVALID_WALLET_ADDRESS' },
        { status: 400 }
      )
    }

    await saveSep10Challenge({
      walletAddress: challenge.walletAddress,
      challengeHash: challenge.challengeHash,
      nonceHash: challenge.nonceHash,
      serverAccount: challenge.serverAccountId,
      expiresAt: challenge.expiresAt,
    })

    // Only non-secret challenge material is returned to the wallet client.
    return NextResponse.json(
      {
        walletAddress: challenge.walletAddress,
        networkPassphrase: challenge.networkPassphrase,
        homeDomain: challenge.homeDomain,
        webAuthDomain: challenge.webAuthDomain,
        serverAccountId: challenge.serverAccountId,
        challengeTransaction: challenge.challengeXdr,
        expiresAt: challenge.expiresAt.toISOString(),
      },
      { status: 200 }
    )
  } catch {
    return NextResponse.json(
      { error: 'Failed to create SEP-10 challenge', code: 'CHALLENGE_ISSUE_FAILED' },
      { status: 500 }
    )
  }
}
