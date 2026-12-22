import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from '../../api/client';
import {
  APP_CODES,
  APP_CODE_LABELS,
  MODULE_CATEGORIES,
  MODULE_CATEGORY_LABELS,
  type AppCode,
  type FeatureRecord,
  type ModuleCategory,
  type ProductModule
} from '../../api/types';
import { Button, ModalShell } from '../../components/ui';
import '../../components/shared.css';

interface FormState {
  code: string;
  name: string;
  description: string;
  category: ModuleCategory;
  priceMonthly: string;
  priceYearly: string;
  appCodes: AppCode[];
  isRequired: boolean;
  sortOrder: string;
}

function toFormState(mod?: ProductModule): FormState {
  if (!mod) {
    return { code: '', name: '', description: '', category: 'ADDON', priceMonthly: '', priceYearly: '', appCodes: [], isRequired: false, sortOrder: '0' };
  }
  return {
    code: mod.code,
    name: mod.name,
    description: mod.description ?? '',
    category: mod.category,
    priceMonthly: String(mod.priceMonthly / 100),
    priceYearly: mod.priceYearly ? String(mod.priceYearly / 100) : '',
    appCodes: mod.appCodes,
    isRequired: mod.isRequired,
    sortOrder: String(mod.sortOrder)
  };
}

export function ProductModuleFormModal({ module, onClose, onSaved }: { module?: ProductModule; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState<FormState>(() => toFormState(module));
  const [allFeatures, setAllFeatures] = useState<FeatureRecord[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let live = true;
    void api.get<FeatureRecord[]>('/api/v1/features').then((rows) => { if (live) setAllFeatures(rows); }).catch(() => {});
    return () => { live = false; };
  }, []);

  function update<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((f) => ({ ...f, [key]: value }));
  }

  function toggleAppCode(code: AppCode) {
    setForm((f) => ({
      ...f,
      appCodes: f.appCodes.includes(code) ? f.appCodes.filter((c) => c !== code) : [...f.appCodes, code]
    }));
  }

  const includedFeatures = allFeatures.filter((f) => f.appCode && form.appCodes.includes(f.appCode) && f.isActive);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (form.appCodes.length === 0) { setError('Select at least one application this module turns on.'); return; }
    setSubmitting(true);
    try {
      const payload = {
        code: form.code.trim().toUpperCase().replace(/[^A-Z0-9_]+/g, '_'),
        name: form.name.trim(),
        description: form.description.trim() || undefined,
        category: form.category,
        priceMonthly: Math.round(Number(form.priceMonthly) * 100),
        priceYearly: form.priceYearly ? Math.round(Number(form.priceYearly) * 100) : undefined,
        appCodes: form.appCodes,
        isRequired: form.isRequired,
        sortOrder: Number(form.sortOrder) || 0
      };
      if (module) {
        await api.patch(`/api/v1/product-modules/${module.id}`, payload);
      } else {
        await api.post('/api/v1/product-modules', payload);
      }
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save module');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <ModalShell onClose={onClose} label="Dialog" className="modal modal-wide">
      <div className="modal-header">
        <div>
          <h2>{module ? `Edit Module: ${module.name}` : 'New Product Module'}</h2>
          <div className="form-note">A priced, named product restaurants can be sold — its own line on the bill.</div>
        </div>
        <button className="modal-close" onClick={onClose} aria-label="Close">×</button>
      </div>

      <form onSubmit={handleSubmit} style={{ padding: '0 24px 24px', display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div className="form-grid">
          <div className="field">
            <label>Name *</label>
            <input value={form.name} onChange={(e) => update('name', e.target.value)} placeholder="e.g. Self-ordering Kiosk" required />
          </div>
          <div className="field">
            <label>Code *</label>
            <input value={form.code} onChange={(e) => update('code', e.target.value)} placeholder="e.g. SELF_ORDER_KIOSK" disabled={!!module} required />
            <span className="form-note">{module ? 'Codes cannot be changed once created.' : 'Upper-snake-case, used internally only.'}</span>
          </div>
        </div>

        <div className="field">
          <label>Description</label>
          <textarea
            value={form.description}
            onChange={(e) => update('description', e.target.value)}
            rows={2}
            style={{ width: '100%', padding: 10, borderRadius: 10, border: '1px solid var(--jv-border)', fontSize: 13, fontFamily: 'inherit' }}
            placeholder="Shown to Super Admin and, later, to restaurants browsing what they can add."
          />
        </div>

        <div className="form-grid">
          <div className="field">
            <label>Category *</label>
            <select value={form.category} onChange={(e) => update('category', e.target.value as ModuleCategory)}>
              {MODULE_CATEGORIES.map((c) => <option key={c} value={c}>{MODULE_CATEGORY_LABELS[c]}</option>)}
            </select>
          </div>
          <div className="field">
            <label className="checkbox-label" style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 22 }}>
              <input type="checkbox" checked={form.isRequired} onChange={(e) => update('isRequired', e.target.checked)} />
              Required (every restaurant must have this)
            </label>
          </div>
        </div>

        <div className="form-section-label">Pricing (₹ INR)</div>
        <div className="form-grid">
          <div className="field">
            <label>Monthly price (₹) *</label>
            <input type="number" min={0} value={form.priceMonthly} onChange={(e) => update('priceMonthly', e.target.value)} required />
          </div>
          <div className="field">
            <label>Yearly price (₹ optional)</label>
            <input type="number" min={0} value={form.priceYearly} onChange={(e) => update('priceYearly', e.target.value)} />
          </div>
        </div>

        <div className="field">
          <label>Applications this module turns on *</label>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {APP_CODES.map((code) => (
              <label
                key={code}
                style={{
                  display: 'flex', alignItems: 'center', gap: 6, padding: '6px 10px', borderRadius: 10,
                  border: `1px solid ${form.appCodes.includes(code) ? 'var(--jv-accent-text)' : 'var(--jv-border)'}`,
                  background: form.appCodes.includes(code) ? 'var(--jv-accent-soft)' : 'transparent',
                  fontSize: 12, fontWeight: 700, cursor: 'pointer'
                }}
              >
                <input type="checkbox" checked={form.appCodes.includes(code)} onChange={() => toggleAppCode(code)} />
                {APP_CODE_LABELS[code]}
              </label>
            ))}
          </div>
          <span className="form-note">E.g. "POS + Admin" turns on POS, Restaurant Admin and Kitchen Display together as one priced unit.</span>
        </div>

        {includedFeatures.length > 0 && (
          <div className="field">
            <label>Features this module will show as included</label>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {includedFeatures.map((f) => (
                <span key={f.id} className="feature-pill">✓ {f.name}</span>
              ))}
            </div>
            <span className="form-note">Pulled live from the Feature Catalog for the apps selected above — edit it there, not here.</span>
          </div>
        )}

        {error && <div className="form-error">{error}</div>}

        <div className="modal-actions" style={{ justifyContent: 'flex-end' }}>
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={submitting}>
            {submitting ? 'Saving…' : module ? 'Save Changes' : 'Create Module'}
          </Button>
        </div>
      </form>
    </ModalShell>
  );
}
