import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../../api/client';
import type { ProductBundle, ProductModule } from '../../api/types';
import { Badge, Button, Card, ConfirmModal, EmptyState, SkeletonTable, statusTone } from '../../components/ui';
import { Layers, Plus } from 'lucide-react';
import '../../components/shared.css';
import { ProductBundleFormModal } from './ProductBundleFormModal';
import { useAuth } from '../../auth/AuthContext';

export function ProductBundlesPage() {
  const { can } = useAuth();
  const canWrite = can('subscriptions', 'write');
  const [bundles, setBundles] = useState<ProductBundle[] | null>(null);
  const [allModules, setAllModules] = useState<ProductModule[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [modal, setModal] = useState<'create' | ProductBundle | null>(null);
  const [confirmTarget, setConfirmTarget] = useState<{ bundle: ProductBundle; action: 'activate' | 'deactivate' } | null>(null);
  const [actionPending, setActionPending] = useState(false);

  const showToast = (msg: string) => { setToast(msg); setTimeout(() => setToast(null), 3500); };

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    Promise.all([
      api.get<ProductBundle[]>('/api/v1/product-bundles'),
      api.get<ProductModule[]>('/api/v1/product-modules')
    ])
      .then(([b, m]) => { setBundles(b); setAllModules(m); setError(null); })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Failed to load combo plans'))
      .finally(() => setLoading(false));
  }, []);

  useEffect(load, [load]);

  async function handleExecuteConfirm() {
    if (!confirmTarget) return;
    setActionPending(true);
    try {
      await api.patch(`/api/v1/product-bundles/${confirmTarget.bundle.id}/${confirmTarget.action}`);
      showToast(`"${confirmTarget.bundle.name}" ${confirmTarget.action === 'activate' ? 'activated' : 'deactivated'}`);
      setConfirmTarget(null);
      load();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Action failed');
    } finally {
      setActionPending(false);
    }
  }

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Combo Plans</h1>
          <p className="page-subtitle">
            Sell two or more product modules together at one price. Separate total and savings are worked out live from each module's current price.
          </p>
        </div>
        <Button variant="accent" onClick={() => setModal('create')} disabled={!canWrite || allModules.length < 2}>
          <Plus className="w-4 h-4" />
          <span>New Combo</span>
        </Button>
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

      {loading && !bundles && <SkeletonTable rows={3} cols={5} />}

      {bundles && (
        bundles.length === 0 ? (
          <Card>
            <EmptyState
              icon={<Layers className="w-6 h-6 text-slate-400" />}
              title="No combo plans yet"
              description="Combine modules like \u201cPOS + QR Ordering\u201d into one priced package."
              action={<Button variant="accent" onClick={() => setModal('create')} disabled={allModules.length < 2}>New Combo</Button>}
            />
          </Card>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: 16 }}>
            {bundles.map((b) => (
              <Card key={b.id} style={{ display: 'flex', flexDirection: 'column', gap: 10, border: b.highlight ? '2px solid var(--jv-accent-text)' : undefined }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontWeight: 800, fontSize: 15 }}>{b.name}</span>
                      {b.highlight && <Badge tone="gold">Featured</Badge>}
                    </div>
                    {b.description && <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>{b.description}</div>}
                  </div>
                  <Badge tone={statusTone(b.status)} pulse={b.status === 'ACTIVE'}>{b.status}</Badge>
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {b.modules.map((m) => (
                    <span key={m.code} className="feature-pill">{m.name}</span>
                  ))}
                </div>

                <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
                  <span style={{ fontSize: 22, fontWeight: 800, fontFamily: 'monospace', color: 'var(--jv-text)' }}>
                    ₹{(b.priceMonthly / 100).toLocaleString('en-IN')}
                  </span>
                  <span className="muted" style={{ fontSize: 12, textDecoration: 'line-through' }}>
                    ₹{(b.separateTotal / 100).toLocaleString('en-IN')}
                  </span>
                  {b.savings > 0 && (
                    <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--jv-success-text, #166534)' }}>
                      Save ₹{(b.savings / 100).toLocaleString('en-IN')}/mo
                    </span>
                  )}
                </div>

                {b.features.length > 0 && (
                  <details>
                    <summary style={{ fontSize: 12, fontWeight: 700, cursor: 'pointer', color: 'var(--jv-text-secondary)' }}>
                      {b.features.length} features included
                    </summary>
                    <ul style={{ margin: '8px 0 0', paddingLeft: 18, fontSize: 12, color: 'var(--jv-text-secondary)' }}>
                      {b.features.map((f) => <li key={f.id}>{f.name}</li>)}
                    </ul>
                  </details>
                )}

                <div className="row-actions" style={{ marginTop: 'auto', paddingTop: 8 }}>
                  <Button size="sm" variant="ghost" disabled={!canWrite} onClick={() => setModal(b)}>Edit</Button>
                  <Button
                    size="sm"
                    variant={b.status === 'ACTIVE' ? 'danger' : 'primary'}
                    disabled={!canWrite}
                    onClick={() => setConfirmTarget({ bundle: b, action: b.status === 'ACTIVE' ? 'deactivate' : 'activate' })}
                  >
                    {b.status === 'ACTIVE' ? 'Deactivate' : 'Activate'}
                  </Button>
                </div>
              </Card>
            ))}
          </div>
        )
      )}

      {modal && (
        <ProductBundleFormModal
          bundle={modal === 'create' ? undefined : modal}
          allModules={allModules}
          onClose={() => setModal(null)}
          onSaved={() => { setModal(null); showToast('Combo plan saved'); load(); }}
        />
      )}

      {confirmTarget && (
        <ConfirmModal
          isOpen={true}
          title={confirmTarget.action === 'activate' ? 'Activate Combo?' : 'Deactivate Combo?'}
          message={confirmTarget.action === 'activate'
            ? `Make "${confirmTarget.bundle.name}" available to sell again?`
            : `Deactivating "${confirmTarget.bundle.name}" hides it from new onboarding, but doesn't change restaurants already on it.`}
          tone={confirmTarget.action === 'activate' ? 'primary' : 'danger'}
          isPending={actionPending}
          onConfirm={handleExecuteConfirm}
          onClose={() => setConfirmTarget(null)}
        />
      )}
    </div>
  );
}
