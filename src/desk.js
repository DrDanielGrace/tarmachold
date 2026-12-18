// Sponsor desk side rail ("Payment network") and recent-transactions ledger.
// Pure HTML-string renderers — no network access here, data is passed in.

function esc(s) { return String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

export function nodePairIcon() {
  return `<svg class="nodepair" viewBox="0 0 120 54" aria-hidden="true">
    <line x1="30" y1="27" x2="90" y2="27" stroke="#FFD466" stroke-width="1.6" stroke-dasharray="3 5"/>
    <g>
      <circle cx="30" cy="27" r="15" fill="#223B89" stroke="#5B7FE0" stroke-width="1.4"/>
      <circle cx="30" cy="27" r="15" fill="none" stroke="#ffffff22" stroke-width="1" transform="translate(-1.2 -1.2)"/>
      <circle cx="30" cy="25" r="4.5" fill="#FFD466"/>
    </g>
    <g>
      <circle cx="90" cy="27" r="15" fill="#223B89" stroke="#5B7FE0" stroke-width="1.4"/>
      <circle cx="90" cy="25" r="4.5" fill="#FFD466"/>
    </g>
  </svg>`;
}

// net: {mode, actionsEnabled, otherPreview, status} from /api/network
export function railHTML(net) {
  const unknown = !net || (net.mode !== 'sim' && net.mode !== 'fiber');
  const sim = !unknown && net.mode !== 'fiber';
  const other = net?.otherPreview ? `${esc(net.otherPreview)}/tarmachold/` : null;
  const steps = `
    <ol class="rail-steps">
      <li><span class="rs-no">1</span><div><strong>Sponsor covers</strong><span>the desk approves one pack for the delay</span></div></li>
      <li><span class="rs-no">2</span><div><strong>Passenger claims</strong><span>their phone holds the release key — they pay nothing</span></div></li>
      <li><span class="rs-no">3</span><div><strong>Release at pickup</strong><span>${sim ? 'simulate the cafe scan to finish' : 'show the cafe your QR or confirm at the counter'}</span></div></li>
    </ol>`;

  let body;
  if (unknown) {
    body = `
      <div class="rail-mode"><span class="dot"></span> Checking…</div>
      <p class="rail-line"><strong>Checking the network.</strong><br>Mode is not confirmed yet — no actions are available.</p>`;
  } else if (sim) {
    body = `
      <div class="rail-mode"><span class="dot"></span> Simulation</div>
      <p class="rail-line"><strong>Simulation · no funds move.</strong><br>${net.browserOnly ? 'Use separate tabs in this browser.' : 'Practice the full handoff here.'}</p>
      ${other ? `<a class="rail-link" href="${other}" target="_blank" rel="noopener noreferrer">View real testnet ↗</a>` : ''}
      ${net.browserOnly ? `<a class="rail-link" href="/tarmachold/TarmacHold-demo.mp4" target="_blank" rel="noopener noreferrer">Watch demo + testnet proof (90s) ↗</a><br><a class="rail-link" href="https://github.com/DrDanielGrace/tarmachold" target="_blank" rel="noopener noreferrer">Source &amp; testnet proof ↗</a>` : ''}`;
  } else {
    const st = net?.status;
    let nodeLine, channelLine = '', fundingLink = '';
    if (!st || st.nodes !== 'verified') {
      nodeLine = '<strong>Nodes unavailable</strong> — the testnet nodes are not answering. Channel balances cannot be verified right now.';
    } else {
      nodeLine = '<strong>2 nodes verified</strong> — genuine Fiber nodes answering on CKB testnet.';
    }
    if (st?.nodes === 'verified') {
      if (st.channel?.state === 'ready') {
        const sp = st.channel.sponsorCkb ?? '?';
        const cf = st.channel.cafeCkb ?? '?';
        channelLine = `Shared channel open — Sponsor ${esc(sp)} / Cafe ${esc(cf)} test CKB. These are channel balances, not spendable wallet balances.`;
        if (st.channel.txUrl) fundingLink = `<a class="rail-link" href="${esc(st.channel.txUrl)}" target="_blank" rel="noopener noreferrer">Channel funding ↗</a><p class="rail-line dim">Funding is on CKB. Each pickup moves test CKB inside this channel.</p>`;
      } else if (st.channel?.state === 'not-ready') {
        channelLine = 'Channel not ready — opening is not complete.';
      } else if (st.channel?.state === 'unknown') {
        channelLine = 'Channel status unknown — still checking.';
      } else {
        channelLine = 'No shared channel found. Check the connection before trying a payment.';
      }
    }
    const proof = st?.proof && st.channel?.state !== 'ready' ? st.proof : null;
    const proofHtml = proof ? `
      <details class="proof">
        <summary>Invoice check · Unpaid</summary>
        <div class="proof-body">
          <p class="proof-label">Signed invoice · Cancelled before payment</p>
          <dl>
            <dt>Payment hash</dt><dd class="mono wrap">${esc(proof.hash)}</dd>
            <dt>Amount</dt><dd>${proof.amount === '0x5f5e100' ? '1 test CKB' : `${esc(proof.amount)} Fibt`}</dd>
            <dt>Observed</dt><dd>${esc(proof.status)}</dd>
          </dl>
        </div>
      </details>` : '';
    body = `
      <div class="rail-mode fiber"><span class="dot"></span> Fiber testnet</div>
      <p class="rail-line">${nodeLine}</p>
      ${st?.nodes === 'verified' && channelLine ? `<p class="rail-line dim">${channelLine}</p>` : ''}
      ${fundingLink}
      ${proofHtml}
      ${other ? `<a class="rail-link" href="${other}" target="_blank" rel="noopener noreferrer">Try walkthrough ↗</a>` : ''}`;
  }

  return `
    <aside class="rail" aria-label="Payment network">
      <h2 class="rail-title">Payment network</h2>
      <div class="rail-nodes">
        ${nodePairIcon()}
        <div class="rail-nodelabels"><span>Sponsor node</span><span>Cafe node</span></div>
      </div>
      ${body}
      ${steps}
    </aside>`;
}

export const STATUS_LABELS = {
  reserving: 'Checking', settling: 'Checking', cancelling: 'Checking',
  held: 'On hold', paid: 'Paid', cancelled: 'Cancelled', failed: 'Failed',
};
const STATUS_CLASS = {
  'On hold': 'st-hold', Paid: 'st-paid', Cancelled: 'st-cancelled', Failed: 'st-failed', Checking: 'st-checking',
};

function watTime(iso) {
  try {
    return new Date(iso).toLocaleString('en-GB', {
      timeZone: 'Africa/Lagos', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false,
    });
  } catch { return ''; }
}

export function ledgerHTML(rows, mode) {
  const rowsHtml = (rows || []).map(r => {
    const label = STATUS_LABELS[r.stage] || 'Checking';
    return `<tr data-ref="${esc(r.ref)}" tabindex="0" role="button" aria-label="Order ${esc(r.ref)}, ${label}">
      <td class="mono">${esc(r.ref)}</td>
      <td>${esc(watTime(r.updatedAt))} WAT</td>
      <td>${esc(r.merchant)} · Coffee &amp; puff-puff</td>
      <td>1 test CKB</td>
      <td><span class="st ${STATUS_CLASS[label] || 'st-checking'}">${label}</span></td>
    </tr>`;
  }).join('');
  return `
    <section class="ledger" aria-label="Recent transactions">
      <h2>Recent transactions <span class="ledger-mode">${mode === 'fiber' ? 'Fiber testnet' : 'Simulation'}</span></h2>
      ${rows?.length ? `
        <div class="ledger-scroll"><table>
          <thead><tr><th>Ref</th><th>When</th><th>Cafe &amp; pack</th><th>Amount</th><th>Status</th></tr></thead>
          <tbody>${rowsHtml}</tbody>
        </table></div>` : `
        <div class="ledger-empty">
          <svg viewBox="0 0 48 48" width="34" height="34" aria-hidden="true"><path d="M10 38 V14 l14-8 14 8 v24" fill="none" stroke="#5B7FE0" stroke-width="2" stroke-linejoin="round"/><path d="M18 38 V24 h12 v14" fill="none" stroke="#FFD466" stroke-width="2" stroke-linejoin="round"/></svg>
          <p>No transactions yet. Your first passenger claim will appear here.</p>
        </div>`}
    </section>`;
}

// decimal shannon strings -> signed test CKB display. BigInt only — no floating point.
function ckbHuman(decStr) {
  if (decStr == null || !/^-?\d+$/.test(String(decStr))) return null;
  const neg = String(decStr).startsWith('-');
  const v = BigInt(decStr);
  const a = neg ? -v : v;
  const whole = a / 100000000n;
  const frac = a % 100000000n;
  const body = frac === 0n ? whole.toString(10) : `${whole}.${frac.toString(10).padStart(8, '0').replace(/0+$/, '')}`;
  return `${neg ? '-' : ''}${body} test CKB`;
}

// hex quantity -> decimal shannons string, or pass through decimal strings
function asDec(v) {
  if (v == null) return null;
  const str = String(v);
  if (/^0x[0-9a-fA-F]+$/.test(str)) return BigInt(str).toString(10);
  return /^-?\d+$/.test(str) ? str : null;
}

export function ledgerRowDialogHTML(r, mode) {
  const row = (k, v) => v == null ? '' : `<dt>${k}</dt><dd class="mono wrap">${esc(v)}</dd>`;
  const rowH = (k, v) => v == null ? '' : `<dt>${k}</dt><dd>${esc(v)}</dd>`;
  let movement = '';
  if (r.deltas) {
    movement = [
      rowH('Sponsor change', ckbHuman(asDec(r.deltas.sponsor_local))),
      rowH('Cafe change', ckbHuman(asDec(r.deltas.cafe_local))),
    ].join('');
  }
  const feeHuman = ckbHuman(asDec(r.fee));
  return `
    <h2>Order ${esc(r.ref)}</h2>
    <dl class="details-grid">
      <dt>Status</dt><dd>${esc(STATUS_LABELS[r.stage] || r.stage)}</dd>
      <dt>Mode</dt><dd>${mode === 'fiber' ? 'Fiber testnet' : 'Simulation'}</dd>
      <dt>Amount</dt><dd>1 test CKB</dd>
      ${row('Payment hash', r.hash)}
      ${rowH('Invoice status', r.invoiceStatus)}
      ${rowH('Payment status', r.paymentStatus)}
      ${rowH('Routing fee', feeHuman)}
      ${movement}
      <dt>Updated</dt><dd>${esc(watTime(r.updatedAt))} WAT</dd>
    </dl>
    <p class="dialog-note">Read-only record. The release key never appears here — only its fingerprint.</p>`;
}
