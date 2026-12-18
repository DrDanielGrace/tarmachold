// Fiber network adapters. Two implementations share one interface:
//   nodeInfo(which), newInvoice({hash}), parseInvoice({invoice}), sendPayment({invoice}),
//   settleInvoice({hash,secret}), cancelInvoice({hash}), getInvoice({hash}), getPayment({hash}),
//   listChannels({which,otherPubkey})
// FiberRpc is the genuine fnn v0.10.1 JSON-RPC adapter (loopback-only, never exercised in tests
// with real traffic). SimFiber is a deterministic, restart-persistent simulation, clearly labeled.

export const GENESIS = '0x10639e0895502b5688a6be8cf69460d76541bfa4821629d86d62ba0aae3f9606';
export const OFFER_AMOUNT = '0x5f5e100'; // 100000000 = 1 test CKB
export const OFFER_AMOUNT_DEC = 100000000n;
export const MAX_FEE = '0x186a0';
export const INVOICE_EXPIRY = '0x384';
export const SEND_TIMEOUT = '0x258';

export class RpcError extends Error {
  constructor(message, { category = 'unknown', ambiguous = true } = {}) {
    super(message);
    this.category = category;
    this.ambiguous = ambiguous; // true: outcome unknown, never retry send; false: safe definitive failure
  }
}

function assertLoopbackHttp(rawUrl, name) {
  let u;
  try { u = new URL(rawUrl); } catch { throw new RpcError(`${name} is not a valid URL`, { category: 'config', ambiguous: false }); }
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (u.protocol !== 'http:' || !['127.0.0.1', 'localhost', '::1'].includes(host)) {
    throw new RpcError(`${name} must be a loopback http URL`, { category: 'config', ambiguous: false });
  }
  return u;
}

async function jsonRpc(url, method, params, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      redirect: 'error', // never follow redirects
      headers: { 'content-type': 'application/json', 'connection': 'close' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: controller.signal,
    });
    if (!res.ok) throw new RpcError(`RPC HTTP ${res.status}`, { category: 'node' });
    const body = await res.json();
    if (body.error) {
      const msg = typeof body.error.message === 'string' ? body.error.message : 'RPC error';
      // node-rejected requests are definitive: nothing was accepted
      throw new RpcError(msg.slice(0, 120), { category: 'rpc', ambiguous: false });
    }
    return body.result;
  } catch (err) {
    if (err instanceof RpcError) throw err;
    // network failure / timeout after dispatch: outcome unknown
    throw new RpcError('RPC unreachable or timed out', { category: 'network', ambiguous: true });
  } finally {
    clearTimeout(timer);
  }
}

export class FiberRpc {
  constructor({ sponsorRpc, cafeRpc }) {
    if (!sponsorRpc || !cafeRpc) {
      throw new RpcError('TH_SPONSOR_RPC and TH_CAFE_RPC are required in fiber mode', { category: 'config', ambiguous: false });
    }
    this.urls = {
      sponsor: assertLoopbackHttp(sponsorRpc, 'TH_SPONSOR_RPC'),
      cafe: assertLoopbackHttp(cafeRpc, 'TH_CAFE_RPC'),
    };
    if (this.urls.sponsor.href === this.urls.cafe.href) {
      throw new RpcError('sponsor and cafe RPC URLs must be distinct nodes', { category: 'config', ambiguous: false });
    }
    this.pubkeys = null;
  }

  async call(which, method, obj) {
    const params = obj === undefined ? [] : [obj];
    return jsonRpc(this.urls[which].href, method, params);
  }

  async nodeInfo(which) {
    return this.call(which, 'node_info');
  }

  // Validate both nodes: CKB testnet genesis, distinct pubkeys. Throws definitively on mismatch.
  async verifyNodes() {
    const sponsor = await this.nodeInfo('sponsor');
    const cafe = await this.nodeInfo('cafe');
    for (const [which, info] of [['sponsor', sponsor], ['cafe', cafe]]) {
      if (info?.chain_hash !== GENESIS) {
        throw new RpcError(`${which} node is not on CKB testnet`, { category: 'config', ambiguous: false });
      }
      if (!info?.pubkey) throw new RpcError(`${which} node missing pubkey`, { category: 'config', ambiguous: false });
    }
    if (sponsor.pubkey === cafe.pubkey) {
      throw new RpcError('sponsor and cafe nodes must be distinct', { category: 'config', ambiguous: false });
    }
    this.pubkeys = { sponsor: sponsor.pubkey, cafe: cafe.pubkey };
    return this.pubkeys;
  }

  async newInvoice({ hash }) {
    const res = await this.call('cafe', 'new_invoice', {
      amount: OFFER_AMOUNT,
      currency: 'Fibt',
      payment_hash: hash,
      hash_algorithm: 'sha256',
      expiry: INVOICE_EXPIRY,
      allow_mpp: false,
    });
    if (!res?.invoice_address) throw new RpcError('cafe node returned no invoice address', { category: 'rpc', ambiguous: false });
    return res;
  }

  // Validate the signed invoice exactly against the bound order fields. Definitive rejection.
  // Cryptographic verification is delegated to the sponsor node's parse_invoice —
  // here we check network, signature presence, freshness and exact commercial terms.
  async parseInvoice({ invoice, hash }) {
    const res = await this.call('sponsor', 'parse_invoice', { invoice });
    const i = res?.invoice;
    if (!i) throw new RpcError('invoice did not parse', { category: 'invoice', ambiguous: false });
    const fail = (why) => { throw new RpcError(`invoice rejected: ${why}`, { category: 'invoice', ambiguous: false }); };
    if (!/^fibt/i.test(invoice) || !i.signature || typeof i.signature !== 'string') fail('unsigned or wrong network');
    const ts = Number(i.data?.timestamp); // v0.10.1 timestamp is hex milliseconds
    if (!Number.isSafeInteger(ts) || ts < Date.now() - 60000 || ts > Date.now() + 30000) fail('stale timestamp');
    if (i.currency !== 'Fibt') fail('wrong currency');
    if (i.amount == null || BigInt(i.amount) !== OFFER_AMOUNT_DEC) fail('wrong amount');
    if (i.data?.payment_hash !== hash) fail('payment hash mismatch');
    if (i.data?.udt_script) fail('unexpected udt script');
    const attrs = i.data?.attrs;
    if (!Array.isArray(attrs)) fail('missing attrs');
    const allowed = new Set(['hash_algorithm', 'payee_public_key', 'expiry_time', 'final_htlc_minimum_expiry_delta', 'feature']);
    const keys = attrs.flatMap(a => Object.keys(a));
    if (keys.length !== attrs.length || new Set(keys).size !== keys.length || keys.some(k => !allowed.has(k))) fail('unexpected invoice attrs');
    const hashAttrs = attrs.filter(a => a.hash_algorithm);
    const payees = attrs.filter(a => a.payee_public_key);
    const expiries = attrs.filter(a => a.expiry_time);
    if (hashAttrs.length !== 1 || hashAttrs[0].hash_algorithm !== 'sha256') fail('hash algorithm must be exactly one sha256 attr');
    if (payees.length !== 1) fail('missing payee public key');
    if (this.pubkeys && payees[0].payee_public_key !== this.pubkeys.cafe) fail('payee is not the cafe node');
    if (expiries.length !== 1 || expiries[0].expiry_time !== INVOICE_EXPIRY) fail('wrong expiry');
    return res;
  }

  async sendPayment({ invoice }) {
    return this.call('sponsor', 'send_payment', {
      invoice,
      max_fee_amount: MAX_FEE,
      timeout: SEND_TIMEOUT,
    });
  }

  async settleInvoice({ hash, secret }) {
    return this.call('cafe', 'settle_invoice', { payment_hash: hash, payment_preimage: secret });
  }

  async cancelInvoice({ hash }) {
    return this.call('cafe', 'cancel_invoice', { payment_hash: hash });
  }

  async getInvoice({ hash }) {
    return this.call('cafe', 'get_invoice', { payment_hash: hash });
  }

  async getPayment({ hash }) {
    return this.call('sponsor', 'get_payment', { payment_hash: hash });
  }

  async listChannels({ which, otherPubkey }) {
    return this.call(which, 'list_channels', { pubkey: otherPubkey });
  }
}

// ---------------------------------------------------------------------------
// Deterministic simulation. Implements the same states and interface as the live
// adapter with outcomes persisted in the sqlite kv table, so restart keeps state.
// Never handles real funds; the UI always labels this mode as simulation.
// ---------------------------------------------------------------------------
export class SimFiber {
  constructor(store) {
    this.store = store;
    this.pubkeys = {
      sponsor: '0x02sim0000000000000000000000000000000000000000000000000000000000sp',
      cafe: '0x02sim0000000000000000000000000000000000000000000000000000000000cf',
    };
  }

  state() {
    return this.store.kvGet('sim') || { invoices: {}, payments: {}, seq: 0 };
  }

  save(s) { this.store.kvSet('sim', s); }

  async verifyNodes() { return this.pubkeys; }

  async nodeInfo() {
    return { chain_hash: GENESIS, pubkey: 'simulated', simulated: true };
  }

  async newInvoice({ hash }) {
    const s = this.state();
    if (!s.invoices[hash]) {
      s.invoices[hash] = { status: 'Open', amount: OFFER_AMOUNT, currency: 'Fibt', created: Date.now() };
      s.seq += 1;
      this.save(s);
    }
    return { invoice_address: `fibt1sim${hash.slice(2, 18)}` };
  }

  async parseInvoice({ invoice, hash }) {
    return {
      invoice: {
        currency: 'Fibt',
        amount: '0x' + OFFER_AMOUNT_DEC.toString(16),
        signature: '0x' + 'sim'.repeat(40).slice(0, 120),
        data: {
          payment_hash: hash,
          timestamp: '0x' + Date.now().toString(16),
          attrs: [
            { hash_algorithm: 'sha256' },
            { payee_public_key: this.pubkeys.cafe },
            { expiry_time: INVOICE_EXPIRY },
            { final_htlc_minimum_expiry_delta: '0x28' },
            { feature: [] },
          ],
        },
      },
    };
  }

  async sendPayment({ invoice, hash }) {
    const s = this.state();
    const key = hash || Object.keys(s.invoices).find(h => invoice.includes(h.slice(2, 18)));
    if (!key || !s.invoices[key]) throw new RpcError('simulated invoice not found', { category: 'sim', ambiguous: false });
    if (s.invoices[key].status !== 'Open') throw new RpcError('simulated invoice not payable', { category: 'sim', ambiguous: false });
    s.invoices[key].status = 'Received';
    s.payments[key] = { status: 'Inflight', fee: '0x0' };
    this.save(s);
    return { payment_hash: key };
  }

  async settleInvoice({ hash, secret }) {
    const s = this.state();
    if (!s.invoices[hash] || s.invoices[hash].status !== 'Received') {
      throw new RpcError('simulated invoice not settleable', { category: 'sim', ambiguous: false });
    }
    s.invoices[hash].status = 'Paid';
    s.payments[hash] = { ...(s.payments[hash] || {}), status: 'Success', fee: '0x0' };
    this.save(s);
    return { status: 'Paid' };
  }

  async cancelInvoice({ hash }) {
    const s = this.state();
    if (!s.invoices[hash]) throw new RpcError('simulated invoice not found', { category: 'sim', ambiguous: false });
    if (s.invoices[hash].status === 'Paid') throw new RpcError('simulated invoice already paid', { category: 'sim', ambiguous: false });
    s.invoices[hash].status = 'Cancelled';
    if (s.payments[hash]) s.payments[hash] = { ...s.payments[hash], status: 'Failed', failed_error: 'cancellation' };
    this.save(s);
    return { status: 'Cancelled' };
  }

  async getInvoice({ hash }) {
    const s = this.state();
    const inv = s.invoices[hash];
    if (!inv) throw new RpcError('not found', { category: 'sim', ambiguous: false });
    // real v0.10.1 shape: status at TOP LEVEL, invoice carries data.payment_hash
    return { status: inv.status, invoice: { data: { payment_hash: hash } } };
  }

  async getPayment({ hash }) {
    const s = this.state();
    const p = s.payments[hash];
    if (!p) throw new RpcError('not found', { category: 'sim', ambiguous: false });
    return { status: p.status, payment_hash: hash, fee: p.fee || '0x0', failed_error: p.failed_error };
  }

  async listChannels() {
    return {
      channels: [{
        channel_id: '0xsimchannel',
        local_balance: '0x0',
        offered_tlc_balance: '0x0',
        funding_udt_type_script: null,
      }],
    };
  }
}
