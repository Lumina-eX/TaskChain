/**
 * Freelancer availability service.
 *
 * Single source of truth for availability persistence, validation and the
 * public response shape shared by:
 *   - GET/PATCH /api/freelancer/availability   (authenticated freelancer self-service)
 *   - PATCH /api/freelancers/availability      (issue #287 endpoint, same behaviour)
 *   - GET  /api/freelancers/[id]/availability  (public availability sub-resource)
 *   - GET  /api/freelancers and /api/freelancers/[id] (discovery payloads)
 *   - GET  /api/public/freelancers/[id]        (public profile payload)
 *
 * Storage model (see lib/db/migrations/013_freelancer_availability.sql):
 *   * One row per freelancer in `freelancer_availability`, keyed by `user_id`.
 *     Freelancers without a row receive the documented defaults below, so the
 *     migration never backfills and existing accounts keep working.
 *   * `status` is one of 'available' | 'busy' | 'unavailable'.
 *   * `weekly_hours` is an integer count of hours per week, 0–168 inclusive.
 *   * `next_available_date` is a calendar DATE with no time component. It is
 *     interpreted in the freelancer's `timezone` when compared against "today",
 *     and API payloads carry it as a plain YYYY-MM-DD string.
 *   * `timezone` is an IANA timezone identifier ('UTC' by default), validated
 *     with Intl.DateTimeFormat rather than a static list.
 *   * `max_concurrent_projects` is an integer cap, 1–20 inclusive.
 *
 * Public/private field rules: only the fields of `FreelancerAvailability`
 * below are ever returned by public endpoints. Owner-only details such as the
 * underlying `user_id`, e-mail or account type are never part of the payload.
 */

import { sql } from '@/lib/db'
import {
  UpdateAvailabilitySchema,
  type AvailabilityStatus,
  type UpdateAvailabilityInput,
} from '@/lib/validations'

export const AVAILABILITY_STATUSES = [
  'available',
  'busy',
  'unavailable',
] as const
export type { AvailabilityStatus }

/** Documented weekly-hours limits (0 means "not taking work right now"). */
export const MIN_WEEKLY_HOURS = 0
export const MAX_WEEKLY_HOURS = 168

/** Documented concurrent-project limits. */
export const MIN_CONCURRENT_PROJECTS = 1
export const MAX_CONCURRENT_PROJECTS = 20

export interface FreelancerAvailability {
  status: AvailabilityStatus
  weeklyHours: number
  nextAvailableDate: string | null
  timezone: string
  maxConcurrentProjects: number
}

/** Alias kept for callers that speak about the public payload explicitly. */
export type PublicAvailability = FreelancerAvailability

export interface AvailabilityInput {
  status?: AvailabilityStatus
  weeklyHours?: number
  nextAvailableDate?: string | null
  timezone?: string
  maxConcurrentProjects?: number
}

/** Documented defaults for freelancers without stored availability data. */
export const DEFAULT_AVAILABILITY: FreelancerAvailability = {
  status: 'available',
  weeklyHours: 40,
  nextAvailableDate: null,
  timezone: 'UTC',
  maxConcurrentProjects: 3,
}

export type AvailabilityErrorCode = 'NOT_FOUND' | 'FORBIDDEN' | 'VALIDATION'

export class AvailabilityError extends Error {
  public readonly statusCode: number
  public readonly details?: unknown

  constructor(
    public readonly code: AvailabilityErrorCode,
    message: string,
    details?: unknown,
  ) {
    super(message)
    this.name = 'AvailabilityError'
    this.statusCode =
      code === 'NOT_FOUND' ? 404 : code === 'FORBIDDEN' ? 403 : 400
    this.details = details
  }
}

/** Thrown by the strict payload parser used by the PATCH endpoints. */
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
  user_type?: string | null
  status?: string | null
  weekly_hours?: number | string | null
  next_available_date?: Date | string | null
  timezone?: string | null
  max_concurrent_projects?: number | string | null
}

function toInt(value: number | string | null | undefined, fallback: number): number {
  if (value === null || value === undefined) return fallback
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isInteger(parsed) ? parsed : fallback
}

function toDateString(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10)
  }
  const trimmed = String(value).trim()
  const match = trimmed.match(/^(\d{4}-\d{2}-\d{2})/)
  return match ? match[1] : null
}

function toStatus(value: string | null | undefined): AvailabilityStatus {
  return (AVAILABILITY_STATUSES as readonly string[]).includes(value ?? '')
    ? (value as AvailabilityStatus)
    : DEFAULT_AVAILABILITY.status
}

/**
 * Maps a database row (users LEFT JOIN freelancer_availability) onto the public
 * availability shape, applying the documented defaults for missing values so
 * freelancers created before the availability feature behave predictably.
 */
export function mapAvailabilityRow(
  row: AvailabilityRow | null | undefined,
): FreelancerAvailability {
  if (!row) return { ...DEFAULT_AVAILABILITY }
  return {
    status: toStatus(row.status),
    weeklyHours: toInt(row.weekly_hours, DEFAULT_AVAILABILITY.weeklyHours),
    nextAvailableDate: toDateString(row.next_available_date),
    timezone:
      typeof row.timezone === 'string' && row.timezone.trim().length > 0
        ? row.timezone
        : DEFAULT_AVAILABILITY.timezone,
    maxConcurrentProjects: toInt(
      row.max_concurrent_projects,
      DEFAULT_AVAILABILITY.maxConcurrentProjects,
    ),
  }
}

function validationError(field: string, message: string): AvailabilityValidationError {
  return new AvailabilityValidationError(`INVALID_${field.toUpperCase()}`, message)
}

/**
 * Strict parser for full-body PATCH payloads (`/api/freelancer/availability`).
 * `status`, `weeklyHours` and `maxConcurrentProjects` are required;
 * `nextAvailableDate` and `timezone` are optional and fall back to their
 * documented defaults. Every field is validated through the shared Zod schemas
 * in `lib/validations`, including past-date and IANA-timezone checks.
 */
export function parseAvailabilityPayload(
  payload: unknown,
): FreelancerAvailability {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw validationError(
      'availability',
      'Availability payload must be an object',
    )
  }

  const candidate = payload as Record<string, unknown>

  if (candidate.status === undefined) {
    throw validationError('status', 'status is required')
  }
  if (candidate.weeklyHours === undefined) {
    throw validationError('weeklyHours', 'weeklyHours is required')
  }
  if (candidate.maxConcurrentProjects === undefined) {
    throw validationError(
      'maxConcurrentProjects',
      'maxConcurrentProjects is required',
    )
  }

  const parsed = UpdateAvailabilitySchema.safeParse({
    status: candidate.status,
    weeklyWorkingHours: candidate.weeklyHours,
    maxConcurrentProjects: candidate.maxConcurrentProjects,
    nextAvailableDate:
      candidate.nextAvailableDate === undefined
        ? null
        : candidate.nextAvailableDate,
    timezone: candidate.timezone ?? DEFAULT_AVAILABILITY.timezone,
  })

  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const rawField = issue.path.length > 0 ? String(issue.path[0]) : 'availability'
    // The API payload field is `weeklyHours`; the shared schema names it
    // `weeklyWorkingHours`, so translate the label for error messages.
    const field =
      rawField === 'weeklyWorkingHours' ? 'weeklyHours' : rawField
    throw validationError(field, `${field}: ${issue.message}`)
  }

  const data = parsed.data
  return {
    status: data.status ?? DEFAULT_AVAILABILITY.status,
    weeklyHours: data.weeklyWorkingHours ?? DEFAULT_AVAILABILITY.weeklyHours,
    nextAvailableDate: data.nextAvailableDate ?? null,
    timezone: data.timezone ?? DEFAULT_AVAILABILITY.timezone,
    maxConcurrentProjects:
      data.maxConcurrentProjects ?? DEFAULT_AVAILABILITY.maxConcurrentProjects,
  }
}

/**
 * Validates a partial availability update (`/api/freelancers/availability`).
 * Returns the normalised patch or throws `AvailabilityError('VALIDATION', …)`
 * with per-field details suitable for a 400 response.
 */
export function parseAvailabilityUpdate(payload: unknown): AvailabilityInput {
  const parsed = UpdateAvailabilitySchema.safeParse(payload)
  if (!parsed.success) {
    throw new AvailabilityError(
      'VALIDATION',
      'Invalid availability update',
      parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    )
  }
  const data = parsed.data as UpdateAvailabilityInput
  const input: AvailabilityInput = {}
  if (data.status !== undefined) input.status = data.status
  if (data.weeklyWorkingHours !== undefined) {
    input.weeklyHours = data.weeklyWorkingHours
  }
  if (data.nextAvailableDate !== undefined) {
    input.nextAvailableDate = data.nextAvailableDate
  }
  if (data.timezone !== undefined) input.timezone = data.timezone
  if (data.maxConcurrentProjects !== undefined) {
    input.maxConcurrentProjects = data.maxConcurrentProjects
  }
  return input
}

/** Availability row for the authenticated user, including the account type. */
export async function getFreelancerAvailability(
  userId: number,
): Promise<{ availability: FreelancerAvailability; userType: string } | null> {
  const rows = (await sql`
    SELECT
      u.user_type,
      fa.status,
      fa.weekly_hours,
      fa.next_available_date,
      fa.timezone,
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
    userType: row.user_type ?? '',
  }
}

/** Upserts a complete availability record for the given user. */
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
      timezone,
      max_concurrent_projects,
      updated_at
    )
    VALUES (
      ${userId},
      ${availability.status},
      ${availability.weeklyHours},
      ${availability.nextAvailableDate},
      ${availability.timezone},
      ${availability.maxConcurrentProjects},
      NOW()
    )
    ON CONFLICT (user_id) DO UPDATE SET
      status = EXCLUDED.status,
      weekly_hours = EXCLUDED.weekly_hours,
      next_available_date = EXCLUDED.next_available_date,
      timezone = EXCLUDED.timezone,
      max_concurrent_projects = EXCLUDED.max_concurrent_projects,
      updated_at = NOW()
  `
}

/**
 * Public availability for a freelancer id. Returns null when the id is unknown
 * or belongs to a client-only account, so callers can answer 404 uniformly.
 */
export async function getAvailability(
  freelancerId: number,
): Promise<PublicAvailability | null> {
  if (!Number.isInteger(freelancerId) || freelancerId <= 0) return null
  const rows = (await sql`
    SELECT
      u.user_type,
      fa.status,
      fa.weekly_hours,
      fa.next_available_date,
      fa.timezone,
      fa.max_concurrent_projects
    FROM users u
    LEFT JOIN freelancer_availability fa ON fa.user_id = u.id
    WHERE u.id = ${freelancerId}
      AND u.user_type IN ('freelancer', 'both')
    LIMIT 1
  `) as AvailabilityRow[]
  return rows[0] ? mapAvailabilityRow(rows[0]) : null
}

/**
 * Ownership-checked partial update. `userId` is the authenticated user's id
 * and `freelancerId` the record being targeted; they must match, otherwise the
 * update is rejected server-side with a FORBIDDEN error before any write.
 */
export async function updateAvailability(
  userId: number,
  freelancerId: number,
  input: AvailabilityInput,
): Promise<FreelancerAvailability> {
  if (!Number.isInteger(userId) || userId <= 0) {
    throw new AvailabilityError('FORBIDDEN', 'Authentication required')
  }
  if (userId !== freelancerId) {
    throw new AvailabilityError(
      'FORBIDDEN',
      'You can only update your own availability',
    )
  }

  const current = await getFreelancerAvailability(freelancerId)
  if (!current) {
    throw new AvailabilityError('NOT_FOUND', 'Freelancer not found')
  }
  if (!['freelancer', 'both'].includes(current.userType)) {
    throw new AvailabilityError(
      'FORBIDDEN',
      'Only freelancer accounts can update availability',
    )
  }

  const merged: FreelancerAvailability = {
    status: input.status ?? current.availability.status,
    weeklyHours: input.weeklyHours ?? current.availability.weeklyHours,
    nextAvailableDate:
      input.nextAvailableDate === undefined
        ? current.availability.nextAvailableDate
        : input.nextAvailableDate,
    timezone: input.timezone ?? current.availability.timezone,
    maxConcurrentProjects:
      input.maxConcurrentProjects ?? current.availability.maxConcurrentProjects,
  }

  await saveFreelancerAvailability(freelancerId, merged)
  return merged
}
