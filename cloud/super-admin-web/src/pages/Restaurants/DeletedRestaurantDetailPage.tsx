import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, ApiError } from '../../api/client';
import type { Branch, RestaurantCore, Subscription } from '../../api/types';
import { Badge, Button, Card, ConfirmModal, SkeletonTable } from '../../components/ui';
import { ArchiveRestore } from 'lucide-react';
import '../../components/shared.css';
import { useAuth } from '../../auth/AuthContext';
import { formatIndianPhone } from '../../lib/formatPhone';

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
  const [restaurant, setRestaurant] = useState<DeletedRestaurantDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [restoring, setRestoring] = useState(false);

  const load = useCallback(() => {
    if (!id) return;
    setLoading(true);
    api.get<DeletedRestaurantDetail>(`/api/v1/restaurants/deleted/${id}`)
      .then((res) => { setRestaurant(res); setError(null); })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Failed to load this deleted restaurant'))
      .finally(() => setLoading(false));
  }, [id]);

  useEffect(load, [load]);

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

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 16 }}>
        <Card>
          <h3 style={{ margin: '0 0 12px 0', fontSize: 14 }}>Details</h3>
          <dl style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '6px 12px', fontSize: 13 }}>
            <dt className="muted">Legal name</dt><dd>{restaurant.legalName ?? '—'}</dd>
            <dt className="muted">Mobile</dt><dd>{formatIndianPhone(restaurant.mobile)}</dd>
            <dt className="muted">GSTIN</dt><dd>{restaurant.gstin ?? '—'}</dd>
            <dt className="muted">City</dt><dd>{restaurant.city ?? '—'}, {restaurant.state ?? '—'}</dd>
            <dt className="muted">Status before delete</dt><dd><Badge tone="neutral">{restaurant.status}</Badge></dd>
            <dt className="muted">Created</dt><dd>{new Date(restaurant.createdAt).toLocaleDateString('en-IN')}</dd>
          </dl>
        </Card>

        <Card>
          <h3 style={{ margin: '0 0 12px 0', fontSize: 14 }}>Branches ({restaurant.branches.length})</h3>
          {restaurant.branches.length === 0 ? <p className="muted">No branches</p> : (
            <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 6 }}>
              {restaurant.branches.map((b) => <li key={b.id} style={{ fontSize: 13 }}>{b.name} <span className="muted">({b.code})</span></li>)}
            </ul>
          )}
        </Card>

        <Card>
          <h3 style={{ margin: '0 0 12px 0', fontSize: 14 }}>Staff ({restaurant.users.length})</h3>
          {restaurant.users.length === 0 ? <p className="muted">No staff on record</p> : (
            <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 6 }}>
              {restaurant.users.map((u) => (
                <li key={u.id} style={{ fontSize: 13 }}>
                  {u.fullName} <Badge tone="neutral">{u.role}</Badge> <span className="muted">{u.email}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card>
          <h3 style={{ margin: '0 0 12px 0', fontSize: 14 }}>Subscriptions ({restaurant.subscriptions.length})</h3>
          {restaurant.subscriptions.length === 0 ? <p className="muted">No subscriptions</p> : (
            <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 6 }}>
              {restaurant.subscriptions.map((s) => (
                <li key={s.id} style={{ fontSize: 13 }}>
                  {s.plan.name} <Badge tone="neutral">{s.status}</Badge>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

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
