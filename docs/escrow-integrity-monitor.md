# Continuous Escrow Integrity Monitor

The monitor independently compares application escrow and payment-ledger snapshots with the read-only Soroban `get_escrow_state` contract query. It does not call contract mutation methods, submit transactions, or write application balances/statuses. Soroban state is authoritative; application data is retained as comparison evidence only.

## Scheduling and bounded work

Run `npm run escrow-integrity-monitor` as a separate long-lived worker after applying migrations with `npm run migrate`.

- `ESCROW_INTEGRITY_INTERVAL_MS`: cycle interval in milliseconds (default `300000`, five minutes; minimum `1000`).
- `ESCROW_INTEGRITY_BATCH_SIZE`: contracts per cycle (default `25`, maximum `100`).
- Active escrows and contracts changed in the previous 24 hours are eligible. A contract is not selected again for one hour after its last read, unless its application record changed after that read.
- Each run stores one immutable per-contract scan record. The unique active-run index prevents concurrent workers/API requests from starting simultaneous runs. A local worker guard also skips overlapping timer cycles.
- A run left in `running` for over two hours is finalized as failed before the next start, releasing the singleton run lease.
- RPC reads retry three times with increasing 500ms delays. If a read still fails, its contract scan is recorded as `rpc_error`; this is not emitted as a financial finding. Failed reads become eligible for the next scheduled cycle after five minutes.

The admin API can also start a bounded page using `POST /api/admin/escrow-integrity/runs` with `{ "limit": 25, "offset": 0 }`. Use offsets to inspect a large eligible set without increasing the batch limit.

## Comparison rules

Amounts are compared as integer token base units, matching the Soroban contract and `escrow_transaction_logs` representation.

- Contract allocation and confirmed deposits/releases/refunds/remaining amounts are checked against the contract state.
- Milestone allocation, settlement amounts, and lifecycle state are checked against on-chain milestone state.
- Duplicate application transactions are detected by transaction hash and transaction type.
- A ledger behind on confirmed on-chain movement is `missing_application_transaction`; other amount differences are `balance_mismatch`.
- Asset comparison requires `SOROBAN_TOKEN_ADDRESSES` to be configured as a JSON object keyed by application currency (for example `{"USDC":"C..."}`). Without an expected address, the monitor records the observed chain token but does not guess whether it is correct.
- Finding fingerprints include contract reference, reason, compared evidence, and chain ledger sequence. Re-running the same snapshot therefore does not create duplicate findings.

Findings retain the application and blockchain values, chain ledger sequence, transaction references, and observation timestamps. RPC errors are stored only in run/scan diagnostics.

## Administrative API and review

All endpoints require the existing admin-only RBAC permissions:

- `GET /api/admin/escrow-integrity/runs?limit=50&offset=0`
- `POST /api/admin/escrow-integrity/runs`
- `GET /api/admin/escrow-integrity/findings?status=open&reasonCode=balance_mismatch&contractId=<uuid>`
- `POST /api/admin/escrow-integrity/findings/<finding-id>/review` with `{ "status":"investigating", "notes":"..." }`

Findings and contract scan records are append-only. Review actions append a separate record containing the reviewer, status, notes, and timestamp; listing findings returns the latest review state without changing the original evidence.

## Operations and alerting

The worker emits structured cycle summaries. Failed cycles, RPC-error cycles, and cycles overdue by more than twice the configured interval are logged with an `[ALERT]` prefix for the deployment's log/alert collector. Investigate `rpc_errors` and scan records separately from findings. An outage must not be interpreted as a financial discrepancy.

For alerts, monitor worker liveness and search deployment logs for `[ALERT] [EscrowIntegrity]`. If the monitor is not running or a job becomes overdue, restart the worker and check database connectivity, Soroban RPC availability, client wallet availability, and configured network/token addresses. Never resolve a finding by altering its evidence; append a review action with the investigation outcome.
