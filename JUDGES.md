# TarmacHold | A quick guide for judges

I’m [Daniel Grace](https://github.com/DrDanielGrace). I built TarmacHold solo for this hackathon. I handled product, design and engineering, with AI assistance for development, testing and documentation.

[Watch my demo](https://www.youtube.com/watch?v=kAq_Bt-UMHg) · [View the slides](https://hackathon.creativegrace.tech/tarmachold/?slides=1) · [Open the pass](https://hackathon.creativegrace.tech/tarmachold/) · [See the code and setup](SETUP.md)

## If you only have a minute

Open the [passenger pass](https://hackathon.creativegrace.tech/tarmachold/) and tap **Claim my pack**. Now open the [café counter](https://hackathon.creativegrace.tech/tarmachold/?view=cafe) in a second tab. Find the matching reference. The café knows the money is on hold, but it hasn’t been paid.

Go back to the pass, choose **Release at counter** and **Confirm pickup**. Open the receipt and tap **Recheck both nodes**. You can also use two devices and scan the passenger’s QR at pickup. Don’t share that code. It can release the payment.

Want to check the result without making a new claim?

- [Paid receipt](https://hackathon.creativegrace.tech/tarmachold/?proof=0x4777cceb037ba9b0a79fc7db8ebfd3823ac97a9e37e874a05915dba80786c44c): CG Airlines went from 398 to 397 test CKB. Gatehouse Cafe went from 2 to 3. A repeat scan didn’t move another token. [Saved node responses](evidence/public-pickup.json)
- [Cancelled receipt](https://hackathon.creativegrace.tech/tarmachold/?proof=0x00a62a4d7552ea203f9f3a290e8fe353fad98d2d670c97e59671319eb74b9a19): boarding came first. The airline stayed at 397 and the café at 3. [Saved node responses](evidence/public-cancellation.json)

## Why I used Fiber

The passenger isn’t spending their own money. I wanted the person collecting the food to control when the airline’s payment goes through.

The passenger’s browser creates a random key. It sends a SHA-256 fingerprint of that key when the passenger claims a pack. The café creates a [Fiber hold invoice](https://www.fiber.world/docs/build/hold-invoice) for 1 test CKB. The airline checks the invoice and starts the payment. The café needs the matching key to collect it.

| What happened | Café invoice | Airline payment |
| --- | --- | --- |
| The passenger claimed a pack | `Received` | `Inflight` |
| The passenger released payment | `Paid` | `Success` |
| The passenger cancelled before pickup | `Cancelled` | `Failed` |

`Received` means the café has a pending payment. It doesn’t mean the café has been paid. If a response gets lost, the app checks again rather than sending the payment twice.

You can see [the channel funding on CKB Explorer](https://pudge.explorer.nervos.org/transaction/0x81a91a6495c79db0f2ecf01c150f8fa62ca83d82f82d045ddf04ef1b12fc6e33). The pickups happen off-chain inside Fiber. The receipt reports what our server reads from both nodes for that payment hash. It isn’t an independent cryptographic proof. When orders overlap, the app leaves out balance changes because another pickup could have moved the same channel balance.

## What I tested

The public site uses real Fiber testnet payments. I tested pickup by scanning a QR image in a separate browser session, not by pointing a physical camera at a phone. I also tested cancellation and repeat scans. The automated tests cover competing claims and lost responses using local fixtures.

I separated the passenger and café views because switching roles on one screen made it hard to tell who was paying. The café can now see active reservations and up to 20 previous orders. These are findings from my own tests. I haven’t run a commercial pilot or completed independent customer interviews.

CG Airlines, the flight, the café and the physical pickup are staged. There’s no live airline feed. The public demo approves the offer automatically. A valid key shows that someone released payment, not that the right passenger received food. Test CKB has no cash value.

## Who would use this?

I’d start with a travel agency looking after passengers at one Lagos gate. The passenger wants to get back before boarding. The café wants to know the money is there before preparing a pack. The agency wants to see what it actually paid for.

The [Nigeria Civil Aviation Authority FAQ](https://ncaa.gov.ng/faqs/) mentions refreshments after a two-hour domestic delay. That’s why I chose a 135-minute delay for CG 218. TarmacHold doesn’t replace compensation, insurance or passenger rights.

Paper vouchers may be cheaper. [iCoupon and IndiGo](https://www.icoupon.com/icoupon-partners-with-indigo/) already let a merchant scan a boarding pass and consolidate billing. That may be simpler. I want to find out whether seeing a reserved payment before serving is worth an extra step for an independent café.

## How big could it be?

The [National Bureau of Statistics](https://www.nigerianstat.gov.ng/pdfuploads/Air%20Transport%20Data%202021.pdf) recorded 6,472,741 domestic passenger departures in Nigeria in 2021, including [2,010,144 from Lagos](https://businesspost.ng/travel/nigeria-records-54-7-rise-in-international-flight-departures/). Those are departures, not unique travellers or delayed flights. They give me a starting point, not a count of customers.

For a rough estimate, suppose 10% of departures qualify, 40% of those passengers collect a pack, and the provider pays a ₦100 service fee per pickup. The provider pays for the food separately.

| Annual example | Pickups | Gross service fees |
| --- | ---: | ---: |
| Nigeria, using the 2021 departure count | About 259,000 | ₦25.9 million |
| Lagos, using the same assumptions | About 80,400 | ₦8 million |
| First pilot target: one partner, 50 pickups a month | 600 | ₦60,000 |

These are assumptions, not sales. I don’t know yet what an agency would pay or what it would cost to sign one up. Hosting, support, payment fees, channel funding and currency conversion all have to come out of the service fee.

## What I’d do next

1. Ask five travellers to try the pass without coaching. Time each pickup and watch where they get stuck. Ask a café manager and an agency operator how they handled their last delay.
2. Agree on who pays if the café prepares food and the passenger cancels. Add booking checks, staff access controls, lost-phone recovery and a way to handle disputes. Get Nigerian payments, privacy and consumer protection advice before handling real money.
3. Approach one agency and one café directly. Test one pack, send the link in the agency’s usual delay message and compare the end-of-shift receipts with their existing vouchers. I’d judge the pilot by pickup times, payment disputes and whether they ask to use it for the next delay.

If that works, I’d try a second café and test settlement in naira. Bus and rail operators could use the same idea, but I’d start at one gate.
