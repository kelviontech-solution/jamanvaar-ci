import { useEffect, useState } from 'react';
import { fetchTenantDashboard, type TenantDashboard } from '../../cloud/cloudClient';
import { billingEntry, type BillingEntry, type OwnerTaskPage } from './dashboardDrilldown';
import { AttentionTasks, type AttentionTask } from './AttentionTasks';
import { ops } from '../operations/operationsClient';

const money=(n:number)=>new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR',minimumFractionDigits:0,maximumFractionDigits:2}).format(n);

// Owner audit (Operations Hub, page 06): "move live exceptions to Today" -- payment exceptions
// used to only surface inside Operations Hub's own "Payment exceptions" task, so an owner who
// never opened that page could miss them. This reuses the same payment-exceptions endpoint
// Operations Hub's own panel calls (ServiceMaturityPanels.tsx), just to show a live count here.
function LivePaymentExceptions({ branchId, onReview }: { branchId: string; onReview: () => void }) {
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    let alive = true;
    if (branchId === 'all') { setCount(null); return; }
    ops<{ cases: Array<{ id: string }> }>(branchId, 'payment-exceptions')
      .then((inbox) => { if (alive) setCount(inbox.cases.length); })
      .catch(() => { if (alive) setCount(null); });
    return () => { alive = false; };
  }, [branchId]);
  if (branchId === 'all' || !count) return null;
  return (
    <button
      type="button"
      className="min-h-11 rounded-xl border border-rose-300 bg-rose-50 px-4 text-sm font-bold text-rose-800"
      onClick={onReview}
    >
      {count} payment {count === 1 ? 'exception needs' : 'exceptions need'} review → Operations Hub
    </button>
  );
}

export function BranchBusinessDashboard({branchId,onNavigate,onTask,taskPages=['BILLING_SALES','SYNC','MENU','INVENTORY','SHIFTS','OPERATIONS_HUB']}:{branchId:string;onNavigate?:(page:OwnerTaskPage,entry?:BillingEntry)=>void;onTask?:(task:AttentionTask)=>void;taskPages?:readonly OwnerTaskPage[]}) {
  const [period,setPeriod]=useState('TODAY'),[source,setSource]=useState('ALL');
  const [from,setFrom]=useState(new Date().toISOString().slice(0,10)),[to,setTo]=useState(new Date().toISOString().slice(0,10));
  const [data,setData]=useState<TenantDashboard|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[refresh,setRefresh]=useState(0);
  useEffect(()=>{
    let stopped=false,running=false;
    const load=async()=>{if(running)return;running=true;setBusy(true);try {const next=await fetchTenantDashboard({branchId,period,source,...(period==='CUSTOM'?{from,to}:{})});if(!stopped){setData(next);setError('');}}catch(e){if(!stopped)setError(e instanceof Error?e.message:'Dashboard unavailable');}finally{running=false;if(!stopped)setBusy(false);}};
    setData(null);void load();const interval=setInterval(()=>void load(),15000);
    return()=>{stopped=true;clearInterval(interval);};
  },[branchId,period,source,from,to,refresh]);
  const card='rounded-2xl border border-jaman-border bg-white p-4 sm:p-5 shadow-sm';
  const openOrderBill = (orderId: string) => {
    try { onNavigate?.('BILLING_SALES', billingEntry(data!.scope, 'ALL', 'ALL', orderId)); }
    catch (e) { setError(e instanceof Error ? e.message : 'Unable to open this bill'); }
  };
  return <section className="space-y-5 mt-6 first:mt-0" aria-label="Branch business dashboard">
    <div className="flex flex-wrap justify-between gap-3 items-center"><div><h1 className="text-xl sm:text-2xl font-bold tracking-tight text-jaman-navy">{data?.viewerRole === 'MANAGER' ? 'Branch operations' : 'Today at your restaurant'}</h1><p className="mt-0.5 text-sm text-slate-600" title="Confirmed sales, open payments and device health">{data?.scope.label??'Loading workspace'}</p></div>
      <div className="flex gap-2 flex-wrap"><select aria-label="Dashboard period" value={period} onChange={e=>setPeriod(e.target.value)} className="min-h-11 rounded-xl border border-jaman-border bg-white px-3 text-sm font-medium hover:border-[#D8D1C3] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"><option value="TODAY">Today</option><option value="YESTERDAY">Yesterday</option><option value="7_DAYS">Last 7 days</option><option value="30_DAYS">Last 30 days</option><option value="THIS_MONTH">This month</option><option value="THIS_YEAR">This year</option><option value="CUSTOM">Custom dates</option></select>
        {period==='CUSTOM'&&<><label className="text-xs">From<input aria-label="Dashboard from date" type="date" value={from} onChange={e=>setFrom(e.target.value)} className="block rounded-xl border p-2"/></label><label className="text-xs">To<input aria-label="Dashboard to date" type="date" value={to} min={from} onChange={e=>setTo(e.target.value)} className="block rounded-xl border p-2"/></label></>}
        <select aria-label="Order source" value={source} onChange={e=>setSource(e.target.value)} className="min-h-11 rounded-xl border border-jaman-border bg-white px-3 text-sm font-medium hover:border-[#D8D1C3] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40">{['ALL','POS','CAPTAIN','KIOSK','QR','WHATSAPP','ONLINE'].map(s=><option key={s} value={s}>{s==='ALL'?'All sources':s}</option>)}</select><button className="min-h-11 rounded-xl border border-brand/40 bg-brand/[0.08] px-4 text-sm font-bold text-brand hover:bg-brand/[0.14] disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 focus-visible:ring-offset-2" disabled={busy} onClick={()=>setRefresh(n=>n+1)}>{busy?'Updating…':'Refresh'}</button></div></div>
    {error&&<div role="alert" className="p-4 rounded-xl bg-amber-50 text-amber-900">{error}{data&&' · Showing the last successful snapshot; totals may have changed.'}</div>}
    {!data&&!error&&<p role="status">Loading consolidated data…</p>}
    {data&&<>
      <section className={card} aria-label="Owner next actions"><h2 className="font-bold text-jaman-navy mb-3">What needs attention</h2><div className="flex flex-wrap gap-3">
        {/* This button is scoped to the selected period (data.summary.*) -- a bill from an
            earlier day reads as 0 here even while AttentionTasks below (scope-independent,
            see its own title attribute) correctly lists it. Both numbers can be right at once;
            only the missing label made that look like a contradiction. */}
        {taskPages.includes('BILLING_SALES') && <button type="button" className="min-h-11 rounded-xl border border-amber-300 bg-amber-50 px-4 text-sm font-bold" title="New unpaid bills created in the period selected above" onClick={() => {try {onNavigate?.('BILLING_SALES',billingEntry(data.scope,source,'PENDING'));}catch(e){setError(e instanceof Error ? e.message : 'Unable to open bills');}}}>{data.summary.pendingPayments} new unpaid bills this period · {money(data.summary.pendingAmount)} → View bills</button>}
        <button type="button" className="min-h-11 rounded-xl border px-4 text-sm font-bold" onClick={() => onNavigate?.('SYNC')}>Check device connections</button>
        <button type="button" className="min-h-11 rounded-xl border px-4 text-sm font-bold" onClick={() => onNavigate?.('MENU')}>Review guest menu</button>
        {taskPages.includes('SHIFTS') && <button type="button" className="min-h-11 rounded-xl border px-4 text-sm font-bold" onClick={() => onNavigate?.('SHIFTS')}>Review register shifts</button>}
        {taskPages.includes('INVENTORY') && <button type="button" className="min-h-11 rounded-xl border px-4 text-sm font-bold" onClick={() => onNavigate?.('INVENTORY')}>Review stock alerts</button>}
        {taskPages.includes('OPERATIONS_HUB') && branchId !== 'all' && (
          <LivePaymentExceptions
            branchId={branchId}
            onReview={() => {
              const url = new URL(location.href);
              url.searchParams.set('opsTask', 'exceptions');
              history.replaceState(null, '', url);
              window.dispatchEvent(new CustomEvent('jamanvaar-ops-open-task', { detail: 'exceptions' }));
              onNavigate?.('OPERATIONS_HUB');
            }}
          />
        )}
      </div><AttentionTasks data={data} onOpen={onTask}/>{branchId === 'all' && <p className="mt-3 text-sm text-slate-600">A task with a branch opens that branch automatically. Choose a branch for shared-menu edits or billing.</p>}</section>
      <div className="grid grid-cols-2 xl:grid-cols-4 gap-3">{[['Net sales',money(data.summary.sales)],['Orders',data.summary.orders],['Average paid order',money(data.summary.averageOrder)],['Awaiting payment',money(data.summary.pendingAmount)]].map(([label,value])=><div className="rounded-2xl border border-jaman-border bg-white p-4" key={label}><p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">{label}</p><p className="mt-1.5 text-2xl font-bold tabular-nums text-jaman-navy">{value}</p></div>)}</div>
      <p className="jv-tabular text-xs text-slate-500" title={`${data.summary.pendingPayments} unpaid orders · Timezone ${data.scope.timezone}`}>Gross paid sales {money(data.summary.grossSales)} · Refunds {money(data.summary.refunds)} · {data.scope.from} to {data.scope.to} · Updated {new Date(data.generatedAt).toLocaleTimeString()}</p>
      <details open={data.viewerRole !== 'MANAGER'} className="space-y-4"><summary className="min-h-11 cursor-pointer font-bold">Business summaries & reports</summary><div className="grid xl:grid-cols-2 gap-4"><div className={card}><h2 className="font-bold text-jaman-navy mb-4">Sales trend</h2><BarChart rows={data.trend.map(p=>({label:p.bucket,value:p.sales}))}/></div><div className={card}><h2 className="font-bold text-jaman-navy mb-4">Sales by source</h2><BarChart rows={data.bySource.map(p=>({label:`${p.source} (${p.orders})`,value:p.sales}))}/></div></div>
      <div className={card}><h2 className="font-bold text-jaman-navy mb-4">Sales by branch</h2><div className="overflow-x-auto"><table className="w-full text-sm text-left"><thead><tr className="text-xs font-semibold uppercase tracking-wide text-slate-500 border-b"><th className="p-2">Branch</th><th className="p-2">Net sales</th><th className="p-2">Orders</th><th className="p-2">AOV</th><th className="p-2">Online devices</th><th className="p-2">Activated setup</th></tr></thead><tbody>{data.byBranch.map(b=><tr key={b.id} className="border-b"><td className="p-2 font-bold">{b.name}<span className="block text-xs text-slate-500">{b.code} · {b.status}</span></td><td className="p-2">{money(b.sales)}</td><td className="p-2">{b.orders}</td><td className="p-2">{money(b.averageOrder)}</td><td className="p-2">{b.online}/{b.devices}</td><td className="p-2 text-xs">{b.deployedProducts.join(' · ')||'No devices activated'}</td></tr>)}</tbody></table></div>{data.unassigned&&<p className="mt-3 text-amber-800 text-xs">Unassigned legacy orders: {data.unassigned.orders} · {money(data.unassigned.sales)}. Included in restaurant totals; no branch has been guessed.</p>}<p className="text-xs text-slate-500 mt-3" title="Subscriptions apply to the restaurant. Activated devices and QR codes determine each branch’s setup.">Setup is determined per branch by activated devices and QR codes.</p></div>
      <div className="grid lg:grid-cols-2 gap-4"><div className={card}><h2 className="font-bold text-jaman-navy mb-4">Top items</h2>{!data.topItems.length&&<p className="text-slate-500">No paid items in this period.</p>}{data.topItems.map((i,n)=><div key={`${i.id}-${n}`} className="flex gap-3 justify-between border-b py-3 text-sm"><span>{i.name} <small className="text-slate-500">{i.units} sold</small></span><strong>{money(i.revenue)}</strong></div>)}</div><div className={card}><h2 className="font-bold text-jaman-navy mb-4">Device health</h2><div className="grid grid-cols-2 gap-3">{data.deviceCounts.map(d=><div key={d.type} className="rounded-xl bg-jaman-cream p-3"><strong>{d.type}</strong><p className="text-sm">{d.online}/{d.total} online</p></div>)}</div><p className="text-xs text-slate-500 mt-3">Online means a recent heartbeat.</p></div></div>
      </details><div className={card}><h2 className="font-bold text-jaman-navy mb-4">Alerts</h2>{!data.alerts.length?<p className="text-emerald-700">No device or stock alerts.</p>:data.alerts.map((a,n)=><div key={n} className="py-2 border-b flex flex-wrap justify-between gap-2 text-sm"><strong>{a.title}</strong><span className="text-amber-800">{a.detail}</span></div>)}</div>
      <div className={card}><h2 className="font-bold text-jaman-navy mb-4">Recent orders</h2><div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr className="border-b text-xs font-semibold uppercase tracking-wide text-slate-500">{['Order','Branch','Source','Status','Payment','Amount',...(taskPages.includes('BILLING_SALES') ? ['Bill'] : [])].map(x=><th key={x} className="p-2">{x}</th>)}</tr></thead><tbody>{data.recentOrders.map(o=><tr key={o.externalOrderId} className="border-b"><td className="p-2 font-bold">{o.tokenNumber??o.orderNumber??o.externalOrderId}</td><td className="p-2">{o.branchName}</td><td className="p-2">{o.source}</td><td className="p-2">{o.status}</td><td className="p-2">{o.paymentStatus??'Pending'}</td><td className="p-2">{money(o.total)}</td>{taskPages.includes('BILLING_SALES') && <td className="p-2"><button type="button" className="min-h-11 rounded-xl border px-3 font-bold" onClick={() => openOrderBill(o.externalOrderId)} aria-label={`View bill ${o.tokenNumber ?? o.orderNumber ?? o.externalOrderId}`}>View bill</button></td>}</tr>)}</tbody></table></div></div>
    </>}
  </section>;
}
function BarChart({rows}:{rows:{label:string;value:number}[]}) {const max=Math.max(1,...rows.map(r=>r.value));return !rows.length?<p className="text-sm text-slate-500">No sales in this period.</p>:<div className="space-y-3 max-h-80 overflow-y-auto">{rows.map((r,n)=><div key={n}><div className="flex justify-between text-xs mb-1 gap-3"><span>{r.label}</span><strong>{money(r.value)}</strong></div><div className="bg-orange-50 rounded-full h-3"><div className="bg-brand rounded-full h-3" style={{width:`${Math.max(0,r.value/max*100)}%`}}/></div></div>)}</div>;}
