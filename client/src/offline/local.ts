import { ApiError } from '../http';
import { getDb, getMeta, setMeta, type ShopDB, type Op } from './db';
import { kick } from './sync';

/* Everything the server does for the business pages, done against the phone's own copy of the data.
   Reads work with no internet. Writes are saved on the phone AND queued, then sent when the internet returns. */

const TYPES = ['hardware', 'electronic'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const EPS = 0.005;
const r2 = (n: number) => Math.round(Number(n) * 100) / 100;
const bad = (m: string, s = 400) => new ApiError(m, s, {});
const ymd = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const billNo = (p: string, seq: number) => `${p}-${String(seq).padStart(4, '0')}`;
const refNo = (type: string, seq: number) => `${type === 'credit' ? 'CR' : 'PY'}-${String(seq).padStart(4, '0')}`;
const lc = (s: any) => String(s ?? '').toLowerCase();
const byNameNoCase = (a: any, b: any) => lc(a.name).localeCompare(lc(b.name));
// server rows (positive ids) first in id order, then rows made offline in the order they were made
const cmpId = (a: number, b: number) => ((a > 0) !== (b > 0) ? (a > 0 ? -1 : 1) : a > 0 ? a - b : b - a);

function parseItems(v: any) {
  if (!Array.isArray(v) || !v.length || v.length > 100) return null;
  const out = [];
  for (const i of v) {
    const name = String((i && i.name) || '').trim().slice(0, 120);
    const qty = Number(i && i.qty), price = Number(i && i.price);
    if (!name || !(qty > 0) || !Number.isFinite(price) || price < 0) return null;
    out.push({ name, qty, price });
  }
  return out;
}
const sumItems = (its: { qty: number; price: number }[]) => Math.round(its.reduce((a, i) => a + i.qty * i.price, 0) * 100) / 100;
function custPhone(p: any) {
  let d = String(p || '').replace(/\D/g, '');
  if (d.startsWith('92') && d.length === 12) d = '0' + d.slice(2);
  return d;
}
function dateFilter(q: URLSearchParams, col: string, rows: any[]) {
  const from = q.get('from') || '', to = q.get('to') || '';
  return rows.filter((r) => (!DATE.test(from) || r[col] >= from) && (!DATE.test(to) || r[col] <= to));
}
const need = (): ShopDB => { const d = getDb(); if (!d) throw bad('Please log in again', 401); return d; };

/* balance = credits minus payments, ignoring voided entries */
const balanceFrom = (entries: any[]) => r2(entries.reduce((a, e) => (e.voided ? a : a + (e.type === 'credit' ? e.amount : -e.amount)), 0));

/* ================= READS ================= */
export async function read(path: string, q: URLSearchParams): Promise<any> {
  const db = need();
  const [dealers, purchases, sales, customers, ledger] = await Promise.all([
    db.dealers.toArray(), db.purchases.toArray(), db.sales.toArray(), db.customers.toArray(), db.ledger.toArray(),
  ]);
  const nextSeq = (rows: any[]) => rows.reduce((m, r) => Math.max(m, r.seq), 0) + 1;
  const dealerOf = (id: number) => dealers.find((d) => d.id === id) || ({} as any);

  if (path === '/dealers') {
    return dealers.slice().sort(byNameNoCase).map((d) => {
      const mine = purchases.filter((b) => b.dealer_id === d.id);
      return { ...d, bills: mine.length, total: mine.reduce((a, b) => a + b.total, 0) };
    });
  }
  if (path === '/purchases/next') return { bill_no: billNo('PB', nextSeq(purchases)), date: ymd() };
  if (path === '/sales/next') return { bill_no: billNo('SB', nextSeq(sales)), date: ymd() };

  if (path === '/purchases') {
    let rows = dateFilter(q, 'bill_date', purchases).map((b) => {
      const d = dealerOf(b.dealer_id);
      return { ...b, dealer_name: d.name, dealer_company: d.company, dealer_phone: d.phone, dealer_type: d.type };
    });
    if (TYPES.includes(q.get('dealer_type') || '')) rows = rows.filter((b) => b.dealer_type === q.get('dealer_type'));
    if (q.get('dealer_id')) rows = rows.filter((b) => b.dealer_id === Number(q.get('dealer_id')));
    const sum = (f: (b: any) => boolean) => rows.filter(f).reduce((a, b) => a + b.total, 0);
    const totals = { count: rows.length, total: sum(() => true), hardware: sum((b) => b.dealer_type === 'hardware'), electronic: sum((b) => b.dealer_type === 'electronic') };
    rows.sort((a, b) => b.seq - a.seq);
    return { rows: rows.slice(0, 1000), totals };
  }
  if (path === '/sales') {
    let rows = dateFilter(q, 'bill_date', sales.filter((s) => !s.voided));
    if (TYPES.includes(q.get('category') || '')) rows = rows.filter((s) => s.category === q.get('category'));
    const sum = (f: (s: any) => boolean, k = 'total') => rows.filter(f).reduce((a, s) => a + s[k], 0);
    const totals = { count: rows.length, total: sum(() => true), profit: sum(() => true, 'profit'), hardware: sum((s) => s.category === 'hardware'), electronic: sum((s) => s.category === 'electronic') };
    rows = rows.slice().sort((a, b) => b.seq - a.seq);
    return { rows: rows.slice(0, 1000), totals };
  }

  const balances = new Map<number, number>();
  for (const c of customers) balances.set(c.id, balanceFrom(ledger.filter((e) => e.customer_id === c.id)));
  if (path === '/customers') {
    const text = lc(q.get('q') || '').trim(), due = q.get('due') === '1';
    let rows = customers.filter((c) => !text || lc(c.name).includes(text) || lc(c.phone).includes(text)).map((c) => {
      const live = ledger.filter((e) => e.customer_id === c.id && !e.voided);
      return { id: c.id, name: c.name, phone: c.phone, address: c.address, balance: balances.get(c.id) || 0,
        last_activity: live.reduce((m: string | null, e) => (!m || e.entry_date > m ? e.entry_date : m), null) };
    });
    if (due) rows = rows.filter((c) => c.balance > EPS).sort((a, b) => b.balance - a.balance);
    else rows.sort(byNameNoCase);
    const owing = [...balances.values()].filter((b) => b > EPS);
    return { rows: rows.slice(0, 500), summary: { outstanding: r2(owing.reduce((a, b) => a + b, 0)), due_customers: owing.length, customers: customers.length } };
  }
  const cm = path.match(/^\/customers\/(-?\d+)$/);
  if (cm) {
    const cu = customers.find((c) => c.id === Number(cm[1]));
    if (!cu) throw bad('Customer not found', 404);
    const entries = ledger.filter((e) => e.customer_id === cu.id).sort((a, b) => cmpId(a.id, b.id));
    let run = 0, credit = 0, paid = 0;
    const out = entries.map((e) => {
      if (!e.voided) {
        run = r2(run + (e.type === 'credit' ? e.amount : -e.amount));
        if (e.type === 'credit') credit += e.amount; else paid += e.amount;
      }
      const sb = e.sale_bill_id ? sales.find((s) => s.id === e.sale_bill_id) : null;
      return { ...e, sale_bill_no: sb ? sb.bill_no : null, sale_category: sb ? sb.category : null, sale_profit: sb ? sb.profit : null, running_balance: run };
    });
    return { customer: { id: cu.id, name: cu.name, phone: cu.phone, address: cu.address, created_at: cu.created_at },
      balance: run, total_credit: r2(credit), total_paid: r2(paid), entries: out };
  }

  if (path === '/summary') {
    const t = ymd(), month = t.slice(0, 7) + '-01';
    const live = sales.filter((s) => !s.voided);
    const P = (from: string) => { const r = purchases.filter((b) => b.bill_date >= from); return { count: r.length, total: r.reduce((a, b) => a + b.total, 0) }; };
    const S = (from: string) => { const r = live.filter((b) => b.bill_date >= from); return { count: r.length, total: r.reduce((a, b) => a + b.total, 0), profit: r.reduce((a, b) => a + b.profit, 0) }; };
    const owing = [...balances.values()].filter((b) => b > EPS);
    return { today: { purchases: P(t), sales: S(t) }, month: { purchases: P(month), sales: S(month) }, all: { purchases: P('0000-00-00'), sales: S('0000-00-00') },
      receivable: { total: owing.reduce((a, b) => a + b, 0), customers: owing.length } };
  }
  if (path === '/reports/daily') {
    const d = new Date(); d.setDate(d.getDate() - 30);
    const from = DATE.test(q.get('from') || '') ? q.get('from')! : ymd(d);
    const to = DATE.test(q.get('to') || '') ? q.get('to')! : ymd();
    const inRange = (r: any) => r.bill_date >= from && r.bill_date <= to;
    const m: Record<string, any> = {};
    for (const s of sales.filter((x) => !x.voided && inRange(x))) {
      const o = (m[s.bill_date] ||= { date: s.bill_date, sale_count: 0, sales: 0, profit: 0, purchase_count: 0, purchases: 0 });
      o.sale_count++; o.sales += s.total; o.profit += s.profit;
    }
    for (const p of purchases.filter(inRange)) {
      const o = (m[p.bill_date] ||= { date: p.bill_date, sale_count: 0, sales: 0, profit: 0, purchase_count: 0, purchases: 0 });
      o.purchase_count++; o.purchases += p.total;
    }
    return Object.values(m).sort((a: any, b: any) => b.date.localeCompare(a.date));
  }
  throw bad('Not found', 404);
}

/* ================= WRITES ================= */
export interface WriteOpts { body?: any; form?: FormData }
const uuid = () => (globalThis.crypto && 'randomUUID' in globalThis.crypto ? globalThis.crypto.randomUUID() : String(Date.now()) + Math.random());

export async function write(method: string, path: string, opts: WriteOpts, key = uuid()): Promise<any> {
  const db = need();
  const body = opts.body || {};
  const form = opts.form;
  const tables = [db.dealers, db.customers, db.purchases, db.sales, db.ledger, db.outbox, db.blobs, db.meta];
  const run = <T>(fn: () => Promise<T>) => db.transaction('rw', tables, fn);
  const newId = async () => { const n = ((await getMeta<number>(db, 'nextLocal')) ?? -1); await setMeta(db, 'nextLocal', n - 1); return n; };
  const queue = async (type: string, label: string, localIds: Record<string, number>, extra: Partial<Op> = {}) => {
    await db.outbox.add({ key, type, method, path, kind: 'json', body: opts.body, label, localIds, status: 'pending', created_at: new Date().toISOString(), ...extra });
  };
  const done = async <T>(fn: () => Promise<T>) => { const r = await run(fn); kick(); return r; };
  const now = () => new Date().toISOString();
  const maxSeq = async (t: any, f?: (r: any) => boolean) => (await t.toArray()).filter(f || (() => true)).reduce((m: number, r: any) => Math.max(m, r.seq), 0);
  let m: RegExpMatchArray | null;

  /* ----- dealers ----- */
  const dealerInput = (b: any) => {
    const type = b.type, name = String(b.name || '').trim(), company = String(b.company || '').trim(), phone = String(b.phone || '').trim();
    if (!TYPES.includes(type)) throw bad('Select a dealer type (Hardware / Electronic)');
    if (!name) throw bad('Enter the dealer name');
    if (!company) throw bad('Enter the company name');
    if (phone.replace(/\D/g, '').length < 7) throw bad('Enter the dealer phone number');
    return { type, name, company, phone };
  };
  if (method === 'POST' && path === '/dealers') {
    const d = dealerInput(body);
    return done(async () => { const id = await newId(); await db.dealers.add({ id, ...d, created_at: now() }); await queue('dealer_add', `Dealer ${d.name}`, { main: id }); return { id, ...d }; });
  }
  if ((m = path.match(/^\/dealers\/(-?\d+)$/)) && method === 'PUT') {
    const d = dealerInput(body), id = Number(m[1]);
    return done(async () => {
      if (!(await db.dealers.get(id))) throw bad('Dealer not found', 404);
      await db.dealers.update(id, d); await queue('dealer_edit', `Edit dealer ${d.name}`, {}); return { ok: true };
    });
  }
  if ((m = path.match(/^\/dealers\/(-?\d+)$/)) && method === 'DELETE') {
    const id = Number(m[1]);
    return done(async () => {
      const d = await db.dealers.get(id); if (!d) throw bad('Dealer not found', 404);
      if ((await db.purchases.toArray()).some((b) => b.dealer_id === id)) throw bad('This dealer has bills on record and cannot be deleted');
      await db.dealers.delete(id); await queue('dealer_delete', `Delete dealer ${d.name}`, {}); return { ok: true };
    });
  }

  /* ----- purchases ----- */
  if (method === 'POST' && path === '/purchases') {
    let raw: any = form ? form.get('items') : body.items;
    if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch { raw = null; } }
    const its = parseItems(raw);
    if (!its) throw bad('Enter a valid name, quantity and price for every item');
    const dealerId = Number(form ? form.get('dealer_id') : body.dealer_id);
    const file = form ? (form.get('bill_image') as File | null) : null;
    return done(async () => {
      const dealer = await db.dealers.get(dealerId); if (!dealer) throw bad('Select a dealer');
      const id = await newId(), seq = (await maxSeq(db.purchases)) + 1, no = billNo('PB', seq), total = sumItems(its), date = ymd();
      const hasImg = !!(file && typeof file !== 'string' && file.size > 0);
      await db.purchases.add({ id, seq, bill_no: no, dealer_id: dealerId, bill_date: date, items: its, total, has_image: hasImg, created_at: now() });
      if (hasImg) await db.blobs.put({ id, blob: file as Blob });
      await queue('purchase_add', `Purchase bill ${no} (Rs ${total})`, { main: id }, {
        kind: 'form', fields: { dealer_id: String(dealerId), items: JSON.stringify(its) },
        file: hasImg ? { field: 'bill_image', blob: file as Blob, name: (file as File).name || 'bill.jpg' } : undefined,
      });
      return { id, seq, bill_no: no, bill_date: date, total, has_image: hasImg };
    });
  }
  if ((m = path.match(/^\/purchases\/(-?\d+)\/image$/)) && method === 'POST') {
    const id = Number(m[1]), file = form ? (form.get('bill_image') as File | null) : null;
    if (!file || typeof file === 'string' || !file.size) throw bad('Choose a valid image (PNG, JPG or WEBP)');
    return done(async () => {
      const bill = await db.purchases.get(id); if (!bill) throw bad('Bill not found', 404);
      await db.purchases.update(id, { has_image: true }); await db.blobs.put({ id, blob: file });
      await queue('purchase_image', `Photo for bill ${bill.bill_no}`, {}, { kind: 'form', fields: {}, file: { field: 'bill_image', blob: file, name: file.name || 'bill.jpg' } });
      return { ok: true, has_image: true };
    });
  }


  /* ----- sales ----- */
  if (method === 'POST' && path === '/sales') {
    const g = (k: string) => (form ? (form.get(k) as any) : body[k]);
    let raw: any = g('items');
    if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch { raw = null; } }
    const its = parseItems(raw);
    if (!its) throw bad('Enter a valid name, quantity and price for every item');
    const category = g('category');
    if (!TYPES.includes(category)) throw bad('Select Hardware or Electronic');
    const rawProfit = g('profit');
    const profit = rawProfit === '' || rawProfit == null ? 0 : Number(rawProfit);
    if (!Number.isFinite(profit)) throw bad('Enter profit as a valid number');
    const file = form ? (form.get('bill_image') as File | null) : null;
    const hasImg = !!(file && typeof file !== 'string' && file.size > 0);
    return done(async () => {
      const id = await newId(), seq = (await maxSeq(db.sales)) + 1, no = billNo('SB', seq), total = sumItems(its), date = ymd();
      await db.sales.add({ id, seq, bill_no: no, bill_date: date, category, items: its, total, profit, voided: 0, has_image: hasImg, created_at: now() });
      if (hasImg) await db.blobs.put({ id, blob: file as Blob });
      await queue('sale_add', `Sale bill ${no} (Rs ${total})`, { main: id }, form ? {
        kind: 'form', fields: { category, profit: String(profit), items: JSON.stringify(its) },
        file: hasImg ? { field: 'bill_image', blob: file as Blob, name: (file as File).name || 'bill.jpg' } : undefined,
      } : {});
      return { id, seq, bill_no: no, bill_date: date, total, profit, has_image: hasImg };
    });
  }
  if ((m = path.match(/^\/sales\/(-?\d+)\/image$/)) && method === 'POST') {
    const id = Number(m[1]), file = form ? (form.get('bill_image') as File | null) : null;
    if (!file || typeof file === 'string' || !file.size) throw bad('Choose a valid image (PNG, JPG or WEBP)');
    return done(async () => {
      const sale = await db.sales.get(id); if (!sale) throw bad('Bill not found', 404);
      await db.sales.update(id, { has_image: true }); await db.blobs.put({ id, blob: file });
      await queue('sale_image', `Photo for sale bill ${sale.bill_no}`, {}, { kind: 'form', fields: {}, file: { field: 'bill_image', blob: file, name: file.name || 'bill.jpg' } });
      return { ok: true, has_image: true };
    });
  }

  /* ----- customers ----- */
  const customerInput = (b: any) => {
    const name = String(b.name || '').trim(), phone = custPhone(b.phone), address = String(b.address || '').trim().slice(0, 150);
    if (name.length < 2) throw bad('Enter the customer name');
    if (phone.length < 7 || phone.length > 15) throw bad('Enter a valid customer phone number');
    return { name, phone, address };
  };
  const DUP = 'A customer with this phone number already exists';
  if (method === 'POST' && path === '/customers') {
    const c = customerInput(body);
    return done(async () => {
      if ((await db.customers.toArray()).some((x) => x.phone === c.phone)) throw bad(DUP);
      const id = await newId(); await db.customers.add({ id, ...c, created_at: now() });
      await queue('customer_add', `Customer ${c.name}`, { main: id }); return { id, ...c };
    });
  }
  if ((m = path.match(/^\/customers\/(-?\d+)$/)) && method === 'PUT') {
    const c = customerInput(body), id = Number(m[1]);
    return done(async () => {
      if (!(await db.customers.get(id))) throw bad('Customer not found', 404);
      if ((await db.customers.toArray()).some((x) => x.phone === c.phone && x.id !== id)) throw bad(DUP);
      await db.customers.update(id, c); await queue('customer_edit', `Edit customer ${c.name}`, {}); return { ok: true };
    });
  }
  if ((m = path.match(/^\/customers\/(-?\d+)$/)) && method === 'DELETE') {
    const id = Number(m[1]);
    return done(async () => {
      const c = await db.customers.get(id); if (!c) throw bad('Customer not found', 404);
      if ((await db.ledger.toArray()).some((e) => e.customer_id === id)) throw bad('This customer has ledger history and cannot be deleted');
      await db.customers.delete(id); await queue('customer_delete', `Delete customer ${c.name}`, {}); return { ok: true };
    });
  }
  const balanceOf = async (customerId: number) => balanceFrom((await db.ledger.where('customer_id').equals(customerId).toArray()));

  if ((m = path.match(/^\/customers\/(-?\d+)\/credit$/)) && method === 'POST') {
    const cid = Number(m[1]);
    const its = parseItems(body.items);
    if (!its) throw bad('Enter a valid name, quantity and price for every item');
    const total = sumItems(its);
    const paidNow = body.paid_now === '' || body.paid_now == null ? 0 : r2(body.paid_now);
    if (!Number.isFinite(paidNow) || paidNow < 0 || paidNow > total + EPS) throw bad('The amount paid now must be between 0 and the bill total');
    const recordSale = !!body.record_sale;
    let category: string | null = null, profit = 0;
    if (recordSale) {
      category = body.category;
      if (!TYPES.includes(category || '')) throw bad('Select Hardware or Electronic');
      profit = body.profit === '' || body.profit == null ? 0 : Number(body.profit);
      if (!Number.isFinite(profit)) throw bad('Enter profit as a valid number');
    }
    const note = String(body.note || '').trim().slice(0, 200), date = ymd();
    return done(async () => {
      const cu = await db.customers.get(cid); if (!cu) throw bad('Customer not found', 404);
      const ids: Record<string, number> = { main: await newId() };
      let saleId: number | null = null, saleNo: string | null = null;
      if (recordSale) {
        saleId = await newId(); const seq = (await maxSeq(db.sales)) + 1; saleNo = billNo('SB', seq);
        await db.sales.add({ id: saleId, seq, bill_no: saleNo, bill_date: date, category, items: its, total, profit, voided: 0, created_at: now() });
        ids.sale = saleId;
      }
      const crSeq = (await maxSeq(db.ledger, (e) => e.type === 'credit')) + 1, crRef = refNo('credit', crSeq);
      await db.ledger.add({ id: ids.main, customer_id: cid, type: 'credit', seq: crSeq, ref_no: crRef, entry_date: date, items: its, note, amount: total, sale_bill_id: saleId, voided: 0, void_reason: null, created_at: now() });
      let payment: any = null;
      if (paidNow > 0) {
        ids.payment = await newId(); const pySeq = (await maxSeq(db.ledger, (e) => e.type === 'payment')) + 1, pyRef = refNo('payment', pySeq);
        await db.ledger.add({ id: ids.payment, customer_id: cid, type: 'payment', seq: pySeq, ref_no: pyRef, entry_date: date, items: null, note: 'Paid at the time of purchase', amount: paidNow, sale_bill_id: null, voided: 0, void_reason: null, created_at: now() });
        payment = { id: ids.payment, ref_no: pyRef };
      }
      await queue('credit', `Credit ${crRef} for ${cu.name} (Rs ${total})`, ids);
      return { credit: { id: ids.main, ref_no: crRef }, payment, sale_bill_no: saleNo, total, balance: await balanceOf(cid) };
    });
  }
  if ((m = path.match(/^\/customers\/(-?\d+)\/payment$/)) && method === 'POST') {
    const cid = Number(m[1]), amount = r2(body.amount);
    if (!(amount > 0)) throw bad('Enter a payment amount greater than zero');
    const note = String(body.note || '').trim().slice(0, 200);
    return done(async () => {
      const cu = await db.customers.get(cid); if (!cu) throw bad('Customer not found', 404);
      const bal = await balanceOf(cid);
      if (amount > bal + EPS) throw bad(`This payment (Rs ${amount}) is more than the balance due (Rs ${bal})`);
      const id = await newId(), seq = (await maxSeq(db.ledger, (e) => e.type === 'payment')) + 1, ref = refNo('payment', seq);
      await db.ledger.add({ id, customer_id: cid, type: 'payment', seq, ref_no: ref, entry_date: ymd(), items: null, note, amount, sale_bill_id: null, voided: 0, void_reason: null, created_at: now() });
      await queue('payment', `Payment ${ref} from ${cu.name} (Rs ${amount})`, { main: id });
      return { id, ref_no: ref, balance: r2(bal - amount) };
    });
  }
  if ((m = path.match(/^\/ledger\/(-?\d+)\/void$/)) && method === 'POST') {
    const id = Number(m[1]), reason = String(body.reason || '').trim().slice(0, 200);
    return done(async () => {
      const e = await db.ledger.get(id); if (!e) throw bad('Entry not found', 404);
      if (e.voided) throw bad('This entry is already voided');
      if (reason.length < 3) throw bad('Enter a reason (at least 3 characters)');
      if (e.type === 'credit' && (await balanceOf(e.customer_id)) - e.amount < -EPS)
        throw bad('Cannot void this credit because the payments received would exceed what is left. Void the related payment first.');
      await db.ledger.update(id, { voided: 1, void_reason: reason });
      if (e.sale_bill_id) await db.sales.update(e.sale_bill_id, { voided: 1 });
      await queue('void', `Void ${e.ref_no}`, {});
      return { ok: true, balance: await balanceOf(e.customer_id) };
    });
  }
  /* ----- edits: the corrected data replaces the old data (nothing of the old version is kept) ----- */
  const futureDate = (v: any) => (v === undefined || v === '' || v === null ? null : DATE.test(String(v)) && String(v) <= ymd() ? String(v) : false);
  const DATE_ERR = 'Enter a valid date (it cannot be in the future)';
  if ((m = path.match(/^\/purchases\/(-?\d+)$/)) && method === 'PUT') {
    const id = Number(m[1]), its = parseItems(body.items);
    if (!its) throw bad('Enter a valid name, quantity and price for every item');
    const date = futureDate(body.bill_date); if (date === false) throw bad(DATE_ERR);
    return done(async () => {
      const bill = await db.purchases.get(id); if (!bill) throw bad('Bill not found', 404);
      if (!(await db.dealers.get(Number(body.dealer_id)))) throw bad('Select a dealer');
      const total = sumItems(its);
      await db.purchases.update(id, { dealer_id: Number(body.dealer_id), items: its, total, bill_date: date || bill.bill_date });
      await queue('purchase_edit', `Edit purchase bill ${bill.bill_no}`, {});
      return { ok: true, total };
    });
  }
  if ((m = path.match(/^\/sales\/(-?\d+)$/)) && method === 'PUT') {
    const id = Number(m[1]), its = parseItems(body.items);
    if (!its) throw bad('Enter a valid name, quantity and price for every item');
    if (!TYPES.includes(body.category)) throw bad('Select Hardware or Electronic');
    const profit = body.profit === '' || body.profit == null ? 0 : Number(body.profit);
    if (!Number.isFinite(profit)) throw bad('Enter profit as a valid number');
    const date = futureDate(body.bill_date); if (date === false) throw bad(DATE_ERR);
    return done(async () => {
      const sale = await db.sales.get(id); if (!sale) throw bad('Bill not found', 404);
      if (sale.voided) throw bad('This bill was cancelled and cannot be edited');
      if ((await db.ledger.toArray()).some((e) => e.sale_bill_id === id)) throw bad("This sale was recorded from a customer's credit. Edit it from that customer's account.");
      const total = sumItems(its);
      await db.sales.update(id, { category: body.category, items: its, total, profit, bill_date: date || sale.bill_date });
      await queue('sale_edit', `Edit sale bill ${sale.bill_no}`, {});
      return { ok: true, total, profit };
    });
  }
  if ((m = path.match(/^\/ledger\/(-?\d+)$/)) && method === 'PUT') {
    const id = Number(m[1]);
    const date = futureDate(body.entry_date); if (date === false) throw bad(DATE_ERR);
    const note = String(body.note || '').trim().slice(0, 200);
    return done(async () => {
      const e = await db.ledger.get(id); if (!e) throw bad('Entry not found', 404);
      if (e.voided) throw bad('This entry is voided and cannot be edited');
      const bal = await balanceOf(e.customer_id);
      let amount: number, items: any = null;
      if (e.type === 'credit') {
        const its = parseItems(body.items); if (!its) throw bad('Enter a valid name, quantity and price for every item');
        amount = sumItems(its); items = its;
        if (bal - e.amount + amount < -EPS) throw bad('The payments already received are more than this smaller credit. Edit or void the related payment first.');
        if (e.sale_bill_id) {
          const sale = await db.sales.get(e.sale_bill_id);
          if (sale) {
            const cat = body.category === undefined ? sale.category : body.category;
            if (!TYPES.includes(cat)) throw bad('Select Hardware or Electronic');
            const profit = body.profit === undefined || body.profit === '' ? sale.profit : Number(body.profit);
            if (!Number.isFinite(profit)) throw bad('Enter profit as a valid number');
            await db.sales.update(sale.id, { category: cat, items: its, total: amount, profit, bill_date: date || sale.bill_date });
          }
        }
      } else {
        amount = r2(body.amount);
        if (!(amount > 0)) throw bad('Enter a payment amount greater than zero');
        if (amount > bal + e.amount + EPS) throw bad(`This payment (Rs ${amount}) is more than the balance due (Rs ${r2(bal + e.amount)})`);
      }
      await db.ledger.update(id, { amount, items, note, entry_date: date || e.entry_date });
      await queue('ledger_edit', `Edit ${e.ref_no}`, {});
      return { ok: true, balance: await balanceOf(e.customer_id) };
    });
  }

  throw bad('This action is not available offline', 400);
}
