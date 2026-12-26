import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/db', () => ({ sql: vi.fn() }))
vi.mock('@/lib/auth/middleware', () => ({
  withAuth: (
    handler: (
      request: NextRequest,
      auth: { walletAddress: string },
    ) => Promise<Response>,
  ) =>
    (request: NextRequest) =>
      handler(request, { walletAddress: 'GTEST123' }),
  resolveUserIdByWallet: vi.fn(),
}))

import { sql } from '@/lib/db'
import { resolveUserIdByWallet } from '@/lib/auth/middleware'
import { GET, PATCH } from '@/app/api/freelancer/availability/route'
import {
  DEFAULT_AVAILABILITY,
  mapAvailabilityRow,
  parseAvailabilityPayload,
  updateAvailability,
  type FreelancerAvailability,
} from '@/lib/freelancerAvailability'

type SqlMock = ReturnType<typeof vi.fn>

function request(method: 'GET' | 'PATCH', body?: FreelancerAvailability) {
  return new NextRequest('http://localhost/api/freelancer/availability', {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
}

const savedAvailability: FreelancerAvailability = {
  status: 'busy',
  weeklyHours: 32,
  nextAvailableDate: '2026-12-31',
  timezone: 'America/New_York',
  maxConcurrentProjects: 4,
}

beforeEach(() => {
  vi.clearAllMocks()
  ;(resolveUserIdByWallet as unknown as SqlMock).mockResolvedValue(7)
})

describe('availability validation', () => {
  it.each(['available', 'busy', 'unavailable'] as const)(
    'accepts %s status',
    (status) => {
      expect(parseAvailabilityPayload({ ...savedAvailability, status }).status).toBe(status)
    },
  )

  it.each([0, 168])('accepts weekly-hours boundary %i', (weeklyHours) => {
    expect(
      parseAvailabilityPayload({ ...savedAvailability, weeklyHours }).weeklyHours,
    ).toBe(weeklyHours)
  })

  it.each([-1, 169])('rejects weekly-hours boundary %i', (weeklyHours) => {
    expect(() =>
      parseAvailabilityPayload({ ...savedAvailability, weeklyHours }),
    ).toThrowError('weeklyHours')
  })

  it.each([1, 20])('accepts concurrent-project boundary %i', (maxConcurrentProjects) => {
    expect(
      parseAvailabilityPayload({
        ...savedAvailability,
        maxConcurrentProjects,
      }).maxConcurrentProjects,
    ).toBe(maxConcurrentProjects)
  })

  it.each([0, 21])('rejects concurrent-project boundary %i', (maxConcurrentProjects) => {
    expect(() =>
      parseAvailabilityPayload({
        ...savedAvailability,
        maxConcurrentProjects,
      }),
    ).toThrowError('maxConcurrentProjects')
  })

  it('stores dates as exact ISO calendar dates', () => {
    expect(
      parseAvailabilityPayload({
        ...savedAvailability,
        nextAvailableDate: '2028-02-29',
      }).nextAvailableDate,
    ).toBe('2028-02-29')
    expect(() =>
      parseAvailabilityPayload({
        ...savedAvailability,
        nextAvailableDate: '2027-02-29',
      }),
    ).toThrowError('nextAvailableDate')
  })

  it('rejects next-available dates in the past', () => {
    const yesterday = new Date()
    yesterday.setUTCDate(yesterday.getUTCDate() - 1)
    expect(() =>
      parseAvailabilityPayload({
        ...savedAvailability,
        nextAvailableDate: yesterday.toISOString().slice(0, 10),
      }),
    ).toThrowError('nextAvailableDate')
  })

  it.each(['UTC', 'America/New_York', 'Europe/Berlin'])(
    'accepts IANA timezone %s',
    (timezone) => {
      expect(parseAvailabilityPayload({ ...savedAvailability, timezone }).timezone).toBe(
        timezone,
      )
    },
  )

  it.each(['Not/AZone', 'Mars/Olympus', ''])(
    'rejects timezone %j',
    (timezone) => {
      expect(() =>
        parseAvailabilityPayload({ ...savedAvailability, timezone }),
      ).toThrowError('timezone')
    },
  )
})

describe('availability defaults', () => {
  it('applies documented defaults when no availability row exists', () => {
    expect(mapAvailabilityRow(null)).toEqual(DEFAULT_AVAILABILITY)
    expect(mapAvailabilityRow({})).toEqual(DEFAULT_AVAILABILITY)
  })

  it('falls back field-by-field for partially populated rows', () => {
    expect(
      mapAvailabilityRow({ status: 'busy', weekly_hours: '12' }),
    ).toEqual({
      status: 'busy',
      weeklyHours: 12,
      nextAvailableDate: null,
      timezone: 'UTC',
      maxConcurrentProjects: 3,
    })
  })
})

describe('availability ownership', () => {
  it('rejects updates that target another freelancer server-side', async () => {
    await expect(updateAvailability(7, 8, { status: 'busy' })).rejects.toMatchObject({
      name: 'AvailabilityError',
      code: 'FORBIDDEN',
      statusCode: 403,
    })
    expect(sql).not.toHaveBeenCalled()
  })

  it('rejects updates for unknown or non-freelancer accounts', async () => {
    ;(sql as unknown as SqlMock).mockResolvedValueOnce([])

    await expect(updateAvailability(7, 7, { status: 'busy' })).rejects.toMatchObject({
      name: 'AvailabilityError',
      code: 'NOT_FOUND',
      statusCode: 404,
    })
  })

  it('merges a partial update over the stored availability', async () => {
    ;(sql as unknown as SqlMock)
      .mockResolvedValueOnce([
        {
          user_type: 'freelancer',
          status: 'available',
          weekly_hours: 40,
          next_available_date: null,
          timezone: 'UTC',
          max_concurrent_projects: 3,
        },
      ])
      .mockResolvedValueOnce([])

    const updated = await updateAvailability(7, 7, { weeklyHours: 10 })

    expect(updated).toEqual({
      status: 'available',
      weeklyHours: 10,
      nextAvailableDate: null,
      timezone: 'UTC',
      maxConcurrentProjects: 3,
    })
  })

  it('surfaces field-level validation failures with structured codes', () => {
    expect(() =>
      parseAvailabilityPayload({ ...savedAvailability, status: 'nope' }),
    ).toThrowError('status')
    expect(() =>
      parseAvailabilityPayload({ ...savedAvailability, timezone: 'Mars/Olympus' }),
    ).toThrowError('timezone')
  })
})

describe('availability API', () => {
  it('returns persisted values after refresh', async () => {
    ;(sql as unknown as SqlMock).mockResolvedValueOnce([
      {
        user_type: 'freelancer',
        status: 'busy',
        weekly_hours: 32,
        next_available_date: '2026-12-31',
        timezone: 'America/New_York',
        max_concurrent_projects: 4,
      },
    ])

    const response = await GET(request('GET'))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ availability: savedAvailability })
  })

  it('persists and returns the exact submitted values', async () => {
    ;(sql as unknown as SqlMock)
      .mockResolvedValueOnce([
        {
          user_type: 'freelancer',
          status: 'available',
          weekly_hours: 40,
          next_available_date: null,
          timezone: 'UTC',
          max_concurrent_projects: 3,
        },
      ])
      .mockResolvedValueOnce([])

    const response = await PATCH(request('PATCH', savedAvailability))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ availability: savedAvailability })
    expect(sql).toHaveBeenCalledTimes(2)
  })

  it('returns 400 for invalid values before touching the database', async () => {
    const response = await PATCH(
      request('PATCH', { ...savedAvailability, weeklyHours: 169 }),
    )
    expect(response.status).toBe(400)
    expect((await response.json()).code).toBe('INVALID_WEEKLYHOURS')
    expect(sql).not.toHaveBeenCalled()
  })

  it('returns 503 without presenting failed updates as saved', async () => {
    ;(sql as unknown as SqlMock)
      .mockResolvedValueOnce([
        {
          user_type: 'freelancer',
          status: 'available',
          weekly_hours: 40,
          next_available_date: null,
          timezone: 'UTC',
          max_concurrent_projects: 3,
        },
      ])
      .mockRejectedValueOnce(new Error('write failed'))

    const response = await PATCH(request('PATCH', savedAvailability))
    expect(response.status).toBe(503)
    expect((await response.json()).code).toBe('AVAILABILITY_UPDATE_FAILED')
  })
})
