import { NextRequest, NextResponse } from 'next/server'
import { withAdmin, AdminContext } from '@/lib/auth/adminMiddleware'
import {
  assetRegistry,
  AssetConfigurationError,
} from '@/lib/escrow/assets'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  return withAdmin(async (req: NextRequest, auth: AdminContext) => {
    let body: unknown
    try {
      body = await req.json()
    } catch {
      return NextResponse.json(
        { error: 'Request body must be valid JSON', code: 'INVALID_JSON' },
        { status: 400 }
      )
    }

    const input = body as {
      action?: unknown
      code?: unknown
      contractAddress?: unknown
      decimals?: unknown
    }
    if (
      (input.action !== 'add' && input.action !== 'remove') ||
      typeof input.code !== 'string' ||
      typeof input.contractAddress !== 'string' ||
      typeof input.decimals !== 'number'
    ) {
      return NextResponse.json(
        {
          error: 'action, code, contractAddress and decimals are required',
          code: 'VALIDATION_ERROR',
        },
        { status: 400 }
      )
    }

    try {
      await assetRegistry.update({
        networkPassphrase:
          process.env.STELLAR_NETWORK_PASSPHRASE ??
          'Test SDF Network ; September 2015',
        code: input.code,
        contractAddress: input.contractAddress,
        decimals: input.decimals,
        enabled: input.action === 'add',
        actorUserId: auth.userId,
        actorWallet: auth.walletAddress,
      })

      return NextResponse.json(
        {
          success: true,
          networkPassphrase:
            process.env.STELLAR_NETWORK_PASSPHRASE ??
            'Test SDF Network ; September 2015',
          code: input.code,
          enabled: input.action === 'add',
        },
        { status: 200 }
      )
    } catch (err) {
      if (err instanceof AssetConfigurationError) {
        return NextResponse.json(
          { error: err.message, code: 'ASSET_CONFIGURATION_INVALID' },
          { status: 400 }
        )
      }
      console.error('[admin/escrow/assets] Failed to update allowlist:', err)
      return NextResponse.json(
        { error: 'Internal server error', code: 'INTERNAL_ERROR' },
        { status: 500 }
      )
    }
  })(request)
}
