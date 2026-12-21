import { createHash } from 'node:crypto'
import {
  Account,
  BASE_FEE,
  Contract,
  Networks,
  rpc,
  scValToNative,
  TransactionBuilder,
  xdr,
  type Transaction,
} from '@stellar/stellar-sdk'
import { sql } from '@/lib/db'

const DEFAULT_RPC_URL = 'https://soroban-testnet.stellar.org'
const DEFAULT_BATCH_SIZE = 25
const MAX_BATCH_SIZE = 100
const RPC_ATTEMPTS = 3
const RETRY_DELAY_MS = 500
const ACTIVE_RUN_CONSTRAINT = 'idx_escrow_integrity_single_active_run'

export type IntegrityReasonCode =
  | 'balance_mismatch'
  | 'missing_application_transaction'
  | 'duplicate_application_entry'
  | 'unexpected_state_transition'
  | 'asset_mismatch'

export interface IntegrityFinding {
  contractId: string
  escrowAddress: string
  reasonCode: IntegrityReasonCode
  severity: 'medium' | 'high' | 'critical'
  description: string
  applicationData: Record<string, unknown>
  blockchainData: Record<string, unknown>
}

interface ContractSnapshot {
  id: string
  escrow_address: string
  currency: string
  total_amount: string
  escrow_status: string
  client_wallet_address: string | null
  updated_at: string
}

interface MilestoneSnapshot {
  id: string
  sort_order: number
  amount: string
  status: string
}

interface LedgerSnapshot {
  deposits: string
  releases: string
  refunds: string
  duplicate_count: number
  duplicate_refs: string[]
  transactions: Array<{ transaction_hash: string | null; transaction_type: string; amount: string }>
}

export interface OnChainMilestone {
  id: number
  allocated_amount: bigint
  released_amount: bigint
  refunded_amount: bigint
  remaining_amount: bigint
  status: number
}

export interface OnChainEscrow {
  token: string
  allocated_amount: bigint
  released_amount: bigint
  refunded_amount: bigint
  remaining_balance: bigint
  funded: boolean
  status: number
  milestones: OnChainMilestone[]
  ledgerSequence: number
  observedAt: string
}

export interface EscrowStateReader {
  read(address: string, sourceWallet: string): Promise<OnChainEscrow>
}

interface ReconcileOptions {
  limit?: number
  offset?: number
  initiatedBy?: string
  reader?: EscrowStateReader
}

function bigintValue(value: unknown, label: string): bigint {
  if (typeof value === 'bigint') return value
  if (typeof value === 'number' && Number.isSafeInteger(value)) return BigInt(value)
  if (typeof value === 'string' && /^-?\d+$/.test(value)) return BigInt(value)
  throw new Error(`Soroban returned an invalid ${label}`)
}

function field(value: unknown, key: string): unknown {
  if (value instanceof Map) return value.get(key)
  if (value && typeof value === 'object') {
    return (value as Record<string, unknown>)[key]
      ?? (value as Record<string, unknown>)[key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())]
  }
  return undefined
}

function asArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value
  throw new Error('Soroban returned an invalid milestone list')
}

function enumValue(value: unknown, variants: string[], label: string): number {
  if ((typeof value === 'number' && Number.isInteger(value)) || typeof value === 'bigint') {
    return Number(value)
  }
  const variant = typeof value === 'string'
    ? value
    : Array.isArray(value) && typeof value[0] === 'string'
      ? value[0]
      : null
  const index = variant ? variants.indexOf(variant) : -1
  if (index >= 0) return index
  throw new Error(`Soroban returned an invalid ${label}`)
}

const ESCROW_STATUSES = [
  'Created', 'Funded', 'InProgress', 'Submitted', 'Approved',
  'Disputed', 'PartiallySettled', 'Completed', 'Expired',
]
const MILESTONE_STATUSES = [
  'Created', 'Funded', 'InProgress', 'Submitted', 'Approved',
  'Released', 'Refunded', 'Disputed', 'Resolved', 'AutoExpired',
  'Expired', 'Extended',
]

export class SorobanEscrowStateReader implements EscrowStateReader {
  private readonly server: rpc.Server
  private readonly networkPassphrase: string

  constructor(config: { rpcUrl?: string; networkPassphrase?: string } = {}) {
    this.server = new rpc.Server(config.rpcUrl ?? process.env.STELLAR_RPC_URL ?? DEFAULT_RPC_URL)
    this.networkPassphrase = config.networkPassphrase
      ?? process.env.STELLAR_NETWORK_PASSPHRASE
      ?? Networks.TESTNET
  }

  async read(address: string, sourceWallet: string): Promise<OnChainEscrow> {
    const account = await this.server.getAccount(sourceWallet)
    const tx: Transaction = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(new Contract(address).call('get_escrow_state'))
      .setTimeout(30)
      .build()

    const [simulation, latestLedger] = await Promise.all([
      this.server.simulateTransaction(tx),
      this.server.getLatestLedger(),
    ])
    if (rpc.Api.isSimulationError(simulation)) {
      throw new Error(`Soroban state query failed: ${simulation.error}`)
    }
    const resultXdr = simulation.results?.[0]?.xdr
    if (!resultXdr) throw new Error('Soroban state query returned no result')
    const returnValue = xdr.ScVal.fromXDR(resultXdr, 'base64')
    const raw = scValToNative(returnValue)
    const rawMilestones = asArray(field(raw, 'milestones'))
    const ledgerSequence = Number(simulation.latestLedger)
    if (!Number.isSafeInteger(ledgerSequence) || ledgerSequence < 1) {
      throw new Error('Soroban state query did not report a valid ledger sequence')
    }
    if (latestLedger.sequence - ledgerSequence > 5) {
      throw new Error(`Soroban state response is stale by ${latestLedger.sequence - ledgerSequence} ledgers`)
    }

    return {
      token: String(field(raw, 'token')),
      allocated_amount: bigintValue(field(raw, 'allocated_amount'), 'allocated amount'),
      released_amount: bigintValue(field(raw, 'released_amount'), 'released amount'),
      refunded_amount: bigintValue(field(raw, 'refunded_amount'), 'refunded amount'),
      remaining_balance: bigintValue(field(raw, 'remaining_balance'), 'remaining balance'),
      funded: field(raw, 'funded') === true,
      status: enumValue(field(raw, 'status'), ESCROW_STATUSES, 'escrow status'),
      milestones: rawMilestones.map((milestone) => ({
        id: Number(field(milestone, 'id')),
        allocated_amount: bigintValue(field(milestone, 'allocated_amount'), 'milestone allocation'),
        released_amount: bigintValue(field(milestone, 'released_amount'), 'milestone release'),
        refunded_amount: bigintValue(field(milestone, 'refunded_amount'), 'milestone refund'),
        remaining_amount: bigintValue(field(milestone, 'remaining_amount'), 'milestone balance'),
        status: enumValue(field(milestone, 'status'), MILESTONE_STATUSES, 'milestone status'),
      })),
      ledgerSequence,
      observedAt: new Date().toISOString(),
    }
  }
}

function decimal(value: bigint): string {
  return value.toString()
}

const DATABASE_AMOUNT_SCALE = 1_000_000n

function amount(value: string): bigint {
  const match = /^(-?)(\d+)(?:\.(\d{1,6}))?$/.exec(value)
  if (!match) throw new Error(`Invalid six-decimal application amount: ${value}`)
  const sign = match[1] === '-' ? -1n : 1n
  const whole = BigInt(match[2]) * DATABASE_AMOUNT_SCALE
  const fraction = BigInt((match[3] ?? '').padEnd(6, '0') || '0')
  return sign * (whole + fraction)
}

function chainAmount(value: bigint): bigint {
  return value * DATABASE_AMOUNT_SCALE
}

function expectedToken(currency: string): string | null {
  const tokenMapRaw = process.env.SOROBAN_TOKEN_ADDRESSES
  if (!tokenMapRaw) return null
  let tokenMap: Record<string, string>
  try {
    tokenMap = JSON.parse(tokenMapRaw) as Record<string, string>
  } catch {
    throw new Error('SOROBAN_TOKEN_ADDRESSES must be a JSON object mapping currency codes to contract IDs')
  }
  return tokenMap[currency] ?? null
}

function expectedMilestoneStatus(milestone: OnChainMilestone): string | null {
  if (milestone.status === 8) return milestone.released_amount > 0n ? 'paid' : 'refunded'
  const states: Record<number, string> = {
    0: 'pending', 1: 'pending', 2: 'in_progress', 3: 'submitted',
    4: 'approved', 5: 'paid', 6: 'refunded', 7: 'disputed',
    9: 'expired', 10: 'expired', 11: 'in_progress',
  }
  return states[milestone.status] ?? null
}

export function compareEscrowSnapshot(input: {
  contract: Pick<ContractSnapshot, 'id' | 'escrow_address' | 'currency' | 'total_amount' | 'escrow_status'>
  milestones: MilestoneSnapshot[]
  ledger: LedgerSnapshot
  chain: OnChainEscrow
  configuredToken?: string | null
  observedAt?: string
}): IntegrityFinding[] {
  const { contract, milestones, ledger, chain } = input
  const findings: IntegrityFinding[] = []
  const application = {
    currency: contract.currency,
    expectedTokenAddress: input.configuredToken ?? null,
    escrowStatus: contract.escrow_status,
    totalAmount: contract.total_amount,
    ledger: {
      deposits: ledger.deposits,
      releases: ledger.releases,
      refunds: ledger.refunds,
      duplicateCount: ledger.duplicate_count,
      duplicateRefs: ledger.duplicate_refs,
      transactions: ledger.transactions,
    },
    milestones,
    observedAt: input.observedAt ?? new Date().toISOString(),
  }
  const blockchain = {
    token: chain.token,
    allocatedAmount: decimal(chain.allocated_amount),
    releasedAmount: decimal(chain.released_amount),
    refundedAmount: decimal(chain.refunded_amount),
    remainingBalance: decimal(chain.remaining_balance),
    funded: chain.funded,
    status: chain.status,
    milestones: chain.milestones.map((m) => ({
      id: m.id,
      allocatedAmount: decimal(m.allocated_amount),
      releasedAmount: decimal(m.released_amount),
      refundedAmount: decimal(m.refunded_amount),
      remainingAmount: decimal(m.remaining_amount),
      status: m.status,
    })),
    ledgerSequence: chain.ledgerSequence,
    observedAt: chain.observedAt,
  }
  const add = (
    reasonCode: IntegrityReasonCode,
    severity: IntegrityFinding['severity'],
    description: string
  ) => findings.push({
    contractId: contract.id,
    escrowAddress: contract.escrow_address,
    reasonCode,
    severity,
    description,
    applicationData: application,
    blockchainData: blockchain,
  })

  const applicationFunded = amount(ledger.deposits)
  const chainFunded = chainAmount(chain.released_amount + chain.refunded_amount + chain.remaining_balance)
  const chainReleased = chainAmount(chain.released_amount)
  const chainRefunded = chainAmount(chain.refunded_amount)
  const chainRemaining = chainAmount(chain.remaining_balance)
  if (
    amount(contract.total_amount) !== chainAmount(chain.allocated_amount)
    || applicationFunded !== chainFunded
    || amount(ledger.releases) !== chainReleased
    || amount(ledger.refunds) !== chainRefunded
    || applicationFunded - amount(ledger.releases) - amount(ledger.refunds) !== chainRemaining
  ) {
    const ledgerBehind = amount(ledger.releases) < chainReleased
      || amount(ledger.refunds) < chainRefunded
      || applicationFunded < chainFunded
    add(
      ledgerBehind ? 'missing_application_transaction' : 'balance_mismatch',
      ledgerBehind ? 'high' : 'critical',
      'Application ledger balances do not match authoritative Soroban escrow balances'
    )
  }

  if (ledger.duplicate_count > 0) {
    add('duplicate_application_entry', 'high', 'Duplicate application ledger entries reference the same transaction')
  }

  const lifecycleMismatch = (!chain.funded && contract.escrow_status !== 'unfunded')
    || (chain.funded && contract.escrow_status === 'unfunded')
    || (chain.status === 6 && contract.escrow_status !== 'partially_released')
    || (chain.status === 7 && !['fully_released', 'refunded'].includes(contract.escrow_status))
  if (lifecycleMismatch) {
    add(
      'unexpected_state_transition',
      'high',
      `Application escrow status ${contract.escrow_status} differs from authoritative on-chain lifecycle state ${chain.status}`
    )
  }

  if (input.configuredToken && input.configuredToken !== chain.token) {
    add('asset_mismatch', 'critical', 'On-chain token address does not match the configured token for this currency')
  }

  const chainMilestones = new Map(chain.milestones.map((milestone) => [milestone.id, milestone]))
  const applicationMilestoneIds = new Set(milestones.map((milestone) => milestone.sort_order))
  for (const milestone of milestones) {
    const onChain = chainMilestones.get(milestone.sort_order)
    if (!onChain) {
      add('unexpected_state_transition', 'high', `Application milestone ${milestone.id} is missing on-chain`)
      continue
    }
    const expectedStatus = expectedMilestoneStatus(onChain)
    if (expectedStatus && milestone.status !== expectedStatus) {
      add(
        'unexpected_state_transition',
        'high',
        `Milestone ${milestone.id} application status ${milestone.status} differs from on-chain status ${expectedStatus}`
      )
    }
    if (
      amount(milestone.amount) !== chainAmount(onChain.allocated_amount)
      || onChain.released_amount + onChain.refunded_amount + onChain.remaining_amount !== onChain.allocated_amount
    ) {
      add('balance_mismatch', 'critical', `Milestone ${milestone.id} balances do not match its on-chain allocation`)
    }
  }
  for (const onChain of chain.milestones) {
    if (!applicationMilestoneIds.has(onChain.id)) {
      add('unexpected_state_transition', 'high', `On-chain milestone ${onChain.id} has no application record`)
    }
  }

  return findings
}

async function retryRead(
  reader: EscrowStateReader,
  address: string,
  sourceWallet: string
): Promise<OnChainEscrow> {
  let lastError: unknown
  for (let attempt = 0; attempt < RPC_ATTEMPTS; attempt++) {
    try {
      return await reader.read(address, sourceWallet)
    } catch (error) {
      lastError = error
      if (attempt + 1 < RPC_ATTEMPTS) {
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS * (attempt + 1)))
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Soroban RPC failed after bounded retries')
}

export function createFindingFingerprint(finding: IntegrityFinding, chain: OnChainEscrow): string {
  const { observedAt: _applicationObservedAt, ...stableApplicationData } = finding.applicationData
  const { observedAt: _chainObservedAt, ...stableBlockchainData } = finding.blockchainData
  const stableEvidence = JSON.stringify({
    contractId: finding.contractId,
    reasonCode: finding.reasonCode,
    description: finding.description,
    applicationData: stableApplicationData,
    blockchainData: stableBlockchainData,
    ledgerSequence: chain.ledgerSequence,
  })
  return createHash('sha256').update(stableEvidence).digest('hex')
}

export class EscrowIntegrityService {
  async run(options: ReconcileOptions = {}): Promise<Record<string, unknown>> {
    const limit = options.limit ?? DEFAULT_BATCH_SIZE
    const offset = options.offset ?? 0
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_BATCH_SIZE) {
      throw new Error(`limit must be an integer between 1 and ${MAX_BATCH_SIZE}`)
    }
    if (!Number.isInteger(offset) || offset < 0) throw new Error('offset must be a non-negative integer')

    let runs: Array<Record<string, unknown>>
    try {
      await sql`
        UPDATE escrow_integrity_runs
           SET status = 'failed',
               completed_at = NOW(),
               rpc_error_count = 1,
               rpc_errors = '[{"code":"stale_run","message":"Run lease expired after two hours"}]'::jsonb
         WHERE status = 'running'
           AND started_at < NOW() - INTERVAL '2 hours'
      `
      runs = await sql<Record<string, unknown>>`
        INSERT INTO escrow_integrity_runs (initiated_by, status, batch_limit)
        VALUES (${options.initiatedBy ?? null}::uuid, 'running', ${limit})
        RETURNING *
      `
    } catch (error) {
      if (error instanceof Error && error.message.includes(ACTIVE_RUN_CONSTRAINT)) {
        throw new Error('An escrow integrity run is already in progress')
      }
      throw error
    }
    if (!runs[0]) throw new Error('Failed to create escrow integrity run')
    const runId = runs[0].id as string
    let scannedCount = 0
    let discrepancyCount = 0
    let ledgerSequence = 0
    const rpcErrors: Array<{ contractId: string; message: string }> = []
    const reader = options.reader ?? new SorobanEscrowStateReader()

    try {
      const contracts = await sql<ContractSnapshot>`
        SELECT c.id, c.escrow_address, c.currency, c.total_amount::text,
               c.escrow_status::text, c.updated_at,
               u.wallet_address AS client_wallet_address
          FROM contracts c
          JOIN users u ON u.id = c.client_id
          LEFT JOIN LATERAL (
            SELECT MAX(observed_at) AS latest_scan_at
              FROM escrow_integrity_contract_scans
             WHERE contract_id = c.id
          ) last_scan ON TRUE
         WHERE c.escrow_address IS NOT NULL
           AND (
             c.escrow_status <> 'unfunded'
             OR c.updated_at >= NOW() - INTERVAL '24 hours'
           )
           AND NOT EXISTS (
             SELECT 1
               FROM escrow_integrity_contract_scans s
              WHERE s.contract_id = c.id
                AND s.observed_at >= c.updated_at
               AND (
                 (s.outcome <> 'rpc_error' AND s.observed_at >= NOW() - INTERVAL '1 hour')
                 OR (s.outcome = 'rpc_error' AND s.observed_at >= NOW() - INTERVAL '5 minutes')
               )
           )
         ORDER BY last_scan.latest_scan_at ASC NULLS FIRST, c.updated_at ASC, c.id
         LIMIT ${limit} OFFSET ${offset}
      `

      for (const contract of contracts) {
        scannedCount += 1
        if (!contract.client_wallet_address) {
          const message = 'Client wallet address is not available for read-only simulation'
          rpcErrors.push({ contractId: contract.id, message })
          await sql`
            INSERT INTO escrow_integrity_contract_scans (
              run_id, contract_id, outcome, error_message
            )
            VALUES (${runId}::uuid, ${contract.id}::uuid, 'rpc_error', ${message})
          `
          continue
        }
        let chain: OnChainEscrow
        try {
          chain = await retryRead(reader, contract.escrow_address, contract.client_wallet_address)
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Unknown Soroban read error'
          rpcErrors.push({ contractId: contract.id, message })
          await sql`
            INSERT INTO escrow_integrity_contract_scans (
              run_id, contract_id, outcome, error_message
            )
            VALUES (${runId}::uuid, ${contract.id}::uuid, 'rpc_error', ${message})
          `
          continue
        }

        ledgerSequence = Math.max(ledgerSequence, chain.ledgerSequence)
        const [milestones, ledgerRows, duplicates] = await Promise.all([
          sql<MilestoneSnapshot>`
            SELECT id, sort_order, amount::text, status::text
              FROM milestones
             WHERE contract_id = ${contract.id}::uuid
             ORDER BY sort_order, id
          `,
          sql<LedgerSnapshot>`
            SELECT
              COALESCE(SUM(amount) FILTER (WHERE transaction_type = 'deposit' AND status = 'confirmed'), 0)::text AS deposits,
              COALESCE(SUM(amount) FILTER (WHERE transaction_type = 'milestone_release' AND status = 'confirmed'), 0)::text AS releases,
              COALESCE(SUM(amount) FILTER (WHERE transaction_type = 'refund' AND status = 'confirmed'), 0)::text AS refunds,
              COUNT(*)::int AS duplicate_count,
              COALESCE(array_agg(transaction_hash ORDER BY transaction_hash) FILTER (WHERE transaction_hash IS NOT NULL), ARRAY[]::text[]) AS duplicate_refs,
              COALESCE(json_agg(json_build_object(
                'transaction_hash', transaction_hash,
                'transaction_type', transaction_type::text,
                'amount', amount::text
              ) ORDER BY transaction_hash, transaction_type, amount) FILTER (WHERE status = 'confirmed'), '[]'::json) AS transactions
              FROM escrow_transaction_logs
             WHERE contract_id = ${contract.id}::uuid
               AND status = 'confirmed'
          `,
          sql<{ duplicate_count: number; duplicate_refs: string[] }>`
            SELECT COUNT(*)::int AS duplicate_count,
                   COALESCE(array_agg(transaction_hash ORDER BY transaction_hash), ARRAY[]::text[]) AS duplicate_refs
              FROM (
                SELECT transaction_hash
                  FROM escrow_transaction_logs
                 WHERE contract_id = ${contract.id}::uuid
                   AND transaction_hash IS NOT NULL
                 GROUP BY transaction_hash, transaction_type
                HAVING COUNT(*) > 1
              ) duplicate_groups
          `,
        ])
        const ledgerSummary = ledgerRows[0]
        if (!ledgerSummary) throw new Error('Payment ledger summary query returned no result')
        const ledger = {
          ...ledgerSummary,
          duplicate_count: Number(duplicates[0]?.duplicate_count ?? 0),
          duplicate_refs: duplicates[0]?.duplicate_refs ?? [],
        }
        const findings = compareEscrowSnapshot({
          contract,
          milestones,
          ledger,
          chain,
          configuredToken: expectedToken(contract.currency),
        })
        for (const finding of findings) {
          const inserted = await sql`
            INSERT INTO escrow_integrity_findings (
              finding_fingerprint, run_id, contract_id, escrow_address,
              reason_code, severity, description, application_data, blockchain_data
            )
            VALUES (
              ${createFindingFingerprint(finding, chain)}, ${runId}::uuid, ${finding.contractId}::uuid,
              ${finding.escrowAddress}, ${finding.reasonCode}, ${finding.severity},
              ${finding.description}, ${JSON.stringify(finding.applicationData)}::jsonb,
              ${JSON.stringify(finding.blockchainData)}::jsonb
            )
            ON CONFLICT (finding_fingerprint) DO NOTHING
            RETURNING id
          `
          discrepancyCount += inserted.length
        }
        await sql`
          INSERT INTO escrow_integrity_contract_scans (run_id, contract_id, outcome, ledger_sequence)
          VALUES (
            ${runId}::uuid, ${contract.id}::uuid,
            ${findings.length ? 'findings' : 'matched'}, ${chain.ledgerSequence}
          )
        `
      }

      const status = rpcErrors.length
        ? (scannedCount === rpcErrors.length ? 'failed' : 'completed_with_rpc_errors')
        : 'completed'
      const result = await sql`
        UPDATE escrow_integrity_runs
           SET status = ${status},
               completed_at = NOW(),
               scanned_count = ${scannedCount},
               discrepancy_count = ${discrepancyCount},
               rpc_error_count = ${rpcErrors.length},
               rpc_errors = ${JSON.stringify(rpcErrors)}::jsonb,
               ledger_sequence = ${ledgerSequence || null}
         WHERE id = ${runId}::uuid
         RETURNING *
      `
      if (!result[0]) throw new Error(`Failed to finalize escrow integrity run ${runId}`)
      return result[0] as Record<string, unknown>
    } catch (error) {
      await sql`
        UPDATE escrow_integrity_runs
           SET status = 'failed', completed_at = NOW(),
               scanned_count = ${scannedCount},
               rpc_error_count = ${rpcErrors.length},
               rpc_errors = ${JSON.stringify(rpcErrors)}::jsonb
         WHERE id = ${runId}::uuid
      `
      throw error
    }
  }

  async listRuns(limit: number, offset: number): Promise<Record<string, unknown>[]> {
    validatePage(limit, offset)
    return sql`
      SELECT * FROM escrow_integrity_runs
       ORDER BY started_at DESC, id DESC
       LIMIT ${limit} OFFSET ${offset}
    `
  }

  async getLatestCompletedRunAt(): Promise<string | null> {
    const rows = await sql<{ completed_at: string | null }>`
      SELECT MAX(completed_at) AS completed_at
        FROM escrow_integrity_runs
       WHERE status IN ('completed', 'completed_with_rpc_errors')
    `
    return rows[0]?.completed_at ?? null
  }

  async listFindings(params: {
    limit: number
    offset: number
    status?: string | null
    reasonCode?: string | null
    contractId?: string | null
  }): Promise<Record<string, unknown>[]> {
    validatePage(params.limit, params.offset)
    return sql`
      SELECT f.*,
             review.status AS review_status,
             review.notes AS review_notes,
             review.reviewer_user_id,
             review.created_at AS reviewed_at
        FROM escrow_integrity_findings f
        LEFT JOIN LATERAL (
          SELECT status, notes, reviewer_user_id, created_at
            FROM escrow_integrity_reviews
           WHERE finding_id = f.id
           ORDER BY created_at DESC, id DESC
           LIMIT 1
        ) review ON TRUE
       WHERE (${params.status ?? null}::text IS NULL
              OR COALESCE(review.status, 'open') = ${params.status ?? null})
         AND (${params.reasonCode ?? null}::text IS NULL OR f.reason_code = ${params.reasonCode ?? null})
         AND (${params.contractId ?? null}::uuid IS NULL OR f.contract_id = ${params.contractId ?? null}::uuid)
       ORDER BY f.created_at DESC, f.id DESC
       LIMIT ${params.limit} OFFSET ${params.offset}
    `
  }

  async recordReview(input: {
    findingId: string
    reviewerUserId: string
    status: 'open' | 'investigating' | 'resolved'
    notes: string
  }): Promise<Record<string, unknown>> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.findingId)) {
      throw new Error('findingId must be a valid UUID')
    }
    if (!input.notes.trim() || input.notes.length > 2000) {
      throw new Error('notes must contain between 1 and 2000 characters')
    }
    const rows = await sql`
      INSERT INTO escrow_integrity_reviews (finding_id, reviewer_user_id, status, notes)
      SELECT ${input.findingId}::uuid, ${input.reviewerUserId}::uuid, ${input.status}, ${input.notes.trim()}
       WHERE EXISTS (
         SELECT 1 FROM escrow_integrity_findings WHERE id = ${input.findingId}::uuid
       )
      RETURNING *
    `
    if (!rows[0]) throw new Error('Escrow integrity finding not found')
    return rows[0] as Record<string, unknown>
  }
}

function validatePage(limit: number, offset: number): void {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new Error('limit must be an integer between 1 and 100')
  }
  if (!Number.isInteger(offset) || offset < 0) throw new Error('offset must be a non-negative integer')
}

export const escrowIntegrityService = new EscrowIntegrityService()
