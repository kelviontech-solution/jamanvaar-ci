import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from '../../api/client';
import type { ProductBundle, ProductModule } from '../../api/types';
import { Button, ModalShell } from '../../components/ui';
import '../../components/shared.css';

interface FormState {
  name: string;
  description: string;
  moduleCodes: string[];
  priceMonthly: string;
  priceYearly: string;
  highlight: boolean;
  sortOrder: string;
}

function toFormState(bundle?: ProductBundle): FormState {
  if (!bundle) {
    return { name: '', description: '', moduleCodes: [], priceMonthly: '', priceYearly: '', highlight: false, sortOrder: '0' };
  }
  return {
    name: bundle.name,
    description: bundle.description ?? '',
    moduleCodes: bundle.moduleCodes,
    priceMonthly: String(bundle.priceMonthly / 100),
    priceYearly: bundle.priceYearly ? String(bundle.priceYearly / 100) : '',
    highlight: bundle.highlight,
    sortOrder: String(bundle.sortOrder)
  };
}

export function ProductBundleFormModal({
  bundle,
  allModules,
  onClose,
  onSaved
}: {
  bundle?: ProductBundle;
  allModules: ProductModule[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [form, setForm] = useState<FormState>(() => toFormState(bundle));
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => { setForm(toFormState(bundle)); }, [bundle]);

  function update<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((f) => ({ ...f, [key]: value }));
  }

  function toggleModule(code: string) {
    setForm((f) => ({
      ...f,
      moduleCodes: f.moduleCodes.includes(code) ? f.moduleCodes.filter((c) => c !== code) : [...f.moduleCodes, code]
    }));
  }

  const selectedModules = allModules.filter((m) => form.moduleCodes.includes(m.code));
  const separateTotal = selectedModules.reduce((sum, m) => sum + m.priceMonthly, 0);
  const priceMonthlyPaise = Math.round(Number(form.priceMonthly || 0) * 100);
  const previewSavings = separateTotal - priceMonthlyPaise;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (form.moduleCodes.length < 2) { setError('Pick at least two modules to combine.'); return; }
    setSubmitting(true);
    try {
      const payload = {
        name: form.name.trim(),
        description: form.description.trim() || undefined,
        moduleCodes: form.moduleCodes,
        priceMonthly: priceMonthlyPaise,
        priceYearly: form.priceYearly ? Math.round(Number(form.priceYearly) * 100) : undefined,
        highlight: form.highlight,
        sortOrder: Number(form.sortOrder) || 0
      };
      if (bundle) {
        await api.patch(`/api/v1/product-bundles/${bundle.id}`, payload);
      } else {
        await api.post('/api/v1/product-bundles', payload);
      }
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save combo plan');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <ModalShell onClose={onClose} label="Dialog" className="modal modal-wide">
      <div className="modal-header">
        <div>
          <h2>{bundle ? `Edit Combo: ${bundle.name}` : 'New Combo Plan'}</h2>
          <div className="form-note">Pick two or more modules and set one combined price — cheaper than buying them separately.</div>
        </div>
        <button className="modal-close" onClick={onClose} aria-label="Close">×</button>
      </div>

      <form onSubmit={handleSubmit} style={{ padding: '0 24px 24px', display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div className="field">
          <label>Combo name *</label>
          <input value={form.name} onChange={(e) => update('name', e.target.value)} placeholder="e.g. POS + QR Ordering" required />
        </div>

        <div className="field">
          <label>Description</label>
          <textarea
            value={form.description}
            onChange={(e) => update('description', e.target.value)}
            rows={2}
            style={{ width: '100%', padding: 10, borderRadius: 10, border: '1px solid var(--jv-border)', fontSize: 13, fontFamily: 'inherit' }}
            placeholder="One line a restaurant owner would read on a price sheet."
          />
        </div>

        <div className="field">
          <label>Modules included *</label>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {allModules.map((m) => (
              <label
                key={m.code}
                style={{
                  display: 'flex', alignItems: 'center', gap: 6, padding: '6px 10px', borderRadius: 10,
                  border: `1px solid ${form.moduleCodes.includes(m.code) ? 'var(--jv-accent-text)' : 'var(--jv-border)'}`,
                  background: form.moduleCodes.includes(m.code) ? 'var(--jv-accent-soft)' : 'transparent',
                  fontSize: 12, fontWeight: 700, cursor: 'pointer'
                }}
              >
                <input type="checkbox" checked={form.moduleCodes.includes(m.code)} onChange={() => toggleModule(m.code)} />
                {m.name} (₹{(m.priceMonthly / 100).toLocaleString('en-IN')})
              </label>
            ))}
          </div>
          <span className="form-note">Pick at least two. Their current prices add up to the "separate total" below.</span>
        </div>

        <div className="form-section-label">Pricing (₹ INR)</div>
        <div className="form-grid">
          <div className="field">
            <label>Combo monthly price (₹) *</label>
            <input type="number" min={0} value={form.priceMonthly} onChange={(e) => update('priceMonthly', e.target.value)} required />
          </div>
          <div className="field">
            <label>Combo yearly price (₹ optional)</label>
            <input type="number" min={0} value={form.priceYearly} onChange={(e) => update('priceYearly', e.target.value)} />
          </div>
        </div>

        {selectedModules.length > 0 && (
          <div style={{ display: 'flex', gap: 16, padding: '10px 14px', background: 'var(--jv-surface-alt, #F7F4EE)', borderRadius: 10, fontSize: 12 }}>
            <span>Separate total: <strong>₹{(separateTotal / 100).toLocaleString('en-IN')}</strong></span>
            <span>
              Savings:{' '}
              <strong style={{ color: previewSavings > 0 ? 'var(--jv-success-text, #166534)' : 'var(--jv-danger-text, #B91C1C)' }}>
                ₹{(previewSavings / 100).toLocaleString('en-IN')}
              </strong>
            </span>
          </div>
        )}

        <div className="field">
          <label className="checkbox-label" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <input type="checkbox" checked={form.highlight} onChange={(e) => update('highlight', e.target.checked)} />
            Highlight as a featured combo
          </label>
        </div>

        {error && <div className="form-error">{error}</div>}

        <div className="modal-actions" style={{ justifyContent: 'flex-end' }}>
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={submitting}>
            {submitting ? 'Saving…' : bundle ? 'Save Changes' : 'Create Combo'}
          </Button>
        </div>
      </form>
    </ModalShell>
  );
}
