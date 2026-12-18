# TarmacHold | Judge guide

**Team:** TarmacHold - [Daniel Grace](https://github.com/DrDanielGrace), solo builder (product, design and engineering). AI tools assisted development and testing. This is a new hackathon prototype, not an airline service.

[Try the passenger pass](https://hackathon.creativegrace.tech/tarmachold/) | [60-second public testnet demo](https://hackathon.creativegrace.tech/tarmachold/TarmacHold-live.mp4) | [Cafe scanner](https://hackathon.creativegrace.tech/tarmachold/?view=cafe) | [Source and setup](README.md) | [Rules](https://talk.nervos.org/t/11371/1)

## The pitch

A Lagos passenger is waiting through a 135-minute delay. CG Airlines, a fictional airline, will cover coffee and puff-puff, but boarding might start before pickup. TarmacHold lets a cafe see that funds are held before serving. The traveler controls release without installing a wallet. If boarding starts first, cancel the hold instead of paying for an unused voucher.

## Try it without credentials

The hosted pass uses real Fiber hold invoices on CKB testnet — not a simulation, not mainnet. CG Airlines covers each pack automatically; you never need funds, a wallet or a login.

1. Open the [passenger pass](https://hackathon.creativegrace.tech/tarmachold/) and choose **Claim my pack**. This reserves 1 test CKB for up to two minutes — a hold, not a payment.
2. On one phone, choose **Release at counter** and confirm. Or open the [cafe scanner](https://hackathon.creativegrace.tech/tarmachold/?view=cafe) on a second device and scan **Show pickup QR**. The QR carries the release key: never publish it.
3. Open the full receipt and choose **Recheck both nodes** — fresh `Paid` / `Success` statuses for the same hash, plus the measured balance movement. Share the receipt link, not the QR.
4. For the other outcome, choose **New pass**, claim again, then **Boarding started — cancel**. `Cancelled` / `Failed` means nothing settled.

Up to four demo reservations can be active together. The cafe shows the active queue and up to 20 previous reservations. When reservations overlap, receipts omit channel-wide balance changes and use the matching invoice and payment statuses instead. If the slots are busy the page keeps checking and you can inspect a linked receipt meanwhile. If the nodes are down, claims stop — there is no simulation fallback. CG 218, the sponsor, the people and the physical handoff are staged.

Recorded evidence, measured on the live public service: [paid receipt](https://hackathon.creativegrace.tech/tarmachold/?proof=0x4777cceb037ba9b0a79fc7db8ebfd3823ac97a9e37e874a05915dba80786c44c) and [cancelled receipt](https://hackathon.creativegrace.tech/tarmachold/?proof=0x00a62a4d7552ea203f9f3a290e8fe353fad98d2d670c97e59671319eb74b9a19). The [legacy 90-second video](https://hackathon.creativegrace.tech/tarmachold/TarmacHold-demo.mp4) is older material: its first 30 seconds are the browser simulation walkthrough, the rest private testnet proof. The earlier 60-second `TarmacHold-testnet.mp4` is also an older private run; the current video is `TarmacHold-live.mp4`.

## What Fiber does

A database can mark a voucher used. The Fiber hold makes transfer between the two nodes depend on a value generated in the passenger's browser. The browser sends the SHA-256 fingerprint, not the release key, when reserving. The cafe creates a signed `Fibt` hold invoice for 1 test CKB. The sponsor verifies the terms before sending. The app waits for `Received` at the cafe and `Inflight` at the sponsor. The QR or a confirmed one-screen release supplies the key for settlement. Acknowledgement alone is not final payment.

The [funding transaction](https://pudge.explorer.nervos.org/transaction/0x81a91a6495c79db0f2ecf01c150f8fa62ca83d82f82d045ddf04ef1b12fc6e33) is on CKB testnet. Individual payments are off-chain. The linked JSON files are captured node observations, not independently signed proofs. Balances are local to each side of one private direct channel. 100,000,000 shannons = 1 CKB.

### Current public runs (hosted service)

| Order | Check | Sponsor / cafe (test CKB) |
| --- | --- | --- |
| [4777cceb](evidence/public-pickup.json) | QR image decoded in a separate browser session; Paid / Success. Second scan rejected Already redeemed — no extra movement. | 398 / 2 to 397 / 3 |
| [00a62a4d](evidence/public-cancellation.json) | Boarding cancellation before pickup; Cancelled / Failed, deltas exactly zero. | 397 / 3 unchanged |

### Older private runs (pre-launch loopback nodes)

| Order | Check | Sponsor / cafe (test CKB) |
| --- | --- | --- |
| [48dddcac](evidence/testnet-pickup.json) | Wrong key rejected; correct QR produced Paid / Success | 400 / 0 to 399 / 1 |
| [075d7440](evidence/testnet-cancellation.json) | Wrong key rejected at cafe node; Cancelled / Failed (InvoiceCancelled), no outstanding hold | 399 / 1 unchanged |
| [29e62838](evidence/testnet-counter.json) | Dismissal left the hold intact. Confirmed release paid once; repeat scan warned Already redeemed. | 399 / 1 to 398 / 2, then unchanged |

Source map: [live passenger/cafe/receipt UI](src/live.js), [cafe QR scanner](src/counter.js), [public gateway](public.mjs), [public endpoints and rate limits](server/public.mjs), [order state machine](server/service.mjs), [SQLite persistence](server/store.mjs), [real and simulated adapters](server/fiber.mjs), [channel observations](server/network.mjs), [tests](test/). See [run and test instructions](README.md) for commands and example configuration.

For independent live testing, use two distinct [fnn v0.10.1](https://github.com/nervosnetwork/fiber/releases/tag/v0.10.1) nodes with their own keys on CKB testnet and private loopback RPCs. Follow the [Fiber documentation](https://www.fiber.world/docs/) and [hold invoice guide](https://www.fiber.world/docs/build/hold-invoice). Fund with test tokens only. Connect the peers and open a single private native CKB channel with sponsor liquidity. Wait for both sides to report `ChannelReady`. Start in the README's locked mode to check identities and funding, then explicitly enable testnet actions. Repeat pickup and cancellation, checking both node statuses and balance changes. Never expose node controls. Operator infrastructure, credentials, private databases and live pickup codes are deliberately excluded; no hosted service is needed to run the code locally.

## Buyer, market and validation

Start with a corporate travel agency helping its own customers at one Lagos gate, not an airline-wide rollout. The desk wants to account for used benefits, the cafe wants confidence before serving, and the traveler wants a quick pickup before boarding.

- The [Nigeria Civil Aviation Authority FAQ](https://ncaa.gov.ng/faqs/) discusses refreshments after a two-hour domestic delay. This motivates the scenario, not a legal conclusion. The sponsor chooses to help; the product does not decide eligibility, replace statutory rights, offer insurance or require a waiver.
- [NBS 2021 domestic air transport data](https://www.nigerianstat.gov.ng/pdfuploads/Air%20Transport%20Data%202021.pdf) reports 6,472,741 domestic passenger departures nationwide, including 2,010,144 from Lagos. This historical count is not current demand, unique travelers, delayed departures or Lagos-Abuja traffic. Reachable volume depends on partner bookings affected by eligible delays, cafe opening hours, capacity and pickup rate. We have no defensible market-share estimate yet.
- [iCoupon's IndiGo announcement](https://www.icoupon.com/icoupon-partners-with-indigo/) describes boarding-pass redemption and consolidated billing. One scan may be simpler. Our hypothesis is that smaller independent cafes value seeing conditional funds before release enough to justify an extra step. A paper voucher or ordinary prepaid card may still be cheaper.
- **Validation so far:** internal browser and network tests, not customer adoption. Builder feedback led to separate role links and a visible transaction ledger. No independent user interviews, signed partners, measured willingness to pay or revenue are claimed. The next test is to observe five travelers using the pass without coaching and interview a desk operator and cafe manager about their last disruption. Record completions, time, mistakes and objections. Compare with their current voucher process.

## Distribution, economics and roadmap

Approach one agency operations lead and one cafe manager. Offer a supervised trial for a single fixed pack. Send the pass through the agency's existing disruption message, train counter staff and reconcile the shift with the desk. A repeat order from the buyer, fewer reconciliation disputes and a fast pickup are stronger signals than demo clicks.

Test a sponsor fee per completed pickup, with no fee for unused holds. An illustrative 100 offers x 40% redemption x NGN 100 = NGN 4,000 gross fees before costs, not observed sales or a forecast. Food is funded separately. Account for merchant support, channel liquidity, routing, conversion and hosting before judging margin. A direct testnet route with zero fees does not predict production costs.

1. Validate the workflow and who pays for food prepared before cancellation. Stop or simplify if the extra step outweighs the benefit.
2. Before real use, add authenticated roles, entitlement checks, secure recovery for lost phones, merchant controls and dispute handling. A copied QR can release a payment; the prototype proves presentation of a key, not identity or delivery. Uncertain payments remain pending rather than being resent.
3. Obtain Nigerian payments, consumer protection and privacy advice, establish compliant local-currency settlement and merchant support, then test a second cafe and routed liquidity. There is no live airline feed, production money or multi-hop pilot today.
