# Stellar escrow asset allowlist

TaskChain escrows accept only explicitly supported Soroban token contracts.
The backend and escrow contract both enforce the allowlist.

## Configuration

Set `STELLAR_NETWORK_PASSPHRASE` to the network used by the application.
The allowlist is stored in `stellar_asset_allowlist`, keyed by network passphrase
and asset code. Administrators update it through
`POST /api/admin/escrow/assets`.

For a static deployment, `STELLAR_ASSET_ALLOWLIST` can provide a network-specific
JSON fallback:

```json
{
  "Test SDF Network ; September 2015": [
    {
      "code": "USDC",
      "contractAddress": "C...",
      "decimals": 7
    }
  ]
}
```

The contract address must be a valid Soroban `C...` address. The configured
decimals must be `7`, matching Stellar asset precision. Database entries take
precedence over the environment fallback.

## Updating the allowlist

The update route requires an authenticated administrator:

```json
{
  "action": "add",
  "code": "USDC",
  "contractAddress": "C...",
  "decimals": 7
}
```

Use `"action": "remove"` to disable an entry. Every successful update is
written to `stellar_asset_allowlist_audit` with the actor user ID, wallet,
network, asset metadata, enabled state, and timestamp.

## Escrow behavior

Escrow creation and funding requests must include `assetContractAddress`.
The backend resolves the requested asset code and network, compares the
contract address, and rejects malformed or unsupported assets. The escrow
contract independently validates token metadata and checks its own allowlist
before transferring funds.

Allowlist changes do not rewrite existing escrow records. Existing funded
escrows remain settled; unfunded escrows retain their configured token and
must still satisfy the current allowlist when funding.
