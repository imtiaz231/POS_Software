import React, { FormEvent, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../api';
import { Alert, kindLabel, Segmented } from '../ui';
import ItemsEditor, { cleanItems, Item, itemsTotal } from './ItemsEditor';
import type { BillItem, Dealer, Kind, LedgerEntry, PurchaseBill, SaleBill } from '../types';

/* Small window used by every "Edit" button. Saving REPLACES the old data: only the corrected version is kept. */
function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return createPortal(
    <div className="overlay" onClick={onClose}>
      <div className="modal" style={{ maxWidth: 680 }} role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="modal-bar"><strong>{title}</strong><button className="btn ghost" onClick={onClose}>Close</button></div>
        <div style={{ padding: '1rem' }}>{children}</div>
      </div>
    </div>,
    document.body
  );
}
const today = () => new Date().toLocaleDateString('en-CA');
const toItems = (its: BillItem[]): Item[] => its.map((i) => ({ name: i.name, qty: i.qty, price: i.price }));

/* Shared form wrapper: error line, save button, one request */
function useSave(onSaved: () => void) {
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>) => {
    setErr(''); setBusy(true);
    try { await fn(); onSaved(); } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return { err, busy, run };
}
const Note = () => <p className="muted small" style={{ margin: 0 }}>The corrected details replace the old ones. The old version is not kept.</p>;

export function EditPurchaseDialog({ bill, dealers, onClose, onSaved }: { bill: PurchaseBill; dealers: Dealer[]; onClose: () => void; onSaved: () => void }) {
  const [dealerId, setDealerId] = useState(String(bill.dealer_id));
  const [date, setDate] = useState(bill.bill_date);
  const [items, setItems] = useState<Item[]>(toItems(bill.items));
  const { err, busy, run } = useSave(onSaved);
  const submit = (e: FormEvent) => { e.preventDefault(); run(() => api('/purchases/' + bill.id, { method: 'PUT', body: { dealer_id: Number(dealerId), bill_date: date, items: cleanItems(items) } })); };
  return (
    <Dialog title={`Edit purchase bill ${bill.bill_no}`} onClose={onClose}>
      <form className="form-col" onSubmit={submit}>
        <Note /><Alert>{err}</Alert>
        <label>Dealer
          <select value={dealerId} onChange={(e) => setDealerId(e.target.value)} required>
            {dealers.map((d) => <option key={d.id} value={d.id}>{d.name} - {d.company} ({kindLabel(d.type)})</option>)}
          </select>
        </label>
        <label>Date<input type="date" max={today()} value={date} onChange={(e) => setDate(e.target.value)} required /></label>
        <ItemsEditor items={items} onChange={setItems} />
        <div className="actions"><button className="btn" disabled={busy || itemsTotal(items) <= 0}>{busy ? 'Saving...' : 'Save correction'}</button><button type="button" className="btn ghost" onClick={onClose}>Cancel</button></div>
      </form>
    </Dialog>
  );
}

export function EditSaleDialog({ bill, onClose, onSaved }: { bill: SaleBill; onClose: () => void; onSaved: () => void }) {
  const [category, setCategory] = useState<Kind>(bill.category);
  const [date, setDate] = useState(bill.bill_date);
  const [items, setItems] = useState<Item[]>(toItems(bill.items));
  const [profit, setProfit] = useState(String(bill.profit));
  const { err, busy, run } = useSave(onSaved);
  const submit = (e: FormEvent) => { e.preventDefault(); run(() => api('/sales/' + bill.id, { method: 'PUT', body: { category, bill_date: date, items: cleanItems(items), profit: profit === '' ? 0 : Number(profit) } })); };
  return (
    <Dialog title={`Edit sale bill ${bill.bill_no}`} onClose={onClose}>
      <form className="form-col" onSubmit={submit}>
        <Note /><Alert>{err}</Alert>
        <label>Goods category</label>
        <Segmented value={category} onChange={setCategory} options={[{ v: 'hardware', l: 'Hardware' }, { v: 'electronic', l: 'Electronic' }]} />
        <label>Date<input type="date" max={today()} value={date} onChange={(e) => setDate(e.target.value)} required /></label>
        <ItemsEditor items={items} onChange={setItems} />
        <label>Profit on this bill (Rs)<input type="number" step="any" value={profit} onChange={(e) => setProfit(e.target.value)} /></label>
        <div className="actions"><button className="btn" disabled={busy || itemsTotal(items) <= 0}>{busy ? 'Saving...' : 'Save correction'}</button><button type="button" className="btn ghost" onClick={onClose}>Cancel</button></div>
      </form>
    </Dialog>
  );
}

export function EditLedgerDialog({ entry, onClose, onSaved }: { entry: LedgerEntry; onClose: () => void; onSaved: () => void }) {
  const credit = entry.type === 'credit';
  const [date, setDate] = useState(entry.entry_date);
  const [items, setItems] = useState<Item[]>(entry.items ? toItems(entry.items) : []);
  const [amount, setAmount] = useState(String(entry.amount));
  const [note, setNote] = useState(entry.note || '');
  const [category, setCategory] = useState<Kind>(entry.sale_category || 'hardware');
  const [profit, setProfit] = useState(String(entry.sale_profit ?? 0));
  const { err, busy, run } = useSave(onSaved);
  const linked = credit && !!entry.sale_bill_no;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const body: any = { entry_date: date, note };
    if (credit) { body.items = cleanItems(items); if (linked) { body.category = category; body.profit = profit === '' ? 0 : Number(profit); } }
    else body.amount = Number(amount);
    run(() => api('/ledger/' + entry.id, { method: 'PUT', body }));
  };
  return (
    <Dialog title={`Edit ${credit ? 'credit' : 'payment'} ${entry.ref_no}`} onClose={onClose}>
      <form className="form-col" onSubmit={submit}>
        <Note /><Alert>{err}</Alert>
        <label>Date<input type="date" max={today()} value={date} onChange={(e) => setDate(e.target.value)} required /></label>
        {credit ? <ItemsEditor items={items} onChange={setItems} /> : <label>Amount received (Rs)<input type="number" min="0" step="any" value={amount} onChange={(e) => setAmount(e.target.value)} required /></label>}
        {linked && (
          <div className="inline-box">
            <p className="muted small" style={{ margin: 0 }}>This credit is also recorded as sale bill {entry.sale_bill_no}. It is corrected together.</p>
            <Segmented value={category} onChange={setCategory} options={[{ v: 'hardware', l: 'Hardware' }, { v: 'electronic', l: 'Electronic' }]} />
            <label>Profit on this sale (Rs)<input type="number" step="any" value={profit} onChange={(e) => setProfit(e.target.value)} /></label>
          </div>
        )}
        <label>Note (optional)<input maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} /></label>
        <div className="actions"><button className="btn" disabled={busy || (credit ? itemsTotal(items) <= 0 : !(Number(amount) > 0))}>{busy ? 'Saving...' : 'Save correction'}</button><button type="button" className="btn ghost" onClick={onClose}>Cancel</button></div>
      </form>
    </Dialog>
  );
}

export function EditCustomerDialog({ customer, onClose, onSaved }: { customer: { id: number; name: string; phone: string; address: string | null }; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ name: customer.name, phone: customer.phone, address: customer.address || '' });
  const { err, busy, run } = useSave(onSaved);
  return (
    <Dialog title="Edit customer" onClose={onClose}>
      <form className="form-col" onSubmit={(e) => { e.preventDefault(); run(() => api('/customers/' + customer.id, { method: 'PUT', body: f })); }}>
        <Note /><Alert>{err}</Alert>
        <div className="cols">
          <label>Name<input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /></label>
          <label>Phone<input inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} required /></label>
          <label>Address<input value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></label>
        </div>
        <div className="actions"><button className="btn" disabled={busy}>{busy ? 'Saving...' : 'Save correction'}</button><button type="button" className="btn ghost" onClick={onClose}>Cancel</button></div>
      </form>
    </Dialog>
  );
}

export function EditDealerDialog({ dealer, onClose, onSaved }: { dealer: Dealer; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ type: dealer.type, name: dealer.name, company: dealer.company, phone: dealer.phone });
  const { err, busy, run } = useSave(onSaved);
  return (
    <Dialog title="Edit dealer" onClose={onClose}>
      <form className="form-col" onSubmit={(e) => { e.preventDefault(); run(() => api('/dealers/' + dealer.id, { method: 'PUT', body: f })); }}>
        <Note /><Alert>{err}</Alert>
        <Segmented value={f.type} onChange={(type) => setF({ ...f, type })} options={[{ v: 'hardware', l: 'Hardware dealer' }, { v: 'electronic', l: 'Electronic dealer' }]} />
        <div className="cols">
          <label>Dealer name<input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /></label>
          <label>Company<input value={f.company} onChange={(e) => setF({ ...f, company: e.target.value })} required /></label>
          <label>Phone number<input inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} required /></label>
        </div>
        <div className="actions"><button className="btn" disabled={busy}>{busy ? 'Saving...' : 'Save correction'}</button><button type="button" className="btn ghost" onClick={onClose}>Cancel</button></div>
      </form>
    </Dialog>
  );
}
