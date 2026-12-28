import React, { useMemo } from 'react';
import { CustomerAccount, Order } from '@jamanvaar/types';
import { Modal } from '@jamanvaar/ui';
import { ComplaintRepository, FeedbackRepository, CustomerRepository, isUnpaidOpenOrder } from '@jamanvaar/database';
import { formatINR } from '@jamanvaar/utils';
import { BarChart3, Users, Repeat, Gift, AlertTriangle, Star, Trophy } from 'lucide-react';

interface CrmReportsModalProps {
  isOpen: boolean;
  onClose: () => void;
  customers: CustomerAccount[];
  orders: Order[];
}

const MONTH_LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Read-only aggregate analytics over the same customers/orders data CustomersCrmModule already
 * has — no new backend, no new synced entity, everything derived client-side from what's already
 * local. A lighter touch than a charting library: plain numbers plus CSS width-percentage bars,
 * matching the rest of this CRM (no chart library is used anywhere else in pos-admin).
 */
export const CrmReportsModal: React.FC<CrmReportsModalProps> = ({ isOpen, onClose, customers, orders }) => {
  const stats = useMemo(() => {
    const paidOrders = orders.filter((o) => o.orderStatus !== 'CANCELLED' && o.orderStatus !== 'REFUNDED' && !isUnpaidOpenOrder(o));
    const ordersByPhone = new Map<string, Order[]>();
    for (const o of paidOrders) {
      if (!o.customerPhone) continue;
      const list = ordersByPhone.get(o.customerPhone) ?? [];
      list.push(o);
      ordersByPhone.set(o.customerPhone, list);
    }

    let newCustomerRevenue = 0;
    let returningCustomerRevenue = 0;
    let repeatCustomers = 0;
    let oneTimeCustomers = 0;
    let neverOrderedCustomers = 0;

    for (const cust of customers) {
      const custOrders = ordersByPhone.get(cust.phone) ?? [];
      if (custOrders.length === 0) { neverOrderedCustomers++; continue; }
      const spend = custOrders.reduce((sum, o) => sum + o.totalAmount, 0);
      if (custOrders.length >= 2) { repeatCustomers++; returningCustomerRevenue += spend; }
      else { oneTimeCustomers++; newCustomerRevenue += spend; }
    }

    const everOrdered = repeatCustomers + oneTimeCustomers;
    const repeatPurchaseRate = everOrdered > 0 ? Math.round((repeatCustomers / everOrdered) * 100) : 0;

    // Acquisition trend: new customer signups per month, last 6 months (oldest first).
    const now = new Date();
    const months: { label: string; count: number }[] = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const count = customers.filter((c) => {
        if (!c.createdAt) return false;
        const created = new Date(c.createdAt);
        return created.getFullYear() === d.getFullYear() && created.getMonth() === d.getMonth();
      }).length;
      months.push({ label: `${MONTH_LABELS[d.getMonth()]} '${String(d.getFullYear()).slice(2)}`, count });
    }
    const maxMonthCount = Math.max(1, ...months.map((m) => m.count));

    // Referral performance — built on CustomerAccount.referralCode/referredByCode/referralBonusPaidAt.
    const referrers = customers.filter((c) => !!c.referralCode).length;
    const referred = customers.filter((c) => !!c.referredByCode).length;
    const bonusesPaid = customers.filter((c) => !!c.referralBonusPaidAt).length;

    // Complaint resolution.
    const complaints = ComplaintRepository.getAll();
    const resolvedComplaints = complaints.filter((c) => c.status === 'RESOLVED' || c.status === 'CLOSED').length;
    const complaintResolutionRate = complaints.length > 0 ? Math.round((resolvedComplaints / complaints.length) * 100) : null;

    // Referral leaderboard: top referrers all-time, by successfully completed (bonus-paid) referrals.
    const referralLeaderboard = CustomerRepository.getReferralLeaderboard().slice(0, 5);

    // Feedback / rating trend, last 6 months -- the kiosk star rating (CustomerFeedback), distinct
    // from a complaint (which is raised by staff, not submitted by the guest).
    const feedback = FeedbackRepository.getAll();
    const avgRating = feedback.length > 0 ? Math.round((feedback.reduce((sum, f) => sum + f.rating, 0) / feedback.length) * 10) / 10 : null;
    const ratingMonths: { label: string; avg: number | null; count: number }[] = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const inMonth = feedback.filter((f) => {
        const created = new Date(f.createdAt);
        return created.getFullYear() === d.getFullYear() && created.getMonth() === d.getMonth();
      });
      ratingMonths.push({
        label: `${MONTH_LABELS[d.getMonth()]} '${String(d.getFullYear()).slice(2)}`,
        avg: inMonth.length > 0 ? Math.round((inMonth.reduce((sum, f) => sum + f.rating, 0) / inMonth.length) * 10) / 10 : null,
        count: inMonth.length
      });
    }

    // Top tags by customer count.
    const tagCounts = new Map<string, number>();
    for (const c of customers) for (const tag of c.tags ?? []) tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
    const topTags = [...tagCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
    const maxTagCount = Math.max(1, ...topTags.map(([, n]) => n));

    return {
      totalCustomers: customers.length,
      repeatCustomers,
      oneTimeCustomers,
      neverOrderedCustomers,
      repeatPurchaseRate,
      newCustomerRevenue,
      returningCustomerRevenue,
      months,
      maxMonthCount,
      referrers,
      referred,
      bonusesPaid,
      complaintsTotal: complaints.length,
      resolvedComplaints,
      complaintResolutionRate,
      topTags,
      maxTagCount,
      referralLeaderboard,
      avgRating,
      feedbackCount: feedback.length,
      ratingMonths
    };
  }, [customers, orders]);

  const totalRevenue = stats.newCustomerRevenue + stats.returningCustomerRevenue;
  const returningSharePct = totalRevenue > 0 ? Math.round((stats.returningCustomerRevenue / totalRevenue) * 100) : 0;

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="CRM Reports & Analytics" maxWidth="3xl">
      <div className="space-y-5 py-1 max-h-[75vh] overflow-y-auto pr-1">
        {/* Retention & repeat purchase */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <div className="p-3.5 rounded-2xl border border-jaman-border bg-jaman-cream">
            <div className="flex items-center gap-1.5 text-[11px] font-bold text-slate-500 uppercase"><Repeat className="w-3.5 h-3.5" /><span>Repeat Purchase Rate</span></div>
            <p className="text-2xl font-extrabold text-jaman-navy mt-1">{stats.repeatPurchaseRate}%</p>
            <p className="text-[11px] text-slate-500">{stats.repeatCustomers} repeat of {stats.repeatCustomers + stats.oneTimeCustomers} who've ordered</p>
          </div>
          <div className="p-3.5 rounded-2xl border border-jaman-border bg-jaman-cream">
            <div className="flex items-center gap-1.5 text-[11px] font-bold text-slate-500 uppercase"><Users className="w-3.5 h-3.5" /><span>Guests on File</span></div>
            <p className="text-2xl font-extrabold text-jaman-navy mt-1">{stats.totalCustomers}</p>
            <p className="text-[11px] text-slate-500">{stats.neverOrderedCustomers} registered but never ordered</p>
          </div>
          <div className="p-3.5 rounded-2xl border border-jaman-border bg-jaman-cream">
            <div className="flex items-center gap-1.5 text-[11px] font-bold text-slate-500 uppercase"><BarChart3 className="w-3.5 h-3.5" /><span>Returning-Guest Revenue</span></div>
            <p className="text-2xl font-extrabold text-jaman-navy mt-1">{returningSharePct}%</p>
            <p className="text-[11px] text-slate-500">{formatINR(stats.returningCustomerRevenue)} of {formatINR(totalRevenue)} total</p>
          </div>
        </div>

        {/* Acquisition trend */}
        <div className="space-y-2">
          <h4 className="font-bold text-xs text-jaman-navy uppercase tracking-wide">New Customer Acquisition (Last 6 Months)</h4>
          <div className="space-y-1.5">
            {stats.months.map((m) => (
              <div key={m.label} className="flex items-center gap-2">
                <span className="w-12 text-[11px] font-bold text-slate-500 shrink-0">{m.label}</span>
                <div className="flex-1 h-5 bg-jaman-cream rounded-full overflow-hidden">
                  <div className="h-full bg-brand rounded-full" style={{ width: `${(m.count / stats.maxMonthCount) * 100}%` }} />
                </div>
                <span className="w-8 text-[11px] font-mono font-bold text-jaman-navy text-right shrink-0">{m.count}</span>
              </div>
            ))}
          </div>
        </div>

        {/* Referral performance */}
        <div className="p-3.5 rounded-2xl border border-violet-200 bg-violet-50/60 space-y-1.5">
          <div className="flex items-center gap-1.5 text-[11px] font-bold text-violet-900 uppercase"><Gift className="w-3.5 h-3.5" /><span>Referral Program</span></div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-center">
            <div><p className="text-lg font-extrabold text-violet-900">{stats.referrers}</p><p className="text-[10px] text-violet-700">Have a referral code</p></div>
            <div><p className="text-lg font-extrabold text-violet-900">{stats.referred}</p><p className="text-[10px] text-violet-700">Came via referral</p></div>
            <div><p className="text-lg font-extrabold text-violet-900">{stats.bonusesPaid}</p><p className="text-[10px] text-violet-700">Bonuses paid</p></div>
          </div>
          {stats.referralLeaderboard.length > 0 && (
            <>
              <h4 className="text-[11px] font-bold text-violet-900 uppercase pt-2 flex items-center gap-1.5"><Trophy className="w-3.5 h-3.5" /><span>Top Referrers</span></h4>
              <ul className="space-y-1">
                {stats.referralLeaderboard.map((r, i) => (
                  <li key={r.phone} className="flex items-center justify-between text-xs bg-white/70 border border-violet-100 rounded-lg px-2.5 py-1.5">
                    <span className="font-bold text-violet-900">#{i + 1} {r.name}</span>
                    <span className="font-bold text-violet-700">{r.referralCount} referral{r.referralCount === 1 ? '' : 's'}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>

        {/* Feedback / rating trend */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <h4 className="font-bold text-xs text-jaman-navy uppercase tracking-wide flex items-center gap-1.5"><Star className="w-3.5 h-3.5 text-amber-500" /><span>Guest Rating Trend (Last 6 Months)</span></h4>
            {stats.avgRating !== null && <span className="text-xs font-bold text-amber-700">{stats.avgRating} ★ average ({stats.feedbackCount} rating{stats.feedbackCount === 1 ? '' : 's'})</span>}
          </div>
          {stats.feedbackCount === 0 ? (
            <p className="text-xs text-slate-500">No guest ratings submitted yet.</p>
          ) : (
            <div className="space-y-1.5">
              {stats.ratingMonths.map((m) => (
                <div key={m.label} className="flex items-center gap-2">
                  <span className="w-12 text-[11px] font-bold text-slate-500 shrink-0">{m.label}</span>
                  <div className="flex-1 h-5 bg-jaman-cream rounded-full overflow-hidden">
                    {m.avg !== null && <div className="h-full bg-amber-500 rounded-full" style={{ width: `${(m.avg / 5) * 100}%` }} />}
                  </div>
                  <span className="w-16 text-[11px] font-mono font-bold text-jaman-navy text-right shrink-0">{m.avg !== null ? `${m.avg} ★ (${m.count})` : '—'}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Complaint resolution */}
        <div className="p-3.5 rounded-2xl border border-rose-200 bg-rose-50/60 flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-[11px] font-bold text-rose-900 uppercase"><AlertTriangle className="w-3.5 h-3.5" /><span>Complaint Resolution Rate</span></div>
          <p className="text-lg font-extrabold text-rose-900">
            {stats.complaintResolutionRate === null ? 'No complaints logged' : `${stats.complaintResolutionRate}% (${stats.resolvedComplaints}/${stats.complaintsTotal})`}
          </p>
        </div>

        {/* Top tags */}
        {stats.topTags.length > 0 && (
          <div className="space-y-2">
            <h4 className="font-bold text-xs text-jaman-navy uppercase tracking-wide">Top Customer Tags</h4>
            <div className="space-y-1.5">
              {stats.topTags.map(([tag, count]) => (
                <div key={tag} className="flex items-center gap-2">
                  <span className="w-24 text-[11px] font-bold text-slate-600 truncate shrink-0">{tag}</span>
                  <div className="flex-1 h-5 bg-jaman-cream rounded-full overflow-hidden">
                    <div className="h-full bg-amber-500 rounded-full" style={{ width: `${(count / stats.maxTagCount) * 100}%` }} />
                  </div>
                  <span className="w-8 text-[11px] font-mono font-bold text-jaman-navy text-right shrink-0">{count}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
};
