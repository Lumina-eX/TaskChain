import { NextRequest, NextResponse } from 'next/server'
import { withRbac, type RbacContext } from '@/lib/auth/rbacMiddleware'
import { escrowIntegrityService } from '@/lib/escrow-integrity'

export const dynamic = 'force-dynamic'

export const POST = withRbac(
  'reconciliation:resolve',
  async (request: NextRequest, auth: RbacContext) => {
    let body: Record<string, unknown>
    try {
      const parsed: unknown = await request.json()
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return NextResponse.json({ error: 'Request body must be an object', code: 'INVALID_JSON' }, { status: 400 })
      }
      body = parsed as Record<string, unknown>
    } catch {
      return NextResponse.json({ error: 'Request body must be valid JSON', code: 'INVALID_JSON' }, { status: 400 })
    }
    if (!['open', 'investigating', 'resolved'].includes(String(body.status))) {
      return NextResponse.json({ error: 'Invalid review status', code: 'INVALID_STATUS' }, { status: 422 })
    }
    if (typeof body.notes !== 'string') {
      return NextResponse.json({ error: 'Review notes are required', code: 'INVALID_NOTES' }, { status: 422 })
    }
    try {
      const id = request.nextUrl.pathname.match(/\/findings\/([^/]+)\/review\/?$/)?.[1] ?? ''
      const review = await escrowIntegrityService.recordReview({
        findingId: id,
        reviewerUserId: auth.userId,
        status: body.status as 'open' | 'investigating' | 'resolved',
        notes: body.notes,
      })
      return NextResponse.json({ review }, { status: 201 })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to record finding review'
      if (message === 'Escrow integrity finding not found') {
        return NextResponse.json({ error: message, code: 'FINDING_NOT_FOUND' }, { status: 404 })
      }
      if (message.startsWith('findingId ') || message.startsWith('notes ')) {
        return NextResponse.json({ error: message, code: 'INVALID_REVIEW' }, { status: 422 })
      }
      console.error('[escrow-integrity finding review POST]', error)
      return NextResponse.json({ error: 'Internal server error', code: 'INTERNAL_ERROR' }, { status: 500 })
    }
  }
)
