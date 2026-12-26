import { NextRequest, NextResponse } from 'next/server'

import { withAuth, resolveUserIdByWallet } from '@/lib/auth/middleware'
import {
  AvailabilityError,
  parseAvailabilityUpdate,
  updateAvailability,
} from '@/lib/freelancerAvailability'

export const dynamic = 'force-dynamic'

function errorResponse(status: number, code: string, message: string) {
  return NextResponse.json({ error: message, code }, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  })
}

/**
 * PATCH /api/freelancers/availability
 *
 * Updates the authenticated freelancer's own availability preferences.
 *
 * Body (all fields optional; only provided fields are updated):
 *   status                'available' | 'busy' | 'unavailable'
 *   weeklyWorkingHours    integer 0–168
 *   nextAvailableDate     ISO calendar date YYYY-MM-DD (today or later) or null
 *   timezone              IANA timezone identifier (validated via Intl)
 *   maxConcurrentProjects integer 1–20
 *   freelancerId          optional; when present it must equal the caller's own
 *                         user id — updates targeting another freelancer's
 *                         record are rejected server-side with 403.
 *
 * Responses:
 *   200 { availability }   — updated public availability payload
 *   400 INVALID_AVAILABILITY / INVALID_JSON
 *   401 AUTH_REQUIRED      — missing/invalid session token
 *   403 FORBIDDEN          — non-freelancer account, or another freelancer's id
 *   404 NOT_FOUND          — no freelancer profile for the authenticated user
 *   503 AVAILABILITY_UPDATE_FAILED
 */
export const PATCH = withAuth(async (request: NextRequest, auth) => {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return errorResponse(400, 'INVALID_JSON', 'Request body must be valid JSON')
  }

  try {
    const input = parseAvailabilityUpdate(body)
    const userId = await resolveUserIdByWallet(auth.walletAddress)
    if (userId === null) {
      return errorResponse(404, 'FREELANCER_NOT_FOUND', 'Freelancer account required')
    }

    // Ownership check: a payload targeting any other freelancer is rejected
    // before a write ever runs.
    const targetId = (body as { freelancerId?: unknown } | null)?.freelancerId
    if (
      targetId !== undefined &&
      targetId !== null &&
      Number(targetId) !== userId
    ) {
      return errorResponse(
        403,
        'FORBIDDEN',
        "Forbidden: cannot update another freelancer's availability",
      )
    }

    const availability = await updateAvailability(userId, userId, input)
    return NextResponse.json(
      { availability },
      { headers: { 'Cache-Control': 'no-store' } },
    )
  } catch (error) {
    if (error instanceof AvailabilityError) {
      if (error.code === 'VALIDATION') {
        return NextResponse.json(
          {
            error: error.message,
            code: 'INVALID_AVAILABILITY',
            details: error.details,
          },
          {
            status: error.statusCode,
            headers: { 'Cache-Control': 'no-store' },
          },
        )
      }
      return errorResponse(error.statusCode, error.code, error.message)
    }
    console.error('[PATCH /api/freelancers/availability]', error)
    return errorResponse(503, 'AVAILABILITY_UPDATE_FAILED', 'Unable to save availability')
  }
})
