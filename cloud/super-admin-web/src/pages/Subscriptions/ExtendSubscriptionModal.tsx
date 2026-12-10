import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../../api/client';
import { Button, Modal } from '../../components/ui';
import '../../components/shared.css';

/** Server limit (extendSchema in cloud/api): 1-365 days per extension. */
export const EXTEND_MIN_DAYS = 1;
export const EXTEND_MAX_DAYS = 365;

const PRESETS = [
  { label: '+30 Days', days: 30 },
  { label: '+90 Days', days: 90 },
  { label: '+180 Days', days: 180 },
  { label: '+365 Days (1 Year)', days: 365 }
];

const DAY_MS = 24 * 60 * 60 * 1000;

/** Mirrors the server: days are added to the later of the current expiry and now. */
export function projectedExpiry(currentExpiresAt: string | Date, days: number, now = Date.now()): Date {
  return new Date(Math.max(now, new Date(currentExpiresAt).getTime()) + days * DAY_MS);
}

export function clampExtendDays(value: number): number {
  if (!Number.isFinite(value)) return EXTEND_MIN_DAYS;
  return Math.min(EXTEND_MAX_DAYS, Math.max(EXTEND_MIN_DAYS, Math.floor(value)));
}

const fmt = (d: Date) => d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

export function ExtendSubscriptionModal({
  subscription,
  restaurantName,
  onClose,
  onSaved
}: {
  subscription: { id: string; status: string; expiresAt: string; plan: { name: string; tier: string } };
  restaurantName: string;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [days, setDays] = useState(30);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const currentExpiry = new Date(subscription.expiresAt);
  const newExpiry = projectedExpiry(subscription.expiresAt, days);
  const suspended = subscription.status === 'SUSPENDED';
  const revives = subscription.status === 'PAST_DUE' || subscription.status === 'EXPIRED';

  async function handleSubmit(e?: FormEvent) {
    e?.preventDefault();
    if (suspended) return;
    setError(null);
    setSubmitting(true);
    try {
      await api.patch(`/api/v1/subscriptions/${subscription.id}/extend`, { days });
      onSaved(`Subscription extended by ${days} days. New expiry: ${fmt(newExpiry)}.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to extend subscription');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      title={`Extend Subscription — ${restaurantName}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button variant="accent" onClick={() => void handleSubmit()} disabled={submitting || suspended}>
            {submitting ? 'Extending…' : `Confirm (+${days} Days)`}
          </Button>
        </>
      }
    >
      <form onSubmit={handleSubmit} className="modal-form">
        {error && <div className="page-error">{error}</div>}
        {suspended && (
          <div className="page-error">This subscription is suspended. Reactivate it first, then extend it.</div>
        )}

        <div style={{ background: 'var(--jv-surface-subtle)', padding: '12px 16px', borderRadius: 8, border: '1px solid var(--jv-border)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
            <span className="muted" style={{ fontSize: 12 }}>Plan</span>
            <strong style={{ fontSize: 13 }}>{subscription.plan.name} ({subscription.plan.tier})</strong>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
            <span className="muted" style={{ fontSize: 12 }}>Status</span>
            <strong style={{ fontSize: 13 }}>{subscription.status}</strong>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span className="muted" style={{ fontSize: 12 }}>Current expiry</span>
            <span style={{ fontSize: 13, fontWeight: 600 }}>{currentExpiry.toLocaleDateString('en-IN')}</span>
          </div>
        </div>

        <div className="field">
          <label>Extension period</label>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 4 }}>
            {PRESETS.map((p) => (
              <button
                key={p.days}
                type="button"
                className={`btn btn-sm ${days === p.days ? 'btn-accent' : 'btn-ghost'}`}
                onClick={() => setDays(p.days)}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        <div className="field">
          <label>Or enter custom days ({EXTEND_MIN_DAYS}–{EXTEND_MAX_DAYS})</label>
          <input
            type="number"
            min={EXTEND_MIN_DAYS}
            max={EXTEND_MAX_DAYS}
            value={days}
            onChange={(e) => setDays(clampExtendDays(Number(e.target.value)))}
            required
          />
        </div>

        <div style={{ background: 'var(--jv-success-soft)', border: '1px solid var(--jv-ok-line)', padding: '12px 16px', borderRadius: 8 }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--jv-success-text)', textTransform: 'uppercase' }}>
            New expiry date
          </div>
          <div style={{ fontSize: 16, fontWeight: 800, color: '#14532d', marginTop: 2 }}>{fmt(newExpiry)}</div>
          {revives && (
            <div style={{ fontSize: 12, marginTop: 6 }}>
              This subscription is {subscription.status === 'PAST_DUE' ? 'past due' : 'expired'}; extending it will
              restore it (back to Active, or Trial if it was a trial) so the restaurant's terminals can connect again.
            </div>
          )}
        </div>
      </form>
    </Modal>
  );
}
