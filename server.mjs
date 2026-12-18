import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from './server/store.mjs';
import { TripService, HttpError } from './server/service.mjs';
import { FiberRpc, SimFiber, RpcError } from './server/fiber.mjs';
import { networkStatus } from './server/network.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(root, 'dist');
const PORT = Number(process.env.TH_PORT || 4180);
const HOST = '127.0.0.1';
const rawMode = process.env.TH_MODE;
if (rawMode && !['sim', 'fiber'].includes(rawMode)) {
  console.error(`unknown TH_MODE "${rawMode}" — expected sim or fiber, refusing to start`);
  process.exit(1);
}
const MODE = rawMode === 'fiber' ? 'fiber' : 'sim'; // absent means simulation

const dataDir = process.env.TH_DATA_DIR || path.join(root, '.data');
mkdirSync(dataDir, { recursive: true });
const store = new Store(path.join(dataDir, `tarmachold-${MODE}.sqlite`));

let fiber;
if (MODE === 'fiber') {
  try {
    fiber = new FiberRpc({ sponsorRpc: process.env.TH_SPONSOR_RPC, cafeRpc: process.env.TH_CAFE_RPC });
  } catch (err) {
    console.error(`fiber mode misconfigured, refusing to start: ${err.message}`);
    process.exit(1); // fail closed — never silently fall back to simulation
  }
} else {
  fiber = new SimFiber(store);
}

export const service = new TripService(store, fiber, { mode: MODE });
// live testnet mutations are locked unless explicitly enabled — the live
// preview is read-only evidence, never a spending endpoint
export const actionsEnabled = MODE === 'sim' || process.env.TH_ENABLE_TESTNET === 'yes';
if (actionsEnabled) {
  await service.reconcileDeadlines().catch(() => {});
  const timer = setInterval(() => service.reconcileDeadlines().catch(() => {}), 5000);
  timer.unref();
}

// cross-preview link: only ever a loopback URL, never arbitrary
function otherPreview() {
  const raw = process.env.TH_OTHER_PREVIEW;
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) return null;
    return u.origin;
  } catch { return null; }
}

function loopbackHost(req) {
  const host = (req.headers.host || '').toLowerCase();
  return /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host);
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.json': 'application/json', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json',
};

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

// strip server-only internals; secrets never exist server-side
function publicTrip(t) {
  if (!t) return t;
  const { id, mode, stage, merchant, amount, currency, hash, createdAt, approvedAt, expiresAt, updatedAt, invoice, payment, fee, deltas, error } = t;
  return {
    id, mode, stage, merchant, amount, currency, hash, createdAt, approvedAt, expiresAt, updatedAt,
    invoice: invoice ? { address: invoice.address, mock: !!invoice.mock } : null,
    payment: payment ? {
      mock: mode === 'sim',
      sentAt: payment.sentAt || null,
      observedInvoiceStatus: payment.observedInvoiceStatus || null,
      observedPaymentStatus: payment.observedPaymentStatus || null,
    } : null,
    fee, deltas, error,
  };
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 16384) throw new HttpError(413, 'body too large');
    chunks.push(c);
  }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new HttpError(400, 'invalid JSON'); }
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // curl / same-origin browser form posts without origin are fine for POSTs? browsers always send it cross-origin
  try {
    const o = new URL(origin);
    return o.host === req.headers.host;
  } catch { return false; }
}

async function api(req, res, url) {
  if (!loopbackHost(req)) throw new HttpError(403, 'loopback only');
  if (!sameOrigin(req)) throw new HttpError(403, 'cross-origin request rejected');
  const parts = url.pathname.split('/').filter(Boolean); // ['tarmachold','api','trips',...]
  const sub = parts.slice(2);

  if (sub[0] === 'network' && req.method === 'GET') {
    const out = { mode: MODE, actionsEnabled, otherPreview: otherPreview(), status: null };
    if (MODE === 'fiber') {
      out.status = await networkStatus(fiber, { checkHash: process.env.TH_CHECK_HASH }).catch(() => null);
    }
    return sendJson(res, 200, out);
  }
  if (sub[0] === 'recent' && req.method === 'GET') {
    const rows = store.recent(MODE).map(t => ({
      ref: t.id.slice(0, 8), stage: t.stage, merchant: t.merchant, amount: t.amount,
      updatedAt: t.updatedAt, hash: t.hash,
      invoiceStatus: t.payment?.observedInvoiceStatus ?? null,
      paymentStatus: t.payment?.observedPaymentStatus ?? null,
      fee: t.fee ?? null, deltas: t.deltas ?? null,
    }));
    return sendJson(res, 200, { mode: MODE, rows });
  }
  if (sub[0] !== 'trips') throw new HttpError(404, 'not found');

  if (req.method === 'POST' && sub.length === 1) {
    // creating an empty local trip is a label, not a payment — allowed even when locked
    return sendJson(res, 201, { trip: publicTrip(service.createTrip()) });
  }
  const id = sub[1];
  if (!id) throw new HttpError(404, 'not found');
  if (req.method === 'GET' && sub.length === 2) {
    if (actionsEnabled) await service.reconcile(id).catch(() => {});
    return sendJson(res, 200, { trip: publicTrip(service.get(id)) });
  }
  if (req.method === 'POST' && sub.length === 3) {
    if (!actionsEnabled) throw new HttpError(403, 'live testnet actions are locked on this preview');
    const action = sub[2];
    const body = await readBody(req);
    let trip;
    if (action === 'approve') trip = await service.approve(id);
    else if (action === 'reserve') trip = await service.reserve(id, body.hash);
    else if (action === 'settle') trip = await service.settle(id, body.secret);
    else if (action === 'cancel') trip = await service.cancel(id);
    else throw new HttpError(404, 'not found');
    return sendJson(res, 200, { trip: publicTrip(trip) });
  }
  throw new HttpError(404, 'not found');
}

async function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname.slice('/tarmachold'.length)) || '/';
  if (rel === '/') rel = '/index.html';
  const filePath = path.normalize(path.join(dist, rel));
  if (!filePath.startsWith(dist + path.sep)) { res.writeHead(403); return res.end(); }
  try {
    const data = await readFile(filePath);
    const ext = path.extname(filePath);
    const immutable = /assets/.test(filePath) ? 'public, max-age=31536000, immutable' : 'no-cache';
    res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': immutable });
    res.end(data);
  } catch {
    // SPA-lite fallback: unknown deep links serve the app shell
    if (!path.extname(rel)) {
      try {
        const data = await readFile(path.join(dist, 'index.html'));
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' });
        return res.end(data);
      } catch { /* fall through */ }
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found');
  }
}

export const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname === '/tarmachold') {
      const q = url.search || '';
      res.writeHead(302, { location: `/tarmachold/${q}` });
      return res.end();
    }
    if (url.pathname.startsWith('/tarmachold/api/')) {
      if (!['POST', 'GET'].includes(req.method)) throw new HttpError(405, 'method not allowed');
      return await api(req, res, url);
    }
    if (url.pathname.startsWith('/tarmachold/') && req.method === 'GET') {
      return await serveStatic(req, res, url);
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found');
  } catch (err) {
    const status = err.status || 500;
    // never echo RPC internals or bodies; only safe categorical messages
    const safe = err instanceof HttpError ? err.message : (err instanceof RpcError ? 'payment network error' : 'internal error');
    sendJson(res, status, { error: safe });
  }
});

if (!existsSync(path.join(dist, 'index.html'))) {
  console.error('dist/ missing — run npm run build first');
  process.exit(1);
}

server.listen(PORT, HOST, () => {
  console.log(`TarmacHold ${MODE} serving at http://${HOST}:${PORT}/tarmachold/`);
});
