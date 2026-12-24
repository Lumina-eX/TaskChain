# Soroban Escrow Emergency Pause

## Authority and threat model

`initialize` stores a `pause_authority` separately from the contract `admin`.
The pause authority must be a dedicated Stellar account or multisig used only
for incident response. It can pause and unpause escrow lifecycle operations; it
cannot transfer tokens, change escrow participants, approve milestones, resolve
disputes, or upgrade the contract. Normal client, freelancer, and arbitrator
authorization remains in force after unpausing.

The admin remains the upgrade authority and can rotate the pause authority with
`set_pause_authority(authority)`, authenticated by the admin. Protect the admin key under the
organization's existing upgrade-governance controls. Approve authority changes
through the same governance process, verify the destination address out of
band, and monitor `pause_authority_changed` events. A compromised pause
authority can halt and resume operations but cannot redirect escrow funds. A
compromised admin can replace contract code, so admin-key compromise is outside
the protections provided by the pause role.

## Paused-state behavior

While paused, these operations return `ERR_PAUSED` (contract error 22) without
changing contract state, emitting lifecycle events, or transferring tokens:

- `initialize` and `fund`
- `start_milestone`, `submit_milestone`, `approve`, and `freelancer_confirm`
- `release`, `refund`, `dispute`, and `resolve_dispute`
- `auto_expire`, `request_deadline_extension`, and
  `approve_deadline_extension`

`pause` and `unpause` are available to the pause authority. Repeated calls that
leave the state unchanged succeed without emitting another event.
`set_pause_authority` is available to the authenticated admin, including while
paused, so the role can be rotated during recovery. Re-setting the current
authority is a no-op and emits no event. The admin-authorized
`upgrade` operation also remains available while paused to permit a corrective
upgrade. It does not change pause state.

All read-only state queries remain available, including `is_paused`,
`get_pause_authority`, escrow and milestone state, participant getters, funding
and balance getters, deadline queries, and approval queries. Reads do not emit
events.

## Events

`contract_paused` and `contract_unpaused` each index `contract_id` and `actor`
and include the ledger sequence (`ledger`) and ledger timestamp (`timestamp`)
in the data payload. `pause_authority_changed` indexes `contract_id` and the
admin `actor`, and includes the new `authority`, `ledger`, and `timestamp`.
Pause and unpause events are emitted only for actual state transitions.

## Incident runbook

1. Confirm the incident from independent monitoring or a verified ledger
   transaction. Record the current ledger and affected contract IDs.
2. The designated pause authority invokes `pause(actor)` using its own Stellar
   authorization. Confirm `is_paused()` is true and retain the
   `contract_paused` event, including its ledger and timestamp.
3. Use read-only state and balance queries to preserve a ledger-grounded
   snapshot of escrow balances, milestone states, and pending disputes. Do not
   ask the pause authority to sign any payment operation.
4. Investigate the affected contracts and dependencies. Keep the pause in
   effect while validating a fix, upgrade, or recovery action.
5. Before resuming, independently verify token balances against contract
   accounting, each milestone and dispute against the relevant ledger events,
   the safety of any deployed upgrade, and the pause authority address.
6. If the pause key is suspected compromised, have the admin rotate it with
   `set_pause_authority` with a verified replacement address and confirm the emitted
   `pause_authority_changed` event.
7. Once recovery checks are approved, the pause authority invokes
   `unpause(actor)`. Confirm `is_paused()` is false and retain the
   `contract_unpaused` event. Resume normal operations only through the usual
   role and milestone checks.

## Upgrade and legacy deployment handling

Pause state and authority are stored in contract instance storage, so a normal
Wasm upgrade preserves both. Upgrade code must not remove or reinitialize
`Paused` or `PauseAuthority`; a missing `Paused` key is treated as unpaused.

An escrow deployed before this feature has no pause-authority key. After
upgrading it, the authenticated admin must immediately call
`set_pause_authority(authority)` and verify the result with
`get_pause_authority()` before relying on emergency controls. The upgrade
operation itself remains protected by the existing admin authorization.
