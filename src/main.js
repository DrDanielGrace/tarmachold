import '@fontsource-variable/plus-jakarta-sans';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import '@fontsource/ibm-plex-mono/600.css';
import './style.css';
import { createIcons, Building2, User, Store, CircleHelp, X, ChevronDown, ShieldCheck, Camera, ImageUp, ExternalLink } from 'lucide';
import QRCode from 'qrcode';
import jsQR from 'jsqr';
import { wingMark, lagosScene, cafePack, planeIcon } from './art.js';
import { railHTML, ledgerHTML, ledgerRowDialogHTML } from './desk.js';

const hosted = import.meta.env.MODE === 'walkthrough';
async function request(path, opts) {
  if (hosted) return (await import('./walkthrough.js')).walkthrough(path, opts);
  return fetch(`/tarmachold/api/${path}`, opts);
}
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const hex = (bytes) => '0x' + Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
const hexToBytes = (h) => new Uint8Array(h.slice(2).match(/.{2}/g).map(b => parseInt(b, 16)));
const TERMINAL = ['paid', 'cancelled', 'failed'];

const state = {
  view: 'sponsor', // fixed at boot from ?view= — these are demo perspectives, not authentication
  trip: null,
  network: null, // {mode, actionsEnabled, otherPreview, status}
  showQR: false,
  qrPayload: null,
  detailsOpen: false,
  busy: false,
  scanError: null,
  cameraOn: false,
  justPickedUp: false,
  duplicatePickup: false,
  bootError: null,
  flapPlayed: false,
  gen: 0,
  renderedKey: '',
};

// permanent live region — outside #app so re-renders never drop announcements
const liveEl = document.createElement('div');
liveEl.className = 'live-region';
liveEl.setAttribute('aria-live', 'polite');
document.body.appendChild(liveEl);
function announce(msg) { liveEl.textContent = msg; }

// ---------- secrets: generated on the phone at reserve time, shared only inside
// the one-time pickup QR at the counter. sessionStorage per order, cleared on terminal.
function secretKey(id) { return `th-secret-${id}`; }
function getSecret(id) { return sessionStorage.getItem(secretKey(id)); }
function clearSecret(id) { sessionStorage.removeItem(secretKey(id)); }

async function makeSecret() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const hash = hex(await crypto.subtle.digest('SHA-256', bytes));
  return { secret: hex(bytes), hash };
}

// ---------- api ----------
async function api(path, opts = {}) {
  const res = await request(`trips${path}`, {
    ...opts,
    headers: { 'content-type': 'application/json' },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `request failed (${res.status})`);
  return body;
}

function viewUrl(id, view = state.view) {
  return `/tarmachold/?trip=${id}&view=${view}`;
}

function adoptTrip(trip) {
  state.trip = trip;
  state.gen++;
  sessionStorage.setItem('th-current', trip.id);
  // keep the current view pinned in the URL so reload/polling never jumps roles
  history.replaceState(null, '', viewUrl(trip.id));
  if (TERMINAL.includes(trip.stage)) {
    clearSecret(trip.id);
    state.showQR = false;
    state.qrPayload = null;
  }
}

const isSim = () => state.trip ? state.trip.mode === 'sim' : state.network?.mode !== 'fiber';
const locked = () => state.network?.actionsEnabled !== true;

let refreshInflight = false;
async function refresh() {
  if (!state.trip || TERMINAL.includes(state.trip.stage) || refreshInflight) return;
  refreshInflight = true;
  const id = state.trip.id;
  const gen = state.gen;
  try {
    const { trip } = await api(`/${id}`);
    if (trip.id !== state.trip?.id || gen !== state.gen) return;
    const key = `${trip.updatedAt}|${trip.stage}`;
    const unchanged = key === state.renderedKey;
    const wasTerminal = TERMINAL.includes(state.trip.stage);
    state.trip = trip;
    if (!wasTerminal && trip.stage === 'paid') state.justPickedUp = true;
    if (TERMINAL.includes(trip.stage)) {
      clearSecret(trip.id);
      stopCamera();
      refreshNetwork(); // channel balances move on settlement — keep the rail honest
    }
    if (trip.stage !== 'held') {
      state.showQR = false;
      state.qrPayload = null;
    }
    if (unchanged && !state.justPickedUp) return;
    render();
  } catch { /* keep showing last known state */ } finally {
    refreshInflight = false;
  }
}

// network rail is refreshed surgically — never re-renders the pass, dialog, focus or QR
let railKey = '';
async function refreshNetwork() {
  try {
    const res = await request('network');
    const net = await res.json();
    const key = JSON.stringify(net);
    state.network = net;
    if (key !== railKey) {
      railKey = key;
      const el = document.querySelector('.rail');
      if (el && state.view === 'sponsor') {
        const html = railHTML(net);
        const tmp = document.createElement('div');
        tmp.innerHTML = html;
        el.replaceWith(tmp.firstElementChild);
      }
    }
  } catch { /* best effort — rail keeps last known state */ }
}

// ledger is fetched and painted independently — a row appearing never re-renders the pass
async function refreshLedger() {
  if (state.view !== 'sponsor') return;
  try {
    const res = await request('recent');
    const data = await res.json();
    const el = document.getElementById('ledger-slot');
    if (el) {
      el.innerHTML = ledgerHTML(data.rows, data.mode);
      bindLedger(el);
    }
  } catch { /* ledger is best-effort */ }
}

function bindLedger(slot) {
  slot.querySelectorAll('tr[data-ref]').forEach(row => {
    const open = async () => {
      try {
        const res = await request('recent');
        const data = await res.json();
        const r = data.rows.find(x => x.ref === row.dataset.ref);
        if (!r) return;
        const dlg = document.getElementById('row-dialog');
        dlg.querySelector('.dialog-inner').innerHTML =
          `<button class="dialog-close" data-close-row aria-label="Close"><i data-lucide="x"></i></button>` + ledgerRowDialogHTML(r, data.mode);
        createIcons({ icons: { X } });
        dlg.querySelector('[data-close-row]').addEventListener('click', () => dlg.close());
        dlg.showModal();
      } catch { /* ignore */ }
    };
    row.addEventListener('click', open);
    row.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
  });
}

async function newTrip() {
  const { trip } = await api('', { method: 'POST', body: '{}' });
  adoptTrip(trip);
  state.justPickedUp = false;
  state.duplicatePickup = false;
  render();
  refreshLedger();
}

function hasActiveOrder() {
  return state.trip && !TERMINAL.includes(state.trip.stage);
}

// ---------- actions ----------
async function act(fn) {
  if (state.busy) return;
  state.busy = true;
  render();
  try {
    await fn();
  } catch (err) {
    state.error = err.message;
    announce(err.message);
  } finally {
    state.busy = false;
    render();
  }
  refresh();
  refreshLedger();
}

const doApprove = () => act(async () => {
  const { trip } = await api(`/${state.trip.id}/approve`, { method: 'POST', body: '{}' });
  adoptTrip(trip);
  // sponsor STAYS sponsor — the passenger uses their own link
  announce('Refreshment approved. Share the passenger link — they choose whether to claim.');
});

const doReserve = () => act(async () => {
  const id = state.trip.id;
  let secret = getSecret(id);
  let hash;
  if (secret) {
    hash = hex(await crypto.subtle.digest('SHA-256', hexToBytes(secret)));
  } else {
    const made = await makeSecret();
    secret = made.secret;
    hash = made.hash;
    sessionStorage.setItem(secretKey(id), secret);
  }
  const { trip } = await api(`/${id}/reserve`, { method: 'POST', body: JSON.stringify({ hash }) });
  adoptTrip(trip);
  if (trip.stage === 'held') {
    announce('Pack reserved. Not paid yet. Show the pickup code only at the counter.');
  } else {
    announce('Reservation not confirmed.');
  }
});

const doCancel = () => act(async () => {
  const { trip } = await api(`/${state.trip.id}/cancel`, { method: 'POST', body: '{}' });
  adoptTrip(trip);
  state.showQR = false;
  if (trip.stage === 'cancelled') announce('Order cancelled. No payment was completed.');
});

// The exact same validation path for same-device simulation, camera scans and uploads.
async function settleFromPayload(rawPayload) {
  let parsed;
  try { parsed = JSON.parse(rawPayload); } catch { throw new Error('That code is not a TarmacHold pickup code.'); }
  if (parsed?.v !== 1 || !UUID_RE.test(parsed.id || '') || !/^0x[0-9a-f]{64}$/.test(parsed.secret || '')) {
    throw new Error('That code is not a TarmacHold pickup code.');
  }
  const lookup = await api(`/${parsed.id}`).catch(() => { throw new Error('This order is not known here.'); });
  const alreadyPaid = lookup.trip.stage === 'paid';
  const { trip } = await api(`/${parsed.id}/settle`, { method: 'POST', body: JSON.stringify({ secret: parsed.secret }) });
  // adopt whatever order the scan belongs to — even if it differs from the current one
  adoptTrip(trip);
  state.justPickedUp = !alreadyPaid && trip.stage === 'paid';
  state.duplicatePickup = alreadyPaid && trip.stage === 'paid';
  startPolling(); // an unlinked scanner has no boot-time trip — keep it live after adopting one
  return { trip, alreadyPaid };
}

function announceScan(trip, alreadyPaid) {
  if (trip.stage === 'paid' && !alreadyPaid) {
    announce(state.view === 'cafe' ? 'The cafe can now hand over the pack.' : 'Payment confirmed.');
  } else if (alreadyPaid) {
    announce('Already redeemed. Do not hand over another pack.');
  } else if (trip.stage !== 'paid') {
    announce('The network has not confirmed payment yet — still checking.');
  }
}

const doReleaseAtCounter = () => act(async () => {
  if (!state.qrPayload) throw new Error('Show the pickup QR first.');
  const yes = window.confirm('Release 1 test CKB from the sponsor to Gatehouse Cafe now? Only confirm at pickup.');
  if (!yes) return;
  const { trip, alreadyPaid } = await settleFromPayload(state.qrPayload);
  announceScan(trip, alreadyPaid);
});

const doSimulateScan = () => act(async () => {
  if (!state.qrPayload) throw new Error('Show the pickup QR first.');
  const { trip, alreadyPaid } = await settleFromPayload(state.qrPayload);
  // stays in the passenger view — this is a one-screen walkthrough shortcut, not a role switch
  announceScan(trip, alreadyPaid);
});

async function showPickupQR() {
  const trip = state.trip;
  const secret = getSecret(trip.id);
  if (!secret) {
    state.error = 'This device does not hold the release key. If the phone is lost, cancel the order and the sponsor can issue a fresh trip.';
    announce(state.error);
    render();
    return;
  }
  const digest = hex(await crypto.subtle.digest('SHA-256', hexToBytes(secret)));
  if (!trip.hash || digest !== trip.hash) {
    state.error = 'Stored key does not match this order — refusing to show a pickup code.';
    render();
    return;
  }
  state.qrPayload = JSON.stringify({ v: 1, id: trip.id, secret });
  state.showQR = true;
  render();
}

// ---------- countdown ----------
function countdown(to) {
  if (!to) return '';
  const ms = Date.parse(to) - Date.now();
  if (ms <= 0) return 'expiring…';
  const m = Math.floor(ms / 60000), s = Math.floor((ms % 60000) / 1000);
  return `${m}:${String(s).padStart(2, '0')}`;
}
setInterval(() => {
  const el = document.querySelector('[data-countdown]');
  if (el && state.trip) el.textContent = countdown(state.trip.expiresAt);
}, 1000);

// ---------- render ----------
function esc(s) { return String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

function splitFlap(word) {
  const cls = state.flapPlayed ? 'settled' : '';
  return `<div class="splitflap ${cls}" aria-label="${word}">${word.split('').map((ch, i) =>
    `<span style="animation-delay:${i * 70}ms">${ch}</span>`).join('')}</div>`;
}

function stepInfo(trip) {
  const order = { offer: 1, approved: 2, reserving: 0, held: 3, settling: 0, paid: 4, cancelling: 0, cancelled: 4, failed: 4 };
  const n = order[trip?.stage] ?? 1;
  const labels = { 0: 'Checking', 1: 'Step 1 · Sponsor approves', 2: 'Step 2 · Passenger claims', 3: 'Step 3 · Pickup at the cafe', 4: 'Journey complete' };
  return { n, pct: Math.min(100, (Math.max(n, 1) / 4) * 100), label: labels[n] };
}

function stageTitle(t) {
  const cafe = state.view === 'cafe';
  const titles = {
    offer: state.view === 'passenger' ? 'Waiting for your<br>travel desk.' : 'Cover a snack<br>for the delay.',
    approved: 'A treat for<br>the wait.',
    reserving: 'Checking payment',
    held: state.showQR ? 'Your pickup code' : cafe ? 'Ready to scan' : 'Your pack is held.',
    settling: 'Checking payment',
    cancelling: 'Checking cancellation',
    paid: 'Payment confirmed!',
    cancelled: 'Trip closed.',
    failed: 'No reservation.',
  };
  return titles[t?.stage] || titles.offer;
}

function packCard() {
  return `
    <div class="pack-card">
      ${cafePack(76)}
      <div><div class="pack-name">Coffee &amp; puff-puff pack</div>
      <div class="pack-venue">Gatehouse Cafe · Gate B4</div></div>
      <div class="pack-price">1 test CKB<small>fixed pack</small></div>
    </div>`;
}

const REASSURE = `<div class="reassure"><i data-lucide="shield-check"></i>No wallet needed. The passenger pays nothing.</div>`;

function stubContent() {
  const t = state.trip;
  if (!t) {
    if (state.bootError) {
      return `<h1 class="stub-title">Connection trouble</h1>
        <p class="stub-sub">${esc(state.bootError)}</p>
        <button class="cta" data-action="retry-boot">Try again <span class="arrow">→</span></button>`;
    }
    if (state.view === 'cafe') {
      // unlinked counter — scan any passenger code, no order needed
      return `<h1 class="stub-title">Ready to scan</h1>
        <p class="stub-sub">Scan the passenger's pickup code when they arrive at the counter.</p>${packCard()}
        <div class="note-strip note-wait">Only hand over a pack after a scan confirms payment.</div>
        ${scanUI(state.busy ? 'disabled' : '')}`;
    }
    const msg = state.network?.mode === 'fiber' ? 'Checking network…' : 'Preparing your fictional trip…';
    return `<p class="stub-sub">${msg}</p>`;
  }
  const step = stepInfo(t);
  const head = `
    <div class="step-row">
      <span class="step-no mono">${esc(step.label).toUpperCase()}</span>
      <span class="progress" aria-hidden="true"><i style="width:${step.pct}%"></i></span>
    </div>
    <h1 class="stub-title">${stageTitle(t)}</h1>`;
  let body = '';
  if (state.view === 'cafe') body = cafeContent(t);
  else if (state.view === 'passenger') body = passengerContent(t);
  else body = sponsorContent(t);
  if (state.busy) body += '<div class="busy-ind" role="status">Confirming…</div>';
  if (state.error) {
    const errHtml = `<div class="note-strip note-err" role="alert">${esc(state.error)}</div>`;
    state.error = null;
    return head + errHtml + body;
  }
  return head + body;
}

function receiptHTML(t) {
  const paid = t.stage === 'paid';
  const failed = t.stage === 'failed';
  const timedOut = t.error?.category === 'expired';
  const stamp = paid ? 'PAID' : (failed ? 'FAILED' : 'CANCELLED');
  const when = t.updatedAt ? new Date(t.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
  let sub;
  if (paid) {
    if (state.view === 'cafe') {
      sub = state.duplicatePickup ? 'Already redeemed. Do not hand over another pack.'
        : state.justPickedUp ? 'The cafe can now hand over the pack.'
        : 'Already paid. Check the handoff before serving. Do not give out a second pack.';
    } else if (state.view === 'passenger') {
      sub = 'Your sponsor paid the cafe. Enjoy your pack!';
    } else {
      sub = t.mode === 'fiber'
        ? 'Payment confirmed by both nodes.'
        : 'Payment confirmed in the simulation — a scan stands in for the counter handoff.';
    }
  } else if (failed) {
    sub = 'This order could not be completed. Nothing was paid.';
  } else {
    sub = timedOut
      ? 'The pickup window expired — the hold was released. Nothing was paid.'
      : 'Boarding started — the hold was cancelled. Nothing was paid.';
  }
  const canRestart = state.view === 'sponsor' && !hasActiveOrder();
  return `
    <p class="stub-sub">${sub}</p>
    <div class="receipt ${state.justPickedUp && paid ? 'burst' : ''}">
      <span class="stamp ${paid ? 'paid' : 'cancelled'}">${stamp}</span>
      <h2>Gatehouse Cafe · Gate B4</h2>
      <dl>
        <dt>Pack</dt><dd>Coffee &amp; puff-puff</dd>
        <dt>Amount</dt><dd>1 test CKB (Fibt)</dd>
        <dt>Time</dt><dd>${esc(when)}</dd>
        <dt>Order</dt><dd>${esc(t.id.slice(0, 8))}…</dd>
        <dt>Mode</dt><dd>${t.mode === 'sim' ? 'Simulation' : 'Fiber testnet'}</dd>
      </dl>
    </div>
    ${canRestart ? `<button class="cta" data-action="newtrip">${isSim() ? 'Start a new fictional trip' : 'New trip'} <span class="arrow">→</span></button>` : ''}
    ${REASSURE}`;
}

function cancelBtn(t) {
  if (!['approved', 'held'].includes(t.stage)) return '';
  if (locked()) return '';
  return `<button class="cta-secondary cta-danger" data-action="boarding">Boarding started — cancel</button>`;
}

function lockedNote() {
  const other = state.network?.otherPreview;
  const st = state.network?.status;
  let line;
  if (!st || st.nodes !== 'verified') {
    line = '<strong>Testnet setup.</strong> Unable to verify the channel. Payments are locked.';
  } else if (st.channel?.state === 'ready') {
    line = '<strong>Testnet setup.</strong> Nodes verified and a channel exists, but approvals are locked on this preview — no payment can start here.';
  } else {
    line = '<strong>Testnet setup.</strong> Nodes verified, but the shared channel is not ready.';
  }
  return `
    <div class="note-strip note-wait">${line}
    ${other ? `<a class="inline-link" href="${esc(other)}/tarmachold/" target="_blank" rel="noopener noreferrer">Try walkthrough ↗</a>` : ''}</div>`;
}

// ---------- sponsor desk ----------
function sponsorContent(t) {
  const busy = state.busy ? 'disabled' : '';
  const pack = packCard();
  if (TERMINAL.includes(t.stage)) return receiptHTML(t);
  if (t.stage === 'reserving' || t.stage === 'settling' || t.stage === 'cancelling') {
    return `
      <p class="stub-sub">One moment.</p>${pack}
      <div class="note-strip note-info"><span class="countdown">${t.stage === 'cancelling' ? 'Checking cancellation' : 'Checking payment'}</span> — the network is confirming. No second payment can be issued while this is unresolved.</div>
      ${REASSURE}`;
  }
  if (t.stage === 'offer') {
    if (locked()) {
      return `
        <p class="stub-sub">This desk is read-only while payment setup is in progress.</p>${pack}
        ${lockedNote()}
        ${REASSURE}`;
    }
    return `
      <p class="stub-sub">A corporate travel desk covers one cafe pack for a delayed passenger on CG&nbsp;218.</p>${pack}
      <button class="cta" data-action="approve" ${busy}>Approve refreshment <span class="arrow">→</span></button>
      ${REASSURE}`;
  }
  if (t.stage === 'approved') {
    return `
      <p class="stub-sub">The passenger chooses whether to claim. No second approval.</p>${pack}
      <div class="note-strip note-ok">Waiting for the passenger to claim · approval expires in <span class="countdown" data-countdown>${countdown(t.expiresAt)}</span></div>
      <div class="btn-row">
        <a class="cta" href="${esc(viewUrl(t.id, 'passenger'))}" target="_blank" rel="noopener noreferrer">Open passenger pass <span class="ext">↗</span></a>
        <button class="cta-secondary" data-action="copylink" ${busy}>${hosted ? 'Copy link for this browser' : 'Copy passenger link'}</button>
      </div>
      ${cancelBtn(t)}
      ${REASSURE}`;
  }
  // held
  return `
    <p class="stub-sub">The passenger has claimed the pack. You pay when they release it at pickup.</p>${pack}
    <div class="note-strip note-info"><strong>Reserved — not paid yet.</strong> Funds are held; the passenger releases them at the counter.</div>
    ${cancelBtn(t)}
    ${REASSURE}`;
}

// ---------- passenger ----------
function passengerContent(t) {
  const busy = state.busy ? 'disabled' : '';
  const sim = t.mode === 'sim';
  const pack = packCard();
  if (TERMINAL.includes(t.stage)) return receiptHTML(t);
  if (t.stage === 'reserving' || t.stage === 'settling' || t.stage === 'cancelling') {
    return `
      <p class="stub-sub">One moment.</p>${pack}
      <div class="note-strip note-info"><span class="countdown">${t.stage === 'cancelling' ? 'Checking cancellation' : 'Checking payment'}</span> — the network is confirming.</div>
      ${REASSURE}`;
  }
  if (t.stage === 'offer') {
    return `
      <p class="stub-sub">Your flight is delayed 135 minutes. If your travel desk approves it, a snack pack is on them.</p>${pack}
      <div class="note-strip note-wait">Nothing is approved yet — waiting for your travel desk.</div>
      ${REASSURE}`;
  }
  if (t.stage === 'approved') {
    if (locked()) {
      return `
        <p class="stub-sub">Your sponsor covers a pack at Gatehouse Cafe.</p>${pack}
        ${lockedNote()}
        ${REASSURE}`;
    }
    return `
      <p class="stub-sub">Good news — your sponsor covers a pack at Gatehouse Cafe. Claim it now; you pay nothing.</p>${pack}
      <div class="note-strip note-ok">Approval expires in <span class="countdown" data-countdown>${countdown(t.expiresAt)}</span></div>
      <button class="cta" data-action="reserve" ${busy}>Claim my pack <span class="arrow">→</span></button>
      ${REASSURE}`;
  }
  if (t.stage === 'held') {
    if (state.showQR) {
      const liveScan = !sim ? `
        <button class="cta" data-action="release-counter" ${busy}>Release at counter <span class="arrow">→</span></button>
        <p class="scan-shortcut">On one screen? Confirm here instead of scanning.</p>` : '';
      return `
        <p class="stub-sub">Show this one-time code at the counter.</p>
        <div class="qr-zone">
          <div id="qr-mount"></div>
          <div class="qr-hint">Gatehouse Cafe · 1 test CKB. Show only at pickup.<br>Anyone with this code can release payment. · <span class="countdown" data-countdown>${countdown(t.expiresAt)}</span></div>
        </div>
        ${sim ? `<button class="cta" data-action="simulate-scan" ${busy}>Simulate cafe scan <span class="arrow">→</span></button>` : liveScan}
        <button class="cta-secondary" data-action="hide-qr">Hide the code</button>
        ${cancelBtn(t)}
        ${REASSURE}`;
    }
    return `
      <p class="stub-sub">The cafe can see your payment is held. Pick up your pack before boarding.</p>${pack}
      <div class="note-strip note-info"><strong>Reserved — not paid yet.</strong> ${sim ? 'Show the cafe your QR at pickup.' : 'Release at pickup or show the cafe your QR.'} Hold expires in <span class="countdown" data-countdown>${countdown(t.expiresAt)}</span></div>
      <button class="cta" data-action="show-qr" ${busy}>Show pickup QR <span class="arrow">→</span></button>
      ${cancelBtn(t)}
      ${REASSURE}`;
  }
  return `<p class="stub-sub">Loading…</p>`;
}

// ---------- cafe ----------
function cafeContent(t) {
  const busy = state.busy ? 'disabled' : '';
  const pack = packCard();
  if (TERMINAL.includes(t.stage)) return receiptHTML(t) + scanBlock(busy);
  if (t.stage === 'held') {
    return `
      <p class="stub-sub">A payment for one pack is currently held. Scan the passenger's code to release it.</p>${pack}
      <div class="note-strip note-ok">Funds are held for this counter — verify the scan confirms before handing over the pack.</div>
      ${scanUI(busy)}`;
  }
  if (['reserving', 'settling', 'cancelling'].includes(t.stage)) {
    return `
      <p class="stub-sub">One moment.</p>${pack}
      <div class="note-strip note-info"><span class="countdown">Checking payment</span> — the network is confirming.</div>
      ${scanUI(busy)}`;
  }
  return `
    <p class="stub-sub">Scan the passenger's pickup code when they arrive at the counter.</p>${pack}
    <div class="note-strip note-wait">No payment is held yet. Only hand over a pack after a scan confirms payment.</div>
    ${scanUI(busy)}`;
}

function scanBlock(busy) {
  return `<div style="margin-top:14px">${scanUI(busy)}</div>`;
}

function scanUI(busy) {
  return `
    <div class="scan-box">
      ${state.cameraOn ? '<video id="scan-video" playsinline muted></video>' : ''}
      <div class="scan-btns">
        <button class="cta-secondary" data-action="camera" ${busy}><i data-lucide="camera" style="width:15px;height:15px;vertical-align:-3px"></i> ${state.cameraOn ? 'Stop camera' : 'Scan with camera'}</button>
        <button class="cta-secondary" data-action="upload" ${busy}><i data-lucide="image-up" style="width:15px;height:15px;vertical-align:-3px"></i> Upload a QR image</button>
      </div>
      <input type="file" id="qr-file" accept="image/*" class="sr-only">
      <div class="scan-status" id="scan-status">${esc(state.scanError || 'Camera stays on this device — nothing is uploaded.')}</div>
    </div>`;
}

function timelineHTML(t) {
  const stage = t?.stage || 'offer';
  const idx = { offer: 0, approved: 1, reserving: 1, held: 2, settling: 2, paid: 3, cancelling: 2, cancelled: -1, failed: -1 }[stage] ?? 0;
  const steps = ['Sponsor', ['offer','approved','reserving'].includes(stage)?'Reserve':'Reserved', stage==='paid'?'Payment confirmed':stage==='cancelled'?'Cancelled':stage==='failed'?'Failed':'Pickup'];
  let html = '';
  steps.forEach((label, i) => {
    const cls = (idx === 3 || idx > i) ? 'done' : (idx === i ? 'now' : '');
    html += `<span class="tl-step ${cls}"><span class="tl-dot"></span>${label}</span>`;
    if (i < steps.length - 1) html += `<span class="tl-line ${(idx === 3 || idx > i) ? 'done' : ''}"></span>`;
  });
  const terminal = stage === 'paid' ? ' — complete' : stage === 'cancelled' ? ' — cancelled, nothing paid' : stage === 'failed' ? ' — failed, nothing paid' : '';
  return `<div class="timeline" aria-label="Order progress${terminal}">${html}</div>`;
}

function detailsHTML(t) {
  if (!t) return '';
  const sim = t.mode === 'sim';
  const modeLine = sim ? 'Simulation · no funds move' : 'Fiber testnet';
  const row = (k, v, mock = false) => `<dt>${k}</dt><dd>${esc(v ?? '—')}${mock ? '<span class="mocktag">MOCK</span>' : ''}</dd>`;
  let deltas = null;
  if (t.deltas) {
    deltas = `<dt>Balance deltas</dt><dd>sponsor local ${esc(t.deltas.sponsor_local)}, cafe local ${esc(t.deltas.cafe_local)} (decimal base units)${sim ? '<span class="mocktag">MOCK</span>' : ''}</dd>`;
  }
  return `
    <div class="details-panel ${state.detailsOpen ? 'open' : ''}" id="details">
      <h3>Fiber details</h3>
      <dl class="details-grid">
        <dt>Mode</dt><dd><strong>${modeLine}</strong></dd>
        ${row('Order ID', t.id)}
        ${row('Stage', t.stage)}
        ${row('Payment hash', t.hash, sim)}
        ${row('Invoice', t.invoice?.address, sim)}
        ${row('Amount', `${t.amount} (${parseInt(t.amount, 16)} base units) ${t.currency}`, sim)}
        ${row('Invoice status', t.payment?.observedInvoiceStatus, sim)}
        ${row('Payment status', t.payment?.observedPaymentStatus, sim)}
        ${row('Fee', t.fee, sim)}
        ${deltas || ''}
        ${row('Created', t.createdAt)}
        ${row('Approved', t.approvedAt)}
        ${row('Deadline', t.expiresAt)}
        ${row('Updated', t.updatedAt)}
        ${t.error?.category ? row('Last note', t.error.category) : ''}
      </dl>
      <p style="margin-top:12px;color:var(--muted);font-size:12px;line-height:1.5">
        ${sim
          ? 'This demo replays the real Fiber hold-invoice flow against a deterministic simulation. No CKB moves, no real nodes are involved, and nothing here is compensation, insurance or a waiver of passenger rights. Demo views are a walkthrough for this demo — not production authentication.'
          : 'Two private loopback Fiber testnet nodes (validated per order before use). Testnet funds have no value. Demo views are a walkthrough for this demo — not production authentication.'}
      </p>
      <button class="dl-btn" data-action="download">Download receipt (JSON)</button>
    </div>`;
}

const VIEW_META = {
  sponsor: { icon: 'building-2', label: 'Sponsor desk' },
  passenger: { icon: 'user', label: 'Refreshment pass' },
  cafe: { icon: 'store', label: 'Cafe counter' },
};

function ticketHTML() {
  const mobile = typeof matchMedia !== 'undefined' && matchMedia('(max-width:760px)').matches;
  return `
    <article class="ticket">
      <section class="flight" aria-label="Flight details">
        <div class="flight-top">
          <div><div class="flt-no">CG 218</div><div class="flt-date">18 DEC</div></div>
          ${splitFlap('DELAYED')}
        </div>
        <div class="route">
          <div class="airport-code">LOS</div>
          <div class="route-mid" aria-hidden="true">
            <svg class="route-arc" viewBox="0 0 100 60" preserveAspectRatio="none">
              <path class="dash" d="M 6 54 Q 50 2, 100 46" vector-effect="non-scaling-stroke"/>
            </svg>
            <div class="plane-flight" aria-hidden="true">${planeIcon()}</div>
          </div>
          <div class="airport-code">ABV</div>
        </div>
        <div class="cities"><span>Lagos</span><span>Abuja</span></div>
        <div class="scene-wrap">${lagosScene(mobile ? { viewBox: '0 85 560 204', par: 'none' } : { viewBox: '0 53 560 247', par: 'none' })}</div>
        <div class="flight-meta">
          <span class="dep">Departure&nbsp; <s>14:00</s> <span class="newtime">16:15 WAT</span> <span class="plus">+135 min</span></span>
          <span class="gate">Gate B4</span>
        </div>
      </section>
      <section class="stub" aria-label="Refreshment pass">
        ${stubContent()}
      </section>
    </article>`;
}

function render() {
  const t = state.trip;
  const sim = isSim();
  const modeKnown = state.network?.mode === 'fiber' || state.network?.mode === 'sim' || t;
  const modeLabel = modeKnown ? (sim ? 'Simulation' : 'Fiber testnet') : 'Checking…';
  const meta = VIEW_META[state.view];
  const active = document.activeElement?.dataset?.action;
  const app = document.getElementById('app');
  app.className = `view-${state.view}`;

  const cafeHref = state.trip ? viewUrl(state.trip.id, 'cafe') : '/tarmachold/?view=cafe';
  const deskHeader = state.view === 'sponsor' ? `
    <div class="desk-heading">
      <h2>Refreshment desk</h2>
      <div class="desk-actions">
        <a class="desk-link" href="${esc(cafeHref)}" target="_blank" rel="noopener noreferrer">Open cafe <span class="ext">↗</span></a>
        ${!hasActiveOrder() && state.trip ? `<button class="cta-compact" data-action="newtrip">New trip</button>` : ''}
      </div>
    </div>` : '';

  const mainInner = state.view === 'sponsor'
    ? `${deskHeader}
       <div class="desk-grid">
         <div>
           ${ticketHTML()}
           <footer class="pass-footer">
             ${timelineHTML(t)}
             <button class="details-btn" data-action="details" aria-expanded="${state.detailsOpen}" aria-controls="details">Fiber details <i data-lucide="chevron-down"></i></button>
           </footer>
           ${detailsHTML(t)}
         </div>
         ${railHTML(state.network)}
       </div>
       <div id="ledger-slot" class="ledger-slot"></div>`
    : `<div class="solo-wrap">
         ${ticketHTML()}
         <footer class="pass-footer">
           ${timelineHTML(t)}
           <button class="details-btn" data-action="details" aria-expanded="${state.detailsOpen}" aria-controls="details">Fiber details <i data-lucide="chevron-down"></i></button>
         </footer>
         ${detailsHTML(t)}
       </div>`;

  app.innerHTML = `
    <header class="topbar">
      <a class="brand" href="/tarmachold/${state.view === 'sponsor' ? '' : `?view=${state.view}`}">${wingMark(30)} TarmacHold</a>
      <div class="mode-chip">
        <span class="view-chip"><i data-lucide="${meta.icon}"></i>${meta.label}</span>
        <span class="sim-chip"><span class="dot"></span>${modeLabel}</span>
        <button class="hiw-btn" data-action="how" aria-label="How it works"><i data-lucide="circle-help"></i><span class="hiw-label">How it works</span></button>
      </div>
    </header>
    <main>${mainInner}</main>
    <dialog id="how-dialog">
      <div class="dialog-inner">
        <button class="dialog-close" data-action="close-dialog" aria-label="Close"><i data-lucide="x"></i></button>
        <h2>How TarmacHold works</h2>
        <p><strong>Three roles, one pack.</strong> A sponsor (a travel agency desk) approves one cafe pack for a delayed passenger. The passenger claims it — their phone creates a random release key and shares only its fingerprint. The cafe sees funds are held before preparing anything.</p>
        <p><strong>The passenger holds the key.</strong> Show the QR only at pickup. ${sim ? 'Use Simulate cafe scan to try it on one screen.' : 'The cafe can scan it, or the passenger can confirm Release at counter on this screen.'} If boarding starts first, cancel the hold. Payment confirms the release, not the physical handoff.</p>
        <p><strong>One browser, several tabs.</strong> ${hosted ? 'Open the passenger and cafe links in other tabs of this browser. Simulated trips are stored only in this browser profile. A different browser or device cannot open them.' : 'The sponsor desk links open the passenger pass and the cafe counter in new windows on this machine — that is the demo. localhost does not exist on a second physical phone; using one needs HTTPS hosting, which is separate.'}</p>
        <p><strong>A fictional trip.</strong> CG 218 Lagos–Abuja is made up. This is not airline compensation, insurance or a waiver of any passenger rights — it is a sponsor buying a small kindness for their own customers.</p>
        <p><strong>Simulation means no money.</strong> In Simulation mode no real funds move and no live nodes are involved. These views are a walkthrough on a single-tenant local server — they are not authenticated roles.</p>
      </div>
    </dialog>
    <dialog id="row-dialog"><div class="dialog-inner"></div></dialog>`;

  state.renderedKey = t ? `${t.updatedAt}|${t.stage}` : '';
  if (t && !state.flapPlayed) state.flapPlayed = true;
  state.justPickedUp = false;
  createIcons({ icons: { Building2, User, Store, CircleHelp, X, ChevronDown, ShieldCheck, Camera, ImageUp, ExternalLink } });
  bindEvents(app);
  if (state.showQR && state.qrPayload) mountQR();
  if (state.cameraOn) startCamera();
  if (active) {
    const el = app.querySelector(`[data-action="${active}"]`);
    if (el) el.focus({ preventScroll: true });
  }
  if (state.view === 'sponsor' && !document.querySelector('#ledger-slot .ledger')) refreshLedger();
}

function bindEvents(app) {
  app.querySelectorAll('[data-action]').forEach(el => {
    el.addEventListener('click', async (e) => {
      const action = el.dataset.action;
      if (action === 'approve') doApprove();
      else if (action === 'reserve') doReserve();
      else if (action === 'boarding') confirmCancel();
      else if (action === 'show-qr') showPickupQR();
      else if (action === 'hide-qr') { state.showQR = false; state.qrPayload = null; render(); }
      else if (action === 'simulate-scan') doSimulateScan();
      else if (action === 'release-counter') doReleaseAtCounter();
      else if (action === 'newtrip') { await newTrip(); announce('A fresh fictional trip is ready.'); }
      else if (action === 'retry-boot') boot();
      else if (action === 'copylink') copyInvite();
      else if (action === 'details') { state.detailsOpen = !state.detailsOpen; render(); }
      else if (action === 'download') downloadReceipt();
      else if (action === 'how') document.getElementById('how-dialog')?.showModal();
      else if (action === 'close-dialog') document.getElementById('how-dialog')?.close();
      else if (action === 'camera') toggleCamera();
      else if (action === 'upload') document.getElementById('qr-file')?.click();
    });
  });
  const fileInput = document.getElementById('qr-file');
  if (fileInput) fileInput.addEventListener('change', onUpload);
  const dialog = document.getElementById('how-dialog');
  if (dialog) dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
  const rowDialog = document.getElementById('row-dialog');
  if (rowDialog) rowDialog.addEventListener('click', (e) => { if (e.target === rowDialog) rowDialog.close(); });
}

function confirmCancel() {
  const ok = window.confirm('Boarding started? This cancels the held payment — the cafe is not paid and the hold is released.');
  if (ok) doCancel();
}

async function copyInvite() {
  const url = `${location.origin}${viewUrl(state.trip.id, 'passenger')}`;
  try {
    await navigator.clipboard.writeText(url);
    announce('Passenger link copied. It identifies the order but never contains the release key.');
  } catch {
    window.prompt('Copy this passenger link:', url);
  }
}

function downloadReceipt() {
  const t = state.trip;
  const receipt = {
    product: 'TarmacHold demo receipt', mode: t.mode === 'sim' ? 'simulation — no funds moved' : 'fiber testnet',
    order: t.id, stage: t.stage, merchant: t.merchant, amount: t.amount, currency: t.currency,
    hash: t.hash, createdAt: t.createdAt, approvedAt: t.approvedAt, updatedAt: t.updatedAt,
    invoiceStatus: t.payment?.observedInvoiceStatus ?? null,
    paymentStatus: t.payment?.observedPaymentStatus ?? null,
    fee: t.fee, deltas: t.deltas, mock: t.mode === 'sim',
    note: 'Demo receipt only. Not compensation, not proof of live payment.',
  };
  const blob = new Blob([JSON.stringify(receipt, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `tarmachold-receipt-${t.id.slice(0, 8)}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
}

// ---------- QR ----------
async function mountQR() {
  const mount = document.getElementById('qr-mount');
  if (!mount) return;
  const canvas = document.createElement('canvas');
  await QRCode.toCanvas(canvas, state.qrPayload, { width: 368, margin: 1, errorCorrectionLevel: 'M' });
  mount.innerHTML = '';
  mount.appendChild(canvas);
}

// ---------- camera / upload scanning ----------
let mediaStream = null;
let scanTimer = null;
let cameraToken = 0;

async function toggleCamera() {
  if (state.cameraOn) { stopCamera(); render(); return; }
  state.cameraOn = true;
  state.scanError = null;
  render();
}

async function startCamera() {
  const video = document.getElementById('scan-video');
  if (!video || mediaStream) return;
  const token = ++cameraToken;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
    if (token !== cameraToken || !state.cameraOn) {
      stream.getTracks().forEach(tr => tr.stop());
      return;
    }
    mediaStream = stream;
    video.srcObject = mediaStream;
    try {
      await video.play();
    } catch {
      stopCamera();
      render();
      return;
    }
    scanLoop(video);
  } catch {
    if (token === cameraToken) {
      state.cameraOn = false;
      state.scanError = 'Camera unavailable or permission denied — use the image upload instead.';
      render();
    }
  }
}

function scanLoop(video) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const tick = async () => {
    if (!state.cameraOn || !mediaStream) return;
    if (video.readyState === video.HAVE_ENOUGH_DATA) {
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      ctx.drawImage(video, 0, 0);
      const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const code = jsQR(img.data, img.width, img.height);
      if (code?.data) {
        stopCamera();
        try {
          const { trip, alreadyPaid } = await settleFromPayload(code.data);
          if (trip.stage !== 'paid' && !alreadyPaid) state.scanError = 'The network has not confirmed payment yet — still checking.';
          announceScan(trip, alreadyPaid);
        } catch (err) {
          state.scanError = err.message;
        }
        render();
        refreshLedger();
        return;
      }
    }
    scanTimer = setTimeout(() => requestAnimationFrame(tick), 220);
  };
  tick();
}

function stopCamera() {
  cameraToken++;
  state.cameraOn = false;
  if (scanTimer) { clearTimeout(scanTimer); scanTimer = null; }
  if (mediaStream) {
    mediaStream.getTracks().forEach(tr => tr.stop());
    mediaStream = null;
  }
}

function onUpload(e) {
  stopCamera();
  const file = e.target.files?.[0];
  if (!file) return;
  const img = new Image();
  img.onload = async () => {
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    URL.revokeObjectURL(img.src);
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const code = jsQR(data.data, data.width, data.height);
    if (code?.data) {
      try {
        const { trip, alreadyPaid } = await settleFromPayload(code.data);
        if (trip.stage !== 'paid' && !alreadyPaid) state.scanError = 'The network has not confirmed payment yet — still checking.';
        announceScan(trip, alreadyPaid);
      } catch (err) {
        state.scanError = err.message;
      }
    } else {
      state.scanError = 'No QR code found in that image.';
    }
    render();
    refreshLedger();
  };
  img.onerror = () => { state.scanError = 'Could not read that image.'; render(); };
  img.src = URL.createObjectURL(file);
}

function startPolling() {
  if (state.pollStarted) return;
  state.pollStarted = true;
  setInterval(refresh, 2000);
  if (state.view === 'sponsor') {
    setInterval(refreshLedger, 4500);
    setInterval(refreshNetwork, 12000);
  }
}

// ---------- boot ----------
async function boot() {
  state.bootError = null;
  const params = new URLSearchParams(location.search);
  const v = params.get('view');
  state.view = ['sponsor', 'passenger', 'cafe'].includes(v) ? v : 'sponsor';
  render();

  // network config first — drives mode label, rail and locks
  try {
    const res = await request('network');
    state.network = await res.json();
    railKey = JSON.stringify(state.network);
  } catch { state.network = null; }

  const rawInvited = params.get('trip');
  const invited = rawInvited && UUID_RE.test(rawInvited) ? rawInvited : null;
  if (rawInvited && !invited) {
    state.bootError = 'This link does not name a valid order. Nothing was loaded.';
    render();
    return;
  }

  if (state.view === 'cafe' && !invited) {
    // unlinked scanner — no order needed at the counter
    render();
    return;
  }
  if (state.view === 'passenger' && !invited) {
    state.bootError = 'This link does not name a pass. Use the passenger link from your travel desk.';
    render();
    return;
  }

  // sponsor: explicit trip, else resume the session order, else fresh
  const wanted = invited || (state.view === 'sponsor' ? sessionStorage.getItem('th-current') : null);
  if (wanted) {
    try {
      const { trip } = await api(`/${wanted}`);
      adoptTrip(trip);
      render();
      startPolling();
      return;
    } catch {
      state.bootError = invited
        ? 'Could not reach the server to load this order. Nothing new was created.'
        : 'Could not reach the server to resume your trip. Nothing new was created.';
      render();
      return;
    }
  }
  try {
    await newTrip();
  } catch {
    state.bootError = 'Could not reach the server to start a trip.';
    render();
    return;
  }
  startPolling();
}

window.addEventListener('pagehide', stopCamera);
boot();
