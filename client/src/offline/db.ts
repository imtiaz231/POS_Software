import Dexie, { type Table } from 'dexie';
import { getToken } from '../http';

/* The phone's own copy of the shop's data (IndexedDB). One database per shop, so shops never mix. */
export interface Op {
  seq?: number; key: string; type: string; method: string; path: string;
  kind: 'json' | 'form'; body?: any; fields?: Record<string, string>; file?: { field: string; blob: Blob; name: string };
  label: string; localIds: Record<string, number>;
  status: 'pending' | 'failed'; error?: string; created_at: string;
}
export class ShopDB extends Dexie {
  dealers!: Table<any, number>; customers!: Table<any, number>; purchases!: Table<any, number>;
  sales!: Table<any, number>; ledger!: Table<any, number>;
  meta!: Table<{ key: string; value: any }, string>; outbox!: Table<Op, number>; blobs!: Table<{ id: number; blob: Blob }, number>;
  constructor(name: string) {
    super(name);
    this.version(1).stores({
      dealers: 'id', customers: 'id', purchases: 'id', sales: 'id', ledger: 'id, customer_id',
      meta: 'key', outbox: '++seq, status', blobs: 'id',
    });
  }
}

export function shopIdFromToken(): number | null {
  try {
    const t = getToken(); if (!t) return null;
    const p = JSON.parse(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return p.role === 'shop' && p.id ? Number(p.id) : null;
  } catch { return null; }
}
let cur: { id: number; db: ShopDB } | null = null;
export function getDb(): ShopDB | null {
  const id = shopIdFromToken();
  if (!id) return null;
  if (!cur || cur.id !== id) cur = { id, db: new ShopDB('shopmgr-' + id) };
  return cur.db;
}
export const getMeta = async <T = any>(db: ShopDB, key: string): Promise<T | undefined> => (await db.meta.get(key))?.value;
export const setMeta = (db: ShopDB, key: string, value: any) => db.meta.put({ key, value });
