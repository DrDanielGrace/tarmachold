# TarmacHold

**The passenger holds the release key.** When a flight is delayed, a sponsor covers a snack
pack at the gate cafe. The cafe can see funds are *held* before handing anything over. The
passenger releases payment at the counter with a one-time QR — no wallet, no account, no
personal funds. If boarding starts first, the hold is cancelled and nobody pays.

Built on Fiber Network (CKB) hold invoices. This repository is a hackathon demonstration,
not a production system.

**[Judge guide](JUDGES.md)**

[Try the passenger pass](https://hackathon.creativegrace.tech/tarmachold/) | [Cafe scanner](https://hackathon.creativegrace.tech/tarmachold/?view=cafe) | [60-second public testnet demo](https://hackathon.creativegrace.tech/tarmachold/TarmacHold-live.mp4) | [Paid receipt](https://hackathon.creativegrace.tech/tarmachold/?proof=0x4777cceb037ba9b0a79fc7db8ebfd3823ac97a9e37e874a05915dba80786c44c) | [Cancelled receipt](https://hackathon.creativegrace.tech/tarmachold/?proof=0x00a62a4d7552ea203f9f3a290e8fe353fad98d2d670c97e59671319eb74b9a19)

The public pass uses **real Fiber on CKB testnet**, not a simulation or mainnet. CG Airlines is the fictional sponsor of flight CG 218. The people and physical handoff are staged. No wallet, funds or credentials are needed. The 60-second video is a captioned sequence of public-site screenshots; the cafe decoded a QR image in a separate browser session, not a physical camera.

1. **Claim my pack** reserves 1 test CKB for up to two minutes. Look for `Received` at the cafe and `Inflight` at the sponsor. This is not payment.
2. On one phone, choose **Release at counter** and confirm. Or open the cafe scanner on a second device and scan **Show pickup QR** at handoff. Anyone with the QR can release this payment. Never publish it.
3. Open the full receipt. **Recheck both nodes** fetches fresh invoice and payment statuses through our server for that hash. Look for `Paid` / `Success` and the measured balance changes. Share the receipt, not the QR. This is server-reported evidence, not an independent cryptographic proof. The CKB explorer shows channel funding, not individual Fiber payments.
4. For the other outcome, choose **New pass**, claim again, then **Boarding started — cancel**. `Cancelled` / `Failed` is the expected pair: nothing settled.

Up to 10 demo reservations can be active together. The cafe shows the active queue and up to 20 previous reservations. When reservations overlap, receipts omit channel-wide balance changes and use the matching invoice and payment statuses instead. The limits are 30 claims per network address and 100 globally per rolling hour, with 300 claims total over the lifetime of the demo database. Cancellations and failed attempts still count once admitted. If busy, wait for availability or inspect a linked receipt. If the nodes are down, claims stop; there is no simulation fallback. After two minutes the server requests cancellation and waits for confirmation; an uncertain network result may take longer.

## End-to-end public testnet evidence

Frozen captures of the two separate hosted runs above, measured on both real nodes:

- **Paid pickup** [`4777cceb`](evidence/public-pickup.json): release key scanned once in a separate browser session — `Paid` / `Success`, sponsor **398 → 397** test CKB, cafe **2 → 3**, zero fee. Scanning the same QR image again produced **Already redeemed**; balances stayed at 397 / 3 — no second payment.
- **Cancellation** [`00a62a4d`](evidence/public-cancellation.json): boarding cancellation before pickup — `Cancelled` / `Failed`, deltas exactly zero, sponsor/cafe unchanged at **397 / 3**.

### Older private runs (pre-launch, loopback nodes)

These three records predate the public gateway and were captured on the private two-node
preview. They are kept for history; the public runs above are the current evidence:

- `48dddcac`: wrong key rejected, then QR pickup paid 1 test CKB — sponsor 400 → 399, cafe 0 → 1. [JSON](evidence/testnet-pickup.json)
- `075d7440`: boarding cancelled a separate hold; both balances unchanged at 399 / 1. [JSON](evidence/testnet-cancellation.json)
- `29e62838`: dismissing the confirmation kept the hold; confirming moved 1 test CKB (399/1 → 398/2); scanning the same QR afterwards showed Already redeemed without a second payment. [JSON](evidence/testnet-counter.json)

### Videos

- **`TarmacHold-live.mp4` (current)** — 60-second captioned sequence of public-site screenshots from the hosted runs above.
- `TarmacHold-testnet.mp4` (**older, private**) — 60-second captioned screenshots from the earlier private two-node preview.
- `TarmacHold-demo.mp4` (**legacy**) — 90 seconds: the first 30s are the browser simulation walkthrough, then private testnet proof.

## Local simulation (default, not the hosted build)

The original hackathon walkthrough is a browser simulation with the same state machine.
It is separate from the hosted testnet site:

```sh
# Node 20+; browser tests also need a local Chrome installation
npm ci
npm run build
npm start
# open http://127.0.0.1:4180/tarmachold/
```

Simulation mode is the default locally and is always explicit in the UI ("Simulation · no funds
move"). It replays the exact state machine of the real Fiber hold-invoice flow —
approve → reserve → held → settle/cancel — with deterministic outcomes persisted in a
local SQLite file, so refreshes and restarts resume where you left off. No real nodes are
involved and no funds move. A simulation is not evidence that a live network did the work.

The demo is split into three perspectives with their own URLs, not role pills:
the **sponsor desk** (`?view=sponsor`, the default), the **passenger pass**
(`?trip=…&view=passenger`) and the **cafe counter** (`?view=cafe`, which also works
with no trip as an unlinked scanner). The sponsor desk links open the passenger pass and
the cafe counter in new windows on the same machine — that is the demo. localhost does
not exist on a second physical phone; using one needs HTTPS hosting, which is separate.

The passenger step creates a random 32-byte release key in the browser (WebCrypto); only
its SHA-256 hash is sent to the server. The pickup QR carries the key — scan it with the
cafe camera/upload scanner in a second window, or use "Simulate cafe scan" (simulation
only), which passes the exact QR payload through the same validation path.

The sponsor desk shows a **Payment network** rail (mode, node/channel status, numbered
steps) and a **Recent transactions** ledger: the last 8 real reservations for the current
mode — never invented rows. Rows open a read-only dialog with the payment hash and
observed node states; release keys never appear anywhere in it.

The static walkthrough build for plain hosting is separate again:

```sh
npm run build:public   # vite walkthrough build into dist-public/ (leaves dist/ intact)
npm run test:public    # isolated preview + browser smoke of the static build
```

## Tests and smoke evidence

```sh
npm test                  # node:test state machine + mocked fiber contract tests
node scripts/smoke.mjs    # playwright: desktop/mobile/reduced-motion flows, screenshots
npm run test:live         # playwright smoke of the live passenger build against a fixture gateway
```

Tests never touch real nodes or the network: the live adapter is exercised over loopback
HTTP against in-process mock fnn nodes that assert exact v0.10.1 wire params, and the
live smoke uses an isolated fixture, never the public payment service.

## Live mode (private, two-node testnet only)

Live mode is for a private operator running **two distinct loopback fnn v0.10.1 nodes**
(sponsor + cafe) on CKB testnet, connected by a single dedicated direct native-CKB channel:

```sh
TH_MODE=fiber \
TH_SPONSOR_RPC=http://127.0.0.1:8227 \
TH_CAFE_RPC=http://127.0.0.1:8228 \
npm start
```

- Both RPC URLs must be loopback `http://` and distinct. The server **fails closed**
  (refuses to start) without them; there is no UI toggle and no silent fallback to simulation.
- **Locked by default:** live approve/reserve/settle/cancel actions return 403 unless
  `TH_ENABLE_TESTNET=yes` is set explicitly. In locked mode the server performs no
  background reconciliation or dispatch at all — it is a read-only evidence preview.
  `GET /tarmachold/api/network` reports verified-node status, shared-channel readiness
  (both nodes must report the same single private direct channel, `ChannelReady` and
  enabled, with an identical witnessed funding outpoint) plus measured channel balances
  in decimal test CKB — never fabricated. Before any live send, the service re-verifies
  the same ready-channel shape or refuses with `no-direct-channel`.
- The network rail's **invoice check** verifies that a specific previously created,
  never-paid signed invoice (hash supplied via `TH_CHECK_HASH`) is observed `Cancelled`
  on the cafe node with a valid signature — evidence the nodes are genuine, **not**
  evidence of settlement. Channel funding transactions are on-chain; Fiber payments are
  off-chain — they are different records and the UI labels them separately.
- `TH_OTHER_PREVIEW` may point at the other local preview (loopback URLs only) to show
  cross-links ("View real testnet ↗" / "Try walkthrough ↗").
- APIs are loopback-only: non-loopback Host headers are rejected.
- This is a **single-tenant local demo desk**: there is no production authentication on
  any view or API.
- At each reservation the server validates: both nodes report the CKB testnet genesis hash
  with distinct pubkeys; the cafe invoice is a signed Fibt invoice for exactly 1 test CKB
  (`0x5f5e100`) with the bound payment hash, exactly one `sha256` hash-algorithm attribute,
  the cafe pubkey as payee, expiry `0x384`, and no UDT script. Anything else is rejected
  **before** any payment is sent.
- `send_payment` is capped (`max_fee_amount 0x186a0`, `timeout 0x258`). An acknowledgement is
  never treated as finality: states are only advanced after independent reconciliation of
  cafe `get_invoice` and sponsor `get_payment`. Lost responses are never re-sent — the order
  stays in a checking state and reconciles after restart.
- Cancellation is only final when the payment verifiably failed with a cancellation reason.
  Without that proof the order remains in checking.
- Channel balance deltas are measured on the single shared native channel before/after and
  reported as decimal strings when known — never fabricated.

## Real testnet demo (private, enabled preview)

With a private two-node testnet setup (two isolated loopback fnn nodes connected by
one private direct channel — never a public host):

```sh
TH_PORT=4181 TH_MODE=fiber \
TH_SPONSOR_RPC=http://127.0.0.1:8227 TH_CAFE_RPC=http://127.0.0.1:8228 \
TH_OTHER_PREVIEW=http://127.0.0.1:4180 TH_ENABLE_TESTNET=yes npm start
# http://127.0.0.1:4181/tarmachold/
```

Example ports only — use your own private loopback endpoints. This is how the older
private evidence was produced. The hosted pass uses the restricted gateway instead.

The three views are the same as simulation — sponsor desk (default), passenger pass
(`?trip=…&view=passenger`), cafe counter (`?view=cafe`). On one screen you do not need
a camera: the passenger shows the pickup QR and uses **Release at counter** (an explicit
confirmation button, labelled as the one-screen shortcut) which runs the exact same
validated settle path as a cafe scan. A separate cafe window with camera/QR-image upload
still works unchanged.

Caveats: test CKB is worthless but transactions are genuine; run them deliberately, one
at a time. Channel funding is on-chain, pickups move test CKB off-chain inside the
channel — different records.

## Limits — read before believing anything

- **What is mocked:** in the local default demo, the financial operations — nodes, invoices,
  channel and balances are simulated, while the interface and state machine are the
  real ones. Mock values are labeled MOCK in the Fiber details panel. The hosted public
  pass is the opposite: real testnet nodes with no simulation fallback.
- The sponsor/passenger/cafe views are a walkthrough convenience on a single-tenant
  local server, **not production authentication**. Anyone with the order link can act on it.
- The release key lives in the passenger browser's sessionStorage. A copied pickup QR or a
  compromised phone can spend it — this proves presentation of the secret, not identity or
  physical delivery.
- No flight data feed adjudicates eligibility; CG 218 Lagos–Abuja is a fictional trip.
  Nothing here is airline compensation, insurance, or a waiver of passenger rights.
- Production would need merchant-operated endpoints, local currency settlement,
  ongoing liquidity management, support, and legal review. The demo has one funded testnet channel.

## Hosted build and operator setup

Node 20+, npm and Chrome for browser checks:

    npm ci
    npm run build:live
    npm test
    npm run test:live

Smoke tests use an isolated fixture, not the public payment service. Serve only `dist-live/` at `/tarmachold/` over HTTPS. Run exactly one `npm run start:live` process, with its own durable private `TH_DATA_DIR` outside the web tree and `TH_PORT` for the loopback listener. Configure `TH_PUBLIC_ORIGIN` (HTTPS origin without path), `TH_SPONSOR_RPC` and `TH_CAFE_RPC` (distinct private loopback HTTP nodes), `TH_SPONSOR_KEY` and `TH_CAFE_KEY` (compressed **public** node IDs, lowercase, no 0x, never private keys), `TH_CHANNEL_ID` (0x-prefixed private direct channel ID), and `TH_ENABLE_TESTNET=no` for initial checks. Set it to `yes` only for an intentionally funded, dedicated testnet demo. Do not share this channel with another writer. Disabled mode rejects new public writes; reconciliation and deadline cleanup continue for existing orders.

Proxy only `/tarmachold/live/*` to this listener, preserving the full path. Force `Host: 127.0.0.1` and overwrite `X-TH-Client` with the actual peer IP, never a client-supplied header. Preserve the browser's Origin, disallow cross-origin access, cap request bodies at 1024 bytes, disable caching and avoid request-body logs. Do not proxy `/api`, expose the local operator server, or forward node RPCs. Receipts and balances are public. The gateway stores a salted digest of the address for rate limiting and clears expired digests at the next admission. Hold the same database across restarts to preserve caps and history.

## Optional static simulation (not the hosted build)

The legacy public walkthrough site is a fully static build — no server endpoints, no
secrets, no backend of any kind. Serve only `dist-public/` under `/tarmachold/` over
HTTPS. The simulation runs entirely in the browser (exact TripService + SimFiber,
persisted per browser profile in localStorage, coordinated across tabs with Web Locks).

## Development

`npm run dev` starts Vite dev mode; it proxies `/tarmachold/api` to the node server, so run
`npm start` alongside it. The local simulation server is `npm run build && npm start`;
the hosted build is `npm run build:live` into `dist-live/`; the legacy static walkthrough
is `npm run build:public` into `dist-public/`.

## Source map

- [`src/live.js`](src/live.js) — hosted passenger pass, cafe view and public receipt UI
- [`src/counter.js`](src/counter.js) — cafe QR scanner (camera + image upload)
- [`src/flight.js`](src/flight.js) — shared boarding-pass flight artwork
- [`public.mjs`](public.mjs) — restricted public gateway entrypoint
- [`server/public.mjs`](server/public.mjs) — public claim/settle/cancel/receipt/check endpoints, rate limits, caps
- [`server/service.mjs`](server/service.mjs) — hold-invoice order state machine
- [`server/store.mjs`](server/store.mjs) — SQLite persistence
- [`server/fiber.mjs`](server/fiber.mjs) — real and simulated Fiber adapters
- [`server/network.mjs`](server/network.mjs) — node/channel observation and readiness
- Legacy walkthrough UI: `src/main.js`, `src/walkthrough.js`, `server.mjs`; tests in `test/`.
