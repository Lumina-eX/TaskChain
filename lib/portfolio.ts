import { sql } from '@/lib/db'
import type {
  PortfolioProject,
  PortfolioProjectInput,
} from '@/lib/portfolio-validation'

interface PortfolioRow {
  id: number
  freelancer_id: number
  title: string
  description: string
  technologies: string[] | null
  cover_image_url: string | null
  external_url: string | null
  repository_url: string | null
  status: 'draft' | 'published'
  sort_order: number
  created_at: Date | string
  updated_at: Date | string
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

function mapProject(row: PortfolioRow): PortfolioProject {
  return {
    id: Number(row.id),
    freelancerId: Number(row.freelancer_id),
    title: row.title,
    description: row.description,
    technologies: row.technologies ?? [],
    coverImageUrl: row.cover_image_url,
    externalUrl: row.external_url,
    repositoryUrl: row.repository_url,
    status: row.status,
    sortOrder: Number(row.sort_order),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  }
}

export async function getFreelancerId(walletAddress: string): Promise<number | null> {
  const rows = (await sql`
    SELECT id FROM users WHERE wallet_address = ${walletAddress} LIMIT 1
  `) as Array<{ id: number }>
  return rows.length ? Number(rows[0].id) : null
}

export async function listPortfolioProjects(
  freelancerId: number,
  publishedOnly = false,
): Promise<PortfolioProject[]> {
  const rows = publishedOnly
    ? ((await sql`
        SELECT * FROM freelancer_portfolio_projects
        WHERE freelancer_id = ${freelancerId} AND status = 'published'
        ORDER BY sort_order ASC, id ASC
      `) as PortfolioRow[])
    : ((await sql`
        SELECT * FROM freelancer_portfolio_projects
        WHERE freelancer_id = ${freelancerId}
        ORDER BY sort_order ASC, id ASC
      `) as PortfolioRow[])
  return rows.map(mapProject)
}

export async function createPortfolioProject(
  freelancerId: number,
  input: PortfolioProjectInput,
  coverImageUrl: string | null,
): Promise<PortfolioProject> {
  const rows = (await sql`
    INSERT INTO freelancer_portfolio_projects (
      freelancer_id, title, description, technologies, cover_image_url,
      external_url, repository_url, status, sort_order
    )
    VALUES (
      ${freelancerId},
      ${input.title},
      ${input.description},
      ${input.technologies},
      ${coverImageUrl},
      ${input.externalUrl || null},
      ${input.repositoryUrl || null},
      ${input.status},
      COALESCE((SELECT MAX(sort_order) + 1 FROM freelancer_portfolio_projects
        WHERE freelancer_id = ${freelancerId}), 0)
    )
    RETURNING *
  `) as PortfolioRow[]
  return mapProject(rows[0])
}

export async function updatePortfolioProject(
  freelancerId: number,
  projectId: number,
  input: PortfolioProjectInput,
  coverImageUrl?: string | null,
): Promise<PortfolioProject | null> {
  const existing = (await sql`
    SELECT * FROM freelancer_portfolio_projects
    WHERE id = ${projectId} AND freelancer_id = ${freelancerId}
    LIMIT 1
  `) as PortfolioRow[]
  if (existing.length === 0) return null

  const cover = coverImageUrl === undefined
    ? existing[0].cover_image_url
    : coverImageUrl
  const rows = (await sql`
    UPDATE freelancer_portfolio_projects
    SET title = ${input.title},
        description = ${input.description},
        technologies = ${input.technologies},
        cover_image_url = ${cover},
        external_url = ${input.externalUrl || null},
        repository_url = ${input.repositoryUrl || null},
        status = ${input.status},
        updated_at = CURRENT_TIMESTAMP
    WHERE id = ${projectId} AND freelancer_id = ${freelancerId}
    RETURNING *
  `) as PortfolioRow[]
  return rows.length ? mapProject(rows[0]) : null
}

export async function deletePortfolioProject(
  freelancerId: number,
  projectId: number,
): Promise<boolean> {
  const rows = (await sql`
    DELETE FROM freelancer_portfolio_projects
    WHERE id = ${projectId} AND freelancer_id = ${freelancerId}
    RETURNING id
  `) as Array<{ id: number }>
  return rows.length > 0
}

export async function reorderPortfolioProjects(
  freelancerId: number,
  orderedIds: number[],
): Promise<boolean> {
  const existing = (await sql`
    SELECT id FROM freelancer_portfolio_projects
    WHERE freelancer_id = ${freelancerId}
  `) as Array<{ id: number }>
  const existingIds = new Set(existing.map((row) => Number(row.id)))
  if (
    orderedIds.length !== existingIds.size ||
    orderedIds.some((id) => !existingIds.has(id)) ||
    new Set(orderedIds).size !== orderedIds.length
  ) {
    return false
  }

  await Promise.all(
    orderedIds.map((id, index) =>
      sql`
        UPDATE freelancer_portfolio_projects
        SET sort_order = ${index}, updated_at = CURRENT_TIMESTAMP
        WHERE id = ${id} AND freelancer_id = ${freelancerId}
      `,
    ),
  )
  return true
}
