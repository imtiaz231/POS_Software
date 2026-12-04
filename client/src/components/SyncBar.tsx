import { useCallback, useEffect, useState } from 'react';
import { discardOp, getState, kick, listOps, pull, retryFailed, type SyncState } from '../offline/sync';
import type { Op } from '../offline/db';

/* Shows whether the shop is online, and what is waiting to be uploaded after working offline. */
export default function SyncBar() {
  const [s, setS] = useState<SyncState>({ online: true, pending: 0, failed: 0, syncing: false });
  const [ops, setOps] = useState<Op[] | null>(null);
  const refresh = useCallback(() => { getState().then(setS); }, []);
  useEffect(() => {
    refresh();
    window.addEventListener('sync:state', refresh); window.addEventListener('online', refresh); window.addEventListener('offline', refresh);
    const t = setInterval(refresh, 4000);
    return () => { window.removeEventListener('sync:state', refresh); window.removeEventListener('online', refresh); window.removeEventListener('offline', refresh); clearInterval(t); };
  }, [refresh]);
  const open = async () => setOps((await listOps()).filter((o) => o.status === 'failed'));
  const closeAfter = async (fn: () => Promise<unknown> | void) => { await fn(); const rest = (await listOps()).filter((o) => o.status === 'failed'); setOps(rest.length ? rest : null); refresh(); };

  let text = '', cls = 'sync-bar';
  if (!s.online) {
    text = s.pending ? `Offline. ${s.pending} change${s.pending > 1 ? 's' : ''} saved on this device and will upload when the internet returns.` : 'You are offline. You can keep working. Everything is saved on this device and uploads when the internet returns.';
    cls += ' off';
  } else if (s.syncing) { text = 'Uploading your offline changes...'; cls += ' busy'; }
  else if (s.pending) { text = `${s.pending} change${s.pending > 1 ? 's' : ''} waiting to upload.`; cls += ' busy'; }

  return (
    <>
      {text && (
        <div className={cls} role="status">
          <span>{text}</span>
          {s.online && s.pending > 0 && !s.syncing && <button className="link-btn" onClick={() => kick()}>Upload now</button>}
        </div>
      )}
      {s.failed > 0 && (
        <div className="sync-bar bad" role="alert">
          <span>{s.failed} change{s.failed > 1 ? 's' : ''} could not be saved on the server.</span>
          <button className="link-btn" onClick={open}>Review</button>
        </div>
      )}
      {ops && (
        <div className="overlay" onClick={() => setOps(null)}>
          <div className="modal" style={{ maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-bar"><b>Changes that could not be saved</b><button className="btn ghost" onClick={() => setOps(null)}>Close</button></div>
            <div style={{ padding: '1rem', display: 'grid', gap: '.75rem' }}>
              <p className="muted small" style={{ margin: 0 }}>These were made while offline, but the server refused them (for example because the data changed on another device). Remove them, or try again after fixing the cause.</p>
              {ops.map((o) => (
                <div key={o.seq} className="card" style={{ margin: 0, padding: '.75rem' }}>
                  <b>{o.label}</b>
                  <div className="small" style={{ color: 'var(--bad)' }}>{o.error}</div>
                  <div><button className="btn ghost" onClick={() => closeAfter(() => discardOp(o.seq!))}>Remove this change</button></div>
                </div>
              ))}
              <div style={{ display: 'flex', gap: '.5rem', flexWrap: 'wrap' }}>
                <button className="btn" onClick={() => closeAfter(() => retryFailed())}>Try again</button>
                <button className="btn ghost" onClick={() => closeAfter(() => pull())}>Refresh from server</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
