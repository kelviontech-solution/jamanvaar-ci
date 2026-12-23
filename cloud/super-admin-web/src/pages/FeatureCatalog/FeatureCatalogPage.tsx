import { useEffect, useState, useCallback } from 'react';
import { api, ApiError } from '../../api/client';
import type { FeatureCategoryRecord, FeatureRecord } from '../../api/types';
import { Card, Button, PageHeader, EmptyState, SkeletonTable, ConfirmModal, Badge, useAdminConfirm } from '../../components/ui';
import { CategoryFormModal } from './CategoryFormModal';
import { FeatureFormModal } from './FeatureFormModal';
import '../../components/shared.css';

export function FeatureCatalogPage() {
  const { confirm, confirmDialog } = useAdminConfirm();
  const [categories, setCategories] = useState<FeatureCategoryRecord[] | null>(null);
  const [features, setFeatures] = useState<FeatureRecord[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [categoryModal, setCategoryModal] = useState<{ category?: FeatureCategoryRecord } | null>(null);
  const [featureModal, setFeatureModal] = useState<{ feature?: FeatureRecord } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<FeatureRecord | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    Promise.all([
      api.get<FeatureCategoryRecord[]>('/api/v1/feature-categories'),
      api.get<FeatureRecord[]>('/api/v1/features')
    ])
      .then(([cats, feats]) => {
        setCategories([...cats].sort((a, b) => a.sortOrder - b.sortOrder));
        setFeatures(feats);
        setError(null);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Failed to load feature catalog'))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // security-audit: what toggling isActive actually does to a restaurant depends on whether this
  // feature has real enforcement wired at all (see rolloutPercent's own doc comment: today that's
  // only the QR-ordering capability flags) -- say that plainly instead of implying a precise,
  // universal "N restaurants affected" count the data model cannot honestly support.
  function enforcementNote(feature: FeatureRecord): string {
    if (feature.appCode) return `enforced for every restaurant whose subscription enables the ${feature.appCode} application.`;
    if (feature.legacyEntitlementKey) return `enforced through the "${feature.legacyEntitlementKey}" plan entitlement, wherever a plan grants it.`;
    return 'not yet wired to a real enforcement check for most features — today only QR ordering\'s capability-level flags actually gate behavior from this; for others this may be catalog bookkeeping only.';
  }

  async function toggleActive(feature: FeatureRecord) {
    const next = !feature.isActive;
    if (!(await confirm({
      title: `${next ? 'Activate' : 'Deactivate'} "${feature.name}"?`,
      message: `isActive changes from ${feature.isActive} to ${next}. This is ${enforcementNote(feature)}`,
      confirmLabel: next ? 'Activate' : 'Deactivate',
      danger: !next
    }))) return;
    try {
      await api.patch(`/api/v1/features/${feature.id}`, { isActive: next });
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update feature');
    }
  }

  const [rolloutEdits, setRolloutEdits] = useState<Record<string, string>>({});
  const [savingRolloutId, setSavingRolloutId] = useState<string | null>(null);

  async function saveRollout(feature: FeatureRecord) {
    const raw = rolloutEdits[feature.id];
    const value = raw === undefined ? feature.rolloutPercent : Number(raw);
    if (!Number.isFinite(value) || value < 0 || value > 100) {
      setError('Rollout must be a whole number between 0 and 100');
      return;
    }
    const rounded = Math.round(value);
    if (!(await confirm({
      title: `Change rollout for "${feature.name}"?`,
      message: `rolloutPercent changes from ${feature.rolloutPercent}% to ${rounded}%. This is ${enforcementNote(feature)}`,
      confirmLabel: 'Save',
      danger: rounded < feature.rolloutPercent
    }))) return;
    setSavingRolloutId(feature.id);
    try {
      await api.patch(`/api/v1/features/${feature.id}`, { rolloutPercent: rounded });
      setRolloutEdits((prev) => {
        const next = { ...prev };
        delete next[feature.id];
        return next;
      });
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update rollout');
    } finally {
      setSavingRolloutId(null);
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.delete(`/api/v1/features/${deleteTarget.id}`);
      setDeleteTarget(null);
      load();
    } catch (err) {
      setDeleteTarget(null);
      setError(err instanceof ApiError ? err.message : 'Failed to delete feature');
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <PageHeader
        title="Feature Catalog"
        subtitle="The database-backed catalog of every feature and category the platform recognises. Edits apply immediately across Plans, Entitlements and Application controls, with no deploy. Rollout % soft-launches an active feature to a slice of restaurants instead of all-or-nothing — currently enforced for QR ordering's capability-level flags."
        actions={
          <>
            <Button variant="ghost" onClick={() => setCategoryModal({})}>+ New Category</Button>
            <Button variant="primary" onClick={() => setFeatureModal({})} disabled={!categories || categories.length === 0}>+ New Feature</Button>
          </>
        }
      />

      {error && <div className="page-error">{error}</div>}
      {loading && !features && <SkeletonTable rows={8} cols={5} />}

      {categories && features &&
        (categories.length === 0 ? (
          <EmptyState title="No categories yet" description="Create a category before adding features." />
        ) : (
          categories.map((cat) => {
            const catFeatures = features.filter((f) => f.categoryId === cat.id);
            return (
              <Card key={cat.id} style={{ padding: 0, overflowX: 'auto' }}>
                <div style={{ padding: '14px 20px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'var(--jv-surface-subtle)', borderBottom: '1px solid var(--jv-border)' }}>
                  <div>
                    <div style={{ fontWeight: 900, fontSize: 14, color: 'var(--jv-text)' }}>{cat.name}</div>
                    <div style={{ fontSize: 12, color: 'var(--jv-text-muted)' }}>{cat.description}</div>
                  </div>
                  <Button variant="ghost" size="sm" onClick={() => setCategoryModal({ category: cat })}>Edit Category</Button>
                </div>
                {catFeatures.length === 0 ? (
                  <div style={{ padding: 20 }}><span className="muted">No features in this category yet.</span></div>
                ) : (
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                    <tbody>
                      {catFeatures.map((f) => (
                        <tr key={f.id} style={{ borderBottom: '1px solid var(--jv-border-subtle)' }}>
                          <td style={{ padding: '10px 20px' }}>
                            <div style={{ fontWeight: 700, color: 'var(--jv-text)' }}>{f.name}</div>
                            <div style={{ fontSize: 12, color: 'var(--jv-text-muted)' }}>{f.description}</div>
                          </td>
                          <td style={{ padding: '10px 20px' }}>{f.appCode && <Badge tone="accent">{f.appCode}</Badge>}</td>
                          <td style={{ padding: '10px 20px' }}>
                            <Badge tone={f.isActive ? 'success' : 'neutral'}>{f.isActive ? 'Active' : 'Inactive'}</Badge>
                          </td>
                          <td style={{ padding: '10px 20px' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <input
                                type="number"
                                min={0}
                                max={100}
                                className="input"
                                style={{ width: 64 }}
                                value={rolloutEdits[f.id] ?? String(f.rolloutPercent)}
                                onChange={(e) => setRolloutEdits((prev) => ({ ...prev, [f.id]: e.target.value }))}
                              />
                              <span className="muted" style={{ fontSize: 12 }}>%</span>
                              {rolloutEdits[f.id] !== undefined && rolloutEdits[f.id] !== String(f.rolloutPercent) && (
                                <Button size="sm" variant="ghost" disabled={savingRolloutId === f.id} onClick={() => saveRollout(f)}>
                                  {savingRolloutId === f.id ? 'Saving…' : 'Save'}
                                </Button>
                              )}
                            </div>
                          </td>
                          <td style={{ padding: '10px 20px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                            <Button variant="ghost" size="sm" onClick={() => setFeatureModal({ feature: f })}>Edit</Button>
                            <Button variant="ghost" size="sm" onClick={() => toggleActive(f)}>{f.isActive ? 'Deactivate' : 'Activate'}</Button>
                            <Button variant="danger" size="sm" onClick={() => setDeleteTarget(f)}>Delete</Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </Card>
            );
          })
        ))}

      {categoryModal && (
        <CategoryFormModal
          category={categoryModal.category}
          onClose={() => setCategoryModal(null)}
          onSaved={() => {
            setCategoryModal(null);
            load();
          }}
        />
      )}
      {featureModal && categories && features && (
        <FeatureFormModal
          feature={featureModal.feature}
          categories={categories}
          allFeatures={features}
          onClose={() => setFeatureModal(null)}
          onSaved={() => {
            setFeatureModal(null);
            load();
          }}
        />
      )}
      <ConfirmModal
        title="Delete Feature"
        message={
          deleteTarget
            ? `Delete "${deleteTarget.name}"? This cannot be undone. Deletion is refused while the feature is active or while another feature still depends on it.`
            : ''
        }
        confirmLabel="Delete"
        tone="danger"
        isOpen={!!deleteTarget}
        isPending={deleting}
        onConfirm={confirmDelete}
        onClose={() => setDeleteTarget(null)}
      />
      {confirmDialog}
    </div>
  );
}
