import { useCallback, useRef, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { api, ApiError } from '../../api/client';
import { Button, Card } from '../../components/ui';

interface Sales {
  source: string;
  note: string;
  hasData: boolean;
  period: { from: string; to: string };
  totals: { grossSales:number; refunds:number; collections:number; netCollections:number; outstanding:number; orders: number; sales: number; averageOrder: number; openOrders: number; cancelledOrders: number };
  byDay: Array<{ date: string; orders: number; sales: number }>;
  byPaymentMethod: Array<{ method: string; orders: number; sales: number }>;
  byBranch: Array<{ branchId: string | null; branchName: string; orders: number; sales: number }>;
  topItems: Array<{ name: string; quantity: number; revenue: number }>;
}

const inr = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const RANGES = [{ label: 'Last 7 days', days: 7 }, { label: 'Last 30 days', days: 30 }, { label: 'Last 90 days', days: 90 }];

/**
 * The restaurant's own sales (from the orders its terminals synced), kept visibly separate from the
 * platform's invoices to that restaurant (BUG-041).
 */
export function RestaurantSalesPanel({ restaurantId }: { restaurantId: string }) {
  const [days, setDays] = useState(30);
  const [data, setData] = useState<Sales | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const seq = useRef(0);
  const load = useCallback(() => {
    const request=++seq.current;
    setData(null);
    setLoading(true);
    setError(null);
    const from = new Date(Date.now() - days * 86400_000).toISOString();
    api
      .get<Sales>(`/api/v1/platform/reports/restaurants/${restaurantId}/sales?from=${encodeURIComponent(from)}`)
      .then(result=>{if(request===seq.current)setData(result)})
      .catch((e) => request===seq.current && setError(e instanceof ApiError ? e.message : 'Failed to load sales'))
      .finally(() => {if(request===seq.current)setLoading(false)});
  }, [restaurantId, days]);

  useEffect(load, [load]);

  const tile = (label: string, value: string, sub?: string) => (
    <div style={{ padding: 16, background: 'var(--jv-surface-subtle)', borderRadius: 10, border: '1px solid var(--jv-border)' }}>
      <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--jv-text-muted)', textTransform: 'uppercase' }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 800, color: 'var(--jv-text)', marginTop: 6 }}>{value}</div>
      {sub && <div style={{ fontSize: 11, color: 'var(--jv-text-muted)', marginTop: 2 }}>{sub}</div>}
    </div>
  );

  return (
    <Card style={{ padding: 22 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
        <div>
          <h3 style={{ margin: 0, fontSize: 17, fontWeight: 800, color: 'var(--jv-text)' }}>Restaurant sales</h3>
          <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--jv-text-muted)' }}>
            The restaurant&apos;s own takings, from orders its terminals synced. Not the platform&apos;s invoices (see below).
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <select value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Period" style={{ height: 32, borderRadius: 8, border: '1px solid var(--jv-border-hover)', padding: '0 8px', fontSize: 13 }}>
            {RANGES.map((r) => <option key={r.days} value={r.days}>{r.label}</option>)}
          </select>
          <Button variant="ghost" size="sm" onClick={load} disabled={loading}>
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </Button>
        </div>
      </div>

      {error && <div className="banner-error" role="alert">{error}</div>}
      {!error && data && !data.hasData && (
        <div className="banner" role="note">
          No orders have reached the cloud from this restaurant yet. Sales appear here once its POS starts syncing.
        </div>
      )}

      {data && data.hasData && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12 }}>
            {tile('Net sales', inr(data.totals.sales), `${data.totals.orders} paid orders`)}
            {tile('Gross sales',inr(data.totals.grossSales),'Before refunds')}
            {tile('Refunds',inr(data.totals.refunds))}
            {tile('Net collections',inr(data.totals.netCollections),inr(data.totals.collections)+' received before refunds')}
            {tile('Outstanding',inr(data.totals.outstanding),'Unpaid order balances')}
            {tile('Average order', inr(data.totals.averageOrder))}
            {tile('Open orders', String(data.totals.openOrders), 'not yet paid')}
            {tile('Cancelled', String(data.totals.cancelledOrders))}
          </div>

          <div>
            <div style={{ fontSize: 12, fontWeight: 800, color: 'var(--jv-text)', marginBottom: 8 }}>Sales by day</div>
            <DailyTrendChart rows={data.byDay} />
            <details style={{marginTop:12}}>
              <summary style={{cursor:'pointer'}}>Order volume by day</summary>
              {data.byDay.map(d=><div key={d.date} style={{display:'grid',gridTemplateColumns:'100px 1fr 50px',gap:12,alignItems:'center',marginBlock:8}}>
                {d.date}<meter style={{width:'100%',height:18}} value={d.orders} max={Math.max(1,...data.byDay.map(day=>day.orders))}/>{d.orders}
              </div>)}
            </details>
            {data.byDay.length > 0 && (
              <details style={{ marginTop: 10 }}>
                <summary style={{ cursor: 'pointer', fontSize: 11, fontWeight: 700, color: 'var(--jv-text-muted)' }}>
                  View as table
                </summary>
                <div style={{ marginTop: 8 }}>
                  <Breakdown rows={data.byDay.map((d) => [d.date, d.orders, d.sales])} />
                </div>
              </details>
            )}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 16 }}>
            <BarBreakdown title="By payment method" rows={data.byPaymentMethod.map((m) => [m.method, m.orders, m.sales])} />
            <BarBreakdown title="By branch" rows={data.byBranch.map((b) => [b.branchName, b.orders, b.sales])} />
            <BarBreakdown title="Top items" rows={data.topItems.map((i) => [i.name, i.quantity, i.revenue])} countLabel="Qty" />
          </div>
        </div>
      )}
    </Card>
  );
}

/** A thin single-series bar chart for sales-per-day: one bar per day in the selected range,
 *  a native tooltip for the exact figure (the hover layer), and a date-range caption instead
 *  of a label under every bar (avoids label collision on the 90-day view). */
function DailyTrendChart({ rows }: { rows: Array<{ date: string; orders: number; sales: number }> }) {
  if (rows.length === 0) return <div style={{ fontSize: 12, color: 'var(--jv-text-light)' }}>Nothing in this period.</div>;
  const max = Math.max(...rows.map((r) => r.sales), 1);
  const shortDate = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: rows.length > 45 ? 1 : 2, height: 110 }}>
        {rows.map((r) => (
          <div
            key={r.date}
            title={`${shortDate(r.date)}: ${inr(r.sales)} (${r.orders} order${r.orders === 1 ? '' : 's'})`}
            style={{
              flex: 1,
              minWidth: 2,
              height: `${Math.max((r.sales / max) * 100, r.sales > 0 ? 2 : 0.5)}%`,
              background: 'var(--jv-accent)',
              borderRadius: '2px 2px 0 0'
            }}
          />
        ))}
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, color: 'var(--jv-text-muted)', marginTop: 4 }}>
        <span>{shortDate(rows[0].date)}</span>
        <span>{shortDate(rows[rows.length - 1].date)}</span>
      </div>
    </div>
  );
}

/** A proportional bar behind each row's amount, so relative magnitude reads at a glance
 *  alongside the exact figures (one series, so one color: the app's own accent, not a
 *  per-row hue). */
function BarBreakdown({ title, rows, countLabel = 'Orders' }: { title?: string; rows: Array<[string, number, number]>; countLabel?: string }) {
  const max = Math.max(...rows.map((r) => r[2]), 1);
  return (
    <div>
      {title && <div style={{ fontSize: 12, fontWeight: 800, color: 'var(--jv-text)', marginBottom: 8 }}>{title}</div>}
      {rows.length === 0 ? (
        <div style={{ fontSize: 12, color: 'var(--jv-text-light)' }}>Nothing in this period.</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {rows.map(([name, count, amount]) => (
            <div key={name}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 12, marginBottom: 2 }}>
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</span>
                <span style={{ fontWeight: 700, flexShrink: 0 }}>
                  {inr(amount)} <span className="muted" style={{ fontWeight: 400 }}>· {count} {countLabel.toLowerCase()}</span>
                </span>
              </div>
              <div style={{ height: 6, borderRadius: 3, background: 'var(--jv-surface-subtle)', border: '1px solid var(--jv-border)', overflow: 'hidden' }}>
                <div style={{ width: `${(amount / max) * 100}%`, height: '100%', background: 'var(--jv-accent)', borderRadius: 2 }} />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Breakdown({ rows, countLabel = 'Orders' }: { rows: Array<[string, number, number]>; countLabel?: string }) {
  return (
    <div>
      {rows.length === 0 ? (
        <div style={{ fontSize: 12, color: 'var(--jv-text-light)' }}>Nothing in this period.</div>
      ) : (
        <table style={{ width: '100%', fontSize: 12.5, borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ color: 'var(--jv-text-muted)', textAlign: 'left' }}><th style={{ padding: '4px 0' }} /><th style={{ textAlign: 'right' }}>{countLabel}</th><th style={{ textAlign: 'right' }}>Sales</th></tr>
          </thead>
          <tbody>
            {rows.map(([name, count, amount]) => (
              <tr key={name} style={{ borderTop: '1px solid var(--jv-border-subtle)' }}>
                <td style={{ padding: '5px 0' }}>{name}</td>
                <td style={{ textAlign: 'right' }}>{count}</td>
                <td style={{ textAlign: 'right', fontWeight: 700 }}>{inr(amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
