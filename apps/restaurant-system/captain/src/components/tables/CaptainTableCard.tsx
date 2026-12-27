import React from 'react';
import { DiningTable, Order } from '@jamanvaar/types';
import { formatINR } from '@jamanvaar/utils';
import { captainDb, hasKitchenWorkPending, isPaidTableAwaitingRelease, paidKitchenLabel } from '@jamanvaar/database';
import { holdLabel, tableHold } from '@jamanvaar/business';
import { Users, Flame, Receipt, Plus, Clock, CheckCircle2, UtensilsCrossed } from 'lucide-react';

interface CaptainTableCardProps {
  table: DiningTable;
  activeOrder?: Order | null;
  foodReadyCount: number;
  captainName?: string;
  onOpenTableModal: (table: DiningTable) => void;
  onOpenWorkspace: (table: DiningTable) => void;
  onDeliverFood: (table: DiningTable) => void;
  onRequestBill: (tableNumber: string) => void;
  onReleaseTable: (table: DiningTable, foodDue: boolean) => void;
}

export const CaptainTableCard: React.FC<CaptainTableCardProps> = ({
  table,
  activeOrder,
  foodReadyCount,
  captainName = '',
  onOpenTableModal,
  onOpenWorkspace,
  onDeliverFood,
  onRequestBill,
  onReleaseTable
}) => {
  const isFoodReady = foodReadyCount > 0;
  const isBillReq = table.status === 'BILL_REQUESTED';
  const isOccupied = table.status === 'OCCUPIED' || table.status === 'BILLING' || !!activeOrder;
  const isAvailable = table.status === 'AVAILABLE' && !activeOrder;
  // A booking holds a free table from half an hour before the guests are due until they are 20 minutes late.
  const hold = isAvailable ? tableHold(captainDb.reservations, table, new Date()) : undefined;

  const isPaidHeld = isPaidTableAwaitingRelease(table, activeOrder);
  const foodDue = isPaidHeld && hasKitchenWorkPending(activeOrder!, captainDb.kots);

  // Calculate elapsed time
  let elapsedMinutes = 0;
  if (activeOrder && activeOrder.createdAt) {
    elapsedMinutes = Math.max(1, Math.round((Date.now() - new Date(activeOrder.createdAt).getTime()) / 60000));
  }

  // Items preview
  const itemsSummary = activeOrder?.items && activeOrder.items.length > 0
    ? activeOrder.items.map((it) => `${it.name} ×${it.quantity}`).join(', ')
    : null;

  return (
    <div
      role="group"
      aria-label={`Dining table ${table.tableNumber}`}
      className={`min-w-0 rounded-xl sm:rounded-2xl border-2 p-3 sm:p-5 bg-white transition-all shadow-xs flex flex-col justify-between space-y-2.5 sm:space-y-3.5 hover:shadow-md ${
        isFoodReady
          ? 'border-emerald-500 ring-2 ring-emerald-500/20 bg-emerald-50/15'
          : isBillReq
          ? 'border-purple-500 ring-2 ring-purple-500/20 bg-purple-50/15'
          : isOccupied
          ? 'border-jaman-saffron bg-[#FFFBF7]'
          : 'border-jaman-border hover:border-slate-300'
      }`}
    >
      {/* ── 1. Card Top: Table Number, Section & Status Pill ── */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="min-w-0 break-words text-base sm:text-2xl font-bold text-jaman-navy tracking-tight normal-case sm:uppercase">
              Table {table.tableNumber}
            </span>
            {isFoodReady && (
              <span className="bg-emerald-600 text-white text-[11px] font-bold px-2 py-0.5 rounded-full flex items-center gap-1 animate-pulse shadow-xs shrink-0">
                <Flame className="w-3 h-3 fill-white" />
                <span>{foodReadyCount} READY</span>
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5 text-xs text-slate-500 font-bold mt-0.5 min-w-0">
            <span className="truncate" title={(table as any).section || table.zone || 'Main Dining'}>{(table as any).section || table.zone || 'Main Dining'}</span>
            <span className="text-slate-300">•</span>
            <span className="shrink-0">{table.capacity || 4} Seats</span>
          </div>
        </div>

        {/* Status Pill */}
        <span
          className={`text-[11px] font-bold px-2 sm:px-2.5 py-0.5 sm:py-1 rounded-full uppercase tracking-wide sm:tracking-wider shrink-0 whitespace-nowrap ${
            isBillReq
              ? 'bg-purple-100 text-purple-800 border border-purple-300'
              : isFoodReady
              ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
              : isOccupied
              ? 'bg-[#FFF4ED] text-jaman-saffronText border border-[#FDBA74]'
              : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
          }`}
        >
          {isFoodReady ? 'FOOD READY' : isPaidHeld ? (paidKitchenLabel(activeOrder!, captainDb.kots) ?? 'Paid · Clear table').toUpperCase() : table.status.replace(/_/g, ' ')}
        </span>
      </div>

      {/* ── 2. Card Middle: Order Details, Guests & Financials ── */}
      <div className="p-2.5 sm:p-3 rounded-lg sm:rounded-2xl bg-white border border-jaman-border space-y-1.5 sm:space-y-2">
        <div className="flex items-center justify-between text-xs font-bold">
          <div className="flex items-center gap-1.5 text-slate-600">
            <Users className="w-4 h-4 text-slate-500" />
            <span>{table.currentGuests || 2} Guests</span>
          </div>
          <div className="text-right">
            <span className="text-[11px] text-slate-500 uppercase block font-bold">Order Value</span>
            <span className="text-sm font-bold font-mono text-jaman-navy">
              {activeOrder ? formatINR(activeOrder.totalAmount) : '—'}
            </span>
          </div>
        </div>

        {/* Order Meta / Elapsed Timer */}
        {activeOrder ? (
          <div className="pt-1.5 border-t border-slate-100 flex items-center justify-between gap-2 text-[11px] font-medium text-slate-500">
            <div className="min-w-0 flex items-center gap-1 font-mono font-bold text-jaman-navy">
              <span>#{activeOrder.tokenNumber || '—'}</span>
              {captainName && <span className="text-slate-300">•</span>}
              {captainName && <span className="text-slate-600 font-sans truncate">{captainName}</span>}
            </div>
            <div className="shrink-0 flex items-center gap-1 font-mono font-bold text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded">
              <Clock className="w-3 h-3 text-amber-600" />
              <span>{elapsedMinutes}m</span>
            </div>
          </div>
        ) : hold ? (
          <div className="pt-1.5 border-t border-slate-100 text-[11px] text-purple-700 font-bold flex items-center gap-1" data-testid="table-hold">
            <Clock className="w-3.5 h-3.5" />
            <span>{holdLabel(hold)}</span>
          </div>
        ) : (
          <div className="pt-1.5 border-t border-slate-100 text-[11px] text-emerald-700 font-bold flex items-center gap-1">
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span>{isAvailable ? 'Table ready for seating' : table.currentOrderId ? 'Order details syncing…' : 'Seated, no order taken yet'}</span>
          </div>
        )}

        {/* Live Items Summary snippet */}
        {itemsSummary && (
          <div className="pt-1 text-[11px] text-slate-600 truncate font-medium">
            <span className="font-bold text-slate-700">Dishes: </span>
            <span>{itemsSummary}</span>
          </div>
        )}
      </div>

      {/* ── 3. Card Bottom: State-Adaptive Action Buttons ── */}
      <div className="pt-0.5">
        {isAvailable ? (
          <button
            type="button"
            onClick={() => onOpenTableModal(table)}
            className="w-full min-h-[44px] sm:min-h-[46px] py-2 sm:py-2.5 px-4 rounded-xl sm:rounded-2xl bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white font-bold text-[13px] sm:text-sm shadow-md shadow-emerald-600/20 transition-all active:scale-[0.98] cursor-pointer flex items-center justify-center gap-2"
          >
            <Plus className="w-4 h-4" />
            <span>OPEN TABLE</span>
          </button>
        ) : isFoodReady ? (
          <button
            type="button"
            onClick={() => onDeliverFood(table)}
            // B2-020: animate-bounce (Tailwind's infinite bounce) never stopped, making the
            // button's own tap target visually move on a real tablet — the emerald color, shadow
            // and flame icon already signal urgency without a moving target.
            className="w-full min-h-[44px] sm:min-h-[46px] py-2 sm:py-2.5 px-4 rounded-xl sm:rounded-2xl bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white font-bold text-[13px] sm:text-sm shadow-md shadow-emerald-600/25 transition-all active:scale-[0.98] cursor-pointer flex items-center justify-center gap-2"
          >
            <Flame className="w-4 h-4 fill-white" />
            <span>DELIVER FOOD ({foodReadyCount})</span>
          </button>
        ) : isPaidHeld ? (
          <button
            type="button"
            onClick={() => onReleaseTable(table, foodDue)}
            className="w-full min-h-[44px] sm:min-h-[46px] py-2 sm:py-2.5 px-4 rounded-xl sm:rounded-2xl bg-white border-2 border-emerald-600 hover:bg-emerald-50 text-emerald-700 font-bold text-[13px] sm:text-sm transition-all active:scale-[0.98] cursor-pointer flex items-center justify-center gap-2"
          >
            <CheckCircle2 className="w-4 h-4" />
            <span>TABLE READY</span>
          </button>
        ) : isBillReq ? (
          <button
            type="button"
            onClick={() => onOpenWorkspace(table)}
            className="w-full min-h-[44px] sm:min-h-[46px] py-2 sm:py-2.5 px-4 rounded-xl sm:rounded-2xl bg-purple-700 hover:bg-purple-800 active:bg-purple-900 text-white font-bold text-[13px] sm:text-sm shadow-md shadow-purple-700/25 transition-all active:scale-[0.98] cursor-pointer flex items-center justify-center gap-2"
          >
            <Receipt className="w-4 h-4" />
            <span>VIEW BILL STATUS</span>
          </button>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => onOpenWorkspace(table)}
              className="min-h-[44px] py-2 px-2 rounded-xl sm:rounded-2xl bg-jaman-navy hover:bg-[#163E5E] active:bg-[#163E5E] text-white font-bold text-xs shadow-sm transition-all active:scale-[0.98] cursor-pointer flex items-center justify-center gap-1.5 text-center leading-tight"
            >
              <UtensilsCrossed className="w-3.5 h-3.5 text-jaman-saffronText" />
              <span>{activeOrder ? 'VIEW ORDER' : 'TAKE ORDER'}</span>
            </button>
            <button
              type="button"
              onClick={() => onRequestBill(table.tableNumber)}
              className="min-h-[44px] py-2 px-2 rounded-xl sm:rounded-2xl bg-white hover:bg-purple-50 active:bg-purple-50 text-purple-700 border border-purple-200 hover:border-purple-400 font-bold text-xs shadow-2xs transition-all active:scale-[0.98] cursor-pointer flex items-center justify-center gap-1.5 text-center leading-tight"
            >
              <Receipt className="w-3.5 h-3.5" />
              <span>REQUEST BILL</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
