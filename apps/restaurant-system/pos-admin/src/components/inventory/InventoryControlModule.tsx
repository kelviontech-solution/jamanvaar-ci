import React, { useMemo, useState } from 'react';
import { InventoryControl, InventoryRepository, StaffRepository, DEFAULT_ADJUSTMENT_APPROVAL_LIMIT, DEFAULT_TOLERANCE_PERCENT, convertQuantity } from '@jamanvaar/database';
import { formatINR } from '@jamanvaar/utils';
import { getCurrentAdminName } from '../../currentAdminIdentity';
import { ChefHat, ClipboardCheck, Truck, Users, TrendingDown, Calculator, AlertTriangle, Plus, Trash2, MapPin, ArrowRightLeft, Settings as SettingsIcon, FileText, X } from 'lucide-react';

type Tab = 'ORDERS' | 'RECEIVE' | 'SUPPLIERS' | 'LOCATIONS' | 'COUNT' | 'PRODUCTION' | 'REORDER' | 'REPORTS' | 'SETTINGS';

const TABS: Array<{ id: Tab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'ORDERS', label: 'Purchase orders', icon: FileText },
  { id: 'RECEIVE', label: 'Receive goods', icon: Truck },
  { id: 'SUPPLIERS', label: 'Suppliers', icon: Users },
  { id: 'LOCATIONS', label: 'Stock locations', icon: MapPin },
  { id: 'COUNT', label: 'Stock count', icon: ClipboardCheck },
  { id: 'PRODUCTION', label: 'Production', icon: ChefHat },
  { id: 'REORDER', label: 'Reorder & expiry', icon: AlertTriangle },
  { id: 'REPORTS', label: 'Costing & reports', icon: Calculator },
  { id: 'SETTINGS', label: 'Settings', icon: SettingsIcon }
];

const WASTE_LABEL: Record<string, string> = {
  KITCHEN_PREP_TRIM: 'Prep trim',
  DROPPED_SPILLED: 'Dropped or spilled',
  EXPIRED_SPOILED: 'Expired or spoiled',
  QUALITY_REJECT: 'Quality reject',
  CUSTOMER_RETURN: 'Customer return',
  OTHER: 'Other'
};

const field = 'w-full rounded-xl border border-jaman-border px-3 py-2 text-sm font-medium bg-white';
const card = 'rounded-2xl border border-jaman-border bg-white p-4 sm:p-5 shadow-2xs';
const primary = 'rounded-xl bg-jaman-navy px-4 py-2.5 text-sm font-bold text-white disabled:opacity-60';
const errorText = (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong.');
const day = (d: string) => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
/** An item's name, with its stock location appended when it has one -- the one place two
 *  identically-named items at different locations (e.g. "Paneer" at both Main Kitchen and Bar)
 *  can actually be told apart in a plain text list or <option>. */
const itemLabel = (item: { name: string; warehouseId?: string }, warehouses: { id: string; name: string }[]) => {
  const w = item.warehouseId ? warehouses.find((x) => x.id === item.warehouseId) : undefined;
  return w ? `${item.name} — ${w.name}` : item.name;
};

interface Props {
  showToast: (msg: string) => void;
}

/** Purchasing and stock control (BUG-046): receive deliveries, keep suppliers, count shelves, reorder, cost dishes. */
export const InventoryControlModule: React.FC<Props> = ({ showToast }) => {
  const [tab, setTab] = useState<Tab>('RECEIVE');
  const hasStockItems = InventoryRepository.getAllItems().length > 0;
  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl sm:text-3xl font-bold text-jaman-navy tracking-tight">Purchasing & Stock Control</h1>
        <p className="text-xs sm:text-sm text-[#4A5568] mt-0.5">Record what you buy and at what price, count the shelves, see what to reorder and what is about to expire.</p>
      </div>
      {/* Owner audit (page 14): a full 9-tab row — purchase orders, suppliers, production, costing,
          and more — appeared before explaining that stock items are the prerequisite for all of it. */}
      {!hasStockItems && (
        <div className="rounded-2xl border border-amber-200 bg-amber-50/70 p-4">
          <p className="text-sm font-bold text-amber-900">No stock items yet — start with Inventory & Recipes</p>
          <p className="text-xs text-amber-800 mt-0.5">
            Purchase orders, receiving, counts and costing below all work against the raw ingredients you add there.
            Add at least one before using these tools.
          </p>
        </div>
      )}
      <div className="flex flex-wrap gap-2" role="tablist">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={`inline-flex min-h-11 items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-bold ${tab === t.id ? 'bg-brand/[0.09] text-brand border-brand/40 font-semibold' : 'bg-white text-jaman-navy border-jaman-border hover:bg-slate-50'}`}
          >
            <t.icon className="w-3.5 h-3.5" /> {t.label}
          </button>
        ))}
      </div>
      {tab === 'ORDERS' && <PurchaseOrders showToast={showToast} />}
      {tab === 'RECEIVE' && <ReceiveGoods showToast={showToast} />}
      {tab === 'SUPPLIERS' && <Suppliers showToast={showToast} />}
      {tab === 'LOCATIONS' && <StockLocations showToast={showToast} />}
      {tab === 'COUNT' && <StockCountPanel showToast={showToast} />}
      {tab === 'PRODUCTION' && <Production showToast={showToast} />}
      {tab === 'REORDER' && <ReorderAndExpiry showToast={showToast} />}
      {tab === 'REPORTS' && <CostingAndReports />}
      {tab === 'SETTINGS' && <InventorySettingsPanel showToast={showToast} />}
    </div>
  );
};

/** I-02: prepared items (gravies, dough) -- what one batch is made from, and booking a batch that was made. */
function Production({ showToast }: Props) {
  const items = InventoryRepository.getAllItems();
  const prepared = InventoryControl.getPreparedItems();
  const [setupId, setSetupId] = useState('');
  const setupItem = items.find((i) => i.id === setupId);
  const [yieldQty, setYieldQty] = useState('');
  const [ings, setIngs] = useState<Array<{ inventoryItemId: string; quantity: string }>>([]);
  const [runId, setRunId] = useState('');
  const [runQty, setRunQty] = useState('');
  const [error, setError] = useState<string | null>(null);
  const runs = InventoryControl.getProductionRuns(new Date(Date.now() - 30 * 86_400_000), new Date());

  function pickSetup(id: string) {
    setSetupId(id);
    const it = items.find((i) => i.id === id);
    setYieldQty(it?.production ? String(it.production.yieldQuantity) : '');
    setIngs(it?.production ? it.production.ingredients.map((g) => ({ inventoryItemId: g.inventoryItemId, quantity: String(convertQuantity(g.quantityPerPortion, g.unit, items.find((x) => x.id === g.inventoryItemId)?.unit ?? g.unit) ?? g.quantityPerPortion) })) : []);
  }
  function saveSetup(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      InventoryControl.setProductionRecipe(setupId, { yieldQuantity: Number(yieldQty), ingredients: ings.filter((g) => g.inventoryItemId).map((g) => ({ inventoryItemId: g.inventoryItemId, quantityPerPortion: Number(g.quantity) })) }, getCurrentAdminName());
      showToast(`Saved what ${setupItem?.name} is made from`);
    } catch (err) { setError(errorText(err)); }
  }
  function produce(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const r = InventoryControl.produce({ itemId: runId, quantity: Number(runQty), producedBy: getCurrentAdminName() });
      showToast(`Booked: ingredients worth ${formatINR(r.cost)} used`);
      setRunQty('');
    } catch (err) { setError(errorText(err)); }
  }
  return (
    <div className="grid gap-4 lg:grid-cols-2" data-testid="production">
      {error && <div role="alert" className="lg:col-span-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</div>}
      <form onSubmit={produce} className={`${card} space-y-3`} noValidate>
        <h2 className="text-sm font-bold text-jaman-navy">Record a batch that was made</h2>
        {prepared.length === 0 ? <p className="text-xs text-slate-500">Set up a prepared item on the right first (for example a gravy made from onion, tomato and butter).</p> : (
          <>
            <select aria-label="Prepared item" className={field} value={runId} onChange={(e) => setRunId(e.target.value)}>
              <option value="">Choose…</option>
              {prepared.map((p) => <option key={p.id} value={p.id}>{p.name} (one batch = {p.production!.yieldQuantity} {p.unit})</option>)}
            </select>
            <input aria-label="Quantity made" className={field} type="number" min="0" step="any" placeholder={`How much was made${runId ? ` (${items.find((i) => i.id === runId)?.unit})` : ''}`} value={runQty} onChange={(e) => setRunQty(e.target.value)} />
            <button type="submit" className={primary}>Book production</button>
          </>
        )}
        {runs.length > 0 && (
          <table className="w-full text-left text-xs">
            <thead className="text-slate-500 uppercase"><tr><th>Date</th><th>Made</th><th className="text-right">Input cost</th></tr></thead>
            <tbody>{runs.slice(0, 10).map((r) => <tr key={r.productionId} className="border-t border-slate-100"><td className="py-1">{day(r.at)}</td><td>{r.quantity} {r.unit} {r.itemName}</td><td className="text-right">{formatINR(r.cost)}</td></tr>)}</tbody>
          </table>
        )}
      </form>
      <form onSubmit={saveSetup} className={`${card} space-y-3`} noValidate>
        <h2 className="text-sm font-bold text-jaman-navy">What a prepared item is made from</h2>
        <select aria-label="Item to set up" className={field} value={setupId} onChange={(e) => pickSetup(e.target.value)}>
          <option value="">Choose a stock item that you make in-house…</option>
          {items.map((it) => <option key={it.id} value={it.id}>{it.name} ({it.unit}){it.production ? ' · set up' : ''}</option>)}
        </select>
        {setupItem && (
          <>
            <label className="text-xs font-bold text-slate-700 flex items-center gap-2">One batch makes
              <input aria-label="Batch yield" className={`${field} !w-28`} type="number" min="0" step="any" value={yieldQty} onChange={(e) => setYieldQty(e.target.value)} /> {setupItem.unit}
            </label>
            {ings.map((g, i) => {
              const it = items.find((x) => x.id === g.inventoryItemId);
              return (
                <div key={i} className="flex items-center gap-2">
                  <select aria-label={`Ingredient ${i + 1}`} className={field} value={g.inventoryItemId} onChange={(e) => setIngs(ings.map((x, j) => (j === i ? { ...x, inventoryItemId: e.target.value } : x)))}>
                    <option value="">Choose…</option>
                    {items.filter((x) => x.id !== setupId).map((x) => <option key={x.id} value={x.id}>{x.name} ({x.unit})</option>)}
                  </select>
                  <input aria-label={`Ingredient ${i + 1} quantity`} className={`${field} !w-28`} type="number" min="0" step="any" value={g.quantity} onChange={(e) => setIngs(ings.map((x, j) => (j === i ? { ...x, quantity: e.target.value } : x)))} />
                  <span className="text-xs text-slate-500 w-8">{it?.unit}</span>
                  <button type="button" aria-label="Remove ingredient" onClick={() => setIngs(ings.filter((_, j) => j !== i))} className="min-w-11 min-h-11 flex items-center justify-center text-slate-500"><Trash2 className="w-4 h-4" /></button>
                </div>
              );
            })}
            <div className="flex items-center justify-between">
              <button type="button" onClick={() => setIngs([...ings, { inventoryItemId: '', quantity: '' }])} className="inline-flex items-center gap-1 text-xs font-bold text-jaman-navy"><Plus className="w-3.5 h-3.5" /> Add ingredient</button>
              <span className="flex gap-2">
                {setupItem.production && <button type="button" className="text-xs font-bold text-rose-700 underline" onClick={() => { InventoryControl.setProductionRecipe(setupId, null, getCurrentAdminName()); pickSetup(setupId); showToast('Removed'); }}>Stop making in-house</button>}
                <button type="submit" className={primary}>Save</button>
              </span>
            </div>
          </>
        )}
      </form>
    </div>
  );
}

function PurchaseOrders({ showToast }: Props) {
  const items = InventoryRepository.getAllItems();
  const warehouses = InventoryRepository.getWarehouses({ includeInactive: true });
  const suppliers = InventoryControl.getSuppliers();
  const orders = InventoryControl.getPurchaseOrders();
  const [supplierId, setSupplierId] = useState('');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState([{ itemId: '', quantity: '', expectedUnitCost: '' }]);
  const [error, setError] = useState<string | null>(null);
  const setLine = (i: number, patch: Partial<(typeof lines)[number]>) => setLines((prev) => prev.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const order = InventoryControl.createPurchaseOrder({
        supplierId,
        orderedBy: getCurrentAdminName(),
        notes: notes.trim() || undefined,
        lines: lines.map((l) => ({ itemId: l.itemId, quantity: Number(l.quantity), expectedUnitCost: Number(l.expectedUnitCost) }))
      });
      showToast(`${order.number} placed with ${order.supplierName}`);
      setLines([{ itemId: '', quantity: '', expectedUnitCost: '' }]);
      setNotes('');
    } catch (err) {
      setError(errorText(err));
    }
  }

  function cancel(id: string) {
    // Owner audit (shared defect #4, confirmation consistency): this used to cancel the order
    // on a single click with no confirmation, unlike every other destructive action in this app.
    if (!window.confirm('Cancel this purchase order? This cannot be undone.')) return;
    try {
      InventoryControl.cancelPurchaseOrder(id, getCurrentAdminName());
      showToast('Purchase order cancelled');
    } catch (err) {
      setError(errorText(err));
    }
  }

  if (items.length === 0) return <div className={card}>Add your stock items first, then place orders here.</div>;
  if (suppliers.length === 0) return <div className={card}>Add a supplier first (Suppliers tab), then order from them.</div>;

  return (
    <div className="space-y-4">
      <form onSubmit={submit} className={`${card} space-y-4`} noValidate>
        <h2 className="text-sm font-bold text-jaman-navy">New purchase order</h2>
        <p className="text-xs text-slate-500">Records that stock was ordered, so Reorder Suggestions won't suggest it twice -- and makes receiving the delivery faster once it arrives.</p>
        {error && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</div>}
        <label className="text-xs font-bold text-slate-700 block">Supplier
          <select className={`${field} mt-1`} value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
            <option value="">Choose…</option>
            {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
        <div className="space-y-2">
          {lines.map((l, i) => {
            const item = items.find((x) => x.id === l.itemId);
            return (
              <div key={i} className="grid gap-2 sm:grid-cols-2 lg:grid-cols-[2fr_1fr_1fr_auto] items-end">
                <label className="text-[11px] font-bold text-slate-600">Item
                  <select className={`${field} mt-1`} value={l.itemId} onChange={(e) => setLine(i, { itemId: e.target.value })}>
                    <option value="">Choose…</option>
                    {items.map((it) => <option key={it.id} value={it.id}>{itemLabel(it, warehouses)}</option>)}
                  </select>
                </label>
                <label className="text-[11px] font-bold text-slate-600">Quantity {item ? `(${item.unit})` : ''}
                  <input className={`${field} mt-1`} type="number" min="0" step="any" value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} />
                </label>
                <label className="text-[11px] font-bold text-slate-600">Expected cost per {item?.unit ?? 'unit'} (₹)
                  <input className={`${field} mt-1`} type="number" min="0" step="any" value={l.expectedUnitCost} onChange={(e) => setLine(i, { expectedUnitCost: e.target.value || String(item?.costPerUnit ?? '') })} placeholder={item ? String(item.costPerUnit) : ''} />
                </label>
                <button type="button" aria-label="Remove line" disabled={lines.length === 1} onClick={() => setLines((prev) => prev.filter((_, idx) => idx !== i))} className="min-w-11 min-h-11 flex items-center justify-center rounded-xl border border-jaman-border text-slate-500 disabled:opacity-40">
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            );
          })}
        </div>
        <button type="button" onClick={() => setLines((prev) => [...prev, { itemId: '', quantity: '', expectedUnitCost: '' }])} className="inline-flex items-center gap-1 text-xs font-bold text-jaman-navy">
          <Plus className="w-3.5 h-3.5" /> Add another item
        </button>
        <label className="text-xs font-bold text-slate-700 block">Notes (optional)
          <input className={`${field} mt-1`} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </label>
        <div className="flex justify-end">
          <button type="submit" className={primary}>Place order</button>
        </div>
      </form>

      <div className={card}>
        <h2 className="text-sm font-bold text-jaman-navy mb-3">Orders</h2>
        {orders.length === 0 ? <p className="text-xs text-slate-500">No purchase orders yet.</p> : (
          <ul className="space-y-2">
            {orders.map((o) => (
              <li key={o.id} className="border border-jaman-border rounded-xl p-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <span className="font-mono font-bold text-jaman-navy text-xs">{o.number}</span>
                    <span className="text-xs text-slate-600 ml-2">{o.supplierName} · {day(o.orderedAt)}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                      o.status === 'RECEIVED' ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        : o.status === 'PARTIALLY_RECEIVED' ? 'bg-amber-50 text-amber-700 border border-amber-200'
                        : o.status === 'CANCELLED' ? 'bg-slate-100 text-slate-500 border border-slate-200'
                        : 'bg-blue-50 text-blue-700 border border-blue-200'
                    }`}>{o.status.replace('_', ' ')}</span>
                    {(o.status === 'ORDERED' || o.status === 'PARTIALLY_RECEIVED') && (
                      <button type="button" onClick={() => cancel(o.id)} className="min-w-11 min-h-11 flex items-center justify-center text-slate-500 hover:text-rose-600" title="Cancel order"><X className="w-4 h-4" /></button>
                    )}
                  </div>
                </div>
                <table className="w-full text-left text-xs mt-2">
                  <thead className="text-slate-500 uppercase"><tr><th>Item</th><th className="text-right">Ordered</th><th className="text-right">Received</th><th className="text-right">Expected cost</th></tr></thead>
                  <tbody>
                    {o.lines.map((l) => (
                      <tr key={l.itemId} className="border-t border-slate-100">
                        <td className="py-1">{l.itemName}</td>
                        <td className="text-right">{l.quantityOrdered} {l.unit}</td>
                        <td className="text-right">{l.quantityReceived} {l.unit}</td>
                        <td className="text-right">{formatINR(l.expectedUnitCost)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {o.notes && <p className="text-[11px] text-slate-500 mt-1.5">{o.notes}</p>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function ReceiveGoods({ showToast }: Props) {
  const items = InventoryRepository.getAllItems();
  const warehouses = InventoryRepository.getWarehouses({ includeInactive: true });
  const suppliers = InventoryControl.getSuppliers();
  const receivableOrders = InventoryControl.getPurchaseOrders().filter((o) => o.status === 'ORDERED' || o.status === 'PARTIALLY_RECEIVED');
  const [supplierId, setSupplierId] = useState('');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [lines, setLines] = useState([{ itemId: '', quantity: '', unitCost: '', expiryDate: '', taxPercent: '', inPacks: false }]);
  const [charges, setCharges] = useState('');
  const [discount, setDiscount] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [purchaseOrderId, setPurchaseOrderId] = useState('');
  const [returning, setReturning] = useState<string | null>(null);

  // I-03: a line can be typed in the supplier's pack unit (2 trays at ₹180/tray); it is booked in stock units.
  const packOf = (itemId: string) => { const it = items.find((x) => x.id === itemId); return it?.purchaseUnit && it.purchaseUnitFactor && it.purchaseUnitFactor > 0 ? { unit: it.purchaseUnit, factor: it.purchaseUnitFactor } : null; };
  const stockLine = (l: (typeof lines)[number]) => {
    const pack = l.inPacks ? packOf(l.itemId) : null;
    const qty = Number(l.quantity) || 0, cost = Number(l.unitCost) || 0;
    return pack ? { quantity: qty * pack.factor, unitCost: cost / pack.factor, purchaseQuantity: qty, purchaseUnit: pack.unit } : { quantity: qty, unitCost: cost };
  };
  const goods = lines.reduce((sum, l) => sum + (Number(l.quantity) || 0) * (Number(l.unitCost) || 0), 0);
  const tax = lines.reduce((sum, l) => sum + (Number(l.quantity) || 0) * (Number(l.unitCost) || 0) * ((Number(l.taxPercent) || 0) / 100), 0);
  const total = goods + tax + (Number(charges) || 0) - (Number(discount) || 0);
  const setLine = (i: number, patch: Partial<(typeof lines)[number]>) => setLines((prev) => prev.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));

  function applyPurchaseOrder(id: string) {
    setPurchaseOrderId(id);
    if (!id) return;
    const order = receivableOrders.find((o) => o.id === id);
    if (!order) return;
    setSupplierId(order.supplierId);
    const outstanding = order.lines.filter((l) => l.quantityReceived < l.quantityOrdered);
    setLines(outstanding.length > 0
      ? outstanding.map((l) => ({ itemId: l.itemId, quantity: String(l.quantityOrdered - l.quantityReceived), unitCost: String(l.expectedUnitCost), expiryDate: '', taxPercent: '', inPacks: false }))
      : [{ itemId: '', quantity: '', unitCost: '', expiryDate: '', taxPercent: '', inPacks: false }]);
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const grn = InventoryControl.receiveGoods({
        supplierId,
        invoiceNumber: invoiceNumber.trim() || undefined,
        receivedBy: getCurrentAdminName(),
        purchaseOrderId: purchaseOrderId || undefined,
        charges: Number(charges) || undefined,
        discount: Number(discount) || undefined,
        lines: lines.map((l) => ({ itemId: l.itemId, ...stockLine(l), taxPercent: l.taxPercent === '' ? undefined : Number(l.taxPercent), expiryDate: l.expiryDate ? new Date(`${l.expiryDate}T23:59:59`).toISOString() : undefined }))
      });
      setCharges('');
      setDiscount('');
      showToast(`${grn.number} booked: ${grn.lines.length} item(s), ${formatINR(grn.totalCost)}`);
      setLines([{ itemId: '', quantity: '', unitCost: '', expiryDate: '', taxPercent: '', inPacks: false }]);
      setInvoiceNumber('');
      setPurchaseOrderId('');
    } catch (err) {
      setError(errorText(err));
    }
  }

  if (items.length === 0) return <div className={card}>Add your stock items first, then record deliveries here.<a className="mt-3 block w-fit rounded-xl bg-jaman-navy px-4 py-3 text-white font-bold" href={`${location.pathname.startsWith('/kiosk-admin') ? '/kiosk-admin' : '/restaurant-admin'}/inventory?returnTo=purchasing`}>Add stock items</a></div>;
  if (suppliers.length === 0) return <div className={card}>Add a supplier first (Suppliers tab), then record what they delivered.</div>;

  return (
    <div className="space-y-4">
      <form onSubmit={submit} className={`${card} space-y-4`} noValidate>
        <h2 className="text-sm font-bold text-jaman-navy">New delivery</h2>
        {error && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</div>}
        {receivableOrders.length > 0 && (
          <label className="text-xs font-bold text-slate-700 block">Receiving against a purchase order? (optional)
            <select className={`${field} mt-1`} value={purchaseOrderId} onChange={(e) => applyPurchaseOrder(e.target.value)}>
              <option value="">No -- enter manually</option>
              {receivableOrders.map((o) => <option key={o.id} value={o.id}>{o.number} — {o.supplierName}</option>)}
            </select>
          </label>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-xs font-bold text-slate-700">Supplier
            <select className={`${field} mt-1`} value={supplierId} onChange={(e) => setSupplierId(e.target.value)} disabled={!!purchaseOrderId}>
              <option value="">Choose…</option>
              {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
          <label className="text-xs font-bold text-slate-700">Supplier invoice number (optional)
            <input className={`${field} mt-1`} value={invoiceNumber} onChange={(e) => setInvoiceNumber(e.target.value)} />
          </label>
        </div>
        <div className="space-y-2">
          {lines.map((l, i) => {
            const item = items.find((x) => x.id === l.itemId);
            return (
              <div key={i} className="grid gap-2 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-[2fr_1fr_1fr_0.7fr_1.3fr_auto] items-end">
                <label className="text-[11px] font-bold text-slate-600">Item
                  <select className={`${field} mt-1`} value={l.itemId} onChange={(e) => setLine(i, { itemId: e.target.value })}>
                    <option value="">Choose…</option>
                    {items.map((it) => <option key={it.id} value={it.id}>{itemLabel(it, warehouses)}</option>)}
                  </select>
                </label>
                <label className="text-[11px] font-bold text-slate-600">Quantity {item ? `(${l.inPacks && packOf(l.itemId) ? packOf(l.itemId)!.unit : item.unit})` : ''}
                  <input className={`${field} mt-1`} type="number" min="0" step="any" value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} />
                  {packOf(l.itemId) && (
                    <span className="mt-1 flex items-center gap-1 font-normal">
                      <input type="checkbox" checked={l.inPacks} onChange={(e) => setLine(i, { inPacks: e.target.checked })} aria-label={`Enter in ${packOf(l.itemId)!.unit}`} />
                      in {packOf(l.itemId)!.unit} (1 = {packOf(l.itemId)!.factor} {item?.unit})
                    </span>
                  )}
                </label>
                <label className="text-[11px] font-bold text-slate-600">Cost per {l.inPacks && packOf(l.itemId) ? packOf(l.itemId)!.unit : item?.unit ?? 'unit'} (₹, before GST)
                  <input className={`${field} mt-1`} type="number" min="0" step="any" value={l.unitCost} onChange={(e) => setLine(i, { unitCost: e.target.value })} />
                </label>
                <label className="text-[11px] font-bold text-slate-600">GST %
                  <input className={`${field} mt-1`} type="number" min="0" max="40" step="any" placeholder="0" aria-label="GST percent" value={l.taxPercent} onChange={(e) => setLine(i, { taxPercent: e.target.value })} />
                </label>
                <label className="text-[11px] font-bold text-slate-600">Best before (optional)
                  <input className={`${field} mt-1`} type="date" value={l.expiryDate} onChange={(e) => setLine(i, { expiryDate: e.target.value })} />
                </label>
                <button type="button" aria-label="Remove line" disabled={lines.length === 1} onClick={() => setLines((prev) => prev.filter((_, idx) => idx !== i))} className="min-w-11 min-h-11 flex items-center justify-center rounded-xl border border-jaman-border text-slate-500 disabled:opacity-40">
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button type="button" onClick={() => setLines((prev) => [...prev, { itemId: '', quantity: '', unitCost: '', expiryDate: '', taxPercent: '', inPacks: false }])} className="inline-flex items-center gap-1 text-xs font-bold text-jaman-navy">
            <Plus className="w-3.5 h-3.5" /> Add another item
          </button>
          <div className="flex flex-wrap items-center gap-3">
            <label className="text-[11px] font-bold text-slate-600 flex items-center gap-1">Charges ₹<input aria-label="Delivery charges" className={`${field} !w-24`} type="number" min="0" step="any" value={charges} onChange={(e) => setCharges(e.target.value)} /></label>
            <label className="text-[11px] font-bold text-slate-600 flex items-center gap-1">Discount ₹<input aria-label="Invoice discount" className={`${field} !w-24`} type="number" min="0" step="any" value={discount} onChange={(e) => setDiscount(e.target.value)} /></label>
            <span className="text-sm font-bold text-jaman-navy" data-testid="grn-total">{tax > 0 ? `GST ${formatINR(tax)} · ` : ''}Total {formatINR(total)}</span>
            <button type="submit" className={primary}>Book delivery</button>
          </div>
        </div>
      </form>

      {returning && <ReturnToSupplier receiptId={returning} onDone={() => setReturning(null)} showToast={showToast} />}
      <div className={card}>
        <h2 className="text-sm font-bold text-jaman-navy mb-3">Recent deliveries</h2>
        {InventoryControl.getGoodsReceipts().length === 0 ? (
          <p className="text-xs text-slate-500">Nothing received yet.</p>
        ) : (
          <table className="w-full text-left text-xs">
            <thead className="text-slate-500 uppercase"><tr><th className="py-1">No.</th><th>Date</th><th>Supplier</th><th>Invoice</th><th className="text-right">Items</th><th className="text-right">Total</th><th></th></tr></thead>
            <tbody>
              {InventoryControl.getGoodsReceipts().slice(0, 15).map((g) => (
                <tr key={g.id} className="border-t border-slate-100"><td className="py-1.5 font-mono">{g.number}</td><td>{day(g.receivedAt)}</td><td>{g.supplierName}</td><td>{g.invoiceNumber || '—'}</td><td className="text-right">{g.lines.length}</td><td className="text-right font-bold">{formatINR(g.totalCost)}</td>
                  <td className="text-right"><button type="button" className="font-bold text-jaman-navy underline" onClick={() => setReturning(g.id)}>Return items</button></td></tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

/** I-05: send short, damaged or wrong goods back against a delivery. */
function ReturnToSupplier({ receiptId, onDone, showToast }: Props & { receiptId: string; onDone: () => void }) {
  const receipt = InventoryControl.getGoodsReceipts().find((g) => g.id === receiptId);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  if (!receipt) return null;
  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const lines = Object.entries(qty).filter(([, v]) => Number(v) > 0).map(([itemId, v]) => ({ itemId, quantity: Number(v), reason }));
      const ret = InventoryControl.returnToSupplier({ receiptId, returnedBy: getCurrentAdminName(), lines });
      showToast(`${ret.number}: ${formatINR(ret.totalValue)} taken off what you owe ${ret.supplierName}`);
      onDone();
    } catch (err) {
      setError(errorText(err));
    }
  }
  return (
    <form onSubmit={submit} className={`${card} space-y-3 border-amber-300`} data-testid="return-form" noValidate>
      <div className="flex items-center justify-between"><h2 className="text-sm font-bold text-jaman-navy">Return items from {receipt.number} ({receipt.supplierName})</h2><button type="button" aria-label="Close" onClick={onDone} className="min-w-11 min-h-11 flex items-center justify-center"><X className="w-4 h-4" /></button></div>
      {error && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-2.5 text-xs text-rose-800">{error}</div>}
      {receipt.lines.map((l) => {
        const left = InventoryControl.returnableQuantity(receipt.id, l.itemId);
        return (
          <label key={l.itemId} className="flex items-center justify-between gap-2 text-xs">
            <span><strong className="text-jaman-navy">{l.itemName}</strong> <span className="text-slate-500">received {l.quantity} {l.unit}, {left} can be returned</span></span>
            <input aria-label={`Return quantity for ${l.itemName}`} className={`${field} !w-28`} type="number" min="0" max={left} step="any" disabled={left <= 0} value={qty[l.itemId] ?? ''} onChange={(e) => setQty({ ...qty, [l.itemId]: e.target.value })} />
          </label>
        );
      })}
      <input aria-label="Return reason" placeholder="Why is it going back? (damaged, short, wrong item)" className={field} value={reason} onChange={(e) => setReason(e.target.value)} />
      <button type="submit" className={primary}>Record return</button>
    </form>
  );
}

/** I-04: what is owed to one supplier, its statement, and a payment form. */
function SupplierLedger({ supplierId, showToast }: Props & { supplierId: string }) {
  const balance = InventoryControl.getSupplierBalance(supplierId);
  const statement = InventoryControl.getSupplierStatement(supplierId);
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<'CASH' | 'UPI' | 'BANK' | 'CHEQUE' | 'OTHER'>('UPI');
  const [reference, setReference] = useState('');
  const [error, setError] = useState<string | null>(null);
  function pay(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const p = InventoryControl.recordSupplierPayment({ supplierId, amount: Number(amount), method, reference, paidBy: getCurrentAdminName() });
      showToast(`Recorded ${formatINR(p.amount)} paid to ${p.supplierName}`);
      setAmount('');
      setReference('');
    } catch (err) {
      setError(errorText(err));
    }
  }
  return (
    <div className="space-y-2" data-testid="supplier-ledger">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-xs">
        <div><span className="block text-slate-500">Billed</span><strong>{formatINR(balance.billed)}</strong></div>
        <div><span className="block text-slate-500">Returned</span><strong>{formatINR(balance.returned)}</strong></div>
        <div><span className="block text-slate-500">Paid</span><strong>{formatINR(balance.paid)}</strong></div>
        <div><span className="block text-slate-500">You owe</span><strong className={balance.outstanding > 0 ? 'text-rose-700' : 'text-emerald-700'} data-testid="supplier-outstanding">{formatINR(balance.outstanding)}</strong></div>
      </div>
      <form onSubmit={pay} className="flex flex-wrap items-end gap-2" noValidate>
        <input aria-label="Payment amount" placeholder="Amount ₹" className={`${field} !w-28`} type="number" min="0" step="any" value={amount} onChange={(e) => setAmount(e.target.value)} />
        <select aria-label="Payment method" className={`${field} !w-auto`} value={method} onChange={(e) => setMethod(e.target.value as typeof method)}>
          {['UPI', 'CASH', 'BANK', 'CHEQUE', 'OTHER'].map((m) => <option key={m} value={m}>{m}</option>)}
        </select>
        <input aria-label="Payment reference" placeholder="Reference (UTR / cheque no.)" className={`${field} !w-48`} value={reference} onChange={(e) => setReference(e.target.value)} />
        <button type="submit" className={primary}>Record payment</button>
      </form>
      {error && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-2 text-xs text-rose-800">{error}</div>}
      {statement.length > 0 && (
        <table className="w-full text-left text-xs">
          <thead className="text-slate-500 uppercase"><tr><th>Date</th><th>Entry</th><th className="text-right">Amount</th><th className="text-right">Balance</th></tr></thead>
          <tbody>
            {statement.slice(-12).reverse().map((e, i) => (
              <tr key={i} className="border-t border-slate-100"><td className="py-1">{day(e.at)}</td><td>{e.kind === 'BILL' ? 'Bill' : e.kind === 'RETURN' ? 'Return' : 'Payment'} · {e.reference}</td><td className="text-right">{formatINR(e.amount)}</td><td className="text-right font-bold">{formatINR(e.balance)}</td></tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function Suppliers({ showToast }: Props) {
  const suppliers = InventoryControl.getSuppliers({ includeInactive: true });
  const [form, setForm] = useState({ name: '', contactName: '', phone: '', paymentTerms: '', leadTimeDays: '' });
  const [error, setError] = useState<string | null>(null);
  const [historyItem, setHistoryItem] = useState('');
  const [ledgerFor, setLedgerFor] = useState<string | null>(null);
  const items = InventoryRepository.getAllItems();
  const warehouses = InventoryRepository.getWarehouses({ includeInactive: true });
  const history = historyItem ? InventoryControl.getSupplierPriceHistory(historyItem) : [];

  function add(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      InventoryControl.addSupplier({ name: form.name, contactName: form.contactName || undefined, phone: form.phone || undefined, paymentTerms: form.paymentTerms || undefined, leadTimeDays: Number(form.leadTimeDays) > 0 ? Number(form.leadTimeDays) : undefined });
      setForm({ name: '', contactName: '', phone: '', paymentTerms: '', leadTimeDays: '' });
      showToast('Supplier added');
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <div className={`${card} space-y-3`}>
        <h2 className="text-sm font-bold text-jaman-navy">Suppliers</h2>
        <form onSubmit={add} className="grid gap-2 sm:grid-cols-2" noValidate>
          <input aria-label="Supplier name" placeholder="Supplier name" className={field} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <input aria-label="Contact person" placeholder="Contact person" className={field} value={form.contactName} onChange={(e) => setForm({ ...form, contactName: e.target.value })} />
          <input aria-label="Phone" placeholder="Phone" className={field} value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
          <input aria-label="Payment terms" placeholder="Payment terms, e.g. 15 days" className={field} value={form.paymentTerms} onChange={(e) => setForm({ ...form, paymentTerms: e.target.value })} />
          <input aria-label="Delivery lead time" placeholder="Delivers in (days)" type="number" min="0" className={field} value={form.leadTimeDays} onChange={(e) => setForm({ ...form, leadTimeDays: e.target.value })} />
          <button type="submit" className={`${primary} sm:col-span-2`}>Add supplier</button>
        </form>
        {error && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-2.5 text-xs text-rose-800">{error}</div>}
        <ul className="divide-y divide-slate-100">
          {suppliers.length === 0 && <li className="py-2 text-xs text-slate-500">No suppliers yet.</li>}
          {suppliers.map((s) => {
            const owed = InventoryControl.getSupplierBalance(s.id).outstanding;
            return (
              <li key={s.id} className="py-2 text-xs space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className={s.isActive ? '' : 'text-slate-500 line-through'}>
                    <strong className="text-jaman-navy">{s.name}</strong>
                    <span className="block text-slate-500">{[s.contactName, s.phone, s.paymentTerms].filter(Boolean).join(' · ') || '—'}</span>
                  </span>
                  <span className="flex items-center gap-3">
                    <button type="button" className={`font-bold underline ${owed > 0 ? 'text-rose-700' : 'text-jaman-navy'}`} onClick={() => setLedgerFor(ledgerFor === s.id ? null : s.id)}>{owed > 0 ? `Owe ${formatINR(owed)}` : 'Account'}</button>
                    <button type="button" className="font-bold text-jaman-navy underline" onClick={() => InventoryControl.updateSupplier(s.id, { isActive: !s.isActive })}>
                      {s.isActive ? 'Deactivate' : 'Reactivate'}
                    </button>
                  </span>
                </div>
                {ledgerFor === s.id && <SupplierLedger supplierId={s.id} showToast={showToast} />}
              </li>
            );
          })}
        </ul>
      </div>
      <div className={`${card} space-y-3`}>
        <h2 className="text-sm font-bold text-jaman-navy">Price history</h2>
        <select aria-label="Item" className={field} value={historyItem} onChange={(e) => setHistoryItem(e.target.value)}>
          <option value="">Choose an item…</option>
          {items.map((it) => <option key={it.id} value={it.id}>{itemLabel(it, warehouses)}</option>)}
        </select>
        {historyItem && history.length === 0 && <p className="text-xs text-slate-500">No purchases recorded for this item yet.</p>}
        {history.length > 0 && (
          <table className="w-full text-left text-xs">
            <thead className="text-slate-500 uppercase"><tr><th>Date</th><th>Supplier</th><th className="text-right">Price</th><th className="text-right">Change</th></tr></thead>
            <tbody>
              {history.map((h) => (
                <tr key={`${h.receiptNumber}-${h.unitCost}`} className="border-t border-slate-100">
                  <td className="py-1.5">{day(h.date)}</td><td>{h.supplierName}</td><td className="text-right font-bold">{formatINR(h.unitCost)}</td>
                  <td className={`text-right ${h.changePercent && h.changePercent > 0 ? 'text-rose-600' : 'text-emerald-700'}`}>{h.changePercent === null ? '—' : `${h.changePercent > 0 ? '+' : ''}${h.changePercent}%`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

function StockCountPanel({ showToast }: Props) {
  const items = InventoryRepository.getAllItems();
  const warehouses = InventoryRepository.getWarehouses({ includeInactive: true });
  const [counted, setCounted] = useState<Record<string, string>>({});
  const [note, setNote] = useState('');
  const [pin, setPin] = useState('');
  const [needsApproval, setNeedsApproval] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const entered = items.filter((i) => counted[i.id] !== undefined && counted[i.id] !== '');
  const rows = entered.map((i) => {
    const qty = Number(counted[i.id]);
    const variance = Math.round((qty - i.currentStock) * 100) / 100;
    const tolerancePercent = InventoryControl.tolerancePercentFor(i.id);
    return { item: i, variance, value: Math.round((qty - i.currentStock) * i.costPerUnit * 100) / 100, tolerancePercent, normal: InventoryControl.isWithinTolerance(variance, i.currentStock, tolerancePercent) };
  });
  const netValue = rows.reduce((s, r) => s + r.value, 0);

  async function submit() {
    setError(null);
    let approvedBy: string | undefined;
    if (needsApproval) {
      const verified = await StaffRepository.verifyPin(pin);
      if (!verified || !verified.isManager) return setError('Enter a manager PIN to approve this count.');
      approvedBy = verified.user.fullName;
    }
    try {
      const count = InventoryControl.recordStockCount({
        countedBy: getCurrentAdminName(),
        approvedBy,
        note: note.trim() || undefined,
        counts: entered.map((i) => ({ itemId: i.id, countedQuantity: Number(counted[i.id]) }))
      });
      showToast(`${count.number} saved. Net difference ${formatINR(count.totalVarianceValue)}`);
      setCounted({});
      setNote('');
      setPin('');
      setNeedsApproval(false);
    } catch (err) {
      const message = errorText(err);
      if (/approve/i.test(message)) setNeedsApproval(true);
      setError(message);
    }
  }

  if (items.length === 0) return <div className={card}>No stock items to count yet.</div>;
  return (
    <div className={`${card} space-y-3`}>
      <h2 className="text-sm font-bold text-jaman-navy">Count the shelves</h2>
      <p className="text-xs text-slate-500">Type what you physically counted. Leave an item blank to skip it. Saving the count corrects the stock to what you counted and records each difference. Small differences are normal (portions are never exact); anything outside the give or take is marked "Check this".</p>
      <table className="w-full text-left text-xs">
        <thead className="text-slate-500 uppercase"><tr><th className="py-1">Item</th><th className="text-right">In system</th><th className="w-32 text-right">Counted</th><th className="text-right">Difference</th><th className="text-right">Normal?</th></tr></thead>
        <tbody>
          {items.map((i) => {
            const row = rows.find((r) => r.item.id === i.id);
            return (
              <tr key={i.id} className="border-t border-slate-100">
                <td className="py-1.5 font-bold text-jaman-navy">{itemLabel(i, warehouses)}</td>
                <td className="text-right">{i.currentStock} {i.unit}</td>
                <td className="text-right"><input aria-label={`Counted ${itemLabel(i, warehouses)}`} className={`${field} !py-1 text-right`} type="number" min="0" step="any" value={counted[i.id] ?? ''} onChange={(e) => setCounted({ ...counted, [i.id]: e.target.value })} /></td>
                <td className={`text-right font-bold ${row ? (row.variance < 0 ? 'text-rose-600' : row.variance > 0 ? 'text-emerald-700' : '') : ''}`}>{row ? `${row.variance > 0 ? '+' : ''}${row.variance} ${i.unit} (${formatINR(row.value)})` : ''}</td>
                <td className={`text-right font-bold ${row ? (row.normal ? 'text-emerald-700' : 'text-amber-700') : ''}`}>{row ? (row.normal ? `Normal (within ±${row.tolerancePercent}%)` : 'Check this') : ''}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {error && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-2.5 text-xs text-rose-800">{error}</div>}
      <div className="flex flex-wrap items-end gap-3">
        <input aria-label="Note" placeholder="Note (optional)" className={`${field} max-w-xs`} value={note} onChange={(e) => setNote(e.target.value)} />
        {needsApproval && <input aria-label="Manager PIN" placeholder="Manager PIN" type="password" inputMode="numeric" className={`${field} max-w-[160px]`} value={pin} onChange={(e) => setPin(e.target.value)} />}
        <span className="text-xs font-bold text-slate-600">Net difference {formatINR(netValue)}</span>
        <button type="button" disabled={entered.length === 0} onClick={submit} className={primary}>Save count</button>
      </div>
      <StockCountHistory />
    </div>
  );
}

function StockCountHistory() {
  const counts = InventoryControl.getStockCounts().slice(0, 5);
  if (counts.length === 0) return null;
  return (
    <div className="pt-3 border-t border-slate-100">
      <h3 className="text-xs font-bold text-jaman-navy mb-2">Recent counts</h3>
      <ul className="text-xs space-y-1">
        {counts.map((c) => (
          <li key={c.id} className="flex justify-between"><span className="font-mono">{c.number} · {day(c.countedAt)} · {c.countedBy}{c.approvedBy ? ` (approved by ${c.approvedBy})` : ''}</span><span className="font-bold">{formatINR(c.totalVarianceValue)}</span></li>
        ))}
      </ul>
    </div>
  );
}

function ReorderAndExpiry({ showToast }: Props) {
  const suggestions = InventoryControl.getReorderSuggestions();
  const expiring = InventoryControl.getExpiringBatches(7);
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <div className={card}>
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <h2 className="text-sm font-bold text-jaman-navy">What to buy</h2>
          {suggestions.some((sg) => !sg.alreadyOrderedAt) && (
            <button type="button" className={primary} onClick={() => {
              const r = InventoryControl.createPurchaseOrdersFromSuggestions({ orderedBy: getCurrentAdminName() });
              showToast(r.orders.length ? `Created ${r.orders.map((o) => o.number).join(', ')}${r.skipped.length ? ` · no supplier yet for ${r.skipped.join(', ')}` : ''}` : r.skipped.length ? `Set a supplier first for ${r.skipped.join(', ')}` : 'Nothing to order');
            }}>Create purchase orders</button>
          )}
        </div>
        {suggestions.length === 0 ? <p className="text-xs text-slate-500">Everything is comfortably stocked.</p> : (
          <table className="w-full text-left text-xs">
            <thead className="text-slate-500 uppercase"><tr><th>Item</th><th className="text-right">In stock</th><th className="text-right">Lasts</th><th className="text-right">Buy about</th><th className="text-right">Ordered?</th></tr></thead>
            <tbody>
              {suggestions.map((s) => (
                <tr key={s.itemId} className="border-t border-slate-100">
                  <td className="py-1.5">
                    <strong className="text-jaman-navy">{s.itemName}</strong>
                    {s.warehouseName && <span className="ml-1.5 px-1.5 py-0.5 bg-violet-50 text-violet-700 border border-violet-200 rounded text-[10px] font-bold">{s.warehouseName}</span>}
                    <span className="block text-slate-500">{s.lastSupplierName ? `Last from ${s.lastSupplierName} at ${formatINR(s.lastUnitCost)}` : ''}</span>
                  </td>
                  <td className="text-right">{s.currentStock} {s.unit}</td>
                  <td className="text-right">{s.daysOfStockLeft === null ? '—' : `${s.daysOfStockLeft} days`}</td>
                  <td className="text-right font-bold">{s.suggestedQuantity} {s.unit}</td>
                  <td className="text-right">
                    {s.alreadyOrderedAt ? (
                      <button
                        type="button"
                        onClick={() => { InventoryRepository.unmarkReorderOrdered(s.itemId); showToast('Unmarked -- showing as not yet ordered'); }}
                        className="px-2 py-1 rounded-lg text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200"
                        title={`Marked ordered ${day(s.alreadyOrderedAt)}`}
                      >
                        Already ordered
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => { InventoryRepository.markReorderOrdered(s.itemId); showToast(`Marked ${s.itemName} as already ordered`); }}
                        className="px-2 py-1 rounded-lg text-[10px] font-bold bg-slate-100 text-slate-600 border border-slate-200 hover:bg-slate-200"
                      >
                        Mark ordered
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div className={card}>
        <h2 className="text-sm font-bold text-jaman-navy mb-3">Expiring within a week</h2>
        {expiring.length === 0 ? <p className="text-xs text-slate-500">Nothing is about to expire.</p> : (
          <ul className="divide-y divide-slate-100 text-xs">
            {expiring.map((b) => (
              <li key={b.batchId} className="flex justify-between py-1.5">
                <span><strong className="text-jaman-navy">{b.itemName}</strong> · {b.quantityRemaining} {b.unit}</span>
                <span className={b.expired ? 'font-bold text-rose-600' : 'font-bold text-amber-700'}>{b.expired ? `Expired ${day(b.expiryDate)}` : `${b.daysLeft} day${b.daysLeft === 1 ? '' : 's'} left`}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function CostingAndReports() {
  const [days, setDays] = useState(30);
  const from = useMemo(() => new Date(Date.now() - days * 86_400_000), [days]);
  const to = new Date();
  const dishes = InventoryControl.getDishCosts();
  const valuation = InventoryControl.getStockValuation();
  const wastage = InventoryControl.getWastageReport(from, to);
  const consumption = InventoryControl.getConsumptionReport(from, to).sort((a, b) => b.valueConsumed - a.valueConsumed).slice(0, 10);
  const avt = InventoryControl.getActualVsTheoretical(from, to);
  const avtLoss = avt.filter((r) => r.counted && r.status === 'OVER' && r.varianceValue < 0).reduce((sum, r) => sum + r.varianceValue, 0);
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 text-xs font-bold text-slate-600">
        <TrendingDown className="w-4 h-4" /> Period
        <select aria-label="Period" className={`${field} !w-auto`} value={days} onChange={(e) => setDays(Number(e.target.value))}>
          <option value={7}>Last 7 days</option><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option>
        </select>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className={card}>
          <h2 className="text-sm font-bold text-jaman-navy mb-1">Stock value</h2>
          <p className="text-2xl font-bold text-jaman-navy">{formatINR(valuation.total)}</p>
          <ul className="mt-2 text-xs divide-y divide-slate-100">
            {valuation.byCategory.map((c) => <li key={c.category} className="flex justify-between py-1"><span>{c.category}</span><strong>{formatINR(c.value)}</strong></li>)}
          </ul>
          {valuation.byWarehouse.length > 0 && (
            <>
              <h3 className="text-[11px] font-bold text-slate-500 uppercase mt-3 mb-1">By stock location</h3>
              <ul className="text-xs divide-y divide-slate-100">
                {valuation.byWarehouse.map((w) => <li key={w.warehouseName} className="flex justify-between py-1"><span>{w.warehouseName}</span><strong>{formatINR(w.value)}</strong></li>)}
              </ul>
            </>
          )}
          {valuation.negativeItems.length > 0 && <p className="mt-2 text-xs text-rose-700">Below zero: {valuation.negativeItems.map((n) => `${n.itemName}${n.warehouseName ? ` (${n.warehouseName})` : ''} (${n.currentStock} ${n.unit})`).join(', ')}. Count these shelves.</p>}
        </div>
        <div className={card}>
          <h2 className="text-sm font-bold text-jaman-navy mb-1">Wastage</h2>
          <p className="text-2xl font-bold text-rose-700">{formatINR(wastage.totalCost)}</p>
          <ul className="mt-2 text-xs divide-y divide-slate-100">
            {wastage.byReason.length === 0 && <li className="py-1 text-slate-500">No wastage recorded in this period.</li>}
            {wastage.byReason.map((r) => <li key={r.reason} className="flex justify-between py-1"><span>{WASTE_LABEL[r.reason] ?? r.reason}</span><strong>{formatINR(r.cost)}</strong></li>)}
          </ul>
          {wastage.byWarehouse.length > 0 && (
            <>
              <h3 className="text-[11px] font-bold text-slate-500 uppercase mt-3 mb-1">By stock location</h3>
              <ul className="text-xs divide-y divide-slate-100">
                {wastage.byWarehouse.map((w) => <li key={w.warehouseName} className="flex justify-between py-1"><span>{w.warehouseName}</span><strong>{formatINR(w.cost)}</strong></li>)}
              </ul>
            </>
          )}
        </div>
      </div>
      <div className={card} data-testid="avt-report">
        <div className="flex items-center justify-between mb-1">
          <h2 className="text-sm font-bold text-jaman-navy">Actual vs theoretical usage</h2>
          {avtLoss < 0 && <span className="text-xs font-bold text-rose-700">{formatINR(-avtLoss)} unexplained on counted items</span>}
        </div>
        <p className="text-xs text-slate-500 mb-3">Theoretical = what recipes and logged waste say was used. Actual = what the shelf count says. A gap means unrecorded waste, over-portioning, theft or a wrong recipe. Small gaps inside each ingredient's give or take (set on the recipe, or the default in Settings) are normal portion differences and show as "Within". Only items counted in this period have a real actual figure.</p>
        {avt.length === 0 ? <p className="text-xs text-slate-500">No stock moved in this period.</p> : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-slate-500 uppercase"><tr><th>Item</th><th className="text-right">Opening</th><th className="text-right">Bought</th><th className="text-right">Theoretical use</th><th className="text-right">Actual use</th><th className="text-right">Variance</th><th className="text-right">Value</th><th className="text-right">Normal?</th></tr></thead>
              <tbody>
                {avt.slice(0, 25).map((r) => (
                  <tr key={r.itemId} className="border-t border-slate-100">
                    <td className="py-1.5 font-bold text-jaman-navy">{r.itemName}{!r.counted && <span className="ml-2 text-[11px] font-bold text-slate-400">not counted</span>}</td>
                    <td className="text-right">{r.opening} {r.unit}</td><td className="text-right">{r.purchased}</td><td className="text-right">{r.theoreticalUse}</td>
                    <td className="text-right">{r.counted ? r.actualUse : '—'}</td>
                    <td className={`text-right font-bold ${r.counted && r.status === 'OVER' && r.variance < 0 ? 'text-rose-600' : ''}`}>{r.counted ? `${r.variance > 0 ? '+' : ''}${r.variance}` : '—'}</td>
                    <td className="text-right">{r.counted ? formatINR(r.varianceValue) : '—'}</td>
                    <td className={`text-right font-bold ${r.counted ? (r.status === 'WITHIN' ? 'text-emerald-700' : 'text-rose-600') : ''}`} title={r.counted ? `Allowed give or take: ±${r.allowedVariance} ${r.unit}` : undefined}>
                      {r.counted ? (r.status === 'WITHIN' ? `Within ±${r.tolerancePercent}%` : `Over by ${r.overBy} ${r.unit}`) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <div className={card}>
        <h2 className="text-sm font-bold text-jaman-navy mb-3">Dish cost and margin</h2>
        {dishes.length === 0 ? <p className="text-xs text-slate-500">Add recipes to see what each dish costs to make.</p> : (
          <table className="w-full text-left text-xs">
            <thead className="text-slate-500 uppercase"><tr><th>Dish</th><th className="text-right">Price</th><th className="text-right">Cost</th><th className="text-right">Food cost</th><th className="text-right">Margin</th></tr></thead>
            <tbody>
              {dishes.sort((a, b) => (b.foodCostPercent ?? 0) - (a.foodCostPercent ?? 0)).map((d) => (
                <tr key={d.menuItemId} className="border-t border-slate-100">
                  <td className="py-1.5 font-bold text-jaman-navy">{d.name}{d.incomplete && <span className="ml-2 text-[11px] font-bold text-amber-700">an ingredient could not be costed</span>}</td>
                  <td className="text-right">{formatINR(d.price)}</td><td className="text-right">{formatINR(d.cost)}</td>
                  <td className={`text-right font-bold ${d.foodCostPercent !== null && d.foodCostPercent > 35 ? 'text-rose-600' : ''}`}>{d.foodCostPercent === null ? '—' : `${d.foodCostPercent}%`}</td>
                  <td className="text-right">{formatINR(d.marginAmount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div className={card}>
        <h2 className="text-sm font-bold text-jaman-navy mb-3">What was used (top 10 by value)</h2>
        {consumption.length === 0 ? <p className="text-xs text-slate-500">No stock used in this period.</p> : (
          <table className="w-full text-left text-xs">
            <thead className="text-slate-500 uppercase"><tr><th>Item</th><th className="text-right">Sold</th><th className="text-right">Wasted</th><th className="text-right">Count adj.</th><th className="text-right">Value used</th></tr></thead>
            <tbody>
              {consumption.map((c) => (
                <tr key={c.itemId} className="border-t border-slate-100">
                  <td className="py-1.5 font-bold text-jaman-navy">
                    {c.itemName}
                    {c.warehouseName && <span className="ml-1.5 px-1.5 py-0.5 bg-violet-50 text-violet-700 border border-violet-200 rounded text-[10px] font-bold">{c.warehouseName}</span>}
                  </td>
                  <td className="text-right">{c.sold} {c.unit}</td><td className="text-right">{c.wasted} {c.unit}</td><td className="text-right">{c.adjusted} {c.unit}</td><td className="text-right font-bold">{formatINR(c.valueConsumed)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

/** Named stock locations (Main Kitchen, Bar, Bakery...) and transfers between item rows -- one
 *  extra, optional scoping level under the outlet, built on the existing stock-item ledger rather
 *  than a second per-(item, location) balance model. */
function StockLocations({ showToast }: Props) {
  const warehouses = InventoryRepository.getWarehouses({ includeInactive: true });
  const items = InventoryRepository.getAllItems();
  const [newName, setNewName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [transfer, setTransfer] = useState({ fromItemId: '', toItemId: '', quantity: '', reason: '' });
  const [transferError, setTransferError] = useState<string | null>(null);

  function addWarehouse(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      InventoryRepository.createWarehouse(newName);
      setNewName('');
      showToast('Stock location added');
    } catch (err) {
      setError(errorText(err));
    }
  }

  function submitTransfer(e: React.FormEvent) {
    e.preventDefault();
    setTransferError(null);
    try {
      InventoryControl.transferStock({
        fromItemId: transfer.fromItemId,
        toItemId: transfer.toItemId,
        quantity: Number(transfer.quantity),
        reason: transfer.reason.trim() || undefined,
        performedBy: getCurrentAdminName()
      });
      showToast('Stock transferred');
      setTransfer({ fromItemId: '', toItemId: '', quantity: '', reason: '' });
    } catch (err) {
      setTransferError(errorText(err));
    }
  }

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <div className={`${card} space-y-3`}>
        <h2 className="text-sm font-bold text-jaman-navy">Stock locations</h2>
        <p className="text-xs text-slate-500">Optional named places stock is kept (Main Kitchen, Bar, Bakery). Assign a location to a stock item from its edit screen.</p>
        <form onSubmit={addWarehouse} className="flex gap-2" noValidate>
          <input aria-label="Location name" placeholder="e.g. Bar" className={field} value={newName} onChange={(e) => setNewName(e.target.value)} />
          <button type="submit" className={primary}>Add</button>
        </form>
        {error && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-2.5 text-xs text-rose-800">{error}</div>}
        <ul className="divide-y divide-slate-100">
          {warehouses.length === 0 && <li className="py-2 text-xs text-slate-500">No locations yet — every item uses the restaurant's single default location.</li>}
          {warehouses.map((w) => (
            <li key={w.id} className="flex items-center justify-between gap-2 py-2 text-xs">
              <span className={w.isActive ? 'font-bold text-jaman-navy' : 'text-slate-500 line-through'}>{w.name}</span>
              <button type="button" className="font-bold text-jaman-navy underline" onClick={() => InventoryRepository.updateWarehouse(w.id, { isActive: !w.isActive })}>
                {w.isActive ? 'Deactivate' : 'Reactivate'}
              </button>
            </li>
          ))}
        </ul>
      </div>
      <div className={`${card} space-y-3`}>
        <h2 className="text-sm font-bold text-jaman-navy flex items-center gap-1.5"><ArrowRightLeft className="w-4 h-4" /> Transfer stock</h2>
        <p className="text-xs text-slate-500">Moves quantity (and its cost) from one stock item to another — typically the same ingredient kept separately at two locations.</p>
        {items.length < 2 ? <p className="text-xs text-slate-500">Add at least two stock items first.</p> : (
          <form onSubmit={submitTransfer} className="space-y-2" noValidate>
            <label className="text-[11px] font-bold text-slate-600">From
              <select className={`${field} mt-1`} value={transfer.fromItemId} onChange={(e) => setTransfer((t) => ({ ...t, fromItemId: e.target.value }))}>
                <option value="">Choose…</option>
                {items.map((i) => <option key={i.id} value={i.id}>{i.name} ({i.currentStock} {i.unit})</option>)}
              </select>
            </label>
            <label className="text-[11px] font-bold text-slate-600">To
              <select className={`${field} mt-1`} value={transfer.toItemId} onChange={(e) => setTransfer((t) => ({ ...t, toItemId: e.target.value }))}>
                <option value="">Choose…</option>
                {items.map((i) => <option key={i.id} value={i.id}>{i.name} ({i.currentStock} {i.unit})</option>)}
              </select>
            </label>
            <label className="text-[11px] font-bold text-slate-600">Quantity
              <input className={`${field} mt-1`} type="number" min="0" step="any" value={transfer.quantity} onChange={(e) => setTransfer((t) => ({ ...t, quantity: e.target.value }))} />
            </label>
            <label className="text-[11px] font-bold text-slate-600">Reason (optional)
              <input className={`${field} mt-1`} value={transfer.reason} onChange={(e) => setTransfer((t) => ({ ...t, reason: e.target.value }))} />
            </label>
            {transferError && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-2.5 text-xs text-rose-800">{transferError}</div>}
            <button type="submit" className={primary}>Transfer</button>
          </form>
        )}
      </div>
    </div>
  );
}

/** Owner-editable categories/units and the stock-count approval limit (InventorySettings) --
 *  replaces what used to be a hardcoded dropdown baked into the Add-Ingredient form. */
function InventorySettingsPanel({ showToast }: Props) {
  const [settings, setSettings] = useState(() => InventoryRepository.getSettings());
  const refresh = () => setSettings(InventoryRepository.getSettings());
  const [newCategory, setNewCategory] = useState('');
  const [limitDraft, setLimitDraft] = useState(String(settings.stockAdjustmentApprovalLimit ?? DEFAULT_ADJUSTMENT_APPROVAL_LIMIT));
  const [toleranceDraft, setToleranceDraft] = useState(String(settings.defaultTolerancePercent ?? DEFAULT_TOLERANCE_PERCENT));
  const [toleranceError, setToleranceError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  function addCategory(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      InventoryRepository.addCategory(newCategory);
      refresh();
      setNewCategory('');
    } catch (err) {
      setError(errorText(err));
    }
  }

  function saveLimit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      InventoryRepository.updateSettings({ stockAdjustmentApprovalLimit: Number(limitDraft) });
      refresh();
      showToast('Approval limit saved');
    } catch (err) {
      setError(errorText(err));
    }
  }

  function saveTolerance(e: React.FormEvent) {
    e.preventDefault();
    setToleranceError(null);
    try {
      InventoryRepository.updateSettings({ defaultTolerancePercent: toleranceDraft.trim() === '' ? NaN : Number(toleranceDraft) });
      refresh();
      showToast('Give or take saved');
    } catch (err) {
      setToleranceError(errorText(err));
    }
  }

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <div className={`${card} space-y-2 lg:col-span-2`}>
        <h2 className="text-sm font-bold text-jaman-navy">Costing rules</h2>
        <label className="flex items-start gap-2 text-xs">
          <input type="checkbox" aria-label="GST on purchases is claimed back" checked={settings.purchaseTaxRecoverable === true}
            onChange={(e) => { InventoryRepository.updateSettings({ purchaseTaxRecoverable: e.target.checked }); refresh(); showToast('Saved'); }} />
          <span><strong>We claim back GST paid on purchases (input tax credit).</strong> Leave this off if your restaurant charges 5% GST without input credit, which is most standalone restaurants: the GST you pay suppliers is then counted as part of what each ingredient costs.</span>
        </label>
        <label className="flex items-start gap-2 text-xs">
          <input type="checkbox" aria-label="Cancelled cooked food is waste" checked={settings.cancelledAfterPrepIsWaste === true}
            onChange={(e) => { InventoryRepository.updateSettings({ cancelledAfterPrepIsWaste: e.target.checked }); refresh(); showToast('Saved'); }} />
          <span><strong>Count a cancelled dish as waste once the kitchen has started it.</strong> Off: every cancelled or refunded dish puts its ingredients back. On: only dishes the kitchen had not started go back; the rest show in the wastage report.</span>
        </label>
      </div>
      <div className={`${card} space-y-3`}>
        <h2 className="text-sm font-bold text-jaman-navy">Stock count approval limit</h2>
        <p className="text-xs text-slate-500">A stock count (or other adjustment) worth more than this, in rupees, needs a manager's approval.</p>
        <form onSubmit={saveLimit} className="flex items-center gap-2" noValidate>
          <span className="text-sm font-bold text-jaman-navy">₹</span>
          <input className={`${field} max-w-[140px]`} type="number" min="0" step="1" value={limitDraft} onChange={(e) => setLimitDraft(e.target.value)} />
          <button type="submit" className={primary}>Save</button>
        </form>
        {error && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-2.5 text-xs text-rose-800">{error}</div>}
      </div>
      <div className={`${card} space-y-3`}>
        <h2 className="text-sm font-bold text-jaman-navy">Give or take on portions</h2>
        <p className="text-xs text-slate-500">Portions vary a little (e.g. dough 300 g ± 5%). Small differences within this are normal and won't be flagged in stock counts or the usage report. Stock is still taken off at the exact recipe amount. A recipe line can set its own value.</p>
        <form onSubmit={saveTolerance} className="flex items-center gap-2" noValidate>
          <span className="text-sm font-bold text-jaman-navy">±</span>
          <input aria-label="Default give or take percent" className={`${field} max-w-[100px]`} type="number" min="0" max="50" step="any" value={toleranceDraft} onChange={(e) => setToleranceDraft(e.target.value)} />
          <span className="text-sm font-bold text-jaman-navy">%</span>
          <button type="submit" className={primary}>Save</button>
        </form>
        {toleranceError && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-2.5 text-xs text-rose-800">{toleranceError}</div>}
      </div>
      <div className={`${card} space-y-3`}>
        <h2 className="text-sm font-bold text-jaman-navy">Ingredient categories</h2>
        <p className="text-xs text-slate-500">Shown in the Add-Ingredient form's category picker. A new category can also be added inline from there.</p>
        <form onSubmit={addCategory} className="flex gap-2" noValidate>
          <input aria-label="New category" placeholder="e.g. Condiments" className={field} value={newCategory} onChange={(e) => setNewCategory(e.target.value)} />
          <button type="submit" className={primary}>Add</button>
        </form>
        <ul className="flex flex-wrap gap-1.5">
          {settings.categories.map((c) => (
            <li key={c} className="px-2.5 py-1 bg-jaman-cream border border-jaman-border rounded-lg text-xs font-bold text-jaman-navy">{c}</li>
          ))}
        </ul>
        {settings.units.length > 0 && (
          <>
            <h3 className="text-xs font-bold text-jaman-navy pt-2">Custom units</h3>
            <ul className="flex flex-wrap gap-1.5">
              {settings.units.map((u) => (
                <li key={u.name} className="px-2.5 py-1 bg-jaman-cream border border-jaman-border rounded-lg text-xs font-bold text-jaman-navy">
                  {u.name}{u.baseUnit ? ` (= ${u.factor} × ${u.baseUnit})` : ''}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}
