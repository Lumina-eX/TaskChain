import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PortfolioManager } from '@/components/freelancer/portfolio-manager'
import {
  portfolioProjectSchema,
  validatePortfolioImage,
} from '@/lib/portfolio-validation'

const alpha = {
  id: 1,
  freelancerId: 7,
  title: 'Alpha',
  description: 'A long description for a published portfolio project.',
  technologies: ['React'],
  coverImageUrl: null,
  externalUrl: 'https://example.com',
  repositoryUrl: null,
  status: 'published',
  sortOrder: 0,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

const beta = {
  ...alpha,
  id: 2,
  title: 'Beta',
  description: 'A second portfolio project with a draft state.',
  status: 'draft',
  sortOrder: 1,
}

function jsonResponse(payload: unknown, ok = true): Promise<Response> {
  return Promise.resolve({
    ok,
    status: ok ? 200 : 500,
    json: async () => payload,
  } as Response)
}

describe('portfolio validation', () => {
  it('uses Zod field messages and accepts only http(s) links', () => {
    const result = portfolioProjectSchema.safeParse({
      title: '',
      description: '',
      technologies: [],
      externalUrl: 'ftp://example.com',
      repositoryUrl: '',
      status: 'draft',
    })
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.flatten().fieldErrors.title?.[0]).toMatch(/title/i)
      expect(result.error.flatten().fieldErrors.externalUrl?.[0]).toMatch(/http/i)
    }
  })

  it('validates image type and size before preview', () => {
    const valid = new File(['image'], 'cover.png', { type: 'image/png' })
    expect(validatePortfolioImage(valid)).toBeNull()
    expect(
      validatePortfolioImage(new File(['x'], 'cover.svg', { type: 'image/svg+xml' })),
    ).toMatch(/JPEG/)
  })
})

describe('PortfolioManager', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url === '/api/auth/me') {
          return jsonResponse({ authenticated: true })
        }
        if (url === '/api/freelancer/portfolio') {
          return jsonResponse({ data: [alpha, beta] })
        }
        return jsonResponse({ data: [] })
      }),
    )
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('shows loading, then owner controls for signed-in projects', async () => {
    render(<PortfolioManager />)
    expect(screen.getByLabelText(/loading portfolio/i)).toBeInTheDocument()
    expect(await screen.findByText('Alpha')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /edit/i })).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: /delete/i })).toHaveLength(2)
    expect(screen.getByRole('button', { name: /move alpha up/i })).toBeInTheDocument()
  })

  it('shows empty and failure states', async () => {
    vi.mocked(fetch).mockImplementationOnce(() =>
      jsonResponse({ authenticated: true }),
    )
    vi.mocked(fetch).mockImplementationOnce(() => jsonResponse({ data: [] }))
    const empty = render(<PortfolioManager />)
    expect(await screen.findByText(/no portfolio projects yet/i)).toBeInTheDocument()
    empty.unmount()

    vi.mocked(fetch).mockImplementationOnce(() =>
      jsonResponse({ authenticated: true }),
    )
    vi.mocked(fetch).mockImplementationOnce(() => jsonResponse({}, false))
    render(<PortfolioManager />)
    expect(await screen.findByText(/unable to load portfolio/i)).toBeInTheDocument()
  })

  it('shows only published public projects without edit controls', async () => {
    vi.mocked(fetch).mockImplementationOnce(() =>
      jsonResponse({ data: [alpha] }),
    )
    render(<PortfolioManager freelancerId={7} publicOnly />)
    expect(await screen.findByText('Alpha')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /edit/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /delete/i })).not.toBeInTheDocument()
  })

  it('persists reorder and rolls back on failure', async () => {
    render(<PortfolioManager />)
    await screen.findByText('Alpha')
    const moveDown = screen.getByRole('button', { name: /move alpha down/i })
    vi.mocked(fetch).mockResolvedValueOnce(await jsonResponse({ data: {} }))
    fireEvent.click(moveDown)
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        '/api/freelancer/portfolio/reorder',
        expect.objectContaining({ method: 'PATCH' }),
      ),
    )

    vi.mocked(fetch).mockResolvedValueOnce(await jsonResponse({}, false))
    fireEvent.click(screen.getByRole('button', { name: /move alpha up/i }))
    expect(await screen.findByText(/unable to save the new order/i)).toBeInTheDocument()
  })

  it('previews a selected image and displays validation messages', async () => {
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: vi.fn(() => 'blob:portfolio-cover'),
      revokeObjectURL: vi.fn(),
    })
    render(<PortfolioManager />)
    await screen.findByText('Alpha')
    fireEvent.click(screen.getByRole('button', { name: /add project/i }))
    const dialog = await screen.findByRole('dialog')
    const submit = within(dialog).getByRole('button', { name: /add project/i })
    fireEvent.click(submit)
    expect(within(dialog).getByText(/title must be at least/i)).toBeInTheDocument()

    const file = new File(['image'], 'cover.png', { type: 'image/png' })
    fireEvent.change(within(dialog).getByLabelText(/cover image/i), {
      target: { files: [file] },
    })
    expect(within(dialog).getByAltText(/cover image preview/i)).toHaveAttribute(
      'src',
      'blob:portfolio-cover',
    )
  })
})
