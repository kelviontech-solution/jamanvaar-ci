import { useState } from 'react';
import { api } from '../../api/client';
import { Button } from '../../components/ui';
import type { Health, Schedule } from './RecoveryPanel';

const date = (d?: string) =>
  d ? new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'No report';
const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export function BackupControls({
  rows,
  write,
  reload,
  timeline
}: {
  rows: Health[];
  write: boolean;
  reload: () => Promise<unknown>;
  timeline: (id: string, device: string) => void;
}) {
  const [target, setTarget] = useState('default');
  const restaurant = rows.find((r) => r.id === target);
  const [edit, setEdit] = useState<Schedule>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [query, setQuery] = useState('');
  const [attention, setAttention] = useState(false);
  const schedule = edit ?? restaurant?.policy ?? rows[0]?.defaultPolicy;
  if (!schedule) return null;
  const devices = rows.filter((r) => !r.deletedAt).flatMap((r) => r.devices.map((d) => ({ r, d })));
  const results = devices.flatMap(({ r, d }) => {
    if (![r.name, d.name, d.type, d.id].join(' ').toLowerCase().includes(query.toLowerCase())) return [];
    const copy = d.backups[0];
    const issues: string[] = [];
    if (d.backupIssue)
      issues.push(
        { SIZE: 'Over 20 MB upload limit', CAPTURE: 'Device copy failed', UPLOAD: 'Upload not confirmed' }[d.backupIssue]
      );
    if (copy?.status === 'FAILED') issues.push('Upload failed');
    if (copy?.verificationStatus === 'CORRUPT') issues.push('Verification failed');
    if (d.backupRequestedAt) issues.push('Queued since ' + date(d.backupRequestedAt));
    if (!d.backupCheckedAt || Date.now() - Date.parse(d.backupCheckedAt) > 1800000) issues.push('No recent check');
    if (!d.lastBackupAt) issues.push('Waiting for first upload');
    else if (Date.now() - Date.parse(d.lastBackupAt) > 86400000) issues.push('Device copy overdue');
    if (d.backupPending) issues.push(d.backupPendingSince ? 'Sync pending since ' + date(d.backupPendingSince) : 'Sync pending');
    return attention && !issues.length ? [] : [{ r, d, copy, issue: issues.join(' / ') }];
  });
  async function submit(route: string, body: unknown, success: string) {
    setBusy(true);
    setMessage('');
    try {
      await api.post('/api/v1/platform/backups/' + route, body);
      await reload();
      setEdit(undefined);
      setMessage(success);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : 'Please retry');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="recovery-panel">
      <details>
        <summary>
          <strong>Device backups</strong> / {devices.length} active terminals
        </summary>
        <p>
          Device copies cover local records. A queued request completes only after the device uploads a new copy. Offline
          terminals pick it up when the app reconnects.
        </p>
        <div className="recovery-tools">
          <input
            aria-label="Find a device"
            placeholder="Restaurant or terminal"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <label>
            <input type="checkbox" checked={attention} onChange={(e) => setAttention(e.target.checked)} /> Needs attention
          </label>
          <Button size="sm" variant="ghost" onClick={() => void reload()}>
            Refresh
          </Button>
        </div>
        <div className="recovery-scroll">
          <table>
            <thead>
              <tr>
                <th>Restaurant / branch</th>
                <th>Terminal</th>
                <th>Last sync / pending</th>
                <th>Last upload</th>
                <th>Backup status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {results.map(({ r, d, copy, issue }) => {
                return (
                  <tr key={d.id}>
                    <td>
                      {r.name}
                      <small>{r.branches.find((b) => b.id === d.branchId)?.name ?? 'Restaurant'}</small>
                    </td>
                    <td>
                      {d.name || d.type}
                      <small>
                        {d.type} / {d.id.slice(0, 8)}
                      </small>
                    </td>
                    <td>
                      {date(d.lastSyncAt)}
                      <small>{d.backupPending ?? 'Unknown'} pending at last check</small>
                    </td>
                    <td>
                      {date(d.lastBackupAt)}
                      <small>{copy?.sourceKind === 'DEVICE_SQLITE' ? 'SQLite recovery' : copy ? 'Device data' : ''}</small>
                    </td>
                    <td>
                      {issue ? (
                        <span className="recovery-warning">{issue}</span>
                      ) : copy?.verificationStatus === 'VERIFIED' ? (
                        'Verified'
                      ) : (
                        'Awaiting verification'
                      )}
                      <small>Checked {date(d.backupCheckedAt)}</small>
                    </td>
                    <td>
                      <Button size="sm" variant="ghost" onClick={() => timeline(r.id, d.id)}>
                        History
                      </Button>
                      {write && (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busy || !!d.backupRequestedAt}
                          onClick={() =>
                            submit('devices/' + d.id + '/request', {}, 'Backup requested. Refresh to check for an upload.')
                          }
                        >
                          Request backup
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!results.length && <p>No matching terminals.</p>}
        </div>
      </details>
      <details>
        <summary>
          <strong>Automatic schedule</strong> / Daily and weekly protection
        </summary>
        <p>
          Daily copies are retained for 30 days and weekly archives for 90 days. The scheduler checks every 15 minutes. Times
          follow {restaurant?.timezone ?? 'each restaurant timezone'}.
        </p>
        <div className="recovery-tools">
          <select
            aria-label="Schedule scope"
            disabled={busy}
            value={target}
            onChange={(e) => {
              setTarget(e.target.value);
              setEdit(undefined);
              setMessage('');
            }}
          >
            <option value="default">Fleet default</option>
            {rows
              .filter((r) => !r.deletedAt)
              .map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                  {r.custom ? ' (custom)' : ''}
                </option>
              ))}
          </select>
          <label>
            After closing{' '}
            <select
              disabled={!write || busy}
              value={schedule.hour}
              onChange={(e) => setEdit({ ...schedule, hour: Number(e.target.value) })}
            >
              {Array.from({ length: 24 }, (_, i) => (
                <option key={i} value={i}>
                  {String(i).padStart(2, '0')}:00
                </option>
              ))}
            </select>
          </label>
          <label>
            Weekly{' '}
            <select
              disabled={!write || busy}
              value={schedule.weekday}
              onChange={(e) => setEdit({ ...schedule, weekday: Number(e.target.value) })}
            >
              {weekdays.map((v, i) => (
                <option key={v} value={i}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <label>
            <input
              type="checkbox"
              disabled={!write || busy}
              checked={schedule.hourly}
              onChange={(e) => setEdit({ ...schedule, hourly: e.target.checked })}
            />{' '}
            Hourly / 48 hours
          </label>
          <label>
            <input
              type="checkbox"
              disabled={!write || busy}
              checked={schedule.monthly}
              onChange={(e) => setEdit({ ...schedule, monthly: e.target.checked })}
            />{' '}
            Month start / 365 days
          </label>
          {write && (
            <Button
              variant="accent"
              disabled={!edit || busy}
              onClick={() => submit('schedule/' + target, { policy: schedule }, 'Schedule saved.')}
            >
              Save schedule
            </Button>
          )}
          {write && restaurant?.custom && (
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => submit('schedule/' + target, { policy: null }, 'Fleet schedule restored.')}
            >
              Use fleet default
            </Button>
          )}
        </div>
      </details>
      {message && <p role="status">{message}</p>}
    </section>
  );
}
