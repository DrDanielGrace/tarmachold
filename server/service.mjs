import { RpcError, OFFER_AMOUNT } from './fiber.mjs';

export const HASH_RE = /^0x[0-9a-f]{64}$/;
// WebCrypto only — runs identically on Node 20+ and in the browser walkthrough.
export async function sha256Hex(secretHex) {
  const bytes = Uint8Array.from(secretHex.slice(2).match(/../g), pair => parseInt(pair, 16));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return '0x' + Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const APPROVAL_MS = 10 * 60 * 1000;
const HOLD_MS = 5 * 60 * 1000;

// TripService drives the order state machine. All mutating transitions use an
// atomic compare-and-set in SQLite BEFORE any external await, so concurrent or
// duplicate actions can never double-issue a payment. Ambiguous network outcomes
// leave the order in a checking state that reconciliation resolves — never retried.
export class TripService {
  constructor(store, fiber, { mode = 'sim', now = () => Date.now(), approvalMs = APPROVAL_MS, holdMs = HOLD_MS, sharedChannel = false } = {}) {
    if (!['sim', 'fiber'].includes(mode)) throw new Error(`unknown mode: ${mode}`);
    this.store = store;
    this.fiber = fiber;
    this.mode = mode;
    this.sharedChannel = mode === 'fiber' && sharedChannel;
    this.now = now;
    this.approvalMs = approvalMs;
    this.holdMs = holdMs;
    this.inflight = new Map(); // per-id coalesced reconciliation
  }

  createTrip() {
    const ts = new Date(this.now()).toISOString();
    return this.store.insert({
      id: crypto.randomUUID(),
      // public rows have a dedicated SQLite namespace, capped by atomic public
      // admission; the private Store one_live partial unique index is unchanged
      mode: this.sharedChannel ? 'fiber-public' : this.mode,
      stage: 'offer',
      merchant: 'Gatehouse Cafe',
      amount: OFFER_AMOUNT, // fixed server-side offer; client values never accepted
      currency: 'Fibt',
      createdAt: ts,
      updatedAt: ts,
    });
  }

  get(id) {
    const trip = this.store.get(id);
    if (!trip) throw new HttpError(404, 'order not found');
    return trip;
  }

  async approve(id) {
    const trip = this.get(id);
    if (trip.stage === 'approved') return trip; // idempotent duplicate approval
    if (trip.stage !== 'offer') throw new HttpError(409, `cannot approve while ${trip.stage}`);
    let ok;
    try {
      ok = this.store.cas(id, ['offer'], {
        stage: 'approved',
        approvedAt: new Date(this.now()).toISOString(),
        expiresAt: new Date(this.now() + this.approvalMs).toISOString(),
      });
    } catch (err) {
      if (/UNIQUE/.test(String(err))) throw new HttpError(409, 'another live order is already active');
      throw err;
    }
    if (!ok) throw new HttpError(409, 'approval conflicted with another action');
    return this.get(id);
  }

  async reserve(id, hash) {
    if (!HASH_RE.test(hash || '')) throw new HttpError(400, 'hash must be 32 bytes hex');
    const trip = this.get(id);
    // duplicate reservation with the same hash is idempotent
    if (trip.hash === hash && ['reserving', 'held', 'settling', 'paid'].includes(trip.stage)) return trip;
    if (trip.hash && trip.hash !== hash) throw new HttpError(409, 'order already bound to a different hash');
    const bound = this.store.getByHash(hash);
    if (bound && bound.id !== id) throw new HttpError(409, 'hash already claimed by another order');
    if (trip.stage !== 'approved') throw new HttpError(409, `cannot reserve while ${trip.stage}`);
    if (trip.expiresAt && this.now() > Date.parse(trip.expiresAt)) {
      await this.cancel(id).catch(() => {});
      throw new HttpError(409, 'approval window expired');
    }
    // atomic claim BEFORE any network await — concurrent reserves cannot both pass
    if (!this.store.cas(id, ['approved'], { stage: 'reserving', hash })) {
      throw new HttpError(409, 'reservation conflicted with another action');
    }
    await this.#sendHeld(id);
    return this.get(id);
  }

  // Issue invoice + payment. Persisted intent is 'reserving' before sending; a lost
  // response never re-sends — reconciliation decides the outcome.
  async #sendHeld(id) {
    const trip = this.get(id);
    try {
      await this.#ensureNodes(trip);
    } catch (err) {
      this.store.cas(id, ['reserving'], { stage: 'failed', error: { category: err.category || 'config', at: 'node-check' } });
      return;
    }
    let invoiceAddress;
    try {
      const inv = await this.fiber.newInvoice({ hash: trip.hash });
      invoiceAddress = inv.invoice_address;
      this.store.update(id, { invoice: { address: invoiceAddress, mock: this.mode === 'sim' } });
      await this.fiber.parseInvoice({ invoice: invoiceAddress, hash: trip.hash });
    } catch (err) {
      const cat = err.category || 'invoice';
      if (err.ambiguous) {
        this.store.cas(id, ['reserving'], { error: { category: cat, at: 'invoice' } });
      } else {
        this.store.cas(id, ['reserving'], { stage: 'failed', error: { category: cat, at: 'invoice' } });
      }
      return;
    }
    // capture channel balances + node pair before sending (live mode only; never fabricated)
    const before = await this.#channelSnapshot();
    if (this.mode === 'fiber' && !before) {
      this.store.cas(id, ['reserving'], { stage: 'failed', error: { category: 'no-direct-channel', at: 'before-send' } });
      return;
    }
    if (before) {
      const existing = this.get(id).payment || {};
      this.store.update(id, { payment: { ...existing, balancesBefore: before, pubkeys: this.fiber.pubkeys } });
    }
    // re-verify state after awaits: only send if still reserving, deadline valid, no cancel intervened
    const fresh = this.get(id);
    if (fresh.stage !== 'reserving') return; // cancellation or failure intervened — never send
    if (fresh.expiresAt && this.now() > Date.parse(fresh.expiresAt)) {
      await this.cancel(id, { cause: 'expired' }).catch(() => {});
      return;
    }
    // persist sentAt + the hold deadline just before send; never extended afterwards
    const sentAt = this.now();
    const holdDeadline = new Date(sentAt + this.holdMs).toISOString();
    this.store.update(id, {
      payment: { ...(this.get(id).payment || {}), sentAt: new Date(sentAt).toISOString() },
      expiresAt: holdDeadline,
    });
    try {
      await this.fiber.sendPayment({ invoice: invoiceAddress, hash: trip.hash });
    } catch (err) {
      if (err.ambiguous) {
        // lost response: stay in reserving; reconciliation will resolve. Never re-send.
        this.store.cas(id, ['reserving'], { error: { category: err.category || 'network', at: 'send' } });
      } else {
        this.store.cas(id, ['reserving'], { stage: 'failed', error: { category: err.category || 'rpc', at: 'send' } });
      }
      return;
    }
    // send acknowledged — still not finality. Confirm through reconciliation shape.
    await this.reconcile(id);
  }

  async settle(id, secret) {
    if (!HASH_RE.test(secret || '')) throw new HttpError(400, 'secret must be 32 bytes hex');
    const digest = await sha256Hex(secret); // before the trip read: no await between read and CAS
    const trip = this.get(id);
    // validate the secret BEFORE any paid/duplicate return path
    if (!trip.hash || digest !== trip.hash) throw new HttpError(409, 'pickup secret does not match this order');
    if (trip.stage === 'paid') return trip; // duplicate scan never pays twice — already terminal
    if (trip.stage === 'settling') return trip; // one network call in flight — never a second
    if (trip.stage === 'reserving') throw new HttpError(409, 'payment is still being reserved — checking');
    if (trip.stage !== 'held') throw new HttpError(409, `cannot settle while ${trip.stage}`);
    // a scan after the hold deadline is too late even between timer polls
    if (trip.expiresAt && this.now() > Date.parse(trip.expiresAt)) {
      await this.cancel(id, { cause: 'expired' }).catch(() => {});
      throw new HttpError(409, 'pickup window expired before the scan');
    }
    if (this.mode === 'fiber' && trip.payment?.sentAt) {
      try { await this.#ensureNodes(trip); } catch { throw new HttpError(503, 'Unable to verify the original testnet nodes.'); }
      // deadline may have lapsed during verification — recheck before mutating
      const fresh2 = this.get(id);
      if (fresh2.expiresAt && this.now() > Date.parse(fresh2.expiresAt)) {
        await this.cancel(id, { cause: 'expired' }).catch(() => {});
        throw new HttpError(409, 'pickup window expired before the scan');
      }
    }
    if (!this.store.cas(id, ['held'], { stage: 'settling' })) {
      throw new HttpError(409, 'settlement conflicted with another action');
    }
    try {
      await this.fiber.settleInvoice({ hash: trip.hash, secret });
    } catch (err) {
      const now1 = this.get(id);
      if (now1.stage !== 'settling') return now1; // cancellation intervened — do not overwrite
      if (err.ambiguous) {
        this.store.update(id, { error: { category: err.category || 'network', at: 'settle' } });
      } else {
        // definitive node rejection (e.g. wrong state): return to held so it can be retried or cancelled
        this.store.cas(id, ['settling'], { stage: 'held', error: { category: err.category || 'rpc', at: 'settle' } });
      }
      return this.get(id);
    }
    await this.reconcile(id);
    return this.get(id);
  }

  async cancel(id, { cause = 'cancelled' } = {}) {
    const trip = this.get(id);
    if (trip.stage === 'cancelled') return trip; // idempotent
    if (['paid', 'failed'].includes(trip.stage)) throw new HttpError(409, `cannot cancel a ${trip.stage} order`);
    if (trip.stage === 'offer' || trip.stage === 'approved') {
      // nothing on the network yet — local cancel only
      if (!this.store.cas(id, ['offer', 'approved'], { stage: 'cancelled', error: { category: cause } })) {
        throw new HttpError(409, 'cancellation conflicted with another action');
      }
      return this.get(id);
    }
    if (trip.stage === 'cancelling') return trip; // never issue a duplicate cancel
    if (!['reserving', 'held'].includes(trip.stage)) {
      throw new HttpError(409, `cannot cancel while ${trip.stage}`);
    }
    // reserving but never sent: no payment was submitted — terminate locally without network
    if (trip.stage === 'reserving' && !trip.payment?.sentAt
        && this.store.cas(id, ['reserving'], { stage: 'cancelled', error: { category: cause } })) {
      return this.get(id);
    }
    if (this.mode === 'fiber' && trip.payment?.sentAt) {
      try { await this.#ensureNodes(trip); } catch { throw new HttpError(503, 'Unable to verify the original testnet nodes.'); }
    }
    if (!this.store.cas(id, ['reserving', 'held'], { stage: 'cancelling', error: { category: cause } })) {
      throw new HttpError(409, 'cancellation conflicted with another action');
    }
    // network cancellation whenever a payment hash is bound; ack is never finality
    if (trip.hash) {
      try {
        await this.fiber.cancelInvoice({ hash: trip.hash });
      } catch (err) {
        if (err.ambiguous) {
          this.store.update(id, { error: { category: err.category || 'network', at: 'cancel' } });
        }
        // definitive rejection — invoice may already be paid or never existed; reconcile decides
      }
    }
    await this.reconcile(id);
    return this.get(id);
  }

  // Verify node identity before trusting observations or dispatching payments in
  // fiber mode; compare against any persisted pair bound to this order.
  async #ensureNodes(trip) {
    if (this.mode !== 'fiber') return;
    await this.fiber.verifyNodes();
    const persisted = trip?.payment?.pubkeys;
    if (persisted && (persisted.sponsor !== this.fiber.pubkeys.sponsor || persisted.cafe !== this.fiber.pubkeys.cafe)) {
      throw new RpcError('node pair changed since this order was issued', { category: 'config', ambiguous: false });
    }
  }

  // Reconcile one order from independent observations on both nodes, coalesced per id.
  async reconcile(id) {
    if (id) {
      if (this.inflight.has(id)) return this.inflight.get(id);
      const p = this.#reconcileOne(id).finally(() => this.inflight.delete(id));
      this.inflight.set(id, p);
      return p;
    }
    for (const trip of this.store.activeTrips()) {
      try { await this.reconcile(trip.id); } catch { /* keep for next pass */ }
    }
  }

  #overlaps(id) {
    return this.sharedChannel && this.store.kvGet('overlap:' + id) === true;
  }

  async #reconcileOne(id) {
    const trip = this.get(id);
    if (!trip.hash || ['paid', 'cancelled', 'failed'].includes(trip.stage) || !trip.payment?.sentAt) return;
    try {
      await this.#ensureNodes(trip);
    } catch {
      this.store.cas(id, ['held'], { stage: 'reserving', error: { category: 'node-check' } });
      return;
    }
    const [i, p] = await Promise.all([
      this.fiber.getInvoice({ hash: trip.hash }).catch(() => null),
      this.fiber.getPayment({ hash: trip.hash }).catch(() => null),
    ]);
    // never use node evidence whose hash does not match this order
    const invStatus = i?.invoice?.data?.payment_hash === trip.hash ? i.status : null;
    const payStatus = p?.payment_hash === trip.hash ? p.status : null;
    const failedError = payStatus ? p?.failed_error : null;
    const fee = payStatus ? p?.fee : null;

    const confirmedHold = invStatus === 'Received' && payStatus === 'Inflight';
    const confirmedPaid = invStatus === 'Paid' && payStatus === 'Success';
    const evidence = {
      ...(trip.payment || {}),
      observedInvoiceStatus: invStatus,
      observedPaymentStatus: payStatus,
    };

    if (confirmedPaid) {
      const deltas = await this.#deltas(trip);
      // overlapping holds share one channel — aggregate movement can belong to
      // another order, so never attribute balances to this receipt
      this.store.cas(id, ['reserving', 'held', 'settling', 'cancelling'], {
        stage: 'paid', fee: fee || trip.fee, deltas: this.#overlaps(id) ? null : deltas, error: null, payment: evidence,
      });
      return;
    }
    if (invStatus === 'Cancelled' && payStatus === 'Failed' && /cancel/i.test(failedError || '')) {
      // final only with cancellation-reason proof; live mode also requires restored balances
      const deltas = await this.#deltas(trip);
      const restored = deltas && ['sponsor_local', 'sponsor_offered', 'cafe_local', 'cafe_offered'].every(k => deltas[k] === '0');
      const shared = this.#overlaps(id);
      // isolated cancellations still require exactly restored balances; with
      // overlapping holds aggregate balances may legitimately move, so a valid
      // fresh snapshot of the pinned channel is sufficient evidence — and the
      // receipt must never show channel-wide before/after for this order
      if (this.mode === 'sim' || restored || (shared && deltas)) {
        this.store.cas(id, ['reserving', 'held', 'settling', 'cancelling'], {
          stage: 'cancelled', deltas: shared ? null : deltas, payment: evidence, error: { category: trip.error?.category === 'expired' ? 'expired' : 'cancelled' },
        });
        return;
      }
    }
    if (confirmedHold && trip.stage === 'reserving') {
      // deadline was persisted at send time — never extended here or on restart
      this.store.cas(id, ['reserving'], { stage: 'held', error: null, payment: evidence });
      return;
    }
    // definitive paired failure evidence before any hold → failed
    if (!confirmedHold && !confirmedPaid && payStatus === 'Failed' && !/cancel/i.test(failedError || '')
        && invStatus !== 'Received' && invStatus !== 'Paid' && invStatus !== null
        && ['reserving', 'held'].includes(trip.stage)) {
      this.store.cas(id, ['reserving', 'held'], { stage: 'failed', payment: evidence, error: { category: 'payment-failed' } });
      return;
    }
    // missing or mismatched evidence: checking — even a held order drops back to
    // reserving (keeping its original deadline); settling/cancelling never regress.
    if (!confirmedHold && !confirmedPaid && trip.stage === 'held') {
      this.store.cas(id, ['held'], { stage: 'reserving', payment: evidence, error: { category: 'checking' } });
      return;
    }
    // record latest observations without changing stage
    if (invStatus !== null || payStatus !== null) {
      this.store.update(id, { payment: evidence });
    }
  }

  // Read the single shared native (non-UDT) direct channel balance on both nodes.
  // Returns null in sim mode or when anything is unexpected — deltas are never invented.
  async #channelSnapshot() {
    if (this.mode !== 'fiber' || !this.fiber.pubkeys) return null;
    try {
      const pick = (res, peerPubkey) => {
        // only the single shared private direct channel, ready and enabled on this node
        const chans = (res?.channels || []).filter(c => !c.funding_udt_type_script && c.pubkey === peerPubkey);
        if (chans.length !== 1) return null;
        const c = chans[0];
        if (!c.channel_id || typeof c.channel_id !== 'string') return null;
        if (c.state?.state_name !== 'ChannelReady' || !c.enabled || c.is_public !== false) return null;
        if (!/^0x[0-9a-fA-F]{72}$/.test(c.channel_outpoint || '')) return null;
        if (!/^0x[0-9a-fA-F]+$/.test(c.local_balance || '') || !/^0x[0-9a-fA-F]+$/.test(c.offered_tlc_balance || '')) return null;
        return { channel_id: c.channel_id, local: c.local_balance, offered: c.offered_tlc_balance, outpoint: c.channel_outpoint };
      };
      const sponsor = pick(await this.fiber.listChannels({ which: 'sponsor', otherPubkey: this.fiber.pubkeys.cafe }), this.fiber.pubkeys.cafe);
      const cafe = pick(await this.fiber.listChannels({ which: 'cafe', otherPubkey: this.fiber.pubkeys.sponsor }), this.fiber.pubkeys.sponsor);
      if (!sponsor || !cafe || sponsor.channel_id !== cafe.channel_id) return null;
      if (sponsor.outpoint !== cafe.outpoint) return null; // both must witness the same funding outpoint
      return { channel_id: sponsor.channel_id, sponsor, cafe };
    } catch { return null; }
  }

  async #deltas(trip) {
    const before = trip.payment?.balancesBefore;
    if (!before) return null;
    const after = await this.#channelSnapshot();
    if (!after || after.channel_id !== before.channel_id) return null;
    const dec = (a, b) => (BigInt(a) - BigInt(b)).toString(10);
    return {
      mock: false,
      sponsor_local: dec(after.sponsor.local, before.sponsor.local),
      sponsor_offered: dec(after.sponsor.offered, before.sponsor.offered),
      cafe_local: dec(after.cafe.local, before.cafe.local),
      cafe_offered: dec(after.cafe.offered, before.cafe.offered),
    };
  }

  // Deadline enforcement + polling of active rows. Runs at startup, on a timer,
  // and per-trip on demand.
  async reconcileDeadlines() {
    for (const trip of this.store.activeTrips()) {
      try {
        const expired = trip.expiresAt && this.now() > Date.parse(trip.expiresAt);
        if (expired && ['approved', 'reserving', 'held'].includes(trip.stage)) {
          await this.cancel(trip.id, { cause: 'expired' }).catch(() => {});
          continue;
        }
        if (['reserving', 'held', 'settling', 'cancelling'].includes(trip.stage) && trip.hash) {
          await this.reconcile(trip.id);
        }
      } catch { /* keep for next pass */ }
    }
  }
}
