import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/db', () => ({ sql: vi.fn() }))

import { sql } from '@/lib/db'
import {
  CreatePortfolioEntrySchema,
  parsePortfolioPagination,
  PortfolioError,
  PortfolioService,
  UpdatePortfolioEntrySchema,
} from '@/lib/portfolio'

const sqlMock = sql as unknown as ReturnType<typeof vi.fn>
const service = new PortfolioService()
const ownerId = 'c218929c-4601-4d43-8438-2191fe4813c1'
const entryId = '2ab5d122-0029-4bf8-a74f-88b6daddd686'
const now = new Date('2026-12-18T12:00:00.000Z')

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: entryId,
    freelancer_id: ownerId,
    title: 'Portfolio example',
    description: 'An example work item',
    technologies: ['TypeScript'],
    media: [],
    external_links: [],
    is_published: true,
    display_order: 0,
    created_at: now,
    updated_at: now,
    total_count: 1,
    ...overrides,
  }
}

beforeEach(() => {
  sqlMock.mockReset()
})

describe('portfolio validation', () => {
  it('rejects unsafe URLs and invalid media metadata', () => {
    const result = CreatePortfolioEntrySchema.safeParse({
      title: 'Work',
      description: 'Description',
      externalLinks: [{ label: 'Site', url: 'javascript:alert(1)' }],
    })
    expect(result.success).toBe(false)

    const invalidMedia = CreatePortfolioEntrySchema.safeParse({
      title: 'Work',
      description: 'Description',
      media: [{
        type: 'image',
        url: 'https://media.example.com/image.png',
        mimeType: 'application/octet-stream',
      }],
    })
    expect(invalidMedia.success).toBe(false)
  })

  it('enforces portfolio field and item limits and requires a non-empty patch', () => {
    expect(CreatePortfolioEntrySchema.safeParse({
      title: 'x'.repeat(121),
      description: 'Description',
    }).success).toBe(false)
    expect(UpdatePortfolioEntrySchema.safeParse({}).success).toBe(false)
    expect(CreatePortfolioEntrySchema.safeParse({
      title: 'Work',
      description: 'Description',
      media: Array.from({ length: 9 }, () => ({
        type: 'image',
        url: 'https://media.example.com/image.png',
        altText: 'Image',
      })),
    }).success).toBe(false)
  })
})

describe('PortfolioService', () => {
  it('lists only the requested page and keeps broken external media references readable', async () => {
    sqlMock
      .mockResolvedValueOnce([{ id: ownerId }])
      .mockResolvedValueOnce([{ total_count: 1 }])
      .mockResolvedValueOnce([row({
        media: [{
          type: 'image',
          url: 'https://media.example.com/deleted-file.png',
          altText: 'Removed from host',
        }],
      })])

    const page = await service.list(ownerId, false, 2, 1)

    expect(page.entries[0].media[0].url).toBe('https://media.example.com/deleted-file.png')
    expect(page.pagination).toMatchObject({
      page: 2,
      limit: 1,
      totalCount: 1,
      totalPages: 1,
      hasNextPage: false,
    })
    expect(sqlMock).toHaveBeenCalledTimes(3)
    expect(sqlMock.mock.calls[2]).toContain(false)
    expect(sqlMock.mock.calls[2]).toContain(1)
  })

  it('allows the owner to include draft entries in their listing', async () => {
    sqlMock
      .mockResolvedValueOnce([{ id: ownerId }])
      .mockResolvedValueOnce([{ total_count: 1 }])
      .mockResolvedValueOnce([row({ is_published: false })])

    const page = await service.list(ownerId, true, 1, 20)
    expect(page.entries[0].isPublished).toBe(false)
    expect(sqlMock.mock.calls[2]).toContain(true)
  })

  it('uses the owner identity in update and delete predicates', async () => {
    sqlMock.mockResolvedValueOnce([row()])
    await service.update(entryId, ownerId, { isPublished: false })
    expect(sqlMock.mock.calls[0]).toContain(entryId)
    expect(sqlMock.mock.calls[0]).toContain(ownerId)

    sqlMock.mockResolvedValueOnce([{ id: entryId }])
    await service.delete(entryId, ownerId)
    expect(sqlMock.mock.calls[1]).toContain(ownerId)
  })

  it('does not delete an entry owned by another user', async () => {
    sqlMock.mockResolvedValueOnce([])
    await expect(service.delete(entryId, ownerId)).rejects.toMatchObject({
      code: 'PORTFOLIO_ENTRY_NOT_FOUND',
      status: 404,
    } satisfies Partial<PortfolioError>)
  })

  it('does not allow non-freelancer accounts to manage a portfolio', async () => {
    sqlMock.mockResolvedValueOnce([{ id: ownerId, role: 'client' }])
    await expect(service.requireFreelancer('GCLIENT')).rejects.toMatchObject({
      code: 'FREELANCER_REQUIRED',
      status: 403,
    })
  })

  it('rejects duplicate reorder ids before writing and applies a valid complete order atomically', async () => {
    await expect(service.reorder(ownerId, [entryId, entryId])).rejects.toMatchObject({
      code: 'DUPLICATE_PORTFOLIO_ID',
    })
    expect(sqlMock).not.toHaveBeenCalled()

    sqlMock.mockResolvedValueOnce([{ valid: true, updated_count: 2 }])
    await expect(service.reorder(ownerId, [
      entryId,
      'f6adacac-ec66-47f0-b179-15ef23ea38ac',
    ])).resolves.toBeUndefined()
    expect(sqlMock).toHaveBeenCalledOnce()
  })

  it('rejects reorder requests that do not include every owned entry', async () => {
    sqlMock.mockResolvedValueOnce([{ valid: false, updated_count: 0 }])
    await expect(service.reorder(ownerId, [entryId])).rejects.toMatchObject({
      code: 'INVALID_ORDER',
      status: 422,
    })
  })

  it('parses stable pagination and rejects malformed query values', () => {
    expect(parsePortfolioPagination(new URLSearchParams('page=3&limit=10'))).toEqual({ page: 3, limit: 10 })
    expect(() => parsePortfolioPagination(new URLSearchParams('page=2x'))).toThrow(PortfolioError)
  })
})
