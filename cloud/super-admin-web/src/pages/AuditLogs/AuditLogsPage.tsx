import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../../api/client';
import type { AuditLogPage } from '../../api/types';
import { Badge, Button, Card, EmptyState, FilterTabs, Modal, SearchBar, SkeletonTable } from '../../components/ui';
import { FileText, Eye, Download } from 'lucide-react';
import { exportRowsToCsv } from '../../lib/csvExport';
import { formatAuditEvent } from '../../lib/auditFormatter';
import '../../components/shared.css';

const LIMIT = 25;
const EXPORT_PAGE_SIZE = 100;

/**
 * Most rows are routine automated chatter (backup verification, activation-key redemption) that
 * drowns out the handful a Super Admin actually wants to review — who on the platform or tenant
 * side did what. "Team actions" (PLATFORM + TENANT, no SYSTEM) is the default view; "All activity"
 * and "System only" are one click away for when the automated trail itself is what's needed.
 */
type ActorView = 'TEAM' | 'ALL' | 'SYSTEM';
const ACTOR_VIEW_PARAM: Record<ActorView, string> = {
  TEAM: 'PLATFORM,TENANT',
  ALL: '',
  SYSTEM: 'SYSTEM'
};

type DateRange = 'TODAY' | '7D' | '30D' | 'ALL';
function sinceFor(range: DateRange): string | undefined {
  if (range === 'ALL') return undefined;
  const now = new Date();
  if (range === 'TODAY') return new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
  const days = range === '7D' ? 7 : 30;
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString();
}

export function AuditLogsPage() {
  const [data, setData] = useState<AuditLogPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [categories, setCategories] = useState<string[]>([]);
  const [category, setCategory] = useState('');
  const [actorView, setActorView] = useState<ActorView>('TEAM');
  const [dateRange, setDateRange] = useState<DateRange>('7D');
  const [action, setAction] = useState('');
  const [page, setPage] = useState(1);

  // Detail inspection modal
  const [selectedLog, setSelectedLog] = useState<AuditLogPage['rows'][number] | null>(null);

  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    api
      .get<Array<{ category: string }>>('/api/v1/audit-logs/categories')
      .then((rows) => setCategories(rows.map((r) => r.category)))
      .catch(() => setCategories([]));
  }, []);

  const load = useCallback(() => {
    setLoading(true);
    const params = new URLSearchParams({ page: String(page), limit: String(LIMIT) });
    if (category) params.set('category', category);
    if (ACTOR_VIEW_PARAM[actorView]) params.set('actorType', ACTOR_VIEW_PARAM[actorView]);
    if (action.trim()) params.set('action', action.trim());
    const since = sinceFor(dateRange);
    if (since) params.set('since', since);
    api
      .get<AuditLogPage>(`/api/v1/audit-logs?${params.toString()}`)
      .then((res) => {
        setData(res);
        setError(null);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Failed to load audit logs'))
      .finally(() => setLoading(false));
  }, [page, category, actorView, dateRange, action]);

  useEffect(load, [load]);

  const totalPages = data ? Math.max(1, Math.ceil(data.total / LIMIT)) : 1;

  async function handleExportCsv() {
    setExporting(true);
    try {
      const params = new URLSearchParams({ limit: String(EXPORT_PAGE_SIZE) });
      if (category) params.set('category', category);
      if (ACTOR_VIEW_PARAM[actorView]) params.set('actorType', ACTOR_VIEW_PARAM[actorView]);
      if (action.trim()) params.set('action', action.trim());
      const since = sinceFor(dateRange);
      if (since) params.set('since', since);

      const allRows: AuditLogPage['rows'] = [];
      let fetchPage = 1;
      let total = Infinity;
      while (allRows.length < total && fetchPage <= 200) {
        params.set('page', String(fetchPage));
        const res = await api.get<AuditLogPage>(`/api/v1/audit-logs?${params.toString()}`);
        allRows.push(...res.rows);
        total = res.total;
        if (res.rows.length === 0) break;
        fetchPage += 1;
      }

      exportRowsToCsv(`jamanvaar_audit_logs_${new Date().toISOString().slice(0, 10)}.csv`, allRows, [
        { header: 'Action', value: (r) => r.action },
        { header: 'Category', value: (r) => r.category },
        { header: 'Actor Type', value: (r) => r.actorType },
        { header: 'Actor Name', value: (r) => r.actorName || '' },
        { header: 'Actor Role', value: (r) => r.actorRole || '' },
        { header: 'Actor ID', value: (r) => r.actorId || '' },
        { header: 'Restaurant Name', value: (r) => r.restaurantName || '' },
        { header: 'Restaurant ID', value: (r) => r.restaurantId || '' },
        { header: 'Timestamp', value: (r) => new Date(r.createdAt).toISOString() }
      ]);
    } catch {
      setError('Failed to export audit logs');
    } finally {
      setExporting(false);
    }
  }

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Platform Audit Logs</h1>
          <p className="page-subtitle">
            Immutable, cryptographically anchored operational event trail — tracking every platform action across all tenants.
          </p>
        </div>
        <Button variant="ghost" onClick={handleExportCsv} disabled={exporting || !data || data.total === 0}>
          <Download className="w-4 h-4" />
          <span>{exporting ? 'Exporting…' : 'Export CSV'}</span>
        </Button>
      </div>

      <div style={{ marginTop: 12 }}>
        <FilterTabs
          options={[
            { id: 'TEAM', label: 'Team actions' },
            { id: 'ALL', label: 'All activity' },
            { id: 'SYSTEM', label: 'System only' }
          ]}
          value={actorView}
          onChange={(val) => {
            setPage(1);
            setActorView(val);
          }}
        />
        <p className="muted" style={{ fontSize: 12, marginTop: 6, marginBottom: 0 }}>
          {actorView === 'TEAM'
            ? 'Showing what platform staff and tenant staff did — routine automated activity (backups, activation checks) is hidden.'
            : actorView === 'SYSTEM'
            ? 'Showing only automated/system events.'
            : 'Showing everything, including routine automated events.'}
        </p>
      </div>

      <div className="toolbar" style={{ marginTop: 12 }}>
        <SearchBar
          value={action}
          onChange={(val) => {
            setPage(1);
            setAction(val);
          }}
          placeholder="Search by action keyword…"
          width="280px"
        />

        <select
          value={category}
          onChange={(e) => {
            setPage(1);
            setCategory(e.target.value);
          }}
          style={{ height: 38, padding: '0 12px', borderRadius: 8, border: '1px solid var(--jv-border)', fontSize: 13, background: 'var(--jv-surface-card)' }}
        >
          <option value="">All Categories</option>
          {categories.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>

        <select
          value={dateRange}
          onChange={(e) => {
            setPage(1);
            setDateRange(e.target.value as DateRange);
          }}
          style={{ height: 38, padding: '0 12px', borderRadius: 8, border: '1px solid var(--jv-border)', fontSize: 13, background: 'var(--jv-surface-card)' }}
        >
          <option value="TODAY">Today</option>
          <option value="7D">Last 7 days</option>
          <option value="30D">Last 30 days</option>
          <option value="ALL">All time</option>
        </select>

        {(action || category || actorView !== 'TEAM' || dateRange !== '7D') && (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => {
              setAction('');
              setCategory('');
              setActorView('TEAM');
              setDateRange('7D');
              setPage(1);
            }}
          >
            Reset to default view
          </button>
        )}

        <div className="spacer" />
        <span className="muted" style={{ fontSize: 13 }}>
          {data ? `${data.total} recorded events` : 'Loading events…'}
        </span>
      </div>

      {error && <div className="page-error">{error}</div>}

      {loading && !data && <SkeletonTable rows={10} cols={5} />}

      {data && (
        <Card>
          {data.rows.length === 0 ? (
            <EmptyState
              icon={<FileText className="w-6 h-6 text-slate-400" />}
              title="No matching audit events"
              description="Try modifying search keywords, widening the date range, or switching to \u201cAll activity\u201d."
              action={
                (action || category || actorView !== 'TEAM' || dateRange !== '7D') ? (
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setAction('');
                      setCategory('');
                      setActorView('TEAM');
                      setDateRange('7D');
                      setPage(1);
                    }}
                  >
                    Reset to default view
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <>
              <div className="data-table-container">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th style={{ minWidth: 320 }}>Event & Operational Activity</th>
                      <th>Category</th>
                      <th>Actor</th>
                      <th>Restaurant</th>
                      <th>Timestamp</th>
                      <th style={{ textAlign: 'right' }}>Inspect</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.rows.map((row) => {
                      const event = formatAuditEvent(row.action, row.category);
                      return (
                        <tr key={row.id}>
                          <td>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                <button
                                  type="button"
                                  className="table-link"
                                  style={{ fontWeight: 700, fontSize: 13.5, background: 'none', border: 'none', padding: 0, cursor: 'pointer', textAlign: 'left' }}
                                  onClick={() => setSelectedLog(row)}
                                >
                                  {event.title}
                                </button>
                                <span className="mono" style={{ fontSize: 11, color: 'var(--jv-text-secondary)', background: 'var(--jv-bg-muted)', padding: '1px 6px', borderRadius: 4, border: '1px solid var(--jv-border)' }}>
                                  {row.action}
                                </span>
                              </div>
                              <span style={{ fontSize: 12, color: 'var(--jv-text-secondary)', lineHeight: 1.35 }}>
                                {event.description}
                              </span>
                            </div>
                          </td>
                          <td>
                            <span className={`badge badge-${event.badgeTone}`}>{event.category}</span>
                          </td>
                          <td>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                              <span
                                className={`badge ${
                                  row.actorType === 'PLATFORM'
                                    ? 'badge-accent'
                                    : row.actorType === 'SYSTEM'
                                    ? 'badge-neutral'
                                    : 'badge-gold'
                                }`}
                              >
                                {row.actorType}
                              </span>
                              {row.actorName && (
                                <span style={{ fontSize: 12 }}>
                                  {row.actorName}
                                  {row.actorRole && <span className="muted"> · {row.actorRole}</span>}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="muted" style={{ fontSize: 12.5 }}>
                            {row.restaurantName ?? (row.restaurantId ? row.restaurantId.slice(0, 10) + '…' : '—')}
                          </td>
                          <td style={{ fontSize: 12.5, whiteSpace: 'nowrap' }}>
                            {new Date(row.createdAt).toLocaleDateString('en-IN', {
                              day: 'numeric',
                              month: 'short',
                              year: 'numeric',
                              hour: '2-digit',
                              minute: '2-digit',
                              second: '2-digit'
                            })}
                          </td>
                          <td style={{ textAlign: 'right' }}>
                            <Button size="sm" variant="ghost" onClick={() => setSelectedLog(row)}>
                              <Eye className="w-3.5 h-3.5" />
                              <span>Details</span>
                            </Button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="pagination">
                <button
                  className="btn btn-ghost btn-sm"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  Previous
                </button>
                <span style={{ fontSize: 13 }}>
                  Page <strong>{data.page}</strong> of <strong>{totalPages}</strong> ({data.total} events)
                </span>
                <button
                  className="btn btn-ghost btn-sm"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                >
                  Next
                </button>
              </div>
            </>
          )}
        </Card>
      )}

      {/* Audit Detail Modal */}
      {selectedLog && (
        <Modal
          title={`Audit Event Details — ${selectedLog.action}`}
          onClose={() => setSelectedLog(null)}
          footer={
            <Button variant="ghost" onClick={() => setSelectedLog(null)}>
              Close
            </Button>
          }
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <dl className="detail-list">
              <dt>Action</dt>
              <dd className="mono" style={{ fontWeight: 700, color: 'var(--jv-text)' }}>{selectedLog.action}</dd>
              <dt>Category</dt>
              <dd><Badge tone="neutral">{selectedLog.category}</Badge></dd>
              <dt>Actor Type</dt>
              <dd><span className="badge badge-accent">{selectedLog.actorType}</span></dd>
              <dt>Actor</dt>
              <dd>
                {selectedLog.actorName ? (
                  <>
                    <strong>{selectedLog.actorName}</strong>
                    {selectedLog.actorRole && <span className="muted" style={{ marginLeft: 6 }}>({selectedLog.actorRole})</span>}
                  </>
                ) : (
                  <span className="mono">{selectedLog.actorId || 'Platform Service'}</span>
                )}
              </dd>
              <dt>Target Restaurant</dt>
              <dd>
                {selectedLog.restaurantName ? (
                  <strong>{selectedLog.restaurantName}</strong>
                ) : (
                  <span className="mono">{selectedLog.restaurantId || 'Platform Global'}</span>
                )}
              </dd>
              <dt>Event Timestamp</dt>
              <dd>{new Date(selectedLog.createdAt).toLocaleString('en-IN')}</dd>
            </dl>

            {selectedLog.details && (
              <div style={{ marginTop: 8 }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--jv-text-secondary)', marginBottom: 6 }}>
                  Event Payload Details (reason, before/after values, and other recorded context):
                </div>
                <pre style={{ background: 'var(--jv-surface-subtle)', padding: 12, borderRadius: 8, fontSize: 12, fontFamily: 'monospace', overflowX: 'auto', border: '1px solid var(--jv-border)' }}>
                  {JSON.stringify(selectedLog.details, null, 2)}
                </pre>
              </div>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}
