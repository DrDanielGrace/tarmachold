# TarmacHold | Judge guide

**Team:** TarmacHold - [Daniel Grace](https://github.com/DrDanielGrace), solo builder (product, design and engineering). AI tools assisted development and testing. This is a new hackathon prototype, not an airline service.

[Try it](https://hackathon.creativegrace.tech/tarmachold/) | [90-second demo](https://hackathon.creativegrace.tech/tarmachold/TarmacHold-demo.mp4) | [Source and setup](README.md) | [Rules](https://talk.nervos.org/t/11371/1)

## The pitch

A Lagos passenger is waiting through a 135-minute delay. A travel desk will cover coffee and puff-puff, but boarding might start before pickup. TarmacHold lets a cafe see that funds are held before serving. The traveler controls release without installing a wallet. If boarding starts first, cancel the hold instead of paying for an unused voucher.

## Try it without credentials

1. In a current browser, choose **Approve refreshment**. Leave the sponsor tab open. Approval alone does not start payment.
2. Use **Open passenger pass** in the same browser profile. Choose **Claim my pack**, then **Show pickup QR**. This is a reservation, not a payment.
3. Choose **Simulate cafe scan**, or open **Open cafe** from the sponsor tab and use a QR image from the passenger tab. The barcode carries the release key: never publish it. Check the receipt and the sponsor's **Recent transactions** row.
4. Start a new trip, approve and claim again. Select **Boarding started - cancel** before release. Compare the two outcomes. A different browser profile has its own history.

The public build runs the UI, QR generation and decoding, timers and order logic in the browser. It simulates both nodes and balances. The flight, sponsor, cafe, people and physical handoff are staged. The video starts with this interactive walkthrough; at 0:30 it switches to captioned screenshots of separate real Fiber testnet runs. No login or test funds are needed to judge the hosted flow.

## What Fiber does

A database can mark a voucher used. The Fiber hold makes transfer between the two nodes depend on a value generated in the passenger's browser. The browser sends the SHA-256 fingerprint, not the release key, when reserving. The cafe creates a signed `Fibt` hold invoice for 1 test CKB. The sponsor verifies the terms before sending. The app waits for `Received` at the cafe and `Inflight` at the sponsor. The QR or a confirmed one-screen release supplies the key for settlement. Acknowledgement alone is not final payment.

The [funding transaction](https://pudge.explorer.nervos.org/transaction/0x81a91a6495c79db0f2ecf01c150f8fa62ca83d82f82d045ddf04ef1b12fc6e33) is on CKB testnet. Individual payments are off-chain. The linked JSON files are captured node observations, not independently signed proofs. Balances are local to each side of one private direct channel. 100,000,000 shannons = 1 CKB.

| Order | Check | Sponsor / cafe (test CKB) |
| --- | --- | --- |
| [48dddcac](evidence/testnet-pickup.json) | Wrong key rejected; correct QR produced Paid / Success | 400 / 0 to 399 / 1 |
| [075d7440](evidence/testnet-cancellation.json) | Wrong key rejected at cafe node; Cancelled / Failed (InvoiceCancelled), no outstanding hold | 399 / 1 unchanged |
| [29e62838](evidence/testnet-counter.json) | Dismissal left the hold intact. Confirmed release paid once; repeat scan warned Already redeemed. | 399 / 1 to 398 / 2, then unchanged |

Source map: [UI and QR](src/main.js), [hosted store](src/walkthrough.js), [HTTP service](server.mjs), [order transitions](server/service.mjs), [SQLite persistence](server/store.mjs), [real and simulated adapters](server/fiber.mjs), [channel observations](server/network.mjs), [tests](test/). See [run and test instructions](README.md) for commands and example configuration.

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
