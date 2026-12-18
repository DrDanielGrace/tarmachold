// Live-build smoke: vite preview of dist-live + a FAKE gateway (context.route).
// No real payments, no real nodes, no external network. Asserts contract shapes,
// interaction truthfulness, session hygiene and layout at three widths.
import { mkdirSync } from 'node:fs';
import { preview } from 'vite';
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';

mkdirSync('.data', { recursive: true });
let failures = 0;
function ok(msg, cond = true) {
  if (cond) console.log('ok —', msg);
  else { failures++; console.error('FAIL —', msg); }
}

// ---------- fake restricted gateway ----------
const HEX = /^0x[0-9a-f]{64}$/;
const SHANNONS = 100000000;
function makeGateway() {
  const claims = new Map();
  const state = { posts: 0, badShapes: [], offline: false, busy: false, checkCalls: 0 };
  const now = () => new Date().toISOString();

  function boardRows() {
    return [...claims.values()]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 8)
      .map((r) => ({ ref: r.hash.slice(2, 10), stage: r.stage, hash: r.hash, amount: '1', updatedAt: r.updatedAt }));
  }
  function active() {
    return [...claims.values()].find((r) => ['approved', 'reserving', 'held', 'settling', 'cancelling'].includes(r.stage)) || null;
  }
  function board() {
    const a = active();
    const ready = !state.busy && !a;
    return {
      mode: 'fiber',
      ready,
      reason: ready ? null : state.busy ? 'the demo claim budget is exhausted' : 'another order is currently active',
      channel: {
        state: 'ready',
        txUrl: 'https://pudge.explorer.nervos.org/transaction/0x' + 'ab'.repeat(32),
        sponsorCkb: '4',
        cafeCkb: '0',
      },
      nodes: 'verified',
      checkedAt: now(),
      activeUntil: a?.expiresAt ?? (state.busy ? new Date(Date.now() + 90000).toISOString() : null),
      recent: boardRows(),
    };
  }

  async function route(route) {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^\/tarmachold\/live\//, '');
    const json = (status, obj) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(obj) });
    if (state.offline) return json(503, { error: 'testnet nodes are unavailable' });

    if (req.method() === 'POST') {
      state.posts++;
      let body;
      try { body = JSON.parse(req.postData() || '{}'); } catch { return json(400, { error: 'invalid JSON' }); }
      const expect = { claim: ['hash', 'cancelHash'], settle: ['hash', 'secret'], cancel: ['hash', 'token'] }[path];
      if (!expect) return json(404, { error: 'not found' });
      const keys = Object.keys(body);
      const shapeOk = keys.length === expect.length && expect.every((k) => keys.includes(k) && HEX.test(body[k] || ''));
      if (!shapeOk) {
        state.badShapes.push({ path, keys });
        return json(400, { error: 'invalid fields' });
      }
      if (path === 'claim') {
        if (claims.has(body.hash)) {
          const existing = claims.get(body.hash);
          if (existing.cancelHash !== body.cancelHash) return json(409, { error: 'hash already claimed with different terms' });
          return json(200, { receipt: existing });
        }
        const receipt = {
          hash: body.hash, ref: body.hash.slice(2, 10), stage: 'held', amount: '1',
          createdAt: now(), expiresAt: new Date(Date.now() + 120000).toISOString(), updatedAt: now(),
          invoiceStatus: 'Received', paymentStatus: 'Inflight', fee: null, expired: false,
          before: { sponsor: '400000000', cafe: '0' }, deltas: null, cancelHash: undefined,
        };
        claims.set(body.hash, { ...receipt, cancelHash: body.cancelHash });
        if (state.abortNextClaim) { state.abortNextClaim = false; return route.abort(); } // accepted, answer lost
        return json(200, { receipt });
      }
      const row = claims.get(body.hash);
      if (!row) return json(404, { error: 'unknown order' });
      if (path === 'settle') {
        const duplicate = row.stage === 'paid';
        if (!duplicate) {
          row.stage = 'paid';
          row.invoiceStatus = 'Paid';
          row.paymentStatus = 'Success';
          row.fee = '0x0';
          row.deltas = { sponsor: String(-SHANNONS), cafe: String(SHANNONS) };
          row.updatedAt = now();
          // live nodes commonly answer 'settling' first: the RESPONSE is in-flight
          // while the stored order is already final — the scanner must follow up
          return json(200, { receipt: { ...publicRow(row), stage: 'settling', invoiceStatus: 'Received', paymentStatus: 'Inflight', deltas: null }, duplicate });
        }
        return json(200, { receipt: publicRow(row), duplicate });
      }
      if (path === 'cancel') {
        if (row.stage !== 'cancelled') {
          row.stage = 'cancelled';
          row.invoiceStatus = 'Cancelled';
          row.paymentStatus = 'Failed';
          row.deltas = { sponsor: '0', cafe: '0' };
          row.updatedAt = now();
        }
        return json(200, { receipt: publicRow(row) });
      }
    }

    if (req.method() === 'GET') {
      if (path === 'board') return json(200, board());
      const m = path.match(/^(receipt|check)\/(0x[0-9a-f]{64})$/);
      if (!m) return json(404, { error: 'not found' });
      const row = claims.get(m[2]);
      if (!row) return json(404, { error: 'unknown order' });
      if (m[1] === 'receipt') return json(200, { receipt: publicRow(row) });
      state.checkCalls++;
      if (state.failCheck) return json(503, { error: 'testnet nodes are unavailable' });
      return json(200, { hash: row.hash, invoiceStatus: row.invoiceStatus, paymentStatus: row.paymentStatus, fee: row.fee ?? '0x0', checkedAt: now() });
    }
    return json(404, { error: 'not found' });
  }
  function publicRow(row) {
    const { cancelHash, ...pub } = row;
    return pub;
  }
  return { route, state };
}

const gw = makeGateway();
const consoleErrors = [];
const external = [];

const server = await preview({
  mode: 'live',
  build: { outDir: 'dist-live' },
  preview: { host: '127.0.0.1', port: 4529, strictPort: true, proxy: {} },
});
const BASE = 'http://127.0.0.1:4529/tarmachold/';
const browser = await chromium.launch({ channel: 'chrome', headless: true });

async function newCtx(viewport) {
  const ctx = await browser.newContext({ viewport, colorScheme:'dark' });
  await ctx.route('**/tarmachold/live/**', gw.route);
  ctx.on('page', (page) => {
    page.on('pageerror', (e) => consoleErrors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) consoleErrors.push(m.text()); });
    page.on('request', (r) => {
      const u = r.url();
      if (!u.startsWith('http://127.0.0.1:4528') && !u.startsWith('http://127.0.0.1:4529') && /^https?:/.test(u)) external.push(u);
    });
  });
  return ctx;
}

const noXScroll = async (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
async function chooseTheme(p, name) {
  await p.locator('#appearance').click();
  await p.getByRole('menuitemradio',{name,exact:true}).click();
  await p.locator('#theme-menu').waitFor({state:'hidden'});
}

try {
  // ---------- desktop passenger journey ----------
  const ctx = await newCtx({ width: 1440, height: 900 });
  const page = await ctx.newPage();
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForSelector('#net-chip:text("Fiber testnet")', { timeout: 9000 });
  ok('header shows Fiber testnet when verified');
  await page.waitForSelector('button[data-action="claim"]:not([disabled])', { timeout: 9000 });
  ok('claim CTA above the fold at 1440', await page.locator('[data-action="claim"]').evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight));
  await page.screenshot({ path: '.data/live-preview-wide.png', fullPage: true });

  const before = gw.state.posts;
  await page.click('button[data-action="claim"]');
  await page.waitForSelector('text=Your pack is reserved.', { timeout: 9000 });
  ok('one click claims a held pack', gw.state.posts === before + 1);
  ok('held timer visible', await page.locator('[data-countdown]').count() === 1);
  await page.screenshot({ path: '.data/live-preview-held.png', fullPage: true }); // QR never shown yet

  // reload: session recovery
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('text=Your pack is reserved.', { timeout: 9000 });
  ok('reload recovers the held pass');

  const beforeTheme = gw.state.posts;
  const theme = page.getByRole('button',{name:/^Appearance:/});
  const shows = (p, name) => p.waitForSelector(`html[data-theme="${name}"]`,{timeout:4000});
  await shows(page,'dark');
  ok('new browser follows system',(await theme.getAttribute('aria-label'))==='Appearance: System');
  await theme.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('End');
  ok('menu End focuses dark without selecting',await page.locator('#theme-menu button:focus').getAttribute('value')==='dark' && await page.locator('[role=menuitemradio][aria-checked=true]').getAttribute('value')==='system');
  await page.keyboard.press('Escape');
  ok('escape returns focus to the closed trigger', await theme.evaluate(el=>document.activeElement===el && el.getAttribute('aria-expanded')==='false'));
  await page.emulateMedia({colorScheme:'light'});
  await shows(page,'light');
  await chooseTheme(page,'Light');
  await page.emulateMedia({colorScheme:'dark'});
  const themeTab = await ctx.newPage();
  await themeTab.goto(BASE + '?view=cafe',{waitUntil:'networkidle'});
  await shows(themeTab,'light');
  await themeTab.screenshot({path:'.data/light-cafe.png',fullPage:true});
  await page.reload({waitUntil:'networkidle'});
  await page.waitForSelector('text=Your pack is reserved.',{timeout:9000});
  await shows(page,'light');
  await chooseTheme(themeTab,'System');
  await shows(page,'dark');
  ok('theme persists, syncs and leaves the hold untouched',gw.state.posts===beforeTheme && (await theme.getAttribute('aria-label'))==='Appearance: System' && await page.locator('[data-countdown]').count()===1);
  await themeTab.close();

  // show QR only on deliberate action; harvest in memory for the cafe
  await page.click('button[data-action="show-qr"]');
  await page.waitForSelector('#qr-mount canvas', { timeout: 5000 });
  const qrPng = await page.locator('#qr-mount canvas').evaluate((c) => c.toDataURL('image/png'));
  const qrBuffer = Buffer.from(qrPng.split(',')[1], 'base64');
  const ownerShape = await page.evaluate(() => { const o = JSON.parse(sessionStorage.getItem('th-live-owner-v1') || 'null'); return o ? Object.keys(o).sort().join(',') : 'missing'; });
  ok('owner session keeps all four keys locally', ownerShape === 'cancelHash,hash,secret,token');
  await page.click('button[data-action="hide-qr"]');
  await page.waitForSelector('#qr-mount canvas', { state: 'detached', timeout: 4000 });
  ok('hide unmounts the QR');

  // ---------- cafe scans first (separate browser context) ----------
  const cafeCtx = await newCtx({ width: 1440, height: 900 });
  const cafePage = await cafeCtx.newPage();
  await cafePage.goto(BASE + '?view=cafe', { waitUntil: 'networkidle' });
  await cafePage.waitForSelector('.scan-box', { timeout: 8000 });
  await cafePage.waitForSelector('.cafe-active-note >> text=held', { timeout: 9000 });
  ok('cafe sees the active reservation without a secret');
  await cafePage.locator('#qr-file').setInputFiles({ name: 'pickup.png', mimeType: 'image/png', buffer: qrBuffer });
  // fixture answers 'settling' first — the scanner must follow read-only to paid
  await cafePage.waitForSelector('.scan-checking', { timeout: 6000 });
  ok('cafe shows checking, not a handover, while settling');
  await cafePage.waitForSelector('.scan-outcome', { timeout: 15000 });
  const firstOutcome = await cafePage.locator('.scan-outcome').innerText();
  ok('cafe scanner updates to paid after follow-up', firstOutcome.includes('Payment confirmed'));
  ok('ambiguous outcome warns to check handoff, not serve fresh', firstOutcome.includes('Check the handoff'));
  await cafePage.screenshot({ path: '.data/live-preview-cafe.png', fullPage: true });

  // passenger sees paid via polling (no clicks)
  await page.waitForSelector('text=Enjoy your pack!', { timeout: 12000 });
  ok('passenger paid receipt via polling');
  await page.waitForSelector('.balance-proof', { timeout: 4000 });
  const proofText = await page.locator('.balance-proof').innerText();
  ok('measured before → after balances shown', proofText.includes('4 → 3') && proofText.includes('0 → 1'));
  await page.screenshot({ path: '.data/live-preview-receipt.png', fullPage: true });

  // duplicate scan warns
  await cafePage.locator('#qr-file').setInputFiles({ name: 'pickup.png', mimeType: 'image/png', buffer: qrBuffer });
  await cafePage.waitForSelector('.scan-outcome.dup', { timeout: 9000 });
  ok('duplicate scan warns no second handover', (await cafePage.locator('.scan-outcome.dup').innerText()).includes('Already redeemed'));

  // owner cleared at terminal; secret nowhere
  await page.reload({ waitUntil: 'networkidle' });
  const sess = await page.evaluate(() => JSON.stringify({ owner: sessionStorage.getItem('th-live-owner-v1'), keys: Object.keys(sessionStorage) }));
  ok('owner secret cleared after terminal', !sess.includes('th-live-owner-v1') || JSON.parse(sess).owner === null);
  ok('no secret in session storage keys', !sess.includes('secret'));
  ok('no secret in URL', !page.url().includes('0x'));
  await cafeCtx.close();

  // ---------- second trip: one-screen release, dismiss then confirm ----------
  await page.click('button[data-action="new"]');
  await page.waitForSelector('button[data-action="claim"]:not([disabled])', { timeout: 9000 });
  await page.click('button[data-action="claim"]');
  await page.waitForSelector('button[data-action="release"]', { timeout: 9000 });
  const postsBefore = gw.state.posts;
  await page.click('button[data-action="release"]');
  await page.waitForSelector('#decision[open]');
  await page.waitForTimeout(300);
  await page.screenshot({path:'.data/live-decision.png'});
  await page.keyboard.press('Escape');
  await page.waitForTimeout(700);
  ok('dismissing release sends nothing', gw.state.posts === postsBefore);
  await page.click('button[data-action="release"]');
  await page.click('#decision [data-verdict=yes]');
  await page.waitForSelector('text=Enjoy your pack!', { timeout: 9000 });
  ok('confirmed release pays exactly once', gw.state.posts === postsBefore + 1);

  // ---------- third trip: cancellation ----------
  await page.click('button[data-action="new"]');
  await page.waitForSelector('button[data-action="claim"]:not([disabled])', { timeout: 9000 });
  await page.click('button[data-action="claim"]');
  await page.waitForSelector('button[data-action="cancel"]', { timeout: 9000 });
  await page.click('button[data-action="cancel"]');
  await page.click('#decision [data-verdict=yes]');
  await page.waitForSelector('text=Boarding came first.', { timeout: 9000 });
  ok('cancellation shows nothing-paid receipt', (await page.locator('#pass').innerText()).includes('Nothing was paid'));

  // ---------- proof view in a virgin context: read-only ----------
  const paidHash = await page.evaluate(() => sessionStorage.getItem('th-live-pass-v1'));
  const vctx = await newCtx({ width: 1440, height: 900 });
  const vp = await vctx.newPage();
  await vp.goto(`${BASE}?proof=${paidHash}`, { waitUntil: 'networkidle' });
  await vp.waitForSelector('.proof-card', { timeout: 9000 });
  ok('proof card renders in virgin context');
  ok('proof shows full hash', (await vp.locator('.ph-value').innerText()) === paidHash);
  ok('proof has no spending controls', await vp.locator('button[data-action="claim"]').count() === 0 && await vp.locator('button[data-action="release"]').count() === 0);
  await chooseTheme(vp,'Light');
  ok('light proof: no horizontal scroll', await noXScroll(vp));
  await vp.screenshot({ path: '.data/day-proof.png', fullPage: true });
  const checksBefore = gw.state.checkCalls;
  await vp.click('button[data-action="proof-recheck"]');
  await vp.waitForSelector('.proof-check', { timeout: 6000 });
  ok('recheck actually queries the endpoint', gw.state.checkCalls === checksBefore + 1);
  await vp.screenshot({ path: '.data/live-preview-proof.png', fullPage: true });
  await vctx.close();

  // ---------- busy / offline states ----------
  gw.state.busy = true;
  const bctx = await newCtx({ width: 1440, height: 900 });
  const bp = await bctx.newPage();
  await bp.goto(BASE, { waitUntil: 'networkidle' });
  await bp.waitForSelector('button[data-action="claim"][disabled]', { timeout: 9000 });
  ok('busy disables the CTA with a reason', (await bp.locator('#pass').innerText()).match(/budget|active|slot|hour/i) !== null);
  gw.state.busy = false;
  gw.state.offline = true;
  const octx = await newCtx({ width: 1440, height: 900 });
  const op = await octx.newPage();
  await op.goto(BASE, { waitUntil: 'networkidle' });
  await op.waitForSelector('#net-chip:text("Offline")', { timeout: 9000 });
  ok('offline shows honest status, CTA disabled', await op.locator('button[data-action="claim"][disabled]').count() === 1);
  gw.state.offline = false;
  await bctx.close();
  await octx.close();

  // ---------- mobile folds ----------
  const mctx = await newCtx({ width: 390, height: 844 });
  const mp = await mctx.newPage();
  await mp.goto(BASE, { waitUntil: 'networkidle' });
  await mp.waitForSelector('button[data-action="claim"]:not([disabled])', { timeout: 9000 });
  ok('claim CTA above the fold at 390x844', await mp.locator('[data-action="claim"]').evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight));
  ok('no horizontal scroll at 390', await noXScroll(mp));
  await mp.screenshot({ path: '.data/live-preview-phone.png', fullPage: true });
  await mctx.close();

  const sctx = await newCtx({ width: 320, height: 700 });
  const sp = await sctx.newPage();
  await sp.goto(BASE, { waitUntil: 'networkidle' });
  await sp.waitForSelector('button[data-action="claim"]', { timeout: 9000 });
  ok('no horizontal scroll at 320', await noXScroll(sp));
  await sctx.close();

  // ---------- lost-answer recovery: claim accepted, response aborted ----------
  const ctx2 = await newCtx({ width: 1440, height: 900 });
  const page2 = await ctx2.newPage();
  await page2.goto(BASE, { waitUntil: 'networkidle' });
  await page2.waitForSelector('button[data-action="claim"]:not([disabled])', { timeout: 9000 });
  gw.state.abortNextClaim = true;
  const postsAtAbort = gw.state.posts;
  await page2.click('button[data-action="claim"]');
  // the answer is lost but the hold exists — polling must recover it with NO new POST
  await page2.waitForSelector('text=Your pack is reserved.', { timeout: 12000 });
  ok('lost claim answer recovers to held via read-only polling');
  ok('recovery never re-posts', gw.state.posts === postsAtAbort + 1);
  await page2.reload({ waitUntil: 'networkidle' });
  await page2.waitForSelector('text=Your pack is reserved.', { timeout: 9000 });
  const ownerAfter = await page2.evaluate(() => JSON.parse(sessionStorage.getItem('th-live-owner-v1') || 'null'));
  ok('owner survives reload after ambiguity', !!ownerAfter && /^0x[0-9a-f]{64}$/.test(ownerAfter.hash));
  // and the same order can be cancelled cleanly
  await page2.click('button[data-action="cancel"]');
  await page2.click('#decision [data-verdict=yes]');
  await page2.waitForSelector('text=Boarding came first.', { timeout: 9000 });
  ok('recovered order cancels normally');
  await ctx2.close();

  // ---------- chip never stuck on proof/cafe ----------
  const cctx = await newCtx({ width: 1440, height: 900 });
  const cp = await cctx.newPage();
  await cp.goto(BASE + '?view=cafe', { waitUntil: 'networkidle' });
  await cp.waitForSelector('#net-chip:text("Fiber testnet")', { timeout: 9000 });
  ok('cafe chip reaches Fiber testnet');
  const someHash = [...gw.state ? [] : []];
  const anyPaid = await page.evaluate(() => sessionStorage.getItem('th-live-pass-v1'));
  await cp.goto(`${BASE}?proof=${anyPaid}`, { waitUntil: 'networkidle' });
  await cp.waitForSelector('#net-chip:text("Fiber testnet")', { timeout: 9000 });
  ok('proof chip reaches Fiber testnet');

  // ---------- recheck failure is visible, no stale success ----------
  gw.state.failCheck = true;
  await cp.click('button[data-action="proof-recheck"]');
  await cp.waitForSelector('#message:not([hidden])', { timeout: 6000 });
  const msgText = await cp.locator('#message').innerText();
  ok('recheck failure surfaces visibly', msgText.length > 3);
  ok('no stale success banner after failed recheck', await cp.locator('.proof-check').count() === 0);
  gw.state.failCheck = false;
  await cctx.close();

  // ---------- intermediate widths ----------
  for (const w of [768, 1120]) {
    const wctx = await newCtx({ width: w, height: 900 });
    const wp = await wctx.newPage();
    await wp.goto(BASE, { waitUntil: 'networkidle' });
    await wp.waitForSelector('button[data-action="claim"]', { timeout: 9000 });
    ok(`no horizontal scroll at ${w}`, await noXScroll(wp));
    await wctx.close();
  }

  // ---------- phone header links are real, visible text ----------
  const hctx = await newCtx({ width: 390, height: 844 });
  const hp = await hctx.newPage();
  await hp.goto(BASE, { waitUntil: 'networkidle' });
  await hp.waitForSelector('button[data-action="claim"]', { timeout: 9000 });
  await hp.click('[data-action=info]');
  await hp.screenshot({path:'.data/help-new.png'});
  await hp.keyboard.press('Escape');
  const slides = await hctx.newPage();
  const postCount = gw.state.posts;
  await slides.goto(BASE+'?slides=1');
  await slides.locator('.deck nav').waitFor();
  for (const width of [390,1440]) {
    await slides.setViewportSize({width,height:900});
    await slides.reload({waitUntil:'networkidle'});
    for(let n=1;n<=5;n++){
      ok(`slide ${n} at ${width}`,await noXScroll(slides) && await slides.locator('.deck nav span').innerText()===`${n} / 5`);
      await slides.screenshot({path:`.data/slides-${width}-${n}.png`,fullPage:true});
      if(n<5) await slides.keyboard.press('ArrowRight');
    }
    await slides.click('.deck nav button:first-child');
    ok('slide receipts link to public evidence',await slides.locator('.deck-pass a[href*="?proof="]').count()===2);
  }
  ok('presentation did not post',gw.state.posts===postCount);
  await slides.close();
  const linkMetrics = await hp.evaluate(() => [...document.querySelectorAll('.live-top .hiw-btn')].map((el) => {
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return { fontSize: parseFloat(cs.fontSize), width: r.width, text: el.textContent.trim() };
  }));
  ok('phone header links have nonzero size and width', linkMetrics.length >= 2 && linkMetrics.every((m) => m.fontSize > 8 && m.width > 10 && m.text.length > 0));
  await chooseTheme(hp,'Light');
  for (const w of [390, 320, 1440]) {
    await hp.setViewportSize({ width: w, height: 900 });
    if(w===1440) await hp.reload({waitUntil:'networkidle'});
    await hp.waitForTimeout(150);
    ok(`light mode: no horizontal scroll at ${w}`, await noXScroll(hp));
    ok(`light mode: switch visible at ${w}`, await hp.locator('.theme-switch').isVisible());
    await hp.screenshot({ path: `.data/day-${w}.png`, fullPage: true });
    await hp.locator('#appearance').click();
    await hp.waitForTimeout(220);
    await hp.screenshot({ path: `.data/menu-light-${w}.png` });
    const box = await hp.locator('#theme-menu').boundingBox();
    ok(`menu fits viewport at ${w}`, !!box && box.x >= 0 && box.y >= 0 && box.x + box.width <= w + 1 && box.y + box.height <= 900 + 1);
    await hp.mouse.click(3, 3);
    await hp.locator('#theme-menu').waitFor({ state: 'hidden', timeout: 3000 });
    ok(`menu closes on outside click at ${w}`, true);
  }
  await chooseTheme(hp,'Dark');
  await hp.locator('#appearance').click();
  await hp.waitForTimeout(220);
  await hp.screenshot({ path: '.data/menu-dark-1440.png' });
  await hp.mouse.click(3, 3);
  await hctx.close();

// ---------- concurrent-queue fixture: two active holds + terminal history ----------
  // separate browser context, GET board fixture only — no real network or writes
  const fctx = await newCtx({ width: 390, height: 844 });
  const mkRow = (hexChar, stage, extra = {}) => {
    const hash = '0x' + hexChar.repeat(64);
    const ts = new Date().toISOString();
    return {
      hash, ref: hash.slice(2, 10), stage, amount: '1',
      createdAt: ts, updatedAt: ts, expiresAt: new Date(Date.now() + 90000).toISOString(),
      invoiceStatus: stage === 'held' ? 'Received' : stage === 'paid' ? 'Paid' : 'Cancelled',
      paymentStatus: stage === 'held' ? 'Inflight' : stage === 'paid' ? 'Success' : 'Failed',
      fee: '0x0', expired: false, shared: true, before: null, deltas: null, ...extra,
    };
  };
  const heldA = mkRow('a', 'held');
  const heldB = mkRow('b', 'held');
  const paidRow = mkRow('c', 'paid');
  const cancelledRow = mkRow('d', 'cancelled');
  const fixtureBoard = {
    mode: 'fiber',
    ready: false,
    reason: 'all pickup slots are active',
    channel: {
      state: 'ready',
      txUrl: 'https://pudge.explorer.nervos.org/transaction/0x' + 'ab'.repeat(32),
      sponsorCkb: '4', cafeCkb: '1',
    },
    nodes: 'verified',
    checkedAt: new Date().toISOString(),
    activeUntil: heldA.expiresAt,
    recent: [],
    active: [heldA, heldB],
    history: [paidRow, cancelledRow],
  };
  // registered after the catch-all, so this board override wins (LIFO)
  await fctx.route('**/live/board', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fixtureBoard) }));
  const fp = await fctx.newPage();
  await fp.goto(BASE + '?view=cafe', { waitUntil: 'networkidle' });
  await fp.waitForSelector('#net-chip:text("Fiber testnet")', { timeout: 9000 });
  await fp.waitForSelector('#active-order a.cafe-active-note', { timeout: 9000 });
  ok('cafe queue lists both active reservations', await fp.locator('#active-order a.cafe-active-note').count() === 2);
  const activeHrefs = await fp.locator('#active-order a.cafe-active-note').evaluateAll((els) => els.map((el) => el.getAttribute('href') || ''));
  ok('active queue rows link to matching receipts', activeHrefs.some((h) => h.includes('?proof=' + heldA.hash)) && activeHrefs.some((h) => h.includes('?proof=' + heldB.hash)));
  await fp.waitForSelector('#activity .activity-row', { timeout: 9000 });
  ok('cafe history lists both terminal rows', await fp.locator('#activity .activity-row').count() === 2);
  const histHrefs = await fp.locator('#activity .activity-row').evaluateAll((els) => els.map((el) => el.getAttribute('href') || ''));
  ok('history rows link to matching proofs', histHrefs.some((h) => h.includes('?proof=' + paidRow.hash)) && histHrefs.some((h) => h.includes('?proof=' + cancelledRow.hash)));
  ok('queue fixture: no horizontal overflow at 390', await noXScroll(fp));
  ok('queue fixture: no QR anywhere', await fp.locator('canvas').count() === 0);
  ok('queue fixture: no secrets in session storage', await fp.evaluate(() => sessionStorage.length === 0));
  await fctx.close();

  // ---------- contract hygiene ----------
  ok('UI never sent wrong bodies or extra keys', gw.state.badShapes.length === 0);
  ok('no external requests', external.length === 0);
  ok('zero console errors', consoleErrors.length === 0);
  await ctx.close();
} finally {
  await browser.close().catch(() => {});
  server.httpServer.close();
}

if (external.length) console.error('external:', external.slice(0, 3).map((u) => new URL(u).host).join(','));
if (consoleErrors.length) console.error('console:', consoleErrors.slice(0, 3).join(' | ').slice(0, 400));
console.log(failures ? `LIVE SMOKE FAIL (${failures})` : 'LIVE SMOKE PASS');
process.exit(failures ? 1 : 0);
