import { describe, expect, it } from 'vitest'
import { compareEscrowSnapshot, createFindingFingerprint } from '@/lib/escrow-integrity'
import type { OnChainEscrow } from '@/lib/escrow-integrity'

const contract = {
  id: 'contract-1',
  escrow_address: 'CESCROW',
  currency: 'USDC',
  total_amount: '100',
  escrow_status: 'funded',
}

const chain: OnChainEscrow = {
  token: 'CTOKEN',
  allocated_amount: 100n,
  released_amount: 20n,
  refunded_amount: 0n,
  remaining_balance: 80n,
  funded: true,
  status: 1,
  milestones: [{
    id: 0,
    allocated_amount: 100n,
    released_amount: 20n,
    refunded_amount: 0n,
    remaining_amount: 80n,
    status: 5,
  }],
  ledgerSequence: 10,
  observedAt: '2026-12-18T13:00:00.000Z',
}

const milestones = [{ id: 'milestone-1', sort_order: 0, amount: '100', status: 'paid' }]
const ledger = {
  deposits: '100',
  releases: '20',
  refunds: '0',
  duplicate_count: 0,
  duplicate_refs: [],
  transactions: [],
}

describe('compareEscrowSnapshot', () => {
  it('returns no findings when ledger and chain snapshots agree', () => {
    expect(compareEscrowSnapshot({ contract, milestones, ledger, chain })).toEqual([])
  })

  it('distinguishes a ledger that is missing a confirmed on-chain movement', () => {
    const findings = compareEscrowSnapshot({
      contract,
      milestones,
      ledger: { ...ledger, releases: '0' },
      chain,
    })
    const missing = findings.find((finding) => finding.reasonCode === 'missing_application_transaction')
    expect(missing?.severity).toBe('high')
    expect(findings).not.toContainEqual(expect.objectContaining({ reasonCode: 'balance_mismatch' }))
  })

  it('classifies a deposit amount disagreement as a critical balance mismatch', () => {
    const findings = compareEscrowSnapshot({
      contract,
      milestones,
      ledger: { ...ledger, deposits: '99' },
      chain,
    })
    const mismatch = findings.find((finding) => finding.reasonCode === 'balance_mismatch')
    expect(mismatch?.severity).toBe('critical')
    expect(findings.map((finding) => finding.reasonCode)).not.toContain('missing_application_transaction')
  })

  it('detects an amount mismatch and an on-chain milestone missing from the application', () => {
    const findings = compareEscrowSnapshot({
      contract,
      milestones: [],
      ledger: { ...ledger, deposits: '99' },
      chain: {
        ...chain,
        milestones: [...chain.milestones, {
          id: 1,
          allocated_amount: 1n,
          released_amount: 0n,
          refunded_amount: 0n,
          remaining_amount: 1n,
          status: 0,
        }],
      },
    })
    expect(findings.map((finding) => finding.reasonCode)).toEqual(expect.arrayContaining([
      'balance_mismatch',
      'unexpected_state_transition',
    ]))
  })

  it('detects duplicates, unexpected state, and a configured asset mismatch', () => {
    const findings = compareEscrowSnapshot({
      contract,
      milestones: [{ ...milestones[0], status: 'approved' }],
      ledger: { ...ledger, duplicate_count: 1 },
      chain,
      configuredToken: 'COTHER',
    })
    expect(findings.map((finding) => finding.reasonCode)).toEqual(expect.arrayContaining([
      'duplicate_application_entry',
      'unexpected_state_transition',
      'asset_mismatch',
    ]))
  })

  it('uses the same finding fingerprint for the same snapshot at different observation times', () => {
    const first = compareEscrowSnapshot({ contract, milestones, ledger, chain })[0]
    const later = compareEscrowSnapshot({
      contract,
      milestones,
      ledger: { ...ledger, releases: '0' },
      chain,
      observedAt: '2026-12-18T14:00:00.000Z',
    })[0]
    expect(first).toBeUndefined()
    expect(later).toBeDefined()
    const baseMismatch = compareEscrowSnapshot({
      contract,
      milestones,
      ledger: { ...ledger, releases: '0' },
      chain,
      observedAt: '2026-12-18T13:00:00.000Z',
    })[0]
    if (!later || !baseMismatch) throw new Error('Expected mismatch finding')
    expect(createFindingFingerprint(later, chain)).toBe(createFindingFingerprint(baseMismatch, chain))
  })
})
