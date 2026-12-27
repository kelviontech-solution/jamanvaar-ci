import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../../api/client';
import type { SyncConflict, SyncEventLog, SyncMetrics } from '../../api/types';
import {
  Badge,
  Button,
  Card,
  Modal,
  SearchBar,
  useAdminConfirm
} from '../../components/ui';
import {
  Activity,
  RefreshCw,
  AlertCircle,
  CheckCircle2,
  GitMerge,
  ArrowRight,
  ShieldCheck,
  Server,
  Filter
} from 'lucide-react';
import '../../components/shared.css';

export function SyncMonitorPage() {
  const { confirm, confirmDialog } = useAdminConfirm();
  const [metrics, setMetrics] = useState<SyncMetrics | null>(null);
  const [logs, setLogs] = useState<SyncEventLog[]>([]);
  const [conflicts, setConflicts] = useState<SyncConflict[]>([]);
  // security-audit: the real total (289) disagreed with the tab label, which derived its count
  // from this same array after the backend silently capped it at 100 rows. The backend now
  // returns the true total alongside the (still-capped, for payload size) rows.
  const [conflictsTotal, setConflictsTotal] = useState(0);
  const [conflictsTruncated, setConflictsTruncated] = useState(false);
  const [activeTab, setActiveTab] = useState<'LOGS' | 'CONFLICTS'>('LOGS');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Selected conflict for inspection & resolution
  const [selectedConflict, setSelectedConflict] = useState<SyncConflict | null>(null);
  const [resolving, setResolving] = useState(false);
  // security-audit: a free-form JSON textarea let an operator type ANY shape into the stored
  // record, including keys that exist in neither version. Replaced with a per-field choice
  // (local or cloud), restricted to the fields that actually differ -- nothing else can change.
  const [fieldChoices, setFieldChoices] = useState<Record<string, 'local' | 'cloud'>>({});

  function diffFields(conflict: SyncConflict): string[] {
    const local = (conflict.localVersion ?? {}) as Record<string, unknown>;
    const cloud = (conflict.cloudVersion ?? {}) as Record<string, unknown>;
    const keys = new Set([...Object.keys(local), ...Object.keys(cloud)]);
    return Array.from(keys).filter((k) => JSON.stringify(local[k]) !== JSON.stringify(cloud[k])).sort();
  }

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 3500);
  };

  const loadData = useCallback(() => {
    setLoading(true);
    setError(null);
    Promise.all([
      api.get<SyncMetrics>('/api/v1/platform/telemetry/sync-metrics'),
      api.get<SyncEventLog[]>('/api/v1/platform/telemetry/sync-logs'),
      api.get<{ rows: SyncConflict[]; total: number; truncated: boolean }>('/api/v1/platform/telemetry/conflicts')
    ])
      .then(([m, l, c]) => {
        setMetrics(m);
        setLogs(l);
        setConflicts(c.rows);
        setConflictsTotal(c.total);
        setConflictsTruncated(c.truncated);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Failed to load sync telemetry'))
      .finally(() => setLoading(false));
  }, []);

  useEffect(loadData, [loadData]);

  async function handleResolveConflict(strategy: 'CLOUD_WINS' | 'LOCAL_WINS' | 'MANUAL_MERGE') {
    if (!selectedConflict) return;
    const fields = diffFields(selectedConflict);
    const local = (selectedConflict.localVersion ?? {}) as Record<string, unknown>;
    const cloud = (selectedConflict.cloudVersion ?? {}) as Record<string, unknown>;

    const mergedVersion =
      strategy === 'MANUAL_MERGE'
        ? { ...cloud, ...Object.fromEntries(fields.filter((f) => fieldChoices[f] === 'local').map((f) => [f, local[f]])) }
        : undefined;

    const summary =
      strategy === 'CLOUD_WINS' ? `Every field (${fields.length || 'no'} differing) takes the cloud value. The terminal's local edits are discarded.`
      : strategy === 'LOCAL_WINS' ? `Every field (${fields.length || 'no'} differing) takes the terminal's local value. The cloud's stored value is discarded.`
      : `${fields.filter((f) => fieldChoices[f] === 'local').length} of ${fields.length} differing field(s) take the local value; the rest take cloud.`;
    if (!(await confirm({
      title: 'Apply this conflict resolution?',
      message: `This permanently overwrites the stored ${selectedConflict.entityType} record. ${summary} This cannot be undone, and the conflict cannot be resolved again.`,
      confirmLabel: 'Apply',
      danger: true
    }))) return;

    setResolving(true);
    try {
      await api.post(`/api/v1/platform/telemetry/conflicts/${selectedConflict.id}/resolve`, { strategy, mergedVersion });
      showToast(`Conflict resolved with strategy: ${strategy}`);
      setSelectedConflict(null);
      loadData();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Failed to resolve conflict');
    } finally {
      setResolving(false);
    }
  }

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          {/* security-audit: matches the sidebar's own "Sync & Conflict Monitor" label. */}
          <h1 className="page-title">Sync & Conflict Monitor</h1>
          <p className="page-subtitle">
            Authoritative platform sync telemetry, order replication latency, LAN mesh health, and multi-version conflict resolution.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 10 }}>
          <Button variant="ghost" onClick={loadData}>
            <RefreshCw className="w-4 h-4 mr-1" /> Refresh
          </Button>
        </div>
      </div>

      {toast && <div className="floating-toast">{toast}</div>}

      {/* Sync Operational Metric KPIs */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 16, marginBottom: 20 }}>
        <div style={{ background: 'var(--jv-surface-card)', border: '1px solid var(--jv-border)', borderRadius: 12, padding: '16px 20px', boxShadow: '0 1px 3px rgba(0,0,0,0.05)' }}>
          <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--jv-text-muted)', textTransform: 'uppercase' }}>24h Sync Events</span>
          <div style={{ fontSize: 24, fontWeight: 900, color: 'var(--jv-text)', marginTop: 4 }}>
            {metrics?.events24h ?? '—'}
          </div>
        </div>

        <div style={{ background: 'var(--jv-surface-card)', border: '1px solid var(--jv-ok-line)', borderRadius: 12, padding: '16px 20px', boxShadow: '0 1px 3px rgba(0,0,0,0.05)' }}>
          <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--jv-success-text)', textTransform: 'uppercase' }}>Replication Success Rate</span>
          <div style={{ fontSize: 24, fontWeight: 900, color: '#15803d', marginTop: 4 }}>
            {metrics?.successRatePercent !== undefined ? `${metrics.successRatePercent}%` : '—'}
          </div>
          {/* security-audit: a sync that writes but produces a conflict used to count as fully
              successful here -- it's now counted against this rate too, not just shown separately
              in the Pending Conflicts tile. */}
          {!!metrics?.pendingConflictsLast24h && (
            <div style={{ fontSize: 11, color: 'var(--jv-text-muted)', marginTop: 2 }}>
              Includes {metrics.pendingConflictsLast24h} conflict(s) opened in the last 24h
            </div>
          )}
        </div>

        <div style={{ background: 'var(--jv-surface-card)', border: '1px solid var(--jv-border)', borderRadius: 12, padding: '16px 20px', boxShadow: '0 1px 3px rgba(0,0,0,0.05)' }}>
          {/* B2-026: "Active Reporting Terminals" read like a live online count (Device Fleet's own
              "ONLINE" tile, a 2-minute window) but this one counts anything that reported in the
              last 24h (see sync-observability.service.ts's own comment) — a real, different, and
              useful metric, just not labelled as covering a different window. An operator
              comparing the two pages saw "1 vs 9" with nothing explaining why. Named and grouped
              like the sibling "24h Sync Events" tile right next to it, which already says its own
              window in its own label. */}
          <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--jv-text-muted)', textTransform: 'uppercase' }}>Terminals Reporting (24h)</span>
          <div style={{ fontSize: 24, fontWeight: 900, color: 'var(--jv-info-text)', marginTop: 4 }}>
            {metrics?.activeSyncingDevices ?? '—'}
          </div>
        </div>

        <div style={{ background: 'var(--jv-surface-card)', border: '1px solid var(--jv-err-line)', borderRadius: 12, padding: '16px 20px', boxShadow: '0 1px 3px rgba(0,0,0,0.05)' }}>
          <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--jv-error-text)', textTransform: 'uppercase' }}>Pending Conflicts</span>
          <div style={{ fontSize: 24, fontWeight: 900, color: 'var(--jv-error-text)', marginTop: 4 }}>
            {metrics?.pendingConflicts ?? 0}
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div style={{ display: 'flex', gap: 10, borderBottom: '1px solid var(--jv-border)', paddingBottom: 12, marginBottom: 20 }}>
        <Button
          variant={activeTab === 'LOGS' ? 'primary' : 'ghost'}
          onClick={() => setActiveTab('LOGS')}
        >
          <Activity className="w-4 h-4 mr-1.5" /> Live Sync Event Stream ({logs.length})
        </Button>
        <Button
          variant={activeTab === 'CONFLICTS' ? 'primary' : 'ghost'}
          onClick={() => setActiveTab('CONFLICTS')}
        >
          {/* security-audit: this used to count the (possibly capped) rows array instead of the
              real total -- the exact "289 unresolved" vs "(100 Active)" disagreement the audit
              found. Both this and the KPI tile above now read the same authoritative count. */}
          <GitMerge className="w-4 h-4 mr-1.5" /> Sync Conflict Inspector ({metrics?.pendingConflicts ?? 0} Active)
        </Button>
      </div>

      {/* View 1: Live Event Stream */}
      {activeTab === 'LOGS' && (
        <Card>
          <h3 style={{ margin: '0 0 16px', fontSize: 16, fontWeight: 800 }}>Live Synchronization Stream</h3>
          {logs.length === 0 ? (
            <div style={{ padding: 48, textAlign: 'center', color: 'var(--jv-text-light)' }}>
              No sync events reported in this period.
            </div>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                <thead>
                  <tr style={{ borderBottom: '2px solid var(--jv-border-subtle)', textAlign: 'left', color: 'var(--jv-text-muted)' }}>
                    <th style={{ padding: '12px 14px' }}>Entity & Action</th>
                    <th style={{ padding: '12px 14px' }}>Restaurant / Outlet</th>
                    <th style={{ padding: '12px 14px' }}>Device</th>
                    <th style={{ padding: '12px 14px' }}>Status</th>
                    <th style={{ padding: '12px 14px' }}>Latency</th>
                    <th style={{ padding: '12px 14px' }}>Payload</th>
                    <th style={{ padding: '12px 14px' }}>Timestamp</th>
                  </tr>
                </thead>
                <tbody>
                  {logs.map((log) => (
                    <tr key={log.id} style={{ borderBottom: '1px solid var(--jv-border-subtle)' }}>
                      <td style={{ padding: '14px' }}>
                        <strong style={{ color: 'var(--jv-text)' }}>{log.entityType}</strong>{' '}
                        <span style={{ color: 'var(--jv-text-muted)', fontSize: 11, marginLeft: 6 }}>
                          <code>{log.action}</code>
                        </span>
                      </td>
                      <td style={{ padding: '14px' }}>
                        {log.restaurant?.name || 'Central Platform'}
                      </td>
                      <td style={{ padding: '14px', color: 'var(--jv-text-muted)' }}>
                        {log.device ? `${log.device.type} Terminal` : 'Cloud Bridge'}
                      </td>
                      <td style={{ padding: '14px' }}>
                        <Badge tone={log.status === 'SUCCESS' ? 'success' : 'error'}>
                          {log.status}
                        </Badge>
                      </td>
                      <td style={{ padding: '14px', color: log.latencyMs > 200 ? 'var(--jv-accent-text)' : '#16a34a' }}>
                        {log.latencyMs} ms
                      </td>
                      <td style={{ padding: '14px', color: 'var(--jv-text-muted)' }}>
                        {(log.payloadSize / 1024).toFixed(1)} KB
                      </td>
                      <td style={{ padding: '14px', color: 'var(--jv-text-muted)' }}>
                        {new Date(log.timestamp).toLocaleString('en-IN')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {/* View 2: Conflict Inspector */}
      {activeTab === 'CONFLICTS' && (
        <Card>
          <h3 style={{ margin: '0 0 8px', fontSize: 16, fontWeight: 800 }}>
            Multi-Version Synchronization Conflicts ({conflictsTotal} total)
          </h3>
          {conflictsTruncated && (
            <div className="banner" role="note" style={{ marginBottom: 12, fontSize: 12.5 }}>
              Showing the {conflicts.length} most recent of {conflictsTotal} conflicts. Resolve some of these to see older ones.
            </div>
          )}
          {conflicts.length === 0 ? (
            <div style={{ padding: 48, textAlign: 'center', color: 'var(--jv-text-light)' }}>
              <CheckCircle2 className="w-8 h-8 mx-auto mb-2 text-emerald-500" />
              All data versions across Cloud and Edge terminals are currently in full sync.
            </div>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                <thead>
                  <tr style={{ borderBottom: '2px solid var(--jv-border-subtle)', textAlign: 'left', color: 'var(--jv-text-muted)' }}>
                    <th style={{ padding: '12px 14px' }}>Entity</th>
                    <th style={{ padding: '12px 14px' }}>Restaurant</th>
                    <th style={{ padding: '12px 14px' }}>Reason</th>
                    <th style={{ padding: '12px 14px' }}>Status</th>
                    <th style={{ padding: '12px 14px' }}>Detected At</th>
                    <th style={{ padding: '12px 14px', textAlign: 'right', position: 'sticky', right: 0, background: 'var(--jv-bg)' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {conflicts.map((c) => (
                    <tr key={c.id} style={{ borderBottom: '1px solid var(--jv-border-subtle)' }}>
                      <td style={{ padding: '14px' }}>
                        <strong style={{ color: 'var(--jv-text)' }}>{c.entityType}</strong>
                        <div style={{ color: 'var(--jv-text-light)', fontSize: 11 }}>ID: {c.entityId}</div>
                      </td>
                      <td style={{ padding: '14px' }}>{c.restaurant?.name}</td>
                      <td style={{ padding: '14px', color: 'var(--jv-text-secondary)', maxWidth: 320 }}>
                        {c.reason}
                      </td>
                      <td style={{ padding: '14px' }}>
                        <Badge tone={c.resolution === 'PENDING' ? 'warning' : 'success'}>
                          {c.resolution}
                        </Badge>
                      </td>
                      <td style={{ padding: '14px', color: 'var(--jv-text-muted)' }}>
                        {new Date(c.createdAt).toLocaleString('en-IN')}
                      </td>
                      <td style={{ padding: '14px', textAlign: 'right', position: 'sticky', right: 0, background: 'var(--jv-surface)', boxShadow: '-6px 0 6px -6px rgba(0,0,0,0.12)' }}>
                        <Button
                          variant="accent"
                          size="sm"
                          onClick={() => {
                            setSelectedConflict(c);
                            setFieldChoices(Object.fromEntries(diffFields(c).map((f) => [f, 'cloud' as const])));
                          }}
                        >
                          <GitMerge className="w-3.5 h-3.5 mr-1" /> {c.resolution === 'PENDING' ? 'Inspect & Resolve' : 'View'}
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {/* Conflict Resolution Modal */}
      {selectedConflict && (
        <Modal title={`Resolve Sync Conflict: ${selectedConflict.entityType}`} onClose={() => setSelectedConflict(null)}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div style={{ background: 'var(--jv-warning-soft)', border: '1px solid var(--jv-warn-line)', borderRadius: 8, padding: 12, fontSize: 13, color: 'var(--jv-warning-text)' }}>
              <strong>Conflict Cause:</strong> {selectedConflict.reason}
            </div>

            {/* Field-by-field diff -- only fields that actually differ, never the whole raw record. */}
            {(() => {
              const fields = diffFields(selectedConflict);
              const local = (selectedConflict.localVersion ?? {}) as Record<string, unknown>;
              const cloud = (selectedConflict.cloudVersion ?? {}) as Record<string, unknown>;
              const show = (v: unknown) => (v === undefined ? '(not present)' : typeof v === 'string' ? v : JSON.stringify(v));
              return fields.length === 0 ? (
                <div style={{ fontSize: 13, color: 'var(--jv-text-muted)' }}>No fields differ between the two versions.</div>
              ) : (
                <div style={{ border: '1px solid var(--jv-border)', borderRadius: 8, overflow: 'hidden' }}>
                  <table className="data-table" style={{ margin: 0 }}>
                    <thead>
                      <tr>
                        <th>Field</th>
                        <th>📱 Local (terminal)</th>
                        <th>☁️ Cloud (authoritative)</th>
                        <th>Use</th>
                      </tr>
                    </thead>
                    <tbody>
                      {fields.map((f) => (
                        <tr key={f}>
                          <td style={{ fontWeight: 700, fontFamily: 'monospace', fontSize: 12 }}>{f}</td>
                          <td style={{ fontSize: 12, fontFamily: 'monospace', maxWidth: 220, wordBreak: 'break-word' }}>{show(local[f])}</td>
                          <td style={{ fontSize: 12, fontFamily: 'monospace', maxWidth: 220, wordBreak: 'break-word' }}>{show(cloud[f])}</td>
                          <td>
                            {selectedConflict.resolution === 'PENDING' ? (
                              <div style={{ display: 'flex', gap: 10, fontSize: 12 }}>
                                <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                                  <input type="radio" name={`field-${f}`} checked={fieldChoices[f] !== 'local'} onChange={() => setFieldChoices((prev) => ({ ...prev, [f]: 'cloud' }))} />
                                  Cloud
                                </label>
                                <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                                  <input type="radio" name={`field-${f}`} checked={fieldChoices[f] === 'local'} onChange={() => setFieldChoices((prev) => ({ ...prev, [f]: 'local' }))} />
                                  Local
                                </label>
                              </div>
                            ) : (
                              <span style={{ fontSize: 12, color: 'var(--jv-text-muted)' }}>—</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              );
            })()}

            {/* Resolution Buttons */}
            {selectedConflict.resolution !== 'PENDING' ? (
              <div style={{ background: 'var(--jv-surface-subtle)', border: '1px solid var(--jv-border)', borderRadius: 8, padding: 12, fontSize: 13 }}>
                <strong>Already resolved:</strong> {selectedConflict.resolution}
                {selectedConflict.resolvedAt && ` on ${new Date(selectedConflict.resolvedAt).toLocaleString('en-IN')}`}. A resolved conflict cannot be resolved again.
              </div>
            ) : (
              <div>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 700, marginBottom: 8 }}>
                  Choose per field above, or apply one version wholesale. Applying overwrites the stored record and asks you to confirm first.
                </label>
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  <Button
                    variant="primary"
                    onClick={() => handleResolveConflict('CLOUD_WINS')}
                    disabled={resolving}
                  >
                    Apply Cloud Wins (every field)
                  </Button>
                  <Button
                    variant="ghost"
                    onClick={() => handleResolveConflict('LOCAL_WINS')}
                    disabled={resolving}
                  >
                    Accept Terminal Version (every field)
                  </Button>
                  <Button
                    variant="ghost"
                    onClick={() => handleResolveConflict('MANUAL_MERGE')}
                    disabled={resolving || diffFields(selectedConflict).length === 0}
                  >
                    Apply Per-Field Selection Above
                  </Button>
                </div>
              </div>
            )}
          </div>
        </Modal>
      )}
      {confirmDialog}
    </div>
  );
}
