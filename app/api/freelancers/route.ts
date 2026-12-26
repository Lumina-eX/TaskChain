import { NextRequest, NextResponse } from 'next/server'

import {
  buildListResponse,
  parseDiscoveryParams,
  FreelancerDiscoveryError,
} from '@/lib/freelancerDiscovery'

export const dynamic = 'force-dynamic'

/**
 * GET /api/freelancers
 *
 * Lists freelancers for clients to discover and filter.
 *
 * Query parameters
 *   q        Free-text search across username, bio, and skills
 *   skills   Repeating or comma-separated list (every skill must match)
 *   minRating|rating  Minimum rating (1..5). `rating` is accepted for back-compat
 *   availability  Filter by availability status: available | busy | unavailable.
 *                 Any other value is rejected with 400 INVALID_AVAILABILITY_FILTER.
 *                 Freelancers without stored availability default to 'available'.
 *   page     1-based page number (default 1)
 *   limit    Page size (1..50, default 6)
 *   sort     One of: rating, total_jobs_completed, created_at, username (default rating)
 *   order    asc | desc (default desc)
 *
 * Response: { freelancers, skills, pagination }
 *   - each freelancer carries `availability` (status shorthand) plus
 *     `availabilityDetails` with the approved public availability fields:
 *     status, weeklyHours, nextAvailableDate, timezone, maxConcurrentProjects.
 *   - `pagination` carries page, pageSize, totalItems, totalPages so the UI can
 *     render accurate counts even when callers request a page past the end.
 *     Availability filtering composes with every other filter, sort and page
 *     parameter without changing the pagination contract.
 */
export async function GET(request: NextRequest) {
  try {
    const params = parseDiscoveryParams(request.nextUrl.searchParams)
    const payload = await buildListResponse(params)
    return NextResponse.json(payload, {
      headers: {
        'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=300',
      },
    })
  } catch (error) {
    if (error instanceof FreelancerDiscoveryError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: 400 },
      )
    }
    console.error('Failed to list freelancers:', error)
    return NextResponse.json(
      { error: 'Unable to load freelancers', code: 'FREELANCER_LIST_FAILED' },
      { status: 503 },
    )
  }
}
