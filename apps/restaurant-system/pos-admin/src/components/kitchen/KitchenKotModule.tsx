import React, { useState, useMemo } from 'react';
import { KitchenStationsPanel } from './KitchenStationsPanel';
import { KOTRecord, KOTStatus } from '@jamanvaar/types';
import { db, KOTRepository, AuditRepository, BusinessDayRepository, KitchenStationRepository } from '@jamanvaar/database';
import { lanMeshSync } from '@jamanvaar/sync';
import { formatTime } from '@jamanvaar/utils';
import { printThermalKotTicket, EmptyState } from '@jamanvaar/ui';
import { Flame, ChefHat, Printer, CheckCircle2, Search, CheckCheck, Utensils, Coffee, IceCream, Timer, History, Radio } from 'lucide-react';

interface KitchenKotModuleProps {
  showToast: (msg: string) => void;
  onKotUpdated: () => void;
}

export const KitchenKotModule: React.FC<KitchenKotModuleProps> = ({
  showToast,
  onKotUpdated
}) => {
  // Owner audit (Kitchen tickets, page 10): "Keep one Kitchen link with Live queue and
  // Ticket history tabs." The sidebar already points LIVE_KDS and KITCHEN_KOT at this one
  // module (see navSections.ts) -- this adds the tab split itself, inside that one module.
  const [view, setView] = useState<'LIVE' | 'HISTORY'>('LIVE');
  const [stationFilter, setStationFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ACTIVE');
  const [searchQuery, setSearchQuery] = useState('');
  const [historySearch, setHistorySearch] = useState('');
  const [selectedKotForPrint, setSelectedKotForPrint] = useState<KOTRecord | null>(null);

  // All KOTs from database
  const kots: KOTRecord[] = db.kots || [];

  // History tab: finished tickets only (served or cancelled) -- the live queue above is for
  // what's still cooking. Sorted newest-finished-first so the most recent ticket is on top.
  const historyKots = useMemo(() => {
    return kots
      .filter((k) => k.status === 'SERVED' || k.status === 'CANCELLED')
      .filter((kot) => {
        if (!historySearch.trim()) return true;
        const q = historySearch.toLowerCase();
        const matchKotNum = kot.kotNumber.toLowerCase().includes(q);
        const matchTable = kot.tableNumber?.toLowerCase().includes(q);
        const matchToken = kot.tokenNumber.toLowerCase().includes(q);
        const matchItem = kot.items.some((it) => it.name.toLowerCase().includes(q));
        return matchKotNum || !!matchTable || matchToken || matchItem;
      })
      .sort((a, b) => Date.parse(b.servedAt || b.readyAt || b.createdAt) - Date.parse(a.servedAt || a.readyAt || a.createdAt));
  }, [kots, historySearch]);

  // Filtered KOTs
  const filteredKots = useMemo(() => {
    return kots.filter((kot) => {
      // Station filter
      if (stationFilter !== 'ALL' && !KitchenStationRepository.matches(kot.stationId || kot.station,stationFilter)) {
        return false;
      }

      // Status filter
      if (statusFilter === 'ACTIVE') {
        if (kot.status !== 'PREPARING' && (kot.status as any) !== 'NEW') return false;
      } else if (statusFilter === 'READY') {
        if (kot.status !== 'READY') return false;
      } else if (statusFilter === 'SERVED') {
        if (kot.status !== 'SERVED') return false;
      }

      // Search Query
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchKotNum = kot.kotNumber.toLowerCase().includes(q);
        const matchTable = kot.tableNumber?.toLowerCase().includes(q);
        const matchToken = kot.tokenNumber.toLowerCase().includes(q);
        const matchItem = kot.items.some((it) => it.name.toLowerCase().includes(q));
        if (!matchKotNum && !matchTable && !matchToken && !matchItem) {
          return false;
        }
      }

      return true;
    });
  }, [kots, stationFilter, statusFilter, searchQuery]);

  // Statistics
  const stats = useMemo(() => {
    const today = BusinessDayRepository.getCanonicalBusinessDate().dateKey;
    const stationKots = kots.filter(k => stationFilter === 'ALL' || KitchenStationRepository.matches(k.stationId || k.station, stationFilter));
    const active = stationKots.filter((k) => k.status === 'PREPARING' || (k.status as any) === 'NEW').length;
    const ready = stationKots.filter((k) => k.status === 'READY').length;
    const served = stationKots.filter(k => k.status === 'SERVED' && BusinessDayRepository.getCanonicalBusinessDate(new Date(k.servedAt || k.createdAt)).dateKey === today).length;
    const totalItems = stationKots
      .filter((k) => k.status === 'PREPARING')
      .reduce((acc, k) => acc + k.items.reduce((s, it) => s + it.quantity, 0), 0);

    const durations = kots.filter(k => (stationFilter === 'ALL' || KitchenStationRepository.matches(k.stationId || k.station, stationFilter)) && k.readyAt && ['READY', 'SERVED'].includes(k.status) && BusinessDayRepository.getCanonicalBusinessDate(new Date(k.readyAt!)).dateKey === today)
      .map(k => (Date.parse(k.readyAt!) - Date.parse(k.createdAt)) / 60000).filter(n => Number.isFinite(n) && n >= 0);
    const cookMinutes = durations.length ? Math.round(durations.reduce((sum, n) => sum + n, 0) / durations.length) : null;
    return { active, ready, served, totalItems, cookMinutes, samples: durations.length };
  }, [kots, stationFilter]);

  const handleUpdateStatus = (kotId: string, newStatus: KOTStatus) => {
    const updated = KOTRepository.updateKOTStatus(kotId, newStatus);
    if (updated) {
      AuditRepository.log({
        action: 'KOT_STATUS_UPDATED',
        category: 'ORDER',
        details: `KOT ${updated.kotNumber} marked ${newStatus}`,
        username: 'Kitchen Display'
      });
      // Broadcast so POS's own Kitchen Orders view and KDS reflect this
      // change instead of silently disagreeing about the same ticket.
      lanMeshSync.broadcast('KOT_STATUS_CHANGED', { kotId: updated.id, status: newStatus });
      onKotUpdated();
      showToast(`KOT ${updated.kotNumber} marked as ${newStatus}`);
    }
  };

  // Helper for elapsed minutes
  const getElapsedMinutes = (isoString: string) => {
    const diffMs = Date.now() - new Date(isoString).getTime();
    return Math.max(0, Math.floor(diffMs / 60000));
  };

  // A ticket open for hours read as a large raw minute count (e.g. "187m"); show hours+minutes past 60.
  const formatElapsed = (minutes: number) =>
    minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;

  return (
    <div className="space-y-6 select-none">
      {/* Header & Quick Action Row */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl sm:text-3xl font-bold text-jaman-navy tracking-tight">
              Kitchen Display & KOT Station Queue
            </h1>
            <span className="bg-orange-100 text-brand font-bold text-xs px-2.5 py-0.5 rounded-full border border-orange-200">
              LIVE KOT RADAR
            </span>
          </div>
          <p className="text-xs sm:text-sm text-[#4A5568] mt-0.5">
            Real-time kitchen station routing, cook timers, ticket status progression, and KOT reprints.
          </p>
        </div>

      </div>

      {/* Live queue / Ticket history tabs */}
      <div className="flex items-center gap-1.5 bg-jaman-cream border border-jaman-border rounded-xl p-1 w-fit">
        <button
          onClick={() => setView('LIVE')}
          className={`min-h-9 px-3.5 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all ${
            view === 'LIVE' ? 'bg-white text-jaman-navy shadow-2xs' : 'text-slate-500 hover:text-jaman-navy'
          }`}
        >
          <Radio className="w-3.5 h-3.5" />
          <span>Live queue</span>
        </button>
        <button
          onClick={() => setView('HISTORY')}
          className={`min-h-9 px-3.5 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all ${
            view === 'HISTORY' ? 'bg-white text-jaman-navy shadow-2xs' : 'text-slate-500 hover:text-jaman-navy'
          }`}
        >
          <History className="w-3.5 h-3.5" />
          <span>Ticket history</span>
        </button>
      </div>

      {view === 'HISTORY' ? (
        <div className="space-y-3">
          <div className="relative max-w-sm">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={historySearch}
              onChange={(e) => setHistorySearch(e.target.value)}
              placeholder="Search served/cancelled tickets by KOT, table, dish..."
              aria-label="Search ticket history"
              className="w-full min-h-9 bg-white border border-jaman-border rounded-xl pl-8 pr-3 py-1.5 text-xs font-bold text-jaman-navy focus:outline-none focus:border-brand"
            />
          </div>

          {historyKots.length === 0 ? (
            <div className="max-w-lg mx-auto my-6">
              <EmptyState
                icon={<History className="w-8 h-8" />}
                title="No Finished Tickets Yet"
                description="Served and cancelled KOT tickets will appear here with their print and cancellation details."
              />
            </div>
          ) : (
            <div className="bg-white rounded-2xl border border-jaman-border shadow-xs overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left text-[11px] font-bold text-slate-500 uppercase tracking-wider border-b border-slate-100">
                    <th className="px-3 py-2.5">Ticket</th>
                    <th className="px-3 py-2.5">Status</th>
                    <th className="px-3 py-2.5">Printed</th>
                    <th className="px-3 py-2.5">Created</th>
                    <th className="px-3 py-2.5">Finished</th>
                    <th className="px-3 py-2.5">Cancellation reason</th>
                  </tr>
                </thead>
                <tbody>
                  {historyKots.map((kot) => {
                    const cancelledItems = kot.items.filter((it) => it.cancelReason);
                    return (
                      <tr key={kot.id} className="border-b border-slate-50 last:border-0 hover:bg-jaman-cream/40">
                        <td className="px-3 py-2.5">
                          <div className="font-mono font-bold text-jaman-navy">{kot.kotNumber}</div>
                          <div className="text-[11px] text-slate-500">
                            {kot.tableNumber ? `Table ${kot.tableNumber}` : `Token #${kot.tokenNumber}`} · Order {kot.orderNumber}
                          </div>
                        </td>
                        <td className="px-3 py-2.5">
                          <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded uppercase ${
                            kot.status === 'CANCELLED' ? 'bg-rose-50 text-rose-700' : 'bg-emerald-50 text-emerald-700'
                          }`}>
                            {kot.status}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-slate-700 font-bold">{kot.printed ? 'Yes' : 'No'}</td>
                        <td className="px-3 py-2.5 text-slate-500">{formatTime(kot.createdAt)}</td>
                        <td className="px-3 py-2.5 text-slate-500">
                          {kot.servedAt ? formatTime(kot.servedAt) : kot.readyAt ? formatTime(kot.readyAt) : '--'}
                        </td>
                        <td className="px-3 py-2.5 text-slate-500">
                          {cancelledItems.length
                            ? cancelledItems.map((it) => `${it.name}: ${it.cancelReason}`).join('; ')
                            : '--'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : (
      <>
      {/* 4 Summary KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-4">
        <div className="bg-white p-4 rounded-2xl border border-jaman-border shadow-xs space-y-1">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider" title="One ticket per kitchen station for each round sent">Cooking Now</span>
            <span className="w-2.5 h-2.5 rounded-full bg-brand"></span>
          </div>
          <div className="text-2xl font-bold text-brand font-mono">
            {stats.active} {stats.active === 1 ? 'Ticket' : 'Tickets'}
          </div>
          <span className="text-[11px] text-slate-500 font-bold block">
            {stats.totalItems} dishes being prepared
          </span>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-jaman-border space-y-1">
          <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block">Ready For Pickup</span>
          <div className="text-2xl font-bold text-jaman-navy tabular-nums">
            {stats.ready} {stats.ready === 1 ? 'Ticket' : 'Tickets'}
          </div>
          <span className="text-[11px] text-slate-500 font-bold block">
            Awaiting Captain delivery
          </span>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-jaman-border shadow-xs space-y-1">
          <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block">Served Today</span>
          <div className="text-2xl font-bold text-jaman-navy font-mono">
            {stats.served} {stats.served === 1 ? 'Ticket' : 'Tickets'}
          </div>
          <span className="text-[11px] text-slate-500 font-bold block">
            Completed kitchen tickets
          </span>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-jaman-border shadow-xs space-y-1">
          <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block">Avg Cook Time</span>
          <div className="text-2xl font-bold text-blue-700 font-mono">
            {stats.cookMinutes === null ? '--' : `${stats.cookMinutes} min`}
          </div>
          <span className="text-[11px] text-blue-600 font-bold block">
            {stats.samples ? `Based on ${stats.samples} tickets ready today` : 'No completed tickets today'}
          </span>
        </div>
      </div>

      {/* Filter Toolbar */}
      <div className="bg-white p-3 rounded-2xl border border-jaman-border shadow-2xs space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          
          {/* Station Filters */}
          <div className="flex items-center gap-1.5 overflow-x-auto">
            {[
              { id: 'ALL', label: 'All Kitchen Stations', icon: ChefHat },
              ...Array.from(new Set([...KitchenStationRepository.list().map(row => row.name), ...db.menuItems.map(item => item.kitchenStation), ...kots.map(ticket => ticket.station)].filter(Boolean).map(name => KitchenStationRepository.resolve(name!)?.name || name!))).sort().map(name => ({id:KitchenStationRepository.resolve(name)?.id || name,label:name,icon:ChefHat}))
            ].map((st) => (
              <button
                key={st.id}
                onClick={() => setStationFilter(st.id)}
                className={`min-h-11 px-3 py-1.5 rounded-xl text-xs font-bold transition-all whitespace-nowrap flex items-center gap-1.5 ${
                  stationFilter === st.id
                    ? 'bg-brand/[0.09] text-brand ring-1 ring-inset ring-brand/40 font-semibold'
                    : 'text-slate-600 hover:bg-[#F8F6F0]'
                }`}
              >
                <span>{st.label}</span>
              </button>
            ))}
          </div>

          {/* Search Box */}
          <div className="relative min-w-0 w-full sm:w-auto sm:min-w-[240px]">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search KOT, table, dish..."
              aria-label="Search kitchen tickets"
              className="w-full min-h-9 bg-jaman-cream border border-jaman-border rounded-xl pl-8 pr-3 py-1.5 text-xs font-bold text-jaman-navy focus:outline-none focus:border-brand"
            />
          </div>
        </div>

        {/* Status Filter Sub-Bar */}
        <div className="flex items-center gap-2 pt-2 border-t border-slate-100 text-xs">
          <span className="text-slate-500 font-bold uppercase text-[11px]">Filter Status:</span>
          {[
            { id: 'ACTIVE', label: `Cooking (${stats.active})` },
            { id: 'READY', label: `Ready for Table (${stats.ready})` },
            { id: 'SERVED', label: `Served (${stats.served})` },
            { id: 'ALL', label: `All Tickets (${kots.length})` }
          ].map((st) => (
            <button
              key={st.id}
              onClick={() => setStatusFilter(st.id)}
              className={`min-h-9 px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                statusFilter === st.id
                  ? 'bg-brand text-white shadow-2xs'
                  : 'bg-jaman-cream text-slate-700 hover:bg-slate-200'
              }`}
            >
              {st.label}
            </button>
          ))}
        </div>
      </div>

      {/* KOT Cards Grid */}
      {filteredKots.length === 0 ? (
        <div className="max-w-lg mx-auto my-6">
          <EmptyState
            icon={<ChefHat className="w-8 h-8" />}
            title="Your Kitchen is Clear"
            description="No active KOT tickets are waiting right now for the selected station or status."
          />
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredKots.map((kot) => {
            const elapsed = getElapsedMinutes(kot.createdAt);
            const isLate = elapsed > 20;
            const isWarning = elapsed > 10 && !isLate;

            return (
              <div
                key={kot.id}
                className={`bg-white rounded-2xl border-2 p-5 shadow-xs flex flex-col justify-between space-y-4 transition-all ${
                  kot.status === 'READY'
                    ? 'border-emerald-400 bg-emerald-50/10'
                    : kot.status === 'SERVED'
                    ? 'border-slate-200 opacity-70'
                    : isLate
                    ? 'border-rose-400 ring-2 ring-rose-200'
                    : isWarning
                    ? 'border-amber-400'
                    : 'border-jaman-border hover:border-slate-300'
                }`}
              >
                {/* KOT Card Top Header */}
                <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                  <div className="flex items-center gap-2.5">
                    <div className={`w-9 h-9 rounded-2xl flex items-center justify-center font-bold text-xs font-mono ${
                      kot.tableNumber ? 'bg-jaman-navy text-white' : 'bg-purple-700 text-white'
                    }`}>
                      {kot.tableNumber ? `T-${kot.tableNumber}` : `#${kot.tokenNumber}`}
                    </div>
                    <div>
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono font-bold text-sm text-jaman-navy">{kot.kotNumber}</span>
                        <span className="text-[11px] font-bold text-slate-500">#{kot.tokenNumber}</span>
                      </div>
                      <span className="text-[11px] font-bold text-brand block uppercase">
                        {kot.station || 'Main Kitchen'}
                      </span>
                      <span className="text-[11px] text-slate-500 block">{kot.tableNumber ? 'Dine-in' : 'No table'} · Order {kot.orderNumber}</span>
                    </div>
                    {kot.orderType === 'KIOSK' && (
                      <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-sky-100 text-sky-700 uppercase">Kiosk</span>
                    )}
                  </div>

                  {/* Cook Timer */}
                  <div className="text-right">
                    <div className={`flex items-center gap-1 font-mono font-bold text-xs px-2 py-0.5 rounded-lg ${
                      kot.status === 'READY'
                        ? 'bg-emerald-100 text-emerald-900'
                        : isLate
                        ? 'bg-rose-100 text-rose-800 animate-pulse'
                        : isWarning
                        ? 'bg-amber-100 text-amber-900'
                        : 'bg-slate-100 text-slate-700'
                    }`}>
                      <Timer className="w-3 h-3" />
                      <span>{formatElapsed(elapsed)}</span>
                    </div>
                    <span className="text-[10px] text-slate-500 font-mono block mt-0.5">
                      {formatTime(kot.createdAt)}
                    </span>
                  </div>
                </div>

                {/* Order-level Chef Note (distinct from per-item specialInstructions) */}
                {kot.orderNotes && (
                  <div className="text-[11px] font-bold text-rose-700 bg-rose-50 px-2 py-1 rounded-md">
                    Note: {kot.orderNotes}
                  </div>
                )}

                {/* Items List */}
                <div className="space-y-2 text-xs divide-y divide-slate-100">
                  {kot.items.map((it, idx) => (
                    <div key={idx} className="pt-1.5 space-y-1">
                      <div className="flex items-center justify-between font-bold text-sm text-jaman-navy">
                        <div className="flex items-center gap-2">
                          <span className="w-6 h-6 rounded-lg bg-jaman-cream border border-jaman-border flex items-center justify-center font-mono text-xs text-brand">
                            {it.quantity}x
                          </span>
                          <span>{it.name}</span>
                        </div>
                      </div>

                      {/* Special Instructions & Modifiers */}
                      {it.specialInstructions && (
                        <div className="text-[11px] font-bold text-rose-700 bg-rose-50 px-2 py-0.5 rounded-md inline-block">
                          Note: {it.specialInstructions}
                        </div>
                      )}
                      {it.modifiers && it.modifiers.length > 0 && (
                        <div className="text-[11px] text-slate-500 font-medium pl-8">
                          + {it.modifiers.map((m) => m.optionName).join(', ')}
                        </div>
                      )}
                    </div>
                  ))}
                </div>

                {/* Card Footer Details */}
                <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500 font-medium">
                  <div>
                    <span>Server: <strong>{kot.serverName || kot.cashierName}</strong></span>
                  </div>
                  <span className="font-mono text-[11px] text-slate-500">
                    Order #{kot.orderNumber}
                  </span>
                </div>

                {/* Action Buttons */}
                <div className="pt-2 flex items-center gap-2">
                  {kot.status === 'PREPARING' && (
                    <button
                      onClick={() => handleUpdateStatus(kot.id, 'READY')}
                      className="flex-1 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl shadow-xs flex items-center justify-center gap-1.5 transition-all"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Mark Ready</span>
                    </button>
                  )}

                  {kot.status === 'READY' && (
                    <button
                      onClick={() => handleUpdateStatus(kot.id, 'SERVED')}
                      className="flex-1 py-2 bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs rounded-xl shadow-xs flex items-center justify-center gap-1.5 transition-all"
                    >
                      <CheckCheck className="w-3.5 h-3.5" />
                      <span>Mark Served</span>
                    </button>
                  )}

                  {kot.status === 'SERVED' && (
                    <button
                      onClick={() => handleUpdateStatus(kot.id, 'PREPARING')}
                      className="flex-1 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs rounded-xl transition-all"
                    >
                      <span>Re-open KOT</span>
                    </button>
                  )}

                  <button
                    onClick={() => {
                      showToast(`Printing KOT #${kot.kotNumber || kot.id.slice(-6)} ticket...`);
                      printThermalKotTicket(kot, '80mm');
                    }}
                    className="px-3 py-2 bg-jaman-cream hover:bg-brand/[0.07] border border-jaman-border text-jaman-navy font-bold text-xs rounded-xl flex items-center gap-1 transition-colors"
                  >
                    <Printer className="w-3.5 h-3.5 text-slate-500" />
                    <span>Print</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Station setup is a rarely-used reference tool, so it follows the live queue instead of leading the page. */}
      <KitchenStationsPanel/>
      </>
      )}
    </div>
  );
};
