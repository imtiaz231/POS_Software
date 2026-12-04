import { rawApi, ApiError } from '../http';
import { getDb, getMeta, setMeta, type Op } from './db';

/* ---------- state shown in the app header ---------- */
export interface SyncState { online: boolean; pending: number; failed: number; syncing: boolean }
let syncing = false;
export const emit = () => { try { window.dispatchEvent(new Event('sync:state')); } catch { /* not in a browser */ } };
export async function getState(): Promise<SyncState> {
  const db = getDb();
  const online = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
  if (!db) return { online, pending: 0, failed: 0, syncing: false };
  return {
    online, syncing,
    pending: await db.outbox.where('status').equals('pending').count(),
    failed: await db.outbox.where('status').equals('failed').count(),
  };
}
export async function hasOutbox() { const db = getDb(); return !!db && (await db.outbox.count()) > 0; }
export async function hasPulled() { const db = getDb(); return !!db && !!(await getMeta(db, 'lastPull')); }
export const listOps = async (): Promise<Op[]> => { const db = getDb(); return db ? db.outbox.orderBy('seq').toArray() : []; };

/* ---------- pull: refresh the phone's copy from the server ---------- */
let pulling: Promise<boolean> | null = null;
export function pull(): Promise<boolean> {
  if (pulling) return pulling;
  pulling = doPull().catch(() => false).finally(() => { pulling = null; emit(); });
  return pulling;
}
async function doPull(): Promise<boolean> {
  const db = getDb(); if (!db) return false;
  if (await db.outbox.where('status').equals('pending').count()) return false;       // unsent changes would be overwritten
  let cur = (await getMeta<{ p: number; s: number; l: number }>(db, 'cursor')) || { p: 0, s: 0, l: 0 };
  const lastFull = (await getMeta<number>(db, 'lastFull')) || 0;
  const updatedAfter = (await getMeta<number>(db, 'serverTime')) || 0;     // rows edited on other devices since then are re-sent
  let reset = false;
  if (Date.now() - lastFull > 24 * 3600 * 1000) { cur = { p: 0, s: 0, l: 0 }; reset = true; }   // once a day re-download everything (also fixes deletions)
  let serverTime = 0;
  for (let page = 0; page < 200; page++) {
    let res: any;
    try { res = await rawApi(`/sync/pull?purchases_after=${cur.p}&sales_after=${cur.s}&ledger_after=${cur.l}&updated_after=${page === 0 && !reset ? updatedAfter : 0}`, { timeout: 30000 }); }
    catch (e) { if (e instanceof ApiError) return false; throw e; }
    const applied = await db.transaction('rw', [db.dealers, db.customers, db.purchases, db.sales, db.ledger, db.outbox, db.blobs, db.meta], async () => {
      if (await db.outbox.where('status').equals('pending').count()) return false;    // a change was made while downloading
      if (page === 0) {
        const keep = new Set<number>();                                               // rows of changes that failed to sync stay visible
        for (const o of await db.outbox.toArray()) Object.values(o.localIds).forEach((i) => keep.add(i));
        for (const t of [db.purchases, db.sales, db.ledger, db.dealers, db.customers]) {
          const old = await t.filter((r: any) => r.id < 0 && !keep.has(r.id)).primaryKeys();
          await t.bulkDelete(old);
        }
        await db.blobs.filter((b) => b.id < 0 && !keep.has(b.id)).delete();
        if (reset) { await db.purchases.clear(); await db.sales.clear(); await db.ledger.clear(); }
        const failedDealers = await db.dealers.filter((r: any) => r.id < 0).toArray();
        const failedCust = await db.customers.filter((r: any) => r.id < 0).toArray();
        await db.dealers.clear(); await db.customers.clear();
        await db.dealers.bulkPut([...res.dealers, ...failedDealers]); await db.customers.bulkPut([...res.customers, ...failedCust]);
      } else {
        await db.dealers.bulkPut(res.dealers); await db.customers.bulkPut(res.customers);
      }
      await db.purchases.bulkPut(res.purchases); await db.sales.bulkPut(res.sales); await db.ledger.bulkPut(res.ledger);
      for (const id of res.voided_sales) await db.sales.update(id, { voided: 1 });
      for (const v of res.voided_ledger) await db.ledger.update(v.id, { voided: 1, void_reason: v.void_reason });
      const mx = (rows: any[], from: number) => rows.reduce((m, r) => Math.max(m, r.id), from);
      cur = { p: mx(res.purchases, cur.p), s: mx(res.sales, cur.s), l: mx(res.ledger, cur.l) };
      await setMeta(db, 'cursor', cur);
      return true;
    });
    if (!applied) return false;
    serverTime = res.server_time || serverTime;
    if (!res.more) break;
  }
  if (serverTime) await setMeta(db, 'serverTime', serverTime - 10000);     // small overlap so nothing is missed
  await setMeta(db, 'lastPull', Date.now());
  if (reset) await setMeta(db, 'lastFull', Date.now());
  if (!lastFull && !reset) await setMeta(db, 'lastFull', Date.now());
  await setMeta(db, 'idmap', {});                                                     // everything is synced, forget the id translations
  return true;
}
let pullTimer: any = null;
/* Called after every successful online request: keeps the phone's copy fresh for the moment the internet drops */
export function schedulePull() {
  const db = getDb(); if (!db) return;
  if (pullTimer) return;
  pullTimer = setTimeout(() => { pullTimer = null; pull(); }, 800);
}

/* ---------- drain: send the changes made offline, in order ---------- */
let draining: Promise<void> | null = null, again = false;
export function drain(): Promise<void> {
  if (draining) { again = true; return draining; }                       // asked again while busy: run once more when this round ends
  draining = doDrain().catch(() => {}).finally(() => {
    draining = null; syncing = false; emit();
    if (again) { again = false; drain(); }
  });
  return draining;
}
const NEG = /\/(-\d+)(?=\/|$)/g;
function substitute(op: Op, map: Record<string, number>): { path: string; fields?: Record<string, string>; error?: string } {
  let bad = false;
  const path = op.path.replace(NEG, (_m, id) => { if (map[id]) return '/' + map[id]; bad = true; return _m; });
  let fields = op.fields;
  if (fields && Number(fields.dealer_id) < 0) {
    const m = map[fields.dealer_id]; if (m) fields = { ...fields, dealer_id: String(m) }; else bad = true;
  }
  return bad ? { path, error: 'This change depends on another change that could not be saved.' } : { path, fields };
}
async function doDrain() {
  const db = getDb(); if (!db) return;
  syncing = true; emit();
  const map: Record<string, number> = (await getMeta(db, 'idmap')) || {};
  for (;;) {
    const op = await db.outbox.where('status').equals('pending').first();
    if (!op) break;
    const sub = substitute(op, map);
    if (sub.error) { await db.outbox.update(op.seq!, { status: 'failed', error: sub.error }); emit(); continue; }
    let res: any;
    try {
      const headers = { 'Idempotency-Key': op.key };
      if (op.kind === 'form') {
        const fd = new FormData();
        for (const [k, v] of Object.entries(sub.fields || {})) fd.set(k, v);
        if (op.file) fd.set(op.file.field, op.file.blob, op.file.name);
        res = await rawApi(sub.path, { method: op.method, form: fd, headers, timeout: 60000 });
      } else res = await rawApi(sub.path, { method: op.method, body: op.body, headers, timeout: 30000 });
    } catch (e: any) {
      if (e instanceof ApiError && e.status >= 400 && e.status < 500 && ![401, 402, 403, 408, 429].includes(e.status)) {
        await db.outbox.update(op.seq!, { status: 'failed', error: e.message });   // the server refused it: needs a person to look
        emit(); continue;
      }
      break;                                                                       // no internet / server busy / login expired: try again later
    }
    const L = op.localIds;
    if (op.type === 'credit') {
      if (L.main && res.credit) map[L.main] = res.credit.id;
      if (L.payment && res.payment) map[L.payment] = res.payment.id;
    } else if (L.main && res && res.id) map[L.main] = res.id;
    await setMeta(db, 'idmap', map);
    await db.outbox.delete(op.seq!);
    emit();
  }
  if (!(await db.outbox.where('status').equals('pending').count())) { syncing = false; await pull(); }
}
export const kick = () => { if (typeof navigator !== 'undefined' && navigator.onLine === false) return; drain(); };

export async function discardOp(seq: number) {
  const db = getDb(); if (!db) return;
  const op = await db.outbox.get(seq); if (!op) return;
  await db.outbox.delete(seq);
  await db.transaction('rw', [db.dealers, db.customers, db.purchases, db.sales, db.ledger, db.blobs], async () => {
    for (const id of Object.values(op.localIds)) {
      await db.dealers.delete(id); await db.customers.delete(id); await db.purchases.delete(id);
      await db.sales.delete(id); await db.ledger.delete(id); await db.blobs.delete(id);
    }
  });
  emit();
  if (!(await db.outbox.count())) { await setMeta(db, 'lastFull', 0); pull(); }   // refresh from the server to undo any edit made on existing rows
}
export async function retryFailed() {
  const db = getDb(); if (!db) return;
  await db.outbox.where('status').equals('failed').modify({ status: 'pending', error: undefined });
  emit(); kick();
}

/* ---------- start: automatic syncing ---------- */
let started = false;
export function startSync() {
  if (started || typeof window === 'undefined') return;
  started = true;
  const tick = () => { if (document.visibilityState === 'hidden') return; getState().then((s) => { if (s.pending) kick(); else if (s.online) pull(); }); };
  window.addEventListener('online', () => { emit(); kick(); });
  window.addEventListener('offline', emit);
  document.addEventListener('visibilitychange', tick);
  setInterval(tick, 45000);
  setTimeout(() => { emit(); tick(); }, 1500);
}
