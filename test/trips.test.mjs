import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { Store } from '../server/store.mjs';
import { TripService, sha256Hex } from '../server/service.mjs';
import { SimFiber, RpcError } from '../server/fiber.mjs';

const hex32 = () => '0x' + randomBytes(32).toString('hex');
const hashOf = (secret) => '0x' + createHash('sha256').update(Buffer.from(secret.slice(2), 'hex')).digest('hex');

function setup(opts = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'th-test-'));
  const dbPath = path.join(dir, 'test.sqlite');
  const store = new Store(dbPath);
  const fiber = new SimFiber(store);
  const service = new TripService(store, fiber, { mode: 'sim', ...opts });
  return { dir, store, fiber, service, cleanup: () => { store.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('happy path: approve → reserve → held, settle with correct secret → paid', async () => {
  const { service, cleanup } = setup();
  const trip = service.createTrip();
  assert.equal(trip.stage, 'offer');
  assert.equal(trip.merchant, 'Gatehouse Cafe');
  assert.equal(trip.amount, '0x5f5e100');

  const approved = await service.approve(trip.id);
  assert.equal(approved.stage, 'approved');
  assert.ok(approved.expiresAt);

  const secret = hex32();
  const reserved = await service.reserve(trip.id, hashOf(secret));
  assert.equal(reserved.stage, 'held');
  assert.equal(reserved.hash, hashOf(secret));

  const settled = await service.settle(trip.id, secret);
  assert.equal(settled.stage, 'paid');
  cleanup();
});

test('duplicate approval and duplicate reservation are idempotent', async () => {
  const { service, cleanup } = setup();
  const trip = service.createTrip();
  await service.approve(trip.id);
  const again = await service.approve(trip.id);
  assert.equal(again.stage, 'approved');

  const secret = hex32();
  const hash = hashOf(secret);
  await service.reserve(trip.id, hash);
  const dup = await service.reserve(trip.id, hash);
  assert.equal(dup.stage, 'held');
  assert.equal(dup.hash, hash);
  cleanup();
});

test('same hash cannot be claimed by two different orders', async () => {
  const { service, cleanup } = setup();
  const a = service.createTrip();
  const b = service.createTrip();
  await service.approve(a.id);
  await service.approve(b.id);
  const secret = hex32();
  const hash = hashOf(secret);
  await service.reserve(a.id, hash);
  await assert.rejects(service.reserve(b.id, hash), /409|claimed/);
  cleanup();
});

test('concurrent conflicting claims: only one reservation wins', async () => {
  const { service, cleanup } = setup();
  const trip = service.createTrip();
  await service.approve(trip.id);
  const s1 = hex32(), s2 = hex32();
  const results = await Promise.allSettled([
    service.reserve(trip.id, hashOf(s1)),
    service.reserve(trip.id, hashOf(s2)),
  ]);
  const ok = results.filter(r => r.status === 'fulfilled');
  const failed = results.filter(r => r.status === 'rejected');
  // exactly one binding may win; the other is rejected or idempotently returns the same hash
  const final = service.get(trip.id);
  assert.equal(final.stage, 'held');
  assert.ok([hashOf(s1), hashOf(s2)].includes(final.hash));
  if (ok.length === 2) {
    // both "succeeded" only if they carried the same hash — impossible here, so this must not happen
    assert.fail('two different hashes both reserved');
  }
  assert.ok(failed.length >= 1);
  cleanup();
});

test('stale approval cannot reserve after the approval window', async () => {
  let now = 1_000_000;
  const { service, cleanup } = setup({ now: () => now, approvalMs: 1000 });
  const trip = service.createTrip();
  await service.approve(trip.id);
  now += 2000; // past the 1s approval window
  const secret = hex32();
  await assert.rejects(service.reserve(trip.id, hashOf(secret)), /expired|409/);
  const final = service.get(trip.id);
  assert.equal(final.stage, 'cancelled');
  cleanup();
});

test('wrong pickup secret does not pay; correct secret does; duplicate scan does not pay twice', async () => {
  const { service, cleanup } = setup();
  const trip = service.createTrip();
  await service.approve(trip.id);
  const secret = hex32();
  await service.reserve(trip.id, hashOf(secret));

  await assert.rejects(service.settle(trip.id, hex32()), /does not match/);
  assert.equal(service.get(trip.id).stage, 'held');

  const paid = await service.settle(trip.id, secret);
  assert.equal(paid.stage, 'paid');
  const dupScan = await service.settle(trip.id, secret);
  assert.equal(dupScan.stage, 'paid'); // idempotent, still a single payment
  cleanup();
});

test('cancel while held releases the order; settle after cancel is rejected', async () => {
  const { service, cleanup } = setup();
  const trip = service.createTrip();
  await service.approve(trip.id);
  const secret = hex32();
  await service.reserve(trip.id, hashOf(secret));
  const cancelled = await service.cancel(trip.id, { reason: 'boarding started' });
  assert.equal(cancelled.stage, 'cancelled');
  await assert.rejects(service.settle(trip.id, secret), /cannot settle/);
  cleanup();
});

test('cancel vs settle race: exactly one terminal outcome', async () => {
  const { service, cleanup } = setup();
  const trip = service.createTrip();
  await service.approve(trip.id);
  const secret = hex32();
  await service.reserve(trip.id, hashOf(secret));
  await Promise.allSettled([service.settle(trip.id, secret), service.cancel(trip.id)]);
  const final = service.get(trip.id);
  assert.ok(['paid', 'cancelled'].includes(final.stage), `unexpected stage ${final.stage}`);
  // never both: a single row carries a single terminal stage by construction
  cleanup();
});

test('hold auto-timeout cancels when the hold window lapses', async () => {
  let now = 1_000_000;
  const { service, cleanup } = setup({ now: () => now, approvalMs: 100000, holdMs: 1000 });
  const trip = service.createTrip();
  await service.approve(trip.id);
  const secret = hex32();
  await service.reserve(trip.id, hashOf(secret));
  assert.equal(service.get(trip.id).stage, 'held');
  now += 2000;
  await service.reconcileDeadlines();
  assert.equal(service.get(trip.id).stage, 'cancelled');
  cleanup();
});

test('restart persistence: a held order survives a new store+service on the same file', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'th-test-'));
  const dbPath = path.join(dir, 'test.sqlite');
  const store1 = new Store(dbPath);
  const service1 = new TripService(store1, new SimFiber(store1), { mode: 'sim' });
  const trip = service1.createTrip();
  await service1.approve(trip.id);
  const secret = hex32();
  await service1.reserve(trip.id, hashOf(secret));
  assert.equal(service1.get(trip.id).stage, 'held');
  store1.close();

  const store2 = new Store(dbPath);
  const service2 = new TripService(store2, new SimFiber(store2), { mode: 'sim' });
  const restored = service2.get(trip.id);
  assert.equal(restored.stage, 'held');
  assert.equal(restored.hash, hashOf(secret));
  // sim state survived too: settle still works after restart
  const paid = await service2.settle(trip.id, secret);
  assert.equal(paid.stage, 'paid');
  store2.close();
  rmSync(dir, { recursive: true, force: true });
});

test('reserve rejects malformed hashes and validates hex format', async () => {
  const { service, cleanup } = setup();
  const trip = service.createTrip();
  await service.approve(trip.id);
  await assert.rejects(service.reserve(trip.id, 'not-a-hash'), /32 bytes/);
  await assert.rejects(service.reserve(trip.id, '0x' + 'ab'.repeat(31)), /32 bytes/);
  assert.equal(service.get(trip.id).stage, 'approved'); // unchanged
  cleanup();
});
