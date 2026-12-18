'use client'

import { AlertCircle, CheckCircle2, Info } from 'lucide-react'

import { Progress } from '@/components/ui/progress'
import {
  formatAllocationPercent,
  formatTokenAmount,
  type BudgetAllocation,
} from '@/lib/budget-allocation'
import { cn } from '@/lib/utils'

interface BudgetAllocationSummaryProps {
  allocation: BudgetAllocation
  currency: string
  /** Milestone titles in row order. Enables the per-milestone list when set. */
  milestoneTitles?: string[]
  title?: string
  className?: string
}

const PLACEHOLDER = '—'

/** Amount errors worth interrupting for: typed values, not fields still left blank. */
function typedErrors(allocation: BudgetAllocation): string[] {
  const errors: string[] = []
  if (allocation.totalError && allocation.totalCode !== 'required') {
    errors.push(`Total budget: ${allocation.totalError}`)
  }
  allocation.milestones.forEach((milestone, index) => {
    if (milestone.error && milestone.code !== 'required') {
      errors.push(`Milestone ${index + 1}: ${milestone.error}`)
    }
  })
  return errors
}

export function BudgetAllocationSummary({
  allocation,
  currency,
  milestoneTitles,
  title = 'Allocation summary',
  className,
}: BudgetAllocationSummaryProps) {
  const { total, allocated, remaining, allocatedBps, status } = allocation
  const withCurrency = (units: bigint) => `${formatTokenAmount(units)} ${currency}`
  const isOver = remaining !== null && remaining < BigInt(0)
  const progress =
    allocatedBps === null ? 0 : Number(allocatedBps > BigInt(10000) ? BigInt(10000) : allocatedBps) / 100
  const amountErrors = typedErrors(allocation)

  return (
    <section
      aria-label={title}
      className={cn('rounded-lg border border-border/40 bg-muted/10 p-4 space-y-3', className)}
    >
      <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {title}
      </h3>

      <dl className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <div className="rounded-lg border border-border/40 bg-muted/30 p-3">
          <dt className="text-xs text-muted-foreground">Total budget</dt>
          <dd className="text-sm font-semibold break-words">
            {total === null ? PLACEHOLDER : withCurrency(total)}
          </dd>
        </div>
        <div className="rounded-lg border border-border/40 bg-muted/30 p-3">
          <dt className="text-xs text-muted-foreground">Allocated</dt>
          <dd className="text-sm font-semibold break-words">
            {withCurrency(allocated)}{' '}
            {allocatedBps !== null && (
              <span className="text-xs font-normal text-muted-foreground">
                ({formatAllocationPercent(allocatedBps)})
              </span>
            )}
          </dd>
        </div>
        <div className="rounded-lg border border-border/40 bg-muted/30 p-3">
          <dt className="text-xs text-muted-foreground">{isOver ? 'Over budget' : 'Remaining'}</dt>
          <dd className={cn('text-sm font-semibold break-words', isOver && 'text-destructive')}>
            {remaining === null ? PLACEHOLDER : withCurrency(isOver ? -remaining : remaining)}
          </dd>
        </div>
      </dl>

      <Progress
        value={progress}
        aria-label="Budget allocated"
        aria-valuenow={Math.floor(progress)}
        aria-valuetext={allocatedBps === null ? undefined : formatAllocationPercent(allocatedBps)}
      />

      {milestoneTitles &&
        (allocation.milestones.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border/50 p-4 text-center text-sm text-muted-foreground">
            No milestones to summarize yet.
          </p>
        ) : (
          <ul className="space-y-1" aria-label="Milestone allocations">
            {allocation.milestones.map((milestone, index) => (
              <li
                key={index}
                className="flex flex-wrap items-start justify-between gap-x-3 text-sm py-1"
              >
                <span className="min-w-0 truncate text-muted-foreground">
                  {index + 1}. {milestoneTitles[index]?.trim() || 'Untitled milestone'}
                </span>
                <span className="ml-auto min-w-0 break-words text-right font-semibold">
                  {milestone.units === null ? PLACEHOLDER : withCurrency(milestone.units)}{' '}
                  {milestone.percentBps !== null && (
                    <span className="text-xs font-normal text-muted-foreground">
                      ({formatAllocationPercent(milestone.percentBps)})
                    </span>
                  )}
                </span>
              </li>
            ))}
          </ul>
        ))}

      {status === 'over' || amountErrors.length > 0 ? (
        <div
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 space-y-1"
        >
          <p className="flex items-center gap-2 text-sm font-medium text-destructive">
            <AlertCircle className="h-4 w-4 shrink-0" />
            {status === 'over' && remaining !== null
              ? `Milestones exceed the total budget by ${withCurrency(-remaining)}.`
              : 'Some amounts need attention'}
          </p>
          {amountErrors.length > 0 && (
            <ul className="list-disc pl-6 text-xs text-destructive space-y-0.5">
              {amountErrors.map((error) => (
                <li key={error}>{error}</li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <p role="status" className="flex items-start gap-2 text-sm text-muted-foreground">
          {status === 'exact' ? (
            <>
              <CheckCircle2 className="h-4 w-4 mt-0.5 shrink-0 text-primary" />
              The full budget is allocated.
            </>
          ) : status === 'partial' && remaining !== null ? (
            <>
              <Info className="h-4 w-4 mt-0.5 shrink-0" />
              {withCurrency(remaining)} is not allocated to any milestone yet.
            </>
          ) : (
            <>
              <Info className="h-4 w-4 mt-0.5 shrink-0" />
              Enter a total budget and an amount for each milestone to see the allocation.
            </>
          )}
        </p>
      )}
    </section>
  )
}
