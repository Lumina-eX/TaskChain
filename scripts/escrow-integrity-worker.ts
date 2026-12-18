import { escrowIntegrityService } from '@/lib/escrow-integrity'
import * as dotenv from 'dotenv'

dotenv.config()

if (!process.env.DATABASE_URL) {
  console.error('FATAL: DATABASE_URL is not set. Escrow integrity worker cannot connect to the database.')
  process.exit(1)
}

const INTERVAL_MS = Number(process.env.ESCROW_INTEGRITY_INTERVAL_MS) || 5 * 60_000
const BATCH_SIZE = Number(process.env.ESCROW_INTEGRITY_BATCH_SIZE) || 25
let running = false

async function runCycle(): Promise<void> {
  if (running) {
    console.warn('[EscrowIntegrity] Previous cycle is still running; skipping overlapping cycle')
    return
  }
  running = true
  try {
    const lastCompleted = await escrowIntegrityService.getLatestCompletedRunAt()
    if (lastCompleted && Date.now() - new Date(lastCompleted).getTime() > INTERVAL_MS * 2) {
      console.error(`[ALERT] [EscrowIntegrity] Reconciliation is overdue; last completed at ${lastCompleted}`)
    }
    const run = await escrowIntegrityService.run({ limit: BATCH_SIZE })
    const summary = `[EscrowIntegrity] status=${run.status} scanned=${run.scanned_count} ` +
      `findings=${run.discrepancy_count} rpcErrors=${run.rpc_error_count}`
    if (run.status !== 'completed') console.error(`[ALERT] ${summary} rpc=${JSON.stringify(run.rpc_errors)}`)
    else console.log(summary)
  } catch (error) {
    console.error('[ALERT] [EscrowIntegrity] reconciliation cycle failed:', error)
  } finally {
    running = false
  }
}

async function start(): Promise<void> {
  if (!Number.isInteger(BATCH_SIZE) || BATCH_SIZE < 1 || BATCH_SIZE > 100) {
    throw new Error('ESCROW_INTEGRITY_BATCH_SIZE must be an integer between 1 and 100')
  }
  if (!Number.isInteger(INTERVAL_MS) || INTERVAL_MS < 1_000) {
    throw new Error('ESCROW_INTEGRITY_INTERVAL_MS must be at least 1000ms')
  }
  console.log(`[EscrowIntegrity] Starting monitor (interval=${INTERVAL_MS}ms, batch=${BATCH_SIZE})`)
  await runCycle()
  setInterval(() => void runCycle(), INTERVAL_MS)
}

process.on('SIGINT', () => process.exit(0))
process.on('SIGTERM', () => process.exit(0))
start().catch((error) => {
  console.error('[FATAL EscrowIntegrity ERROR]', error)
  process.exit(1)
})
