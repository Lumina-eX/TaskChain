import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/db', () => ({
  sql: vi.fn(),
}))

vi.mock('@/lib/auth/rbacMiddleware', () => ({
  withRbac:
    (_permission: string, handler: (request: NextRequest, auth: { userId: string }) => unknown) =>
    (request: NextRequest) =>
      handler(request, { userId: 'client-1' }),
}))

import { POST } from '@/app/api/projects/create/route'
import { sql } from '@/lib/db'

type SqlMock = ReturnType<typeof vi.fn>

const body = (totalAmount: string, amounts: string[]) => ({
  title: 'Website Redesign',
  description: 'Redesign the marketing site end to end.',
  category: 'Web Development',
  deadline: '2030-01-01T00:00:00.000Z',
  totalAmount,
  currency: 'USDC',
  milestones: amounts.map((amount, index) => ({
    title: `Milestone ${index + 1}`,
    amount,
    dueDate: '2029-12-01T00:00:00.000Z',
  })),
})

const post = (payload: unknown) =>
  POST(
    new NextRequest('http://localhost/api/projects/create', {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  )

describe('POST /api/projects/create budget allocation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ;(sql as unknown as SqlMock).mockResolvedValue([{ id: 'project-1' }])
  })

  it('stores a project whose milestones fit the total budget', async () => {
    const response = await post(body('1000', ['250.5', '0.000001']))

    expect(response.status).toBe(201)
    expect(await response.json()).toMatchObject({ projectId: 'project-1', milestonesCreated: 2 })
    // One project insert plus one insert per milestone.
    expect(sql).toHaveBeenCalledTimes(3)
  })

  it('rejects milestones that exceed the total budget', async () => {
    const response = await post(body('1000', ['600', '400.000001']))

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({
      error: 'Invalid budget allocation',
      details: ['Milestones exceed the total budget by 0.000001'],
    })
    expect(sql).not.toHaveBeenCalled()
  })

  it.each([
    ['1000', ['0'], 'Milestone 1: Amount must be greater than zero'],
    ['1000', ['1.1234567'], 'Milestone 1: Use at most 6 decimal places'],
    ['0', ['100'], 'Total budget: Amount must be greater than zero'],
    ['10.1234567', ['1'], 'Total budget: Use at most 6 decimal places'],
  ])('rejects total %s with milestones %j', async (totalAmount, amounts, message) => {
    const response = await post(body(totalAmount, amounts))

    expect(response.status).toBe(400)
    expect((await response.json()).details).toContain(message)
    expect(sql).not.toHaveBeenCalled()
  })
})
