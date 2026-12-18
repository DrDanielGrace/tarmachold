# Running TarmacHold

If you just want to try a pickup, [use the hosted pass](https://hackathon.creativegrace.tech/tarmachold/). You don’t need to install anything. The [slides](https://hackathon.creativegrace.tech/tarmachold/?slides=1) and [video](https://www.youtube.com/watch?v=kAq_Bt-UMHg) don’t use a reservation.

The code supports three ways to test it. The difference matters:

| What you want to do | What to run | What moves |
| --- | --- | --- |
| Walk through the airline desk, passenger pass and café locally | `npm run build` then `npm start` with no Fiber environment variables | Nothing. This is a simulation. |
| Check your own pair of testnet nodes with the desk UI | The private preview below | Test CKB only when you enable it |
| Serve the passenger-first site with automatic approval | `npm run build:live` and a separate `npm run start:live` gateway | Test CKB on one dedicated channel |

## Run the local walkthrough

Install Node.js 20 or later, npm and Google Chrome for the browser tests. Run these commands from the repository root:

```sh
npm ci
npm run build
npm start
```

Open [the airline desk](http://127.0.0.1:4180/tarmachold/). Approve a pack and use the links on the desk to open the passenger pass and café in separate tabs. The desk is called the sponsor in the code. The local server stores simulated orders in SQLite. Closing the tab doesn’t reset that database.

`npm run dev` starts Vite and forwards `/tarmachold/api` to the local server. Keep `npm start` running in another terminal. These local screens have no production authentication. Don’t expose the desk to the internet.

## Run the checks

```sh
npm test
npm run build:live
npm run test:live
```

The automated tests use local fixtures. They cover invoice checks, concurrent reservations, lost responses, expiry and repeat attempts. The browser test runs the passenger build against a local replacement for the gateway. It doesn’t spend a public claim or prove a real transfer. See [the recorded testnet runs](#recorded-runs) for that.

For the desk walkthrough, run `npm run build` then `node scripts/smoke.mjs`. The older browser-only simulation uses `npm run build:public` then `npm run test:public`. Its output is `dist-public/`, not the live site. It uses local storage and Web Locks. Give it a separate origin if you serve it.

## Check your own Fiber nodes

Use two distinct [fnn v0.10.1](https://github.com/nervosnetwork/fiber/releases/tag/v0.10.1) nodes on CKB testnet, each with its own keys. Follow the [Fiber setup documentation](https://www.fiber.world/docs/) and [hold invoice guide](https://www.fiber.world/docs/build/hold-invoice). Fund with test tokens only. Connect the peers, open one private direct native CKB channel with funds on the airline side, and wait until both sides report `ChannelReady`.

Keep both JSON-RPC interfaces private. The app accepts distinct HTTP loopback URLs only. The ports below are examples for your own machine. Build the desk with `npm run build` first.

```sh
TH_PORT=4181 TH_MODE=fiber TH_ENABLE_TESTNET=no \
TH_SPONSOR_RPC=http://127.0.0.1:8227 \
TH_CAFE_RPC=http://127.0.0.1:8228 \
npm start
```

Open [the locked preview](http://127.0.0.1:4181/tarmachold/). Check the node identities, balances and channel funding on the payment panel. `GET /tarmachold/api/network` reports the network status. A previously cancelled invoice can be checked with `TH_CHECK_HASH`. That check alone does not show that any payment settled. `TH_OTHER_PREVIEW` optionally links to a second local preview.

When you’re ready to send test tokens, stop the locked preview and restart it with `TH_ENABLE_TESTNET=yes`. Keep this desk private and run one order at a time. The desk has a five-minute hold window. The public pass uses two minutes. The locked desk doesn’t check active payments in the background. Don’t run the desk and public gateway against the same channel.

## Host the passenger site

Build with `npm run build:live`. Serve only `dist-live/` at `/tarmachold/` over HTTPS, including `appearance.js` and the hashed assets. Start one `npm run start:live` process with the following settings outside the repository:

| Setting | Value |
| --- | --- |
| `TH_PUBLIC_ORIGIN` | HTTPS origin without a path or trailing slash |
| `TH_PORT` | Local gateway port, default `4182` |
| `TH_DATA_DIR` | Persistent private directory outside the web root. Keep `public.sqlite` across restarts to preserve receipts and counters. |
| `TH_SPONSOR_RPC`, `TH_CAFE_RPC` | Separate HTTP loopback endpoints for the airline and café |
| `TH_SPONSOR_KEY`, `TH_CAFE_KEY` | Compressed **public** node IDs, lowercase hex without `0x`. Never use private keys. |
| `TH_CHANNEL_ID` | The dedicated direct channel ID, 32 bytes in hex prefixed with `0x` |
| `TH_ENABLE_TESTNET` | Start with `no`. Use `yes` only when you want to accept testnet requests. |

The gateway listens on `127.0.0.1`. Proxy only `/tarmachold/live/*`, preserving the full path. Set `Host` to `127.0.0.1`, overwrite `X-TH-Client` with the actual client IP and keep the browser’s `Origin`. Don’t trust a client-supplied IP header. Limit request bodies to 1,024 bytes. Disable caching and request-body logs on this route. Don’t expose `/api`, the desk or node controls.

Check `/tarmachold/live/board` through the proxy. Look for verified nodes and a ready channel before enabling claims. Even with public writes disabled, the gateway continues checking pending orders and deadlines. If a node goes offline, the public site stops accepting claims rather than simulating a result.

### Limits and failure handling

- One pack costs exactly 1 test CKB. The gateway checks both node identities, the channel, available funds and the signed invoice. The `Fibt` invoice must match the café, amount, payment hash, SHA-256 setting and expiry. It cannot specify a custom token.
- The passenger has two minutes from dispatch. That deadline is separate from the invoice expiry. The adapter sets `expiry` to `0x384`, `max_fee_amount` to `0x186a0` and `timeout` to `0x258`. A lost response doesn’t extend the pickup window.
- The public demo accepts up to 10 active reservations, 30 claims per network address and 100 overall per rolling hour, and 300 admitted attempts over the database lifetime. Failed and cancelled attempts count once admitted. Repeating a claim with the same payment and cancellation hashes returns the existing order. The café history shows up to 20 previous reservations.
- SQLite records the payment attempt before sending. If the response is uncertain, the service checks `get_invoice` and `get_payment` for the same hash rather than sending again. A cancellation requires matching node states and a cancellation reason. For an isolated payment the balances must also be restored. When orders overlap, the service checks the channel but omits individual balance changes.
- The browser generates a random 32-byte release key and a separate cancellation token. They stay in session storage until needed. A copied QR can release payment. Keep the tab open and don’t log, publish or screen-record the QR. Public receipts identify the payment by hash and don’t contain either secret.

## Recorded runs

The [public pickup](evidence/public-pickup.json) and [public cancellation](evidence/public-cancellation.json) include the before and after observations. Balance fields are in shannons. Divide by 100,000,000 for CKB. The [judge guide](JUDGES.md) explains the results.

Earlier private tests covered [a pickup](evidence/testnet-pickup.json), [a wrong key and cancellation](evidence/testnet-cancellation.json) and [the one-screen option](evidence/testnet-counter.json). The MP4s in [evidence](evidence/) are older clips. `TarmacHold-live.mp4` uses public testnet screenshots, `TarmacHold-testnet.mp4` shows the private preview, and `TarmacHold-demo.mp4` starts with a simulation. The submitted walkthrough is [on YouTube](https://www.youtube.com/watch?v=kAq_Bt-UMHg).

## Where the code lives

- [Passenger, café and receipts](src/live.js), [scanner](src/counter.js), [boarding pass](src/flight.js), [appearance](public-live/appearance.js) and [slides](src/slides.js)
- [Gateway startup and channel checks](public.mjs) and [public routes and limits](server/public.mjs)
- [Order states and settlement](server/service.mjs), [SQLite storage](server/store.mjs), [Fiber adapters](server/fiber.mjs) and [network checks](server/network.mjs)
- [Local server](server.mjs), [desk](src/main.js), [browser simulation](src/walkthrough.js), [tests](test/) and [live UI checks](scripts/smoke-live.mjs)
