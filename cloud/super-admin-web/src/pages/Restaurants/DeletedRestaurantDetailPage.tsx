import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, ApiError } from '../../api/client';
import type { AuditLogPage, Backup, Branch, RestaurantCore, Subscription } from '../../api/types';
import { Badge, Button, Card, ConfirmModal, EmptyState, SkeletonTable } from '../../components/ui';
import { ArchiveRestore, Download, FileText, ShieldCheck } from 'lucide-react';
import '../../components/shared.css';
import { useAuth } from '../../auth/AuthContext';
import { formatIndianPhone } from '../../lib/formatPhone';
import { formatAuditEvent } from '../../lib/auditFormatter';
import { exportRowsToCsv } from '../../lib/csvExport';

interface DeletedRestaurantDetail extends RestaurantCore {
  branches: Branch[];
  users: Array<{ id: string; email: string; phone: string | null; fullName: string; role: string; status: string; createdAt: string }>;
  subscriptions: Subscription[];
}

export function DeletedRestaurantDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { can } = useAuth();
  const canWrite = can('restaurants', 'write');
  const canWriteOps = can('ops', 'write');
  const [restaurant, setRestaurant] = useState<DeletedRestaurantDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [backups, setBackups] = useState<Backup[] | null>(null);
  const [backupsError, setBackupsError] = useState<string | null>(null);
  const [activity, setActivity] = useState<AuditLogPage | null>(null);
  const [verifyingBackupId, setVerifyingBackupId] = useState<string | null>(null);
  const [downloadingPdfId, setDownloadingPdfId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 3500);
  };

  const load = useCallback(() => {
    if (!id) return;
    setLoading(true);
    api.get<DeletedRestaurantDetail>(`/api/v1/restaurants/deleted/${id}`)
      .then((res) => { setRestaurant(res); setError(null); })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Failed to load this deleted restaurant'))
      .finally(() => setLoading(false));
    api.get<Backup[]>(`/api/v1/restaurants/${id}/backups`)
      .then((res) => { setBackups(res); setBackupsError(null); })
      .catch((err) => { setBackups([]); setBackupsError(err instanceof ApiError ? err.message : 'Failed to load backups'); });
    // The AuditLog table is keyed on restaurantId alone (no join to Restaurant), so a tenant's full
    // operational history -- everything that happened before and including the delete itself --
    // stays queryable after it's gone, the same way its backups do.
    api.get<AuditLogPage>(`/api/v1/audit-logs?restaurantId=${id}&limit=100`)
      .then(setActivity)
      .catch(() => setActivity({ rows: [], total: 0, page: 1, limit: 100 }));
  }, [id]);

  useEffect(load, [load]);

  async function handleVerifyBackup(backupId: string) {
    setVerifyingBackupId(backupId);
    try {
      const res = await api.post<{ verificationStatus: string; verificationNote: string }>(`/api/v1/platform/backups/${backupId}/verify`);
      showToast(`${res.verificationStatus === 'VERIFIED' ? 'Backup verified' : 'Verification failed'}. ${res.verificationNote}`);
      if (id) {
        const updated = await api.get<Backup[]>(`/api/v1/restaurants/${id}/backups`);
        setBackups(updated);
      }
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Failed to verify backup');
    } finally {
      setVerifyingBackupId(null);
    }
  }

  /** The full, readable PDF of this snapshot -- every customer/CRM record, order, staff account,
   *  inventory item and menu entry this restaurant had, not just counts. Same endpoint the active
   *  restaurant workspace's Backup & Recovery tab uses. */
  async function handleDownloadPdf(backupId: string) {
    if (!id) return;
    setDownloadingPdfId(backupId);
    try {
      const file = await api.download(`/api/v1/restaurants/${id}/backups/${backupId}/pdf`);
      const link = document.createElement('a');
      link.href = URL.createObjectURL(file.blob);
      link.download = file.filename ?? `backup-${backupId.slice(0, 8)}.pdf`;
      document.body.appendChild(link);
      link.click();
      setTimeout(() => {
        document.body.removeChild(link);
        URL.revokeObjectURL(link.href);
      }, 200);
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Failed to generate the PDF report');
    } finally {
      setDownloadingPdfId(null);
    }
  }

  async function handleRestore() {
    if (!restaurant) return;
    setRestoring(true);
    try {
      await api.patch(`/api/v1/restaurants/${restaurant.id}/restore`);
      navigate(`/restaurants/${restaurant.id}`);
    } catch {
      setRestoring(false);
    }
  }

  if (loading) return <SkeletonTable rows={6} cols={1} />;
  if (error || !restaurant) return (
    <div className="page-error">
      {error ?? 'Not found'}
      <div style={{ marginTop: 12 }}><Link to="/restaurants/deleted" className="btn btn-ghost btn-sm">Back to Deleted Restaurants</Link></div>
    </div>
  );

  return (
    <div>
      <div className="page-header">
        <div>
          <Link to="/restaurants/deleted" className="muted" style={{ fontSize: 13 }}>&larr; Deleted Restaurants</Link>
          <h1 className="page-title" style={{ marginTop: 6 }}>{restaurant.name}</h1>
          <p className="page-subtitle">
            {restaurant.restaurantCode ?? 'No Restaurant ID'} · Deleted {restaurant.deletedAt ? new Date(restaurant.deletedAt).toLocaleString('en-IN') : ''}
          </p>
        </div>
        <Button variant="primary" onClick={() => setRestoreOpen(true)} disabled={!canWrite}>
          <ArchiveRestore className="w-4 h-4 mr-1" />
          Restore
        </Button>
      </div>

      {toast && (
        <div style={{ padding: '10px 16px', background: '#0B253A', color: '#fff', borderRadius: 8, marginBottom: 16, fontSize: 13, fontWeight: 600 }}>
          {toast}
        </div>
      )}

      <div className="detail-grid">
        <Card className="detail-card">
          <div className="detail-card-title">Details</div>
          <dl className="detail-list">
            <dt>Legal name</dt><dd>{restaurant.legalName ?? '—'}</dd>
            <dt>Mobile</dt><dd>{formatIndianPhone(restaurant.mobile)}</dd>
            <dt>GSTIN</dt><dd className="mono">{restaurant.gstin ?? '—'}</dd>
            <dt>City</dt><dd>{restaurant.city ?? '—'}, {restaurant.state ?? '—'}</dd>
            <dt>Status before delete</dt><dd><Badge tone="neutral">{restaurant.status}</Badge></dd>
            <dt>Created</dt><dd>{new Date(restaurant.createdAt).toLocaleDateString('en-IN')}</dd>
          </dl>
        </Card>

        <Card className="detail-card">
          <div className="detail-card-title">Branches ({restaurant.branches.length})</div>
          {restaurant.branches.length === 0 ? <p className="muted">No branches</p> : (
            <ul className="simple-list">
              {restaurant.branches.map((b) => <li key={b.id}>{b.name} <span className="muted">({b.code})</span></li>)}
            </ul>
          )}
        </Card>

        <Card className="detail-card">
          <div className="detail-card-title">Staff ({restaurant.users.length})</div>
          {restaurant.users.length === 0 ? <p className="muted">No staff on record</p> : (
            <ul className="simple-list">
              {restaurant.users.map((u) => (
                <li key={u.id} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontWeight: 600 }}>{u.fullName}</span>
                  <Badge tone="neutral">{u.role}</Badge>
                  <span className="muted">{u.email}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="detail-card">
          <div className="detail-card-title">Subscriptions ({restaurant.subscriptions.length})</div>
          {restaurant.subscriptions.length === 0 ? <p className="muted">No subscriptions</p> : (
            <ul className="simple-list">
              {restaurant.subscriptions.map((s) => (
                <li key={s.id} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontWeight: 600 }}>{s.plan.name}</span>
                  <Badge tone="neutral">{s.status}</Badge>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Card style={{ marginTop: 16 }}>
        <div className="detail-card-title" style={{ padding: '18px 22px 0' }}>
          <div>
            <span>Data Backup &amp; Workspace History {backupsError ? '' : `(${backups?.length ?? 0})`}</span>
            <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--jv-text-muted)' }}>
              Nothing was destroyed by this delete — every encrypted snapshot taken while this restaurant
              was active is still here (menu, customers/CRM, inventory, orders, staff). Download any one
              below as a full, readable PDF before a permanent cleanup, or to hand the data back to the owner.
            </p>
          </div>
        </div>

        {backups === null ? (
          <div style={{ padding: 22 }}><SkeletonTable rows={3} cols={5} /></div>
        ) : backupsError ? (
          <EmptyState title="Your role does not have access to this area" description={backupsError} />
        ) : backups.length === 0 ? (
          <EmptyState
            title="No backups were ever recorded"
            description="This tenant was deleted before an automatic daily/weekly snapshot was taken, so there is no stored data to restore or export."
          />
        ) : (
          <table className="data-table">
            <thead>
              <tr>
                <th>Created At</th>
                <th>Method</th>
                <th>Cadence</th>
                <th>Size</th>
                <th>Status</th>
                <th>Integrity Verification</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {backups.map((b) => {
                const isVerifying = verifyingBackupId === b.id;
                const isDownloadingPdf = downloadingPdfId === b.id;
                return (
                  <tr key={b.id}>
                    <td>
                      <div style={{ fontWeight: 700 }}>{new Date(b.createdAt).toLocaleString('en-IN')}</div>
                      <div className="mono muted" style={{ fontSize: 11 }}>{b.id}</div>
                    </td>
                    <td><Badge tone="neutral">{b.method}</Badge></td>
                    <td>{b.cadence ? <Badge tone={b.cadence === 'WEEKLY' ? 'warning' : 'neutral'}>{b.cadence}</Badge> : <span className="muted">—</span>}</td>
                    <td>{(b.sizeBytes / 1024).toFixed(1)} KB</td>
                    <td><Badge tone={b.status === 'COMPLETED' ? 'success' : 'error'}>{b.status}</Badge></td>
                    <td>
                      {b.verificationStatus === 'VERIFIED' ? (
                        <Badge tone="success">✓ SHA-256 VERIFIED</Badge>
                      ) : (
                        <Badge tone={b.verificationStatus === 'CORRUPT' ? 'error' : 'neutral'}>{b.verificationStatus === 'CORRUPT' ? 'CORRUPT' : 'UNCHECKED'}</Badge>
                      )}
                    </td>
                    <td>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <Button size="sm" variant="ghost" onClick={() => handleVerifyBackup(b.id)} disabled={isVerifying}>
                          <ShieldCheck className="w-3.5 h-3.5 mr-1" />
                          <span>{isVerifying ? 'Checking…' : 'Verify'}</span>
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => handleDownloadPdf(b.id)}
                          disabled={isDownloadingPdf || b.status !== 'COMPLETED' || b.verificationStatus === 'CORRUPT' || !canWriteOps}
                          title={
                            !canWriteOps
                              ? "Downloading this report requires write access — it contains the restaurant's full data (staff, customers, orders)."
                              : b.verificationStatus === 'CORRUPT'
                              ? "This snapshot's stored file is missing or damaged and cannot be rendered — trigger a fresh snapshot instead."
                              : isDownloadingPdf ? 'Generating PDF…' : 'Download as a readable PDF report'
                          }
                        >
                          <FileText className="w-3.5 h-3.5 mr-1" />
                          <span>{isDownloadingPdf ? 'Generating…' : 'PDF'}</span>
                        </Button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Card>

      <Card style={{ marginTop: 16 }}>
        <div className="detail-card-title" style={{ padding: '18px 22px 0' }}>
          <div>
            <span>Full Activity History ({activity?.total ?? 0})</span>
            <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--jv-text-muted)' }}>
              Every operational event ever recorded for this restaurant — from onboarding through to
              the delete itself — stays here. Nothing is wiped when a tenant is removed.
            </p>
          </div>
          {activity && activity.rows.length > 0 && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                exportRowsToCsv(`audit_logs_${restaurant.name}.csv`, activity.rows, [
                  { header: 'Action', value: (r) => r.action },
                  { header: 'Category', value: (r) => r.category },
                  { header: 'Actor Type', value: (r) => r.actorType },
                  { header: 'Timestamp', value: (r) => r.createdAt }
                ]);
              }}
            >
              <Download className="w-4 h-4" />
              <span>Export CSV</span>
            </Button>
          )}
        </div>

        {!activity ? (
          <div style={{ padding: 20 }}><SkeletonTable rows={4} cols={4} /></div>
        ) : activity.rows.length === 0 ? (
          <EmptyState title="No audit records" description="No operational events were ever recorded for this restaurant." />
        ) : (
          <table className="data-table">
            <thead>
              <tr>
                <th style={{ minWidth: 320 }}>Event &amp; Activity</th>
                <th>Category</th>
                <th>Actor</th>
                <th>Timestamp</th>
              </tr>
            </thead>
            <tbody>
              {activity.rows.map((row) => {
                const event = formatAuditEvent(row.action, row.category);
                return (
                  <tr key={row.id}>
                    <td>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <span style={{ fontWeight: 700, fontSize: 13.5 }}>{event.title}</span>
                          <span className="mono" style={{ fontSize: 9.5, color: 'var(--jv-text-secondary)', background: 'var(--jv-bg-muted)', padding: '1px 5px', borderRadius: 4, border: '1px solid var(--jv-border)' }}>
                            {row.action}
                          </span>
                        </div>
                        <span style={{ fontSize: 12, color: 'var(--jv-text-secondary)', lineHeight: 1.35 }}>{event.description}</span>
                      </div>
                    </td>
                    <td><span className={`badge badge-${event.badgeTone}`}>{event.category}</span></td>
                    <td><span className="badge badge-accent">{row.actorType}</span></td>
                    <td style={{ fontSize: 12.5, whiteSpace: 'nowrap' }}>
                      {new Date(row.createdAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Card>

      {restoreOpen && (
        <ConfirmModal
          isOpen={true}
          title={`Restore "${restaurant.name}"?`}
          message="This brings the restaurant back into the main Restaurants list, exactly as it was when deleted."
          tone="primary"
          isPending={restoring}
          onConfirm={handleRestore}
          onClose={() => setRestoreOpen(false)}
        />
      )}
    </div>
  );
}
