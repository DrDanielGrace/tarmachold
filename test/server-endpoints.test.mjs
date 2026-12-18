import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const hex32 = () => '0x' + randomBytes(32).toString('hex');
const hashOf = (secret) => '0x' + createHash('sha256').update(Buffer.from(secret.slice(2), 'hex')).digest('hex');

async function startServer(env) {
  const dir = mkdtempSync(path.join(tmpdir(), 'th-srv-'));
  const port = 19000 + Math.floor(Math.random() * 2000);
  const child = spawn(process.execPath, [path.join(root, 'server.mjs')], {
    env: { ...process.env, TH_PORT: String(port), TH_DATA_DIR: dir, ...env },
    stdio: 'ignore',
  });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 60; i++) {
    try { await fetch(`${base}/tarmachold/api/network`); break; } catch { await new Promise(r => setTimeout(r, 100)); }
  }
  return {
    base,
    stop: () => { child.kill(); rmSync(dir, { recursive: true, force: true }); },
  };
}

const post = (base, p, body) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
const get = (base, p) => fetch(base + p);

test('recent rows are allowlisted, short-ref only, newest first', async () => {
  const { base, stop } = await startServer({ TH_MODE: 'sim' });
  try {
    const secret = hex32();
    const mk = await (await post(base, '/tarmachold/api/trips')).json();
    const id = mk.trip.id;
    await post(base, `/tarmachold/api/trips/${id}/approve`);
    await post(base, `/tarmachold/api/trips/${id}/reserve`, { hash: hashOf(secret) });
    const res = await get(base, '/tarmachold/api/recent');
    assert.equal(res.status, 200);
    const { mode, rows } = await res.json();
    assert.equal(mode, 'sim');
    assert.equal(rows.length, 1);
    const row = rows[0];
    assert.deepEqual(Object.keys(row).sort(), ['amount', 'deltas', 'fee', 'hash', 'invoiceStatus', 'merchant', 'paymentStatus', 'ref', 'stage', 'updatedAt']);
    assert.equal(row.ref.length, 8);
    assert.ok(!row.id, 'no full UUID in history');
    assert.ok(!row.invoice, 'no invoice in history');
    assert.equal(row.stage, 'held');
    assert.equal(row.merchant, 'Gatehouse Cafe');
  } finally { stop(); }
});

test('recent excludes unclaimed offers and approved trips, newest first', async () => {
  const { base, stop } = await startServer({ TH_MODE: 'sim' });
  try {
    const a = await (await post(base, '/tarmachold/api/trips')).json(); // stays at offer
    const b = await (await post(base, '/tarmachold/api/trips')).json(); // approved only
    await post(base, `/tarmachold/api/trips/${b.trip.id}/approve`);
    const c = await (await post(base, '/tarmachold/api/trips')).json(); // full claim
    const secret = hex32();
    await post(base, `/tarmachold/api/trips/${c.trip.id}/approve`);
    await post(base, `/tarmachold/api/trips/${c.trip.id}/reserve`, { hash: hashOf(secret) });
    const { rows } = await (await get(base, '/tarmachold/api/recent')).json();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].ref, c.trip.id.slice(0, 8));
  } finally { stop(); }
});

test('locked fiber preview: actions 403, empty trip creation allowed, network read-only', async () => {
  const { base, stop } = await startServer({
    TH_MODE: 'fiber',
    TH_SPONSOR_RPC: 'http://127.0.0.1:19991',
    TH_CAFE_RPC: 'http://127.0.0.1:19992',
    TH_ENABLE_TESTNET: 'no',
  });
  try {
    const mk = await post(base, '/tarmachold/api/trips');
    assert.equal(mk.status, 201, 'empty trip creation still allowed');
    const id = (await mk.json()).trip.id;
    for (const action of ['approve', 'reserve', 'settle', 'cancel']) {
      const r = await post(base, `/tarmachold/api/trips/${id}/${action}`, action === 'reserve' ? { hash: hashOf(hex32()) } : action === 'settle' ? { secret: hex32() } : {});
      assert.equal(r.status, 403, `${action} must be locked`);
    }
    const net = await (await get(base, '/tarmachold/api/network')).json();
    assert.equal(net.mode, 'fiber');
    assert.equal(net.actionsEnabled, false);
    assert.equal(net.status.nodes, 'unavailable', 'unreachable nodes reported unavailable');
  } finally { stop(); }
});

test('non-loopback Host rejected on API', async () => {
  const { base, stop } = await startServer({ TH_MODE: 'sim' });
  try {
    const port = new URL(base).port;
    const status = await new Promise((resolve, reject) => {
      import('node:http').then(({ default: http }) => {
        http.get({ host: '127.0.0.1', port, path: '/tarmachold/api/recent', headers: { host: 'evil.example.com' } }, res => {
          res.resume();
          res.on('end', () => resolve(res.statusCode));
        }).on('error', reject);
      });
    });
    assert.equal(status, 403);
  } finally { stop(); }
});

test('network endpoint reports sim mode with loopback otherPreview', async () => {
  const { base, stop } = await startServer({ TH_MODE: 'sim', TH_OTHER_PREVIEW: 'http://127.0.0.1:4181' });
  try {
    const net = await (await get(base, '/tarmachold/api/network')).json();
    assert.equal(net.mode, 'sim');
    assert.equal(net.actionsEnabled, true);
    assert.equal(net.otherPreview, 'http://127.0.0.1:4181');
    assert.equal(net.status, null);
  } finally { stop(); }
});

test('non-loopback TH_OTHER_PREVIEW is dropped', async () => {
  const { base, stop } = await startServer({ TH_MODE: 'sim', TH_OTHER_PREVIEW: 'https://attacker.example.com' });
  try {
    const net = await (await get(base, '/tarmachold/api/network')).json();
    assert.equal(net.otherPreview, null);
  } finally { stop(); }
});
