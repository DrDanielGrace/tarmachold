# TarmacHold

**The passenger holds the release key.** When a flight is delayed, a sponsor covers a snack
pack at the gate cafe. The cafe can see funds are *held* before handing anything over. The
passenger releases payment at the counter with a one-time QR — no wallet, no account, no
personal funds. If boarding starts first, the hold is cancelled and nobody pays.

Built on Fiber Network (CKB) hold invoices. This repository is a hackathon demonstration,
not a production system.

**[Judge guide](JUDGES.md)** · [Try the browser walkthrough](https://hackathon.creativegrace.tech/tarmachold/) · [90-second demo + testnet proof](https://hackathon.creativegrace.tech/tarmachold/TarmacHold-demo.mp4) · [60-second testnet proof](https://hackathon.creativegrace.tech/tarmachold/TarmacHold-testnet.mp4) — both videos are deployed with the site

The public website is a **simulation**. Open the sponsor, passenger and cafe in separate tabs of the same browser profile. Approve once, open the passenger pass, claim, show the QR and use **Simulate cafe scan** or scan the image in the cafe tab. Try boarding cancellation on a new trip. Open a recent row for details. Simulated history stays on this browser, not on a shared server. The video and evidence files document separate real CKB testnet runs.

## Run the demo (simulation, default)

Requires Node 20+. Browser tests also need a local Chrome installation.

```sh
npm ci
npm run build
npm start
# open http://127.0.0.1:4180/tarmachold/
```

Simulation mode is the default and is always explicit in the UI ("Simulation · no funds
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

## Tests and smoke evidence

```sh
npm test                  # node:test state machine + mocked fiber contract tests
node scripts/smoke.mjs    # playwright: desktop/mobile/reduced-motion flows, screenshots
```

Tests never touch real nodes or the network: the live adapter is exercised over loopback
HTTP against in-process mock fnn nodes that assert exact v0.10.1 wire params.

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

Example ports only — use your own private loopback endpoints. This is how the frozen
evidence was produced; it is not part of the public static site.

The three views are the same as simulation — sponsor desk (default), passenger pass
(`?trip=…&view=passenger`), cafe counter (`?view=cafe`). On one screen you do not need
a camera: the passenger shows the pickup QR and uses **Release at counter** (an explicit
confirmation button, labelled as the one-screen shortcut) which runs the exact same
validated settle path as a cafe scan. A separate cafe window with camera/QR-image upload
still works unchanged.

Caveats: test CKB is worthless but transactions are genuine; run them deliberately, one
at a time. Channel funding is on-chain, pickups move test CKB off-chain inside the
channel — different records. Live evidence from the first real pickup and a hold
cancellation is frozen in `evidence/testnet-pickup.json` and
`evidence/testnet-cancellation.json`.

[Watch the 60-second walkthrough](evidence/TarmacHold-testnet.mp4). This is a captioned
sequence of screenshots from local browsers connected to the testnet nodes, not a
continuous screen recording. The flight, roles and physical pickup are staged. The
Fiber holds, payments and cancellation used real test CKB. No mainnet funds were used.

- `48dddcac`: wrong key rejected, then QR pickup paid 1 test CKB.
- `075d7440`: boarding cancelled a separate hold. Both balances were unchanged.
- `29e62838`: dismissing the confirmation kept the hold. Confirming moved 1 test CKB;
  scanning the same QR afterwards showed Already redeemed without a second payment.
  See [both nodes' observations](evidence/testnet-counter.json). The QR is masked in the video.

## Limits — read before believing anything

- **What is mocked:** in the default demo, the financial operations — nodes, invoices,
  channel and balances are simulated, while the interface and state machine are the
  real ones. Mock values are labeled MOCK in the Fiber details panel.
- The sponsor/passenger/cafe views are a walkthrough convenience on a single-tenant
  local server, **not production authentication**. Anyone with the order link can act on it.
- The release key lives in the passenger browser's sessionStorage. A copied pickup QR or a
  compromised phone can spend it — this proves presentation of the secret, not identity or
  physical delivery.
- No flight data feed adjudicates eligibility; CG 218 Lagos–Abuja is a fictional trip.
  Nothing here is airline compensation, insurance, or a waiver of passenger rights.
- Real deployment needs: merchant Fiber endpoint operations, local currency settlement,
  channel funding/liquidity, support, and legal review. None of that exists here.

## Deployment

The public site is a fully static build — no server endpoints, no secrets, no
backend of any kind:

```sh
# Node 20+
npm ci
npm run build:public   # vite walkthrough build into dist-public/ (leaves dist/ intact)
npm run test:public    # isolated preview + browser smoke of the static build
```

Serve only `dist-public/` under `/tarmachold/` over HTTPS. The simulation runs
entirely in the browser (exact TripService + SimFiber, persisted per browser
profile in localStorage, coordinated across tabs with Web Locks). The real-testnet
video is copied into the build as `TarmacHold-testnet.mp4`.

## Development

`npm run dev` starts Vite dev mode; it proxies `/tarmachold/api` to the node server, so run
`npm start` alongside it. The local node server is `npm run build && npm start`; the public
site is the static `npm run build:public` output.
