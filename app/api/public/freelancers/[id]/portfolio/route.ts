export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { listPortfolioProjects } from '@/lib/portfolio'

type RouteContext = { params: Promise<{ id: string }> }

export async function GET(_request: NextRequest, context: RouteContext) {
  const { id } = await context.params
  const freelancerId = Number(id)
  if (!Number.isInteger(freelancerId) || freelancerId <= 0) {
    return NextResponse.json({ error: 'Invalid freelancer id' }, { status: 400 })
  }
  try {
    return NextResponse.json({
      data: await listPortfolioProjects(freelancerId, true),
    })
  } catch (error) {
    console.error(`[GET /api/public/freelancers/${freelancerId}/portfolio]`, error)
    return NextResponse.json({ error: 'Unable to load portfolio' }, { status: 500 })
  }
}
