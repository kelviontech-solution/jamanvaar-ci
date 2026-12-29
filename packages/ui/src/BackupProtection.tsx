import React, { useSyncExternalStore } from 'react';
import { Cloud, CloudOff, RefreshCw, ShieldCheck } from 'lucide-react';
import {
  readLocalCopies,
  subscribeLocalCopies,
  exportLocalCopy,
  readProtection,
  subscribeProtection,
  requestDeviceBackup,
  type Copy,
  type Protection
} from '@jamanvaar/sync';

function date(value?: string | number | null) {
  return value ? new Date(value).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'No copy yet';
}
export function protectionLabel({ phase, status, pending }: Protection) {
  if (phase === 'inactive') return 'Device backup inactive';
  if (phase === 'checking') return 'Checking cloud';
  if (phase === 'uploading') return 'Uploading device copy';
  if (phase === 'offline') return 'Offline - backup pending';
  if (phase === 'retry') return 'Backup needs attention';
  if (phase === 'busy') return 'Waiting for checkout';
  if (!status?.device) return 'Waiting for device backup';
  if (status.requested) return 'New device copy requested';
  if (Date.now() - Date.parse(status.device.createdAt) > 86400000) return 'Device copy overdue';
  if ([status.device, status.daily, status.weekly, status.monthly].some((c) => c?.verificationStatus === 'CORRUPT')) return 'Verification failed';
  if (pending) return 'Changes waiting to sync';
  if (!status.next) return 'Cloud schedule paused';
  if (!status.daily || !status.weekly || status.daily.createdAt < status.dailySince || status.weekly.createdAt < status.weeklySince)
    return 'Restaurant backup due';
  if (status.monthlyNext && (!status.monthly || status.monthly.createdAt < (status.monthlySince ?? ''))) return 'Monthly archive due';
  return [status.device, status.daily, status.weekly, ...(status.monthlyNext ? [status.monthly] : [])].every((c) => c?.verificationStatus === 'VERIFIED')
    ? 'Backups verified'
    : 'Saved - verification pending';
}

function Point({ title, copy, next, due }: { title: string; copy?: Copy | null; next?: number | string | null; due?: boolean }) {
  const state = copy?.verificationStatus;
  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 min-w-0">
      <div className="text-xs font-semibold text-slate-600">{title}</div>
      <div className="font-bold text-sm text-jaman-navy mt-1">{date(copy?.createdAt)}</div>
      <div
        className={
          'text-xs mt-1 font-semibold ' + (state === 'CORRUPT' || due ? 'text-amber-800' : state === 'VERIFIED' ? 'text-emerald-700' : 'text-slate-600')
        }
      >
        {state === 'CORRUPT'
          ? 'Verification failed'
          : due
            ? 'Current copy due'
            : state === 'VERIFIED'
              ? 'Verified'
              : copy
                ? 'Awaiting verification'
                : 'Waiting for first copy'}
      </div>
      {next && <div className="mt-2 text-xs text-slate-500">Next backup due {date(next)}</div>}
    </div>
  );
}

export function BackupProtection({ compact = false, admin = false }: { compact?: boolean; admin?: boolean }) {
  const local = useSyncExternalStore(subscribeLocalCopies, readLocalCopies, readLocalCopies);
  const [selected, setSelected] = React.useState(0);
  const [password, setPassword] = React.useState('');
  const [notice, setNotice] = React.useState('');
  const [saving, setSaving] = React.useState(false);
  const chosen = local.copies.includes(selected) ? selected : local.last;
  async function saveLocal() {
    if (!admin || !chosen) return;
    setSaving(true);
    setNotice('');
    try {
      const file = await exportLocalCopy(chosen, password);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([file], { type: 'application/json' }));
      a.download = 'device-recovery-' + chosen + '.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
      setNotice('Keep the recovery passphrase separately. This file needs the SQLite recovery tool.');
    } catch {
      setNotice('Could not export the local copy. Check your selection and try again.');
    } finally {
      setPassword('');
      setSaving(false);
    }
  }
  const state = useSyncExternalStore(subscribeProtection, readProtection, readProtection);
  const { phase, status, pending, nextCheck } = state;
  const label = protectionLabel(state);
  const Icon = phase === 'offline' ? CloudOff : label === 'Backups verified' ? ShieldCheck : Cloud;
  const good = !local.message && !!local.last && label === 'Backups verified';
  const warning = !good && !['checking', 'uploading'].includes(phase) && !label.startsWith('Saved');
  const badge = (
    <div role="status" className={'flex items-center gap-2 text-xs font-bold ' + (warning ? 'text-amber-800' : good ? 'text-emerald-700' : 'text-slate-600')}>
      <Icon size={16} />
      {local.message || (label === 'Backups verified' && !local.last) ? 'Local copy unconfirmed / ' + label : label}
    </div>
  );
  if (compact) return badge;
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
      <div className="flex flex-wrap gap-3 items-center justify-between">
        <div>
          <h3 className="font-bold text-base text-jaman-navy mb-1">Automatic backups</h3>
          {badge}
        </div>
        {phase !== 'inactive' && (
          <button
            type="button"
            disabled={['checking', 'uploading', 'offline'].includes(phase)}
            onClick={requestDeviceBackup}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold text-white bg-emerald-700 disabled:opacity-50"
          >
            <RefreshCw size={14} />
            Back up now
          </button>
        )}
      </div>
      <p className="text-xs leading-relaxed text-slate-600">
        {phase === 'inactive'
          ? 'Open an activated branch and sign in to enable device copies. Restaurant backups run separately in the cloud.'
          : phase === 'offline'
            ? 'Keep this device and its local data intact. We will retry when the internet returns. Times shown are the last known cloud status.'
            : phase === 'busy'
              ? 'Checkout comes first. We will try again shortly.'
              : state.message ||
                'This device uploads a recovery copy once every 24 hours while online. Missed copies upload when you reconnect. Orders sync separately.'}
      </p>
      {phase !== 'inactive' && (
        <div className="rounded-xl border border-slate-200 p-3 text-xs space-y-2">
          <strong>Hourly recovery on this device</strong>
          <p>{local.last ? 'Last saved ' + date(local.last) + ' / Next backup upload ' + date(local.last + 3600000) : 'No recent local copy confirmed.'}</p>
          <p>
            {local.message ||
              'Hourly copies stay for 48 hours, closing copies for 7 days and pre-update copies for 30 days. Clearing device storage removes them.'}
          </p>
          {chosen && (
            <details>
              <summary className="cursor-pointer">View local history ({local.copies.length})</summary>
              <ul className="max-h-40 overflow-auto">
                {local.copies.map((t) => (
                  <li key={t}>
                    {date(t)} / {local.labels?.[t]?.closing ? 'Day closed ' : ''}
                    {local.labels?.[t]?.update ? 'Before update' : !local.labels?.[t]?.closing ? 'Hourly' : ''}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {admin && chosen && (
            <details>
              <summary className="cursor-pointer">Export a local recovery file</summary>
              <div className="flex flex-wrap gap-2 mt-2">
                <select aria-label="Local recovery time" value={chosen} onChange={(e) => setSelected(Number(e.target.value))}>
                  {local.copies.map((t) => (
                    <option key={t} value={t}>
                      {date(t)}
                    </option>
                  ))}
                </select>
                <input
                  type="password"
                  autoComplete="new-password"
                  aria-label="New recovery passphrase"
                  placeholder="New passphrase (12+ characters)"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  maxLength={1024}
                />
                <button type="button" disabled={password.length < 12 || saving} onClick={saveLocal}>
                  {saving ? 'Preparing...' : 'Download encrypted file'}
                </button>
              </div>
              <p role="status">{notice}</p>
            </details>
          )}
        </div>
      )}
      {(phase === 'retry' || phase === 'offline') && nextCheck && <p className="text-xs font-semibold text-amber-800">Next retry {date(nextCheck)}</p>}
      {status && (
        <>
          {admin && (status.offsite === false || status.encryptionEnabled === false) && (
            <p className="rounded-lg bg-amber-50 text-amber-900 p-3 text-xs">
              {status.offsite === false ? 'Copies are on the API server only. ' : ''}
              {status.encryptionEnabled === false ? 'Server backup encryption is off. ' : ''}Contact your platform administrator about storage protection.
            </p>
          )}
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Point title={status.device?.sourceKind === 'DEVICE_SQLITE' ? 'Device recovery' : 'Device business data'} copy={status.device} next={nextCheck} />
            <Point
              title="Daily restaurant copy"
              copy={status.daily}
              next={status.next}
              due={!!status.next && (!status.daily || status.daily.createdAt < status.dailySince)}
            />
            <Point
              title="Weekly archive"
              copy={status.weekly}
              next={status.weeklyNext}
              due={!!status.weeklyNext && (!status.weekly || status.weekly.createdAt < status.weeklySince)}
            />
            {status.monthlyNext && (
              <Point
                title="Monthly archive"
                due={!status.monthly || status.monthly.createdAt < (status.monthlySince ?? '')}
                copy={status.monthly}
                next={status.monthlyNext}
              />
            )}
          </div>
          <div className="flex flex-wrap justify-between gap-2 text-xs text-slate-600">
            <span>
              {pending === undefined ? 'Sync status unknown' : pending === 0 ? 'No pending order sync tasks' : pending + ' order sync tasks pending or failed'}
            </span>
            <span>Times shown on this device / Schedule follows {status.timezone}</span>
          </div>
        </>
      )}
    </section>
  );
}
