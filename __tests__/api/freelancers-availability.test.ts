import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

vi.mock('@/lib/db', () => ({ sql: vi.fn() }))
vi.mock('@/lib/auth/middleware', () => ({
  // The real wrapper answers 401 AUTH_REQUIRED before the handler runs when no
  // valid session token is present; the test below exercises that branch.
  withAuth: (handler: (request: NextRequest, auth: unknown) => Promise<Response>) =>
    async (request: NextRequest) => {
      if (request.headers.get('x-test-no-auth')) {
        return NextResponse.json(
          { error: 'Unauthorized', code: 'AUTH_REQUIRED' },
          { status: 401 },
        )
      }
      return handler(request, { walletAddress: 'GTEST123', tokenJti: 'jti' })
    },
  resolveUserIdByWallet: vi.fn(),
}))

import { sql } from '@/lib/db'
import { resolveUserIdByWallet } from '@/lib/auth/middleware'
import { PATCH as patchAvailability } from '@/app/api/freelancers/availability/route'
import { GET as getAvailability } from '@/app/api/freelancers/[id]/availability/route'
import {
  buildListResponse,
  mapUserRowToListing,
  parseDiscoveryParams,
} from '@/lib/freelancerDiscovery'

type SqlMock = ReturnType<typeof vi.fn>

function patchRequest(body: unknown, extraHeaders: Record<string, string> = {}) {
  return new NextRequest('http://localhost/api/freelancers/availability', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...extraHeaders },
    body: JSON.stringify(body),
  })
}

function availabilityRequest(id: string) {
  return new NextRequest(`http://localhost/api/freelancers/${id}/availability`)
}

function routeContext(id: string) {
  return { params: Promise.resolve({ id }) }
}

function queueSql(...responses: unknown[]) {
  const mock = sql as unknown as SqlMock
  for (const response of responses) mock.mockResolvedValueOnce(response)
}

beforeEach(() => {
  vi.clearAllMocks()
  ;(resolveUserIdByWallet as unknown as SqlMock).mockResolvedValue(7)
})

describe('PATCH /api/freelancers/availability', () => {
  it('rejects unauthenticated callers with 401 before touching the database', async () => {
    const response = await patchAvailability(
      patchRequest({ status: 'busy' }, { 'x-test-no-auth': '1' }),
    )
    expect(response.status).toBe(401)
    expect((await response.json()).code).toBe('AUTH_REQUIRED')
    expect(sql).not.toHaveBeenCalled()
  })

  it('rejects payloads targeting another freelancer with 403', async () => {
    const response = await patchAvailability(
      patchRequest({ freelancerId: 8, status: 'busy' }),
    )
    expect(response.status).toBe(403)
    expect((await response.json()).code).toBe('FORBIDDEN')
    expect(sql).not.toHaveBeenCalled()
  })

  it('rejects client accounts with 403', async () => {
    queueSql([{ user_type: 'client', status: null, weekly_hours: null }])

    const response = await patchAvailability(patchRequest({ status: 'busy' }))
    expect(response.status).toBe(403)
    expect((await response.json()).code).toBe('FORBIDDEN')
  })

  it('answers 404 when the authenticated user has no freelancer profile', async () => {
    queueSql([])

    const response = await patchAvailability(patchRequest({ status: 'busy' }))
    expect(response.status).toBe(404)
    expect((await response.json()).code).toBe('NOT_FOUND')
  })

  it.each([
    ['weeklyWorkingHours', 200],
    ['weeklyWorkingHours', -1],
    ['maxConcurrentProjects', 0],
    ['maxConcurrentProjects', 21],
    ['timezone', 'Mars/Olympus'],
    ['status', 'offline'],
  ])('answers 400 for invalid %s=%p', async (field, value) => {
    const response = await patchAvailability(patchRequest({ [field]: value }))
    expect(response.status).toBe(400)
    expect((await response.json()).code).toBe('INVALID_AVAILABILITY')
    expect(sql).not.toHaveBeenCalled()
  })

  it.each(['available', 'busy', 'unavailable'] as const)(
    'accepts the %s status and returns only approved public fields',
    async (status) => {
      queueSql(
        [
          {
            user_type: 'freelancer',
            status: 'available',
            weekly_hours: 40,
            next_available_date: null,
            timezone: 'UTC',
            max_concurrent_projects: 3,
          },
        ],
        [],
      )

      const response = await patchAvailability(patchRequest({ status }))
      expect(response.status).toBe(200)

      const body = (await response.json()) as {
        availability: Record<string, unknown>
      }
      expect(body.availability).toEqual({
        status,
        weeklyHours: 40,
        nextAvailableDate: null,
        timezone: 'UTC',
        maxConcurrentProjects: 3,
      })
      expect(Object.keys(body.availability).sort()).toEqual([
        'maxConcurrentProjects',
        'nextAvailableDate',
        'status',
        'timezone',
        'weeklyHours',
      ])
    },
  )

  it('applies boundary values for hours and concurrent projects', async () => {
    queueSql(
      [
        {
          user_type: 'both',
          status: 'available',
          weekly_hours: 40,
          next_available_date: null,
          timezone: 'UTC',
          max_concurrent_projects: 3,
        },
      ],
      [],
    )

    const response = await patchAvailability(
      patchRequest({
        weeklyWorkingHours: 0,
        maxConcurrentProjects: 20,
        timezone: 'Europe/Berlin',
      }),
    )
    expect(response.status).toBe(200)

    const { availability } = (await response.json()) as {
      availability: Record<string, unknown>
    }
    expect(availability).toEqual({
      status: 'available',
      weeklyHours: 0,
      nextAvailableDate: null,
      timezone: 'Europe/Berlin',
      maxConcurrentProjects: 20,
    })
  })

  it('answers 503 when the write fails', async () => {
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

    const response = await patchAvailability(patchRequest({ status: 'busy' }))
    expect(response.status).toBe(503)
    expect((await response.json()).code).toBe('AVAILABILITY_UPDATE_FAILED')
  })
})

describe('GET /api/freelancers/[id]/availability', () => {
  it.each(['abc', '0', '-3', '1.5', '7abc'])(
    'answers 400 for the invalid id %j',
    async (rawId) => {
      const response = await getAvailability(
        availabilityRequest(rawId),
        routeContext(rawId),
      )
      expect(response.status).toBe(400)
      expect((await response.json()).code).toBe('INVALID_FREELANCER_ID')
      expect(sql).not.toHaveBeenCalled()
    },
  )

  it('answers 404 for unknown or client-only accounts', async () => {
    queueSql([])

    const response = await getAvailability(
      availabilityRequest('7'),
      routeContext('7'),
    )
    expect(response.status).toBe(404)
    expect((await response.json()).code).toBe('FREELANCER_NOT_FOUND')
  })

  it('returns only the approved public availability fields', async () => {
    queueSql([
      {
        user_type: 'freelancer',
        status: 'busy',
        weekly_hours: 32,
        next_available_date: '2026-12-31',
        timezone: 'America/New_York',
        max_concurrent_projects: 4,
      },
    ])

    const response = await getAvailability(
      availabilityRequest('7'),
      routeContext('7'),
    )
    expect(response.status).toBe(200)

    const body = await response.json()
    expect(body).toEqual({
      availability: {
        status: 'busy',
        weeklyHours: 32,
        nextAvailableDate: '2026-12-31',
        timezone: 'America/New_York',
        maxConcurrentProjects: 4,
      },
    })
    expect(JSON.stringify(body)).not.toContain('user_type')
    expect(JSON.stringify(body)).not.toContain('user_id')
  })

  it('applies documented defaults for freelancers without availability data', async () => {
    queueSql([{ user_type: 'freelancer' }])

    const response = await getAvailability(
      availabilityRequest('7'),
      routeContext('7'),
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      availability: {
        status: 'available',
        weeklyHours: 40,
        nextAvailableDate: null,
        timezone: 'UTC',
        maxConcurrentProjects: 3,
      },
    })
  })

  it('is cacheable at the edge', async () => {
    queueSql([{ user_type: 'freelancer' }])

    const response = await getAvailability(
      availabilityRequest('7'),
      routeContext('7'),
    )
    expect(response.headers.get('Cache-Control')).toBe(
      'public, s-maxage=60, stale-while-revalidate=300',
    )
  })
})

describe('availability in discovery listings', () => {
  const baseRow = {
    id: 1,
    wallet_address: 'GABC123',
    username: 'maya_chen',
    email: 'maya@example.com',
    user_type: 'freelancer',
    bio: 'Builds polished dApps',
    skills: ['React', 'Next.js'],
    rating: 4.5,
    total_jobs_completed: 12,
    created_at: new Date('2026-01-01T00:00:00Z'),
    availability: null,
    weekly_hours: null,
    next_available_date: null,
    timezone: null,
    max_concurrent_projects: null,
  }

  it('exposes the status shorthand and the public availability details', () => {
    const listing = mapUserRowToListing({
      ...baseRow,
      availability: 'busy',
      weekly_hours: 32,
      next_available_date: '2026-12-31',
      timezone: 'Europe/Berlin',
      max_concurrent_projects: 4,
    })

    expect(listing.availability).toBe('busy')
    expect(listing.availabilityDetails).toEqual({
      status: 'busy',
      weeklyHours: 32,
      nextAvailableDate: '2026-12-31',
      timezone: 'Europe/Berlin',
      maxConcurrentProjects: 4,
    })
  })

  it('defaults legacy rows without availability data', () => {
    const listing = mapUserRowToListing({ ...baseRow })

    expect(listing.availability).toBe('available')
    expect(listing.availabilityDetails).toEqual({
      status: 'available',
      weeklyHours: 40,
      nextAvailableDate: null,
      timezone: 'UTC',
      maxConcurrentProjects: 3,
    })
  })

  it('parses the availability filter alongside pagination and sorting', () => {
    const params = parseDiscoveryParams(
      new URLSearchParams(
        'availability=busy&sort=rating&order=asc&page=2&limit=10',
      ),
    )
    expect(params).toEqual({
      query: '',
      skills: [],
      minRating: null,
      availability: 'busy',
      sort: 'rating',
      order: 'asc',
      limit: 10,
      page: 2,
    })
  })

  it('rejects unknown availability filter values', () => {
    expect(() =>
      parseDiscoveryParams(new URLSearchParams('availability=offline')),
    ).toThrowError('availability')
  })

  it('passes the availability filter into the query while preserving pagination', async () => {
    // WHERE fragment → ORDER BY fragment → main list → skills query
    queueSql([], [], [
      {
        ...baseRow,
        availability: 'busy',
        weekly_hours: 32,
        next_available_date: '2026-12-31',
        timezone: 'UTC',
        max_concurrent_projects: 4,
        total_count: '5',
      },
    ], [{ skill: 'React' }])

    const payload = await buildListResponse(
      parseDiscoveryParams(
        new URLSearchParams('availability=busy&limit=1&page=1'),
      ),
    )

    expect(payload.freelancers).toHaveLength(1)
    expect(payload.freelancers[0].availabilityDetails.status).toBe('busy')
    expect(payload.pagination).toEqual({
      page: 1,
      pageSize: 1,
      totalItems: 5,
      totalPages: 5,
    })

    // The availability predicate is parameterised into one of the sql calls.
    const calls = (sql as unknown as SqlMock).mock.calls as unknown[][]
    const flattened = JSON.stringify(calls)
    expect(flattened).toContain('busy')
  })
})
