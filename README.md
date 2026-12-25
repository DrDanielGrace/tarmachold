# TarmacHold

![OSS Club · Winter ’27](./oss-club-light.svg)

**Flight delayed? Coffee’s covered.**

Imagine I’m flying from Lagos to Abuja. My flight is over two hours late, so the airline offers me coffee and puff-puff. Just as I get to the café, they start boarding.

I’m not missing my flight for puff-puff. Should the airline still pay for a pack I never collected?

That’s why I built TarmacHold. The airline puts the money on hold. The café can see it’s there. **I decide when to release it.**

[Try the pass](https://hackathon.creativegrace.tech/tarmachold/) · [Watch my demo on YouTube](https://www.youtube.com/watch?v=kAq_Bt-UMHg) · [View the five slides](https://hackathon.creativegrace.tech/tarmachold/?slides=1) · [Judge guide](JUDGES.md)

## Try it on one phone

1. Tap **Claim my pack**. CG Airlines reserves 1 test CKB for two minutes. You don’t need an account, a wallet or a kobo.
2. Wait for **Held, not paid**. You can open the [café counter](https://hackathon.creativegrace.tech/tarmachold/?view=cafe) in another tab to find your reservation.
3. Imagine your pack is in front of you. Tap **Release at counter**, then **Confirm pickup**.
4. Open the full receipt and tap **Recheck both nodes**. Look for `Paid` at Gatehouse Cafe and `Success` at CG Airlines.

**Boarding started first?** Choose **New pass**, claim another pack and use the cancel button before pickup. Confirm with **Cancel reservation**. The café gets nothing. When time runs out, the app requests cancellation. It can take longer for both nodes to confirm it.

**Trying it with a friend?** Have them open the café counter on a second device. Tap **Show pickup QR** on your pass and let them scan it at the counter. Keep that code private. Anyone with a copy can release the payment. Share the receipt instead.

## Check the two outcomes

These are two separate runs on the public site. The amounts are channel balances in test CKB at the time of each test.

| Receipt | CG Airlines | Gatehouse Cafe | What both nodes reported |
| --- | --- | --- | --- |
| [I picked up my pack](https://hackathon.creativegrace.tech/tarmachold/?proof=0x4777cceb037ba9b0a79fc7db8ebfd3823ac97a9e37e874a05915dba80786c44c) | 398 to 397 | 2 to 3 | `Paid` / `Success` |
| [I cancelled before pickup](https://hackathon.creativegrace.tech/tarmachold/?proof=0x00a62a4d7552ea203f9f3a290e8fe353fad98d2d670c97e59671319eb74b9a19) | 397 to 397 | 3 to 3 | `Cancelled` / `Failed` |

`Failed` here means the cancelled payment didn’t go through. The second scan of the paid code showed **Already redeemed**. No second payment went out.

The [channel funding transaction](https://pudge.explorer.nervos.org/transaction/0x81a91a6495c79db0f2ecf01c150f8fa62ca83d82f82d045ddf04ef1b12fc6e33) is on CKB testnet. Individual payments happen inside Fiber, so you won’t find a separate explorer transaction for each coffee. The app asks both nodes about the same payment and reports their answers. Those answers aren’t independently signed receipts.

## What’s real

The hosted app uses two real Fiber nodes on CKB testnet. There’s no cash value and no fallback to simulated payments. CG Airlines, flight CG 218, Gatehouse Cafe and the handoff are fictional. The demo approves a fixed offer automatically. It doesn’t read airline bookings, detect boarding or decide what a passenger is entitled to.

If claims are busy or unavailable, open either receipt above. You can also read the saved [pickup](evidence/public-pickup.json) and [cancellation](evidence/public-cancellation.json) records without using the service.

## Run the code

Use Node.js 20 or later and npm. The browser checks also need Google Chrome.

```sh
npm ci
npm test
npm run build:live
npm run test:live
```

The tests run locally without spending test CKB. To try the **local simulation** with the airline desk, passenger and café, run `npm run build` followed by `npm start`. Open [the local desk](http://127.0.0.1:4180/tarmachold/). No tokens move in this mode.

See [setup and deployment](SETUP.md) for the private testnet preview, public gateway, limits and source files. The [judge guide](JUDGES.md) covers why I chose Fiber, the research and what I still need to test.

Built by [Daniel Grace](https://github.com/DrDanielGrace) for the Fiber Network hackathon.
