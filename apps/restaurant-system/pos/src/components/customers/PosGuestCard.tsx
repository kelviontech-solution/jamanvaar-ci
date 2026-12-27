import React, { useEffect, useReducer } from 'react';
import { CustomerRepository, db } from '@jamanvaar/database';
import { formatINR } from '@jamanvaar/utils';
import { usePosStore } from '../../store/posStore';

/** C-08: a one-glance card about the attached guest, so the cashier can greet a regular as one. */
export const PosGuestCard: React.FC = () => {
  const { selectedCustomer } = usePosStore();
  const [, refresh] = useReducer((n) => n + 1, 0);
  useEffect(() => db.subscribe(refresh), []);
  const g = selectedCustomer ? CustomerRepository.getGuestSnapshot(selectedCustomer.phone) : null;
  if (!g) return null;
  const facts = [
    g.tier,
    `${g.points} pts`,
    g.visits > 0 ? `${g.visits} visit${g.visits === 1 ? '' : 's'}` : 'First visit',
    g.lastVisitAt ? `last ${new Date(g.lastVisitAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}` : null
  ].filter(Boolean);
  return (
    <div className="col-span-full w-full rounded-xl border border-jaman-border bg-jaman-cream/60 px-3 py-2 text-xs text-slate-700 space-y-0.5" data-testid="pos-guest-card">
      <p><strong className="text-jaman-navy">{g.name}</strong> · {facts.join(' · ')}</p>
      {g.favourites.length > 0 && <p>Usually orders: {g.favourites.join(', ')}</p>}
      {g.dietary.length > 0 && <p className="font-bold text-emerald-800">Diet: {g.dietary.join(', ')}</p>}
      {g.notes && <p className="italic">Note: {g.notes}</p>}
      {g.followups.map((f, i) => (
        <p key={i} className="font-bold text-violet-800" data-testid="pos-guest-followup">
          Office note ({new Date(f.at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}{f.by ? `, ${f.by}` : ''}): {f.note}
        </p>
      ))}
      {g.coupons.length > 0 && (
        <p className="font-bold text-emerald-800" data-testid="pos-guest-coupons-hint">
          Coupon{g.coupons.length === 1 ? '' : 's'} for this guest: {g.coupons.map((c) => `${c.code} (${c.off})`).join(', ')}. Use Discount, then tap the coupon.
        </p>
      )}
      {g.openComplaints > 0 && <p className="font-bold text-rose-700">{g.openComplaints} open complaint{g.openComplaints === 1 ? '' : 's'}: check with the manager</p>}
      {g.houseAccountDue > 0 && <p className="font-bold text-amber-800">House Account due: {formatINR(g.houseAccountDue)}</p>}
      {g.expiringSoon > 0 && <p className="text-amber-800">{g.expiringSoon} points expire within 30 days</p>}
    </div>
  );
};
