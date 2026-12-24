import type { ReactNode } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}))

vi.mock('sonner', () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError },
}))

// Radix Select, Popover and the day picker are replaced with native controls so
// the tests can drive the form without portals or pointer-capture APIs.
vi.mock('@/components/ui/select', () => ({
  Select: ({
    value,
    onValueChange,
    children,
  }: {
    value: string
    onValueChange: (value: string) => void
    children: ReactNode
  }) => (
    <select value={value} onChange={(event) => onValueChange(event.target.value)}>
      <option value="">Select</option>
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: ReactNode }) => (
    <option value={value}>{children}</option>
  ),
}))

vi.mock('@/components/ui/popover', () => ({
  Popover: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  PopoverTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
  PopoverContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}))

vi.mock('@/components/ui/calendar', () => ({
  Calendar: ({ onSelect }: { onSelect: (date: Date) => void }) => (
    <button type="button" onClick={() => onSelect(new Date(Date.now() + 7 * 24 * 60 * 60 * 1000))}>
      Choose date
    </button>
  ),
}))

import { CreateProjectDialog } from '@/components/dashboard/create-project-dialog'

const type = (element: HTMLElement, value: string) =>
  fireEvent.change(element, { target: { value } })

const clickNext = () => fireEvent.click(screen.getByRole('button', { name: /Next/ }))
const totalBudget = () => screen.getByLabelText('Total Budget')
const amounts = () => screen.getAllByLabelText('Amount')
const titles = () => screen.getAllByLabelText('Title') as HTMLInputElement[]
const summary = (name = 'Allocation summary') => within(screen.getByRole('region', { name }))

/** Complete step 1 and land on the milestones step. */
async function openCalculator() {
  render(<CreateProjectDialog open onOpenChange={() => {}} />)
  type(screen.getByLabelText('Project Title'), 'Website Redesign')
  type(screen.getByLabelText('Description'), 'Redesign the marketing site end to end.')
  type(screen.getByRole('combobox'), 'Web Development')
  fireEvent.click(screen.getByRole('button', { name: 'Choose date' }))
  clickNext()
  await screen.findByLabelText('Total Budget')
}

/** Fill every field of a milestone row so only the allocation can block progress. */
function fillMilestone(index: number, title: string, amount: string) {
  type(titles()[index], title)
  type(amounts()[index], amount)
  fireEvent.click(screen.getAllByRole('button', { name: 'Choose date' })[index])
}

const addMilestone = () => fireEvent.click(screen.getByRole('button', { name: /Add Milestone/ }))

describe('CreateProjectDialog budget calculator', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('starts with an empty-state hint', async () => {
    await openCalculator()

    expect(
      summary().getByText(/Enter a total budget and an amount for each milestone/)
    ).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('updates totals and percentages as soon as values change', async () => {
    await openCalculator()
    addMilestone()

    type(totalBudget(), '1500')
    type(amounts()[0], '500')

    expect(summary().getByText('1,500.00 USDC')).toBeInTheDocument()
    expect(summary().getByText('500.00 USDC')).toBeInTheDocument()
    expect(summary().getByText('1,000.00 USDC')).toBeInTheDocument()
    expect(screen.getByText('33.33% of total budget')).toBeInTheDocument()

    type(amounts()[1], '1000')

    expect(screen.getByText('66.66% of total budget')).toBeInTheDocument()
    expect(summary().getByText('The full budget is allocated.')).toBeInTheDocument()

    type(amounts()[1], '250')

    expect(screen.getByText('16.66% of total budget')).toBeInTheDocument()
    expect(summary().getByText('750.00 USDC is not allocated to any milestone yet.')).toBeInTheDocument()
  })

  it('adds decimal amounts without floating-point error', async () => {
    await openCalculator()
    addMilestone()

    type(totalBudget(), '0.3')
    type(amounts()[0], '0.1')
    type(amounts()[1], '0.2')

    expect(summary().getByText('The full budget is allocated.')).toBeInTheDocument()
    expect(summary().getByText('0.00 USDC')).toBeInTheDocument()
  })

  it('blocks the next step while milestones exceed the total budget', async () => {
    await openCalculator()
    addMilestone()
    type(totalBudget(), '1000')
    fillMilestone(0, 'Design', '600')
    fillMilestone(1, 'Build', '500')

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Milestones exceed the total budget by 100.00 USDC.'
    )

    clickNext()
    await waitFor(() => expect(screen.getByText('Step 2 of 4')).toBeInTheDocument())
    expect(totalBudget()).toBeInTheDocument()

    addMilestone()
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Milestones exceed the total budget by 100.00 USDC.'
    )
    fireEvent.click(screen.getByRole('button', { name: 'Remove milestone 3' }))

    type(amounts()[1], '400')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()

    clickNext()
    expect(await screen.findByText('Step 3 of 4')).toBeInTheDocument()
  })

  it.each([
    ['-5', 'Enter a positive number such as 250 or 250.5'],
    ['abc', 'Enter a positive number such as 250 or 250.5'],
    ['0', 'Amount must be greater than zero'],
    ['1.1234567', 'Use at most 6 decimal places'],
  ])('rejects %s as a milestone amount and as a total budget', async (value, message) => {
    await openCalculator()
    type(totalBudget(), '1000')
    fillMilestone(0, 'Design', value)

    expect(screen.getByRole('alert')).toHaveTextContent(`Milestone 1: ${message}`)
    clickNext()
    await waitFor(() => expect(amounts()[0]).toHaveAttribute('aria-invalid', 'true'))
    expect(screen.getByText('Step 2 of 4')).toBeInTheDocument()

    type(amounts()[0], '400')
    type(totalBudget(), value)

    expect(screen.getByRole('alert')).toHaveTextContent(`Total budget: ${message}`)
    clickNext()
    await waitFor(() => expect(totalBudget()).toHaveAttribute('aria-invalid', 'true'))
    expect(screen.getByText('Step 2 of 4')).toBeInTheDocument()
  })

  it('clears a field error as soon as the value is corrected', async () => {
    await openCalculator()
    fillMilestone(0, 'Design', '100')

    clickNext()
    await waitFor(() => expect(totalBudget()).toHaveAttribute('aria-invalid', 'true'))

    type(totalBudget(), '100')

    await waitFor(() => expect(totalBudget()).toHaveAttribute('aria-invalid', 'false'))
    expect(screen.queryByText('Amount is required')).not.toBeInTheDocument()
  })

  it('recalculates when a milestone is removed and shows an empty state with none left', async () => {
    await openCalculator()
    addMilestone()
    type(totalBudget(), '1000')
    fillMilestone(0, 'Design', '400')
    fillMilestone(1, 'Build', '700')
    expect(screen.getByRole('alert')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Remove milestone 2' }))

    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(amounts()).toHaveLength(1)
    expect(screen.getByText('40.00% of total budget')).toBeInTheDocument()
    expect(summary().getByText('600.00 USDC is not allocated to any milestone yet.')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Remove milestone 1' }))

    expect(screen.getByText(/No milestones yet/)).toBeInTheDocument()
    clickNext()
    expect(await screen.findByText('Add at least one milestone')).toBeInTheDocument()
    expect(screen.getByText('Step 2 of 4')).toBeInTheDocument()
  })

  it('revalidates every milestone when the total budget changes', async () => {
    await openCalculator()
    addMilestone()
    type(totalBudget(), '1000')
    fillMilestone(0, 'Design', '400')
    fillMilestone(1, 'Build', '600')
    expect(summary().getByText('The full budget is allocated.')).toBeInTheDocument()

    type(totalBudget(), '900')

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Milestones exceed the total budget by 100.00 USDC.'
    )
    expect(screen.getByText('44.44% of total budget')).toBeInTheDocument()
    expect(screen.getByText('66.66% of total budget')).toBeInTheDocument()

    type(totalBudget(), '2000')

    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByText('20.00% of total budget')).toBeInTheDocument()
    expect(screen.getByText('30.00% of total budget')).toBeInTheDocument()
    expect(summary().getByText('1,000.00 USDC is not allocated to any milestone yet.')).toBeInTheDocument()
  })

  it('reorders milestones with the move buttons', async () => {
    await openCalculator()
    addMilestone()
    type(totalBudget(), '1000')
    fillMilestone(0, 'Design', '400')
    fillMilestone(1, 'Build', '600')

    const firstUp = screen.getByRole('button', { name: 'Move milestone 1 up' })
    expect(firstUp).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByRole('button', { name: 'Move milestone 2 down' })).toHaveAttribute(
      'aria-disabled',
      'true'
    )

    fireEvent.click(firstUp)
    expect(titles().map((input) => input.value)).toEqual(['Design', 'Build'])

    fireEvent.click(screen.getByRole('button', { name: 'Move milestone 2 up' }))

    expect(screen.getByRole('button', { name: 'Move milestone 1 up' })).toHaveFocus()
    expect(titles().map((input) => input.value)).toEqual(['Build', 'Design'])
    expect(amounts().map((input) => (input as HTMLInputElement).value)).toEqual(['600', '400'])
    expect(screen.getByText('"Build" moved to position 1 of 2.')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Move milestone 1 down' }))

    expect(screen.getByRole('button', { name: 'Move milestone 2 down' })).toHaveFocus()
    expect(titles().map((input) => input.value)).toEqual(['Design', 'Build'])
    expect(screen.getByText('"Build" moved to position 2 of 2.')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Move milestone 2 up' }))
    expect(titles().map((input) => input.value)).toEqual(['Build', 'Design'])
    expect(summary().getByText('The full budget is allocated.')).toBeInTheDocument()
    expect(screen.getByRole('progressbar', { name: 'Budget allocated' })).toHaveAttribute(
      'aria-valuetext',
      '100.00%'
    )
  })

  it('resets the budget and amounts but keeps the milestone rows', async () => {
    await openCalculator()
    type(totalBudget(), '1000')
    fillMilestone(0, 'Design', '-1')
    expect(screen.getByRole('alert')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /Reset amounts/ }))

    expect(totalBudget()).toHaveValue('')
    expect(amounts()[0]).toHaveValue('')
    expect(titles()[0]).toHaveValue('Design')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(
      summary().getByText(/Enter a total budget and an amount for each milestone/)
    ).toBeInTheDocument()
  })

  it('shows the final summary and submits each milestone once with exact amounts', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ title: 'Website Redesign', milestonesCreated: 2 }),
    })
    vi.stubGlobal('fetch', fetchMock)

    await openCalculator()
    addMilestone()
    type(totalBudget(), '1000')
    type(screen.getByRole('combobox'), 'XLM')
    fillMilestone(0, 'Design', '250.50')
    fillMilestone(1, 'Build', '0.000001')

    clickNext()
    await screen.findByText('Step 3 of 4')

    const finalSummary = summary('Final allocation summary')
    expect(finalSummary.getByText('1,000.00 XLM')).toBeInTheDocument()
    expect(finalSummary.getByText('250.500001 XLM')).toBeInTheDocument()
    expect(finalSummary.getByText('749.499999 XLM')).toBeInTheDocument()
    const rows = finalSummary.getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    expect(rows[0]).toHaveTextContent('1. Design')
    expect(rows[0]).toHaveTextContent('250.50 XLM (25.05%)')
    expect(rows[1]).toHaveTextContent('2. Build')
    expect(rows[1]).toHaveTextContent('0.000001 XLM (0.00%)')

    clickNext()
    await screen.findByText('Step 4 of 4')
    fireEvent.click(screen.getByRole('button', { name: /Deploy Project/ }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    const [url, init] = fetchMock.mock.calls[0]
    const payload = JSON.parse(init.body)
    expect(url).toBe('/api/projects/create')
    expect(payload.totalAmount).toBe('1000')
    expect(payload.currency).toBe('XLM')
    expect(payload.milestones.map((m: { title: string; amount: string }) => [m.title, m.amount])).toEqual([
      ['Design', '250.5'],
      ['Build', '0.000001'],
    ])
    await waitFor(() => expect(mocks.toastSuccess).toHaveBeenCalled())
  })
})
