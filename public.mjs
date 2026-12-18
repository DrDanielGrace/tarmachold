// Public live-testnet gateway entry point. Loopback-only; a reverse proxy (Caddy)
// preserves /tarmachold/live/ and forces Host + x-th-client. Environment-only
// configuration; refuses to start on anything unexpected. No real values in this
// repository — the operator supplies keys, channel id, RPC URLs and origin.

import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { Store } from './server/store.mjs';
import { FiberRpc, RpcError, OFFER_AMOUNT_DEC } from './server/fiber.mjs';
import { HASH_RE } from './server/service.mjs';
import { createPublicServer, MAX_ACTIVE } from './server/public.mjs';

function die(msg) {
  console.error(`public gateway misconfigured: ${msg}`);
  process.exit(1);
}

const PUBKEY_RE = /^0[23][0-9a-f]{64}$/; // compressed, lowercase, no 0x prefix

const sponsorKey = process.env.TH_SPONSOR_KEY;
const cafeKey = process.env.TH_CAFE_KEY;
if (!PUBKEY_RE.test(sponsorKey || '')) die('TH_SPONSOR_KEY must be a lowercase compressed pubkey');
if (!PUBKEY_RE.test(cafeKey || '')) die('TH_CAFE_KEY must be a lowercase compressed pubkey');
if (sponsorKey === cafeKey) die('TH_SPONSOR_KEY and TH_CAFE_KEY must be distinct');

const channelId = process.env.TH_CHANNEL_ID;
if (!HASH_RE.test(channelId || '')) die('TH_CHANNEL_ID must be 0x-prefixed 32-byte hex');

const dataDir = process.env.TH_DATA_DIR;
if (!dataDir) die('TH_DATA_DIR is required');

const origin = process.env.TH_PUBLIC_ORIGIN;
if (typeof origin !== 'string' || !/^https:\/\/[^/]+$/.test(origin)) die('TH_PUBLIC_ORIGIN must be an https origin without path');

const rawEnabled = process.env.TH_ENABLE_TESTNET;
if (rawEnabled !== 'yes' && rawEnabled !== 'no') die("TH_ENABLE_TESTNET must be exactly 'yes' or 'no'");
const enabled = rawEnabled === 'yes';

const port = Number(process.env.TH_PORT || 4182);
if (!Number.isInteger(port) || port < 1 || port > 65535) die('TH_PORT must be a valid port');

// Gateway pins both node identities and the single channel id. Any drift —
// wrong nodes, missing channel, extra native channels — fails closed.
class PinnedFiber extends FiberRpc {
  async verifyNodes() {
    const pair = await super.verifyNodes();
    if (pair.sponsor !== process.env.TH_SPONSOR_KEY || pair.cafe !== process.env.TH_CAFE_KEY) throw new Error('Unrecognized testnet nodes');
    return pair;
  }

  async listChannels(opts) {
    const result = await super.listChannels(opts);
    const native = result.channels.filter(c => !c.funding_udt_type_script);
    if (native.length !== 1 || native[0].channel_id !== process.env.TH_CHANNEL_ID) throw new Error('Unexpected channel');
    if (!['local_balance', 'offered_tlc_balance', 'received_tlc_balance'].every(k => /^0x[0-9a-fA-F]+$/.test(native[0][k]))) throw new Error('Unexpected channel');
    return result;
  }

  // Last gate before any value moves: both sides must show exactly the pinned
  // direct private channel, ready and enabled. Symmetric forward holds already
  // in flight are fine up to the public slot cap — they are this demo's own
  // concurrent reservations, always whole multiples of the fixed offer. Any
  // reverse pending value, partial amounts or doubt is definitive — nothing
  // was sent yet.
  async sendPayment(opts) {
    let busy = true;
    try {
      const [s, c] = await Promise.all([
        this.listChannels({ which: 'sponsor', otherPubkey: process.env.TH_CAFE_KEY }),
        this.listChannels({ which: 'cafe', otherPubkey: process.env.TH_SPONSOR_KEY }),
      ]);
      const pick = (res, peer) => {
        const chans = (res?.channels || []).filter(x => !x.funding_udt_type_script && x.pubkey === peer);
        return chans.length === 1 ? chans[0] : null;
      };
      const sponsor = pick(s, process.env.TH_CAFE_KEY);
      const cafe = pick(c, process.env.TH_SPONSOR_KEY);
      busy = !(sponsor && cafe
        && sponsor.channel_id === cafe.channel_id
        && [sponsor, cafe].every(x => x.state?.state_name === 'ChannelReady' && x.enabled === true && x.is_public === false)
        && BigInt(sponsor.offered_tlc_balance) === BigInt(cafe.received_tlc_balance)
        && BigInt(sponsor.offered_tlc_balance) % OFFER_AMOUNT_DEC === 0n
        && BigInt(sponsor.offered_tlc_balance) < BigInt(MAX_ACTIVE) * OFFER_AMOUNT_DEC
        && BigInt(sponsor.received_tlc_balance) === 0n && BigInt(cafe.offered_tlc_balance) === 0n
        && BigInt(sponsor.local_balance) >= 200000000n);
    } catch {
      busy = true;
    }
    if (busy) throw new RpcError('channel busy', { category: 'channel', ambiguous: false });
    return super.sendPayment(opts);
  }
}

let fiber;
try {
  fiber = new PinnedFiber({ sponsorRpc: process.env.TH_SPONSOR_RPC, cafeRpc: process.env.TH_CAFE_RPC });
} catch (err) {
  die(err.message);
}

mkdirSync(dataDir, { recursive: true, mode: 0o700 });
const store = new Store(path.join(dataDir, 'public.sqlite'));
const server = createPublicServer({ store, fiber, origin, enabled });

server.listen(port, '127.0.0.1', () => {
  console.log(`tarmachold public gateway on 127.0.0.1:${port} (${enabled ? 'enabled' : 'locked read-only'})`);
});
