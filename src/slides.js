import { wingMark, cafePack } from './art.js';
import { flightHTML } from './flight.js';
import './slides.css';

export function showSlides(base, video) {
  const app = document.getElementById('app');
  document.title = 'TarmacHold | A five-slide walkthrough';
  app.className = 'deck';
  const paid = `${base}?proof=0x4777cceb037ba9b0a79fc7db8ebfd3823ac97a9e37e874a05915dba80786c44c`;
  const cancelled = `${base}?proof=0x00a62a4d7552ea203f9f3a290e8fe353fad98d2d670c97e59671319eb74b9a19`;
  const repo = 'https://github.com/DrDanielGrace/tarmachold';
  const pages = [
    ['Lagos to Abuja', 'Flight delayed?<br>Coffee’s covered.', 'I’m waiting at Gate B4. CG Airlines offers me coffee and puff-puff. What if they call my flight before I get to the counter?', 'Daniel Grace · Fiber on CKB testnet', flightHTML(true)],
    ['The passenger', 'I don’t need a wallet.', 'I claim my pack. The airline reserves 1 test CKB for two minutes. The café can see the reservation, but it hasn’t been paid.', 'I can confirm pickup on my phone or show my private QR at the counter.', `<div class="deck-pass"><span>Gatehouse Cafe · B4</span>${cafePack(155)}<strong>Coffee &amp; puff-puff</strong><p>Covered by CG Airlines</p><b>Held, not paid</b></div>`],
    ['Why Fiber?', 'Who can release the money?', 'My phone creates a one-time key. Fiber holds the payment until I share that key at pickup. If I cancel first, the café gets nothing.', 'The channel is funded on CKB testnet. Each pickup happens inside Fiber.', `<div class="deck-pass"><span>While I wait</span><strong>CG Airlines</strong><b>Inflight</b><p>1 test CKB on hold</p><strong>Gatehouse Cafe</strong><b>Received</b><p>The invoice is held. Nothing has been paid yet.</p></div>`],
    ['Two testnet receipts', 'What actually moved?', 'I tried both outcomes. One pickup moved exactly 1 test CKB. Scanning the same code again didn’t pay twice. Cancelling a separate order moved nothing.', 'Open either receipt and choose Recheck both nodes. The app reports what the nodes return.', `<div class="deck-pass"><span>Recorded balances · test CKB</span><a href="${paid}">Picked up ↗</a><strong>398 → 397</strong><p>CG Airlines · Café: 2 → 3</p><hr><a href="${cancelled}">Cancelled ↗</a><strong>397 → 397</strong><p>CG Airlines · Café: 3 → 3</p></div>`],
    ['The first pilot', 'Would a café use it again?', 'I’d start with one Lagos café and one travel agency. I want to know how long pickup takes and who covers food already prepared when boarding starts.', 'The airline, café and handoff are staged. The Fiber testnet payments are real. I haven’t run a commercial pilot.', `<div class="deck-pass"><span>Try it yourself</span><a href="${base}">Claim a pack ↗</a><a href="${base}?view=cafe">Open the café ↗</a><a href="${video}">Watch my demo ↗</a><a href="${repo}/blob/main/JUDGES.md">Read the judge guide ↗</a></div>`],
  ];
  app.innerHTML = `<header><a class="brand" href="${base}">${wingMark(34)} TarmacHold</a><a href="${video}">Watch demo ↗</a></header><main aria-live="polite"></main><nav aria-label="Slide controls"><button type="button">Previous</button><span></span><button type="button">Next</button></nav>`;
  const [prev,next] = app.querySelectorAll('button');
  let index = 0;
  function render(i) {
    index = Math.min(pages.length-1,Math.max(i,0));
    const [label,title,body,note,art] = pages[index];
    app.querySelector('main').innerHTML = `<section><small>${label}</small><h1>${title}</h1><p>${body}</p><aside>${note}</aside></section>${art}`;
    app.querySelector('nav span').textContent = `${index+1} / ${pages.length}`;
    prev.disabled = !index;
    next.disabled = index === pages.length - 1;
  }
  prev.onclick = () => render(index-1);
  next.onclick = () => render(index+1);
  document.addEventListener('keydown', e => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'ArrowRight') render(index+1);
    if (e.key === 'ArrowLeft') render(index-1);
  });
  render(0);
}
