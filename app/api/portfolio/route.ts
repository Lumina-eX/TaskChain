import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/middleware'
import {
  CreatePortfolioEntrySchema,
  PortfolioError,
  portfolioService,
} from '@/lib/portfolio'

export const dynamic = 'force-dynamic'

export const POST = withAuth(async (request: NextRequest, auth) => {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Request body must be valid JSON', code: 'INVALID_JSON' }, { status: 400 })
  }
  const parsed = CreatePortfolioEntrySchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid portfolio entry', code: 'VALIDATION_ERROR', details: parsed.error.flatten() },
      { status: 422 },
    )
  }
  try {
    const user = await portfolioService.requireFreelancer(auth.walletAddress)
    const entry = await portfolioService.create(user.id, parsed.data)
    return NextResponse.json({ data: entry }, { status: 201, headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    if (error instanceof PortfolioError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status })
    }
    console.error('[POST /api/portfolio]', error)
    return NextResponse.json({ error: 'Unable to create portfolio entry', code: 'PORTFOLIO_CREATE_FAILED' }, { status: 500 })
  }
})
