import { sql } from '@/lib/db'

export const AVAILABILITY_STATUSES = ['available', 'busy', 'unavailable'] as const
export type AvailabilityStatus = (typeof AVAILABILITY_STATUSES)[number]

export const MIN_WEEKLY_HOURS = 1
export const MAX_WEEKLY_HOURS = 168
export const MIN_CONCURRENT_PROJECTS = 1
export const MAX_CONCURRENT_PROJECTS = 20

export interface FreelancerAvailability {
  status: AvailabilityStatus
  weeklyHours: number
  nextAvailableDate: string | null
  maxConcurrentProjects: number
}

export const DEFAULT_AVAILABILITY: FreelancerAvailability = {
  status: 'available',
  weeklyHours: 40,
  nextAvailableDate: null,
  maxConcurrentProjects: 3,
}

export class AvailabilityValidationError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'AvailabilityValidationError'
  }
}

interface AvailabilityRow {
  user_type: string
  status: AvailabilityStatus | null
  weekly_hours: number | string | null
  next_available_date: Date | string | null
  max_concurrent_projects: number | string | null
}

function isAvailabilityStatus(value: unknown): value is AvailabilityStatus {
  return (
    typeof value === 'string' &&
    (AVAILABILITY_STATUSES as readonly string[]).includes(value)
  )
}

function parseInteger(
  value: unknown,
  field: string,
  min: number,
  max: number,
): number {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < min ||
    value > max
  ) {
    throw new AvailabilityValidationError(
      `INVALID_${field.toUpperCase()}`,
      `${field} must be an integer between ${min} and ${max}`,
    )
  }
  return value
}

function parseDate(value: unknown): string | null {
  if (value === null || value === '') return null
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new AvailabilityValidationError(
      'INVALID_NEXT_AVAILABLE_DATE',
      'nextAvailableDate must be a valid YYYY-MM-DD date or null',
    )
  }
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    throw new AvailabilityValidationError(
      'INVALID_NEXT_AVAILABLE_DATE',
      'nextAvailableDate must be a valid YYYY-MM-DD date or null',
    )
  }
  return value
}

export function parseAvailabilityPayload(
  payload: unknown,
): FreelancerAvailability {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new AvailabilityValidationError(
      'INVALID_AVAILABILITY',
      'Availability payload must be an object',
    )
  }

  const candidate = payload as Record<string, unknown>
  if (!isAvailabilityStatus(candidate.status)) {
    throw new AvailabilityValidationError(
      'INVALID_STATUS',
      `status must be one of: ${AVAILABILITY_STATUSES.join(', ')}`,
    )
  }

  return {
    status: candidate.status,
    weeklyHours: parseInteger(
      candidate.weeklyHours,
      'weeklyHours',
      MIN_WEEKLY_HOURS,
      MAX_WEEKLY_HOURS,
    ),
    nextAvailableDate: parseDate(candidate.nextAvailableDate),
    maxConcurrentProjects: parseInteger(
      candidate.maxConcurrentProjects,
      'maxConcurrentProjects',
      MIN_CONCURRENT_PROJECTS,
      MAX_CONCURRENT_PROJECTS,
    ),
  }
}

function toInteger(value: number | string | null, fallback: number): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isInteger(parsed) ? parsed : fallback
}

function toDateString(value: Date | string | null): string | null {
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  return typeof value === 'string' ? value.slice(0, 10) : null
}

export function mapAvailabilityRow(
  row: AvailabilityRow,
): FreelancerAvailability {
  return {
    status: isAvailabilityStatus(row.status)
      ? row.status
      : DEFAULT_AVAILABILITY.status,
    weeklyHours: toInteger(row.weekly_hours, DEFAULT_AVAILABILITY.weeklyHours),
    nextAvailableDate: toDateString(row.next_available_date),
    maxConcurrentProjects: toInteger(
      row.max_concurrent_projects,
      DEFAULT_AVAILABILITY.maxConcurrentProjects,
    ),
  }
}

export async function getFreelancerAvailability(
  userId: number,
): Promise<{ availability: FreelancerAvailability; userType: string } | null> {
  const rows = (await sql`
    SELECT
      u.user_type,
      fa.status,
      fa.weekly_hours,
      fa.next_available_date,
      fa.max_concurrent_projects
    FROM users u
    LEFT JOIN freelancer_availability fa ON fa.user_id = u.id
    WHERE u.id = ${userId}
    LIMIT 1
  `) as AvailabilityRow[]

  const row = rows[0]
  if (!row) return null
  return {
    availability: mapAvailabilityRow(row),
    userType: row.user_type,
  }
}

export async function saveFreelancerAvailability(
  userId: number,
  availability: FreelancerAvailability,
): Promise<void> {
  await sql`
    INSERT INTO freelancer_availability (
      user_id,
      status,
      weekly_hours,
      next_available_date,
      max_concurrent_projects,
      updated_at
    )
    VALUES (
      ${userId},
      ${availability.status},
      ${availability.weeklyHours},
      ${availability.nextAvailableDate},
      ${availability.maxConcurrentProjects},
      NOW()
    )
    ON CONFLICT (user_id) DO UPDATE SET
      status = EXCLUDED.status,
      weekly_hours = EXCLUDED.weekly_hours,
      next_available_date = EXCLUDED.next_available_date,
      max_concurrent_projects = EXCLUDED.max_concurrent_projects,
      updated_at = NOW()
  `
}
