// TarmacHold live — passenger-first CKB testnet page. Talks ONLY to the
// restricted public gateway at /tarmachold/live/ — no backend fallback, no
// simulation. One click authorizes one fixed 1 test CKB hold. Release keys live
// in sessionStorage only, never in URLs, logs or localStorage.
import '@fontsource-variable/plus-jakarta-sans';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import '@fontsource/ibm-plex-mono/600.css';
import './style.css';
import './live.css';
import QRCode from 'qrcode';
import { wingMark, cafePack } from './art.js';
import { flightHTML } from './flight.js';
import { mountCounter } from './counter.js';

const BASE = '/tarmachold/';
const params = new URLSearchParams(location.search);
const proof = params.get('proof');
const cafe = !proof && params.get('view') === 'cafe';
const HEX = /^0x[0-9a-f]{64}$/;
const TX_RE = /^https:\/\/pudge\.explorer\.nervos\.org\/transaction\/0x[0-9a-f]{64}$/;
const receiptUrl = (hash) => `${location.origin}${BASE}?proof=${hash}`;
const ownerKey = 'th-live-owner-v1';
const passKey = 'th-live-pass-v1';
const TERMINAL = ['paid', 'cancelled', 'failed'];

function esc(s) { return String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

// exact shannons -> CKB decimal string, BigInt only
function ckb(shannons) {
  if (shannons == null) return '—';
  const v = BigInt(shannons);
  const whole = v / 100000000n;
  const frac = v % 100000000n;
  if (frac === 0n) return whole.toString(10);
  return `${whole}.${frac.toString(10).padStart(8, '0').replace(/0+$/, '')}`;
}
function feeCkb(hexFee) {
  if (!hexFee || !/^0x[0-9a-fA-F]+$/.test(hexFee)) return null;
  return ckb(BigInt(hexFee));
}
function watTime(iso, withSeconds = false) {
  try {
    return new Date(iso).toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit', ...(withSeconds ? { second: '2-digit' } : {}), timeZone: 'Africa/Lagos' }) + ' WAT';
  } catch { return '—'; }
}
function watDateTime(iso) {
  try {
    const d = new Date(iso);
    return d.toLocaleDateString('en-NG', { day: 'numeric', month: 'short', timeZone: 'Africa/Lagos' }) + ' ' + watTime(iso, true);
  } catch { return '—'; }
}

function timeoutSignal(ms) {
  if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) return AbortSignal.timeout(ms);
  const c = new AbortController();
  setTimeout(() => c.abort(), ms);
  return c.signal;
}

async function request(path, body) {
  let res;
  try {
    res = await fetch(BASE + 'live/' + path, {
      method: body ? 'POST' : 'GET', cache: 'no-store', credentials: 'omit', redirect: 'error',
      signal: timeoutSignal(25000),
      ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
  } catch {
    throw Object.assign(new Error('The network answer was lost — nothing is retried automatically.'), { status: 0, ambiguous: true });
  }
  let data = null;
  try { data = await res.json(); } catch { /* fall through */ }
  if (!res.ok) throw Object.assign(new Error(data?.error || 'Please check again.'), { status: res.status });
  return data;
}
const toHex = (u) => '0x' + Array.from(new Uint8Array(u), b => b.toString(16).padStart(2, '0')).join('');
async function key() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return { value: toHex(bytes), hash: toHex(await crypto.subtle.digest('SHA-256', bytes)) };
}

// ---------------- state ----------------
const state = {
  gen: 0,
  writing: false,
  board: null,
  boardError: false,
  receipt: null,
  owner: null,
  uncertain: false,
  claiming: false,
  duplicateWarn: false,
  checkResult: null,
  checkError: null,
  checkingNow: false,
};

// visible status toast — fixed position, never a layout jump, auto-clears
function announce(msg) {
  const el = document.getElementById('message');
  if (!el) return;
  el.textContent = msg || '';
  el.hidden = !msg;
  clearTimeout(announce.t);
  if (msg) announce.t = setTimeout(() => { el.textContent = ''; el.hidden = true; }, 5000);
}

function loadOwner() {
  try {
    const raw = sessionStorage.getItem(ownerKey);
    if (!raw) return null;
    const o = JSON.parse(raw);
    if (HEX.test(o?.hash || '') && HEX.test(o?.secret || '') && HEX.test(o?.token || '') && HEX.test(o?.cancelHash || '')) return o;
  } catch { /* storage denied or corrupted — the visit still renders */ }
  return null;
}
function saveOwner(o) { sessionStorage.setItem(ownerKey, JSON.stringify(o)); }
function clearOwner() {
  try {
    if (state.receipt?.hash) sessionStorage.setItem(passKey, state.receipt.hash);
    sessionStorage.removeItem(ownerKey);
  } catch { /* storage denied */ }
}
function loadPassHash() {
  try {
    const h = sessionStorage.getItem(passKey);
    return HEX.test(h || '') ? h : null;
  } catch { return null; }
}

// ---------------- shell (rendered exactly once) ----------------
const narrow = () => matchMedia('(max-width:760px)').matches;
const cafeLabel = () => narrow() ? 'Cafe ↗' : 'Cafe scanner ↗';
const helpLabel = () => narrow() ? 'Help' : 'How it works';

function shell() {
  const app = document.getElementById('app');
  app.className = 'live-page';
  if (cafe) {
    app.innerHTML = `
      <header class="topbar live-top">
        <a class="brand" href="${BASE}">${wingMark(30)} TarmacHold</a>
        <div class="mode-chip">
          <a class="hiw-btn pass-link" href="${BASE}">Passenger pass ↗</a>
          <span class="sim-chip fiber-chip" id="net-chip"><span class="dot"></span>Checking</span>
        </div>
      </header>
      <div id="message" role="status" hidden></div>
      <main class="cafe-main">
        <div class="counter-head"><div><span class="gate-code">LOS / GATE B4</span>
          <h1 class="cafe-title">Gatehouse Cafe</h1></div>${cafePack(86)}</div>
        <div class="counter-grid">
          <div class="counter-station">
            <div class="gate-code">PICKUP COUNTER</div><h2>Scan a pass</h2>
            <p>Scan the passenger’s QR at pickup. Wait for payment confirmation before serving.</p>
            <section id="counter"></section>
            <section id="scan-result" aria-live="polite"></section>
          </div>
          <section id="active-order" class="cafe-active" aria-label="Active reservations"></section>
        </div>
        <section id="activity"></section>
      </main>
      ${footerHTML()}`;
    return;
  }
  app.innerHTML = `
    <header class="topbar live-top">
      <a class="brand" href="${BASE}">${wingMark(30)} TarmacHold</a>
      <div class="mode-chip">
        ${proof ? '' : `<a class="hiw-btn pass-link" href="${BASE}?view=cafe" target="_blank" rel="noopener noreferrer" data-cafe-link>${cafeLabel()}</a>`}
        <button class="hiw-btn" data-action="info" type="button" data-help-label>${helpLabel()}</button>
        <span class="sim-chip fiber-chip" id="net-chip"><span class="dot"></span>Checking</span>
      </div>
    </header>
    <div id="message" role="status" hidden></div>
    <main>
      ${proof ? '<section id="proof-view"></section>' : `
      <div class="live-grid">
        <article class="ticket">
          ${flightHTML()}
          <section class="stub" id="pass"></section>
        </article>
        <aside id="network" aria-label="Channel balances"></aside>
      </div>
      <section id="activity"></section>`}
    </main>
    <dialog id="info">
      <div class="dialog-inner">
        <button class="dialog-close" data-action="close-info" aria-label="Close">×</button>
        <h2>How this demo works</h2>
        <p><strong>A fictional trip, real testnet.</strong> CG Airlines and its Lagos–Abuja flight CG 218 are fictional. The pickup is staged. The payment is a real CKB testnet hold of exactly 1 test CKB — test tokens with no cash value, capped per hour. This is not compensation, insurance or a waiver of any rights.</p>
        <p><strong>One click, one hold.</strong> Claiming reserves 1 test CKB for 2 minutes from CG Airlines for Gatehouse Cafe. Your browser creates a private release key and shares only its SHA-256 fingerprint. No login, no wallet, no cost to you.</p>
        <p><strong>Pickup two ways.</strong> At the counter the cafe scans your QR on a second device — open <a id="cafe-url" target="_blank" rel="noopener noreferrer"></a> there — or you can confirm <strong>Release at counter</strong> on this phone after the pack is in front of you. The QR is the release key: anyone holding it can release the payment, so it stays hidden until pickup.</p>
        <p><strong>Boarding first? Cancel.</strong> If boarding starts before pickup, cancel the hold instead — CG Airlines keeps the test CKB. Holds are also cancelled automatically after 2 minutes; cancellation is only confirmed when both nodes agree.</p>
        <p><strong>Public receipts, private keys.</strong> Every order is visible by its public payment hash. The release key is sent at pickup, and the cancellation token only on cancellation. Neither appears on the public receipt.</p>
      </div>
    </dialog>
    ${footerHTML()}`;
  const cu = document.getElementById('cafe-url');
  if (cu) { cu.href = `${location.origin}${BASE}?view=cafe`; cu.textContent = `${location.host}${BASE}?view=cafe`; }
  document.querySelector('[data-action="info"]')?.addEventListener('click', () => document.getElementById('info')?.showModal());
  document.querySelector('[data-action="close-info"]')?.addEventListener('click', () => document.getElementById('info')?.close());
  matchMedia('(max-width:760px)').addEventListener?.('change', () => {
    const cl = document.querySelector('[data-cafe-link]');
    if (cl) cl.textContent = cafeLabel();
    const hl = document.querySelector('[data-help-label]');
    if (hl) hl.textContent = helpLabel();
  });
}

function footerHTML() {
  return `
    <footer class="live-footer">
      <span>CG Airlines is fictional · Real CKB testnet · No cash value</span>
      <a href="${BASE}TarmacHold-live.mp4" target="_blank" rel="noopener noreferrer">Watch the live pickup · 60s ↗</a>
      <a href="https://github.com/DrDanielGrace/tarmachold" target="_blank" rel="noopener noreferrer">Source ↗</a>
      <a href="https://github.com/DrDanielGrace/tarmachold/blob/main/JUDGES.md" target="_blank" rel="noopener noreferrer">Judge guide ↗</a>
    </footer>`;
}

// ---------------- network panel + proof guide ----------------
let netKey = '';
let burstUntil = 0;
let lastBurst = null;
function renderNetwork() {
  const b = state.board;
  const chip = document.getElementById('net-chip');
  const verified = !state.boardError && b?.nodes === 'verified' && b?.channel?.state === 'ready';
  // the chip updates on EVERY shell — never stuck on proof/cafe views
  if (chip) {
    chip.innerHTML = `<span class="dot ${verified ? 'ok' : 'warn'}"></span>${verified ? 'Fiber testnet' : state.boardError ? 'Offline' : 'Checking'}`;
    chip.classList.toggle('chip-ok', !!verified);
  }
  const el = document.getElementById('network');
  if (!el) return;

  const paidMove = state.receipt?.stage === 'paid' && state.receipt?.deltas && BigInt(state.receipt.deltas.sponsor ?? '0') !== 0n;
  if (paidMove && lastBurst !== state.receipt.hash) { lastBurst = state.receipt.hash; burstUntil = Date.now() + 2600; } // one short burst per settlement, never permanent
  const moved = Date.now() < burstUntil;

  const key = JSON.stringify([b, state.boardError, moved, state.receipt?.hash, state.receipt?.stage]);
  if (key === netKey) return;
  netKey = key;

  if (state.boardError || !b) {
    el.innerHTML = `
      <div class="net-card">
        <h3>Payment network</h3>
        <p class="net-state">${state.boardError ? 'Channel unavailable — cannot reach the demo service.' : 'Checking the testnet nodes…'}</p>
      </div>`;
    return;
  }
  const txOk = TX_RE.test(b.channel?.txUrl || '');
  const latest = (b.recent ?? [])[0];
  el.innerHTML = `
    <div class="net-card">
      <h3>Payment network</h3>
      <div class="net-nodes">
        <div class="net-node"><span class="node-dot sponsor"></span><span class="node-name">CG Airlines</span><span class="node-bal">${esc(b.channel.sponsorCkb ?? '—')}</span><span class="node-unit">test CKB</span></div>
        <div class="net-link" aria-hidden="true"><span class="net-dash ${moved ? 'moved' : ''}"></span></div>
        <div class="net-node"><span class="node-dot cafe"></span><span class="node-name">Gatehouse Cafe</span><span class="node-bal">${esc(b.channel.cafeCkb ?? '—')}</span><span class="node-unit">test CKB</span></div>
      </div>
      <p class="net-state">${verified ? 'Private channel · 2 nodes verified' : b.channel.state === 'ready' ? 'Channel ready — verifying nodes' : 'Channel not ready'}</p>
      <p class="net-time">Observed ${esc(watTime(b.checkedAt, true))}${txOk ? ` · <a href="${esc(b.channel.txUrl)}" target="_blank" rel="noopener noreferrer">Funding on CKB ↗</a>` : ''}</p>
    </div>
    <div class="proof-guide">
      <h3>Follow the payment</h3>
      <ol>
        <li><span class="pg-no">1</span><div><strong>Claim</strong><span>1 test CKB goes on hold.</span></div></li>
        <li><span class="pg-no">2</span><div><strong>Pick up</strong><span>Show your QR or confirm here.</span></div></li>
        <li><span class="pg-no">3</span><div><strong>Verify</strong><span>Recheck both nodes on the receipt.</span></div></li>
      </ol>
      ${latest ? `<a class="pg-latest" href="${esc(receiptUrl(latest.hash))}">Inspect latest receipt ↗</a>` : ''}
      <p class="pg-note">Channel funding is on CKB; pickups happen inside Fiber.</p>
    </div>`;
}

// ---------------- passenger stub ----------------
function countdown() {
  const busy = document.querySelector('[data-busy-until]');
  if (busy) {
    const left = Math.ceil((Date.parse(busy.dataset.busyUntil) - Date.now()) / 1000);
    busy.textContent = left > 0 ? 'Hold window: ' + left + 's.' : 'Checking availability…';
  }
  const el = document.querySelector('[data-countdown]');
  if (!el || !state.receipt?.expiresAt) return;
  const left = Date.parse(state.receipt.expiresAt) - Date.now();
  if (left <= 0) { el.textContent = '0:00'; return; }
  const m = Math.floor(left / 60000);
  const s = Math.floor((left % 60000) / 1000);
  el.textContent = `${m}:${String(s).padStart(2, '0')}`;
}
setInterval(countdown, 1000);

function availability() {
  const b = state.board;
  if (state.boardError) return { ok: false, reason: 'Demo service unreachable — retrying automatically.', busy: false };
  if (!b) return { ok: false, reason: 'Checking availability…', busy: false };
  if (!b.ready) {
    const busy = /active/i.test(b.reason || '');
    return { ok: false, reason: busy ? 'All pickup slots are busy. Checking for an opening…' : (b.reason || 'Not available right now.'), busy };
  }
  return { ok: true, reason: null, busy: false };
}

let passKey2 = '';
function renderPass(force = false) {
  const el = document.getElementById('pass');
  if (!el) return;
  const r = state.receipt;
  const av = availability();
  const key = JSON.stringify([
    r?.stage, r?.invoiceStatus, r?.paymentStatus, r?.hash, r?.expired, r?.expiresAt,
    state.claiming, state.writing, state.uncertain, state.duplicateWarn, !r && av.ok, !r && av.reason, !r && state.board?.activeUntil,
    state.checkResult, state.checkError, state.owner ? 1 : 0,
  ]);
  if (!force && key === passKey2) return;
  passKey2 = key;

  if (!r) {
    const busy = state.board?.activeUntil;
    el.innerHTML = `
      <div class="kicker">CG AIRLINES · CG 218</div>
      <h1>Flight delayed?<br>Coffee&rsquo;s covered.</h1>
      <div class="pack-row">${cafePack(76)}<div><strong>Coffee &amp; puff-puff</strong><span>Gatehouse Cafe · Gate B4</span><span class="pack-price">Courtesy of CG Airlines</span></div></div>
      <p class="pass-note">Your pack is complimentary. Gatehouse Cafe gets paid only when you confirm pickup.</p>
      <p class="pass-fine">CG Airlines reserves 1 test CKB for 2 minutes.</p>
      <button class="cta" data-action="claim" ${av.ok && !state.claiming && !state.owner && !state.uncertain ? '' : 'disabled'}>${state.claiming ? 'Reserving with the cafe…' : 'Claim my pack →'}</button>
      ${state.claiming ? '<div class="reserving-bar" aria-hidden="true"><span></span></div>' : ''}
      <p class="pass-fine dim">No wallet. You pay nothing.</p>
      ${!av.ok ? `<p class="pass-warn">${esc(av.reason)}${av.busy && busy ? ` <span data-busy-until="${esc(busy)}"></span>` : ''}</p>` : ''}
      ${state.uncertain && state.owner ? `<p class="pass-warn">The network response was lost. <button class="btn small" data-action="recheck-hold" type="button">Check my hold</button> — reissues only your original reservation.</p>` : ''}`;
    const busyEl = el.querySelector('[data-busy-until]');
    if (busyEl) {
      const left = Math.max(0, Date.parse(busyEl.dataset.busyUntil) - Date.now());
      busyEl.textContent = left < 125000 ? `Free in about ${Math.ceil(left / 1000)}s.` : `Free in about ${Math.ceil(left / 60000)} min.`;
    }
    return;
  }

  if (state.writing) {
    el.innerHTML = `
      <div class="kicker">CHECKING</div>
      <h1>${state.writeKind === 'settle' ? 'Waiting for the cafe…' : 'Checking cancellation…'}</h1>
      <p class="pass-note">Waiting for both testnet nodes to agree.</p>
      <div class="reserving-bar" aria-hidden="true"><span></span></div>`;
    return;
  }

  if (['reserving', 'approved'].includes(r.stage)) {
    el.innerHTML = `
      <div class="kicker">STEP · PICKUP AT THE CAFE</div>
      <h1>Reserving with the cafe…</h1>
      <div class="reserving-bar" aria-hidden="true"><span></span></div>`;
    return;
  }

  if (r.stage === 'held') {
    el.innerHTML = `
      <div class="kicker">STEP · PICKUP AT THE CAFE</div>
      <h1>Your pack is reserved.</h1>
      <p class="pass-fine dim">Gatehouse Cafe · B4 · 1 test CKB · #${esc(r.ref)}</p>
      <div class="hold-timer"><span class="timer-num" data-countdown>–:––</span><span class="timer-label">Held, not paid · time left</span></div>
      <div class="hold-status">
        <span class="hs-row"><span class="hs-label">Gatehouse Cafe</span><span class="hs-val">${esc(r.invoiceStatus ?? 'checking')}</span></span>
        <span class="hs-row"><span class="hs-label">CG Airlines</span><span class="hs-val">${esc(r.paymentStatus ?? 'checking')}</span></span>
      </div>
      <div class="pass-actions" id="held-actions">
        <button class="cta" data-action="show-qr" type="button">Show pickup QR</button>
        <button class="btn" data-action="release" type="button">Release at counter</button>
      </div>
      <p class="pass-fine dim">On one phone? Confirm here instead of scanning.</p>
      <div id="qr-mount" hidden></div>
      <div class="pass-actions secondary">
        <button class="btn danger" data-action="cancel" type="button">Boarding started — cancel</button>
        <a class="btn ghost" href="${esc(receiptUrl(r.hash))}" target="_blank" rel="noopener noreferrer">View live receipt ↗</a>
      </div>
      <p class="pass-fine dim">Payment confirms release, not the physical handoff.</p>`;
    countdown();
    return;
  }

  if (['settling', 'cancelling', 'checking', 'offer'].includes(r.stage)) {
    const title = r.stage === 'settling' ? 'Releasing payment…' : r.stage === 'cancelling' ? 'Cancelling the hold…' : 'Checking your pass…';
    el.innerHTML = `
      <div class="kicker">CHECKING</div>
      <h1>${title}</h1>
      <p class="pass-note">Waiting for both testnet nodes to agree.</p>
      <div class="reserving-bar" aria-hidden="true"><span></span></div>`;
    return;
  }

  // terminal — QR always unmounted here (handled in acceptReceipt)
  const paid = r.stage === 'paid';
  const cancelled = r.stage === 'cancelled';
  const moved = paid && r.deltas ? { sponsor: BigInt(r.deltas.sponsor), cafe: BigInt(r.deltas.cafe) } : null;
  const before = r.before;
  const after = moved && before ? {
    sponsor: (BigInt(before.sponsor) + moved.sponsor).toString(),
    cafe: (BigInt(before.cafe) + moved.cafe).toString(),
  } : null;
  el.innerHTML = `
    <div class="kicker">${paid ? 'PAID' : cancelled ? 'CANCELLED' : 'FAILED'}</div>
    <h1>${paid ? 'Enjoy your pack!' : cancelled ? (r.expired ? 'The hold expired.' : 'Boarding came first.') : 'Something went wrong.'}</h1>
    <div class="stamp ${paid ? 'paid' : cancelled ? 'cancelled' : 'failed'}">${paid ? 'PAID' : cancelled ? 'CANCELLED' : 'FAILED'}</div>
    ${paid ? `
      <p class="pass-note">CG Airlines paid Gatehouse Cafe 1 test CKB. You paid nothing.</p>
      ${after ? `<div class="balance-proof">
        <div class="bp-row"><span>CG Airlines</span><span class="bp-num">${esc(ckb(before.sponsor))} → ${esc(ckb(after.sponsor))}</span></div>
        <div class="bp-row"><span>Gatehouse Cafe</span><span class="bp-num">${esc(ckb(before.cafe))} → ${esc(ckb(after.cafe))}</span></div>
        <div class="bp-row dim"><span>Measured</span><span class="bp-num">${esc(r.invoiceStatus ?? '—')} / ${esc(r.paymentStatus ?? '—')}</span></div>
      </div>` : r.shared
        ? `<p class="pass-fine dim">Shared channel: use the invoice and payment statuses for this order.</p><p class="pass-fine">Gatehouse Cafe ${esc(r.invoiceStatus ?? '—')} · CG Airlines ${esc(r.paymentStatus ?? '—')}</p>`
        : '<p class="pass-fine dim">Balance measurement unavailable for this order.</p>'}
      ${state.duplicateWarn ? '<p class="pass-warn">This code was scanned more than once. Only one payment ever moved.</p>' : ''}` : ''}
    ${cancelled ? `<p class="pass-note">${r.expired ? 'The pickup window ended before release.' : 'The hold was cancelled.'} Nothing was paid.${r.deltas && ['sponsor', 'cafe'].every(k => BigInt(r.deltas[k]) === 0n) ? ' Both balances confirmed unchanged.' : ''}</p>` : ''}
    ${r.stage === 'failed' ? '<p class="pass-note">The reservation could not be completed. No payment moved.</p>' : ''}
    <div class="pass-actions">
      <a class="btn gold" data-action="receipt" target="_blank" rel="noopener noreferrer" href="${esc(receiptUrl(r.hash))}">Open full receipt ↗</a>
      <button class="btn" data-action="copy" type="button">Copy receipt link</button>
      <button class="btn" data-action="recheck" type="button" ${state.checkingNow ? 'disabled' : ''}>${state.checkingNow ? 'Checking nodes…' : 'Recheck both nodes'}</button>
      <button class="btn" data-action="new" type="button">New pass</button>
    </div>
    ${state.checkResult ? `<p class="pass-fine">Nodes reported ${esc(state.checkResult.invoiceStatus)} / ${esc(state.checkResult.paymentStatus)} at ${esc(watTime(state.checkResult.checkedAt, true))}.</p>` : ''}
    ${state.checkError ? `<p class="pass-warn">${esc(state.checkError)}</p>` : ''}
    <p class="pass-fine dim">Compare this receipt with the channel balances in the payment network panel.</p>`;
}

async function mountQR() {
  const mount = document.getElementById('qr-mount');
  if (!mount || !state.owner || state.receipt?.stage !== 'held') return;
  const payload = JSON.stringify({ v: 2, hash: state.owner.hash, secret: state.owner.secret });
  const canvas = document.createElement('canvas');
  await QRCode.toCanvas(canvas, payload, { width: 218, margin: 1, errorCorrectionLevel: 'M' });
  mount.innerHTML = '';
  mount.appendChild(canvas);
  const warn = document.createElement('p');
  warn.className = 'pass-warn';
  warn.textContent = 'Anyone with this code can release the payment — show it only at the counter.';
  mount.appendChild(warn);
  const hide = document.createElement('button');
  hide.className = 'btn small';
  hide.dataset.action = 'hide-qr';
  hide.type = 'button';
  hide.textContent = 'Hide the code';
  mount.appendChild(hide);
  // the action row is replaced while the code is visible — no giant scroll
  const actions = document.getElementById('held-actions');
  if (actions) actions.hidden = true;
  mount.hidden = false;
  mount.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}
function unmountQR() {
  const mount = document.getElementById('qr-mount');
  if (mount) { mount.innerHTML = ''; mount.hidden = true; }
  const actions = document.getElementById('held-actions');
  if (actions) actions.hidden = false;
}

// ---------------- activity board ----------------
let activityKey = '';
function renderActivity() {
  const el = document.getElementById('activity');
  if (!el) return;
  const rows = cafe ? (state.board?.history ?? state.board?.recent ?? []).filter(r => TERMINAL.includes(r.stage)) : state.board?.recent ?? [];
  const key = JSON.stringify(rows);
  if (key === activityKey) return; // no redraw — no focus theft
  activityKey = key;
  el.innerHTML = `
    <h2 class="activity-title">${cafe ? 'Previous reservations' : 'Recent Fiber transactions'}<span class="activity-hint">Select a row for its receipt</span></h2>
    ${rows.length === 0 ? `<p class="activity-empty">${cafe ? 'Completed reservations will appear here.' : `No public orders yet. Watch the <a href="${BASE}TarmacHold-live.mp4" target="_blank" rel="noopener noreferrer">60-second live pickup ↗</a>.`}</p>` : `
    <div class="activity-rows">${rows.map((row) => `
      <a class="activity-row" href="${esc(receiptUrl(row.hash))}">
        <span class="ar-ref">${esc(row.ref)}</span>
        <span class="ar-stage ${esc(row.stage)}">${esc(row.stage)}</span>
        <span class="ar-amount">${row.stage === 'paid' ? `${esc(row.amount)} test CKB` : row.stage === 'cancelled' ? 'No charge' : row.stage === 'failed' ? 'Not paid' : 'Pending'}</span>
        <span class="ar-time">${esc(watDateTime(row.updatedAt))}</span>
        <span class="ar-arrow" aria-hidden="true">→</span>
      </a>`).join('')}</div>`}`;
}

// ---------------- receipt acceptance (single funnel) ----------------
function acceptReceipt(receipt, gen) {
  if (gen !== undefined && gen !== state.gen) return false;
  if (receipt.stage !== 'held' || receipt.hash !== state.receipt?.hash) document.querySelector('#decision[open]')?.close();
  const prevStage = state.receipt?.stage;
  state.receipt = receipt;
  state.uncertain = false;
  if (TERMINAL.includes(receipt.stage)) {
    if (state.owner) { clearOwner(); state.owner = null; }
    if (prevStage !== receipt.stage) refreshBoard(); // fresh balances next paint
  }
  if (receipt.stage !== 'held') unmountQR(); // immediately — incl. node-outage regression to reserving
  renderPass();
  renderNetwork();
  return true;
}

// ---------------- actions ----------------
async function doClaim() {
  if (state.claiming || state.owner || state.uncertain || state.writing || state.receipt) return;
  state.claiming = true;
  state.uncertain = false;
  passKey2 = '';
  renderPass();
  const gen = state.gen;
  let owner;
  try {
    const [release, cancel] = await Promise.all([key(), key()]);
    owner = { hash: release.hash, secret: release.value, token: cancel.value, cancelHash: cancel.hash };
    saveOwner(owner); // before the request: a refresh mid-flight must recover the same keys
  } catch {
    state.claiming = false;
    announce('This browser blocked session storage — claiming is unavailable here.');
    passKey2 = '';
    renderPass();
    return;
  }
  state.owner = owner;
  try {
    const { receipt } = await request('claim', { hash: owner.hash, cancelHash: owner.cancelHash });
    state.claiming = false;
    if (gen !== state.gen) return;
    announce(receipt.stage === 'held' ? 'Pack reserved. Not paid yet.' : 'Reservation is being checked.');
    acceptReceipt(receipt, gen);
    refreshBoard();
  } catch (err) {
    state.claiming = false;
    if (gen !== state.gen) return;
    if (err.status >= 400 && err.status < 500) {
      // definitive admission rejection — the owner never became an order
      try { sessionStorage.removeItem(ownerKey); } catch { /* denied */ }
      state.owner = null;
      state.receipt = null;
      state.uncertain = false;
      announce(err.message);
      refreshBoard();
    } else {
      // ambiguous: the hold may exist — keep the owner, recover by polling only
      state.uncertain = true;
      announce('Network answer lost — checking your hold automatically.');
    }
    passKey2 = '';
    renderPass();
  }
}

function confirmPickup(cancel) {
  if (document.getElementById('decision')) return false;
  const order = state.receipt.hash;
  const dialog = document.createElement('dialog');
  dialog.id = 'decision';
  dialog.setAttribute('aria-labelledby', 'decision-title');
  dialog.setAttribute('aria-describedby', 'decision-note');
  dialog.innerHTML = `
    <div class="decision-sky">
      <div><div class="gate-code">CG 218 &nbsp; / &nbsp; GATE B4</div><strong>Gatehouse Cafe</strong></div>
      ${cafePack(78)}
      <button type="button" aria-label="Close" class="decision-close">×</button>
    </div>
    <div class="decision-body">
      <h2 id="decision-title">${cancel ? 'Boarding already?' : 'Ready for pickup?'}</h2>
      <p id="decision-note">${cancel ? 'Cancel your coffee &amp; puff-puff reservation? CG Airlines keeps the funds and this pass stops working.' : 'Confirm only when your coffee &amp; puff-puff is ready. This pays the cafe immediately.'}</p>
      <div class="decision-total"><span>${cancel ? 'Hold to cancel' : 'CG Airlines pays'}</span><strong>1 test CKB</strong></div>
      <div class="decision-total"><span>You pay</span><strong>Nothing</strong></div>
      <button type="button" class="cta" data-verdict="yes">${cancel ? 'Cancel reservation' : 'Confirm pickup'}</button>
      <button type="button" class="decision-back" autofocus>${cancel ? 'Keep my pack' : 'Not yet'}</button>
    </div>`;
  document.body.appendChild(dialog);
  return new Promise(resolve => {
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(dialog.returnValue === 'yes' && state.owner?.hash === order && state.receipt?.stage === 'held' && !state.writing);
    }, {once:true});
    dialog.onclick = e => {
      const btn = e.target.closest('button');
      if (btn || e.target === dialog) dialog.close(btn?.dataset.verdict || 'no');
    };
    dialog.showModal();
  });
}

async function doSettle() {
  if (state.writing || state.receipt?.stage !== 'held' || !state.owner) return;
  if (!await confirmPickup(false)) return;
  state.writing = true;
  state.writeKind = 'settle';
  const gen = ++state.gen; // invalidate every poll in flight
  unmountQR();
  passKey2 = '';
  renderPass();
  try {
    const { receipt, duplicate } = await request('settle', { hash: state.owner.hash, secret: state.owner.secret });
    if (duplicate) state.duplicateWarn = true;
    announce(receipt.stage === 'paid' ? 'Payment confirmed.' : 'Release is being checked.');
    acceptReceipt(receipt, gen);
  } catch (err) {
    if (gen === state.gen) {
      if (err.status >= 400 && err.status < 500) announce(err.message);
      else { state.uncertain = true; announce('Release outcome unknown — checking automatically.'); }
    }
  } finally {
    if (gen === state.gen) {
      state.writing = false;
      passKey2 = '';
      renderPass();
    }
  }
}

async function doCancel() {
  if (state.writing || state.receipt?.stage !== 'held' || !state.owner) return;
  if (!await confirmPickup(true)) return;
  state.writing = true;
  state.writeKind = 'cancel';
  const gen = ++state.gen;
  unmountQR();
  passKey2 = '';
  renderPass();
  try {
    const { receipt } = await request('cancel', { hash: state.owner.hash, token: state.owner.token });
    announce(receipt.stage === 'cancelled' ? 'Hold cancelled — nothing was paid.' : 'Cancellation is being checked.');
    acceptReceipt(receipt, gen);
  } catch (err) {
    if (gen === state.gen) {
      if (err.status >= 400 && err.status < 500) announce(err.message);
      else { state.uncertain = true; announce('Cancellation outcome unknown — checking automatically.'); }
    }
  } finally {
    if (gen === state.gen) {
      state.writing = false;
      passKey2 = '';
      renderPass();
    }
  }
}

async function doRecheck(hash) {
  if (state.checkingNow) return;
  state.checkingNow = true;
  state.checkError = null;
  passKey2 = '';
  if (proof) renderProof(true); else renderPass();
  try {
    const result = await request(`check/${hash}`);
    // only adopt a fresh check for the receipt currently shown
    const currentHash = proof || state.receipt?.hash;
    if (result.hash === currentHash) {
      state.checkResult = result;
      state.checkError = null;
      announce(`Nodes report ${result.invoiceStatus} and ${result.paymentStatus}.`);
    }
  } catch (err) {
    state.checkResult = null;
    state.checkError = err.message || 'Could not check the nodes right now.';
    announce(state.checkError);
  } finally {
    state.checkingNow = false;
  }
  passKey2 = '';
  if (proof) renderProof(true); else renderPass();
}

async function doCopy(hash) {
  try {
    await navigator.clipboard.writeText(receiptUrl(hash));
    announce('Receipt link copied.');
  } catch {
    announce(`Copy it manually: ${receiptUrl(hash)}`);
  }
}

function doNew() {
  state.gen++;
  state.receipt = null;
  state.owner = null;
  state.duplicateWarn = false;
  state.uncertain = false;
  state.writing = false;
  state.checkResult = null; // never reference an old result after New pass
  state.checkError = null;
  try {
    sessionStorage.removeItem(ownerKey);
    sessionStorage.removeItem(passKey);
  } catch { /* denied */ }
  passKey2 = '';
  unmountQR();
  renderPass(true);
  renderNetwork();
  announce('Fresh pass ready.');
}

// deliberate reissue of ONLY the original reservation after an uncertain claim
async function doRecheckHold() {
  if (!state.owner || state.claiming || state.writing) return;
  state.uncertain = false;
  passKey2 = '';
  renderPass();
  const gen = state.gen;
  try {
    const { receipt } = await request('claim', { hash: state.owner.hash, cancelHash: state.owner.cancelHash });
    if (gen !== state.gen) return;
    acceptReceipt(receipt, gen);
    refreshBoard();
  } catch (err) {
    if (gen !== state.gen) return;
    if (err.status >= 400 && err.status < 500) {
      try { sessionStorage.removeItem(ownerKey); } catch { /* denied */ }
      state.owner = null;
      state.receipt = null;
      state.uncertain = false;
      announce(err.message);
    } else {
      state.uncertain = true;
      announce('Still checking your hold.');
    }
    passKey2 = '';
    renderPass();
  }
}

document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const action = btn.dataset.action;
  if (action === 'claim') doClaim();
  else if (action === 'show-qr') mountQR();
  else if (action === 'hide-qr') unmountQR();
  else if (action === 'release') doSettle();
  else if (action === 'cancel') doCancel();
  else if (action === 'recheck') state.receipt && doRecheck(state.receipt.hash);
  else if (action === 'recheck-hold') doRecheckHold();
  else if (action === 'copy') state.receipt && doCopy(state.receipt.hash);
  else if (action === 'new') doNew();
  else if (action === 'download') downloadJSON();
  else if (action === 'proof-recheck') proof && doRecheck(proof);
  else if (action === 'proof-copy') proof && doCopy(proof);
});

// ---------------- polling ----------------
let boardSeq = 0;
let boardInFlight = false;
async function refreshBoard() {
  if (document.hidden) return;
  const seq = ++boardSeq; // a stale in-flight answer can never overwrite a newer one
  boardInFlight = true;
  try {
    const data = await request('board');
    if (seq !== boardSeq) return;
    state.board = data;
    state.boardError = false;
  } catch {
    if (seq !== boardSeq) return;
    state.boardError = true;
  } finally {
    boardInFlight = false;
  }
  renderNetwork();
  renderActivity();
  if (!state.receipt && !proof && !cafe) renderPass();
  if (cafe) renderCafeActive();
}

let receiptInFlight = false;
async function refreshReceipt() {
  if (receiptInFlight || document.hidden || state.writing || state.claiming || (!state.receipt && !state.owner)) return;
  if (state.receipt && TERMINAL.includes(state.receipt.stage) && !state.uncertain) return;
  const gen = state.gen;
  const hash = state.owner?.hash ?? state.receipt?.hash;
  if (!hash) return;
  receiptInFlight = true;
  try {
    const { receipt } = await request(`receipt/${hash}`);
    if (gen !== state.gen) return;
    if (receipt.hash !== hash) return;
    acceptReceipt(receipt, gen);
  } catch {
    // 404 while uncertain simply means the hold never materialized — the
    // deliberate reissue path stays available; anything else retries next tick
  } finally {
    receiptInFlight = false;
  }
}

// ---------------- proof view ----------------
let proofKey = '';
let proofTerminal = false;
async function renderProof(force = false) {
  const el = document.getElementById('proof-view');
  if (!el) return;
  if (!HEX.test(proof || '')) {
    el.innerHTML = '<p class="pass-warn">This link does not name a valid payment hash.</p>';
    return;
  }
  let data;
  try {
    data = await request(`receipt/${proof}`);
  } catch (err) {
    const msg = err.status === 404 ? 'No public order exists for this hash.' : 'The receipt service is unavailable right now — try again shortly.';
    if (!proofKey) el.innerHTML = `<p class="pass-warn">${esc(msg)}</p><p><a href="${BASE}">← Back to the pass</a></p>`;
    return;
  }
  const r = data.receipt;
  if (TERMINAL.includes(r.stage)) proofTerminal = true;
  const key = JSON.stringify([r, state.checkResult, state.checkError, state.checkingNow, state.board?.channel?.txUrl]);
  if (!force && key === proofKey) return; // no redraw — never loses focus
  proofKey = key;

  const before = r.before;
  const deltas = r.deltas;
  const after = before && deltas ? {
    sponsor: (BigInt(before.sponsor) + BigInt(deltas.sponsor)).toString(),
    cafe: (BigInt(before.cafe) + BigInt(deltas.cafe)).toString(),
  } : null;
  const fee = feeCkb(r.fee);
  const txUrl = TX_RE.test(state.board?.channel?.txUrl || '') ? state.board.channel.txUrl : null;
  el.innerHTML = `
    <div class="proof-card">
      <div class="kicker">PUBLIC RECEIPT · READ ONLY</div>
      <h1 class="proof-title">Gatehouse Cafe — 1 test CKB</h1>
      <div class="stamp ${esc(r.stage)}">${esc(r.stage.toUpperCase())}</div>
      <div class="proof-hash"><span class="ph-label">Payment hash</span><code class="ph-value">${esc(r.hash)}</code></div>
      <div class="proof-grid">
        <div class="proof-row"><span>Stage</span><strong>${esc(r.stage)}${r.expired ? ' (expired)' : ''}</strong></div>
        <div class="proof-row"><span>Gatehouse Cafe invoice</span><strong>${esc(r.invoiceStatus ?? '—')}</strong></div>
        <div class="proof-row"><span>CG Airlines payment</span><strong>${esc(r.paymentStatus ?? '—')}</strong></div>
        <div class="proof-row"><span>Created</span><strong>${esc(watDateTime(r.createdAt))}</strong></div>
        <div class="proof-row"><span>Updated</span><strong>${esc(watDateTime(r.updatedAt))}</strong></div>
        ${fee != null ? `<div class="proof-row"><span>Routing fee</span><strong>${esc(fee)} test CKB</strong></div>` : ''}
        ${after ? `
        <div class="proof-row"><span>CG Airlines balance</span><strong>${esc(ckb(before.sponsor))} → ${esc(ckb(after.sponsor))}</strong></div>
        <div class="proof-row"><span>Gatehouse Cafe balance</span><strong>${esc(ckb(before.cafe))} → ${esc(ckb(after.cafe))}</strong></div>` : ''}
      </div>
      ${r.shared ? '<p class="pass-note">Other reservations overlapped this one. Channel totals are shared; these statuses are for this payment hash only.</p>' : ''}
      ${txUrl ? `<p class="proof-funding"><a href="${esc(txUrl)}" target="_blank" rel="noopener noreferrer">Funding on CKB ↗</a> — channel funding is on-chain. Pickups happen inside Fiber.</p>` : ''}
      ${state.checkResult && state.checkResult.hash === r.hash ? `<p class="proof-check">Rechecked ${esc(watTime(state.checkResult.checkedAt, true))}: nodes report ${esc(state.checkResult.invoiceStatus)} / ${esc(state.checkResult.paymentStatus)}${state.checkResult.invoiceStatus === (r.invoiceStatus ?? '') && state.checkResult.paymentStatus === (r.paymentStatus ?? '') ? ' — agreeing with this receipt.' : ' — different from the stored receipt; treat the receipt as unconfirmed.'}</p>` : ''}
      ${state.checkError ? `<p class="pass-warn">${esc(state.checkError)}</p>` : ''}
      <div class="pass-actions">
        <button class="btn" data-action="proof-copy" type="button">Copy receipt link</button>
        <button class="btn" data-action="proof-recheck" type="button" ${state.checkingNow ? 'disabled' : ''}>${state.checkingNow ? 'Checking nodes…' : 'Recheck both nodes'}</button>
        <button class="btn" data-action="download" type="button">Download JSON</button>
        <a class="btn gold" href="${BASE}">Get a pass →</a>
      </div>
      <p class="pass-fine dim">Recorded node observations, not an independent signature. Release keys never appear here.</p>
    </div>`;
}

async function downloadJSON() {
  if (!proof) return;
  try {
    const { receipt } = await request(`receipt/${proof}`);
    const out = { product: 'TarmacHold public receipt', receipt, freshCheck: state.checkResult ?? null, note: 'Node observations as served by the public demo gateway. Not independently signed proof.' };
    const blob = new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `tarmachold-receipt-${proof.slice(2, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  } catch {
    announce('Could not build the download right now.');
  }
}

// ---------------- cafe view ----------------
let scanSeq = 0;
function renderCafeActive() {
  const el = document.getElementById('active-order');
  if (!el) return;
  if (state.boardError || state.board?.nodes !== 'verified' || state.board?.channel?.state !== 'ready') {
    delete el.dataset.version;
    el.innerHTML = '<p class="cafe-active-note dim">Channel unavailable — do not serve against held codes right now.</p>';
    return;
  }
  const active = state.board?.active ?? (state.board?.recent ?? []).filter(row => !TERMINAL.includes(row.stage));
  const markup = `<div class="queue-head"><h2>Active reservations</h2><b>${active.length}</b></div>` +
    (active.length ? active.map(row => `
      <a class="cafe-active-note" href="${esc(receiptUrl(row.hash))}" target="_blank" rel="noopener noreferrer">
        <strong class="mono">#${esc(row.ref)}</strong>
        <span>${row.stage === 'held' ? '1 test CKB held · not paid' : esc(row.stage)}</span><span>↗</span>
      </a>`).join('') : '<p class="queue-empty">No one waiting. New reservations appear here automatically.</p>');
  if (el.dataset.version !== markup) {
    el.innerHTML = markup;
    el.dataset.version = markup;
  }
}

function scanOutcome(html) {
  document.getElementById('scan-result').innerHTML = html;
}

// poll read-only until the network reaches a terminal verdict — never re-sends
async function followOutcome(hash, seq, uncertain) {
  const resElId = 'scan-result';
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (seq !== scanSeq) return; // a newer scan owns the banner now
    await new Promise((r) => setTimeout(r, 2000));
    if (seq !== scanSeq) return;
    let receipt;
    try {
      ({ receipt } = await request(`receipt/${hash}`));
    } catch { continue; }
    if (seq !== scanSeq) return;
    if (!TERMINAL.includes(receipt.stage)) continue;
    showPaidOutcome(receipt, true, uncertain);
    refreshBoard();
    return;
  }
  if (seq === scanSeq) {
    scanOutcome(`<div class="scan-outcome err"><strong>Still unconfirmed.</strong> The network has not reached a verdict — do not serve. <a href="${esc(receiptUrl(hash))}" target="_blank" rel="noopener noreferrer">Watch the receipt ↗</a></div>`);
  }
}

function showPaidOutcome(receipt, uncertain, wasAmbiguous) {
  const link = `<a href="${esc(receiptUrl(receipt.hash))}" target="_blank" rel="noopener noreferrer">Full proof ↗</a>`;
  if (receipt.stage !== 'paid') {
    scanOutcome(`<div class="scan-outcome err"><strong>Not paid — ${esc(receipt.stage)}.</strong> Do not serve. ${link}</div>`);
    return;
  }
  if (uncertain || wasAmbiguous) {
    scanOutcome(`<div class="scan-outcome dup"><strong>Payment confirmed.</strong> Check the handoff before serving; do not serve twice.<span class="so-ref">${esc(receipt.ref)} · ${link}</span></div>`);
  } else {
    scanOutcome(`<div class="scan-outcome ok"><strong>Payment confirmed.</strong> Hand over one pack.<span class="so-ref">${esc(receipt.ref)} · ${esc(receipt.invoiceStatus ?? '')}/${esc(receipt.paymentStatus ?? '')} · ${link}</span></div>`);
  }
}

async function onCafeScan(payload) {
  const seq = ++scanSeq;
  scanOutcome('<p class="scan-checking">Checking with both nodes…</p>');
  let result;
  try {
    result = await request('settle', payload);
  } catch (err) {
    if (seq !== scanSeq) return;
    if (err.status >= 400 && err.status < 500) {
      scanOutcome(`<div class="scan-outcome err"><strong>Not confirmed.</strong> ${esc(err.message || 'Try scanning again.')}</div>`);
      return;
    }
    // answer lost — follow read-only; never scan-and-pray, never re-send
    scanOutcome('<p class="scan-checking">Answer lost — following the order read-only…</p>');
    followOutcome(payload.hash, seq, true);
    return;
  }
  if (seq !== scanSeq) return;
  const { receipt } = result;
  const duplicate = result.duplicate && receipt.stage === 'paid';
  if (duplicate) {
    scanOutcome(`<div class="scan-outcome dup"><strong>Already redeemed.</strong> Do not hand over another pack.<span class="so-ref"><a href="${esc(receiptUrl(receipt.hash))}" target="_blank" rel="noopener noreferrer">Full proof ↗</a></span></div>`);
  } else if (receipt.stage === 'paid') {
    showPaidOutcome(receipt, false, false);
  } else {
    // settling or anything non-terminal: follow until the network decides
    scanOutcome('<p class="scan-checking">Release in progress — waiting for both nodes…</p>');
    followOutcome(receipt.hash, seq, true);
  }
  refreshBoard();
}

// ---------------- boot ----------------
function mountTheme() {
  const root = document.documentElement;
  const icons = {
    system: '<rect x="2" y="4" width="20" height="13" rx="2"/><path d="M12 17v4m-4 0h8"/>',
    light: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>',
    dark: '<path d="M20.7 14.3A9 9 0 0 1 9.7 3.3a9 9 0 1 0 11 11Z"/>',
  };
  const svg = path => `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
  const label = value => value[0].toUpperCase() + value.slice(1);
  const control = document.createElement('div');
  control.className = 'theme-switch';
  control.innerHTML = `
    <button type="button" id="appearance" aria-haspopup="menu" aria-expanded="false" aria-controls="theme-menu"></button>
    <div id="theme-menu" role="menu" aria-label="Appearance" hidden>
      <div class="theme-heading" aria-hidden="true">Appearance</div>
      ${Object.entries(icons).map(([value, path]) => `
        <button type="button" role="menuitemradio" tabindex="-1" value="${value}">
          ${svg(path)}${label(value)}<span class="theme-check">${svg('<path d="m5 12 4 4L19 6" stroke-width="3"/>')}</span>
        </button>`).join('')}
    </div>`;
  const trigger = control.querySelector('#appearance');
  const menu = control.querySelector('#theme-menu');
  const options = [...menu.querySelectorAll('button')];
  function sync() {
    const value = root.dataset.appearance || 'system';
    trigger.value = value;
    trigger.setAttribute('aria-label', `Appearance: ${label(value)}`);
    trigger.innerHTML = `${svg(icons[value])}<span>${label(value)}</span>${svg('<path d="m6 9 6 6 6-6"/>')}`;
    for (const option of options) option.setAttribute('aria-checked', String(option.value === value));
  }
  sync();
  // The first-paint script also updates the choice after tab sync and history navigation.
  new MutationObserver(sync).observe(root, { attributes:true, attributeFilter:['data-appearance'] });
  function open(option) {
    trigger.setAttribute('aria-expanded', 'true');
    menu.hidden = false;
    (option || options.find(item => item.value === trigger.value)).focus({preventScroll:true});
  }
  function close(restore = false) {
    menu.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    if (restore) trigger.focus({preventScroll:true});
  }
  trigger.addEventListener('click', () => menu.hidden ? open() : close(true));
  trigger.addEventListener('keydown', e => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    open(e.key === 'ArrowDown' ? options[0] : options.at(-1));
  });
  for (const option of options) option.addEventListener('click', () => {
    trigger.value = option.value;
    trigger.dispatchEvent(new Event('change', {bubbles:true}));
    close(true);
  });
  menu.addEventListener('mousedown', e => e.preventDefault()); // Safari: keep clicks from stealing focus mid-navigation
  menu.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.preventDefault(); close(true); return; }
    if (e.key === 'Tab') { close(true); return; } // default navigation continues from the trigger
    const i = options.indexOf(document.activeElement);
    const next = { ArrowDown:(i+1)%options.length, ArrowUp:(i+options.length-1)%options.length, Home:0, End:options.length-1 }[e.key];
    if (typeof next === 'number') { e.preventDefault(); options[next].focus({preventScroll:true}); }
  });
  document.addEventListener('pointerdown', e => { if (!menu.hidden && !control.contains(e.target)) close(); });
  control.addEventListener('focusout', e => { if (!menu.hidden && !control.contains(e.relatedTarget)) close(); });
  document.querySelector('.live-top .mode-chip').append(control);
}
function boot() {
  shell();
  mountTheme();
  if (proof) {
    refreshBoard().finally(() => renderProof(true)); // funding link even if the receipt is faster
    const proofTimer = setInterval(() => { // auto-update until terminal, read-only, never spends
      if (proofTerminal) { clearInterval(proofTimer); return; }
      renderProof();
    }, 4000);
    setInterval(refreshBoard, 6000);
    return;
  }
  if (cafe) {
    mountCounter(document.getElementById('counter'), onCafeScan, () => {
      const el = document.getElementById('scan-result');
      if (el) el.innerHTML = ''; // any new scan clears the previous outcome
      scanSeq++; // and invalidates any older follow-up polling
    });
    refreshBoard();
    document.addEventListener('visibilitychange', refreshBoard);
    setInterval(refreshBoard, 4000);
    return;
  }
  // passenger: restore a session owner or a finished pass hash — never allocate on visit
  state.owner = loadOwner();
  const hash = state.owner?.hash ?? loadPassHash();
  if (hash) {
    state.receipt = { hash, stage: 'checking' }; // placeholder until first poll
    const gen = state.gen;
    request(`receipt/${hash}`).then(({ receipt }) => {
      if (gen !== state.gen || receipt.hash !== hash) return;
      acceptReceipt(receipt, gen);
    }).catch(() => {
      if (gen !== state.gen) return;
      state.receipt = null;
      if (!state.owner) { try { sessionStorage.removeItem(passKey); } catch { /* denied */ } }
      state.uncertain = !!state.owner;
      passKey2 = '';
      renderPass(true);
    });
  }
  renderPass(true);
  refreshBoard();
  setInterval(refreshBoard, 6000);
  setInterval(refreshReceipt, 2000);
}
boot();
