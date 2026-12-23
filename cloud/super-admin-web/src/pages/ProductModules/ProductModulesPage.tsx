import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, ApiError } from '../../api/client';
import { MODULE_CATEGORY_LABELS, type ModuleCategory, type ProductModule } from '../../api/types';
import {
  Badge,
  Button,
  Card,
  ConfirmModal,
  EmptyState,
  FilterTabs,
  SearchBar,
  SkeletonTable,
  statusTone
} from '../../components/ui';
import { Boxes, Plus } from 'lucide-react';
import '../../components/shared.css';
import { ProductModuleFormModal } from './ProductModuleFormModal';
import { useAuth } from '../../auth/AuthContext';

type CategoryFilter = 'ALL' | ModuleCategory;

export function ProductModulesPage() {
  const { can } = useAuth();
  const canWrite = can('subscriptions', 'write');
  const [modules, setModules] = useState<ProductModule[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [modal, setModal] = useState<'create' | ProductModule | null>(null);
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('ALL');

  const [confirmTarget, setConfirmTarget] = useState<{ mod: ProductModule; action: 'activate' | 'deactivate' } | null>(null);
  const [actionPending, setActionPending] = useState(false);

  const showToast = (msg: string) => { setToast(msg); setTimeout(() => setToast(null), 3500); };

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    api.get<ProductModule[]>('/api/v1/product-modules')
      .then((data) => { setModules(data); setError(null); })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Failed to load product modules'))
      .finally(() => setLoading(false));
  }, []);

  useEffect(load, [load]);

  const filtered = useMemo(() => {
    if (!modules) return [];
    return modules.filter((m) => {
      if (categoryFilter !== 'ALL' && m.category !== categoryFilter) return false;
      if (search.trim()) {
        const q = search.toLowerCase();
        if (!m.name.toLowerCase().includes(q) && !m.code.toLowerCase().includes(q) && !(m.description ?? '').toLowerCase().includes(q)) return false;
      }
      return true;
    });
  }, [modules, categoryFilter, search]);

  async function handleExecuteConfirm() {
    if (!confirmTarget) return;
    setActionPending(true);
    try {
      await api.patch(`/api/v1/product-modules/${confirmTarget.mod.id}/${confirmTarget.action}`);
      showToast(`"${confirmTarget.mod.name}" ${confirmTarget.action === 'activate' ? 'activated' : 'deactivated'}`);
      setConfirmTarget(null);
      load();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Action failed');
    } finally {
      setActionPending(false);
    }
  }

  const counts = useMemo(() => ({
    ALL: modules?.length ?? 0,
    CORE: modules?.filter((m) => m.category === 'CORE').length ?? 0,
    ADDON: modules?.filter((m) => m.category === 'ADDON').length ?? 0,
    DIGITAL: modules?.filter((m) => m.category === 'DIGITAL').length ?? 0
  }), [modules]);

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Product Modules &amp; Pricing</h1>
          <p className="page-subtitle">
            The brochure, made editable — every independently priced product a restaurant can be sold. A restaurant's bill is the sum of whichever of these it has.
          </p>
        </div>
        <Button variant="accent" onClick={() => setModal('create')} disabled={!canWrite}>
          <Plus className="w-4 h-4" />
          <span>New Module</span>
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

      <div className="toolbar" style={{ marginTop: 12 }}>
        <SearchBar value={search} onChange={setSearch} placeholder="Search by module name or code…" width="320px" />
        <FilterTabs<CategoryFilter>
          value={categoryFilter}
          onChange={setCategoryFilter}
          options={[
            { id: 'ALL', label: 'All', count: counts.ALL },
            { id: 'CORE', label: 'Core', count: counts.CORE },
            { id: 'ADDON', label: 'Add-ons', count: counts.ADDON },
            { id: 'DIGITAL', label: 'Digital solutions', count: counts.DIGITAL }
          ]}
        />
        <div className="spacer" />
        <span className="muted" style={{ fontSize: 13 }}>{filtered.length} of {modules?.length ?? 0} modules</span>
      </div>

      {loading && !modules && <SkeletonTable rows={4} cols={6} />}

      {modules && (
        <Card>
          {filtered.length === 0 ? (
            <EmptyState
              icon={<Boxes className="w-6 h-6 text-slate-400" />}
              title={modules.length === 0 ? 'No product modules configured yet' : 'No matching modules'}
              description={modules.length === 0 ? 'Add the core product and its add-ons so onboarding and pricing can use them.' : 'Try clearing your search or category filter.'}
              action={modules.length > 0
                ? <Button variant="ghost" onClick={() => { setSearch(''); setCategoryFilter('ALL'); }}>Reset Filters</Button>
                : <Button variant="accent" onClick={() => setModal('create')}>New Module</Button>}
            />
          ) : (
            <div className="data-table-container">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Module</th>
                    <th>Category</th>
                    <th>Monthly (₹)</th>
                    <th>Yearly (₹)</th>
                    <th>Applications</th>
                    <th>Status</th>
                    <th className="col-actions">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((m) => (
                    <tr key={m.id}>
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <button type="button" className="table-link" style={{ fontWeight: 800, fontSize: 14, background: 'none', border: 'none', cursor: 'pointer', padding: 0 }} onClick={() => setModal(m)}>
                            {m.name}
                          </button>
                          {m.isRequired && <Badge tone="gold">Required</Badge>}
                        </div>
                        <div className="muted" style={{ fontSize: 11, marginTop: 2 }}>{m.description || m.code}</div>
                      </td>
                      <td><Badge tone={m.category === 'CORE' ? 'gold' : 'neutral'}>{MODULE_CATEGORY_LABELS[m.category]}</Badge></td>
                      <td style={{ fontWeight: 800, fontFamily: 'monospace', color: 'var(--jv-text)' }}>₹{(m.priceMonthly / 100).toLocaleString('en-IN')}</td>
                      <td style={{ fontFamily: 'monospace' }}>{m.priceYearly ? `₹${(m.priceYearly / 100).toLocaleString('en-IN')}` : '—'}</td>
                      <td style={{ fontSize: 12, color: 'var(--jv-text-secondary)' }}>{m.appCodes.join(', ')}</td>
                      <td><Badge tone={statusTone(m.status)} pulse={m.status === 'ACTIVE'}>{m.status}</Badge></td>
                      <td className="col-actions">
                        <div className="row-actions">
                          <Button size="sm" variant="ghost" disabled={!canWrite} onClick={() => setModal(m)}>Edit</Button>
                          <Button
                            size="sm"
                            variant={m.status === 'ACTIVE' ? 'danger' : 'primary'}
                            disabled={!canWrite || m.isRequired}
                            onClick={() => setConfirmTarget({ mod: m, action: m.status === 'ACTIVE' ? 'deactivate' : 'activate' })}
                          >
                            {m.status === 'ACTIVE' ? 'Deactivate' : 'Activate'}
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {modal && (
        <ProductModuleFormModal
          module={modal === 'create' ? undefined : modal}
          onClose={() => setModal(null)}
          onSaved={() => { setModal(null); showToast('Module saved successfully'); load(); }}
        />
      )}

      {confirmTarget && (
        <ConfirmModal
          isOpen={true}
          title={confirmTarget.action === 'activate' ? 'Activate Module?' : 'Deactivate Module?'}
          message={confirmTarget.action === 'activate'
            ? `Make "${confirmTarget.mod.name}" available to sell to restaurants again?`
            : `Deactivating "${confirmTarget.mod.name}" hides it from new onboarding, but doesn't remove it from restaurants that already have it.`}
          tone={confirmTarget.action === 'activate' ? 'primary' : 'danger'}
          isPending={actionPending}
          onConfirm={handleExecuteConfirm}
          onClose={() => setConfirmTarget(null)}
        />
      )}
    </div>
  );
}
