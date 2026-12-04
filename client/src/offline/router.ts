import { rawApi, rawBlob, ApiError } from '../http';
import { getDb, shopIdFromToken } from './db';
import { hasOutbox, hasPulled, schedulePull, kick } from './sync';
import * as local from './local';

/* Decides, for every request the pages make:
   - online and nothing waiting  -> talk to the server exactly like before
   - internet unreachable        -> use the phone's own copy (reads) or save + queue (writes)
   - changes are still waiting   -> keep using the phone's copy so the screen shows those changes too */

type Opts = { method?: string; body?: unknown; form?: FormData };
const BIZ = /^\/(dealers|purchases|sales|customers|summary|reports\/daily|ledger)(\/|$)/;
const CACHED = ['/shop/me', '/activity'];                       // small pages we remember for offline start-up
const uuid = () => (globalThis.crypto && 'randomUUID' in globalThis.crypto ? globalThis.crypto.randomUUID() : String(Date.now()) + Math.random());
const isShop = () => { try { return localStorage.getItem('role') === 'shop'; } catch { return false; } };

export async function route<T = any>(path: string, opts: Opts = {}): Promise<T> {
  const method = (opts.method || (opts.body !== undefined || opts.form ? 'POST' : 'GET')).toUpperCase();
  const qi = path.indexOf('?');
  const pathname = qi < 0 ? path : path.slice(0, qi);
  const query = new URLSearchParams(qi < 0 ? '' : path.slice(qi + 1));
  const db = isShop() ? getDb() : null;

  if (!db) return rawApi<T>(path, opts);

  if (CACHED.includes(pathname) && method === 'GET') {
    const ck = `cache:${shopIdFromToken()}:${pathname}`;                 // per shop, so shops sharing a device never see each other's data
    try { const r = await rawApi<T>(path); try { localStorage.setItem(ck, JSON.stringify(r)); } catch { /* storage full */ } return r; }
    catch (e) {
      if (e instanceof ApiError && e.status === 0) { const c = localStorage.getItem(ck); if (c) return JSON.parse(c); }
      throw e;
    }
  }
  if (!BIZ.test(pathname)) return rawApi<T>(path, opts);

  if (method === 'GET') {
    if (await hasOutbox()) return local.read(pathname, query);
    try { const r = await rawApi<T>(path); schedulePull(); return r; }
    catch (e) {
      if (e instanceof ApiError && e.status === 0 && (await hasPulled())) return local.read(pathname, query);
      throw e;
    }
  }

  const key = uuid();
  if (await hasOutbox()) return local.write(method, pathname, opts, key);          // keep the order of changes
  try { const r = await rawApi<T>(path, { ...opts, headers: { 'Idempotency-Key': key }, timeout: 20000 }); schedulePull(); return r; }
  catch (e) {
    // same key: if the server did receive it, the server answers "already done" instead of saving it twice
    if (e instanceof ApiError && e.status === 0 && (await hasPulled())) return local.write(method, pathname, opts, key);
    throw e;
  }
}

/* Bill photos: a photo taken offline is still on the phone; others come from the server */
export async function routeBlob(path: string): Promise<Blob> {
  const m = path.match(/^\/(?:purchases|sales)\/(-?\d+)\/image$/);
  const db = getDb();
  if (m && db && Number(m[1]) < 0) {
    const b = await db.blobs.get(Number(m[1]));
    if (b) return b.blob;
  }
  return rawBlob(path);
}
export { kick };
