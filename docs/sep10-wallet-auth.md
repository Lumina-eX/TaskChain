# SEP-10 Wallet Authentication (issue #289)

TaskChain's wallet sign-in is a standards-compliant [SEP-10 Web
Authentication](https://github.com/stellar/stellar-protocol/blob/master/core/sep-0010.md)
flow, initially targeting **Stellar Testnet**.

## Flow

1. `POST /api/auth/sep10/challenge` with `{ "walletAddress": "G..." }`.
   The backend builds a challenge transaction:
   - source account: the configured SEP-10 server signing account
     (`SEP10_SERVER_SECRET` / `SEP10_SERVER_ACCOUNT_ID`),
   - sequence number `0`,
   - exactly one `manageData` operation sourced from the requesting wallet
     account, with key `<SEP10_HOME_DOMAIN> auth` and a random 48-byte nonce,
   - time bounds ending at `now + SEP10_CHALLENGE_TTL_SECONDS`,
   - hashed and signed with `STELLAR_NETWORK_PASSPHRASE` (Testnet by default).

   The challenge is recorded in `auth_sep10_challenges` keyed by its
   transaction hash and is returned to the client together with the network
   passphrase, home domain, web-auth domain, and server account id. No secret
   key material is ever returned or logged.

2. The wallet signs the challenge transaction (Freighter:
   `signTransaction(challengeXdr, { networkPassphrase, address })`) and returns
   the signed envelope.

3. `POST /api/auth/sep10/verify` with
   `{ "walletAddress": "G...", "signedChallengeXdr": "<base64 envelope>" }`.
   The backend verifies, in order:
   - envelope parses as a transaction (never a fee-bump),
   - server authorization: envelope source equals the configured server account,
   - sequence number is `0`,
   - exactly one `manageData` operation with the expected key, source account,
     and a 48-byte nonce (account identity, domain, and structure checks),
   - time bounds: not expired, and lifetime within the configured challenge TTL
     plus a small clock-skew allowance,
   - signatures: a valid server-account signature and a valid wallet-account
     signature over the transaction hash computed with the configured network
     passphrase. A challenge built or signed for another network produces a
     different hash and is rejected (`NETWORK_MISMATCH` / signature failures).

   The challenge row is then consumed with a single guarded
   `UPDATE ... WHERE consumed_at IS NULL AND expires_at > NOW() RETURNING id`,
   so concurrent submissions of the same signed challenge can create **at most
   one** session. Only after that does the request create an application
   session through the existing `createSession` path (JWT access/refresh pair,
   hashed refresh tokens, rotation on refresh), and set the existing
   httpOnly session cookies.

Client errors use coarse codes (`CHALLENGE_EXPIRED`,
`CHALLENGE_ALREADY_USED`, `INVALID_CLIENT_SIGNATURE`, …) with actionable
messages that do not disclose which signature component or bound failed.

## Configuration

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `SEP10_HOME_DOMAIN` | yes | – | Home domain; challenge manageData key is `<home domain> auth` |
| `SEP10_WEB_AUTH_DOMAIN` | no | `SEP10_HOME_DOMAIN` | Web-auth domain serving the endpoints |
| `SEP10_SERVER_SECRET` | yes | – | Server signing account secret (never logged or persisted) |
| `SEP10_SERVER_ACCOUNT_ID` | no | derived from the secret | Cross-check for the server account |
| `SEP10_CHALLENGE_TTL_SECONDS` | no | `300` | Challenge lifetime, clamped to [30, 300] |
| `STELLAR_NETWORK_PASSPHRASE` | no | Testnet passphrase | Network the challenge is signed for |

If `SEP10_SERVER_SECRET` or `SEP10_HOME_DOMAIN` is missing or invalid, the
challenge endpoint fails closed with HTTP 503 (`SEP10_NOT_CONFIGURED`) rather
than issuing a weaker flow.

Server key material handling: the secret is read from the environment, held in
memory only, and used solely for `Keypair` signing. It is never written to
logs, database rows, or API responses. Wallet secrets never reach the server.

## Supported wallets

Signing uses Freighter's `signTransaction` API, so any wallet that can sign a
Stellar transaction for the configured network passphrase is supported. The
current approved wallet set is Freighter (Testnet), the same wallet the
platform already connects via `@stellar/freighter-api`. The login page blocks
the flow when the wallet reports a network other than Testnet.

## Migration / compatibility plan for the legacy flow

The previous flow (`POST /api/auth/nonce` + `POST /api/auth/verify`, raw
message + nonce signature) is **deprecated but still functional** while clients
roll over:

1. **Now** (this change): the login UI uses SEP-10 exclusively. Legacy routes
   stay available for already-deployed clients and SDK users.
2. **Next release**: legacy routes emit deprecation headers and a `DEPRECATED`
   error hint in their responses; monitoring counts calls per wallet.
3. **Removal**: after two releases (or once legacy verification volume reaches
   zero), the legacy routes and `auth_nonces` usage are deleted; the table is
   dropped in a follow-up migration. `auth_sep10_challenges` replaces it.

Operators switching networks later only need to change
`STELLAR_NETWORK_PASSPHRASE` (and related Stellar endpoints); the challenge
and verification logic read the passphrase from that single variable.

## Data retention

`auth_sep10_challenges` rows are consumed once and can be pruned on the same
schedule as `auth_nonces` (expired rows older than 24h).
