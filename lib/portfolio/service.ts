import { z } from 'zod'
import { sql } from '@/lib/db'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_MEDIA_ITEMS = 8
const MAX_TECHNOLOGIES = 20
const MAX_EXTERNAL_LINKS = 10
const MAX_MEDIA_SIZE_BYTES = 20 * 1024 * 1024

function isSafeExternalUrl(value: string): boolean {
  try {
    const url = new URL(value)
    const hostname = url.hostname.toLowerCase()
    return (
      (url.protocol === 'https:' || url.protocol === 'http:')
      && !url.username
      && !url.password
      && hostname !== 'localhost'
      && !hostname.endsWith('.localhost')
      && !hostname.endsWith('.local')
      && hostname.includes('.')
    )
  } catch {
    return false
  }
}

const externalUrlSchema = z.string().trim().max(2048).url().refine(
  isSafeExternalUrl,
  'URL must be a public HTTP or HTTPS URL without embedded credentials',
)

const mediaSchema = z.object({
  type: z.enum(['image', 'video']),
  url: externalUrlSchema,
  altText: z.string().trim().min(1).max(250).optional(),
  title: z.string().trim().max(120).optional(),
  mimeType: z.string().trim().max(100).optional(),
  sizeBytes: z.number().int().positive().max(MAX_MEDIA_SIZE_BYTES).optional(),
  width: z.number().int().positive().max(8192).optional(),
  height: z.number().int().positive().max(8192).optional(),
}).strict().superRefine((media, context) => {
  if (media.type === 'image' && !media.altText) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['altText'], message: 'Images require altText' })
  }
  const allowedMimeTypes = media.type === 'image'
    ? ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif']
    : ['video/mp4', 'video/webm', 'video/quicktime']
  if (media.mimeType && !allowedMimeTypes.includes(media.mimeType.toLowerCase())) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['mimeType'], message: 'Unsupported media MIME type' })
  }
})

const technologySchema = z.string().trim().min(1).max(40)
const technologiesSchema = z.array(technologySchema).max(MAX_TECHNOLOGIES).refine(
  (items) => new Set(items.map((item) => item.toLowerCase())).size === items.length,
  'Technologies must be unique',
)
const externalLinksSchema = z.array(z.object({
  label: z.string().trim().min(1).max(80),
  url: externalUrlSchema,
}).strict()).max(MAX_EXTERNAL_LINKS)

export const CreatePortfolioEntrySchema = z.object({
  title: z.string().trim().min(1).max(120),
  description: z.string().trim().min(1).max(5000),
  technologies: technologiesSchema.optional().default([]),
  media: z.array(mediaSchema).max(MAX_MEDIA_ITEMS).optional().default([]),
  externalLinks: externalLinksSchema.optional().default([]),
  isPublished: z.boolean().optional().default(false),
}).strict()

export const UpdatePortfolioEntrySchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().min(1).max(5000).optional(),
  technologies: technologiesSchema.optional(),
  media: z.array(mediaSchema).max(MAX_MEDIA_ITEMS).optional(),
  externalLinks: externalLinksSchema.optional(),
  isPublished: z.boolean().optional(),
}).strict().refine((value) => Object.keys(value).length > 0, 'At least one field is required')

export type CreatePortfolioEntryInput = z.infer<typeof CreatePortfolioEntrySchema>
export type UpdatePortfolioEntryInput = z.infer<typeof UpdatePortfolioEntrySchema>

export interface PortfolioEntry {
  id: string
  freelancerId: string
  title: string
  description: string
  technologies: string[]
  media: z.infer<typeof mediaSchema>[]
  externalLinks: z.infer<typeof externalLinksSchema>
  isPublished: boolean
  displayOrder: number
  createdAt: string
  updatedAt: string
}

export interface PortfolioPage {
  entries: PortfolioEntry[]
  pagination: {
    page: number
    limit: number
    totalCount: number
    totalPages: number
    hasNextPage: boolean
  }
}

export class PortfolioError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number,
  ) {
    super(message)
    this.name = 'PortfolioError'
  }
}

interface UserRow {
  id: string
  role: string
}

function toEntry(row: Record<string, unknown>): PortfolioEntry {
  return {
    id: String(row.id),
    freelancerId: String(row.freelancer_id),
    title: String(row.title),
    description: String(row.description),
    technologies: (row.technologies as string[]) ?? [],
    media: (row.media as PortfolioEntry['media']) ?? [],
    externalLinks: (row.external_links as PortfolioEntry['externalLinks']) ?? [],
    isPublished: row.is_published === true,
    displayOrder: Number(row.display_order),
    createdAt: new Date(row.created_at as string | Date).toISOString(),
    updatedAt: new Date(row.updated_at as string | Date).toISOString(),
  }
}

export class PortfolioService {
  async resolveUser(walletAddress: string): Promise<UserRow> {
    const rows = await sql<UserRow>`
      SELECT id, role::text AS role
        FROM users
       WHERE wallet_address = ${walletAddress}
       LIMIT 1
    `
    if (!rows[0]) throw new PortfolioError('USER_NOT_FOUND', 'User not found', 404)
    return rows[0]
  }

  async requireFreelancer(walletAddress: string): Promise<UserRow> {
    const user = await this.resolveUser(walletAddress)
    if (user.role !== 'freelancer') {
      throw new PortfolioError('FREELANCER_REQUIRED', 'Only freelancer accounts can manage a portfolio', 403)
    }
    return user
  }

  async create(ownerId: string, input: CreatePortfolioEntryInput): Promise<PortfolioEntry> {
    const rows = await sql<Record<string, unknown>>`
      WITH owner_lock AS MATERIALIZED (
        SELECT pg_advisory_xact_lock(hashtextextended(${ownerId}::text, 0))
      ),
      next_position AS MATERIALIZED (
        SELECT COALESCE(MAX(display_order), -1) + 1 AS position
          FROM freelancer_portfolio_entries p
          CROSS JOIN owner_lock
         WHERE p.freelancer_id = ${ownerId}::uuid
      )
      INSERT INTO freelancer_portfolio_entries (
        freelancer_id, title, description, technologies, media, external_links,
        is_published, display_order
      )
      SELECT
        ${ownerId}::uuid, ${input.title}, ${input.description}, ${input.technologies},
        ${JSON.stringify(input.media)}::jsonb, ${JSON.stringify(input.externalLinks)}::jsonb,
        ${input.isPublished}, next_position.position
        FROM next_position
      RETURNING *
    `
    if (!rows[0]) throw new Error('Portfolio entry was not created')
    return toEntry(rows[0])
  }

  async list(
    userId: string,
    canViewPrivate: boolean,
    page: number,
    limit: number,
  ): Promise<PortfolioPage> {
    const users = await sql`
      SELECT id FROM users WHERE id = ${userId}::uuid AND role = 'freelancer' LIMIT 1
    `
    if (!users[0]) throw new PortfolioError('FREELANCER_NOT_FOUND', 'Freelancer not found', 404)

    const offset = (page - 1) * limit
    const [countRows, rows] = await Promise.all([
      sql<{ total_count: number }>`
        SELECT COUNT(*)::int AS total_count
           FROM freelancer_portfolio_entries p
          WHERE p.freelancer_id = ${userId}::uuid
            AND (p.is_published = TRUE OR ${canViewPrivate}::boolean)
      `,
      sql<Record<string, unknown>>`
        SELECT p.*
           FROM freelancer_portfolio_entries p
          WHERE p.freelancer_id = ${userId}::uuid
            AND (p.is_published = TRUE OR ${canViewPrivate}::boolean)
          ORDER BY p.display_order ASC, p.created_at ASC, p.id ASC
          LIMIT ${limit} OFFSET ${offset}
      `,
    ])
    const totalCount = Number(countRows[0]?.total_count ?? 0)
    const totalPages = totalCount === 0 ? 0 : Math.ceil(totalCount / limit)
    return {
      entries: rows.map(toEntry),
      pagination: {
        page,
        limit,
        totalCount,
        totalPages,
        hasNextPage: page < totalPages,
      },
    }
  }

  async update(
    entryId: string,
    ownerId: string,
    input: UpdatePortfolioEntryInput,
  ): Promise<PortfolioEntry> {
    if (!UUID_PATTERN.test(entryId)) {
      throw new PortfolioError('INVALID_PORTFOLIO_ID', 'Portfolio id must be a valid UUID', 400)
    }
    const rows = await sql<Record<string, unknown>>`
      UPDATE freelancer_portfolio_entries
         SET title = CASE WHEN ${input.title !== undefined} THEN ${input.title ?? null} ELSE title END,
             description = CASE WHEN ${input.description !== undefined} THEN ${input.description ?? null} ELSE description END,
             technologies = CASE WHEN ${input.technologies !== undefined} THEN ${input.technologies ?? null}::text[] ELSE technologies END,
             media = CASE WHEN ${input.media !== undefined} THEN ${JSON.stringify(input.media ?? null)}::jsonb ELSE media END,
             external_links = CASE WHEN ${input.externalLinks !== undefined} THEN ${JSON.stringify(input.externalLinks ?? null)}::jsonb ELSE external_links END,
             is_published = CASE WHEN ${input.isPublished !== undefined} THEN ${input.isPublished ?? null} ELSE is_published END
       WHERE id = ${entryId}::uuid AND freelancer_id = ${ownerId}::uuid
       RETURNING *
    `
    if (!rows[0]) throw new PortfolioError('PORTFOLIO_ENTRY_NOT_FOUND', 'Portfolio entry not found', 404)
    return toEntry(rows[0])
  }

  async delete(entryId: string, ownerId: string): Promise<void> {
    if (!UUID_PATTERN.test(entryId)) {
      throw new PortfolioError('INVALID_PORTFOLIO_ID', 'Portfolio id must be a valid UUID', 400)
    }
    const rows = await sql`
      WITH owner_lock AS MATERIALIZED (
        SELECT pg_advisory_xact_lock(hashtextextended(${ownerId}::text, 0))
      )
      DELETE FROM freelancer_portfolio_entries
       USING owner_lock
       WHERE id = ${entryId}::uuid AND freelancer_id = ${ownerId}::uuid
       RETURNING id
    `
    if (!rows[0]) throw new PortfolioError('PORTFOLIO_ENTRY_NOT_FOUND', 'Portfolio entry not found', 404)
  }

  async reorder(ownerId: string, ids: string[]): Promise<void> {
    if (ids.length > 500 || ids.some((id) => !UUID_PATTERN.test(id))) {
      throw new PortfolioError('INVALID_ORDER', 'ids must contain at most 500 valid portfolio UUIDs', 422)
    }
    if (new Set(ids).size !== ids.length) {
      throw new PortfolioError('DUPLICATE_PORTFOLIO_ID', 'Portfolio ids must not contain duplicates', 422)
    }

    const rows = await sql<{ valid: boolean; updated_count: number }>`
      WITH owner_lock AS MATERIALIZED (
        SELECT pg_advisory_xact_lock(hashtextextended(${ownerId}::text, 0))
      ),
      requested AS (
        SELECT id, ordinality - 1 AS new_order
          FROM unnest(${ids}::uuid[]) WITH ORDINALITY AS item(id, ordinality)
      ),
      validation AS (
        SELECT
          COUNT(requested.id) = COUNT(DISTINCT requested.id)
          AND COUNT(requested.id) = (
            SELECT COUNT(*) FROM freelancer_portfolio_entries
             WHERE freelancer_id = ${ownerId}::uuid
          )
          AND COUNT(requested.id) = (
            SELECT COUNT(*)
              FROM freelancer_portfolio_entries p
              JOIN requested r ON r.id = p.id
             WHERE p.freelancer_id = ${ownerId}::uuid
          ) AS valid
          FROM owner_lock
          LEFT JOIN requested ON TRUE
      ),
      updated AS (
        UPDATE freelancer_portfolio_entries p
           SET display_order = requested.new_order
          FROM requested, validation
         WHERE validation.valid
           AND p.id = requested.id
           AND p.freelancer_id = ${ownerId}::uuid
        RETURNING p.id
      )
      SELECT validation.valid, COUNT(updated.id)::int AS updated_count
        FROM validation
        LEFT JOIN updated ON TRUE
       GROUP BY validation.valid
    `
    if (!rows[0]?.valid || Number(rows[0].updated_count) !== ids.length) {
      throw new PortfolioError(
        'INVALID_ORDER',
        'ids must list every portfolio entry owned by the freelancer exactly once',
        422,
      )
    }
  }
}

export const portfolioService = new PortfolioService()

export function parsePortfolioPagination(searchParams: URLSearchParams): { page: number; limit: number } {
  const parse = (key: string, fallback: number, max: number) => {
    const raw = searchParams.get(key)
    if (raw === null) return fallback
    if (!/^[1-9]\d*$/.test(raw)) {
      throw new PortfolioError('INVALID_PAGINATION', `${key} must be a positive integer`, 400)
    }
    const value = Number(raw)
    if (!Number.isSafeInteger(value) || value > max) {
      throw new PortfolioError('INVALID_PAGINATION', `${key} must not exceed ${max}`, 400)
    }
    return value
  }
  return { page: parse('page', 1, 1_000_000), limit: parse('limit', 20, 100) }
}

export function isPortfolioUuid(value: string): boolean {
  return UUID_PATTERN.test(value)
}
