import { describe, expect, it } from 'vitest'
import {
  calculateBudgetAllocation,
  formatAllocationPercent,
  formatTokenAmount,
  parseTokenAmount,
  toDecimalString,
} from '@/lib/budget-allocation'

const units = (value: string) => {
  const parsed = parseTokenAmount(value)
  if (!parsed.ok) throw new Error(`expected ${value} to parse`)
  return parsed.units
}

const allocate = (totalBudget: unknown, amounts: unknown[]) =>
  calculateBudgetAllocation({
    totalBudget,
    milestones: amounts.map((amount) => ({ amount })),
  })

describe('parseTokenAmount', () => {
  it('converts decimal strings to exact base units', () => {
    expect(units('1500')).toBe(BigInt('1500000000'))
    expect(units('0.1')).toBe(BigInt(100000))
    expect(units('0.000001')).toBe(BigInt(1))
    expect(units(' 250.50 ')).toBe(BigInt('250500000'))
    expect(units('007')).toBe(BigInt('7000000'))
  })

  it('rejects blank and missing values as required', () => {
    for (const value of ['', '   ', null, undefined]) {
      expect(parseTokenAmount(value)).toMatchObject({ ok: false, code: 'required' })
    }
  })

  it('rejects negative and nonnumeric values', () => {
    for (const value of ['-5', '+5', 'abc', '1e3', '1,000', '.5', '5.', '1.2.3', '0x10', 'NaN', 'Infinity', 12, {}]) {
      expect(parseTokenAmount(value)).toMatchObject({ ok: false, code: 'format' })
    }
  })

  it('rejects more than six decimal places', () => {
    expect(parseTokenAmount('1.0000001')).toMatchObject({ ok: false, code: 'precision' })
    expect(parseTokenAmount('0.1234567')).toMatchObject({ ok: false, code: 'precision' })
    expect(parseTokenAmount('1.123456')).toMatchObject({ ok: true })
  })

  it('rejects zero in every spelling', () => {
    for (const value of ['0', '0.0', '000', '0.000000']) {
      expect(parseTokenAmount(value)).toMatchObject({ ok: false, code: 'zero' })
    }
  })

  it('rejects amounts that do not fit NUMERIC(18,6)', () => {
    expect(parseTokenAmount('999999999999.999999')).toMatchObject({ ok: true })
    expect(parseTokenAmount('1000000000000')).toMatchObject({ ok: false, code: 'range' })
    expect(parseTokenAmount('9'.repeat(40))).toMatchObject({ ok: false, code: 'range' })
  })
})

describe('amount formatting', () => {
  it('prints canonical decimal strings without trailing zeros', () => {
    expect(toDecimalString(units('1500.00'))).toBe('1500')
    expect(toDecimalString(units('0.100000'))).toBe('0.1')
    expect(toDecimalString(units('999999999999.999999'))).toBe('999999999999.999999')
    expect(toDecimalString(BigInt(0))).toBe('0')
  })

  it('formats display amounts with grouping and at least two decimals', () => {
    expect(formatTokenAmount(units('1500'))).toBe('1,500.00')
    expect(formatTokenAmount(units('0.000001'))).toBe('0.000001')
    expect(formatTokenAmount(units('1234567.5'))).toBe('1,234,567.50')
    expect(formatTokenAmount(units('999999999999.999999'))).toBe('999,999,999,999.999999')
    expect(formatTokenAmount(BigInt(0))).toBe('0.00')
    expect(formatTokenAmount(BigInt(-2500000))).toBe('-2.50')
  })

  it('formats basis points as a percentage', () => {
    expect(formatAllocationPercent(BigInt(10000))).toBe('100.00%')
    expect(formatAllocationPercent(BigInt(3333))).toBe('33.33%')
    expect(formatAllocationPercent(BigInt(5))).toBe('0.05%')
    expect(formatAllocationPercent(BigInt(0))).toBe('0.00%')
  })
})

describe('calculateBudgetAllocation', () => {
  it('reports an exact allocation', () => {
    const result = allocate('1500', ['500', '1000'])

    expect(result.status).toBe('exact')
    expect(result.valid).toBe(true)
    expect(result.errors).toEqual([])
    expect(result.total).toBe(units('1500'))
    expect(result.allocated).toBe(units('1500'))
    expect(result.remaining).toBe(BigInt(0))
    expect(result.allocatedBps).toBe(BigInt(10000))
    expect(result.milestones.map((m) => m.percentBps)).toEqual([BigInt(3333), BigInt(6666)])
  })

  it('reports a partial allocation with the unallocated remainder', () => {
    const result = allocate('1000', ['250', '100.5'])

    expect(result.status).toBe('partial')
    expect(result.valid).toBe(true)
    expect(result.allocated).toBe(units('350.5'))
    expect(result.remaining).toBe(units('649.5'))
    expect(result.allocatedBps).toBe(BigInt(3505))
  })

  it('rejects an allocation above the total budget', () => {
    const result = allocate('1000', ['600', '400.000001'])

    expect(result.status).toBe('over')
    expect(result.valid).toBe(false)
    expect(result.remaining).toBe(BigInt(-1))
    expect(result.errors).toEqual(['Milestones exceed the total budget by 0.000001'])
  })

  it('still reports over-allocation while another amount is blank or invalid', () => {
    const result = allocate('100', ['120', ''])

    expect(result.status).toBe('over')
    expect(result.valid).toBe(false)
    expect(result.remaining).toBe(units('20') * BigInt(-1))
    expect(result.errors).toEqual([
      'Milestone 2: Amount is required',
      'Milestones exceed the total budget by 20.00',
    ])
  })

  it('adds decimals without floating-point drift', () => {
    expect(0.1 + 0.2).not.toBe(0.3)

    const exact = allocate('0.3', ['0.1', '0.2'])
    expect(exact.status).toBe('exact')
    expect(exact.remaining).toBe(BigInt(0))

    const thirds = allocate('1', ['0.333333', '0.333333', '0.333334'])
    expect(thirds.status).toBe('exact')
    expect(thirds.allocated).toBe(units('1'))

    const tenths = allocate('1', Array(10).fill('0.1'))
    expect(tenths.status).toBe('exact')
  })

  it('keeps large amounts exact beyond Number.MAX_SAFE_INTEGER', () => {
    const result = allocate('999999999999.999999', ['999999999999.999998', '0.000001'])

    expect(result.status).toBe('exact')
    expect(result.allocated).toBe(BigInt('999999999999999999'))

    const over = allocate('999999999999.999999', ['999999999999.999999', '0.000001'])
    expect(over.status).toBe('over')
    expect(over.remaining).toBe(BigInt(-1))
  })

  it('truncates percentages so shares never overstate the budget', () => {
    const result = allocate('3', ['1', '1', '1'])

    expect(result.milestones.map((m) => m.percentBps)).toEqual([
      BigInt(3333),
      BigInt(3333),
      BigInt(3333),
    ])
    expect(result.allocatedBps).toBe(BigInt(10000))
  })

  it('handles a single milestone and no milestones', () => {
    const single = allocate('500', ['500'])
    expect(single.status).toBe('exact')
    expect(single.milestones[0].percentBps).toBe(BigInt(10000))

    const none = allocate('500', [])
    expect(none.status).toBe('empty')
    expect(none.valid).toBe(false)
    expect(none.allocated).toBe(BigInt(0))
    expect(none.remaining).toBe(units('500'))
    expect(none.errors).toEqual(['Add at least one milestone'])
  })

  it('treats an untouched form as empty rather than invalid', () => {
    const result = allocate('', [''])

    expect(result.status).toBe('empty')
    expect(result.valid).toBe(false)
    expect(result.total).toBeNull()
    expect(result.remaining).toBeNull()
  })

  it('flags invalid milestone amounts and leaves them out of the totals', () => {
    const result = allocate('1000', ['400', '-5', '0', 'abc', '1.1234567', ''])

    expect(result.status).toBe('invalid')
    expect(result.valid).toBe(false)
    expect(result.allocated).toBe(units('400'))
    expect(result.remaining).toBe(units('600'))
    expect(result.milestones.map((m) => m.error !== null)).toEqual([
      false,
      true,
      true,
      true,
      true,
      true,
    ])
    expect(result.milestones[1].percentBps).toBeNull()
    expect(result.errors).toEqual([
      'Milestone 2: Enter a positive number such as 250 or 250.5',
      'Milestone 3: Amount must be greater than zero',
      'Milestone 4: Enter a positive number such as 250 or 250.5',
      'Milestone 5: Use at most 6 decimal places',
      'Milestone 6: Amount is required',
    ])
  })

  it('flags an invalid total budget and withholds percentages', () => {
    for (const total of ['0', '-100', 'abc', '10.1234567', '']) {
      const result = allocate(total, ['100'])

      expect(result.status).toBe('invalid')
      expect(result.valid).toBe(false)
      expect(result.total).toBeNull()
      expect(result.totalError).not.toBeNull()
      expect(result.remaining).toBeNull()
      expect(result.allocatedBps).toBeNull()
      expect(result.milestones[0].percentBps).toBeNull()
      expect(result.allocated).toBe(units('100'))
    }
  })

  it('recalculates when a milestone is edited or removed', () => {
    const before = allocate('1000', ['400', '700'])
    expect(before.status).toBe('over')

    const edited = allocate('1000', ['400', '600'])
    expect(edited.status).toBe('exact')
    expect(edited.milestones[1].percentBps).toBe(BigInt(6000))

    const removed = allocate('1000', ['400'])
    expect(removed.status).toBe('partial')
    expect(removed.remaining).toBe(units('600'))
    expect(removed.milestones[0].percentBps).toBe(BigInt(4000))
  })

  it('revalidates every milestone when the total budget changes', () => {
    const amounts = ['400', '600']

    expect(allocate('1000', amounts).status).toBe('exact')

    const lowered = allocate('900', amounts)
    expect(lowered.status).toBe('over')
    expect(lowered.remaining).toBe(units('100') * BigInt(-1))
    expect(lowered.milestones.map((m) => m.percentBps)).toEqual([BigInt(4444), BigInt(6666)])

    const raised = allocate('2000', amounts)
    expect(raised.status).toBe('partial')
    expect(raised.remaining).toBe(units('1000'))
    expect(raised.milestones.map((m) => m.percentBps)).toEqual([BigInt(2000), BigInt(3000)])
  })
})
