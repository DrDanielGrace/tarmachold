// Smoke test: production build, isolated DB and port, real Chrome via playwright-core.
// Covers the sponsor desk / passenger pass / cafe counter views, cross-window flow
// with a real QR decode through the image-upload path, ledger correctness,
// reload persistence, cancel receipt, no-secret audits and strict mobile checks.
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 4517;
const BASE = `http://127.0.0.1:${PORT}/tarmachold`;
const dataDir = mkdtempSync(path.join(tmpdir(), 'th-smoke-'));
const evidence = path.join(root, 'evidence');
mkdirSync(evidence, { recursive: true });

const server = spawn('node', ['server.mjs'], {
  cwd: root,
  env: { ...process.env, TH_PORT: String(PORT), TH_DATA_DIR: dataDir, TH_MODE: 'sim' }, // force sim even if live env exists
  stdio: ['ignore', 'pipe', 'pipe'],
});
server.stderr.on('data', () => {});
await new Promise(r => setTimeout(r, 900));

let failures = 0;
const ok = (name, cond, extra = '') => {
  console.log(`${cond ? 'ok' : 'FAIL'} — ${name}${extra ? ` (${extra})` : ''}`);
  if (!cond) failures++;
};

async function waitServer() {
  for (let i = 0; i < 30; i++) {
    try { const r = await fetch(`${BASE}/`); if (r.ok) return; } catch {}
    await new Promise(r => setTimeout(r, 300));
  }
  throw new Error('server did not start');
}

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const errors = [];
function watchConsole(page) {
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  page.on('pageerror', err => errors.push(String(err)));
}

async function noHorizScroll(page) {
  return page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);
}

try {
  await waitServer();

  // entry paths
  const redir = await fetch(`${BASE}?trip=abc`, { redirect: 'manual' });
  ok('/tarmachold redirects to slash keeping query', redir.status === 302 && redir.headers.get('location') === '/tarmachold/?trip=abc');
  const slash = await fetch(`${BASE}/`);
  ok('/tarmachold/ serves the app', slash.status === 200 && (await slash.text()).includes('<div id="app">'));
  const apiRes = await fetch(`${BASE}/api/trips`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  const apiTrip = (await apiRes.json()).trip;
  ok('API creates an order server-side with fixed offer', apiRes.status === 201 && apiTrip.amount === '0x5f5e100' && apiTrip.stage === 'offer');
  const net = await (await fetch(`${BASE}/api/network`)).json();
  ok('network endpoint: sim mode, actions enabled', net.mode === 'sim' && net.actionsEnabled === true);

  // ---------- sponsor desk flow ----------
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 800 } });
  const page = await ctx.newPage();
  watchConsole(page);
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.ticket');
  await page.waitForTimeout(1300);

  ok('desktop: no horizontal scroll', await noHorizScroll(page));
  ok('sponsor desk heading present', await page.locator('.desk-heading h2').textContent() === 'Refreshment desk');
  ok('payment network rail present', (await page.locator('.rail-title').textContent()) === 'Payment network');
  ok('ledger section present on sponsor', await page.locator('.ledger').count() === 1);
  ok('no role pills anywhere', await page.locator('nav.roles').count() === 0);
  ok('empty ledger shows empty state', await page.locator('.ledger-empty').count() === 1);
  ok('first load starts at Sponsor with a clear CTA', await page.locator('button[data-action="approve"]').count() === 1);
  await page.screenshot({ path: path.join(evidence, 'desktop.png') });

  // approve — sponsor STAYS sponsor, gets passenger links
  await page.getByRole('button', { name: /Approve refreshment/ }).click();
  await page.waitForSelector('text=The passenger chooses whether to claim', { timeout: 5000 });
  ok('sponsor stays sponsor after approve', await page.locator('text=Open passenger pass').count() === 1);
  ok('passenger link is target blank + noopener', await page.evaluate(() => {
    const a = [...document.querySelectorAll('a')].find(x => x.textContent.includes('Open passenger pass'));
    return a?.target === '_blank' && (a.rel || '').includes('noopener') && a.href.includes('view=passenger');
  }));
  ok('no second approval help text present', await page.locator('text=No second approval').count() === 1);
  ok('cafe link available in desk heading', await page.evaluate(() =>
    [...document.querySelectorAll('.desk-actions a')].some(a => a.href.includes('view=cafe'))));

  const tripUrl = page.url();
  const tripId = new URL(tripUrl).searchParams.get('trip');
  ok('sponsor URL carries trip+view', new URL(tripUrl).searchParams.get('view') === 'sponsor' && !!tripId);

  // ---------- passenger pass in a second window (via the real link) ----------
  const passengerHref = await page.evaluate(() =>
    [...document.querySelectorAll('a')].find(x => x.textContent.includes('Open passenger pass'))?.href);
  const pctx = await browser.newContext({ viewport: { width: 1366, height: 800 } });
  const passenger = await pctx.newPage();
  watchConsole(passenger);
  await passenger.goto(passengerHref, { waitUntil: 'networkidle' });
  await passenger.waitForSelector('.ticket');
  ok('passenger view: solo centered, no sponsor controls', await passenger.locator('button[data-action="approve"]').count() === 0);
  ok('passenger view: no links to other roles', await passenger.evaluate(() =>
    ![...document.querySelectorAll('a')].some(a => a.href.includes('view=sponsor') || a.href.includes('view=cafe'))));
  ok('passenger CTA is Claim my pack', await passenger.getByRole('button', { name: /Claim my pack/ }).count() === 1);

  await passenger.getByRole('button', { name: /Claim my pack/ }).click();
  await passenger.waitForSelector('button[data-action="show-qr"]', { timeout: 6000 });
  ok('passenger: pack held after claim', true);

  // sponsor sees held via polling (no interaction)
  await page.waitForSelector('text=pay when they release it at pickup', { timeout: 8000 });
  ok('sponsor sees held via polling', true);

  // QR on passenger, sim simulate-scan visible; capture masked screenshot
  await passenger.getByRole('button', { name: /Show pickup QR/ }).click();
  await passenger.waitForSelector('#qr-mount canvas');
  ok('passenger: pickup QR mounts', true);
  ok('passenger: sim offers Simulate cafe scan on-pass', await passenger.getByRole('button', { name: /Simulate cafe scan/ }).count() === 1);
  await passenger.screenshot({
    path: path.join(evidence, 'pickup.png'),
    mask: [passenger.locator('#qr-mount canvas')],
  });

  // ---------- cafe counter in a third window: real jsQR upload ----------
  const qrPng = await passenger.locator('#qr-mount canvas').evaluate(c => c.toDataURL('image/png'));
  const cafeHref = await page.evaluate(() =>
    [...document.querySelectorAll('.desk-actions a')].find(a => a.href.includes('view=cafe'))?.href);
  const cctx = await browser.newContext({ viewport: { width: 1366, height: 800 } });
  const cafe = await cctx.newPage();
  watchConsole(cafe);
  await cafe.goto(cafeHref, { waitUntil: 'networkidle' });
  await cafe.waitForSelector('.scan-box');
  ok('cafe view: scanner present, no sponsor/passenger controls', await cafe.locator('button[data-action="approve"]').count() === 0
    && await cafe.locator('button[data-action="reserve"]').count() === 0);
  ok('cafe view: no simulate scan button', await cafe.getByRole('button', { name: /Simulate cafe scan/ }).count() === 0);
  ok('cafe view: no links to other roles', await cafe.evaluate(() =>
    ![...document.querySelectorAll('a')].some(a => a.href.includes('view=sponsor') || a.href.includes('view=passenger'))));

  // upload the real QR image through the file input
  const buffer = Buffer.from(qrPng.split(',')[1], 'base64');
  await cafe.locator('#qr-file').setInputFiles({ name: 'qr.png', mimeType: 'image/png', buffer });
  await cafe.waitForSelector('.stamp.paid', { timeout: 8000 });
  ok('cafe: real jsQR upload scan confirms payment', true);
  ok('cafe: handover copy for cafe view', await cafe.locator('text=hand over the pack').count() >= 1);

  // duplicate scan of the SAME code: warning in .stub, no second handover, exactly one paid row
  await cafe.locator('#qr-file').setInputFiles({ name: 'qr.png', mimeType: 'image/png', buffer });
  await cafe.locator('.stub').getByText(/Already redeemed/).waitFor({ timeout: 8000 });
  ok('cafe: duplicate scan warns Already redeemed in stub', true);
  const refForDup = tripId.slice(0, 8);
  const recentRows = await (await fetch(`${BASE}/api/recent`)).json();
  const paidRows = recentRows.rows.filter(r => r.ref === refForDup && r.stage === 'paid');
  ok('exactly one paid row for the order after duplicate scan', paidRows.length === 1, `${paidRows.length} rows`);
  await cafe.reload();
  await cafe.locator('.stub').getByText(/Already paid\. Check the handoff/).waitFor({ timeout: 8000 });
  ok('cafe reload does not invite a second handover', await cafe.locator('.stub').getByText(/can now hand over/).count() === 0);

  // passenger sees paid via polling; sponsor too
  await passenger.waitForSelector('.stamp.paid', { timeout: 9000 });
  ok('passenger: paid receipt via polling', true);
  await page.waitForSelector('.stamp.paid', { timeout: 9000 });
  ok('sponsor: paid receipt via polling', true);
  const sponsorPaidCopy = await page.locator('.stub').innerText();
  ok('sponsor paid copy avoids handover instructions', sponsorPaidCopy.includes('Payment confirmed') && !sponsorPaidCopy.includes('hand over'));

  // ledger: one paid row, correct fields, no secrets
  await page.waitForSelector('.ledger tbody tr', { timeout: 9000 });
  const ledgerText = await page.locator('.ledger').innerText();
  ok('ledger row present with Paid status', ledgerText.includes('Paid'));
  ok('ledger row shows cafe & pack', ledgerText.includes('Gatehouse Cafe'));
  ok('ledger row shows WAT time', ledgerText.includes('WAT'));
  ok('ledger ref is short (8 chars)', await page.evaluate(() => {
    const td = document.querySelector('.ledger tbody tr td.mono');
    return td && td.textContent.trim().length === 8;
  }));
  const heldSecrets = await passenger.evaluate(() =>
    Object.keys(sessionStorage).filter(k => k.startsWith('th-secret')).map(k => sessionStorage.getItem(k)));
  const ledgerHtml = await page.locator('.ledger').innerHTML();
  ok('ledger shows no release secret', heldSecrets.every(sec => !sec || !ledgerHtml.includes(sec)));

  // row click opens read-only dialog
  await page.locator('.ledger tbody tr').first().click();
  await page.waitForSelector('#row-dialog[open]', { timeout: 4000 });
  const rowDlg = await page.locator('#row-dialog').innerText();
  ok('row dialog shows payment hash + observed states', rowDlg.includes('Payment hash') && rowDlg.includes('Invoice status'));
  await page.locator('#row-dialog .dialog-close').click();

  // receipt download: includes observed statuses, never the QR secret
  const dl = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: /Download receipt/ }).click().catch(() => {}),
  ]).catch(() => null);
  if (dl) {
    const [download] = dl;
    const stream = await download.createReadStream();
    let content = '';
    for await (const chunk of stream) content += chunk;
    const parsed = JSON.parse(content);
    ok('receipt download includes observed statuses', 'invoiceStatus' in parsed && 'paymentStatus' in parsed);
    const secrets = await passenger.evaluate(() => Object.keys(sessionStorage).filter(k => k.startsWith('th-secret')).map(k => sessionStorage.getItem(k)));
    ok('receipt download contains no release secret', !secrets.some(s => s && content.includes(s)));
  } else {
    // details panel collapsed — expand then download
    await page.getByRole('button', { name: /Fiber details/ }).click();
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: /Download receipt/ }).click(),
    ]);
    const stream = await download.createReadStream();
    let content = '';
    for await (const chunk of stream) content += chunk;
    const parsed = JSON.parse(content);
    ok('receipt download includes observed statuses', 'invoiceStatus' in parsed && 'paymentStatus' in parsed);
    const secrets = await passenger.evaluate(() => Object.keys(sessionStorage).filter(k => k.startsWith('th-secret')).map(k => sessionStorage.getItem(k)));
    ok('receipt download contains no release secret', !secrets.some(s => s && content.includes(s)));
  }

  // reload persistence: passenger refresh keeps view + order
  await passenger.reload({ waitUntil: 'networkidle' });
  await passenger.waitForSelector('.ticket');
  ok('passenger reload keeps view and order', passenger.url().includes('view=passenger') && passenger.url().includes(tripId));
  ok('no New trip button on passenger receipt', await passenger.locator('button[data-action="newtrip"]').count() === 0);
  ok('no New trip button on cafe receipt', await cafe.locator('button[data-action="newtrip"]').count() === 0);

  // sponsor: New trip available after terminal
  ok('sponsor can start new trip after terminal', await page.locator('button[data-action="newtrip"], .cta-compact[data-action="newtrip"]').count() >= 1);

  // ---------- cancel flow on a fresh trip: a real reservation that is then cancelled ----------
  await page.locator('.cta-compact[data-action="newtrip"], button.cta[data-action="newtrip"]').first().click();
  await page.waitForSelector('button[data-action="approve"]', { timeout: 5000 });
  await page.getByRole('button', { name: /Approve refreshment/ }).click();
  await page.waitForSelector('text=The passenger chooses whether to claim', { timeout: 5000 });
  // the passenger claims it in their own window so the order is genuinely held
  const p2href = await page.evaluate(() =>
    [...document.querySelectorAll('a')].find(x => x.textContent.includes('Open passenger pass'))?.href);
  const p2 = await pctx.newPage();
  watchConsole(p2);
  await p2.goto(p2href, { waitUntil: 'networkidle' });
  await p2.getByRole('button', { name: /Claim my pack/ }).click();
  await p2.waitForSelector('button[data-action="show-qr"]', { timeout: 6000 });
  await page.waitForSelector('text=pay when they release it at pickup', { timeout: 8000 });
  page.on('dialog', d => d.accept());
  await page.getByRole('button', { name: /Boarding started/ }).click();
  await page.waitForSelector('.stamp.cancelled', { timeout: 12000 });
  await p2.close();
  ok('cancel flow shows CANCELLED receipt', true);
  const cancelText = await page.locator('.stub').innerText();
  ok('cancel copy says nothing was paid', cancelText.includes('Nothing was paid'));
  await page.waitForTimeout(6000); // let ledger refresh
  const ledgerRows = await page.locator('.ledger tbody tr').count();
  ok('ledger shows both paid and cancelled rows', ledgerRows >= 2, `${ledgerRows} rows`);
  const ledgerText2 = await page.locator('.ledger').innerText();
  ok('ledger shows Cancelled status', ledgerText2.includes('Cancelled'));

  // ---------- wide desk evidence with real data ----------
  const wideCtx = await browser.newContext({ viewport: { width: 2048, height: 1280 } });
  const wide = await wideCtx.newPage();
  watchConsole(wide);
  await wide.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await wide.waitForSelector('.ticket');
  await wide.waitForTimeout(1500);
  ok('2048: no horizontal scroll', await noHorizScroll(wide));
  ok('2048: desk uses width (ticket wide)', await wide.evaluate(() => {
    const t = document.querySelector('.ticket');
    return t && t.getBoundingClientRect().width > 900;
  }));
  ok('2048: rail beside ticket not below', await wide.evaluate(() => {
    const rail = document.querySelector('.rail');
    const ticket = document.querySelector('.ticket');
    if (!rail || !ticket) return false;
    return rail.getBoundingClientRect().left >= ticket.getBoundingClientRect().right - 5;
  }));
  await wide.screenshot({ path: path.join(evidence, 'desk-wide.png') });
  ok('desk-wide.png saved with real ledger data', await wide.locator('.ledger tbody tr').count() >= 1);
  await wideCtx.close();

  // reload fresh sponsor offer → sponsor action present
  await page.goto(`${BASE}/?view=sponsor`, { waitUntil: 'networkidle' });
  await page.evaluate(() => sessionStorage.removeItem('th-current'));
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.ticket');
  ok('fresh load without session order mints sponsor offer with CTA', await page.locator('button[data-action="approve"]').count() === 1);

  // ---------- mobile ----------
  const mctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const mobile = await mctx.newPage();
  watchConsole(mobile);
  await mobile.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await mobile.waitForSelector('.ticket');
  await mobile.waitForTimeout(1200);
  ok('mobile: no horizontal scroll', await noHorizScroll(mobile));
  const ctaBox = await mobile.locator('button[data-action="approve"]').boundingBox();
  ok('mobile 390: approve CTA above the fold', ctaBox && ctaBox.y + ctaBox.height <= 844, ctaBox ? `bottom=${Math.round(ctaBox.y + ctaBox.height)}` : 'missing');
  const flightBox = await mobile.locator('.flight').boundingBox();
  ok('mobile 390: flight panel compact', flightBox && flightBox.height < 320, flightBox ? `h=${Math.round(flightBox.height)}` : 'missing');
  ok('mobile: rail below ticket', await mobile.evaluate(() => {
    const rail = document.querySelector('.rail');
    const ticket = document.querySelector('.ticket');
    if (!rail || !ticket) return false;
    return rail.getBoundingClientRect().top >= ticket.getBoundingClientRect().bottom - 5;
  }));
  // timeline/details non-overlap after approval flow
  await mobile.getByRole('button', { name: /Approve refreshment/ }).click();
  await mobile.waitForSelector('text=The passenger chooses', { timeout: 5000 });
  await mobile.getByRole('button', { name: /Fiber details/ }).click();
  await mobile.waitForTimeout(400);
  const overlap = await mobile.evaluate(() => {
    const tl = document.querySelector('.timeline')?.getBoundingClientRect();
    const det = document.querySelector('.details-panel')?.getBoundingClientRect();
    if (!tl || !det) return false;
    return tl.bottom > det.top + 2;
  });
  ok('mobile 390: timeline and details do not overlap', !overlap);
  await mobile.screenshot({ path: path.join(evidence, 'mobile.png'), fullPage: false });

  // mobile passenger receipt evidence
  const mPassHref = await mobile.evaluate(() =>
    [...document.querySelectorAll('a')].find(x => x.textContent.includes('Open passenger pass'))?.href);
  const m2ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const mPass = await m2ctx.newPage();
  watchConsole(mPass);
  await mPass.goto(mPassHref, { waitUntil: 'networkidle' });
  await mPass.waitForSelector('.ticket');
  await mPass.getByRole('button', { name: /Claim my pack/ }).click();
  await mPass.waitForSelector('button[data-action="show-qr"]', { timeout: 6000 });
  await mPass.getByRole('button', { name: /Show pickup QR/ }).click();
  await mPass.waitForSelector('#qr-mount canvas');
  const qrBox = await mPass.locator('#qr-mount canvas').boundingBox();
  ok('mobile: QR capped near 184px', qrBox && qrBox.width <= 190, qrBox ? `w=${Math.round(qrBox.width)}` : 'missing');
  await mPass.getByRole('button', { name: /Simulate cafe scan/ }).click();
  await mPass.waitForSelector('.stamp.paid', { timeout: 8000 });
  await mPass.screenshot({ path: path.join(evidence, 'mobile-receipt.png') });
  ok('mobile-receipt.png saved', true);
  ok('mobile: stamp does not collide with receipt title', await mPass.evaluate(() => {
    const stamp = document.querySelector('.stamp')?.getBoundingClientRect();
    const h2 = document.querySelector('.receipt h2')?.getBoundingClientRect();
    if (!stamp || !h2) return false;
    return !(stamp.left < h2.right && stamp.right > h2.left && stamp.top < h2.bottom && stamp.bottom > h2.top) || stamp.width === 0;
  }));
  await m2ctx.close();

  // 320px check
  const nctx = await browser.newContext({ viewport: { width: 320, height: 700 }, isMobile: true });
  const narrow = await nctx.newPage();
  watchConsole(narrow);
  await narrow.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await narrow.waitForSelector('.ticket');
  ok('320px: no horizontal scroll', await noHorizScroll(narrow));
  await nctx.close();

  // reduced motion
  const rctx = await browser.newContext({ viewport: { width: 1366, height: 800 }, reducedMotion: 'reduce' });
  const rpage = await rctx.newPage();
  watchConsole(rpage);
  await rpage.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await rpage.waitForSelector('.ticket');
  ok('reduced motion: split flap still renders all letters', await rpage.locator('.splitflap span').count() === 7);
  await rctx.close();

  // unlinked cafe scanner without a trip
  const uctx = await browser.newContext({ viewport: { width: 1366, height: 800 } });
  const unlinked = await uctx.newPage();
  watchConsole(unlinked);
  await unlinked.goto(`${BASE}/?view=cafe`, { waitUntil: 'networkidle' });
  await unlinked.waitForSelector('.scan-box');
  ok('cafe direct route without trip is an unlinked scanner', await unlinked.locator('.scan-box').count() === 1);
  ok('unlinked cafe has no approve CTA', await unlinked.locator('button[data-action="approve"]').count() === 0);
  await uctx.close();

  // passenger without trip gets guidance, no minted order
  const pnctx = await browser.newContext();
  const pnone = await pnctx.newPage();
  watchConsole(pnone);
  await pnone.goto(`${BASE}/?view=passenger`, { waitUntil: 'networkidle' });
  await pnone.waitForSelector('.ticket');
  ok('passenger without trip shows guidance not an order', await pnone.locator('text=does not name a pass').count() === 1);
  await pnctx.close();

  const filtered = errors.filter(e => !e.includes('favicon'));
  ok('zero console errors across all flows', filtered.length === 0, filtered[0] || '');

  await ctx.close();
  await pctx.close();
  await cctx.close();
  await mctx.close();
} catch (err) {
  console.error('smoke error:', err);
  failures++;
} finally {
  server.kill();
  await browser.close();
  rmSync(dataDir, { recursive: true, force: true });
}

console.log(failures === 0 ? 'SMOKE PASS' : `SMOKE FAIL (${failures})`);
process.exit(failures === 0 ? 0 : 1);
