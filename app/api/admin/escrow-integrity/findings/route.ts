import { NextRequest, NextResponse } from 'next/server'
import { withRbac } from '@/lib/auth/rbacMiddleware'
import { escrowIntegrityService } from '@/lib/escrow-integrity'

export const dynamic = 'force-dynamic'

export const GET = withRbac('reconciliation:view', async (request: NextRequest) => {
  const params = request.nextUrl.searchParams
  const limit = Number(params.get('limit') ?? 50)
  const offset = Number(params.get('offset') ?? 0)
  const status = params.get('status')
  const reasonCode = params.get('reasonCode')
  const contractId = params.get('contractId')
  if (contractId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(contractId)) {
    return NextResponse.json({ error: 'contractId must be a valid UUID', code: 'INVALID_CONTRACT_ID' }, { status: 422 })
  }
  if (status && !['open', 'investigating', 'resolved'].includes(status)) {
    return NextResponse.json({ error: 'Invalid review status', code: 'INVALID_STATUS' }, { status: 422 })
  }
  if (reasonCode && ![
    'balance_mismatch',
    'missing_application_transaction',
    'duplicate_application_entry',
    'unexpected_state_transition',
    'asset_mismatch',
  ].includes(reasonCode)) {
    return NextResponse.json({ error: 'Invalid reason code', code: 'INVALID_REASON_CODE' }, { status: 422 })
  }
  try {
    const findings = await escrowIntegrityService.listFindings({
      limit,
      offset,
      status,
      reasonCode,
      contractId,
    })
    const hasMore = findings.length === limit
    return NextResponse.json({
      findings,
      pagination: { limit, offset, hasMore, nextOffset: hasMore ? offset + limit : null },
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to list findings'
    const invalid = message.startsWith('limit ') || message.startsWith('offset ')
    if (!invalid) console.error('[escrow-integrity findings GET]', error)
    return NextResponse.json(
      { error: invalid ? message : 'Internal server error', code: invalid ? 'INVALID_QUERY' : 'INTERNAL_ERROR' },
      { status: invalid ? 422 : 500 }
    )
  }
})
