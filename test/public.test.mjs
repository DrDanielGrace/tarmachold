// Public gateway tests — loopback HTTP on ephemeral ports, Host/x-th-client set
// explicitly via node:http (not undici), in-memory SQLite, fake fiber only.
// No real fnn, no real traffic, no secrets in fixtures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes, createHash } from 'node:crypto';
import { Store } from '../server/store.mjs';
import { SimFiber } from '../server/fiber.mjs';
import { createPublicServer } from '../server/public.mjs';
import { resetNetworkCache } from '../server/network.mjs';

const ORIGIN = 'https://tarmachold.example';
const hex32 = () => '0x' + randomBytes(32).toString('hex');
const hashOf = (secret) => '0x' + createHash('sha256').update(Buffer.from(secret.slice(2), 'hex')).digest('hex');
const CHANNEL_ID = '0x' + 'aa'.repeat(32);
const OUTPOINT = '0x' + 'ab'.repeat(32) + '00000000';

// Deterministic fake implementing the exact ready shapes; counts node contact.
class FakeFiber extends SimFiber {
  constructor(store) {
    super(store);
    this.sendCalls = 0;
    this.settleCalls = 0;
    this.verifyCalls = 0;
    this.invoiceReads = 0;
    this.paymentReads = 0;
    this.balanceSponsor = '0x3b9aca00'; // 10 test CKB
    this.channelState = 'ChannelReady';
    this.channelsMissing = false;
  }
  async verifyNodes() { this.verifyCalls++; return super.verifyNodes(); }
  async sendPayment(o) { this.sendCalls++; return super.sendPayment(o); }
  async settleInvoice(o) { this.settleCalls++; return super.settleInvoice(o); }
  async getInvoice(o) { this.invoiceReads++; return super.getInvoice(o); }
  async getPayment(o) { this.paymentReads++; return super.getPayment(o); }
  async listChannels({ which, otherPubkey }) {
    if (this.channelsMissing) return { channels: [] };
    const sponsorSide = which !== 'cafe';
    return {
      channels: [{
        channel_id: CHANNEL_ID,
        pubkey: otherPubkey,
        local_balance: sponsorSide ? this.balanceSponsor : '0x5f5e100',
        offered_tlc_balance: '0x0',
        funding_udt_type_script: null,
        state: { state_name: this.channelState },
        enabled: true,
        is_public: false,
        channel_outpoint: OUTPOINT,
      }],
    };
  }
}

function fixture({ enabled = true, limit, holdMs = 120000, store } = {}) {
  store = store || new Store(':memory:');
  const fiber = new FakeFiber(store);
  const clock = { t: 1700000000000 };
  const server = createPublicServer({
    store, fiber, origin: ORIGIN, enabled, limit, holdMs, now: () => clock.t,
  });
  return { store, fiber, clock, server };
}

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}
function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

// raw request helper — full control of every header, node:http only
function raw(port, method, path, headers = {}, bodyStr = null) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path, method, headers, agent: false }, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; });
      res.on('end', () => {
        let body = null;
        try { body = buf ? JSON.parse(buf) : null; } catch { /* leave null */ }
        resolve({ status: res.statusCode, body, raw: buf });
      });
    });
    r.on('error', reject);
    if (bodyStr != null) r.write(bodyStr);
    r.end();
  });
}

const baseHeaders = (ip = '203.0.113.7') => ({ host: '127.0.0.1', 'x-th-client': ip });
const postHeaders = (ip) => ({ ...baseHeaders(ip), 'content-type': 'application/json', origin: ORIGIN });
const post = (port, path, body, ip) => raw(port, 'POST', path, postHeaders(ip), JSON.stringify(body));
const get = (port, path, ip) => raw(port, 'GET', path, baseHeaders(ip));

// full happy-path claim: returns {hash, secret, token, cancelHash, receipt}
async function makeClaim(port, ip) {
  const secret = hex32();
  const token = hex32();
  const hash = hashOf(secret);
  const cancelHash = hashOf(token);
  const res = await post(port, '/tarmachold/live/claim', { hash, cancelHash }, ip);
  assert.equal(res.status, 200, `claim failed: ${res.raw}`);
  return { secret, token, hash, cancelHash, receipt: res.body.receipt };
}

test('transport and input gates reject before any node contact', async () => {
  const { fiber, server } = fixture();
  const port = await listen(server);
  const secret = hex32(); const token = hex32();
  const hash = hashOf(secret); const cancelHash = hashOf(token);
  const good = JSON.stringify({ hash, cancelHash });

  const attempts = [
    raw(port, 'POST', '/tarmachold/live/claim', { host: 'evil.example', 'x-th-client': '203.0.113.7', 'content-type': 'application/json', origin: ORIGIN }, good),
    raw(port, 'POST', '/tarmachold/live/claim', { host: '127.0.0.1', 'content-type': 'application/json', origin: ORIGIN }, good), // missing client
    raw(port, 'POST', '/tarmachold/live/claim', { host: '127.0.0.1', 'x-th-client': 'not-an-ip', 'content-type': 'application/json', origin: ORIGIN }, good),
    raw(port, 'POST', '/tarmachold/live/claim', { host: '127.0.0.1', 'x-th-client': '1.1.1.1, 2.2.2.2', 'content-type': 'application/json', origin: ORIGIN }, good),
    raw(port, 'POST', '/tarmachold/live/claim', { host: '127.0.0.1', 'x-th-client': '203.0.113.7', 'content-type': 'text/plain', origin: ORIGIN }, good),
    raw(port, 'POST', '/tarmachold/live/claim', { host: '127.0.0.1', 'x-th-client': '203.0.113.7', 'content-type': 'application/json' }, good), // no origin
    raw(port, 'POST', '/tarmachold/live/claim', { host: '127.0.0.1', 'x-th-client': '203.0.113.7', 'content-type': 'application/json', origin: 'https://evil.example' }, good),
    raw(port, 'POST', '/tarmachold/live/claim', { host: '127.0.0.1', 'x-th-client': '203.0.113.7', 'content-type': 'application/json', origin: ORIGIN, 'sec-fetch-site': 'cross-site' }, good),
    raw(port, 'POST', '/tarmachold/live/nope', postHeaders(), good), // unknown route
    raw(port, 'POST', '/tarmachold/live/claim', postHeaders(), JSON.stringify({ hash, cancelHash, extra: '0x' + '11'.repeat(32) })), // excess field
    raw(port, 'POST', '/tarmachold/live/claim', postHeaders(), JSON.stringify({ hash: 'zz', cancelHash })), // invalid hash
    raw(port, 'POST', '/tarmachold/live/claim', postHeaders(), '{not json'), // malformed
    raw(port, 'POST', '/tarmachold/live/claim', postHeaders(), JSON.stringify([hash, cancelHash])), // array body
    raw(port, 'POST', '/tarmachold/live/claim', postHeaders(), 'x'.repeat(2000)), // oversized
    raw(port, 'GET', '/tarmachold/live/board?x=1', baseHeaders()), // query string
    raw(port, 'DELETE', '/tarmachold/live/board', baseHeaders()), // wrong verb
  ];
  const results = await Promise.all(attempts);
  for (const r of results) assert.ok(r.status >= 400 && r.status < 500, `expected rejection, got ${r.status}`);
  assert.equal(fiber.sendCalls, 0, 'no payment dispatch');
  assert.equal(fiber.verifyCalls, 0, 'no node verification triggered');
  await close(server);
});

test('locked mode is read-only for POSTs but board still works', async () => {
  const { server, fiber } = fixture({ enabled: false });
  const port = await listen(server);
  const secret = hex32(); const token = hex32();
  const res = await post(port, '/tarmachold/live/claim', { hash: hashOf(secret), cancelHash: hashOf(token) });
  assert.equal(res.status, 403);
  assert.equal(fiber.sendCalls, 0);
  const board = await get(port, '/tarmachold/live/board');
  assert.equal(board.status, 200);
  assert.equal(board.body.mode, 'fiber');
  assert.equal(board.body.ready, false);
  assert.match(board.body.reason, /disabled/);
  assert.equal(board.body.channel.state, 'ready');
  assert.equal(board.body.nodes, 'verified');
  await close(server);
});

test('unhealthy nodes, unready channel and low capacity all refuse to send', async () => {
  for (const mutate of [
    (f) => { f.channelState = 'AwaitingChannelReady'; },
    (f) => { f.channelsMissing = true; },
    (f) => { f.balanceSponsor = '0x5f5e100'; }, // exactly 1 CKB — below the 2 CKB floor
  ]) {
    const { fiber, server } = fixture();
    mutate(fiber);
    resetNetworkCache();
    const port = await listen(server);
    const secret = hex32(); const token = hex32();
    const res = await post(port, '/tarmachold/live/claim', { hash: hashOf(secret), cancelHash: hashOf(token) });
    assert.equal(res.status, 503, `expected 503, got ${res.status}: ${res.raw}`);
    assert.equal(fiber.sendCalls, 0);
    await close(server);
  }
  // nodes unreachable entirely
  const { fiber, server } = fixture();
  fiber.verifyNodes = async () => { fiber.verifyCalls++; throw new Error('unreachable'); };
  resetNetworkCache();
  const port = await listen(server);
  const res = await post(port, '/tarmachold/live/claim', { hash: hashOf(hex32()), cancelHash: hashOf(hex32()) });
  assert.equal(res.status, 503);
  assert.equal(fiber.sendCalls, 0);
  await close(server);
});

test('concurrent claims fill ten slots; the eleventh is refused with no dispatch', async () => {
  const { fiber, server } = fixture();
  fiber.balanceSponsor = '0x77359400'; // 20 test CKB — 10th claim still meets the 11 CKB headroom
  resetNetworkCache();
  const port = await listen(server);
  const pairs = Array.from({ length: 11 }, (_, i) => ({
    hash: hashOf(hex32()), cancelHash: hashOf(hex32()), ip: `203.0.113.${11 + i}`,
  }));
  const results = await Promise.all(pairs.map((p) => post(port, '/tarmachold/live/claim', { hash: p.hash, cancelHash: p.cancelHash }, p.ip)));
  const statuses = results.map((r) => r.status).sort();
  assert.deepEqual(statuses, [...Array(10).fill(200), 409], `expected ten winners one slot refusal: ${results.map((r) => r.raw).join(' / ')}`);
  assert.equal(fiber.sendCalls, 10, 'exactly ten payments dispatched');

  // identical retry by a winner: no extra dispatch, same receipt
  const winner = pairs[results.findIndex((r) => r.status === 200)];
  const retry = await post(port, '/tarmachold/live/claim', { hash: winner.hash, cancelHash: winner.cancelHash }, winner.ip);
  assert.equal(retry.status, 200);
  assert.equal(fiber.sendCalls, 10, 'retry must not re-dispatch');

  // same hash with a different cancelHash conflicts
  const conflict = await post(port, '/tarmachold/live/claim', { hash: winner.hash, cancelHash: hashOf(hex32()) }, winner.ip);
  assert.equal(conflict.status, 409);
  assert.equal(fiber.sendCalls, 10);

  // board shows ten active and no free slot for a fresh client
  const board = await get(port, '/tarmachold/live/board', '198.51.100.77');
  assert.equal(board.body.ready, false);
  assert.match(board.body.reason, /slots/);
  assert.equal(board.body.active.length, 10);
  await close(server);
});

test('simultaneous identical double-POST both succeed with a single dispatch', async () => {
  const { fiber, server } = fixture();
  const port = await listen(server);
  const pair = { hash: hashOf(hex32()), cancelHash: hashOf(hex32()) };
  const [r1, r2] = await Promise.all([
    post(port, '/tarmachold/live/claim', pair, '203.0.113.5'),
    post(port, '/tarmachold/live/claim', pair, '203.0.113.5'),
  ]);
  assert.equal(r1.status, 200, r1.raw);
  assert.equal(r2.status, 200, r2.raw);
  assert.equal(r1.body.receipt.hash, r2.body.receipt.hash);
  assert.equal(fiber.sendCalls, 1, 'one network dispatch despite the race');
  await close(server);
});

test('pickup pays once, duplicate scan never settles twice, wrong keys rejected', async () => {
  const { fiber, server } = fixture();
  const port = await listen(server);
  const { secret, token, hash } = await makeClaim(port);

  // wrong cancellation token
  const badCancel = await post(port, '/tarmachold/live/cancel', { hash, token: hex32() });
  assert.equal(badCancel.status, 403);
  // wrong release secret
  const badSettle = await post(port, '/tarmachold/live/settle', { hash, secret: hex32() });
  assert.equal(badSettle.status, 409);
  assert.equal(fiber.settleCalls, 0);

  // valid pickup
  const good = await post(port, '/tarmachold/live/settle', { hash, secret });
  assert.equal(good.status, 200, good.raw);
  assert.equal(good.body.duplicate, false);
  assert.equal(good.body.receipt.stage, 'paid');
  assert.equal(good.body.receipt.invoiceStatus, 'Paid');
  assert.equal(good.body.receipt.paymentStatus, 'Success');
  assert.equal(fiber.settleCalls, 1);

  // duplicate scan — validated, reported duplicate, no second network settle
  const dup = await post(port, '/tarmachold/live/settle', { hash, secret });
  assert.equal(dup.status, 200);
  assert.equal(dup.body.duplicate, true);
  assert.equal(dup.body.receipt.stage, 'paid');
  assert.equal(fiber.settleCalls, 1, 'duplicate never hits the node again');

  // even a paid duplicate rejects a wrong secret
  const dupWrong = await post(port, '/tarmachold/live/settle', { hash, secret: hex32() });
  assert.equal(dupWrong.status, 409);

  // responses leak nothing private
  const receiptRes = await get(port, `/tarmachold/live/receipt/${hash}`);
  assert.equal(receiptRes.status, 200);
  const dump = JSON.stringify(receiptRes.body) + JSON.stringify(good.body);
  assert.ok(!dump.includes(secret), 'no release secret');
  assert.ok(!dump.includes(token), 'no cancel token');
  assert.ok(!dump.includes('cancelHash'), 'no cancel hash');
  assert.ok(!dump.includes('client'), 'no client metadata');
  assert.ok(!/"id"/.test(dump), 'no private trip id');
  assert.ok(!/127\.0\.0\.1:\d{4,5}/.test(dump), 'no RPC endpoints');
  await close(server);
});

test('correct cancel token cancels a held order; repeat is a no-op', async () => {
  const { fiber, server } = fixture();
  const port = await listen(server);
  const { token, hash } = await makeClaim(port);
  const cancelled = await post(port, '/tarmachold/live/cancel', { hash, token });
  assert.equal(cancelled.status, 200, cancelled.raw);
  assert.equal(cancelled.body.receipt.stage, 'cancelled');
  const again = await post(port, '/tarmachold/live/cancel', { hash, token });
  assert.equal(again.status, 200);
  assert.equal(again.body.receipt.stage, 'cancelled');
  // a stranger cannot cancel even knowing the public hash
  const stranger = await post(port, '/tarmachold/live/cancel', { hash, token: hex32() }, '198.51.100.9');
  assert.equal(stranger.status, 403);
  await close(server);
});

test('expiry cancels the hold and frees its active slot', async () => {
  const { server, clock } = fixture({ holdMs: 60000 });
  const port = await listen(server);
  const { hash, receipt } = await makeClaim(port);
  assert.equal(receipt.stage, 'held');
  clock.t += 61000; // past the hold deadline
  await server.service.reconcileDeadlines();
  const after = await get(port, `/tarmachold/live/receipt/${hash}`);
  assert.equal(after.body.receipt.stage, 'cancelled');
  assert.equal(after.body.receipt.expired, true);
  // slot is free again
  const next = await makeClaim(port);
  assert.equal(next.receipt.stage, 'held');
  await close(server);
});

test('check reads both nodes freshly, rejects mismatched evidence, never oracles', async () => {
  const { fiber, server } = fixture();
  const port = await listen(server);
  const { secret, hash } = await makeClaim(port);
  await post(port, '/tarmachold/live/settle', { hash, secret });

  const beforeInv = fiber.invoiceReads; const beforePay = fiber.paymentReads;
  const res = await get(port, `/tarmachold/live/check/${hash}`);
  assert.equal(res.status, 200);
  assert.equal(res.body.hash, hash);
  assert.equal(res.body.invoiceStatus, 'Paid');
  assert.equal(res.body.paymentStatus, 'Success');
  assert.equal(res.body.fee, '0x0');
  assert.ok(fiber.invoiceReads > beforeInv, 'freshly queried the invoice node');
  assert.ok(fiber.paymentReads > beforePay, 'freshly queried the payment node');

  // unknown hash: 404 without any node contact at all
  const v = fiber.verifyCalls; const i2 = fiber.invoiceReads;
  const unknown = await get(port, `/tarmachold/live/check/${hex32()}`);
  assert.equal(unknown.status, 404);
  assert.equal(fiber.verifyCalls, v);
  assert.equal(fiber.invoiceReads, i2);

  // mismatched node evidence is refused
  const orig = fiber.getInvoice.bind(fiber);
  fiber.getInvoice = async (o) => {
    fiber.invoiceReads++;
    const r = await orig(o);
    return { ...r, invoice: { data: { payment_hash: '0x' + 'ff'.repeat(32) } } };
  };
  const mismatch = await get(port, `/tarmachold/live/check/${hash}`);
  assert.equal(mismatch.status, 503);
  fiber.getInvoice = orig;
  await close(server);
});

test('budget gates persist across restart with the same store', async () => {
  const store = new Store(':memory:');
  const first = fixture({ store, limit: 2 });
  const port = await listen(first.server);
  // two complete attempts (claim + cancel counts each)
  for (let i = 0; i < 2; i++) {
    const { token, hash } = await makeClaim(port);
    const c = await post(port, '/tarmachold/live/cancel', { hash, token });
    assert.equal(c.status, 200);
  }
  const third = await post(port, '/tarmachold/live/claim', { hash: hashOf(hex32()), cancelHash: hashOf(hex32()) });
  assert.equal(third.status, 429, third.raw);
  await close(first.server);

  // "restart": brand new server over the same store — budget still exhausted
  resetNetworkCache();
  const second = fixture({ store, limit: 2 });
  const port2 = await listen(second.server);
  const afterRestart = await post(port2, '/tarmachold/live/claim', { hash: hashOf(hex32()), cancelHash: hashOf(hex32()) });
  assert.equal(afterRestart.status, 429, 'lifetime budget survives restart');
  await close(second.server);
});

test('per-client hourly gate allows thirty then refuses the next, renewed after the hour', async () => {
  const f2 = fixture();
  const port2 = await listen(f2.server);
  const ip = '192.0.2.44';
  for (let i = 0; i < 30; i++) {
    const secret = hex32(); const token = hex32();
    const hash = hashOf(secret); const cancelHash = hashOf(token);
    const res = await post(port2, '/tarmachold/live/claim', { hash, cancelHash }, ip);
    assert.equal(res.status, 200, `claim ${i}: ${res.raw}`);
    const c = await post(port2, '/tarmachold/live/cancel', { hash, token }, ip);
    assert.equal(c.status, 200);
    f2.clock.t += 60000; // stay under the in-memory posts-per-minute guard
  }
  const thirtyFirst = await post(port2, '/tarmachold/live/claim', { hash: hashOf(hex32()), cancelHash: hashOf(hex32()) }, ip);
  assert.equal(thirtyFirst.status, 429, thirtyFirst.raw);
  // board reflects the per-client gate: exhausted client not ready, others ready
  const boardTired = await get(port2, '/tarmachold/live/board', ip);
  assert.equal(boardTired.body.ready, false);
  assert.match(boardTired.body.reason, /30 claims/);
  const boardFresh = await get(port2, '/tarmachold/live/board', '198.51.100.3');
  assert.equal(boardFresh.body.ready, true, 'no active order and this client is under the cap');
  // a different client is unaffected (same hour, global cap not hit)
  const other = await post(port2, '/tarmachold/live/claim', { hash: hashOf(hex32()), cancelHash: hashOf(hex32()) }, '198.51.100.3');
  assert.equal(other.status, 200);
  // once the first hour elapses the same client is ready again
  f2.clock.t += 3600000;
  const boardLater = await get(port2, '/tarmachold/live/board', ip);
  assert.equal(boardLater.body.ready, true, 'per-client window renews after the hour');
  await close(f2.server);
});

test('hourly capacity renews but the 300-claim budget does not', async (t) => {
  const { server, clock, fiber } = fixture();
  const port = await listen(server);
  t.after(() => close(server));
  const probe = '192.0.2.222';
  for (let hour = 0; hour < 3; hour++) {
    for (let i = 0; i < 100; i++) {
      const ip = `203.0.113.${i + 1}`;
      const { hash, token } = await makeClaim(port, ip);
      const cancelled = await post(port, '/tarmachold/live/cancel', { hash, token }, ip);
      assert.equal(cancelled.body.receipt.stage, 'cancelled');
    }
    const board = await get(port, '/tarmachold/live/board', probe);
    assert.match(board.body.reason, hour < 2 ? /hourly/ : /budget/);
    assert.equal(board.body.history.length, 20);
    const blocked = await post(port, '/tarmachold/live/claim', { hash: hex32(), cancelHash: hex32() }, probe);
    assert.equal(blocked.status, 429);
    assert.equal(fiber.sendCalls, (hour + 1) * 100);
    clock.t += 3600000;
    assert.equal((await get(port, '/tarmachold/live/board', probe)).body.ready, hour < 2);
  }
});

test('overlapping orders suppress balance attribution but keep per-hash proof', async () => {
  const { fiber, server } = fixture();
  const port = await listen(server);

  // two overlapping reservations from different visitors
  const one = await makeClaim(port, '203.0.113.21');
  const two = await makeClaim(port, '203.0.113.22');
  assert.equal(one.receipt.stage, 'held');
  assert.equal(two.receipt.stage, 'held');

  // cross-use of secrets and tokens fails before anything concludes
  const crossSettle = await post(port, '/tarmachold/live/settle', { hash: two.hash, secret: one.secret });
  assert.equal(crossSettle.status, 409);
  const crossCancel = await post(port, '/tarmachold/live/cancel', { hash: one.hash, token: two.token });
  assert.equal(crossCancel.status, 403);
  assert.equal(fiber.settleCalls, 0);

  // first order settles normally
  const paid = await post(port, '/tarmachold/live/settle', { hash: one.hash, secret: one.secret });
  assert.equal(paid.status, 200, paid.raw);
  assert.equal(paid.body.receipt.stage, 'paid');
  assert.equal(paid.body.receipt.invoiceStatus, 'Paid');
  assert.equal(paid.body.receipt.paymentStatus, 'Success');
  assert.equal(fiber.settleCalls, 1);

  // aggregate channel movement that is not this order's alone
  fiber.balanceSponsor = '0x35a4e900'; // 9 test CKB — sponsor aggregate moved

  // second order cancels normally
  const cancelled = await post(port, '/tarmachold/live/cancel', { hash: two.hash, token: two.token });
  assert.equal(cancelled.status, 200, cancelled.raw);
  assert.equal(cancelled.body.receipt.stage, 'cancelled');
  assert.equal(cancelled.body.receipt.invoiceStatus, 'Cancelled');
  assert.equal(cancelled.body.receipt.paymentStatus, 'Failed');

  // both receipts: overlapping — never attribute channel-wide balances
  for (const h of [one.hash, two.hash]) {
    const r = await get(port, `/tarmachold/live/receipt/${h}`);
    assert.equal(r.status, 200);
    assert.equal(r.body.receipt.shared, true);
    assert.equal(r.body.receipt.before, null, 'no before snapshot on shared receipts');
    assert.equal(r.body.receipt.deltas, null, 'no deltas on shared receipts');
  }
  const paidReceipt = await get(port, `/tarmachold/live/receipt/${one.hash}`);
  assert.equal(paidReceipt.body.receipt.stage, 'paid');
  const cancelReceipt = await get(port, `/tarmachold/live/receipt/${two.hash}`);
  assert.equal(cancelReceipt.body.receipt.stage, 'cancelled');

  // board: both terminal in history, nothing active
  const board = await get(port, '/tarmachold/live/board', '198.51.100.99');
  assert.equal(board.body.active.length, 0);
  assert.equal(board.body.history.length, 2);
  assert.equal(board.body.ready, true, 'slots free again for a fresh client');

  // repeated settle of the paid order is a duplicate — exactly one network settle ever
  const dup = await post(port, '/tarmachold/live/settle', { hash: one.hash, secret: one.secret });
  assert.equal(dup.status, 200);
  assert.equal(dup.body.duplicate, true);
  assert.equal(fiber.settleCalls, 1);
  await close(server);
});

test('board shape is complete and recent rows omit private fields', async () => {
  const { server } = fixture();
  const port = await listen(server);
  const { hash } = await makeClaim(port);
  const res = await get(port, '/tarmachold/live/board');
  assert.equal(res.status, 200);
  const b = res.body;
  assert.equal(b.mode, 'fiber');
  assert.equal(b.nodes, 'verified');
  assert.equal(b.channel.state, 'ready');
  assert.equal(typeof b.channel.sponsorCkb, 'string');
  assert.ok(b.channel.txUrl.startsWith('https://pudge.explorer.nervos.org/transaction/0x'));
  assert.equal(b.ready, true); // one of ten slots busy, ample balance — still open
  assert.equal(b.reason, null);
  assert.ok(Array.isArray(b.active) && b.active.length === 1);
  assert.ok(Array.isArray(b.history) && b.history.length === 0);
  assert.equal(typeof b.activeUntil, 'string');
  assert.equal(typeof b.checkedAt, 'string');
  assert.ok(Array.isArray(b.recent) && b.recent.length >= 1);
  const dump = JSON.stringify(b);
  assert.ok(!dump.includes('cancelHash') && !/"client"/.test(dump) && !/"id"/.test(dump));
  assert.equal(b.recent[0].hash, hash);
  await close(server);
});
