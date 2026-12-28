import { BackupProtection } from '@jamanvaar/ui';
import React, { useEffect, useState } from 'react';
import { db } from '@jamanvaar/database';
import { Download, Upload, AlertTriangle, CloudUpload, Cloud } from 'lucide-react';
import {
  isCloudConnected,
  isCloudLoggedIn,
  uploadCloudBackup,
  fetchCloudBackups,
  CloudApiError,
  type CloudBackupSummary
} from '../../cloud/cloudClient';

// Were one shared, unscoped key for both destinations: the reminder couldn't say whether the
// last protection was a verified cloud upload or just a file saved to this device's downloads
// folder, and carried no restaurant/outlet identity, so a reused browser profile could show a
// different restaurant's old reminder as if it were this one's (A06).
const LAST_LOCAL_EXPORT_KEY_PREFIX = 'jamanvaar_pos_admin_last_local_export_at:';
/** Bump this if the exported shape changes incompatibly. RestoreModal checks a file against this. */
export const BACKUP_SCHEMA_VERSION = 'JAMANVAAR_POS_BACKUP_V1';

function backupScopeKey(): string {
  return `${db.restaurant?.id ?? 'unknown'}:${db.outlet?.id ?? 'unknown'}`;
}

function readTimestamp(prefix: string): Date | null {
  try {
    const raw = localStorage.getItem(prefix + backupScopeKey());
    return raw ? new Date(raw) : null;
  } catch {
    return null;
  }
}

interface BackupRestoreModuleProps {
  onOpenRestoreModal: () => void;
  showToast: (msg: string) => void;
  onRequestConfirm?: (dialog: {
    isOpen: boolean;
    title: string;
    message: string;
    confirmText: string;
    isDanger: boolean;
    onConfirm: () => void;
  }) => void;
}

// Owner audit (master redesign prompt, Backup & Restore): "explicit Overview / Local / Cloud /
// History / Restore" split. This was one long scrolling page with all four actions stacked; the
// same JSX blocks now sit behind five named tabs instead of a route change (no new sidebar entry,
// url or test-covered navigation path to invent -- just how this one page organises itself).
const BACKUP_TABS = ['Overview', 'Local', 'Cloud', 'History', 'Restore'] as const;
type BackupTab = (typeof BACKUP_TABS)[number];

export const BackupRestoreModule: React.FC<BackupRestoreModuleProps> = ({ onOpenRestoreModal, showToast, onRequestConfirm }) => {
  const [tab, setTab] = useState<BackupTab>('Overview');
  const [lastLocalExportAt, setLastLocalExportAt] = useState<Date | null>(readTimestamp(LAST_LOCAL_EXPORT_KEY_PREFIX));
  const [historyKind, setHistoryKind] = useState('ALL');
  const [historyDay, setHistoryDay] = useState('');
  const [cloudBackups, setCloudBackups] = useState<CloudBackupSummary[] | null>(null);
  const [cloudHistoryLoading, setCloudHistoryLoading] = useState(false);
  const [cloudHistoryError, setCloudHistoryError] = useState<string | null>(null);
  const [cloudUploading, setCloudUploading] = useState(false);
  const [cloudBackupError, setCloudBackupError] = useState<string | null>(null);
  const cloudReady = isCloudConnected() && isCloudLoggedIn();

  // A failed history fetch used to be swallowed entirely: cloudBackups stayed `[]`, which the
  // render below treats identically to "cloud is connected and genuinely has zero backups" (A05).
  // `cloudBackups` now starts `null` (unknown) so loading/error/empty/populated are all distinct.
  const loadCloudHistory = React.useCallback(() => {
    if (!cloudReady) return;
    setCloudHistoryLoading(true);
    setCloudHistoryError(null);
    fetchCloudBackups()
      .then(setCloudBackups)
      .catch((err) =>
        setCloudHistoryError(
          err instanceof CloudApiError ? err.message : 'Could not load backup history. Check your connection and retry.'
        )
      )
      .finally(() => setCloudHistoryLoading(false));
  }, [cloudReady]);

  useEffect(() => {
    loadCloudHistory();
    const timer = setInterval(loadCloudHistory, 60000);
    return () => clearInterval(timer);
  }, [loadCloudHistory]);

  const markLocalExported = () => {
    const now = new Date();
    try {
      localStorage.setItem(LAST_LOCAL_EXPORT_KEY_PREFIX + backupScopeKey(), now.toISOString());
    } catch {
      // localStorage can be unavailable (private mode, quota) — the export
      // itself already succeeded, only the "last backup" reminder is lost.
    }
    setLastLocalExportAt(now);
  };

  const handleCloudBackup = async () => {
    setCloudBackupError(null);
    setCloudUploading(true);
    try {
      const summary = await uploadCloudBackup(db.exportOperationalSnapshot());
      setCloudBackups((prev) => [summary, ...(prev ?? [])]);

      showToast(`Backed up to JAMANVAAR Cloud (${(summary.sizeBytes / 1024).toFixed(0)} KB, compressed)`);
    } catch (err) {
      setCloudBackupError(
        err instanceof CloudApiError
          ? err.status === 503
            ? 'Cloud backup storage is not configured on the server yet — ask your platform administrator.'
            : err.message
          : 'Cloud backup failed — check your connection and try again.'
      );
    } finally {
      setCloudUploading(false);
    }
  };

  const handleExportJson = () => {
    try {
      // Wrapped with an identity/version marker so RestoreModal can actually validate a snapshot
      // (A01) and warn before restoring a different restaurant's backup (A03) — a raw `db` dump had
      // neither, so any JSON object that merely looked like it (or didn't look like it at all)
      // could be fed straight back into restore.
      const payload = {
        _backupSchema: BACKUP_SCHEMA_VERSION,
        _exportedAt: new Date().toISOString(),
        _restaurantId: db.restaurant?.id ?? null,
        _restaurantName: db.restaurant?.name ?? null,
        _outletId: db.outlet?.id ?? null,
        _outletName: db.outlet?.name ?? null,
        data: db.exportOperationalSnapshot()
      };
      const dataStr = 'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(payload, null, 2));
      const downloadAnchor = document.createElement('a');
      downloadAnchor.setAttribute('href', dataStr);
      downloadAnchor.setAttribute('download', `jamanvaar_db_backup_${Date.now()}.json`);
      document.body.appendChild(downloadAnchor);
      downloadAnchor.click();
      downloadAnchor.remove();

      markLocalExported();
      showToast('Business data snapshot downloaded successfully. Keep this unencrypted file private.');
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Could not export this snapshot. No backup was recorded.');
    }
  };

  const history = (cloudBackups ?? []).filter((copy) => {
    const date = new Date(copy.createdAt);
    const localDay = [
      date.getFullYear(),
      String(date.getMonth() + 1).padStart(2, '0'),
      String(date.getDate()).padStart(2, '0')
    ].join('-');
    return (
      (!historyDay || historyDay === localDay) &&
      (historyKind === 'ALL' ||
        historyKind ===
          (copy.cadence ?? (copy.device ? 'DEVICE' : copy.sourceKind === 'BEFORE_CHANGE' ? 'BEFORE_CHANGE' : 'MANUAL')))
    );
  });

  const handleResetToSeed = () => {
    if (onRequestConfirm) {
      onRequestConfirm({
        isOpen: true,
        title: 'Reset Database to Seed State',
        message:
          'Are you sure you want to reset all data back to original factory demo seed? All custom orders and changes will be replaced.',
        confirmText: 'Reset Database',
        isDanger: true,
        onConfirm: () => {
          db.resetToDefaultSeed();
          showToast('Database reset to default demo seed!');
        }
      });
    } else {
      if (window.confirm('Reset database to factory demo seed? This action will reset all active orders and items.')) {
        db.resetToDefaultSeed();
        showToast('Database reset to default demo seed!');
      }
    }
  };

  const cloudBackupCard = (
    <div
      className={`rounded-2xl p-5 sm:p-6 border shadow-2xs flex flex-col gap-4 ${
        cloudReady ? 'bg-white border-jaman-border' : 'bg-slate-50 border-slate-200'
      }`}
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-4">
          <div className="w-12 h-12 rounded-2xl bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0">
            <Cloud className="w-6 h-6" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h4 className="font-bold text-base text-jaman-navy">Extra cloud copy</h4>
              {cloudReady && (
                <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-800 text-[11px] font-bold">
                  Optional
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              {cloudReady
                ? 'Uploads a compressed snapshot to JAMANVAAR Cloud storage — survives this device failing entirely.'
                : 'Requires a JAMANVAAR Cloud connection (Settings → Subscription Plan). Without it, backups only ever live on this one device.'}
            </p>
          </div>
        </div>
        <button
          onClick={handleCloudBackup}
          disabled={!cloudReady || cloudUploading}
          className="min-h-11 px-4 py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-40 text-white font-bold text-xs flex items-center justify-center gap-2 shadow-2xs shrink-0 cursor-pointer transition-colors"
        >
          <CloudUpload className="w-4 h-4" />
          <span>{cloudUploading ? 'Backing up…' : 'Save extra copy'}</span>
        </button>
      </div>

      {cloudBackupError && (
        <div className="text-xs font-bold text-rose-700 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2">
          {cloudBackupError}
        </div>
      )}
    </div>
  );

  const historyPanel = !cloudReady ? (
    <div className="rounded-2xl p-5 sm:p-6 border bg-slate-50 border-slate-200 text-sm text-slate-600">
      Backup history needs a JAMANVAAR Cloud connection. Connect it from the Cloud tab first.
    </div>
  ) : (
    <div className="bg-white rounded-2xl p-5 sm:p-6 border border-jaman-border shadow-2xs">
      <div className="text-[11px] font-bold uppercase text-slate-500 tracking-wider mb-2">Backup history</div>
      <div className="flex flex-wrap items-center gap-2 pb-3 text-xs text-slate-700">
        <select
          className="border rounded-lg p-2"
          aria-label="Backup type"
          value={historyKind}
          onChange={(e) => setHistoryKind(e.target.value)}
        >
          <option value="ALL">All copies</option>
          <option value="DAILY">Daily</option>
          <option value="WEEKLY">Weekly</option>
          <option value="MONTHLY">Monthly</option>
          <option value="HOURLY">Hourly</option>
          <option value="DEVICE">Device</option>
          <option value="BEFORE_CHANGE">Before bulk changes</option>
          <option value="MANUAL">Manual</option>
        </select>
        <input
          className="border rounded-lg p-2"
          aria-label="Backup date"
          type="date"
          value={historyDay}
          onChange={(e) => setHistoryDay(e.target.value)}
        />
        <button
          onClick={() => {
            setHistoryDay('');
            setHistoryKind('ALL');
          }}
        >
          Reset filters
        </button>
        <button className="ml-auto font-bold" onClick={loadCloudHistory}>
          Refresh
        </button>
      </div>
      {cloudHistoryLoading && !cloudBackups ? (
        <div className="text-xs text-slate-500">Loading backup history…</div>
      ) : cloudHistoryError ? (
        <div className="flex items-center justify-between gap-2 text-xs font-bold text-rose-700 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2">
          <span>{cloudHistoryError}</span>
          <button type="button" className="underline shrink-0" onClick={loadCloudHistory}>
            Retry
          </button>
        </div>
      ) : cloudBackups && cloudBackups.length > 0 ? (
        <div className="space-y-1.5 max-h-72 overflow-auto">
          {!history.length && <p>No backups match these filters.</p>}
          {history.map((b) => (
            <div key={b.id} className="flex items-center justify-between text-xs text-slate-600">
              <span>
                {new Date(b.createdAt).toLocaleString()} /{' '}
                {b.sourceKind === 'BEFORE_CHANGE'
                  ? 'Before bulk change'
                  : (b.cadence ?? b.device?.type ?? (b.method === 'AUTOMATIC' ? 'Device' : 'Manual'))}{' '}
                /{' '}
                {b.status === 'FAILED'
                  ? 'Failed'
                  : b.verificationStatus === 'VERIFIED'
                    ? 'Verified'
                    : b.verificationStatus === 'CORRUPT'
                      ? 'Verification failed'
                      : 'Saved, awaiting verification'}
              </span>
              <span className="tabular-nums text-slate-500">{(b.sizeBytes / 1024).toFixed(0)} KB</span>
            </div>
          ))}
        </div>
      ) : (
        <div className="text-xs text-slate-500">No cloud backups recorded yet.</div>
      )}
    </div>
  );

  const localCard = (
    <div className="bg-white rounded-2xl p-5 sm:p-6 border border-jaman-border shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
      <div className="flex items-start gap-4">
        <div className="w-12 h-12 rounded-2xl bg-slate-100 text-jaman-navy flex items-center justify-center shrink-0">
          <Download className="w-6 h-6" />
        </div>
        <div>
          <div className="flex items-center gap-2">
            <h4 className="font-bold text-base text-jaman-navy">Export Business Data JSON</h4>
            <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-800 text-[11px] font-bold">
              Unencrypted snapshot
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            Download this app's business data, including orders, menu, customers and settings. This unencrypted file contains
            personal information. It does not include the SQLite operation ledger, device credentials or a complete device
            recovery backup.
          </p>
        </div>
      </div>
      <button
        onClick={handleExportJson}
        className="min-h-11 px-4 py-2.5 rounded-xl bg-jaman-navy hover:bg-jaman-darkBorder text-white font-bold text-xs flex items-center justify-center gap-2 shadow-2xs shrink-0 cursor-pointer transition-colors"
      >
        <Download className="w-4 h-4" />
        <span>Download Backup JSON</span>
      </button>
    </div>
  );

  const restoreCard = (
    <div className="bg-white rounded-2xl p-5 sm:p-6 border border-jaman-border shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
      <div className="flex items-start gap-4">
        <div className="w-12 h-12 rounded-2xl bg-brand/[0.07] text-brand flex items-center justify-center shrink-0">
          <Upload className="w-6 h-6" />
        </div>
        <div>
          <h4 className="font-bold text-base text-jaman-navy">Restore Database Snapshot</h4>
          <p className="text-xs text-slate-500 mt-0.5">
            Upload and restore database state from a previously saved JAMANVAAR JSON snapshot file. Validates JSON schema
            before applying.
          </p>
        </div>
      </div>
      <button
        onClick={onOpenRestoreModal}
        className="min-h-11 px-4 py-2.5 rounded-xl bg-brand hover:bg-brand-hover active:bg-brand-press text-white font-bold text-xs flex items-center justify-center gap-2 shadow-sm shadow-brand/25 shrink-0 cursor-pointer transition-colors"
      >
        <Upload className="w-4 h-4" />
        <span>Upload & Restore</span>
      </button>
    </div>
  );

  {/* Factory Demo Reset -- only meaningful before a restaurant has real, cloud-synced data: it
      replaces the local menu/tables with a generic placeholder demo set, which used to look like
      it did nothing on a live restaurant (the very next sync pulled the real cloud menu straight
      back over it). Disabled once this console is actually connected to a restaurant's cloud
      account, rather than offering a button that either silently no-ops or, if "fixed" to push,
      would wipe real production data with placeholder dishes. Kept on the Restore tab: it's the
      other "replace current data" action, same danger-zone attention as restoring a snapshot. */}
  const factoryResetCard = (
    <div
      className={`bg-white rounded-2xl p-5 sm:p-6 border shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${cloudReady ? 'border-jaman-border opacity-60' : 'border-rose-200/80'}`}
    >
      <div className="flex items-start gap-4">
        <div
          className={`w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 ${cloudReady ? 'bg-slate-100 text-slate-500' : 'bg-rose-50 text-rose-600'}`}
        >
          <AlertTriangle className="w-6 h-6" />
        </div>
        <div>
          <div className="flex items-center gap-2">
            <h4 className={`font-bold text-base ${cloudReady ? 'text-slate-600' : 'text-rose-800'}`}>
              Factory Demo Seed Reset
            </h4>
            {!cloudReady && (
              <span className="px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 text-[11px] font-bold">Danger Zone</span>
            )}
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            {cloudReady
              ? "Not available once connected to JAMANVAAR Cloud — this restaurant's real menu is shared with every device; replacing it locally with placeholder demo dishes would just be overwritten by the next sync anyway."
              : 'Restores standard flagship dishes, tables, and categories. All current runtime orders, custom items, and shift records will be reset.'}
          </p>
        </div>
      </div>
      <button
        onClick={handleResetToSeed}
        disabled={cloudReady}
        className="min-h-11 px-4 py-2.5 rounded-xl bg-white hover:bg-rose-50 disabled:hover:bg-white border border-rose-300 disabled:border-slate-200 disabled:text-slate-400 disabled:cursor-not-allowed text-rose-700 font-bold text-xs shrink-0 cursor-pointer transition-colors"
      >
        Reset Seed Data
      </button>
    </div>
  );

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold text-jaman-navy">Backups &amp; recovery</h1>
      <nav aria-label="Backup sections" className="flex flex-wrap gap-2 rounded-2xl border bg-white p-3">
        {BACKUP_TABS.map((t) => (
          <button
            key={t}
            type="button"
            aria-current={tab === t ? 'page' : undefined}
            className={`min-h-11 rounded-xl px-4 text-sm font-bold ${tab === t ? 'bg-jaman-navy text-white' : 'border'}`}
            onClick={() => setTab(t)}
          >
            {t}
          </button>
        ))}
      </nav>
      {tab === 'Overview' && (
        <div className="space-y-4">
          <BackupProtection admin />
          <div className="text-xs text-slate-500">
            {lastLocalExportAt
              ? 'Last local JSON download: ' + lastLocalExportAt.toLocaleString()
              : 'No local JSON download recorded on this device.'}
          </div>
          <div className="bg-white rounded-2xl border border-jaman-border p-5 sm:p-6 text-sm text-slate-600 space-y-2">
            <p>
              Cloud backup: {cloudReady ? (cloudBackups ? `${cloudBackups.length} recorded` : 'connected') : 'not connected'} ·{' '}
              <button type="button" className="underline font-bold text-jaman-navy" onClick={() => setTab('Cloud')}>Go to Cloud</button>
            </p>
            <p>
              Local download: {lastLocalExportAt ? lastLocalExportAt.toLocaleDateString() : 'none yet'} ·{' '}
              <button type="button" className="underline font-bold text-jaman-navy" onClick={() => setTab('Local')}>Go to Local</button>
            </p>
            <p>
              Need to bring data back? <button type="button" className="underline font-bold text-jaman-navy" onClick={() => setTab('Restore')}>Go to Restore</button>
            </p>
          </div>
        </div>
      )}
      {tab === 'Local' && <div className="space-y-4">{localCard}</div>}
      {tab === 'Cloud' && <div className="space-y-4">{cloudBackupCard}</div>}
      {tab === 'History' && <div className="space-y-4">{historyPanel}</div>}
      {tab === 'Restore' && (
        <div className="space-y-4">
          {restoreCard}
          {factoryResetCard}
        </div>
      )}
    </div>
  );
};
