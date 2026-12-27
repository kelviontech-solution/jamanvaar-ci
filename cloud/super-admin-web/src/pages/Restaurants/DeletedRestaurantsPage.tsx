import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../../api/client';
import type { RestaurantListItem } from '../../api/types';
import { Badge, Button, Card, ConfirmModal, EmptyState, SearchBar, SkeletonTable } from '../../components/ui';
import { ArchiveRestore, Trash2 } from 'lucide-react';
import '../../components/shared.css';
import { useAuth } from '../../auth/AuthContext';

/**
 * The full history of every deleted restaurant: nothing is destroyed on delete (see
 * RestaurantsService.softDelete), so everything here is restorable in full, in one click.
 */
export function DeletedRestaurantsPage() {
  const { can } = useAuth();
  const canWrite = can('restaurants', 'write');
  const [restaurants, setRestaurants] = useState<RestaurantListItem[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [restoreTarget, setRestoreTarget] = useState<RestaurantListItem | null>(null);
  const [restorePending, setRestorePending] = useState(false);

  const showToast = (msg: string) => { setToast(msg); setTimeout(() => setToast(null), 3500); };

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    api.get<RestaurantListItem[]>('/api/v1/restaurants/deleted')
      .then((data) => { setRestaurants(data); setError(null); })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Failed to load deleted restaurants'))
      .finally(() => setLoading(false));
  }, []);

  useEffect(load, [load]);

  const filtered = useMemo(() => {
    if (!restaurants) return [];
    if (!search.trim()) return restaurants;
    const q = search.toLowerCase();
    return restaurants.filter((r) =>
      r.name.toLowerCase().includes(q) ||
      (r.restaurantCode ?? '').toLowerCase().includes(q) ||
      (r.users?.[0]?.email ?? '').toLowerCase().includes(q)
    );
  }, [restaurants, search]);

  /** Newest month first; a restaurant with no deletedAt (shouldn't happen, but never crash on it)
   *  falls into its own trailing "Undated" group instead of being silently dropped. */
  const groupedByMonth = useMemo(() => {
    const groups = new Map<string, { label: string; rows: RestaurantListItem[] }>();
    for (const r of filtered) {
      const d = r.deletedAt ? new Date(r.deletedAt) : null;
      const key = d ? `${d.getFullYear()}-${String(d.getMonth()).padStart(2, '0')}` : 'undated';
      const label = d ? d.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }) : 'Undated';
      if (!groups.has(key)) groups.set(key, { label, rows: [] });
      groups.get(key)!.rows.push(r);
    }
    return [...groups.entries()].sort(([a], [b]) => (a === 'undated' ? 1 : b === 'undated' ? -1 : b.localeCompare(a))).map(([, v]) => v);
  }, [filtered]);

  async function handleRestore() {
    if (!restoreTarget) return;
    setRestorePending(true);
    try {
      await api.patch(`/api/v1/restaurants/${restoreTarget.id}/restore`);
      showToast(`"${restoreTarget.name}" restored — it's back in the main Restaurants list`);
      setRestoreTarget(null);
      load();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Failed to restore restaurant');
    } finally {
      setRestorePending(false);
    }
  }

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Deleted Restaurants</h1>
          <p className="page-subtitle">
            Full history of every deleted restaurant. Nothing is destroyed — branches, orders, invoices and staff all stay intact, and any of these can be restored in full.
          </p>
        </div>
        <Link to="/restaurants" className="btn btn-ghost">Back to Restaurants</Link>
      </div>

      {error && (
        <div className="page-error" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span>{error}</span>
          <Button variant="ghost" size="sm" onClick={load}>Retry</Button>
        </div>
      )}

      {toast && (
        <div style={{ padding: '10px 16px', background: '#0B253A', color: '#fff', borderRadius: 8, marginBottom: 16, fontSize: 13, fontWeight: 600 }}>
          {toast}
        </div>
      )}

      <div className="toolbar" style={{ marginTop: 12 }}>
        <SearchBar value={search} onChange={setSearch} placeholder="Search by name, Restaurant ID or owner email…" width="360px" />
        <div className="spacer" />
        <span className="muted" style={{ fontSize: 13 }}>{filtered.length} of {restaurants?.length ?? 0} deleted</span>
      </div>

      {loading && !restaurants && <SkeletonTable rows={4} cols={5} />}

      {restaurants && filtered.length === 0 && (
        <Card>
          <EmptyState
            icon={<Trash2 className="w-6 h-6 text-slate-400" />}
            title={restaurants.length === 0 ? 'No deleted restaurants' : 'No matches'}
            description={restaurants.length === 0 ? 'Every restaurant is currently active or suspended, not deleted.' : 'Try clearing your search.'}
            action={restaurants.length > 0 ? <Button variant="ghost" onClick={() => setSearch('')}>Clear search</Button> : undefined}
          />
        </Card>
      )}

      {restaurants && filtered.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {groupedByMonth.map((group) => (
            <Card key={group.label}>
              <div className="detail-card-title" style={{ padding: '18px 22px 0' }}>
                <span>{group.label} ({group.rows.length})</span>
              </div>
              <div className="data-table-container">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Restaurant</th>
                      <th>Owner</th>
                      <th>Last plan</th>
                      <th>Deleted</th>
                      <th className="col-actions">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {group.rows.map((r) => (
                      <tr key={r.id}>
                        <td>
                          <Link to={`/restaurants/deleted/${r.id}`} className="table-link" style={{ fontWeight: 800, fontSize: 14 }}>{r.name}</Link>
                          <div className="muted" style={{ fontSize: 11, marginTop: 2 }}>{r.restaurantCode ?? '—'}</div>
                        </td>
                        <td style={{ fontSize: 12 }}>
                          {r.users?.[0] ? <><div>{r.users[0].fullName}</div><div className="muted">{r.users[0].email}</div></> : <span className="muted">—</span>}
                        </td>
                        <td><Badge tone="neutral">{r.subscriptions?.[0]?.plan?.name ?? 'No plan'}</Badge></td>
                        <td style={{ fontSize: 12, color: 'var(--jv-text-secondary)' }}>{r.deletedAt ? new Date(r.deletedAt).toLocaleString('en-IN') : '—'}</td>
                        <td className="col-actions">
                          <div className="row-actions">
                            <Link to={`/restaurants/deleted/${r.id}`} className="btn btn-ghost btn-sm">View</Link>
                            <Button size="sm" variant="primary" disabled={!canWrite} onClick={() => setRestoreTarget(r)}>
                              <ArchiveRestore className="w-3.5 h-3.5 mr-1" />
                              Restore
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          ))}
        </div>
      )}

      {restoreTarget && (
        <ConfirmModal
          isOpen={true}
          title={`Restore "${restoreTarget.name}"?`}
          message="This brings the restaurant back into the main Restaurants list, exactly as it was when deleted — terminals, billing and sync all resume working immediately."
          tone="primary"
          isPending={restorePending}
          onConfirm={handleRestore}
          onClose={() => setRestoreTarget(null)}
        />
      )}
    </div>
  );
}
