import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/middleware'
import { PortfolioError, portfolioService } from '@/lib/portfolio'

export const dynamic = 'force-dynamic'

export const POST = withAuth(async (request: NextRequest, auth) => {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Request body must be valid JSON', code: 'INVALID_JSON' }, { status: 400 })
  }
  if (
    !body
    || typeof body !== 'object'
    || Array.isArray(body)
    || !Array.isArray((body as Record<string, unknown>).ids)
    || (body as { ids: unknown[] }).ids.some((id) => typeof id !== 'string')
  ) {
    return NextResponse.json({ error: 'ids must be an array of portfolio UUIDs', code: 'INVALID_ORDER' }, { status: 422 })
  }
  try {
    const user = await portfolioService.requireFreelancer(auth.walletAddress)
    await portfolioService.reorder(user.id, (body as { ids: string[] }).ids)
    return NextResponse.json({ success: true }, { status: 200, headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    if (error instanceof PortfolioError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status })
    }
    console.error('[POST /api/portfolio/reorder]', error)
    return NextResponse.json({ error: 'Unable to reorder portfolio entries', code: 'PORTFOLIO_REORDER_FAILED' }, { status: 500 })
  }
})
