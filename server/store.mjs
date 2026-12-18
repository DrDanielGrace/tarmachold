import Database from 'better-sqlite3';

export const STAGES = ['offer','approved','reserving','held','settling','cancelling','paid','cancelled','failed'];
export const ACTIVE = ['approved','reserving','held','settling','cancelling'];
export const TERMINAL = ['paid','cancelled','failed'];

export class Store {
  constructor(dbPath) {
    this.db = new Database(dbPath);
    this.db.pragma('journal_mode = WAL');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS trips (
        id TEXT PRIMARY KEY,
        mode TEXT NOT NULL,
        stage TEXT NOT NULL,
        merchant TEXT NOT NULL,
        amount TEXT NOT NULL,
        currency TEXT NOT NULL,
        hash TEXT UNIQUE,
        createdAt TEXT NOT NULL,
        approvedAt TEXT,
        expiresAt TEXT,
        updatedAt TEXT NOT NULL,
        invoice TEXT,
        payment TEXT,
        fee TEXT,
        deltas TEXT,
        error TEXT
      );
      CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE UNIQUE INDEX IF NOT EXISTS one_live ON trips(mode) WHERE mode='fiber' AND stage IN ('approved','reserving','held','settling','cancelling');
    `);
    this.stmtGet = this.db.prepare('SELECT * FROM trips WHERE id = ?');
    this.stmtInsert = this.db.prepare(`INSERT INTO trips (id,mode,stage,merchant,amount,currency,hash,createdAt,approvedAt,expiresAt,updatedAt,invoice,payment,fee,deltas,error)
      VALUES (@id,@mode,@stage,@merchant,@amount,@currency,@hash,@createdAt,@approvedAt,@expiresAt,@updatedAt,@invoice,@payment,@fee,@deltas,@error)`);
  }

  insert(trip) {
    this.stmtInsert.run({
      hash: null, approvedAt: null, expiresAt: null, invoice: null,
      payment: null, fee: null, deltas: null, error: null, ...trip,
    });
    return this.get(trip.id);
  }

  get(id) {
    const row = this.stmtGet.get(id);
    if (!row) return null;
    for (const k of ['invoice','payment','deltas','error']) {
      if (row[k]) { try { row[k] = JSON.parse(row[k]); } catch { /* keep raw */ } }
    }
    return row;
  }

  getByHash(hash) {
    const row = this.db.prepare('SELECT id FROM trips WHERE hash = ?').get(hash);
    return row ? this.get(row.id) : null;
  }

  // Atomic compare-and-set: only mutates when the row is in one of expectedStages.
  cas(id, expectedStages, fields) {
    const sets = [];
    const params = { id, updatedAt: new Date().toISOString() };
    for (const [k, v] of Object.entries(fields)) {
      sets.push(`${k} = @f_${k}`);
      params[`f_${k}`] = (v !== null && typeof v === 'object') ? JSON.stringify(v) : v;
    }
    const placeholders = expectedStages.map((s, i) => `@s${i}`).join(',');
    expectedStages.forEach((s, i) => { params[`s${i}`] = s; });
    const sql = `UPDATE trips SET ${sets.join(',')}, updatedAt = @updatedAt WHERE id = @id AND stage IN (${placeholders})`;
    return this.db.prepare(sql).run(params).changes === 1;
  }

  update(id, fields) {
    const current = this.stmtGet.get(id);
    if (current) {
      const same = Object.entries(fields).every(([k, v]) => {
        const enc = (v !== null && typeof v === 'object') ? JSON.stringify(v) : v;
        const cur = current[k];
        return String(enc ?? '') === String(cur ?? '') || enc === cur;
      });
      if (same) return this.get(id);
    }
    const sets = [];
    const params = { id, updatedAt: new Date().toISOString() };
    for (const [k, v] of Object.entries(fields)) {
      sets.push(`${k} = @f_${k}`);
      params[`f_${k}`] = (v !== null && typeof v === 'object') ? JSON.stringify(v) : v;
    }
    this.db.prepare(`UPDATE trips SET ${sets.join(',')}, updatedAt = @updatedAt WHERE id = @id`).run(params);
    return this.get(id);
  }

  activeTrips() {
    return this.db.prepare(`SELECT id FROM trips WHERE stage IN (${ACTIVE.map(s => `'${s}'`).join(',')})`).all().map(r => this.get(r.id));
  }

  recent(mode) {
    return this.db.prepare("SELECT id FROM trips WHERE mode=? AND hash IS NOT NULL AND stage NOT IN ('offer','approved') ORDER BY updatedAt DESC,id DESC LIMIT 8").all(mode).map(({ id }) => this.get(id));
  }

  kvGet(key) {
    const row = this.db.prepare('SELECT value FROM kv WHERE key = ?').get(key);
    return row ? JSON.parse(row.value) : null;
  }

  kvSet(key, value) {
    this.db.prepare('INSERT INTO kv (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, JSON.stringify(value));
  }

  close() { this.db.close(); }
}
