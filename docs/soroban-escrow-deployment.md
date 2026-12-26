# Soroban Escrow Deployment and Verification

This repository provides a reproducible build and fail-safe deployment workflow for the escrow contract in `contracts/contracts/escrow`.

## Pinned versions

- Rust: `1.97.1`
- Soroban SDK: `25.3.1`
- WASM targets: `wasm32-unknown-unknown` and `wasm32v1-none`
- Stellar CLI used by deployment CI: `30.1.0`

The Rust toolchain is pinned by `rust-toolchain.toml`. The workspace lockfile is committed at `contracts/Cargo.lock`.

## Build prerequisites

```bash
rustup toolchain install 1.97.1
rustup target add wasm32v1-none --toolchain 1.97.1
cargo install stellar-cli --version 30.1.0 --locked
```

## Build and verify

```bash
bash scripts/build-contract.sh
bash scripts/verify-artifact.sh
```

The build:

1. runs `cargo clean`,
2. builds `escrow` with `--locked --release --target wasm32v1-none`,
3. copies the WASM to `contracts/artifacts/escrow.wasm`,
4. writes `contracts/artifacts/escrow.build.json`.

The metadata includes the Git commit, source tag or `unstable`, pinned toolchain and SDK versions, build timestamp, filename, and SHA-256. The timestamp is not treated as a reproducibility guarantee.

An independent contributor can verify an artifact with:

```bash
git checkout <recorded-git_commit>
rustup show active-toolchain
bash scripts/build-contract.sh
bash scripts/verify-artifact.sh contracts/artifacts/escrow.wasm contracts/artifacts/escrow.build.json
```

Do not compare a contract ID with a WASM hash. Contract IDs identify contract instances; the deployed contract code hash must be obtained from the ledger or Stellar CLI and compared with the local WASM SHA-256.

## Initialization configuration

Copy an example initialization file and replace every placeholder:

```bash
cp config/initialization-testnet.example.json config/initialization-testnet.json
```

The file must contain `admin`, `client`, `freelancer`, `arbiter`, `token`, and a non-empty `milestones` array. Addresses must be Stellar public addresses. Milestone IDs must be unique; amounts and deadlines must be positive.

Set the deployer public address, not a private key:

```bash
export TASKCHAIN_TESTNET_DEPLOYER="G..."
export ESCROW_INITIALIZATION_PARAMS="$PWD/config/initialization-testnet.json"
```

The script never writes deployer secrets to a deployment record or log.

## Testnet deployment

Testnet is the default network. It still requires an explicit network argument.

```bash
export TASKCHAIN_TESTNET_DEPLOYER="G..."
export ESCROW_INITIALIZATION_PARAMS="$PWD/config/initialization-testnet.json"
bash scripts/deploy-contract.sh testnet
```

Before a verified record is written, the script requires:

- the WASM hash to pass local verification,
- a Stellar transaction and contract ID returned by the CLI,
- initialization to succeed,
- a post-deployment state JSON supplied by `ESCROW_POST_DEPLOYMENT_STATE_JSON`,
- the deployed code hash in `STELLAR_CONTRACT_WASM_HASH`.

## Mainnet deployment

Use the protected `deploy-soroban-escrow.yml` workflow or a reviewed local command. Mainnet requires the exact confirmation value:

```bash
export TASKCHAIN_MAINNET_DEPLOYER="G..."
export ESCROW_INITIALIZATION_PARAMS="$PWD/config/initialization-mainnet.json"
export ESCROW_POST_DEPLOYMENT_STATE_JSON="$PWD/config/post-mainnet-state.json"
export STELLAR_CONTRACT_WASM_HASH="<ledger contract wasm hash>"
export MAINNET_DEPLOY_APPROVAL="I_APPROVE_MAINNET_DEPLOYMENT"
bash scripts/deploy-contract.sh mainnet
```

In GitHub Actions, configure the `stellar-mainnet` environment with required reviewers and protected secrets. The workflow never bypasses the confirmation or environment approval.

## Deployment records

Successful verified deployments are written to:

- `deployment-records/testnet/<UUID>.json`
- `deployment-records/mainnet/<UUID>.json`

Records are append-only and preserve transaction, artifact, commit, toolchain, SDK, initialization, contract ID, and deployed code hash metadata. If deployment succeeds but initialization or verification fails, no `verified` record is created.

## Independent deployment verification

```bash
bash scripts/verify-deployment.sh deployment-records/testnet/<deployment-id>.json
```

The command validates the record schema, contract ID, local artifact, recorded hash, deployed code hash, initialization parameters, and Horizon transaction success. Horizon or RPC connectivity can prevent verification; this is reported as a failure, not success.

## Network and secret isolation

Testnet and Mainnet use separate config files and separate secret names. Mainnet never falls back to Testnet. Pull-request CI does not deploy to any network. Production secrets must be GitHub environment secrets, and private keys or secret seeds must never be committed.
