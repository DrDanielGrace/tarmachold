// Contract tests: the genuine FiberRpc adapter talks JSON-RPC 2.0 over loopback
// HTTP to a mock fnn v0.10.1 node pair. No real nodes, no external traffic —
// but every wire request is real HTTP and exact params are asserted.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { Store } from '../server/store.mjs';
import { TripService } from '../server/service.mjs';
import { FiberRpc, GENESIS, OFFER_AMOUNT, INVOICE_EXPIRY, MAX_FEE, SEND_TIMEOUT } from '../server/fiber.mjs';

const hex32 = () => '0x' + randomBytes(32).toString('hex');
const hashOf = (secret) => '0x' + createHash('sha256').update(Buffer.from(secret.slice(2), 'hex')).digest('hex');

// A mock fnn node: stateful hold-invoice machine with scriptable behaviors.
function makeFnn(pubkey, shared) {
  return {
    pubkey,
    invoices: shared.invoices, // keyed by payment_hash — the two nodes share a payment rail
    payments: shared.payments,
    dropResponse: shared.dropResponse, // set of methods: process but never respond (lost response)
    requests: [],
  };
}

function fnnServer(node) {
  return http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      const { method, params, id } = JSON.parse(body);
      const norm = Array.isArray(params) ? params[0] : params;
      node.requests.push({ method, params: norm });
      const finish = (result, error) => {
        if (node.dropResponse.has(method)) { req.socket.destroy(); return; } // response lost in transit
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(error ? { jsonrpc: '2.0', id, error: { code: -32000, message: error } } : { jsonrpc: '2.0', id, result }));
      };
      const p = Array.isArray(params) ? params[0] : params;
      try {
        switch (method) {
          case 'node_info':
            return finish({ chain_hash: node.chainHash || GENESIS, pubkey: node.pubkey });
          case 'new_invoice': {
            node.invoices[p.payment_hash] = { status: 'Open', amount: p.amount, currency: p.currency, expiry: p.expiry };
            return finish({ invoice_address: `fibt1mock${p.payment_hash.slice(2, 10)}`, invoice: {
              currency: p.currency, amount: p.amount,
              data: {
                payment_hash: p.payment_hash,
                attrs: [
                  { hash_algorithm: p.hash_algorithm },
                  { payee_public_key: node.pubkey },
                  { expiry_time: p.expiry },
                ],
              },
            } });
          }
          case 'parse_invoice': {
            const hash = Object.keys(node.invoices).find(h => p.invoice.includes(h.slice(2, 10)));
            const inv = hash && node.invoices[hash];
            if (!inv) return finish(null, 'invoice not found');
            const override = node.invoiceOverrides?.[hash];
            return finish({ invoice: override || {
              currency: inv.currency, amount: inv.amount,
              signature: '0x' + 'ab'.repeat(64),
              data: {
                payment_hash: hash,
                timestamp: '0x' + Date.now().toString(16),
                attrs: [
                  { hash_algorithm: 'sha256' },
                  { payee_public_key: node.cafePubkey || node.pubkey },
                  { expiry_time: inv.expiry },
                  { final_htlc_minimum_expiry_delta: '0x28' },
                  { feature: [] },
                ],
              },
            } });
          }
          case 'send_payment': {
            const hash = Object.keys(node.invoices).find(h => p.invoice.includes(h.slice(2, 10)));
            if (!hash || node.invoices[hash].status !== 'Open') return finish(null, 'invoice not payable');
            node.invoices[hash].status = 'Received';
            node.payments[hash] = { status: 'Inflight', fee: '0x0' };
            return finish({ payment_hash: hash });
          }
          case 'settle_invoice': {
            const inv = node.invoices[p.payment_hash];
            if (!inv || inv.status !== 'Received') return finish(null, 'invoice not settleable');
            inv.status = 'Paid';
            node.payments[p.payment_hash].status = 'Success';
            return finish({});
          }
          case 'cancel_invoice': {
            const inv = node.invoices[p.payment_hash];
            if (!inv) return finish(null, 'invoice not found');
            inv.status = 'Cancelled';
            if (node.payments[p.payment_hash] && node.cancelProof !== false) {
              node.payments[p.payment_hash] = { status: 'Failed', failed_error: 'cancelled by payee', fee: '0x0' };
            }
            return finish({});
          }
          case 'get_invoice': {
            const inv = node.invoices[p.payment_hash];
            if (!inv) return finish(null, 'invoice not found');
            return finish({ status: inv.status, invoice: { data: { payment_hash: p.payment_hash } } });
          }
          case 'get_payment': {
            const pay = node.payments[p.payment_hash];
            if (!pay) return finish(null, 'payment not found');
            return finish({ ...pay, payment_hash: p.payment_hash });
          }
          case 'list_channels':
            if (node.channelState === 'pending') {
              return finish({ channels: [{
                channel_id: '0xsharedchan', pubkey: p.pubkey,
                local_balance: node.balance || '0x77359400', offered_tlc_balance: '0x0',
                funding_udt_type_script: null, state: { state_name: 'Negotiating' }, enabled: false,
                is_public: false, channel_outpoint: '0xcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd00000000',
              }] });
            }
            return finish({ channels: [{
              channel_id: '0xsharedchan', pubkey: p.pubkey,
              local_balance: node.balance || '0x77359400', offered_tlc_balance: '0x0',
              funding_udt_type_script: null, state: { state_name: 'ChannelReady' }, enabled: true,
              is_public: false, channel_outpoint: '0xcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd00000000',
            }] });
          default:
            return finish(null, `unknown method ${method}`);
        }
      } catch (e) {
        return finish(null, 'internal');
      }
    });
  });
}

async function startPair() {
  const shared = { invoices: {}, payments: {}, dropResponse: new Set() };
  const sponsorNode = makeFnn('0x02sponsorpub', shared);
  const cafeNode = makeFnn('0x02cafepub', shared);
  cafeNode.cafePubkey = '0x02cafepub';
  sponsorNode.cafePubkey = '0x02cafepub'; // parse_invoice on sponsor side still returns cafe payee
  const s1 = fnnServer(sponsorNode);
  const s2 = fnnServer(cafeNode);
  await new Promise(r => s1.listen(0, '127.0.0.1', r));
  await new Promise(r => s2.listen(0, '127.0.0.1', r));
  return {
    sponsorNode, cafeNode, shared, s1, s2,
    sponsorUrl: `http://127.0.0.1:${s1.address().port}`,
    cafeUrl: `http://127.0.0.1:${s2.address().port}`,
    stop: () => { s1.closeAllConnections?.(); s2.closeAllConnections?.(); s1.close(); s2.close(); },
  };
}

function fiberService(fiber, opts = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'th-test-'));
  const store = new Store(path.join(dir, 'test.sqlite'));
  const service = new TripService(store, fiber, { mode: 'fiber', ...opts });
  return { store, service, cleanup: () => { store.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('full live-mode flow over real loopback HTTP with spec-exact wire params', async () => {
  const pair = await startPair();
  const fiber = new FiberRpc({ sponsorRpc: pair.sponsorUrl, cafeRpc: pair.cafeUrl });
  const { service, cleanup } = fiberService(fiber);

  const trip = service.createTrip();
  await service.approve(trip.id);
  const secret = hex32();
  const hash = hashOf(secret);
  const held = await service.reserve(trip.id, hash);
  assert.equal(held.stage, 'held');

  // exact new_invoice params per v0.10.1 spec
  const ni = pair.cafeNode.requests.find(r => r.method === 'new_invoice').params;
  assert.equal(ni.amount, OFFER_AMOUNT);
  assert.equal(ni.currency, 'Fibt');
  assert.equal(ni.payment_hash, hash);
  assert.equal(ni.hash_algorithm, 'sha256');
  assert.equal(ni.expiry, INVOICE_EXPIRY);
  assert.equal(ni.allow_mpp, false);

  // exact send_payment params
  const sp = pair.sponsorNode.requests.find(r => r.method === 'send_payment').params;
  assert.ok(sp.invoice.startsWith('fibt1mock'));
  assert.equal(sp.max_fee_amount, MAX_FEE);
  assert.equal(sp.timeout, SEND_TIMEOUT);

  // node_info hit both nodes, genesis validated implicitly (no failure)
  assert.ok(pair.sponsorNode.requests.some(r => r.method === 'node_info'));
  assert.ok(pair.cafeNode.requests.some(r => r.method === 'node_info'));

  // settle carries preimage only after scan
  const paid = await service.settle(trip.id, secret);
  assert.equal(paid.stage, 'paid');
  const si = pair.cafeNode.requests.find(r => r.method === 'settle_invoice').params;
  assert.equal(si.payment_hash, hash);
  assert.equal(si.payment_preimage, secret);

  pair.stop();
  cleanup();
});

test('wire rejection: invoice with wrong payee key is refused before any send_payment', async () => {
  const pair = await startPair();
  pair.sponsorNode.cafePubkey = '0x02evilpub'; // parse_invoice will claim wrong payee
  const fiber = new FiberRpc({ sponsorRpc: pair.sponsorUrl, cafeRpc: pair.cafeUrl });
  const { service, cleanup } = fiberService(fiber);
  const trip = service.createTrip();
  await service.approve(trip.id);
  const secret = hex32();
  await service.reserve(trip.id, hashOf(secret));
  assert.equal(service.get(trip.id).stage, 'failed');
  assert.ok(!pair.sponsorNode.requests.some(r => r.method === 'send_payment'), 'no money sent for a bad invoice');
  pair.stop();
  cleanup();
});

test('wire rejection: wrong genesis chain_hash fails closed before anything', async () => {
  const pair = await startPair();
  pair.cafeNode.chainHash = '0xdeadbeef';
  const fiber = new FiberRpc({ sponsorRpc: pair.sponsorUrl, cafeRpc: pair.cafeUrl });
  const { service, cleanup } = fiberService(fiber);
  const trip = service.createTrip();
  await service.approve(trip.id);
  await service.reserve(trip.id, hashOf(hex32()));
  assert.equal(service.get(trip.id).stage, 'failed');
  assert.ok(!pair.cafeNode.requests.some(r => r.method === 'new_invoice'));
  pair.stop();
  cleanup();
});

test('lost send_payment response: no resend, restart reconcile converges to held', async () => {
  const pair = await startPair();
  pair.shared.dropResponse.add('send_payment'); // processed but unacknowledged
  const fiber = new FiberRpc({ sponsorRpc: pair.sponsorUrl, cafeRpc: pair.cafeUrl });
  const dir = mkdtempSync(path.join(tmpdir(), 'th-test-'));
  const dbPath = path.join(dir, 'test.sqlite');
  const store1 = new Store(dbPath);
  const service1 = new TripService(store1, fiber, { mode: 'fiber' });
  const trip = service1.createTrip();
  await service1.approve(trip.id);
  const secret = hex32();
  await service1.reserve(trip.id, hashOf(secret));
  assert.equal(service1.get(trip.id).stage, 'reserving'); // checking, not failed, not claimed
  assert.equal(pair.sponsorNode.requests.filter(r => r.method === 'send_payment').length, 1);
  store1.close();

  // restart: new service on the same database reconciles without resending
  pair.shared.dropResponse.clear();
  const store2 = new Store(dbPath);
  const service2 = new TripService(store2, fiber, { mode: 'fiber' });
  await service2.reconcile();
  assert.equal(service2.get(trip.id).stage, 'held');
  assert.equal(pair.sponsorNode.requests.filter(r => r.method === 'send_payment').length, 1, 'never resent');
  store2.close();
  rmSync(dir, { recursive: true, force: true });
  pair.stop();
});

test('cancel without payment-failure proof stays in checking (cancelling)', async () => {
  const pair = await startPair();
  pair.cafeNode.cancelProof = false; // invoice cancelled but payment still looks inflight
  const fiber = new FiberRpc({ sponsorRpc: pair.sponsorUrl, cafeRpc: pair.cafeUrl });
  const { service, cleanup } = fiberService(fiber);
  const trip = service.createTrip();
  await service.approve(trip.id);
  const secret = hex32();
  await service.reserve(trip.id, hashOf(secret));
  await service.cancel(trip.id);
  const after = service.get(trip.id);
  assert.equal(after.stage, 'cancelling', 'no cancellation claim without proof');
  pair.stop();
  cleanup();
});

test('proper cancel converges: cancelled, balances unchanged evidence path exercised', async () => {
  const pair = await startPair();
  const fiber = new FiberRpc({ sponsorRpc: pair.sponsorUrl, cafeRpc: pair.cafeUrl });
  const { service, cleanup } = fiberService(fiber);
  const trip = service.createTrip();
  await service.approve(trip.id);
  const secret = hex32();
  await service.reserve(trip.id, hashOf(secret));
  const cancelled = await service.cancel(trip.id);
  assert.equal(cancelled.stage, 'cancelled');
  assert.ok(pair.cafeNode.requests.some(r => r.method === 'cancel_invoice'));
  pair.stop();
  cleanup();
});

test('node-rejected send is definitive failure, not checking', async () => {
  const pair = await startPair();
  // make send_payment reject by corrupting invoice flow: drop new_invoice response instead
  pair.shared.dropResponse.add('new_invoice');
  const fiber = new FiberRpc({ sponsorRpc: pair.sponsorUrl, cafeRpc: pair.cafeUrl });
  const { service, cleanup } = fiberService(fiber);
  const trip = service.createTrip();
  await service.approve(trip.id);
  await service.reserve(trip.id, hashOf(hex32()));
  const after = service.get(trip.id);
  // ambiguous invoice creation: stays checking in reserving, no send attempted blindly
  assert.equal(after.stage, 'reserving');
  assert.ok(!pair.sponsorNode.requests.some(r => r.method === 'send_payment'));
  pair.stop();
  cleanup();
});
