// Static walkthrough smoke: vite preview of dist-public only, real Chrome.
// Proves the public build needs no backend: any /api/ or non-loopback request fails the run.
import { preview } from 'vite';
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';

let failures = 0;
const ok = (name, cond, extra = '') => {
  console.log(`${cond ? 'ok' : 'FAIL'} — ${name}${extra ? ` (${extra})` : ''}`);
  if (!cond) failures++;
};

const server = await preview({
  mode: 'walkthrough',
  build: { outDir: 'dist-public' },
  preview: { host: '127.0.0.1', port: 4528, strictPort: true, proxy: {} },
});
const BASE = 'http://127.0.0.1:4528/tarmachold/';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const errors = [];
const badRequests = [];

function watchConsole(page) {
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  page.on('pageerror', err => errors.push(String(err)));
}

try {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 800 } });
  // no backend calls allowed at all: /api/ paths or any non-loopback http(s) request fails
  ctx.on('request', (req) => {
    const u = req.url();
    if (u.includes('/api/')) badRequests.push(`api call: ${u}`);
    if (/^https?:\/\//.test(u) && !u.startsWith('http://127.0.0.1:4528')) badRequests.push(`external: ${u}`);
  });

  const desk = await ctx.newPage();
  watchConsole(desk);
  await desk.goto(BASE, { waitUntil: 'networkidle' });
  await desk.waitForSelector('.ticket');
  await desk.waitForTimeout(1200);

  ok('sponsor header shows Simulation', await desk.locator('.sim-chip').innerText() === 'Simulation');
  ok('video link in rail', await desk.evaluate(() =>
    [...document.querySelectorAll('a')].some(a => a.href.endsWith('/tarmachold/TarmacHold-demo.mp4'))));
  ok('github link in rail', await desk.evaluate(() =>
    [...document.querySelectorAll('a')].some(a => a.href === 'https://github.com/DrDanielGrace/tarmachold')));
  ok('browser-only copy present', (await desk.locator('.rail').innerText()).includes('Use separate tabs in this browser.'));

  // approve on the sponsor desk
  await desk.getByRole('button', { name: /Approve refreshment/ }).click();
  await desk.waitForSelector('text=The passenger chooses whether to claim', { timeout: 5000 });
  const passengerHref = await desk.evaluate(() =>
    [...document.querySelectorAll('a')].find(x => x.textContent.includes('Open passenger pass'))?.href);
  assert.ok(passengerHref, 'passenger href');

  // passenger pass in a second tab (same browser profile) at mobile size
  const passenger = await ctx.newPage();
  watchConsole(passenger);
  await passenger.goto(passengerHref, { waitUntil: 'networkidle' });
  await passenger.setViewportSize({ width: 390, height: 844 });
  await passenger.waitForSelector('.ticket');
  await passenger.getByRole('button', { name: /Claim my pack/ }).click();
  await passenger.waitForSelector('button[data-action="show-qr"]', { timeout: 6000 });
  ok('passenger claim reaches held in static build', true);

  // reload persistence — the trip survives purely in localStorage
  await passenger.reload({ waitUntil: 'networkidle' });
  await passenger.waitForSelector('button[data-action="show-qr"]', { timeout: 6000 });
  ok('passenger reload keeps held state without any server', true);
  await passenger.getByRole('button', { name: /Show pickup QR/ }).click();
  await passenger.waitForSelector('#qr-mount canvas');
  const qrPng = await passenger.locator('#qr-mount canvas').evaluate(c => c.toDataURL('image/png'));

  // secrets live in sessionStorage only; never in localStorage or the URL
  const leakCheck = await passenger.evaluate(() => {
    const secrets = Object.keys(sessionStorage).filter(k => k.startsWith('th-secret')).map(k => sessionStorage.getItem(k));
    const ls = JSON.stringify(localStorage);
    return {
      hasSecrets: secrets.length > 0,
      inLocalStorage: secrets.some(s => s && ls.includes(s)),
      inUrl: secrets.some(s => s && location.href.includes(s)),
    };
  });
  ok('release secret exists in session', leakCheck.hasSecrets);
  ok('secret not in localStorage', !leakCheck.inLocalStorage);
  ok('secret not in URL', !leakCheck.inUrl);

  // cafe counter from the desk link, same browser profile
  const cafeHref = await desk.evaluate(() =>
    [...document.querySelectorAll('.desk-actions a')].find(a => a.href.includes('view=cafe'))?.href);
  const cafe = await ctx.newPage();
  watchConsole(cafe);
  await cafe.goto(cafeHref, { waitUntil: 'networkidle' });
  await cafe.waitForSelector('.scan-box');
  const buffer = Buffer.from(qrPng.split(',')[1], 'base64');
  await cafe.locator('#qr-file').setInputFiles({ name: 'qr.png', mimeType: 'image/png', buffer });
  await cafe.waitForSelector('.stamp.paid', { timeout: 8000 });
  ok('cafe scan pays in static build', true);
  await passenger.waitForSelector('.stamp.paid', { timeout: 8000 });
  ok('passenger sees paid across tabs (storage events/polling)', true);
  await desk.waitForSelector('.stamp.paid', { timeout: 9000 });
  ok('sponsor sees paid across tabs', true);

  // duplicate scan warning
  await cafe.locator('#qr-file').setInputFiles({ name: 'qr.png', mimeType: 'image/png', buffer });
  await cafe.locator('.stub').getByText(/Already redeemed/).waitFor({ timeout: 8000 });
  ok('duplicate scan warns Already redeemed', true);

  // ledger: exactly one paid row
  await desk.waitForSelector('.ledger tbody tr', { timeout: 9000 });
  ok('ledger shows the paid row', (await desk.locator('.ledger').innerText()).includes('Paid'));

  // cancel flow on a fresh trip
  await desk.locator('.cta-compact[data-action="newtrip"], button.cta[data-action="newtrip"]').first().click();
  await desk.waitForSelector('button[data-action="approve"]', { timeout: 5000 });
  await desk.getByRole('button', { name: /Approve refreshment/ }).click();
  await desk.waitForSelector('text=The passenger chooses whether to claim', { timeout: 5000 });
  const p2href = await desk.evaluate(() =>
    [...document.querySelectorAll('a')].find(x => x.textContent.includes('Open passenger pass'))?.href);
  const p2 = await ctx.newPage();
  watchConsole(p2);
  await p2.goto(p2href, { waitUntil: 'networkidle' });
  await p2.getByRole('button', { name: /Claim my pack/ }).click();
  await p2.waitForSelector('button[data-action="show-qr"]', { timeout: 6000 });
  await desk.waitForSelector('text=pay when they release it at pickup', { timeout: 8000 });
  desk.on('dialog', d => d.accept());
  await desk.getByRole('button', { name: /Boarding started/ }).click();
  await desk.waitForSelector('.stamp.cancelled', { timeout: 10000 });
  ok('sponsor sees cancelled', true);
  await p2.waitForSelector('.stamp.cancelled', { timeout: 10000 });
  ok('passenger sees cancelled across tabs', true);
  await desk.waitForTimeout(5000);
  const rowCount = await desk.locator('.ledger tbody tr').count();
  ok('ledger shows paid + cancelled rows', rowCount >= 2, `${rowCount} rows`);

  // a different browser profile sees nothing — storage is per-profile
  const other = await browser.newContext();
  const stranger = await other.newPage();
  await stranger.goto(BASE, { waitUntil: 'networkidle' });
  await stranger.waitForSelector('.ticket');
  await stranger.waitForTimeout(2500);
  ok('independent browser profile sees no rows', await stranger.locator('.ledger tbody tr').count() === 0);
  await other.close();

  const filtered = errors.filter(e => !e.includes('favicon') && !e.includes('net::ERR_ABORTED'));
  ok('zero console errors', filtered.length === 0, filtered[0] || '');
  ok('no /api/ or external requests', badRequests.length === 0, badRequests[0] || '');

  await ctx.close();
} catch (err) {
  console.error('smoke-public error:', err.message);
  failures++;
} finally {
  await browser.close().catch(() => {});
  server.httpServer.close();
}

console.log(failures === 0 ? 'PUBLIC SMOKE PASS' : `PUBLIC SMOKE FAIL (${failures})`);
process.exit(failures === 0 ? 0 : 1);
