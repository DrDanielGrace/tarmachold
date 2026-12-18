import { TripService, HttpError } from '../server/service.mjs';
import { SimFiber } from '../server/fiber.mjs';
const key = 'tarmachold:walkthrough:v1';
const terminal = ['paid','cancelled','failed'];
class BrowserStore {
  constructor(data) { this.data = data; }
  get(id) { return this.data.trips.find(t => t.id === id) ?? null; }
  getByHash(hash) { return this.data.trips.find(t => t.hash === hash); }
  insert(trip) { this.data.trips.unshift(trip); return trip; }
  cas(id, stages, fields) {
    if (!stages.includes(this.get(id)?.stage)) return false;
    this.update(id, fields); return true;
  }
  update(id, fields) {
    const previous = this.get(id);
    if (Object.keys(fields).every(k => JSON.stringify(fields[k]) === JSON.stringify(previous[k]))) return previous;
    const next = { ...previous, ...fields, updatedAt: new Date().toISOString() };
    this.data.trips[this.data.trips.indexOf(previous)] = next;
    return next;
  }
  activeTrips() { return this.data.trips.filter(t => t.stage !== 'offer' && !terminal.includes(t.stage)); }
  kvGet(k) { return this.data[k]; }
  kvSet(k, v) { this.data[k] = v; }
  recent() {
    return this.data.trips.filter(t => t.hash).sort((a,b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0,8).map(t => ({ref:t.id.slice(0,8),stage:t.stage,merchant:t.merchant,updatedAt:t.updatedAt,hash:t.hash,invoiceStatus:t.payment?.observedInvoiceStatus,paymentStatus:t.payment?.observedPaymentStatus,fee:t.fee}));
  }
  save() {
    const { trips, sim } = this.data;
    this.data.trips = trips.filter((t,i) => i < 80 || (t.stage !== 'offer' && !terminal.includes(t.stage)));
    if (sim) for (const h of Object.keys(sim.invoices)) if (!this.getByHash(h)) { delete sim.invoices[h]; delete sim.payments[h]; }
    const next = JSON.stringify(this.data);
    if (localStorage.getItem(key) !== next) localStorage.setItem(key, next);
  }
}
// A single lock covers the complete read/modify/write across all role tabs.
export async function walkthrough(path, opts = {}) {
  if (path === 'network') return Response.json({mode:'sim', actionsEnabled:true, browserOnly:true});
  if (!navigator.locks) throw new Error('Use a current browser with support for Web Locks.');
  return navigator.locks.request(key, async () => {
    const store = new BrowserStore(JSON.parse(localStorage.getItem(key) || '{"trips":[]}'));
    const service = new TripService(store, new SimFiber(store));
    await service.reconcileDeadlines();
    try {
      if (path === 'recent') return Response.json({mode:'sim',rows:store.recent()});
      const [,id,action] = path.split('/');
      const body = JSON.parse(opts.body || '{}');
      let trip;
      if (path === 'trips' && opts.method === 'POST') trip = service.createTrip();
      else if (!action) trip = service.get(id);
      else if (action === 'approve') trip = await service.approve(id);
      else if (action === 'reserve') trip = await service.reserve(id,body.hash);
      else if (action === 'settle') trip = await service.settle(id,body.secret);
      else if (action === 'cancel') trip = await service.cancel(id);
      else throw new HttpError(404,'Unknown demo action');
      return Response.json({trip});
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      return Response.json({error:e.message},{status:e.status});
    } finally { store.save(); }
  });
}
