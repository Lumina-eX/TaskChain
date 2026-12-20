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
import {
  GET,
  PATCH,
} from '@/app/api/freelancer/availability/route'
import {
  parseAvailabilityPayload,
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

  it.each([1, 168])('accepts weekly-hours boundary %i', (weeklyHours) => {
    expect(
      parseAvailabilityPayload({ ...savedAvailability, weeklyHours }).weeklyHours,
    ).toBe(weeklyHours)
  })

  it.each([0, 169])('rejects weekly-hours boundary %i', (weeklyHours) => {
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
})

describe('availability API', () => {
  it('returns persisted values after refresh', async () => {
    ;(sql as unknown as SqlMock).mockResolvedValueOnce([
      {
        user_type: 'freelancer',
        status: 'busy',
        weekly_hours: 32,
        next_available_date: '2026-12-31',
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
          max_concurrent_projects: 3,
        },
      ])
      .mockRejectedValueOnce(new Error('write failed'))

    const response = await PATCH(request('PATCH', savedAvailability))
    expect(response.status).toBe(503)
    expect((await response.json()).code).toBe('AVAILABILITY_UPDATE_FAILED')
  })
})
