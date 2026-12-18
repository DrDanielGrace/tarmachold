// Additional state-machine hardening tests — injected stubs, no real traffic.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { Store } from '../server/store.mjs';
import { TripService } from '../server/service.mjs';
import { RpcError, INVOICE_EXPIRY } from '../server/fiber.mjs';

const hex32 = () => '0x' + randomBytes(32).toString('hex');
const hashOf = (secret) => '0x' + createHash('sha256').update(Buffer.from(secret.slice(2), 'hex')).digest('hex');

function setupWithFiber(fiber, opts = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'th-test-'));
  const store = new Store(path.join(dir, 'test.sqlite'));
  const service = new TripService(store, fiber, { mode: 'fiber', ...opts });
  return { dir, store, service, cleanup: () => { store.close(); rmSync(dir, { recursive: true, force: true }); } };
}

function makeStub() {
  const state = { invoiceStatus: null, paymentStatus: null, paymentHash: null, failedError: 'cancellation' };
  const stub = {
    pubkeys: { sponsor: '0x02sponsor', cafe: '0x02cafe' },
    state,
    settleCalls: 0,
    sendCalls: 0,
    async verifyNodes() { return this.pubkeys; },
    async newInvoice({ hash }) {
      state.invoiceStatus = 'Open';
      return { invoice_address: 'fibt1stub' };
    },
    async parseInvoice() { return { invoice: {} }; },
    async sendPayment({ hash }) {
      stub.sendCalls++;
      state.invoiceStatus = 'Received';
      state.paymentStatus = 'Inflight';
      state.paymentHash = hash;
      return {};
    },
    async settleInvoice() {
      stub.settleCalls++;
      state.invoiceStatus = 'Paid';
      state.paymentStatus = 'Success';
      return {};
    },
    async cancelInvoice() {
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
        status: state.paymentStatus, payment_hash: state.paymentHash ?? hash, fee: '0x0',
        failed_error: state.paymentStatus === 'Failed' ? state.failedError : undefined,
      };
    },
    async listChannels({ otherPubkey }) {
      return { channels: [{
        channel_id: '0xabc', pubkey: otherPubkey, local_balance: '0x0', offered_tlc_balance: '0x0',
        funding_udt_type_script: null, state: { state_name: 'ChannelReady' }, enabled: true,
        is_public: false, channel_outpoint: '0xabababababababababababababababababababababababababababababababab00000000',
      }] };
    },
  };
  return stub;
}

async function heldOrder(service) {
  const trip = service.createTrip();
  await service.approve(trip.id);
  const secret = hex32();
  await service.reserve(trip.id, hashOf(secret));
  return { trip, secret };
}

test('hash-mismatched payment evidence never confirms a hold', async () => {
  const stub = makeStub();
  const { service, cleanup } = setupWithFiber(stub);
  const { trip } = await heldOrder(service);
  stub.state.paymentHash = '0x' + 'ff'.repeat(32); // evidence for the wrong hash
  await service.reconcile(trip.id);
  assert.notEqual(service.get(trip.id).stage, 'held');
  cleanup();
});

test('invoice-only evidence (missing payment side) cannot hold or settle', async () => {
  const stub = makeStub();
  stub.getPayment = async () => { throw new RpcError('unreachable', { category: 'network', ambiguous: true }); };
  const { service, cleanup } = setupWithFiber(stub);
  const { trip } = await heldOrder(service);
  assert.equal(service.get(trip.id).stage, 'reserving', 'no hold without both sides');
  cleanup();
});

test('held order drops back to checking when evidence goes missing', async () => {
  const stub = makeStub();
  const { service, cleanup } = setupWithFiber(stub);
  const { trip } = await heldOrder(service);
  assert.equal(service.get(trip.id).stage, 'held');
  stub.state.invoiceStatus = 'Open'; // inconsistent observation
  await service.reconcile(trip.id);
  assert.equal(service.get(trip.id).stage, 'reserving', 'missing evidence means checking, never assumed held');
  cleanup();
});

test('cancellation proof with wrong failure reason does not finalize', async () => {
  const stub = makeStub();
  const { service, cleanup } = setupWithFiber(stub);
  const { trip } = await heldOrder(service);
  stub.state.failedError = 'timeout';
  await service.cancel(trip.id);
  assert.notEqual(service.get(trip.id).stage, 'cancelled');
  cleanup();
});

test('sim-style cancel finalizes in fiber mode only with restored balances', async () => {
  const stub = makeStub();
  const { service, cleanup } = setupWithFiber(stub);
  const { trip } = await heldOrder(service);
  // balances unchanged before/after → restored → cancelled
  const cancelled = await service.cancel(trip.id);
  assert.equal(cancelled.stage, 'cancelled');
  cleanup();
});

test('non-restored balances keep cancellation in checking', async () => {
  const stub = makeStub();
  let calls = 0;
  const orig = stub.listChannels.bind(stub);
  stub.listChannels = async ({ otherPubkey }) => {
    calls++;
    return { channels: [{
      channel_id: '0xabc', pubkey: otherPubkey, local_balance: calls > 2 ? '0x10' : '0x0', offered_tlc_balance: '0x0',
      funding_udt_type_script: null, state: { state_name: 'ChannelReady' }, enabled: true,
      is_public: false, channel_outpoint: '0xabababababababababababababababababababababababababababababababab00000000',
    }] };
  };
  const { service, cleanup } = setupWithFiber(stub);
  const { trip } = await heldOrder(service);
  await service.cancel(trip.id);
  assert.notEqual(service.get(trip.id).stage, 'cancelled');
  cleanup();
});

test('competing cancellation before send prevents the send entirely', async () => {
  const stub = makeStub();
  let release;
  const gate = new Promise(r => { release = r; });
  const origParse = stub.parseInvoice.bind(stub);
  stub.parseInvoice = async (...a) => { await gate; return origParse(...a); };
  const { service, cleanup } = setupWithFiber(stub);
  const trip = service.createTrip();
  await service.approve(trip.id);
  const secret = hex32();
  const reserving = service.reserve(trip.id, hashOf(secret));
  await new Promise(r => setTimeout(r, 30));
  await service.cancel(trip.id); // intervenes while invoice validation is in flight
  release();
  await reserving;
  assert.equal(stub.sendCalls, 0, 'no send after cancellation intervened');
  cleanup();
});

test('duplicate settle while settling makes exactly one network call', async () => {
  const stub = makeStub();
  let release;
  const gate = new Promise(r => { release = r; });
  const orig = stub.settleInvoice.bind(stub);
  stub.settleInvoice = async (...a) => { await gate; return orig(...a); };
  const { service, cleanup } = setupWithFiber(stub);
  const { trip, secret } = await heldOrder(service);
  const first = service.settle(trip.id, secret);
  await new Promise(r => setTimeout(r, 30));
  const dup = await service.settle(trip.id, secret);
  assert.equal(dup.stage, 'settling');
  release();
  await first;
  assert.equal(stub.settleCalls, 1);
  assert.equal(service.get(trip.id).stage, 'paid');
  cleanup();
});

test('scan after hold expiry is rejected even before the timer fires', async () => {
  let now = 1_000_000;
  const stub = makeStub();
  const { service, cleanup } = setupWithFiber(stub, { now: () => now, approvalMs: 100000, holdMs: 1000 });
  const { trip, secret } = await heldOrder(service);
  assert.equal(service.get(trip.id).stage, 'held');
  now += 2000;
  await assert.rejects(service.settle(trip.id, secret), /expired/);
  cleanup();
});

test('settle validates the secret before any paid-return path', async () => {
  const stub = makeStub();
  const { service, cleanup } = setupWithFiber(stub);
  const { trip, secret } = await heldOrder(service);
  await service.settle(trip.id, secret);
  assert.equal(service.get(trip.id).stage, 'paid');
  await assert.rejects(service.settle(trip.id, hex32()), /does not match/);
  cleanup();
});

test('only one live fiber order can be active at a time', async () => {
  const stub = makeStub();
  const { service, cleanup } = setupWithFiber(stub);
  const { trip } = await heldOrder(service);
  assert.equal(service.get(trip.id).stage, 'held');
  const b = service.createTrip();
  await assert.rejects(service.approve(b.id), /already active|conflict/);
  cleanup();
});

test('unknown mode is rejected at construction', async () => {
  const stub = makeStub();
  const dir = mkdtempSync(path.join(tmpdir(), 'th-test-'));
  const store = new Store(path.join(dir, 'test.sqlite'));
  assert.throws(() => new TripService(store, stub, { mode: 'mars' }), /unknown mode/);
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

test('restart with fresh adapter re-verifies nodes before reconciling live orders', async () => {
  const stub = makeStub();
  const dir = mkdtempSync(path.join(tmpdir(), 'th-test-'));
  const dbPath = path.join(dir, 'test.sqlite');
  const store1 = new Store(dbPath);
  const s1 = new TripService(store1, stub, { mode: 'fiber' });
  const { trip, secret } = await heldOrder(s1);
  assert.equal(s1.get(trip.id).stage, 'held');
  store1.close();

  // fresh adapter instance: pubkeys unknown until verifyNodes runs again
  const stub2 = makeStub();
  stub2.pubkeys = null;
  stub2.state.invoiceStatus = 'Received';
  stub2.state.paymentStatus = 'Inflight';
  let verified = false;
  stub2.verifyNodes = async () => { verified = true; stub2.pubkeys = { sponsor: '0x02sponsor', cafe: '0x02cafe' }; return stub2.pubkeys; };
  const store2 = new Store(dbPath);
  const s2 = new TripService(store2, stub2, { mode: 'fiber' });
  await s2.reconcile(trip.id);
  assert.ok(verified, 'nodes re-verified after restart before trusting observations');
  store2.close();
  rmSync(dir, { recursive: true, force: true });
});

test('fiber mode fails closed when no shared direct channel exists — never sends', async () => {
  const stub = makeStub();
  stub.listChannels = async () => ({ channels: [] });
  const { service, cleanup } = setupWithFiber(stub);
  const trip = service.createTrip();
  await service.approve(trip.id);
  const secret = hex32();
  await service.reserve(trip.id, hashOf(secret));
  assert.equal(service.get(trip.id).stage, 'failed');
  assert.equal(stub.sendCalls, 0, 'no send without a verified direct channel');
  cleanup();
});

test('changed node pair blocks settle, cancel and hold confirmation', async () => {
  const stub = makeStub();
  const { service, cleanup } = setupWithFiber(stub);
  const { trip, secret } = await heldOrder(service);
  assert.equal(service.get(trip.id).stage, 'held');
  // nodes swapped out from under the order — nothing may proceed
  stub.pubkeys = { sponsor: 'changed', cafe: 'changed' };
  await assert.rejects(service.settle(trip.id, secret), /verify|503|Unable/);
  assert.equal(stub.settleCalls, 0);
  await assert.rejects(service.cancel(trip.id), /verify|503|Unable/);
  await service.reconcile(trip.id);
  assert.notEqual(service.get(trip.id).stage, 'paid');
  // never regresses to a confirmed hold either; original stage preserved or checking
  assert.ok(['held', 'reserving'].includes(service.get(trip.id).stage));
  cleanup();
});

test('cancel of a reserving order that was never sent terminates locally', async () => {
  const stub = makeStub();
  let cancelCalls = 0;
  const origCancel = stub.cancelInvoice.bind(stub);
  stub.cancelInvoice = async (...a) => { cancelCalls++; return origCancel(...a); };
  const { service, cleanup } = setupWithFiber(stub);
  // parseInvoice hangs — we cancel during reserving before anything was sent
  const t2 = service.createTrip();
  await service.approve(t2.id);
  const s2 = hex32();
  let release;
  const gate = new Promise(r => { release = r; });
  stub.parseInvoice = async () => { await gate; return { invoice: {} }; };
  const reserving = service.reserve(t2.id, hashOf(s2));
  await new Promise(r => setTimeout(r, 20));
  const cancelled = await service.cancel(t2.id);
  release();
  await reserving.catch(() => {});
  assert.equal(cancelled.stage, 'cancelled');
  assert.equal(cancelCalls, 0, 'no network cancel when nothing was ever sent');
  cleanup();
});

test('pending (not ChannelReady) channel refuses the send — no payment dispatched', async () => {
  const stub = makeStub();
  const readyOutpoint = '0x' + 'ab'.repeat(32) + '00000000';
  stub.listChannels = async ({ otherPubkey }) => ({ channels: [{
    channel_id: '0xabc', pubkey: otherPubkey, local_balance: '0x0', offered_tlc_balance: '0x0',
    funding_udt_type_script: null, state: { state_name: 'Negotiating' }, enabled: false,
    is_public: false, channel_outpoint: readyOutpoint,
  }] });
  const { service, cleanup } = setupWithFiber(stub);
  const trip = service.createTrip();
  await service.approve(trip.id);
  const secret = hex32();
  await service.reserve(trip.id, hashOf(secret));
  assert.equal(service.get(trip.id).stage, 'failed');
  assert.equal(service.get(trip.id).error?.category, 'no-direct-channel');
  assert.equal(stub.sendCalls ?? 0, 0, 'no send_payment was ever dispatched');
  cleanup();
});

test('mismatched outpoints between the two nodes refuse the send', async () => {
  const stub = makeStub();
  let n = 0;
  stub.listChannels = async ({ otherPubkey }) => {
    n++;
    return { channels: [{
      channel_id: '0xabc', pubkey: otherPubkey, local_balance: '0x0', offered_tlc_balance: '0x0',
      funding_udt_type_script: null, state: { state_name: 'ChannelReady' }, enabled: true,
      is_public: false, channel_outpoint: '0x' + (n % 2 ? 'ab' : 'cd').repeat(32) + '00000000',
    }] };
  };
  const { service, cleanup } = setupWithFiber(stub);
  const trip = service.createTrip();
  await service.approve(trip.id);
  const secret = hex32();
  await service.reserve(trip.id, hashOf(secret));
  assert.equal(service.get(trip.id).stage, 'failed');
  assert.equal(stub.sendCalls ?? 0, 0);
  cleanup();
});
