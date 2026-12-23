export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { withAuthCtx } from '@/lib/auth/middleware'
import { sql } from '@/lib/db'

type RouteContext = { params: Promise<{ id: string }> }

/**
 * GET /api/projects/:id/contract-id
 *
 * Resolves the integer contract_id for a given UUID project_id.
 * Returns 404 when no contract is linked to the project, or 403 when the
 * caller is not a participant in the contract.
 */
export const GET = withAuthCtx(
  async (request: NextRequest, auth, context: RouteContext) => {
    const { id: projectId } = await context.params

    if (!projectId) {
      return NextResponse.json(
        { error: 'Project ID is required', code: 'INVALID_PROJECT_ID' },
        { status: 400 }
      )
    }

    const userRows = await sql<{ id: number; role: string }>`
      SELECT id, role FROM users WHERE wallet_address = ${auth.walletAddress} LIMIT 1
    `
    if (userRows.length === 0) {
      return NextResponse.json(
        { error: 'User not found', code: 'USER_NOT_FOUND' },
        { status: 404 }
      )
    }

    const user = userRows[0]

    const contractRows = await sql<{
      id: number
      client_id: number
      freelancer_id: number
    }>`
      SELECT id, client_id, freelancer_id
      FROM contracts
      WHERE project_id = ${projectId}
      LIMIT 1
    `

    if (contractRows.length === 0) {
      return NextResponse.json(
        { error: 'No contract found for this project', code: 'CONTRACT_NOT_FOUND' },
        { status: 404 }
      )
    }

    const contract = contractRows[0]
    const isAdmin = user.role === 'admin'
    const isParticipant =
      Number(contract.client_id) === Number(user.id) ||
      Number(contract.freelancer_id) === Number(user.id)

    if (!isAdmin && !isParticipant) {
      return NextResponse.json(
        { error: 'Access denied', code: 'ACCESS_DENIED' },
        { status: 403 }
      )
    }

    return NextResponse.json({ contract_id: Number(contract.id) })
  }
)
