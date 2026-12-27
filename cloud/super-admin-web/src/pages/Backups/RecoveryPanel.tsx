import { Link } from 'react-router-dom';
import { useState } from 'react';
import { Button } from '../../components/ui';

export type Schedule = { hour: number; weekday: number; hourly: boolean; monthly: boolean };
export type Health = {
  offsite?: boolean;
  timezone: string;
  policy: Schedule;
  defaultPolicy: Schedule;
  custom: boolean;
  weekly?: string;
  weeklyNext?: string;
  weeklyVerified: boolean;
  devices: {
    id: string;
    name: string | null;
    type: string;
    branchId: string | null;
    lastSeenAt?: string;
    lastSyncAt?: string;
    lastBackupAt?: string;
    lastLocalRecoveryAt?: string;
    lastClosingRecoveryAt?: string;
    localRecoveryIssue?: boolean;
    backupIssue?: 'SIZE' | 'CAPTURE' | 'UPLOAD' | null;
    backupPendingSince?: string;
    backupPending?: number;
    backupCheckedAt?: string;
    backupRequestedAt?: string;
    backups: { verificationStatus: string; status: string; sourceKind: string }[];
  }[];
  id: string;
  name: string;
  deletedAt?: string;
  deletedBy?: string;
  finalId?: string;
  expires?: string;
  finalVerified: boolean;
  branches: { id: string; name: string }[];
  last?: string;
  verified?: string;
  passed?: string;
  next?: string;
  protected: boolean;
  tested: boolean;
  alerts: string[];
  bytes: number;
  month: number;
  previousMonth: number;
};
export type ExportReport = {
  id: string;
  state: string;
  total: number;
  processed: number;
  expiresAt: number;
  issues: { id: string; name: string; status: string; reason: string }[];
};
export type Change = { group: string; previous: number; current: number; changes: { change: string; id: string }[] };
const date = (d?: string) =>
  d ? new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : 'None';
const size = (n: number) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.ceil(n / 1024) + ' KB');

export function RecoveryPanel({ rows, choose }: { rows: Health[]; choose: (id: string) => void }) {
  const [tab, setTab] = useState('Active');
  const [query, setQuery] = useState('');
  const active = rows.filter((r) => !r.deletedAt);
  const groups: Record<string, Health[]> = {
    Active: active,
    'Needs attention': active.filter((r) => r.alerts.length || !r.protected),
    Protected: active.filter((r) => r.protected && !r.alerts.length),
    Overdue: active.filter((r) => r.alerts.some((x) => x.toLowerCase().includes('overdue'))),
    Failed: active.filter((r) => r.alerts.some((a) => a.includes('failed'))),
    'Restore tested': active.filter((r) => r.tested),
    Deleted: rows.filter((r) => r.deletedAt)
  };
  const visible = groups[tab].filter((r) => r.name.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <section className="recovery-panel">
      <h3>Recovery readiness</h3>
      <div className="recovery-counts">
        {Object.entries(groups).map(([key, list]) => (
          <button key={key} aria-pressed={key === tab} onClick={() => setTab(key)}>
            {key}
            <strong>{list.length}</strong>
          </button>
        ))}
      </div>
      <p>
        Protected means daily and weekly copies are verified and no alerts are open. Restore tested refers to the latest daily copy. Deleted accounts are listed
        separately.
      </p>
      <input aria-label="Find restaurant" placeholder="Find restaurant" value={query} onChange={(e) => setQuery(e.target.value)} />
      <div className="recovery-scroll">
        <table>
          <thead>
            <tr>
              <th>Restaurant</th>
              <th>Readiness</th>
              <th>Local copies</th>
              <th>Daily / next due</th>
              <th>Weekly archive</th>
              <th>Verified / test passed</th>
              <th>Retained storage</th>
              <th>History</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((r) => (
              <tr key={r.id}>
                <td>
                  <strong>{r.name}</strong>
                  <small>
                    {r.devices?.length ?? 0} active {r.devices?.length === 1 ? 'terminal' : 'terminals'}
                  </small>
                  {r.deletedAt && (
                    <details>
                      <summary>Deleted {date(r.deletedAt)}</summary>Administrator {r.deletedBy || 'unknown'}
                      <br />
                      Final snapshot {r.finalId || 'unavailable'}
                      <br />
                      Expires {date(r.expires)}
                      <br />
                      {r.finalVerified && r.expires && Date.parse(r.expires) > Date.now() ? 'Verified · preview required' : 'No verified final copy'}
                    </details>
                  )}
                </td>
                <td>
                  {r.alerts.length ? (
                    <span className="recovery-warning">{r.alerts.join(' / ')}</span>
                  ) : r.protected ? (
                    'Protected'
                  ) : r.last ? (
                    'Review snapshot'
                  ) : (
                    'No snapshot'
                  )}
                  <small>{r.tested ? 'Latest test passed' : 'No passing test on latest'}</small>
                </td>
                <td>
                  {r.devices?.length
                    ? r.devices.map((d) => (
                        <small key={d.id}>
                          {d.name || d.type} / {d.localRecoveryIssue ? 'Check device' : d.lastLocalRecoveryAt ? date(d.lastLocalRecoveryAt) : 'Not reported'}
                        </small>
                      ))
                    : 'No terminals'}
                </td>
                <td>
                  {date(r.last)}
                  <small>{r.next ? 'Due ' + date(r.next) : 'No schedule'}</small>
                </td>
                <td>
                  {date(r.weekly)}
                  <small>{r.weeklyVerified ? 'Verified' : 'No verified archive'}</small>
                </td>
                <td>
                  {date(r.verified)}
                  <small>{r.passed ? 'Passed ' + date(r.passed) : 'No pass in 90 days'}</small>
                </td>
                <td>
                  {size(r.bytes)}
                  <small>
                    Last 30d {size(r.month)} / prior {size(r.previousMonth)}
                  </small>
                </td>
                <td>
                  {!r.deletedAt && (
                    <div style={{ display: 'flex', gap: 10 }}>
                      <Link to={'/restaurants/' + r.id + '?tab=backups'}>View data</Link>
                      <Link to={'/restaurants/' + r.id + '?tab=reports'}>Analytics</Link>
                    </div>
                  )}
                  <Button variant="ghost" size="sm" onClick={() => choose(r.id)}>
                    Timeline
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!visible.length && <p>No restaurants match this view.</p>}
      </div>
    </section>
  );
}

export function ExportSummary({ report, busy, retry, save }: { report: ExportReport; busy: boolean; retry: () => void; save: () => void }) {
  const { state, total, processed, issues, expiresAt } = report;
  return (
    <section className="recovery-panel" aria-live="polite">
      <h3>PDF export · {state}</h3>
      {state === 'Building' && <progress max={total || 1} value={processed} />}
      <p>
        {total} requested · {processed - issues.length} PDF{processed - issues.length === 1 ? '' : 's'} · {issues.length} exceptions
      </p>
      {state === 'Ready' && (
        <>
          <p>Check manifest.csv for each result. Download expires at {new Date(expiresAt).toLocaleTimeString()}.</p>
          <Button disabled={busy} variant="ghost" onClick={save}>
            Download ZIP
          </Button>
          {!!issues.length && (
            <Button disabled={busy} variant="accent" onClick={retry}>
              Retry failed exports
            </Button>
          )}
        </>
      )}
      {state === 'Failed' && <p role="alert">Archive creation failed. Start a new export.</p>}
      <div className="recovery-scroll">
        {issues.map((x) => (
          <p key={x.id}>
            <strong>
              {x.name} · {x.status}
            </strong>{' '}
            {x.reason}
          </p>
        ))}
      </div>
    </section>
  );
}
