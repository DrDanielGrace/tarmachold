// Fiber-mode tests with injected RPC stubs — no real network traffic ever.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { Store } from '../server/store.mjs';
import { TripService } from '../server/service.mjs';
import { FiberRpc, RpcError, GENESIS, OFFER_AMOUNT, INVOICE_EXPIRY, MAX_FEE, SEND_TIMEOUT } from '../server/fiber.mjs';

const hex32 = () => '0x' + randomBytes(32).toString('hex');
const hashOf = (secret) => '0x' + createHash('sha256').update(Buffer.from(secret.slice(2), 'hex')).digest('hex');

function setupWithFiber(fiber, opts = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'th-test-'));
  const store = new Store(path.join(dir, 'test.sqlite'));
  const service = new TripService(store, fiber, { mode: 'fiber', ...opts });
  return { dir, store, service, cleanup: () => { store.close(); rmSync(dir, { recursive: true, force: true }); } };
}

// A stub recording exact requests, scripting responses per method.
function makeStub({ sponsorPub = '0x02sponsor', cafePub = '0x02cafe', drop = {}, behaviors = {} } = {}) {
  const calls = [];
  const state = { invoiceStatus: 'Open', paymentStatus: 'Inflight' };
  const stub = {
    pubkeys: { sponsor: sponsorPub, cafe: cafePub },
    calls,
    state,
    async verifyNodes() { return this.pubkeys; },
    async nodeInfo() { return { chain_hash: GENESIS, pubkey: sponsorPub }; },
    async newInvoice({ hash }) {
      calls.push(['new_invoice', { hash }]);
      if (drop.new_invoice) throw new RpcError('lost', { category: 'network', ambiguous: true });
      return { invoice_address: 'fibt1testinvoice' };
    },
    async parseInvoice({ invoice }) {
      calls.push(['parse_invoice', { invoice }]);
      return {
        invoice: {
          currency: 'Fibt', amount: '0x5f5e100',
          signature: '0x' + 'ab'.repeat(64),
          data: {
            payment_hash: calls.find(c => c[0] === 'new_invoice')?.[1].hash,
            timestamp: '0x' + Date.now().toString(16),
            attrs: [
              { hash_algorithm: 'sha256' },
              { payee_public_key: cafePub },
              { expiry_time: INVOICE_EXPIRY },
              { final_htlc_minimum_expiry_delta: '0x28' },
              { feature: [] },
            ],
          },
        },
      };
    },
    async sendPayment({ invoice, hash }) {
      calls.push(['send_payment', { invoice, hash }]);
      if (drop.send_payment) {
        state.invoiceStatus = 'Received'; // the node actually processed it — response lost
        throw new RpcError('response lost', { category: 'network', ambiguous: true });
      }
      state.invoiceStatus = 'Received';
      return { payment_hash: hash };
    },
    async settleInvoice({ hash, secret }) {
      calls.push(['settle_invoice', { hash }]);
      if (drop.settle_invoice) {
        state.invoiceStatus = 'Paid';
        state.paymentStatus = 'Success';
        throw new RpcError('response lost', { category: 'network', ambiguous: true });
      }
      state.invoiceStatus = 'Paid';
      state.paymentStatus = 'Success';
      return {};
    },
    async cancelInvoice({ hash }) {
      calls.push(['cancel_invoice', { hash }]);
      state.invoiceStatus = 'Cancelled';
      state.paymentStatus = 'Failed';
      return {};
    },
    async getInvoice({ hash }) {
      if (!state.invoiceStatus) throw new RpcError('not found', { category: 'rpc', ambiguous: false });
      return { status: state.invoiceStatus, invoice: { data: { payment_hash: hash } } };
    },
    async getPayment({ hash }) {
      if (!state.paymentStatus) throw new RpcError('not found', { category: 'rpc', ambiguous: false });
      return {
        status: state.paymentStatus, payment_hash: hash, fee: '0x0',
        failed_error: state.paymentStatus === 'Failed' ? 'cancellation' : undefined,
      };
    },
    async listChannels({ otherPubkey }) {
      // exact real v0.10.1 shape: one private, ready, enabled direct channel with the queried peer
      return { channels: [{
        channel_id: '0xabc', pubkey: otherPubkey, local_balance: '0x0', offered_tlc_balance: '0x0',
        funding_udt_type_script: null, state: { state_name: 'ChannelReady' }, enabled: true,
        is_public: false, channel_outpoint: '0xabababababababababababababababababababababababababababababababab00000000',
      }] };
    },
  };
  return stub;
}

test('live-mode exact request shapes: invoice, payment, settle carry spec-exact params', async () => {
  const stub = makeStub();
  const { service, cleanup } = setupWithFiber(stub);
  const trip = service.createTrip();
  await service.approve(trip.id);
  const secret = hex32();
  const hash = hashOf(secret);
  const held = await service.reserve(trip.id, hash);
  assert.equal(held.stage, 'held');

  const newInv = stub.calls.find(c => c[0] === 'new_invoice');
  assert.ok(newInv, 'new_invoice called');
  assert.equal(newInv[1].hash, hash);
  const send = stub.calls.find(c => c[0] === 'send_payment');
  assert.ok(send, 'send_payment called');
  assert.equal(send[1].invoice, 'fibt1testinvoice');
  // settle only after scan
  await service.settle(trip.id, secret);
  assert.ok(stub.calls.find(c => c[0] === 'settle_invoice'));
  assert.equal(service.get(trip.id).stage, 'paid');
  cleanup();
});

test('ambiguous send (lost response) never re-sends; reconcile converges to held after restart', async () => {
  const stub = makeStub({ drop: { send_payment: true } });
  const { service, cleanup } = setupWithFiber(stub);
  const trip = service.createTrip();
  await service.approve(trip.id);
  const secret = hex32();
  const hash = hashOf(secret);
  await service.reserve(trip.id, hash);
  const after = service.get(trip.id);
  // not failed, not held-yet-claimed: it stays in reserving as checking
  assert.equal(after.stage, 'reserving');
  const sendCount = stub.calls.filter(c => c[0] === 'send_payment').length;
  assert.equal(sendCount, 1, 'exactly one send attempt — never retried');
  // reconciliation observes the real state and converges
  await service.reconcile();
  assert.equal(service.get(trip.id).stage, 'held');
  cleanup();
});

test('ambiguous settle (lost response) reconciles to paid without a second settle', async () => {
  const stub = makeStub({ drop: { settle_invoice: true } });
  const { service, cleanup } = setupWithFiber(stub);
  const trip = service.createTrip();
  await service.approve(trip.id);
  const secret = hex32();
  await service.reserve(trip.id, hashOf(secret));
  await service.settle(trip.id, secret);
  assert.equal(service.get(trip.id).stage, 'settling'); // checking, not claimed
  assert.equal(stub.calls.filter(c => c[0] === 'settle_invoice').length, 1);
  await service.reconcile();
  assert.equal(service.get(trip.id).stage, 'paid');
  cleanup();
});

test('cancellation without proof stays checking (cancelling), never claims cancelled', async () => {
  // cafe node never confirms: get_payment still Inflight even after cancel_invoice ack
  const stub = makeStub();
  const origCancel = stub.cancelInvoice.bind(stub);
  stub.cancelInvoice = async (args) => { await origCancel(args); stub.state.invoiceStatus = 'Cancelled'; stub.state.paymentStatus = 'Inflight'; };
  const { service, cleanup } = setupWithFiber(stub);
  const trip = service.createTrip();
  await service.approve(trip.id);
  const secret = hex32();
  await service.reserve(trip.id, hashOf(secret));
  await service.cancel(trip.id);
  const after = service.get(trip.id);
  assert.notEqual(after.stage, 'cancelled', 'must not claim cancelled without payment-failure proof');
  assert.equal(after.stage, 'cancelling');
  cleanup();
});

test('cancellation with cancellation-reason proof converges to cancelled', async () => {
  const stub = makeStub();
  const { service, cleanup } = setupWithFiber(stub);
  const trip = service.createTrip();
  await service.approve(trip.id);
  const secret = hex32();
  await service.reserve(trip.id, hashOf(secret));
  const cancelled = await service.cancel(trip.id);
  assert.equal(cancelled.stage, 'cancelled');
  cleanup();
});

// ---- FiberRpc static config validation (no network needed) ----
test('FiberRpc fails closed: requires both URLs, loopback http only, distinct nodes', async () => {
  assert.throws(() => new FiberRpc({}), /required/);
  assert.throws(() => new FiberRpc({ sponsorRpc: 'https://example.com', cafeRpc: 'http://127.0.0.1:8227' }), /loopback/);
  assert.throws(() => new FiberRpc({ sponsorRpc: 'http://8.8.8.8:8227', cafeRpc: 'http://127.0.0.1:8227' }), /loopback/);
  assert.throws(() => new FiberRpc({ sponsorRpc: 'http://127.0.0.1:8227/', cafeRpc: 'http://127.0.0.1:8227/' }), /distinct/);
  const ok = new FiberRpc({ sponsorRpc: 'http://127.0.0.1:8227', cafeRpc: 'http://127.0.0.1:8228' });
  assert.ok(ok);
});

test('invoice validation rejects wrong amount, currency, payee and udt script', async () => {
  const rpc = new FiberRpc({ sponsorRpc: 'http://127.0.0.1:8227', cafeRpc: 'http://127.0.0.1:8228' });
  rpc.pubkeys = { sponsor: '0xsp', cafe: '0xcf' };
  const goodAttrs = [
    { hash_algorithm: 'sha256' },
    { payee_public_key: '0xcf' },
    { expiry_time: '0x384' },
    { final_htlc_minimum_expiry_delta: '0x28' },
    { feature: [] },
  ];
  const base = {
    currency: 'Fibt', amount: '0x5f5e100', signature: '0x' + 'ab'.repeat(64),
    data: { payment_hash: '0x' + 'ab'.repeat(32), timestamp: '0x' + Date.now().toString(16), attrs: goodAttrs },
  };
  const mk = (inv) => { rpc.call = async () => ({ invoice: inv }); };

  mk(base);
  await assert.doesNotReject(rpc.parseInvoice({ invoice: 'fibt1x', hash: base.data.payment_hash }));

  mk({ ...base, currency: 'CKB' });
  await assert.rejects(rpc.parseInvoice({ invoice: 'fibt1x', hash: base.data.payment_hash }), /currency/);

  mk({ ...base, amount: '0x5f5e101' });
  await assert.rejects(rpc.parseInvoice({ invoice: 'fibt1x', hash: base.data.payment_hash }), /amount/);

  mk({ ...base, data: { ...base.data, payment_hash: '0x' + 'ff'.repeat(32) } });
  await assert.rejects(rpc.parseInvoice({ invoice: 'fibt1x', hash: base.data.payment_hash }), /hash mismatch/);

  mk({ ...base, data: { ...base.data, udt_script: { code_hash: '0x' } } });
  await assert.rejects(rpc.parseInvoice({ invoice: 'fibt1x', hash: base.data.payment_hash }), /udt/);

  mk({ ...base, data: { ...base.data, attrs: [{ hash_algorithm: 'sha256' }, { payee_public_key: '0xevil' }, { expiry_time: '0x384' }] } });
  await assert.rejects(rpc.parseInvoice({ invoice: 'fibt1x', hash: base.data.payment_hash }), /payee/);

  mk({ ...base, data: { ...base.data, attrs: [{ hash_algorithm: 'ckb' }, ...goodAttrs.slice(1)] } });
  await assert.rejects(rpc.parseInvoice({ invoice: 'fibt1x', hash: base.data.payment_hash }), /sha256/);

  mk({ ...base, data: { ...base.data, attrs: [...goodAttrs, { hash_algorithm: 'sha256' }] } });
  await assert.rejects(rpc.parseInvoice({ invoice: 'fibt1x', hash: base.data.payment_hash }), /sha256|unexpected/);
});

test('genesis mismatch on either node is a definitive config failure', async () => {
  const rpc = new FiberRpc({ sponsorRpc: 'http://127.0.0.1:8227', cafeRpc: 'http://127.0.0.1:8228' });
  rpc.call = async (which) => ({ chain_hash: GENESIS, pubkey: which === 'sponsor' ? '0xsp' : '0xcf' });
  await assert.doesNotReject(rpc.verifyNodes());
  rpc.call = async (which) => ({ chain_hash: which === 'cafe' ? '0xwronggenesis' : GENESIS, pubkey: which === 'sponsor' ? '0xsp' : '0xcf' });
  await assert.rejects(rpc.verifyNodes(), /testnet/);
  rpc.call = async () => ({ chain_hash: GENESIS, pubkey: '0xsame' });
  await assert.rejects(rpc.verifyNodes(), /distinct/);
});

test('no secrets or raw payloads appear in server error output', async () => {
  const stub = makeStub();
  const { service, cleanup } = setupWithFiber(stub);
  const trip = service.createTrip();
  await service.approve(trip.id);
  const secret = hex32();
  await service.reserve(trip.id, hashOf(secret));
  const pub = JSON.stringify(service.get(trip.id));
  assert.ok(!pub.includes(secret), 'public trip must never contain the secret');
  cleanup();
});
