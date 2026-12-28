import type { TenantDashboard } from '../../cloud/cloudClient';
import { formatINR } from '@jamanvaar/utils';

export interface AttentionTask {
  page: 'ORDERS' | 'MENU' | 'SYNC' | 'BILLING_SALES';
  branchId: string | null;
  id: string;
  label: string;
  createdAt?: string;
}
export function AttentionTasks({ data, onOpen }: { data: TenantDashboard; onOpen?: (task: AttentionTask) => void }) {
  const attention = data.attention;
  if (!attention) return null;
  const sections = [
    // Labeled distinctly from the period-scoped "new unpaid bills this period" button above this
    // list: this one is every bill still open regardless of when it was created (see the
    // section's own title attribute below), so the two numbers can legitimately differ.
    { label: 'All bills still open (any day)', page: 'BILLING_SALES' as const, rows: attention.unpaidBills.map((b) => ({ ...b, label: `${b.label} · ${formatINR(b.outstanding, true)}` })) },
    {
      label: `Delayed orders · over ${attention.delayedMinutes} min`,
      page: 'ORDERS' as const,
      rows: attention.delayedOrders.map((o) => ({ id: o.externalOrderId, label: `${o.label} · ${o.ageMinutes} min`, branchId: o.branchId }))
    },
    { label: 'Unavailable dishes', page: 'MENU' as const, rows: attention.unavailableDishes.map((d) => ({ ...d, label: d.name })) },
    { label: 'Device issues', page: 'SYNC' as const, rows: attention.devices.map((d) => ({ ...d, label: `${d.name} · ${d.health.replaceAll('_', ' ')}` })) }
  ];
  return (
    <section aria-label="Live attention tasks">
      <div className="grid md:grid-cols-2 xl:grid-cols-4 gap-3 mt-4 items-start" title="Live tasks for this branch scope, independent of the sales date and source filters. Up to 20 tasks shown per group.">
        {sections.some((section) => !section.rows.length) && (
          <div className="rounded-xl border bg-jaman-cream p-3 min-w-0">
            <h3 className="text-sm font-bold text-jaman-navy">All clear</h3>
            <ul className="mt-1 space-y-1">
              {sections.filter((section) => !section.rows.length).map((section) => (
                <li key={section.page} className="flex items-center gap-1.5 text-sm text-emerald-800"><span aria-hidden="true">✓</span> {section.label}</li>
              ))}
            </ul>
          </div>
        )}
        {sections.filter((section) => section.rows.length > 0).map((section) => (
          <div key={section.page} className="rounded-xl border bg-jaman-cream p-3 min-w-0">
            <div className="flex items-baseline justify-between gap-2">
              <h3 className="text-sm font-bold text-jaman-navy">{section.label}</h3>
              <span className="shrink-0 text-xs font-semibold text-amber-800">{section.rows.length === 20 ? 'First 20 shown' : `${section.rows.length} need review`}</span>
            </div>
            <ul className="mt-2 max-h-52 overflow-y-auto space-y-1">
                {section.rows.map((row) => (
                  <li key={`${row.id}:${row.branchId}`}>
                    <button
                      type="button"
                      disabled={!onOpen || (section.page !== 'MENU' && !row.branchId)}
                      onClick={() => onOpen?.({ ...row, page: section.page })}
                      className="w-full min-h-11 rounded-lg bg-white px-3 py-2 text-left text-sm font-semibold hover:bg-orange-50 disabled:opacity-50"
                    >
                      <span className="block break-words">{row.label} →</span>
                      {data.scope.branchId === null && (
                        <span className="block text-xs font-normal text-slate-500">
                          {data.byBranch.find((b) => b.id === row.branchId)?.name ??
                            (section.page === 'MENU' ? 'Shared restaurant menu' : 'Branch not assigned')}
                        </span>
                      )}
                    </button>
                  </li>
                ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}
