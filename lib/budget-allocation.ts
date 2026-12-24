/**
 * Project budget and milestone allocation math.
 *
 * Amounts are decimal strings and are stored as NUMERIC(18,6), so everything
 * here works on bigint base units (1 token = 1,000,000 units). No value passes
 * through a JavaScript number, which keeps totals, remainders and percentages
 * free of floating-point rounding.
 */

import { toBaseUnits } from '@/lib/disputes/validation'

export const BUDGET_DECIMALS = 6

const ZERO = BigInt(0)
const UNITS_PER_TOKEN = BigInt(1_000_000)
const BPS_SCALE = BigInt(10000)

/** Largest value a NUMERIC(18,6) column can hold, in base units. */
export const MAX_BUDGET_BASE_UNITS = BigInt('999999999999999999')

export type AmountErrorCode = 'required' | 'format' | 'precision' | 'zero' | 'range'

export type AmountParseResult =
  | { ok: true; units: bigint }
  | { ok: false; code: AmountErrorCode; error: string }

const AMOUNT_ERRORS: Record<AmountErrorCode, string> = {
  required: 'Amount is required',
  format: 'Enter a positive number such as 250 or 250.5',
  precision: `Use at most ${BUDGET_DECIMALS} decimal places`,
  zero: 'Amount must be greater than zero',
  range: 'Amount must be below 1,000,000,000,000',
}

function reject(code: AmountErrorCode): AmountParseResult {
  return { ok: false, code, error: AMOUNT_ERRORS[code] }
}

/** Parse a user or API supplied amount into base units, or say why it is invalid. */
export function parseTokenAmount(value: unknown): AmountParseResult {
  if (value === null || value === undefined) return reject('required')
  if (typeof value !== 'string') return reject('format')

  const trimmed = value.trim()
  if (trimmed === '') return reject('required')
  if (/^\d+\.\d+$/.test(trimmed) && trimmed.split('.')[1].length > BUDGET_DECIMALS) {
    return reject('precision')
  }

  let units: bigint
  try {
    units = toBaseUnits(trimmed, 'amount')
  } catch {
    return reject('format')
  }

  if (units === ZERO) return reject('zero')
  if (units > MAX_BUDGET_BASE_UNITS) return reject('range')
  return { ok: true, units }
}

function splitUnits(units: bigint): { sign: string; whole: string; fraction: string } {
  const absolute = units < ZERO ? -units : units
  return {
    sign: units < ZERO ? '-' : '',
    whole: (absolute / UNITS_PER_TOKEN).toString(),
    fraction: (absolute % UNITS_PER_TOKEN)
      .toString()
      .padStart(BUDGET_DECIMALS, '0')
      .replace(/0+$/, ''),
  }
}

/** Canonical decimal string for the API, e.g. `1500` or `0.25`. */
export function toDecimalString(units: bigint): string {
  const { sign, whole, fraction } = splitUnits(units)
  return `${sign}${whole}${fraction ? `.${fraction}` : ''}`
}

/** Display string with thousands separators and at least two decimals. */
export function formatTokenAmount(units: bigint): string {
  const { sign, whole, fraction } = splitUnits(units)
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${sign}${grouped}.${fraction.padEnd(2, '0')}`
}

/** Format basis points (1/100 of a percent) as e.g. `33.33%`. */
export function formatAllocationPercent(bps: bigint): string {
  const whole = bps / BigInt(100)
  const fraction = (bps % BigInt(100)).toString().padStart(2, '0')
  return `${whole}.${fraction}%`
}

export type AllocationStatus = 'empty' | 'invalid' | 'partial' | 'exact' | 'over'

export interface BudgetAllocationInput {
  totalBudget: unknown
  milestones: ReadonlyArray<{ amount: unknown }>
}

export interface MilestoneAllocation {
  /** Parsed amount, or null when the amount is invalid. */
  units: bigint | null
  error: string | null
  code: AmountErrorCode | null
  /** Share of the total budget in basis points, truncated. Null when unknown. */
  percentBps: bigint | null
}

export interface BudgetAllocation {
  /** Parsed total budget, or null when it is missing or invalid. */
  total: bigint | null
  totalError: string | null
  totalCode: AmountErrorCode | null
  milestones: MilestoneAllocation[]
  /** Sum of every valid milestone amount. */
  allocated: bigint
  /** Total minus allocated; negative when over budget, null without a valid total. */
  remaining: bigint | null
  allocatedBps: bigint | null
  status: AllocationStatus
  /** True only for a partial or exact allocation with no invalid amounts. */
  valid: boolean
  errors: string[]
}

function isBlank(value: unknown): boolean {
  return value === null || value === undefined || (typeof value === 'string' && value.trim() === '')
}

/**
 * Derive totals, per-milestone shares and validity from raw input values.
 *
 * Percentages are truncated to two decimals (basis points), so displayed shares
 * can add up to slightly less than 100% but never to more than the real share.
 */
export function calculateBudgetAllocation(input: BudgetAllocationInput): BudgetAllocation {
  const totalResult = parseTokenAmount(input.totalBudget)
  const total = totalResult.ok ? totalResult.units : null
  const parsed = input.milestones.map((milestone) => parseTokenAmount(milestone.amount))

  let allocated = ZERO
  for (const result of parsed) {
    if (result.ok) allocated += result.units
  }

  const share = (units: bigint) => (total === null ? null : (units * BPS_SCALE) / total)
  const milestones: MilestoneAllocation[] = parsed.map((result) =>
    result.ok
      ? { units: result.units, error: null, code: null, percentBps: share(result.units) }
      : { units: null, error: result.error, code: result.code, percentBps: null }
  )
  const remaining = total === null ? null : total - allocated

  const untouched =
    isBlank(input.totalBudget) && input.milestones.every((milestone) => isBlank(milestone.amount))
  const errors: string[] = []
  let status: AllocationStatus

  if (untouched || input.milestones.length === 0) {
    status = 'empty'
    if (!totalResult.ok && !isBlank(input.totalBudget)) {
      errors.push(`Total budget: ${totalResult.error}`)
    }
    if (input.milestones.length === 0) errors.push('Add at least one milestone')
  } else {
    if (!totalResult.ok) errors.push(`Total budget: ${totalResult.error}`)
    parsed.forEach((result, index) => {
      if (!result.ok) errors.push(`Milestone ${index + 1}: ${result.error}`)
    })

    // Valid amounts alone can already exceed the budget, so report that even
    // while other rows are still blank or invalid.
    if (remaining !== null && remaining < ZERO) {
      status = 'over'
      errors.push(`Milestones exceed the total budget by ${formatTokenAmount(-remaining)}`)
    } else if (errors.length > 0 || remaining === null) {
      status = 'invalid'
    } else {
      status = remaining === ZERO ? 'exact' : 'partial'
    }
  }

  return {
    total,
    totalError: totalResult.ok ? null : totalResult.error,
    totalCode: totalResult.ok ? null : totalResult.code,
    milestones,
    allocated,
    remaining,
    allocatedBps: share(allocated),
    status,
    valid: status === 'partial' || status === 'exact',
    errors,
  }
}
