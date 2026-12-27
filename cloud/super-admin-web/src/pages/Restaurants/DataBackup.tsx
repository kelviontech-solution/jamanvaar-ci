import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import type { Backup } from '../../api/types';
import type { Health } from '../Backups/RecoveryPanel';
import './data-backup.css';

type RecordsView = {
  sections: { key: string; label: string; count: number }[];
  key: string;
  columns: string[];
  rows: string[][];
  total: number;
  offset: number;
};
const base = '/api/v1/platform/backups/';
const date = (s?: string) => (s ? new Date(s).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : 'No record');
function Records({ id, restaurant }: { id: string; restaurant: string }) {
  const [view, setView] = useState<RecordsView>();
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [request, setRequest] = useState({ section: 'CUSTOMER', q: '', offset: 0 });
  useEffect(() => {
    let current = true;
    setView(undefined);
    setError('');
    api
      .post<RecordsView>(base + id + '/records/' + restaurant, request)
      .then((v) => {
        if (current) setView(v);
      })
      .catch(() => {
        if (current) setError('Unable to read this snapshot. Verify it or choose another cloud copy.');
      });
    return () => {
      current = false;
    };
  }, [id, restaurant, request]);
  async function download(format: string) {
    try {
      const file = await api.download(base + id + '/report/' + format);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(file.blob);
      a.download = file.filename || id + (format === 'csv' ? '.csv' : '.json.gz.enc');
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    } catch {
      setError('Download failed. Check the snapshot and your access.');
    }
  }
  return (
    <>
      <div className="db-row">
        <h3>Saved records</h3>
        <button onClick={() => download('csv')}>Download CSV</button>
        <button onClick={() => download('encrypted')}>Encrypted recovery file</button>
      </div>
      <p>Counts reflect this copy only. Unsynced device changes may be missing. Recovery files require the original server key.</p>
      {error && <p role="alert">{error}</p>}
      {!view && !error && <p role="status">Checking snapshot and loading records...</p>}
      {view && (
        <>
          <div className="db-grid">
            {view.sections.map((s) => (
              <button
                key={s.key}
                aria-pressed={s.key === view.key}
                onClick={() => {
                  setSearch('');
                  setRequest({ section: s.key, q: '', offset: 0 });
                }}
              >
                {s.label}
                <strong>{s.count.toLocaleString('en-IN')}</strong>
              </button>
            ))}
          </div>
          <form
            className="db-row"
            onSubmit={(e) => {
              e.preventDefault();
              setRequest({ ...request, q: search, offset: 0 });
            }}
          >
            <input
              aria-label="Search saved records"
              placeholder="Search this section"
              value={search}
              maxLength={120}
              onChange={(e) => setSearch(e.target.value)}
            />
            <button>Search</button>
            {request.q && (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setRequest({ ...request, q: '', offset: 0 });
                }}
              >
                Clear
              </button>
            )}
          </form>
          {view.total ? (
            <>
              <div className="db-scroll">
                <table className="data-table">
                  <thead>
                    <tr>
                      {view.columns.map((c) => (
                        <th key={c}>{c}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {view.rows.map((row, i) => (
                      <tr key={i}>
                        {row.map((cell, j) => (
                          <td key={j}>{cell || '-'}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="db-row">
                {view.offset + 1}-{view.offset + view.rows.length} of {view.total}
                <button disabled={!view.offset} onClick={() => setRequest({ ...request, offset: view.offset - 30 })}>
                  Previous
                </button>
                <button disabled={view.offset + 30 >= view.total} onClick={() => setRequest({ ...request, offset: view.offset + 30 })}>
                  Next
                </button>
              </div>
            </>
          ) : (
            <p>
              {request.q
                ? 'No matches. Clear the search to see all records.'
                : 'No records in this section. Check device sync before assuming the restaurant has no data.'}
            </p>
          )}
        </>
      )}
    </>
  );
}

export function DataBackup({ id, backups, write }: { id: string; backups: Backup[]; write: boolean }) {
  const [health, setHealth] = useState<Health>();
  const [issue, setIssue] = useState('');
  const [chosen, setChosen] = useState('');
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true;
    setIssue('');
    api
      .get<Health[]>(base + 'health/' + id)
      .then((rows) => {
        if (active) setHealth(rows.find((r) => r.id === id));
      })
      .catch(() => {
        if (active) setIssue('Could not refresh device and schedule information.');
      });
    return () => {
      active = false;
    };
  }, [id, reload, backups]);
  const copies = backups.filter(
    (b) => !b.device && (!b.sourceKind || b.sourceKind === 'CLOUD') && b.status === 'COMPLETED' && b.verificationStatus !== 'CORRUPT'
  );
  const copy = copies.find((b) => b.id === chosen) ?? copies[0];
  return (
    <section className="db-overview">
      <div className="db-row">
        <h2>Data backup</h2>
        <button onClick={() => setReload((x) => x + 1)}>Refresh health</button>
      </div>
      {issue && <p role="alert">{issue}</p>}
      {health && (
        <>
          <div className="db-grid">
            <div>
              Cloud copies<strong>{health.protected ? 'Verified' : 'Check backup'}</strong>
            </div>
            <div>
              Last daily<strong>{date(health.last)}</strong>
            </div>
            <div>
              Next daily<strong>{date(health.next)}</strong>
            </div>
            <div>
              Storage<strong>{health.offsite == null ? 'Unknown' : health.offsite ? 'Off-site configured' : 'Server disk only'}</strong>
            </div>
            <div>
              Weekly archive<strong>{date(health.weekly)}</strong>
            </div>
            <div>
              Latest daily restore test<strong>{health.tested ? 'Passed' : 'No passing test'}</strong>
            </div>
          </div>
          {health.alerts.length > 0 && <p role="alert">{health.alerts.join(' - ')}</p>}
          <details open={health.alerts.length > 0}>
            <summary>Device sync and uploads ({health.devices.length})</summary>
            <div className="db-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Device</th>
                    <th>Last sync</th>
                    <th>Local recovery</th><th>Day closed</th><th>Cloud upload</th>
                    <th>Pending</th>
                    <th>Issue</th>
                  </tr>
                </thead>
                <tbody>
                  {health.devices.map((d) => (
                    <tr key={d.id}>
                      <td>{d.name || d.type}</td>
                      <td>{date(d.lastSyncAt)}</td>
                      <td>{d.localRecoveryIssue?'Check device':date(d.lastLocalRecoveryAt)}</td><td>{date(d.lastClosingRecoveryAt)}</td><td>{date(d.lastBackupAt)}</td>
                      <td>{d.backupPending ?? 'Unknown'}</td>
                      <td>{d.backupIssue || 'None reported'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </>
      )}
      {write && copy ? (
        <>
          <label className="db-row">
            Browse cloud copy
            <select value={copy.id} onChange={(e) => setChosen(e.target.value)}>
              {copies.map((c) => (
                <option key={c.id} value={c.id}>
                  {date(c.createdAt)} - {c.cadence || c.method} - {c.id.slice(0, 8)}
                </option>
              ))}
            </select>
          </label>
          <Records key={copy.id} id={copy.id} restaurant={id} />
        </>
      ) : (
        <p>{write ? 'No readable cloud copy yet.' : 'Viewing customer records requires backup download access.'}</p>
      )}
    </section>
  );
}
