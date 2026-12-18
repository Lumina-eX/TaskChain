import { NextRequest, NextResponse } from 'next/server'
import { withAuthCtx } from '@/lib/auth/middleware'
import { readAccessToken, verifyAccessToken } from '@/lib/auth/session'
import { PUBLIC_RATE_LIMIT, PUBLIC_RATE_LIMIT_WINDOW_MS, publicError, publicJson } from '@/lib/publicFreelancerProfile'
import { buildRateLimitKey, enforceRateLimit } from '@/lib/security/rateLimit'
import {
  isPortfolioUuid,
  parsePortfolioPagination,
  PortfolioError,
  portfolioService,
  UpdatePortfolioEntrySchema,
} from '@/lib/portfolio'

export const dynamic = 'force-dynamic'

type RouteContext = { params: Promise<{ portfolioId: string }> }

export async function GET(request: NextRequest, context: RouteContext): Promise<NextResponse> {
  const limited = await enforceRateLimit(request, {
    key: buildRateLimitKey(request, 'public:freelancer-portfolio'),
    limit: PUBLIC_RATE_LIMIT,
    windowMs: PUBLIC_RATE_LIMIT_WINDOW_MS,
  })
  if (limited) return limited

  const { portfolioId: userId } = await context.params
  if (!isPortfolioUuid(userId)) {
    return publicError(400, 'INVALID_USER_ID', 'userId must be a valid UUID')
  }

  let page: number
  let limit: number
  try {
    ({ page, limit } = parsePortfolioPagination(request.nextUrl.searchParams))
  } catch (error) {
    if (error instanceof PortfolioError) return publicError(error.status, error.code, error.message)
    throw error
  }

  try {
    let canViewPrivate = false
    const accessToken = readAccessToken(request)
    if (accessToken) {
      const payload = verifyAccessToken(accessToken)
      if (payload) {
        try {
          const viewer = await portfolioService.resolveUser(payload.walletAddress)
          canViewPrivate = viewer.id === userId || viewer.role === 'admin'
        } catch (error) {
          if (!(error instanceof PortfolioError) || error.code !== 'USER_NOT_FOUND') throw error
        }
      }
    }

    const result = await portfolioService.list(userId, canViewPrivate, page, limit)
    if (canViewPrivate) {
      return NextResponse.json(
        { data: result.entries, meta: result.pagination },
        { headers: { 'Cache-Control': 'private, no-store' } },
      )
    }
    return publicJson(result.entries, result.pagination)
  } catch (error) {
    if (error instanceof PortfolioError) {
      return publicError(error.status, error.code, error.message)
    }
    console.error(`[GET /api/portfolio/${userId}]`, error)
    return publicError(503, 'PORTFOLIO_UNAVAILABLE', 'Unable to load freelancer portfolio')
  }
}

export const PATCH = withAuthCtx(
  async (request: NextRequest, auth, context: RouteContext) => {
    let body: unknown
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: 'Request body must be valid JSON', code: 'INVALID_JSON' }, { status: 400 })
    }
    const parsed = UpdatePortfolioEntrySchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid portfolio update', code: 'VALIDATION_ERROR', details: parsed.error.flatten() },
        { status: 422 },
      )
    }
    try {
      const { portfolioId } = await context.params
      const user = await portfolioService.requireFreelancer(auth.walletAddress)
      const entry = await portfolioService.update(portfolioId, user.id, parsed.data)
      return NextResponse.json({ data: entry }, { status: 200, headers: { 'Cache-Control': 'no-store' } })
    } catch (error) {
      if (error instanceof PortfolioError) {
        return NextResponse.json({ error: error.message, code: error.code }, { status: error.status })
      }
      console.error('[PATCH /api/portfolio/:portfolioId]', error)
      return NextResponse.json({ error: 'Unable to update portfolio entry', code: 'PORTFOLIO_UPDATE_FAILED' }, { status: 500 })
    }
  },
)

export const DELETE = withAuthCtx(
  async (_request: NextRequest, auth, context: RouteContext) => {
    try {
      const { portfolioId } = await context.params
      const user = await portfolioService.requireFreelancer(auth.walletAddress)
      await portfolioService.delete(portfolioId, user.id)
      return new NextResponse(null, { status: 204, headers: { 'Cache-Control': 'no-store' } })
    } catch (error) {
      if (error instanceof PortfolioError) {
        return NextResponse.json({ error: error.message, code: error.code }, { status: error.status })
      }
      console.error('[DELETE /api/portfolio/:portfolioId]', error)
      return NextResponse.json({ error: 'Unable to delete portfolio entry', code: 'PORTFOLIO_DELETE_FAILED' }, { status: 500 })
    }
  },
)
