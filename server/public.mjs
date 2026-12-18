// Restricted public live-testnet gateway. Serves ONLY the fixed preapproved cafe
// demo behind a reverse proxy: loopback socket, forced Host, proxy-supplied client
// IP (immediately pseudonymized), strict origin/body/field validation before any
// node contact. No arbitrary RPC, no user-supplied amounts/invoices/destinations,
// no secrets or internals in responses. Never silently simulates: the fiber
// adapter passed in must be the pinned real one.

import http from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { TripService, HttpError, HASH_RE, sha256Hex } from './service.mjs';
import { networkStatus, resetNetworkCache } from './network.mjs';
import { OFFER_AMOUNT_DEC } from './fiber.mjs';

export const MAX_ACTIVE = 10;
const LIFETIME_CLAIMS = 300;

const TERMINAL = ['paid', 'cancelled', 'failed'];
const ACTIVE = ['approved', 'reserving', 'held', 'settling', 'cancelling'];
const READS_PER_MIN = 120;
const POSTS_PER_MIN = 20;
const CHECK_PER_MIN = 30;
const HOURLY_GLOBAL = 100;
const HOURLY_PER_CLIENT = 30;
const BODY_MAX = 1024;
const SNAP_TTL_MS = 8000;
const MIN_SPONSOR_SHANNONS = 200000000n; // sponsor must hold >= 2 test CKB
const INVOICE_STATUSES = new Set(['Open', 'Received', 'Paid', 'Cancelled', 'Expired']);
const PAYMENT_STATUSES = new Set(['Inflight', 'Success', 'Failed']);
const HEX_RE = /^0x[0-9a-fA-F]+$/;

const CLAIM_COLS = 'SELECT * FROM public_claims WHERE hash=?';
const COUNT_COLS = 'SELECT count(*) AS total, count(CASE WHEN created > ? THEN 1 END) AS hourly, count(CASE WHEN created > ? AND client = ? THEN 1 END) AS personal FROM public_claims';

function isLoopbackAddress(addr) {
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

// decimal CKB string -> shannons BigInt. Exact, no floats.
function ckbToShannons(dec) {
  if (typeof dec !== 'string' || !/^\d+(\.\d{1,8})?$/.test(dec)) return null;
  const [whole, frac = ''] = dec.split('.');
  return BigInt(whole) * 100000000n + BigInt(frac.padEnd(8, '0') || '0');
}

export function createPublicServer({ store, fiber, origin, enabled, now = Date.now, holdMs = 120000, limit = LIFETIME_CLAIMS }) {
  if (!store || !fiber) throw new Error('store and fiber are required');
  if (typeof origin !== 'string' || !/^https:\/\/[^/]+$/.test(origin)) throw new Error('origin must be an https origin without path');
  if (typeof enabled !== 'boolean') throw new Error('enabled must be boolean');

  store.db.exec(`CREATE TABLE IF NOT EXISTS public_claims (hash TEXT PRIMARY KEY, id TEXT UNIQUE NOT NULL REFERENCES trips(id), cancelHash TEXT NOT NULL, client TEXT NOT NULL, created INTEGER NOT NULL)`);
  const salt = store.kvGet('peer-salt') || randomBytes(32).toString('hex');
  store.kvSet('peer-salt', salt);
  const service = new TripService(store, fiber, { mode: 'fiber', now, holdMs, sharedChannel: true });

  resetNetworkCache(); // a fresh server never inherits another server's cached status

  // ---- pseudonymized client identity: raw IPs exist only inside one request ----
  function pseudonym(ip) {
    return createHash('sha256').update(salt + ':' + ip).digest('hex');
  }

  // ---- in-memory per-IP request rate caps (never persisted) ----
  const buckets = new Map(); // ip -> {minute, reads, posts}
  function rateOk(ip, kind) {
    const minute = Math.floor(now() / 60000);
    if (buckets.size >= 4096) {
      for (const [k, v] of buckets) if (v.minute < minute) buckets.delete(k);
      while (buckets.size >= 4096) buckets.delete(buckets.keys().next().value);
    }
    let b = buckets.get(ip);
    if (!b || b.minute !== minute) { b = { minute, reads: 0, posts: 0 }; buckets.set(ip, b); }
    if (kind === 'read') { b.reads++; return b.reads <= READS_PER_MIN; }
    b.posts++; return b.posts <= POSTS_PER_MIN;
  }
  const checkBucket = { minute: -1, count: 0 };
  function checkRateOk() {
    const minute = Math.floor(now() / 60000);
    if (checkBucket.minute !== minute) { checkBucket.minute = minute; checkBucket.count = 0; }
    checkBucket.count++;
    return checkBucket.count <= CHECK_PER_MIN;
  }

  // ---- coalesced network snapshot: one flight, 8s TTL, generation invalidation ----
  let generation = 0;
  let snapshot = null; // {gen, promise?, result?, servedAt}
  function invalidateNetwork() {
    generation++;
    resetNetworkCache();
    snapshot = null;
  }
  async function networkSnapshot() {
    if (snapshot && snapshot.gen === generation) {
      if (snapshot.promise) return snapshot.promise;
      if (snapshot.result && now() - snapshot.servedAt < SNAP_TTL_MS) return snapshot.result;
    }
    const gen = generation;
    const promise = (async () => {
      let status;
      try {
        resetNetworkCache(); // never re-timestamp a stale module-cached sample
        status = await networkStatus(fiber);
      } catch {
        status = { nodes: 'unavailable', channel: { state: 'unknown' } };
      }
      // checkedAt reflects when the sample was actually taken, not request time
      return { status, checkedAt: new Date(now()).toISOString() };
    })();
    snapshot = { gen, promise };
    const result = await promise;
    if (snapshot && snapshot.promise === promise) {
      snapshot = { gen, result, servedAt: now() };
    }
    return result;
  }

  // ---- readiness evaluation shared by board and claim preflight ----
  function evaluateReadiness(status, active, client) {
    if (!enabled) return { ready: false, reason: 'claims are disabled on this deployment', status: 403 };
    if (status.nodes !== 'verified') return { ready: false, reason: 'testnet nodes are unavailable', status: 503 };
    if (status.channel?.state !== 'ready') return { ready: false, reason: 'the payment channel is not ready', status: 503 };
    const bal = ckbToShannons(status.channel?.sponsorCkb);
    const cafeBal = ckbToShannons(status.channel?.cafeCkb);
    if (bal === null || cafeBal === null) return { ready: false, reason: 'channel balances are unreadable', status: 503 };
    if (bal < MIN_SPONSOR_SHANNONS) return { ready: false, reason: 'sponsor channel balance is too low', status: 503 };
    if (active.length >= MAX_ACTIVE) return { ready: false, reason: 'all pickup slots are active', status: 409 };
    // conservative credit headroom for racing sends: every active hold may still settle
    if (bal < MIN_SPONSOR_SHANNONS + BigInt(active.length) * OFFER_AMOUNT_DEC) return { ready: false, reason: 'sponsor channel balance is too low', status: 503 };
    const cutoff = now() - 3600000;
    const c = store.db.prepare(COUNT_COLS).get(cutoff, cutoff, client);
    if (c.total >= limit) return { ready: false, reason: 'the demo claim budget is exhausted', status: 429 };
    if (c.hourly >= HOURLY_GLOBAL) return { ready: false, reason: 'hourly demo limit reached', status: 429 };
    if (c.personal >= HOURLY_PER_CLIENT) return { ready: false, reason: `${HOURLY_PER_CLIENT} claims per hour on this network; try again later`, status: 429 };
    return { ready: true, reason: null };
  }

  function activeTrips() {
    return store.activeTrips().filter(t => ACTIVE.includes(t.stage));
  }

  function receipt(row) {
    const t = store.get(row.id);
    const before = t.payment?.balancesBefore;
    const shared = store.kvGet('overlap:' + row.id) === true;
    return {
      hash: row.hash, ref: row.hash.slice(2, 10), stage: t.stage, amount: '1',
      createdAt: t.createdAt, expiresAt: t.expiresAt, updatedAt: t.updatedAt,
      invoiceStatus: t.payment?.observedInvoiceStatus ?? null,
      paymentStatus: t.payment?.observedPaymentStatus ?? null,
      fee: t.fee ?? null,
      expired: t.error?.category === 'expired',
      shared,
      before: !shared && before ? { sponsor: BigInt(before.sponsor.local).toString(), cafe: BigInt(before.cafe.local).toString() } : null,
      deltas: !shared && t.deltas ? { sponsor: t.deltas.sponsor_local, cafe: t.deltas.cafe_local } : null,
    };
  }

  function claimRow(hash) {
    return store.db.prepare(CLAIM_COLS).get(hash) || null;
  }

  // ---- admission: one synchronous transaction re-checks everything before writing.
  // Counting public_claims rows inherently counts every attempt, cancellations included.
  const admit = store.db.transaction((hash, cancelHash, client) => {
    // sync recheck same existing, counters and no other active, reject if service
    // busy or budget exceeded, before writes
    if (claimRow(hash)) throw new HttpError(409, 'hash already claimed');
    const cutoff = now() - 3600000;
    const c = store.db.prepare(COUNT_COLS).get(cutoff, cutoff, client);
    if (c.total >= limit) throw new HttpError(429, 'the demo claim budget is exhausted');
    if (c.hourly >= HOURLY_GLOBAL) throw new HttpError(429, 'too many claims in the last hour');
    if (c.personal >= HOURLY_PER_CLIENT) throw new HttpError(429, 'too many claims from this client');
    const others = activeTrips();
    if (others.length >= MAX_ACTIVE) throw new HttpError(409, 'all pickup slots are active');
    store.db.prepare("UPDATE public_claims SET client='' WHERE created <= ? AND client <> ''").run(cutoff);
    const t = service.createTrip();
    store.db.prepare('INSERT INTO public_claims(hash,id,cancelHash,client,created) VALUES(?,?,?,?,?)').run(hash, t.id, cancelHash, client, now());
    // concurrent holds share one channel: flag every overlapping order so its
    // receipt never attributes channel-wide balance movement to this payment
    if (others.length) { for (const item of [...others, t]) store.kvSet('overlap:' + item.id, true); }
    return t.id;
  });

  // ---- handlers ----
  async function board(client) {
    const snap = await networkSnapshot();
    const active = activeTrips();
    const verdict = evaluateReadiness(snap.status, active, client);
    const channel = { state: snap.status.channel?.state ?? 'unknown' };
    if (snap.status.channel?.txUrl) channel.txUrl = snap.status.channel.txUrl;
    if (snap.status.channel?.sponsorCkb) channel.sponsorCkb = snap.status.channel.sponsorCkb;
    if (snap.status.channel?.cafeCkb) channel.cafeCkb = snap.status.channel.cafeCkb;
    // Keep all active orders visible even when a newer batch fills the history.
    const rows = store.db.prepare(`
      SELECT c.hash, c.id FROM public_claims c JOIN trips t ON t.id = c.id
      WHERE t.stage <> 'offer' ORDER BY c.created DESC, c.rowid DESC LIMIT ?
    `).all(limit).map(receipt);
    return {
      mode: 'fiber',
      ready: verdict.ready,
      reason: verdict.reason,
      channel,
      nodes: snap.status.nodes,
      checkedAt: snap.checkedAt,
      activeUntil: active.map(t => t.expiresAt).filter(Boolean).sort()[0] ?? null,
      recent: rows.slice(0, 8),
      active: rows.filter(r => ACTIVE.includes(r.stage)),
      history: rows.filter(r => TERMINAL.includes(r.stage)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 20),
    };
  }

  let dispatch = Promise.resolve(); // claim-send queue only — reads/settles/cancels never wait on it
  async function claim(body, client) {
    const hash = body.hash;
    const cancelHash = body.cancelHash;
    if (!enabled) throw new HttpError(403, 'claims are disabled on this deployment');
    // idempotency BEFORE any budget gate: same hash+cancelHash replays its receipt
    const existing = claimRow(hash);
    if (existing) {
      if (existing.cancelHash !== cancelHash) throw new HttpError(409, 'hash already claimed with different terms');
      // reuse — never re-dispatch; a crash-interrupted pre-dispatch row stays
      // local-only (nothing was ever sent) and blocks nothing
      return receipt(existing);
    }
    if (store.getByHash(hash)) throw new HttpError(409, 'hash already claimed by another order');
    // preflight: verified pinned nodes, one ready private channel, sponsor >= 2 CKB
    const snap = await networkSnapshot();
    // a concurrent identical retry may have landed while the network was read —
    // treat it as the idempotent replay it is, never a second attempt
    const raced = claimRow(hash);
    if (raced) {
      if (raced.cancelHash !== cancelHash) throw new HttpError(409, 'hash already claimed with different terms');
      return receipt(raced);
    }
    const verdict = evaluateReadiness(snap.status, activeTrips(), client);
    if (!verdict.ready) {
      throw new HttpError(verdict.status ?? 503, verdict.reason);
    }
    const id = admit(hash, cancelHash, client); // synchronous re-check + write
    // no intervening await between the transaction and approve(): the CAS inside
    // approve runs in this same tick, so no concurrent claim can slip between them
    try {
      await service.approve(id);
      // concurrent sends can briefly split channel observations across the two
      // nodes; serialize only the dispatch, never reads, settles or cancels
      const next = dispatch.then(() => service.reserve(id, hash)); // internally never retries ambiguous outcomes
      dispatch = next.catch(() => {});
      await next;
    } catch {
      // the attempt is recorded; the current state is reported, never retried here
    }
    invalidateNetwork(); // next poll must see fresh balances/status
    return receipt(claimRow(hash));
  }

  const settling = new Set(); // hashes with an in-progress network settle
  async function settle(body) {
    const hash = body.hash;
    const secret = body.secret;
    if (!enabled) throw new HttpError(403, 'claims are disabled on this deployment');
    const row = claimRow(hash);
    if (!row) throw new HttpError(404, 'unknown order');
    if (settling.has(hash)) throw new HttpError(409, 'settlement already in progress');
    const before = store.get(row.id);
    const duplicate = before.stage === 'paid' || before.stage === 'settling';
    settling.add(hash);
    try {
      await service.settle(row.id, secret); // validates sha256(secret) exactly, duplicates included
    } finally {
      settling.delete(hash);
    }
    invalidateNetwork();
    return { receipt: receipt(row), duplicate };
  }

  async function cancel(body) {
    const hash = body.hash;
    const token = body.token;
    if (!enabled) throw new HttpError(403, 'claims are disabled on this deployment');
    const row = claimRow(hash);
    if (!row) throw new HttpError(404, 'unknown order');
    const digest = await sha256Hex(token);
    const a = Buffer.from(digest.slice(2), 'hex');
    const b = Buffer.from(String(row.cancelHash).slice(2), 'hex');
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new HttpError(403, 'cancellation token does not match');
    }
    const trip = store.get(row.id);
    if (trip.stage === 'cancelled') return receipt(row); // repeat: no new network call
    if (trip.stage !== 'held') throw new HttpError(409, `cannot cancel while ${trip.stage}`); // never race a send
    await service.cancel(row.id);
    invalidateNetwork();
    return receipt(row);
  }

  const pendingChecks = new Map(); // hash -> promise, coalesced
  async function check(hash) {
    const row = claimRow(hash);
    if (!row) throw new HttpError(404, 'unknown order'); // never contact nodes for arbitrary hashes
    const trip = store.get(row.id);
    if (!(TERMINAL.includes(trip.stage) || trip.stage === 'held')) {
      throw new HttpError(409, 'order is not ready to check');
    }
    if (pendingChecks.has(hash)) return pendingChecks.get(hash);
    if (!checkRateOk()) throw new HttpError(429, 'too many checks'); // unknowns never consume the allowance
    const promise = (async () => {
      try {
        await fiber.verifyNodes(); // freshly read BOTH pinned nodes
      } catch {
        throw new HttpError(503, 'testnet nodes are unavailable');
      }
      let i; let p;
      try {
        [i, p] = await Promise.all([fiber.getInvoice({ hash }), fiber.getPayment({ hash })]);
      } catch {
        throw new HttpError(503, 'testnet nodes are unavailable');
      }
      if (i?.invoice?.data?.payment_hash !== hash || p?.payment_hash !== hash) {
        throw new HttpError(503, 'node evidence does not match this order');
      }
      if (!INVOICE_STATUSES.has(i.status) || !PAYMENT_STATUSES.has(p.status)) {
        throw new HttpError(503, 'unrecognized node status');
      }
      if (p.fee != null && (typeof p.fee !== 'string' || !HEX_RE.test(p.fee))) {
        throw new HttpError(503, 'unrecognized fee shape');
      }
      return {
        hash,
        invoiceStatus: i.status,
        paymentStatus: p.status,
        fee: p.fee ?? null,
        checkedAt: new Date(now()).toISOString(),
      };
    })();
    pendingChecks.set(hash, promise);
    try {
      return await promise;
    } finally {
      pendingChecks.delete(hash);
    }
  }

  // ---- request plumbing ----
  function send(res, status, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(status, {
      'content-type': 'application/json',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    res.end(body);
  }

  function fail(res, err) {
    if (err instanceof HttpError) {
      send(res, err.status, { error: err.message }); // authored app messages only
    } else {
      send(res, 500, { error: 'internal error' }); // never internals
    }
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      let size = 0;
      let overflow = false;
      const chunks = [];
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > BODY_MAX) {
          if (!overflow) { overflow = true; reject(new HttpError(413, 'body too large')); }
          return; // drain the rest so the 413 response can flush cleanly
        }
        if (!overflow) chunks.push(chunk);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', () => reject(new HttpError(400, 'bad request')));
    });
  }

  function exactHashFields(parsed, fields) {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new HttpError(400, 'invalid body');
    const keys = Object.keys(parsed);
    if (keys.length !== fields.length || !fields.every(f => keys.includes(f))) throw new HttpError(400, 'unexpected fields');
    for (const f of fields) {
      if (typeof parsed[f] !== 'string' || !HASH_RE.test(parsed[f])) throw new HttpError(400, 'invalid hash field');
    }
  }

  async function handle(req, res) {
    // transport gates: loopback proxy only, forced Host, proxy-supplied single client IP
    if (!isLoopbackAddress(req.socket.remoteAddress)) throw new HttpError(403, 'forbidden');
    if (req.headers.host !== '127.0.0.1') throw new HttpError(403, 'forbidden');
    const clientHeader = req.headers['x-th-client'];
    if (typeof clientHeader !== 'string' || isIP(clientHeader) === 0) throw new HttpError(403, 'forbidden');
    if (req.url.includes('?')) throw new HttpError(404, 'not found'); // no query strings

    const url = req.url;
    const method = req.method;
    const isPost = method === 'POST';
    if (!rateOk(clientHeader, isPost ? 'post' : 'read')) throw new HttpError(429, 'rate limit exceeded');

    if (!isPost) {
      if (method !== 'GET') throw new HttpError(404, 'not found'); // no GET mutations, no other verbs
      if (url === '/tarmachold/live/board') return send(res, 200, await board(pseudonym(clientHeader)));
      const receiptMatch = url.match(/^\/tarmachold\/live\/receipt\/(0x[0-9a-f]{64})$/);
      if (receiptMatch) {
        const row = claimRow(receiptMatch[1]); // exact-hash lookup only — no node calls
        if (!row) throw new HttpError(404, 'unknown order');
        return send(res, 200, { receipt: receipt(row) });
      }
      const checkMatch = url.match(/^\/tarmachold\/live\/check\/(0x[0-9a-f]{64})$/);
      if (checkMatch) return send(res, 200, await check(checkMatch[1]));
      throw new HttpError(404, 'not found');
    }

    // POST gates: strict content type, exact origin, fetch-site when present
    const ctype = (req.headers['content-type'] || '').split(';')[0].trim();
    if (ctype !== 'application/json') throw new HttpError(415, 'expected application/json');
    if (req.headers.origin !== origin) throw new HttpError(403, 'bad origin');
    const fetchSite = req.headers['sec-fetch-site'];
    if (fetchSite !== undefined && fetchSite !== 'same-origin') throw new HttpError(403, 'bad origin');

    const raw = await readBody(req);
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new HttpError(400, 'invalid JSON');
    }

    if (url === '/tarmachold/live/claim') {
      exactHashFields(parsed, ['hash', 'cancelHash']); // invalid input rejected before any network contact
      return send(res, 200, { receipt: await claim(parsed, pseudonym(clientHeader)) });
    }
    if (url === '/tarmachold/live/settle') {
      exactHashFields(parsed, ['hash', 'secret']);
      return send(res, 200, await settle(parsed));
    }
    if (url === '/tarmachold/live/cancel') {
      exactHashFields(parsed, ['hash', 'token']);
      return send(res, 200, { receipt: await cancel(parsed) });
    }
    throw new HttpError(404, 'not found');
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      if (!res.headersSent) fail(res, err);
      else res.end();
    });
  });

  // ---- deadline reconciliation: startup + every 2s, never overlapping ----
  let sweeping = false;
  async function sweep() {
    if (sweeping) return;
    sweeping = true;
    try {
      const beforeStages = JSON.stringify(store.activeTrips().map(t => [t.id, t.stage]));
      await service.reconcileDeadlines();
      const afterStages = JSON.stringify(store.activeTrips().map(t => [t.id, t.stage]));
      if (beforeStages !== afterStages) invalidateNetwork(); // transitions incl. terminal-from-timer refresh balances
    } catch { /* next pass retries */ } finally {
      sweeping = false;
    }
  }
  sweep().catch(() => {});
  const timer = setInterval(() => { sweep().catch(() => {}); }, 2000);
  timer.unref();

  const close = server.close.bind(server);
  server.close = (cb) => {
    clearInterval(timer);
    return close(cb);
  };
  // exposed for embedding/tests; not part of the HTTP surface
  server.service = service;
  server.invalidateNetwork = invalidateNetwork;
  return server;
}
