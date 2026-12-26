import { NextRequest, NextResponse } from 'next/server'

import { withAuth, resolveUserIdByWallet } from '@/lib/auth/middleware'
import {
  AvailabilityValidationError,
  FreelancerAvailability,
  getFreelancerAvailability,
  parseAvailabilityPayload,
  saveFreelancerAvailability,
} from '@/lib/freelancerAvailability'

export const dynamic = 'force-dynamic'

/**
 * GET/PATCH /api/freelancer/availability
 *
 * Authenticated freelancer self-service endpoint for availability preferences
 * (used by the settings screen). PATCH requires the full availability object:
 *   status ('available' | 'busy' | 'unavailable'), weeklyHours (0–168),
 *   nextAvailableDate (YYYY-MM-DD, today or later, or null),
 *   timezone (IANA identifier, defaults to 'UTC') and
 *   maxConcurrentProjects (1–20).
 * Only the caller's own record is ever read or written.
 */

function errorResponse(status: number, code: string, message: string) {
  return NextResponse.json({ error: message, code }, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  })
}

async function resolveFreelancer(walletAddress: string) {
  const userId = await resolveUserIdByWallet(walletAddress)
  if (userId === null) return null
  const result = await getFreelancerAvailability(userId)
  if (!result || !['freelancer', 'both'].includes(result.userType)) return null
  return { userId, availability: result.availability }
}

export const GET = withAuth(async (_request: NextRequest, auth) => {
  try {
    const freelancer = await resolveFreelancer(auth.walletAddress)
    if (!freelancer) {
      return errorResponse(403, 'FREELANCER_REQUIRED', 'Freelancer account required')
    }
    return NextResponse.json({ availability: freelancer.availability }, {
      headers: { 'Cache-Control': 'no-store' },
    })
  } catch (error) {
    console.error('[GET /api/freelancer/availability]', error)
    return errorResponse(503, 'AVAILABILITY_UNAVAILABLE', 'Unable to load availability')
  }
})

export const PATCH = withAuth(async (request: NextRequest, auth) => {
  let availability: FreelancerAvailability
  try {
    availability = parseAvailabilityPayload(await request.json())
  } catch (error) {
    if (error instanceof AvailabilityValidationError) {
      return errorResponse(400, error.code, error.message)
    }
    return errorResponse(400, 'INVALID_AVAILABILITY', 'Invalid availability payload')
  }

  try {
    const freelancer = await resolveFreelancer(auth.walletAddress)
    if (!freelancer) {
      return errorResponse(403, 'FREELANCER_REQUIRED', 'Freelancer account required')
    }
    await saveFreelancerAvailability(freelancer.userId, availability)
    return NextResponse.json({ availability }, {
      headers: { 'Cache-Control': 'no-store' },
    })
  } catch (error) {
    console.error('[PATCH /api/freelancer/availability]', error)
    return errorResponse(503, 'AVAILABILITY_UPDATE_FAILED', 'Unable to save availability')
  }
})
