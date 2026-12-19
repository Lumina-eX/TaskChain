export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { withAuthCtx } from '@/lib/auth/middleware'
import {
  ALLOWED_PORTFOLIO_IMAGE_TYPES,
  MAX_PORTFOLIO_IMAGE_SIZE,
  portfolioProjectSchema,
} from '@/lib/portfolio-validation'
import {
  deletePortfolioProject,
  getFreelancerId,
  updatePortfolioProject,
} from '@/lib/portfolio'

type RouteContext = { params: Promise<{ id: string }> }

function formInput(form: FormData): unknown {
  let technologies: string[] = []
  try {
    technologies = JSON.parse(String(form.get('technologies') ?? '[]')) as string[]
  } catch {
    technologies = []
  }
  return {
    title: form.get('title'),
    description: form.get('description'),
    technologies,
    externalUrl: form.get('externalUrl') || '',
    repositoryUrl: form.get('repositoryUrl') || '',
    status: form.get('status'),
  }
}

async function coverDataUrl(form: FormData): Promise<string | null | undefined> {
  const cover = form.get('coverImage')
  if (!(cover instanceof File)) return undefined
  if (!ALLOWED_PORTFOLIO_IMAGE_TYPES.includes(cover.type as never)) {
    throw new Error('Unsupported cover image type')
  }
  if (cover.size === 0 || cover.size > MAX_PORTFOLIO_IMAGE_SIZE) {
    throw new Error('Cover image must be between 1 byte and 5 MB')
  }
  const bytes = Buffer.from(await cover.arrayBuffer())
  return `data:${cover.type};base64,${bytes.toString('base64')}`
}

export const PATCH = withAuthCtx(
  async (request: NextRequest, auth, context: RouteContext) => {
    try {
      const { id } = await context.params
      const projectId = Number(id)
      if (!Number.isInteger(projectId) || projectId <= 0) {
        return NextResponse.json({ error: 'Invalid project id' }, { status: 400 })
      }
      const freelancerId = await getFreelancerId(auth.walletAddress)
      if (freelancerId === null) {
        return NextResponse.json({ error: 'Freelancer profile not found' }, { status: 404 })
      }
      const form = await request.formData()
      const parsed = portfolioProjectSchema.safeParse(formInput(form))
      if (!parsed.success) {
        return NextResponse.json(
          { error: 'Validation failed', fieldErrors: parsed.error.flatten().fieldErrors },
          { status: 422 },
        )
      }
      let coverImageUrl: string | null | undefined
      try {
        coverImageUrl = await coverDataUrl(form)
      } catch (error) {
        return NextResponse.json(
          { error: error instanceof Error ? error.message : 'Invalid cover image' },
          { status: 422 },
        )
      }
      const project = await updatePortfolioProject(
        freelancerId,
        projectId,
        parsed.data,
        coverImageUrl,
      )
      if (!project) {
        return NextResponse.json({ error: 'Project not found' }, { status: 404 })
      }
      return NextResponse.json({ data: project })
    } catch (error) {
      console.error('[PATCH /api/freelancer/portfolio/[id]]', error)
      return NextResponse.json({ error: 'Unable to update project' }, { status: 500 })
    }
  },
)

export const DELETE = withAuthCtx(
  async (_request: NextRequest, auth, context: RouteContext) => {
    try {
      const { id } = await context.params
      const projectId = Number(id)
      if (!Number.isInteger(projectId) || projectId <= 0) {
        return NextResponse.json({ error: 'Invalid project id' }, { status: 400 })
      }
      const freelancerId = await getFreelancerId(auth.walletAddress)
      if (freelancerId === null) {
        return NextResponse.json({ error: 'Freelancer profile not found' }, { status: 404 })
      }
      const deleted = await deletePortfolioProject(freelancerId, projectId)
      if (!deleted) {
        return NextResponse.json({ error: 'Project not found' }, { status: 404 })
      }
      return new NextResponse(null, { status: 204 })
    } catch (error) {
      console.error('[DELETE /api/freelancer/portfolio/[id]]', error)
      return NextResponse.json({ error: 'Unable to delete project' }, { status: 500 })
    }
  },
)
