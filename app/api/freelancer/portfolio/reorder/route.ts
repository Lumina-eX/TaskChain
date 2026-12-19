export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/middleware'
import { getFreelancerId, reorderPortfolioProjects } from '@/lib/portfolio'

export const PATCH = withAuth(async (request: NextRequest, auth) => {
  try {
    const freelancerId = await getFreelancerId(auth.walletAddress)
    if (freelancerId === null) {
      return NextResponse.json({ error: 'Freelancer profile not found' }, { status: 404 })
    }
    const body = (await request.json()) as { orderedIds?: unknown }
    if (
      !Array.isArray(body.orderedIds) ||
      body.orderedIds.some((id) => !Number.isInteger(id) || Number(id) <= 0)
    ) {
      return NextResponse.json({ error: 'orderedIds must contain positive integers' }, { status: 400 })
    }
    const persisted = await reorderPortfolioProjects(
      freelancerId,
      body.orderedIds as number[],
    )
    if (!persisted) {
      return NextResponse.json({ error: 'Order does not match portfolio items' }, { status: 409 })
    }
    return NextResponse.json({ data: { orderedIds: body.orderedIds } })
  } catch (error) {
    console.error('[PATCH /api/freelancer/portfolio/reorder]', error)
    return NextResponse.json({ error: 'Unable to reorder portfolio' }, { status: 500 })
  }
})
