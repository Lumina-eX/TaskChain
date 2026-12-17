import { Pool } from 'pg';

export type AvailabilityStatus = 'available' | 'partially_available' | 'unavailable';

export interface PublicAvailability {
  status: AvailabilityStatus;
  weeklyWorkingHours: number;
  nextAvailableDate: string | null;
  timezone: string;
  maxConcurrentProjects: number;
}

export interface AvailabilityInput {
  status?: AvailabilityStatus;
  weeklyWorkingHours?: number;
  nextAvailableDate?: string | null;
  timezone?: string;
  maxConcurrentProjects?: number;
}

export type AvailabilityErrorCode = 'NOT_FOUND' | 'FORBIDDEN' | 'VALIDATION';

export class AvailabilityError extends Error {
  public readonly code: AvailabilityErrorCode;
  public readonly statusCode: number;
  public readonly details?: unknown;

  constructor(code: AvailabilityErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'AvailabilityError';
    this.code = code;
    this.details = details;
    this.statusCode =
      code === 'NOT_FOUND' ? 404 : code === 'FORBIDDEN' ? 403 : 400;
  }
}

export const AVAILABILITY_STATUSES: readonly AvailabilityStatus[] = [
  'available',
  'partially_available',
  'unavailable',
];

export const MIN_WEEKLY_WORKING_HOURS = 0;
export const MAX_WEEKLY_WORKING_HOURS = 168;
export const MIN_CONCURRENT_PROJECTS = 0;
export const MAX_CONCURRENT_PROJECTS = 20;

export const DEFAULT_AVAILABILITY: PublicAvailability = {
  status: 'available',
  weeklyWorkingHours: 40,
  nextAvailableDate: null,
  timezone: 'UTC',
  maxConcurrentProjects: 3,
};

interface AvailabilityRow {
  availability_status?: string | null;
  weekly_working_hours?: number | string | null;
  next_available_date?: Date | string | null;
  timezone?: string | null;
  max_concurrent_projects?: number | string | null;
}

function toNumber(value: unknown, fallback: number): number {
  if (value === null || value === undefined) return fallback;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function toDateString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return value.toISOString().slice(0, 10);
  }
  const str = String(value).trim();
  if (!str) return null;
  const match = str.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
}

function normalizeStatus(value: unknown): AvailabilityStatus {
  if (
    typeof value === 'string' &&
    (AVAILABILITY_STATUSES as readonly string[]).includes(value)
  ) {
    return value as AvailabilityStatus;
  }
  return DEFAULT_AVAILABILITY.status;
}

export function mapRowToPublicAvailability(
  row: AvailabilityRow | null | undefined
): PublicAvailability {
  if (!row) {
    return { ...DEFAULT_AVAILABILITY };
  }
  return {
    status: normalizeStatus(row.availability_status),
    weeklyWorkingHours: toNumber(
      row.weekly_working_hours,
      DEFAULT_AVAILABILITY.weeklyWorkingHours
    ),
    nextAvailableDate: toDateString(row.next_available_date),
    timezone:
      typeof row.timezone === 'string' && row.timezone.trim()
        ? row.timezone.trim()
        : DEFAULT_AVAILABILITY.timezone,
    maxConcurrentProjects: toNumber(
      row.max_concurrent_projects,
      DEFAULT_AVAILABILITY.maxConcurrentProjects
    ),
  };
}

export function isValidTimezone(tz: string): boolean {
  if (typeof tz !== 'string' || !tz.trim()) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function isValidDateString(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) return false;
  return date.toISOString().slice(0, 10) === value;
}

export function validateAvailabilityInput(input: AvailabilityInput): void {
  const errors: Record<string, string> = {};

  if (input.status !== undefined) {
    if (
      typeof input.status !== 'string' ||
      !(AVAILABILITY_STATUSES as readonly string[]).includes(input.status)
    ) {
      errors.status = `status must be one of: ${AVAILABILITY_STATUSES.join(', ')}`;
    }
  }

  if (input.weeklyWorkingHours !== undefined) {
    const hours = input.weeklyWorkingHours;
    if (
      typeof hours !== 'number' ||
      !Number.isFinite(hours) ||
      hours < MIN_WEEKLY_WORKING_HOURS ||
      hours > MAX_WEEKLY_WORKING_HOURS
    ) {
      errors.weeklyWorkingHours = `weeklyWorkingHours must be a number between ${MIN_WEEKLY_WORKING_HOURS} and ${MAX_WEEKLY_WORKING_HOURS}`;
    }
  }

  if (input.maxConcurrentProjects !== undefined) {
    const max = input.maxConcurrentProjects;
    if (
      typeof max !== 'number' ||
      !Number.isInteger(max) ||
      max < MIN_CONCURRENT_PROJECTS ||
      max > MAX_CONCURRENT_PROJECTS
    ) {
      errors.maxConcurrentProjects = `maxConcurrentProjects must be an integer between ${MIN_CONCURRENT_PROJECTS} and ${MAX_CONCURRENT_PROJECTS}`;
    }
  }

  if (input.nextAvailableDate !== undefined && input.nextAvailableDate !== null) {
    if (
      typeof input.nextAvailableDate !== 'string' ||
      !isValidDateString(input.nextAvailableDate)
    ) {
      errors.nextAvailableDate = 'nextAvailableDate must be a valid ISO date (YYYY-MM-DD) or null';
    }
  }

  if (input.timezone !== undefined) {
    if (typeof input.timezone !== 'string' || !isValidTimezone(input.timezone)) {
      errors.timezone = 'timezone must be a valid IANA timezone identifier';
    }
  }

  if (Object.keys(errors).length > 0) {
    throw new AvailabilityError('VALIDATION', 'Invalid availability input', errors);
  }
}

export class FreelancerAvailabilityService {
  private readonly pool: Pool;

  constructor(pool: Pool) {
    this.pool = pool;
  }

  async getAvailability(freelancerId: string): Promise<PublicAvailability | null> {
    const result = await this.pool.query(
      `SELECT availability_status,
              weekly_working_hours,
              next_available_date,
              timezone,
              max_concurrent_projects
         FROM users
        WHERE id = $1
          AND role = 'freelancer'`,
      [freelancerId]
    );

    if (result.rows.length === 0) {
      return null;
    }

    return mapRowToPublicAvailability(result.rows[0]);
  }

  async updateAvailability(
    userId: string,
    freelancerId: string,
    input: AvailabilityInput
  ): Promise<PublicAvailability> {
    if (!userId) {
      throw new AvailabilityError('FORBIDDEN', 'Authentication required');
    }

    if (userId !== freelancerId) {
      throw new AvailabilityError(
        'FORBIDDEN',
        'You can only update your own availability'
      );
    }

    validateAvailabilityInput(input);

    const existing = await this.pool.query(
      `SELECT id
         FROM users
        WHERE id = $1
          AND role = 'freelancer'`,
      [freelancerId]
    );

    if (existing.rows.length === 0) {
      throw new AvailabilityError('NOT_FOUND', 'Freelancer not found');
    }

    const updates: string[] = [];
    const values: unknown[] = [];
    let paramIndex = 1;

    if (input.status !== undefined) {
      updates.push(`availability_status = $${paramIndex++}`);
      values.push(input.status);
    }
    if (input.weeklyWorkingHours !== undefined) {
      updates.push(`weekly_working_hours = $${paramIndex++}`);
      values.push(input.weeklyWorkingHours);
    }
    if (input.nextAvailableDate !== undefined) {
      updates.push(`next_available_date = $${paramIndex++}`);
      values.push(input.nextAvailableDate);
    }
    if (input.timezone !== undefined) {
      updates.push(`timezone = $${paramIndex++}`);
      values.push(input.timezone);
    }
    if (input.maxConcurrentProjects !== undefined) {
      updates.push(`max_concurrent_projects = $${paramIndex++}`);
      values.push(input.maxConcurrentProjects);
    }

    if (updates.length === 0) {
      const current = await this.getAvailability(freelancerId);
      if (!current) {
        throw new AvailabilityError('NOT_FOUND', 'Freelancer not found');
      }
      return current;
    }

    values.push(freelancerId);

    const result = await this.pool.query(
      `UPDATE users
          SET ${updates.join(', ')}
        WHERE id = $${paramIndex}
          AND role = 'freelancer'
        RETURNING availability_status,
                  weekly_working_hours,
                  next_available_date,
                  timezone,
                  max_concurrent_projects`,
      values
    );

    if (result.rows.length === 0) {
      throw new AvailabilityError('NOT_FOUND', 'Freelancer not found');
    }

    return mapRowToPublicAvailability(result.rows[0]);
  }
}

export function createFreelancerAvailabilityService(
  pool: Pool
): FreelancerAvailabilityService {
  return new FreelancerAvailabilityService(pool);
}

export default FreelancerAvailabilityService;