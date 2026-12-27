import { BackupControls } from './BackupControls';
import { RecoveryPanel, ExportSummary, type Health, type Change, type ExportReport } from './RecoveryPanel';
import { RefreshButton } from '../../components/RefreshButton';
import { useEffect, useState, useRef } from 'react';
import { api, ApiError } from '../../api/client';
import { useDebounced } from '../../hooks/usePagedList';
import { Pager } from '../../components/Pager';
import {
  PageHeader,
  Card,
  Badge,
  SearchBar,
  FilterTabs,
  SkeletonCard,
  SkeletonTable,
  EmptyState,
  ErrorState,
  Button,
  Modal
} from '../../components/ui';
import {
  Database,
  HardDrive,
  Download,
  FileText,
  AlertTriangle,
  CheckCircle2,
  ShieldCheck,
  Eye,
  Plus,
  FlaskConical
} from 'lucide-react';
import { useAuth } from '../../auth/AuthContext';
import './backups.css';

function cloudSnapshot(b: BackupItem) {
  return !b.deviceId && (!b.sourceKind || b.sourceKind === 'CLOUD');
}

interface BackupItem {
  id: string;
  restaurantId: string;
  restaurantName: string;
  restaurantCity: string | null;
  deviceId: string | null;
  deviceType: string;
  sourceKind?: string;
  method: 'MANUAL' | 'AUTOMATIC';
  cadence?: 'DAILY' | 'WEEKLY' | 'HOURLY' | 'MONTHLY' | null;
  status: 'COMPLETED' | 'FAILED';
  sizeBytes: number;
  errorMessage: string | null;
  createdAt: string;
  verificationStatus?: 'UNVERIFIED' | 'VERIFIED' | 'CORRUPT';
  sha256Checksum?: string;
  // Whether THIS specific backup was encrypted at rest — not assumed from the current config,
  // since an encryption key can be added, changed or removed after older backups were taken.
  encrypted?: boolean;
}

interface BackupFleetResponse {
  stats: {
    total: number;
    completed: number;
    failed: number;
    totalBytes: number;
    storageConfigured: boolean;
    successRatePercent?: number | null;
    lastSuccessfulAt?: string | null;
    storageMode?: 's3' | 'local';
    offsite?: boolean;
    encryptionEnabled?: boolean;
    storageNote?: string;
  };
  backups: BackupItem[];
  total?: number;
  page?: number;
  pageSize?: number;
  totalPages?: number;
}

interface RestaurantOption {
  id: string;
  name: string;
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${(bytes / Math.pow(k, i)).toFixed(1)} ${sizes[i]}`;
}

export function BackupsPage() {
  const { can } = useAuth();
  const canWrite = can('ops', 'write');
  const [data, setData] = useState<BackupFleetResponse | null>(null);
  const [health, setHealth] = useState<Health[]>([]);
  const [healthError, setHealthError] = useState(false);
  const [report, setReport] = useState<ExportReport>();
  const [restaurantId, selectRestaurant] = useState('');
  const [cadence, setCadence] = useState('');
  const [deviceId, setDeviceId] = useState('');
  const [branch, setBranch] = useState('');
  const [method, setMethod] = useState('');
  const [from, setFrom] = useState('');
  const [until, setUntil] = useState('');
  const [base, setBase] = useState<{ id: string; restaurantId: string }>();
  const [changes, setChanges] = useState<Change[]>();
  const [restaurants, setRestaurants] = useState<RestaurantOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Search & Filters — sent to the server (see listAllForPlatform) instead of filtering whatever
  // page happened to already be loaded, which made a match on a later page invisible (BK-04).
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'COMPLETED' | 'FAILED'>('ALL');
  const [page, setPage] = useState(1);
  const debouncedSearch = useDebounced(search);

  // Trigger Snapshot Modal
  const [showTriggerModal, setShowTriggerModal] = useState(false);
  const [selectedRestaurantId, setSelectedRestaurantId] = useState('');
  const [triggering, setTriggering] = useState(false);
  const [triggerError, setTriggerError] = useState<string | null>(null);

  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [downloadingPdfId, setDownloadingPdfId] = useState<string | null>(null);
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [testingRestoreId, setTestingRestoreId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Restore Preview & Confirmation State
  const [restoreModalTarget, setRestoreModalTarget] = useState<any | null>(null);
  const [restorePreviewJob, setRestorePreviewJob] = useState<any | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  // The preview modal is read-only. Restoring (which unconditionally overwrites current data) is
  // a separate, typed-confirmation step — opened from the preview, never triggered by one click.
  const [restoreConfirmOpen, setRestoreConfirmOpen] = useState(false);
  const [restoreConfirmText, setRestoreConfirmText] = useState('');

  // Scheduled backup/retention/verification jobs run automatically (see jobs.service.ts) but had
  // no visibility anywhere in Super Admin — an operator had no way to tell whether retention or
  // the nightly snapshot sweep was actually running, or when it last did (BK-05).
  const [jobsStatus, setJobsStatus] = useState<Array<{
    name: string;
    description: string;
    lastRunAt: string | null;
    lastOk: boolean | null;
    lastError: string | null;
  }> | null>(null);
  useEffect(() => {
    api
      .get<{ jobs: typeof jobsStatus }>('/api/v1/platform/jobs')
      .then((r) => setJobsStatus(r.jobs))
      .catch(() => setJobsStatus(null));
  }, []);
  const backupJobs =
    jobsStatus?.filter(
      (j) => j.name.startsWith('backup') || j.name === 'scheduled-backups' || j.name === 'scheduled-weekly-backups'
    ) ?? [];

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 3500);
  };

  const handleVerifyBackup = async (backupId: string) => {
    setVerifyingId(backupId);
    try {
      const res = await api.post<any>(`/api/v1/platform/backups/${backupId}/verify`, {});
      showToast(
        res.verificationStatus === 'VERIFIED'
          ? `Backup verified. ${res.verificationNote ?? ''}`
          : `Backup is CORRUPT. ${res.verificationNote ?? ''}`
      );
      load();
    } catch (e) {
      showToast(e instanceof ApiError ? e.message : 'Verification failed');
    } finally {
      setVerifyingId(null);
    }
  };

  const [restoring, setRestoring] = useState(false);
  const handleConfirmRestore = async () => {
    if (!restorePreviewJob) return;
    setRestoring(true);
    try {
      const res = await api.post<{ restored: { syncedEntities: number; syncedOrders: number } }>(
        `/api/v1/platform/backups/restore-jobs/${restorePreviewJob.id}/confirm`,
        { confirmed: true }
      );
      showToast(
        `Restored ${res.restored.syncedEntities} menu/data records and ${res.restored.syncedOrders} orders. A safety snapshot of the previous state was taken first.`
      );
      setRestoreConfirmOpen(false);
      setRestoreConfirmText('');
      setRestoreModalTarget(null);
      setRestorePreviewJob(null);
      load();
    } catch (e) {
      showToast(e instanceof ApiError ? e.message : 'Restore failed');
    } finally {
      setRestoring(false);
    }
  };

  const handleTestRestore = async (backup: any) => {
    setTestingRestoreId(backup.id);
    try {
      const res = await api.post<{ ok: boolean; stage?: string; message?: string }>(
        `/api/v1/platform/backups/${backup.id}/test-restore`,
        {}
      );
      showToast(
        res.ok
          ? 'Test restore passed: it ran the real restore inside a transaction that was then rolled back, so nothing live changed.'
          : `Test restore failed at the ${res.stage} stage: ${res.message}`
      );
    } catch (e) {
      showToast(e instanceof ApiError ? e.message : 'Failed to test this backup');
    } finally {
      setTestingRestoreId(null);
      void refreshHealth();
    }
  };

  const handleOpenRestorePreview = async (backup: any, scope = 'FULL') => {
    setRestoreModalTarget(backup);
    setPreviewLoading(true);
    setRestorePreviewJob(null);
    try {
      const job = await api.post<any>(`/api/v1/platform/backups/${backup.id}/preview-restore`, {
        targetType: 'STAGING_PREVIEW',
        scope
      });
      setRestorePreviewJob(job);
    } catch (e) {
      showToast(e instanceof ApiError ? e.message : 'Failed to generate restore preview');
    } finally {
      setPreviewLoading(false);
    }
  };

  const refreshHealth = () =>
    api
      .get<Health[]>('/api/v1/platform/backups/health')
      .then((rows) => {
        setHealth(rows);
        setHealthError(false);
      })
      .catch(() => setHealthError(true));
  const loadId = useRef(0);
  const load = (refresh = true) => {
    const request = ++loadId.current;
    if (refresh) void refreshHealth();
    setLoading(true);
    setError(null);
    const params = new URLSearchParams({ page: String(page), pageSize: '25' });
    if (debouncedSearch.trim()) params.set('q', debouncedSearch.trim());
    if (statusFilter !== 'ALL') params.set('status', statusFilter);
    if (restaurantId) params.set('restaurantId', restaurantId);
    if (cadence) params.set('cadence', cadence);
    if (deviceId) params.set('deviceId', deviceId);
    if (branch) params.set('branch', branch);
    if (method) params.set('method', method);
    if (from) params.set('from', new Date(from + 'T00:00:00').toISOString());
    if (until) {
      const end = new Date(until + 'T00:00:00');
      end.setDate(end.getDate() + 1);
      params.set('until', end.toISOString());
    }
    Promise.all([
      api.get<BackupFleetResponse>(`/api/v1/platform/backups?${params.toString()}`),
      api.get<RestaurantOption[]>('/api/v1/restaurants')
    ])
      .then(([fleet, rests]) => {
        if (request !== loadId.current) return;
        setData(fleet);
        setRestaurants(rests.map((r) => ({ id: r.id, name: r.name })));
        if (rests.length > 0 && !selectedRestaurantId) {
          setSelectedRestaurantId(rests[0].id);
        }
      })
      .catch((err) => {
        if (request === loadId.current) setError(err instanceof ApiError ? err.message : 'Failed to load fleet backups');
      })
      .finally(() => {
        if (request === loadId.current) setLoading(false);
      });
  };

  useEffect(() => {
    void refreshHealth();
  }, []);
  useEffect(() => {
    load(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedSearch, statusFilter, restaurantId, branch, cadence, deviceId, method, from, until, page]);

  // A new search or status filter can match far fewer rows than whatever page was active.
  useEffect(() => {
    setPage(1);
  }, [debouncedSearch, statusFilter, restaurantId, branch, cadence, deviceId, method, from, until]);

  const handleDownload = async (restaurantId: string, backupId: string) => {
    setDownloadingId(backupId);
    try {
      const res = await api.get<{ url: string }>(`/api/v1/restaurants/${restaurantId}/backups/${backupId}/download`);
      if (res.url.startsWith('/')) {
        // Stored encrypted or on this server's disk: the API decrypts it, so it must be fetched with our session.
        const file = await api.download(res.url);
        const link = document.createElement('a');
        link.href = URL.createObjectURL(file.blob);
        link.download = file.filename ?? `backup-${backupId.slice(0, 8)}.json`;
        document.body.appendChild(link);
        link.click();
        setTimeout(() => {
          document.body.removeChild(link);
          URL.revokeObjectURL(link.href);
        }, 200);
      } else {
        window.open(res.url, '_blank');
      }
    } catch (e) {
      showToast(e instanceof ApiError ? e.message : 'Failed to generate download link');
    } finally {
      setDownloadingId(null);
    }
  };

  const handleDownloadPdf = async (restaurantId: string, backupId: string) => {
    setDownloadingPdfId(backupId);
    try {
      const file = await api.download(`/api/v1/restaurants/${restaurantId}/backups/${backupId}/pdf`);
      const link = document.createElement('a');
      link.href = URL.createObjectURL(file.blob);
      link.download = file.filename ?? `backup-${backupId.slice(0, 8)}.pdf`;
      document.body.appendChild(link);
      link.click();
      setTimeout(() => {
        document.body.removeChild(link);
        URL.revokeObjectURL(link.href);
      }, 200);
    } catch (e) {
      showToast(e instanceof ApiError ? e.message : 'Failed to generate the PDF report');
    } finally {
      setDownloadingPdfId(null);
    }
  };

  const [exportingAll, setExportingAll] = useState(false);

  const save = async (path: string) => {
    try {
      const file = await api.download('/api/v1/platform/backups/' + path);
      const link = document.createElement('a');
      link.href = URL.createObjectURL(file.blob);
      link.download =
        file.filename ??
        (path.endsWith('/csv')
          ? 'snapshot-' + path.split('/')[0] + '.csv'
          : path.endsWith('/encrypted')
            ? 'snapshot-' + path.split('/')[0] + '.json.gz.enc'
            : 'jamanvaar-backups.zip');
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    } catch (e) {
      showToast(e instanceof ApiError ? e.message : 'Download unavailable. Please retry.');
    }
  };
  const handleExportAllPdf = async (retry?: string) => {
    setExportingAll(true);
    try {
      const { id } = await api.post<{ id: string }>('/api/v1/platform/backups/exports', { retry });
      for (;;) {
        const status = await api.get<ExportReport>('/api/v1/platform/backups/exports/' + id);
        setReport({ ...status, id });
        if (status.state === 'Ready') {
          await save('exports/' + id + '/file');
          break;
        }
        if (status.state !== 'Building') break;
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
    } catch (e) {
      setReport(undefined);
      showToast(e instanceof ApiError ? e.message : 'Could not track export');
    } finally {
      setExportingAll(false);
    }
  };
  const compare = async (b: { id: string; restaurantId: string }) => {
    if (!base) {
      setBase(b);
      setChanges(undefined);
      return;
    }
    try {
      setChanges(await api.get<Change[]>('/api/v1/platform/backups/compare/' + base.id + '/' + b.id));
      setBase(undefined);
    } catch (e) {
      showToast(e instanceof ApiError ? e.message : 'Comparison failed');
    }
  };
  function timeline(id: string, device = '') {
    setDeviceId(device);
    setCadence('');
    selectRestaurant(id);
    setBranch('');
    setSearch('');
    setStatusFilter('ALL');
    setMethod('');
    setFrom('');
    setUntil('');
    setPage(1);
    setBase(undefined);
    setChanges(undefined);
    document.getElementById('backup-timeline')?.scrollIntoView({ behavior: 'smooth' });
  }

  const handleTriggerSnapshot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedRestaurantId) return;
    setTriggering(true);
    setTriggerError(null);
    try {
      await api.post(`/api/v1/platform/backups/${selectedRestaurantId}/trigger`, {});
      setShowTriggerModal(false);
      load();
    } catch (e) {
      setTriggerError(e instanceof ApiError ? e.message : 'Failed to trigger snapshot');
    } finally {
      setTriggering(false);
    }
  };

  // The server now applies search and status filtering (see load()) and returns only the matching
  // page, so this is already the filtered set — no client-side re-filtering needed.
  const filtered = data?.backups ?? [];

  return (
    <div className="backups-page-container">
      {toast && (
        <div
          style={{
            padding: '10px 16px',
            background: '#0B253A',
            color: '#fff',
            borderRadius: 8,
            marginBottom: 16,
            fontSize: 13,
            fontWeight: 600
          }}
        >
          {toast}
        </div>
      )}
      <PageHeader
        title="Fleet Backups & Data Recovery"
        subtitle="Centralized tenant snapshot ledger, offline-first transaction sync backups, and emergency recovery downloads."
        actions={
          <div className="backups-header-actions">
            <RefreshButton loading={loading} onRefresh={load} />
            <Button
              variant="ghost"
              icon={<FileText className="w-4 h-4" />}
              disabled={!canWrite || exportingAll}
              title={
                !canWrite
                  ? "You don't have permission to download backups"
                  : "Every restaurant's latest snapshot, each as a readable PDF, in one ZIP"
              }
              onClick={() => handleExportAllPdf()}
            >
              {exportingAll ? 'Exporting…' : 'Export All (ZIP)'}
            </Button>
            <Button
              variant="accent"
              icon={<Plus className="w-4 h-4" />}
              disabled={!canWrite}
              title={canWrite ? undefined : "You don't have permission to trigger backups"}
              onClick={() => setShowTriggerModal(true)}
            >
              Trigger Snapshot
            </Button>
          </div>
        }
      />

      {report && (
        <ExportSummary
          report={report}
          busy={exportingAll}
          retry={() => handleExportAllPdf(report.id)}
          save={() => save('exports/' + report.id + '/file')}
        />
      )}
      {healthError ? (
        <div role="alert">Recovery status unavailable. Refresh to retry.</div>
      ) : (
        health.length > 0 && <RecoveryPanel rows={health} choose={timeline} />
      )}
      {!!health.length && !healthError && (
        <BackupControls rows={health} write={canWrite} reload={refreshHealth} timeline={timeline} />
      )}
      {data?.stats.storageNote && (
        <div
          className={data.stats.offsite && data.stats.encryptionEnabled ? 'banner' : 'banner banner-error'}
          role="note"
          style={{ marginBottom: 12 }}
        >
          <strong>Backup storage:</strong> {data.stats.storageNote}
          {data.stats.encryptionEnabled ? ' Backups are encrypted (AES-256-GCM).' : ''}
        </div>
      )}

      {backupJobs.length > 0 && (
        <Card style={{ marginBottom: 16 }}>
          <div style={{ padding: 16 }}>
            <h3 style={{ margin: '0 0 10px', fontSize: 14, fontWeight: 800 }}>Scheduled backup jobs</h3>
            <div
              style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 12, fontSize: 12.5 }}
            >
              {backupJobs.map((j) => (
                <div key={j.name} style={{ border: '1px solid var(--jv-border)', borderRadius: 8, padding: 10 }}>
                  <div style={{ fontWeight: 700, marginBottom: 2 }}>{j.description}</div>
                  <div style={{ color: j.lastOk === false ? 'var(--jv-error-text)' : 'var(--jv-text-muted)' }}>
                    {j.lastRunAt
                      ? `Last ran ${new Date(j.lastRunAt).toLocaleString('en-IN')} — ${j.lastOk ? 'OK' : `Failed: ${j.lastError ?? 'unknown error'}`}`
                      : 'Has not run yet since this server started'}
                  </div>
                  <div style={{ color: 'var(--jv-text-light)', marginTop: 2 }}>Checked every 15 minutes; runs when due.</div>
                </div>
              ))}
            </div>
          </div>
        </Card>
      )}

      {/* KPI Overview Grid */}
      <div className="backups-kpi-grid">
        {loading ? (
          <>
            <SkeletonCard />
            <SkeletonCard />
            <SkeletonCard />
            <SkeletonCard />
          </>
        ) : data ? (
          <>
            <Card className="backups-kpi-card">
              <div className="kpi-icon-wrap kpi-icon-blue">
                <Database className="w-5 h-5 text-blue-600" />
              </div>
              <div className="kpi-meta">
                <span className="kpi-label">Total Snapshots</span>
                <span className="kpi-value">{data.stats.total}</span>
                <span className="kpi-sub">
                  {data.stats.completed} completed, {data.stats.failed} failed
                </span>
              </div>
            </Card>

            <Card className="backups-kpi-card">
              <div className="kpi-icon-wrap kpi-icon-purple">
                <HardDrive className="w-5 h-5 text-purple-600" />
              </div>
              <div className="kpi-meta">
                <span className="kpi-label">Storage Consumed</span>
                <span className="kpi-value">{formatBytes(data.stats.totalBytes)}</span>
                <span className="kpi-sub">
                  Compressed{data.stats.encryptionEnabled ? ' and encrypted' : ''},{' '}
                  {data.stats.storageMode === 's3' ? 'in the off-site bucket' : "on this server's disk"}
                </span>
              </div>
            </Card>

            <Card className="backups-kpi-card">
              <div className="kpi-icon-wrap kpi-icon-green">
                <CheckCircle2 className="w-5 h-5 text-emerald-600" />
              </div>
              <div className="kpi-meta">
                <span className="kpi-label">Success Rate</span>
                <span className="kpi-value">
                  {data.stats.successRatePercent != null ? `${data.stats.successRatePercent}%` : '—'}
                </span>
                <span className="kpi-sub">
                  {data.stats.lastSuccessfulAt
                    ? `Last good backup ${new Date(data.stats.lastSuccessfulAt).toLocaleString('en-IN')}`
                    : 'No successful backup yet'}
                </span>
              </div>
            </Card>

            <Card className="backups-kpi-card">
              <div className={`kpi-icon-wrap ${data.stats.failed > 0 ? 'kpi-icon-orange' : 'kpi-icon-green'}`}>
                <AlertTriangle className={`w-5 h-5 ${data.stats.failed > 0 ? 'text-amber-600' : 'text-emerald-600'}`} />
              </div>
              <div className="kpi-meta">
                <span className="kpi-label">Failed Alerts</span>
                <span className="kpi-value">{data.stats.failed}</span>
                <span className="kpi-sub">{data.stats.failed > 0 ? 'Requires operator investigation' : 'No failed backups'}</span>
              </div>
            </Card>
          </>
        ) : null}
      </div>

      <section className="recovery-panel" id="backup-timeline">
        <h3>Snapshot timeline</h3>
        <div className="recovery-tools">
          <select aria-label="Restaurant" value={restaurantId} onChange={(e) => timeline(e.target.value)}>
            <option value="">All restaurants</option>
            {health.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
          <select aria-label="Branch" value={branch} disabled={!restaurantId} onChange={(e) => setBranch(e.target.value)}>
            <option value="">All branches</option>
            {health
              .find((r) => r.id === restaurantId)
              ?.branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
          </select>
          <select aria-label="Backup frequency" value={cadence} onChange={(e) => setCadence(e.target.value)}>
            <option value="">All frequencies</option>
            {['HOURLY', 'DAILY', 'WEEKLY', 'MONTHLY'].map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
          <select aria-label="Terminal" disabled={!restaurantId} value={deviceId} onChange={(e) => setDeviceId(e.target.value)}>
            <option value="">All sources</option>
            {health
              .find((r) => r.id === restaurantId)
              ?.devices.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name || d.type}
                </option>
              ))}
          </select>
          <select aria-label="Method" value={method} onChange={(e) => setMethod(e.target.value)}>
            <option value="">All methods</option>
            <option value="AUTOMATIC">Automatic</option>
            <option value="MANUAL">Manual</option>
          </select>
          <label>
            From <input type="date" max={until} value={from} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label>
            Through <input type="date" min={from} value={until} onChange={(e) => setUntil(e.target.value)} />
          </label>
          <button onClick={() => timeline('')}>Reset</button>
        </div>
        <p>
          Branch results include restaurant-wide snapshots. CSV lists synced records and orders. Encrypted copies require the
          original server key and recovery tooling.
        </p>
        {base && (
          <p>
            Comparing {base.id.slice(0, 8)}. Choose another snapshot of the same restaurant.{' '}
            <button onClick={() => setBase(undefined)}>Cancel</button>
          </p>
        )}
        {changes && (
          <div className="recovery-scroll">
            <h4>Changes from older to newer snapshot</h4>
            {changes.length === 0 && <p>No records to compare.</p>}
            {changes.map((c) => (
              <details key={c.group}>
                <summary>
                  {c.group} / {c.previous} to {c.current} ({c.current - c.previous >= 0 ? '+' : ''}
                  {c.current - c.previous}) / {c.changes.length} changed
                </summary>
                {c.changes.map((x) => (
                  <p key={x.id}>
                    {x.change} / {x.id}
                  </p>
                ))}
              </details>
            ))}
            <button onClick={() => setChanges(undefined)}>Close comparison</button>
          </div>
        )}
      </section>
      <div className="backups-toolbar">
        <SearchBar
          value={search}
          onChange={setSearch}
          placeholder="Search by restaurant name or snapshot ID..."
          className="backups-search"
        />
        <FilterTabs
          options={[
            { id: 'ALL', label: 'All Snapshots', count: data?.stats.total },
            { id: 'COMPLETED', label: 'Completed', count: data?.stats.completed },
            { id: 'FAILED', label: 'Failed', count: data?.stats.failed }
          ]}
          value={statusFilter}
          onChange={setStatusFilter}
        />
      </div>

      {error ? (
        <ErrorState message={error} onRetry={() => load()} />
      ) : loading ? (
        <SkeletonTable rows={6} />
      ) : (
        <div className="backups-table-card">
          <div className="table-responsive">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Snapshot ID</th>
                  <th>Restaurant</th>
                  <th>Source</th>
                  <th>Size</th>
                  <th>Created At</th>
                  <th>Status</th>
                  <th>Integrity</th>
                  <th>Encryption</th>
                  <th className="col-actions" style={{ textAlign: 'right' }}>
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody>
                {filtered.length === 0 ? (
                  <tr>
                    <td colSpan={9}>
                      <EmptyState
                        icon={<Database className="w-8 h-8 text-secondary" />}
                        title="No Backups Found"
                        description={
                          restaurantId ||
                          branch ||
                          deviceId ||
                          cadence ||
                          method ||
                          from ||
                          until ||
                          search ||
                          statusFilter !== 'ALL'
                            ? 'No backups match your search or filter criteria.'
                            : 'No restaurant database snapshots have been recorded yet.'
                        }
                        action={
                          <Button
                            variant="accent"
                            disabled={!canWrite}
                            title={canWrite ? undefined : "You don't have permission to trigger backups"}
                            onClick={() => setShowTriggerModal(true)}
                          >
                            Trigger First Snapshot
                          </Button>
                        }
                      />
                    </td>
                  </tr>
                ) : (
                  filtered.map((b) => (
                    <tr key={b.id}>
                      <td className="font-mono text-xs font-semibold">{b.id.slice(0, 13)}…</td>
                      <td>
                        <div className="restaurant-cell">
                          <span className="font-bold">{b.restaurantName}</span>
                          <span className="text-secondary text-xs">{b.restaurantCity ?? '—'}</span>
                        </div>
                      </td>
                      <td>
                        <div className="source-cell">
                          <Badge tone="neutral">
                            {b.sourceKind === 'BEFORE_CHANGE'
                              ? 'Before bulk change'
                              : b.sourceKind === 'TENANT'
                                ? 'Owner'
                                : b.deviceType}
                          </Badge>
                          <span className="text-secondary text-xs">
                            {b.method}
                            {b.cadence ? ` · ${b.cadence}` : ''}
                          </span>
                        </div>
                      </td>
                      <td className="font-mono text-sm">{formatBytes(b.sizeBytes)}</td>
                      <td className="text-secondary text-sm">{new Date(b.createdAt).toLocaleString('en-IN')}</td>
                      <td>
                        <Badge tone={b.status === 'COMPLETED' ? 'success' : 'error'}>{b.status}</Badge>
                      </td>
                      <td>
                        <Badge
                          tone={
                            b.verificationStatus === 'VERIFIED'
                              ? 'success'
                              : b.verificationStatus === 'CORRUPT'
                                ? 'error'
                                : 'neutral'
                          }
                        >
                          {b.verificationStatus ?? 'UNVERIFIED'}
                        </Badge>
                      </td>
                      <td>
                        {/* This backup's own stored state, not the current config — a key added/removed
                            since it was taken would make the aggregate banner above misleading for it. */}
                        <Badge tone={b.encrypted ? 'success' : 'error'}>{b.encrypted ? 'Encrypted' : 'Not encrypted'}</Badge>
                      </td>
                      <td className="col-actions" style={{ textAlign: 'right' }}>
                        <div style={{ display: 'inline-flex', gap: 6 }}>
                          {canWrite && b.status === 'COMPLETED' && b.verificationStatus !== 'CORRUPT' && (
                            <select
                              aria-label="Snapshot actions"
                              style={{ maxWidth: 104 }}
                              value=""
                              onChange={(e) => {
                                switch (e.target.value) {
                                  case 'pdf':
                                    void handleDownloadPdf(b.restaurantId, b.id);
                                    break;
                                  case 'csv':
                                    void save(b.id + '/report/csv');
                                    break;
                                  case 'encrypted':
                                    void save(b.id + '/report/encrypted');
                                    break;
                                  case 'compare':
                                    void compare(b);
                                    break;
                                  case 'menu':
                                    void handleOpenRestorePreview(b, 'MENU');
                                    break;
                                }
                              }}
                            >
                              <option value="">More</option>
                              <option value="pdf" disabled={!cloudSnapshot(b)}>
                                PDF report
                              </option>
                              <option value="csv" disabled={!cloudSnapshot(b)}>
                                CSV records
                              </option>
                              <option value="encrypted" disabled={!b.encrypted}>
                                Encrypted recovery copy
                              </option>
                              <option
                                value="compare"
                                disabled={
                                  !cloudSnapshot(b) || (!!base && (base.id === b.id || base.restaurantId !== b.restaurantId))
                                }
                              >
                                {base ? 'Compare with selected' : 'Compare snapshots'}
                              </option>
                              <option value="menu" disabled={!cloudSnapshot(b)}>
                                Preview menu only
                              </option>
                            </select>
                          )}
                          <Button
                            variant="ghost"
                            size="sm"
                            className="btn-icon-only"
                            disabled={b.status !== 'COMPLETED' || verifyingId === b.id || !canWrite}
                            onClick={() => handleVerifyBackup(b.id)}
                            title={canWrite ? 'Verify SHA256 checksum' : "You don't have permission to verify backups"}
                            aria-label="Verify SHA256 checksum"
                          >
                            <ShieldCheck className="w-3.5 h-3.5" />
                          </Button>
                          {cloudSnapshot(b) && b.status === 'COMPLETED' && (
                            <>
                              <Button
                                variant="ghost"
                                size="sm"
                                className="btn-icon-only"
                                disabled={testingRestoreId === b.id || !canWrite}
                                onClick={() => handleTestRestore(b)}
                                title={
                                  canWrite
                                    ? 'Test restore — runs the real restore, then rolls it back; nothing live changes'
                                    : "You don't have permission to test restores"
                                }
                                aria-label="Test restore"
                              >
                                <FlaskConical className="w-3.5 h-3.5" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                className="btn-icon-only"
                                disabled={!canWrite || b.verificationStatus === 'CORRUPT'}
                                onClick={() => handleOpenRestorePreview(b)}
                                title="Preview restore"
                                aria-label="Preview restore"
                              >
                                <Eye className="w-3.5 h-3.5" />
                              </Button>
                            </>
                          )}
                          <Button
                            variant="ghost"
                            size="sm"
                            className="btn-icon-only"
                            disabled={
                              downloadingId === b.id ||
                              b.status !== 'COMPLETED' ||
                              b.verificationStatus === 'CORRUPT' ||
                              !canWrite
                            }
                            onClick={() => handleDownload(b.restaurantId, b.id)}
                            title={
                              !canWrite
                                ? "Downloading a backup requires write access — it contains the restaurant's full data (staff PINs, customers, orders)."
                                : b.verificationStatus === 'CORRUPT'
                                  ? "This snapshot's stored file is missing or damaged and cannot be downloaded — trigger a fresh snapshot instead."
                                  : downloadingId === b.id
                                    ? 'Securing…'
                                    : 'Download backup'
                            }
                            aria-label="Download backup"
                          >
                            <Download className="w-3.5 h-3.5" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="btn-icon-only"
                            disabled={
                              !cloudSnapshot(b) ||
                              downloadingPdfId === b.id ||
                              b.status !== 'COMPLETED' ||
                              b.verificationStatus === 'CORRUPT' ||
                              !canWrite
                            }
                            onClick={() => handleDownloadPdf(b.restaurantId, b.id)}
                            title={
                              !canWrite
                                ? "Downloading a backup requires write access — it contains the restaurant's full data (staff PINs, customers, orders)."
                                : b.verificationStatus === 'CORRUPT'
                                  ? "This snapshot's stored file is missing or damaged and cannot be rendered — trigger a fresh snapshot instead."
                                  : downloadingPdfId === b.id
                                    ? 'Generating PDF…'
                                    : 'Download as a readable PDF report'
                            }
                            aria-label="Download as PDF"
                          >
                            <FileText className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          {data &&
            data.totalPages !== undefined &&
            data.page !== undefined &&
            data.pageSize !== undefined &&
            data.total !== undefined && (
              <Pager
                page={data.page}
                pageSize={data.pageSize}
                total={data.total}
                totalPages={data.totalPages}
                onPage={setPage}
                loading={loading}
              />
            )}
        </div>
      )}

      {/* Preview: read-only. It never restores anything by itself — Restore is a separate,
          typed-confirmation step opened from here (see restoreConfirmOpen below). */}
      {restoreModalTarget && (
        <Modal
          title="Preview backup (read-only)"
          onClose={() => setRestoreModalTarget(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setRestoreModalTarget(null)}>
                Close
              </Button>
              {restorePreviewJob?.previewSummary?.restorableInCloud && (
                <Button
                  variant="accent"
                  disabled={!canWrite}
                  title={canWrite ? undefined : "You don't have permission to restore backups"}
                  onClick={() => {
                    setRestoreConfirmText('');
                    setRestoreConfirmOpen(true);
                  }}
                >
                  Restore…
                </Button>
              )}
            </>
          }
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {restorePreviewJob?.previewSummary?.restorableInCloud ? (
              <div className="banner" role="note">
                <span>
                  <strong>{restorePreviewJob.previewSummary.scope === 'MENU' ? 'Menu only' : 'Operational restore'}</strong>
                  <br />
                  After a safety snapshot, matching records are updated and missing records inserted.
                  {restorePreviewJob.previewSummary.scope === 'MENU'
                    ? ' Only menu categories and items are included. Orders remain unchanged.'
                    : ' Existing settled orders and protected records remain guarded.'}
                  <br />
                  Excluded: {(restorePreviewJob.previewSummary.notRestored as string[]).join(', ')}.
                  <br />
                  <strong>Target:</strong> {restorePreviewJob.previewSummary.targetEnvironment}
                </span>
              </div>
            ) : restorePreviewJob ? (
              <div className="banner banner-error" role="note">
                {(restorePreviewJob.previewSummary?.notRestored as string[] | undefined)?.[0] ??
                  'This backup cannot be restored from the cloud.'}
              </div>
            ) : null}

            {previewLoading ? (
              <div className="page-loading">Reading the backup…</div>
            ) : restorePreviewJob ? (
              <div
                style={{
                  background: 'var(--jv-surface-subtle)',
                  border: '1px solid var(--jv-border)',
                  borderRadius: 8,
                  padding: 12,
                  fontSize: 13
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                  <span style={{ color: 'var(--jv-text-muted)' }}>Restaurant:</span>
                  <strong>{restoreModalTarget.restaurantName}</strong>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                  <span style={{ color: 'var(--jv-text-muted)' }}>Backup taken:</span>
                  <span>{new Date(restoreModalTarget.createdAt).toLocaleString('en-IN')}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 10 }}>
                  <span style={{ color: 'var(--jv-text-muted)' }}>Size (compressed):</span>
                  <span>{formatBytes(restoreModalTarget.sizeBytes)}</span>
                </div>
                <div style={{ color: 'var(--jv-text-muted)', marginBottom: 4 }}>Contents</div>
                {Object.keys(restorePreviewJob.previewSummary?.counts ?? {}).length === 0 ? (
                  <div style={{ color: 'var(--jv-text-light)' }}>No record lists found in this backup.</div>
                ) : (
                  Object.entries(restorePreviewJob.previewSummary.counts as Record<string, number>).map(([name, count]) => (
                    <div key={name} style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span>{name}</span>
                      <strong>{count}</strong>
                    </div>
                  ))
                )}
              </div>
            ) : null}
          </div>
        </Modal>
      )}

      {/* Restore confirmation: a separate, typed-confirmation step. Restoring unconditionally
          overwrites current data for every record type the backup covers, so a click alone is
          not enough — the operator must type the restaurant's name to proceed. */}
      {restoreConfirmOpen &&
        restoreModalTarget &&
        (() => {
          const requiredPhrase = restoreModalTarget.restaurantName.trim().toUpperCase();
          const matched = restoreConfirmText.trim().toUpperCase() === requiredPhrase;
          return (
            <Modal
              title="Confirm restore"
              onClose={() => {
                setRestoreConfirmOpen(false);
                setRestoreConfirmText('');
              }}
              footer={
                <>
                  <Button
                    variant="ghost"
                    disabled={restoring}
                    onClick={() => {
                      setRestoreConfirmOpen(false);
                      setRestoreConfirmText('');
                    }}
                  >
                    Cancel
                  </Button>
                  <Button variant="danger" disabled={!matched || restoring} onClick={handleConfirmRestore}>
                    {restoring ? 'Restoring…' : 'Restore this data'}
                  </Button>
                </>
              }
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div className="banner banner-error" role="alert">
                  A safety snapshot of <strong>{restoreModalTarget.restaurantName}</strong> will be taken first.
                  {restorePreviewJob?.previewSummary?.scope === 'MENU'
                    ? ' Only menu items and categories will be written. Orders are excluded.'
                    : ' Eligible synced records and orders will be written. Protected records remain excluded.'}
                  Matching records may overwrite newer edits. Terminals receive these changes on their next sync.
                </div>
                <div className="form-field">
                  <label htmlFor="restore-confirm-input">
                    Type <strong>{requiredPhrase}</strong> to confirm
                  </label>
                  <input
                    id="restore-confirm-input"
                    type="text"
                    value={restoreConfirmText}
                    onChange={(e) => setRestoreConfirmText(e.target.value)}
                    placeholder={requiredPhrase}
                    autoComplete="off"
                  />
                </div>
              </div>
            </Modal>
          );
        })()}

      {/* Trigger Snapshot Modal */}
      {showTriggerModal && (
        <Modal
          title="Trigger Operator Snapshot"
          onClose={() => setShowTriggerModal(false)}
          footer={
            <>
              <Button type="button" variant="ghost" disabled={triggering} onClick={() => setShowTriggerModal(false)}>
                Cancel
              </Button>
              {/* Inside the form via the `form` attribute so Enter and the button both submit it. */}
              <Button
                type="submit"
                form="trigger-snapshot-form"
                variant="accent"
                disabled={triggering || data?.stats.storageConfigured === false}
              >
                {triggering ? 'Creating Snapshot...' : 'Create Snapshot Now'}
              </Button>
            </>
          }
        >
          <form id="trigger-snapshot-form" onSubmit={handleTriggerSnapshot} className="modal-form">
            {/* BUG-070/071: say so up front instead of letting the operator hit an error. A server that has not been
                redeployed with storage support can still report this; everything else degrades gracefully around it. */}
            {data?.stats.storageConfigured === false ? (
              <div className="signing-status-card signing-status-card-error" role="alert">
                <AlertTriangle className="w-4 h-4" style={{ flexShrink: 0 }} />
                <span>
                  Backup storage is not configured on this server, so snapshots cannot be created yet. Set{' '}
                  <code>BACKUP_LOCAL_DIR</code> (works out of the box) or the <code>BACKUP_S3_*</code> variables for an off-site
                  bucket, then restart the API.
                </span>
              </div>
            ) : (
              <div className="signing-status-card signing-status-card-ready">
                <Database className="w-4 h-4" style={{ flexShrink: 0 }} />
                <span>
                  {data?.stats.storageNote ??
                    (data?.stats.storageMode === 's3'
                      ? 'Stored off-site in the configured bucket.'
                      : "Stored on this server's own disk.")}
                </span>
              </div>
            )}
            {triggerError && (
              <div className="banner banner-error" role="alert">
                {triggerError}
              </div>
            )}
            <div className="form-field">
              <label htmlFor="restaurant-select">Target Restaurant</label>
              <select
                id="restaurant-select"
                value={selectedRestaurantId}
                onChange={(e) => setSelectedRestaurantId(e.target.value)}
                required
              >
                {restaurants.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="snapshot-warning-notice">
              <AlertTriangle className="w-4 h-4 text-amber-600 flex-shrink-0" />
              <span>
                This exports the restaurant's cloud-side data (restaurant, branches, staff, devices, subscriptions, synced
                menu/orders) as a compressed snapshot, uploaded to backup storage and audited under your Super Admin credentials.
                Passwords and device credentials are never included.
              </span>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
