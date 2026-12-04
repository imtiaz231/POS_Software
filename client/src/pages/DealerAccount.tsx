import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api';
import { Alert, Badge, fmt, fmtDate, kindLabel, Stat } from '../ui';
import { prepareImage } from '../imageUtil';
import ItemsEditor, { cleanItems, emptyItem, Item, itemsTotal } from '../components/ItemsEditor';
import { BillModal, ItemsList, ReportModal } from '../components/BillModal';
import { EditDealerDialog, EditPurchaseDialog } from '../components/EditDialogs';
import type { Dealer, PurchaseBill } from '../types';

/* A dealer's own page: upload a new bill for this dealer, and see every bill ever bought from them (like a customer's account). */
export default function DealerAccount() {
  const { id } = useParams();
  const did = Number(id);
  const [dealer, setDealer] = useState<Dealer | null | undefined>(undefined);
  const [dealers, setDealers] = useState<Dealer[]>([]);
  const [rows, setRows] = useState<PurchaseBill[]>([]);
  const [totals, setTotals] = useState({ count: 0, total: 0, hardware: 0, electronic: 0 });
  const [flt, setFlt] = useState({ from: '', to: '' });
  const [next, setNext] = useState({ bill_no: '', date: '' });
  const [items, setItems] = useState<Item[]>([emptyItem()]);
  const [photo, setPhoto] = useState<File | null>(null); const [preview, setPreview] = useState('');
  const [err, setErr] = useState(''); const [ok, setOk] = useState(''); const [busy, setBusy] = useState(false);
  const [viewId, setViewId] = useState<number | null>(null); const [editId, setEditId] = useState<number | null>(null);
  const [editDealer, setEditDealer] = useState(false); const [report, setReport] = useState(false);
  const view = rows.find((r) => r.id === viewId) || null;
  const editing = rows.find((r) => r.id === editId) || null;

  const load = useCallback(async () => {
    const list: Dealer[] = await api('/dealers'); setDealers(list); setDealer(list.find((d) => d.id === did) || null);
    const q = new URLSearchParams({ dealer_id: String(did) });
    if (flt.from) q.set('from', flt.from); if (flt.to) q.set('to', flt.to);
    const d = await api('/purchases?' + q); setRows(d.rows); setTotals(d.totals);
    api('/purchases/next').then(setNext);
  }, [did, flt]);
  useEffect(() => { load().catch((e) => setErr(e.message)); }, [load]);
  useEffect(() => {
    if (!photo) { setPreview(''); return; }
    const u = URL.createObjectURL(photo); setPreview(u);
    return () => URL.revokeObjectURL(u);
  }, [photo]);

  const pickPhoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]; e.target.value = '';
    if (!f) return;
    if (!f.type.startsWith('image/')) { setErr('Please choose a photo (image file) of the bill.'); return; }
    setErr(''); setPhoto(await prepareImage(f));
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(''); setOk(''); setBusy(true);
    try {
      const fd = new FormData();
      fd.set('dealer_id', String(did)); fd.set('items', JSON.stringify(cleanItems(items)));
      if (photo) fd.set('bill_image', photo);
      const r = await api('/purchases', { form: fd });
      setOk(`Bill ${r.bill_no} saved (${fmt(r.total)})${r.has_image ? ' with the bill photo' : ''}`);
      setItems([emptyItem()]); setPhoto(null); await load();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  if (dealer === undefined) return err ? <Alert>{err}</Alert> : <p className="muted">Loading...</p>;
  if (dealer === null) return <><p><Link to="/dealers">&larr; All dealers</Link></p><Alert>This dealer was not found.</Alert></>;

  return (
    <>
      <p><Link to="/dealers">&larr; All dealers</Link></p>
      <h1>{dealer.name} <span className="muted small">{dealer.company}</span></h1>
      <p className="muted">{dealer.phone} | <Badge tone={dealer.type === 'hardware' ? 'warn' : 'ok'}>{kindLabel(dealer.type)} dealer</Badge></p>

      <div className="toolbar" style={{ marginBottom: '1rem' }}>
        <a className="btn ghost" href={`tel:${dealer.phone}`}>Call</a>
        <button className="btn ghost" onClick={() => setEditDealer(true)}>Edit dealer</button>
        <button className="btn ghost" onClick={() => setReport(true)}>View / Print history</button>
      </div>

      <div className="grid">
        <Stat label="Total purchased" value={fmt(totals.total)} tone="accent" sub={`${totals.count} bills`} />
        <Stat label="Next bill no" value={next.bill_no || '...'} />
      </div>

      <form className="card" onSubmit={submit}>
        <h2>Upload a new bill from {dealer.name}</h2>
        <div className="meta"><span>Bill no: <b>{next.bill_no || '...'}</b> (auto)</span><span>Date: <b>{fmtDate(next.date)}</b> (auto)</span></div>
        <Alert>{err}</Alert><Alert tone="ok">{ok}</Alert>
        <ItemsEditor items={items} onChange={setItems} />
        <div className="photo-pick">
          <label>Photo of the supplier's bill (optional)</label>
          <div className="actions">
            <label className="btn ghost sm file-btn">Take or choose photo<input type="file" accept="image/*" hidden onChange={pickPhoto} /></label>
            {photo && <button type="button" className="btn ghost sm danger" onClick={() => setPhoto(null)}>Remove photo</button>}
          </div>
          {photo && <span className="muted small">{photo.name} ({(photo.size / 1048576).toFixed(1)} MB)</span>}
          {preview && <img className="photo-preview" src={preview} alt="Preview of the bill photo" />}
        </div>
        <button className="btn" disabled={busy || itemsTotal(items) <= 0}>{busy ? 'Saving...' : 'Save purchase bill'}</button>
      </form>

      <h2>Bill history</h2>
      <div className="filters">
        <label>From<input type="date" value={flt.from} onChange={(e) => setFlt({ ...flt, from: e.target.value })} /></label>
        <label>To<input type="date" value={flt.to} onChange={(e) => setFlt({ ...flt, to: e.target.value })} /></label>
      </div>
      <div className="table-wrap cards">
        <table className="responsive">
          <thead><tr><th>Date</th><th>Bill no</th><th>Items</th><th className="r">Total bill</th><th /></tr></thead>
          <tbody>
            {rows.map((b) => (
              <tr key={b.id}>
                <td data-label="Date" className="nowrap">{fmtDate(b.bill_date)}</td>
                <td data-label="Bill no" className="nowrap"><div className="cell-stack"><b>{b.bill_no}</b><div className="small"><Badge tone={b.has_image ? 'ok' : 'mute'}>{b.has_image ? 'Photo attached' : 'No photo'}</Badge></div></div></td>
                <td data-label="Items"><ItemsList items={b.items} /></td>
                <td data-label="Total bill" className="r"><b>{fmt(b.total)}</b></td>
                <td className="r nowrap"><button className="btn ghost sm" onClick={() => setViewId(b.id)}>View</button>{' '}<button className="btn ghost sm" onClick={() => setEditId(b.id)}>Edit</button></td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={5} className="empty">No bills from this dealer yet. Upload the first one above.</td></tr>}
          </tbody>
          {!!rows.length && <tfoot><tr><td colSpan={3}>Total ({totals.count} bills)</td><td className="r">{fmt(totals.total)}</td><td /></tr></tfoot>}
        </table>
      </div>

      {view && <BillModal type="purchase" bill={view} onClose={() => setViewId(null)} onChanged={load} onEdit={() => { setViewId(null); setEditId(view.id); }} />}
      {editing && <EditPurchaseDialog bill={editing} dealers={dealers} onClose={() => setEditId(null)} onSaved={() => { setEditId(null); load(); }} />}
      {editDealer && <EditDealerDialog dealer={dealer} onClose={() => setEditDealer(false)} onSaved={() => { setEditDealer(false); load(); }} />}
      {report && (
        <ReportModal
          title={`Dealer history - ${dealer.name}`} onClose={() => setReport(false)}
          filters={`${dealer.name} (${dealer.company}) | ${dealer.phone}  |  Date: ${flt.from || flt.to ? `${flt.from ? fmtDate(flt.from) : 'start'} to ${flt.to ? fmtDate(flt.to) : 'today'}` : 'all dates'}`}
          columns={[{ label: 'Date' }, { label: 'Bill no' }, { label: 'Items' }, { label: 'Total bill', right: true }]}
          rows={rows.map((b) => [fmtDate(b.bill_date), b.bill_no, <ItemsList items={b.items} />, fmt(b.total)])}
          footer={[`Total (${totals.count} bills)`, '', '', fmt(totals.total)]}
          summary={[['Total purchased from this dealer', fmt(totals.total)]]}
        />
      )}
    </>
  );
}
