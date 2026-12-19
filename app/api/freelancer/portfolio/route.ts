export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/middleware'
import {
  ALLOWED_PORTFOLIO_IMAGE_TYPES,
  MAX_PORTFOLIO_IMAGE_SIZE,
  portfolioProjectSchema,
} from '@/lib/portfolio-validation'
import {
  createPortfolioProject,
  getFreelancerId,
  listPortfolioProjects,
} from '@/lib/portfolio'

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

async function coverDataUrl(form: FormData): Promise<string | null> {
  const cover = form.get('coverImage')
  if (!(cover instanceof File)) return null
  if (!ALLOWED_PORTFOLIO_IMAGE_TYPES.includes(cover.type as never)) {
    throw new Error('Unsupported cover image type')
  }
  if (cover.size === 0 || cover.size > MAX_PORTFOLIO_IMAGE_SIZE) {
    throw new Error('Cover image must be between 1 byte and 5 MB')
  }
  const bytes = Buffer.from(await cover.arrayBuffer())
  return `data:${cover.type};base64,${bytes.toString('base64')}`
}

export const GET = withAuth(async (_request, auth) => {
  try {
    const freelancerId = await getFreelancerId(auth.walletAddress)
    if (freelancerId === null) {
      return NextResponse.json({ error: 'Freelancer profile not found' }, { status: 404 })
    }
    return NextResponse.json({ data: await listPortfolioProjects(freelancerId) })
  } catch (error) {
    console.error('[GET /api/freelancer/portfolio]', error)
    return NextResponse.json({ error: 'Unable to load portfolio' }, { status: 500 })
  }
})

export const POST = withAuth(async (request: NextRequest, auth) => {
  try {
    const freelancerId = await getFreelancerId(auth.walletAddress)
    if (freelancerId === null) {
      return NextResponse.json({ error: 'Freelancer profile not found' }, { status: 404 })
    }
    const form = await request.formData()
    const parsed = portfolioProjectSchema.safeParse(formInput(form))
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: 'Validation failed',
          fieldErrors: parsed.error.flatten().fieldErrors,
        },
        { status: 422 },
      )
    }

    let coverImageUrl: string | null
    try {
      coverImageUrl = await coverDataUrl(form)
    } catch (error) {
      return NextResponse.json(
        { error: error instanceof Error ? error.message : 'Invalid cover image' },
        { status: 422 },
      )
    }
    const project = await createPortfolioProject(freelancerId, parsed.data, coverImageUrl)
    return NextResponse.json({ data: project }, { status: 201 })
  } catch (error) {
    console.error('[POST /api/freelancer/portfolio]', error)
    return NextResponse.json({ error: 'Unable to create project' }, { status: 500 })
  }
})
