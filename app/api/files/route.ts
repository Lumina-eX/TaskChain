export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/middleware'
import { contractFileService } from '@/lib/contract-files'

/**
 * GET /api/files?contractId=<int>[&milestoneId=<int>][&includeDeleted=true]
 *
 * Returns files for a contract with milestone metadata.
 * Enforces the same participant-only access check as the per-file route.
 */
export const GET = withAuth(async (request: NextRequest, auth) => {
  try {
    const url = new URL(request.url)
    const contractIdParam = url.searchParams.get('contractId')
    const milestoneIdParam = url.searchParams.get('milestoneId')
    const includeDeleted = url.searchParams.get('includeDeleted') === 'true'
    const limitParam = url.searchParams.get('limit')
    const offsetParam = url.searchParams.get('offset')

    if (!contractIdParam || isNaN(Number(contractIdParam))) {
      return NextResponse.json(
        { error: 'contractId query param is required and must be an integer', code: 'INVALID_CONTRACT_ID' },
        { status: 400 }
      )
    }

    const contractId = Number(contractIdParam)
    const milestoneId = milestoneIdParam && !isNaN(Number(milestoneIdParam))
      ? Number(milestoneIdParam)
      : undefined

    // Access check: must be a participant (or admin)
    const access = await contractFileService.checkContractAccess(contractId, auth.walletAddress)
    if (!access.hasAccess) {
      return NextResponse.json(
        { error: 'Access denied', code: 'ACCESS_DENIED' },
        { status: 403 }
      )
    }

    const result = await contractFileService.listFilesWithMilestone(contractId, {
      milestoneId,
      includeDeleted,
      limit: limitParam ? Number(limitParam) : undefined,
      offset: offsetParam ? Number(offsetParam) : undefined,
    })

    return NextResponse.json(result)
  } catch (error) {
    console.error('[GET /api/files]', error)
    return NextResponse.json(
      {
        error: 'Failed to list files',
        code: 'SERVER_ERROR',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      { status: 500 }
    )
  }
})
