// Read-only network status for the private live preview. Never mutates:
// no invoices created, no payments, no channel operations — only node_info,
// list_channels, get_invoice and parse_invoice reads on already-existing data.
// Responses cached ~10s; errors are categorized, never raw.

const CACHE_MS = 10_000;
let cache = null;
let cacheAt = 0;

const HEX64 = /^0x[0-9a-f]{64}$/;
const HEX = /^0x[0-9a-fA-F]+$/;

// hex shannons -> decimal CKB string. BigInt only — no floating point, no rounding.
function ckbString(hexBalance) {
  if (typeof hexBalance !== 'string' || !/^0x[0-9a-fA-F]+$/.test(hexBalance)) return null;
  const v = BigInt(hexBalance);
  const whole = v / 100000000n;
  const frac = v % 100000000n;
  if (frac === 0n) return whole.toString(10);
  return `${whole}.${frac.toString(10).padStart(8, '0').replace(/0+$/, '')}`;
}

function isHex36ByteOutpoint(v) {
  return typeof v === 'string' && /^0x[0-9a-fA-F]{72}$/.test(v);
}

// status shape:
// { nodes: 'verified'|'unavailable', pubkeys?, channel: {state:'ready'|'not-funded'|'none', txUrl?}, proof? }
export async function networkStatus(fiber, { checkHash } = {}) {
  if (cache && Date.now() - cacheAt < CACHE_MS) return cache;
  const status = { nodes: 'unavailable', channel: { state: 'none' }, proof: null };
  let keys;
  try {
    keys = await fiber.verifyNodes();
  } catch {
    cache = status;
    cacheAt = Date.now();
    return status;
  }
  status.nodes = 'verified';

  // --- shared channel readiness (read-only list_channels on both nodes) ---
  try {
    const [s, c] = await Promise.all([
      fiber.listChannels({ which: 'sponsor', otherPubkey: keys.cafe }),
      fiber.listChannels({ which: 'cafe', otherPubkey: keys.sponsor }),
    ]);
    const native = (res) => (res?.channels || []).filter(ch => !ch.funding_udt_type_script);
    const sc = native(s).filter(ch => ch.pubkey === keys.cafe);
    const cc = native(c).filter(ch => ch.pubkey === keys.sponsor);
    const shared = sc.find(a => cc.some(b => b.channel_id === a.channel_id));
    const peer = shared && cc.find(b => b.channel_id === shared.channel_id);
    // ready only when both nodes report the SAME single private direct channel,
    // both ChannelReady + enabled, identical witnessed outpoint — never fabricated
    const ready = !!shared?.channel_id && sc.length === 1 && cc.length === 1
      && [shared, peer].every(x => x.state?.state_name === 'ChannelReady' && x.enabled && x.is_public === false)
      && isHex36ByteOutpoint(shared.channel_outpoint) && shared.channel_outpoint === peer.channel_outpoint;
    if (!shared) {
      status.channel = { state: 'none' };
    } else if (ready) {
      status.channel = {
        state: 'ready',
        txUrl: `https://pudge.explorer.nervos.org/transaction/0x${shared.channel_outpoint.slice(2, 66)}`,
        sponsorCkb: ckbString(shared.local_balance),
        cafeCkb: ckbString(peer.local_balance),
      };
    } else {
      status.channel = { state: 'not-ready' };
    }
  } catch {
    status.channel = { state: 'unknown' };
  }

  // --- read-only proof: our own previously created, never-paid, cancelled signed invoice.
  // Freshness validation is deliberately NOT applied — that gate is only for new payments.
  if (checkHash && HEX64.test(checkHash)) {
    try {
      const inv = await fiber.getInvoice({ hash: checkHash });
      if (inv?.invoice_address && inv?.invoice?.data?.payment_hash === checkHash) {
        const { invoice: i } = await fiber.call('sponsor', 'parse_invoice', { invoice: inv.invoice_address });
        if (
          inv.status === 'Cancelled' &&
          i?.signature && typeof i.signature === 'string' &&
          i.currency === 'Fibt' &&
          i.data?.payment_hash === checkHash &&
          Array.isArray(i.data?.attrs) &&
          i.data.attrs.some(x => x.payee_public_key === keys.cafe) &&
          i.data.attrs.some(x => x.hash_algorithm === 'sha256')
        ) {
          status.proof = { hash: checkHash, status: inv.status, amount: i.amount };
        }
      }
    } catch { /* proof simply absent */ }
  }

  cache = status;
  cacheAt = Date.now();
  return status;
}

export function resetNetworkCache() {
  cache = null;
  cacheAt = 0;
}
