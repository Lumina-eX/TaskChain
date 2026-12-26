import { NextRequest, NextResponse } from 'next/server'

import { getAvailability } from '@/lib/freelancerAvailability'

export const dynamic = 'force-dynamic'

type RouteContext = { params: Promise<{ id: string }> }

/**
 * GET /api/freelancers/[id]/availability
 *
 * Public, unauthenticated availability sub-resource for a freelancer profile.
 * The response contains only the approved public fields — status,
 * weeklyHours, nextAvailableDate, timezone and maxConcurrentProjects — and
 * never any private schedule detail or account data.
 *
 * Responses:
 *   200 { availability }
 *   400 INVALID_FREELANCER_ID   (non-numeric or non-positive id)
 *   404 FREELANCER_NOT_FOUND    (unknown id, or a client-only account)
 *   503 AVAILABILITY_UNAVAILABLE
 */
export async function GET(_request: NextRequest, context: RouteContext) {
  const { id: rawId } = await context.params
  const freelancerId = Number.parseInt(rawId, 10)

  if (
    !Number.isFinite(freelancerId) ||
    freelancerId <= 0 ||
    String(freelancerId) !== rawId.trim()
  ) {
    return NextResponse.json(
      {
        error: 'Freelancer id must be a positive integer',
        code: 'INVALID_FREELANCER_ID',
      },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    )
  }

  try {
    const availability = await getAvailability(freelancerId)
    if (!availability) {
      return NextResponse.json(
        { error: 'Freelancer not found', code: 'FREELANCER_NOT_FOUND' },
        { status: 404, headers: { 'Cache-Control': 'no-store' } },
      )
    }

    return NextResponse.json(
      { availability },
      {
        headers: {
          'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=300',
        },
      },
    )
  } catch (error) {
    console.error(`[GET /api/freelancers/${freelancerId}/availability]`, error)
    return NextResponse.json(
      { error: 'Unable to load availability', code: 'AVAILABILITY_UNAVAILABLE' },
      { status: 503 },
    )
  }
}
