import { NextRequest, NextResponse } from 'next/server'
import { withRbac, type RbacContext } from '@/lib/auth/rbacMiddleware'
import { escrowIntegrityService } from '@/lib/escrow-integrity'

export const dynamic = 'force-dynamic'

function pageParams(request: NextRequest): { limit: number; offset: number } {
  const limit = Number(request.nextUrl.searchParams.get('limit') ?? 50)
  const offset = Number(request.nextUrl.searchParams.get('offset') ?? 0)
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new Error('limit must be an integer between 1 and 100')
  }
  if (!Number.isInteger(offset) || offset < 0) {
    throw new Error('offset must be a non-negative integer')
  }
  return { limit, offset }
}

export const GET = withRbac('reconciliation:view', async (request: NextRequest) => {
  try {
    const { limit, offset } = pageParams(request)
    const runs = await escrowIntegrityService.listRuns(limit, offset)
    const hasMore = runs.length === limit
    return NextResponse.json({
      runs,
      pagination: { limit, offset, hasMore, nextOffset: hasMore ? offset + limit : null },
    })
  } catch (error) {
    if (error instanceof Error && (error.message.startsWith('limit ') || error.message.startsWith('offset '))) {
      return NextResponse.json({ error: error.message, code: 'INVALID_QUERY' }, { status: 422 })
    }
    console.error('[escrow-integrity runs GET]', error)
    return NextResponse.json({ error: 'Internal server error', code: 'INTERNAL_ERROR' }, { status: 500 })
  }
})

export const POST = withRbac('reconciliation:run', async (request: NextRequest, auth: RbacContext) => {
  let body: Record<string, unknown> = {}
  try {
    const parsed: unknown = await request.json()
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return NextResponse.json({ error: 'Request body must be an object', code: 'INVALID_JSON' }, { status: 400 })
    }
    body = parsed as Record<string, unknown>
  } catch {
    return NextResponse.json({ error: 'Request body must be valid JSON', code: 'INVALID_JSON' }, { status: 400 })
  }
  const limit = body.limit === undefined ? 25 : Number(body.limit)
  const offset = body.offset === undefined ? 0 : Number(body.offset)
  try {
    const run = await escrowIntegrityService.run({ limit, offset, initiatedBy: auth.userId })
    const status = run.status === 'failed' || run.status === 'completed_with_rpc_errors' ? 207 : 201
    return NextResponse.json({ run }, { status })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Integrity run failed'
    if (message.includes('already in progress')) {
      return NextResponse.json({ error: message, code: 'RUN_IN_PROGRESS' }, { status: 409 })
    }
    if (message.startsWith('limit ') || message.startsWith('offset ')) {
      return NextResponse.json({ error: message, code: 'INVALID_QUERY' }, { status: 422 })
    }
    console.error('[escrow-integrity runs POST]', error)
    return NextResponse.json({ error: 'Integrity run failed', code: 'RUN_FAILED' }, { status: 500 })
  }
})
