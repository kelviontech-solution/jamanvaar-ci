import React, { useState, useMemo, useEffect, useCallback } from "react";
import { usePosStore } from "../../store/posStore";
import { db, OrderRepository, paidKitchenLabel, isPaidTableAwaitingRelease } from "@jamanvaar/database";
import { DiningTable } from "@jamanvaar/types";
import { holdLabel, tableHold } from "@jamanvaar/business";
import { formatINR } from "@jamanvaar/utils";
import { sound, EmptyState } from "@jamanvaar/ui";
import { PosTableDrawer } from "./PosTableDrawer";
import {
  LayoutGrid,
  CreditCard,
  Calendar,
  ChevronRight,
  Settings,
  AlertTriangle,
  QrCode
} from "lucide-react";

const STATUS_STYLES: Record<string, { border: string; header: string; text: string }> = {
  AVAILABLE: { border: "border-jaman-border", header: "bg-white border-[#F0ECE5]", text: "text-emerald-700" },
  OCCUPIED: { border: "border-orange-300", header: "bg-orange-50 border-orange-200", text: "text-orange-800" },
  BILL_REQUESTED: { border: "border-teal-400", header: "bg-teal-50 border-teal-200", text: "text-teal-800" },
  BILLING: { border: "border-violet-300", header: "bg-violet-50 border-violet-200", text: "text-violet-800" },
  RESERVED: { border: "border-purple-300", header: "bg-purple-50 border-purple-200", text: "text-purple-800" },
  CLEANING: { border: "border-amber-300", header: "bg-amber-50 border-amber-200", text: "text-amber-800" },
  BLOCKED: { border: "border-red-300", header: "bg-red-50 border-red-200", text: "text-red-800" },
};

const defaultStyle = { border: "border-slate-200", header: "bg-slate-50 border-slate-200", text: "text-slate-700" };

function getStyles(status: string) {
  return STATUS_STYLES[status] ?? defaultStyle;
}

function statusLabel(status: string): string {
  const map: Record<string, string> = {
    AVAILABLE: "Available",
    OCCUPIED: "Occupied",
    BILL_REQUESTED: "Bill Requested",
    BILLING: "Billing",
    RESERVED: "Reserved",
    CLEANING: "Cleaning",
    BLOCKED: "Blocked"
  };
  return map[status] ?? status;
}

/** A paid table still waiting on its food counts as occupied: nobody else can be seated there. */
function isHeldForFood(table: DiningTable): boolean {
  return !!table.currentOrderId && isPaidTableAwaitingRelease(table, OrderRepository.getOrderById(table.currentOrderId));
}

function computeStats(tables: DiningTable[]) {
  return {
    total: tables.length,
    available: tables.filter((t) => t.status === "AVAILABLE").length,
    occupied: tables.filter((t) => t.status === "OCCUPIED" || isHeldForFood(t)).length,
    billing: tables.filter((t) => t.status === "BILL_REQUESTED" || t.status === "BILLING").length,
    reserved: tables.filter((t) => t.status === "RESERVED").length,
    other: tables.filter((t) => (t.status === "CLEANING" && !isHeldForFood(t)) || t.status === "BLOCKED").length
  };
}

interface TableCardProps {
  table: DiningTable;
  onClick: (t: DiningTable) => void;
  onOpenTable: (e: React.MouseEvent, t: DiningTable) => void;
  onViewOrder: (e: React.MouseEvent, t: DiningTable) => void;
  onAddDishes: (e: React.MouseEvent, t: DiningTable) => void;
}

// Not memoised: tables are updated in place, so a memo would keep showing the old status (a released table stayed "Paid").
const TableCard: React.FC<TableCardProps> = ({ table, onClick, onOpenTable, onViewOrder, onAddDishes }) => {
  const styles = getStyles(table.status);
  const activeOrder = table.currentOrderId ? OrderRepository.getOrderById(table.currentOrderId) : null;
  const isAvailable = table.status === "AVAILABLE";
  const isBilling = table.status === "BILLING" || table.status === "BILL_REQUESTED";
  // A booking holds a free table from half an hour before the guests are due until they are 20 minutes late.
  const hold = isAvailable && !activeOrder ? tableHold(db.reservations, table, new Date()) : undefined;
  const isReserved = table.status === "RESERVED" || !!hold;
  const paidLabel = isPaidTableAwaitingRelease(table, activeOrder)
    ? (paidKitchenLabel(activeOrder!, db.kots) ?? "Paid · Clear table")
    : null;
  // A running, unpaid table opens straight into its menu and bill; everything else is under Manage.
  const canAddDishes = table.status === "OCCUPIED" && !!activeOrder && activeOrder.paymentStatus !== "SUCCESS";

  return (
    <div
      onClick={(e) => (canAddDishes ? onAddDishes(e, table) : onClick(table))}
      className={`bg-white border rounded-lg overflow-hidden flex flex-col cursor-pointer hover:shadow-sm min-h-[142px] ${styles.border}`}
    >
      <div className={`flex items-center justify-between gap-2 px-3 py-1.5 border-b ${styles.header}`}>
        <h3 className="text-lg font-bold text-jaman-navy leading-tight flex items-center gap-1.5">
          T-{table.tableNumber}
          {table.qrStatus === 'ACTIVE' && (
            <span className="text-slate-600" title="QR ordering active for this table">
              <QrCode className="w-3.5 h-3.5" />
            </span>
          )}
        </h3>
        <span className={`text-[11px] font-semibold text-right leading-tight ${styles.text}`}>
          {paidLabel ?? statusLabel(table.status)}
        </span>
      </div>

      <div className="flex-1 px-3 py-2 space-y-1">
        <p className="text-xs text-slate-500">
          {table.zone || "Hall"} · {table.capacity} seats
          {table.currentGuests != null && table.currentGuests > 0 && (
            <span className="text-jaman-navy font-semibold"> · {table.currentGuests} guests</span>
          )}
        </p>
        {isReserved && (
          <p className="text-[11px] text-purple-700 font-semibold">{hold ? holdLabel(hold) : "Reserved"}</p>
        )}
        {activeOrder && (
          <p className="font-bold text-base text-jaman-navy tabular-nums">{formatINR(activeOrder.totalAmount ?? 0)}</p>
        )}
      </div>

      <div className="px-2 pb-2">
        {isAvailable ? (
          <button
            onClick={(e) => onOpenTable(e, table)}
            className="w-full h-9 rounded-md text-xs font-semibold flex items-center justify-center gap-1 cursor-pointer border border-jaman-border text-jaman-navy hover:border-emerald-600 hover:text-emerald-800"
          >
            + Open Table
          </button>
        ) : canAddDishes ? (
          <div className="flex gap-1.5">
            <button
              onClick={(e) => onAddDishes(e, table)}
              className="w-full h-9 rounded-md text-xs font-semibold flex items-center justify-center gap-1 cursor-pointer flex-1 bg-jaman-navy hover:bg-jaman-darkBorder text-white"
            >
              Open Order <ChevronRight className="w-3 h-3" />
            </button>
            <button
              onClick={(e) => onViewOrder(e, table)}
              aria-label={`Manage table ${table.tableNumber}: transfer, merge, settle or vacate`}
              className="h-9 px-2.5 rounded-md border border-jaman-border text-jaman-navy hover:border-jaman-navy font-semibold text-xs cursor-pointer"
            >
              Manage
            </button>
          </div>
        ) : isBilling ? (
          <button
            onClick={(e) => onViewOrder(e, table)}
            className="w-full h-9 rounded-md text-xs font-semibold flex items-center justify-center gap-1 cursor-pointer bg-teal-700 hover:bg-teal-800 text-white"
          >
            <CreditCard className="w-3.5 h-3.5" /> Open Bill
          </button>
        ) : (
          <button
            onClick={(e) => onViewOrder(e, table)}
            className="w-full h-9 rounded-md text-xs font-semibold flex items-center justify-center gap-1 cursor-pointer bg-jaman-navy hover:bg-jaman-darkBorder text-white"
          >
            View Order <ChevronRight className="w-3 h-3" />
          </button>
        )}
      </div>
    </div>
  );
};


export const PosFloorPlan: React.FC = () => {
  const { setSelectedTable, setActiveTab, loadOrderFromTable, floorNotice, setFloorNotice } = usePosStore();
  useEffect(() => {
    if (!floorNotice) return;
    const timer = setTimeout(() => setFloorNotice(null), 6000);
    return () => clearTimeout(timer);
  }, [floorNotice, setFloorNotice]);

  // CRITICAL FIX: subscribe to db so component re-renders when tables/orders change
  const [, setTick] = useState(0);
  useEffect(() => {
    setTick((n) => n + 1); // force initial render after mount
    const unsub = db.subscribe(() => setTick((n) => n + 1));
    return unsub;
  }, []);

  const [selectedZone, setSelectedZone] = useState<string>("ALL");
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [activeDrawerTable, setActiveDrawerTable] = useState<DiningTable | null>(null);

  // Read directly from db on every render cycle (safe because subscription ticks cause re-render)
  const tables = db.tables.filter((t) => t.isActive !== false);

  const zones = useMemo(() => {
    const set = new Set<string>();
    tables.forEach((t) => { if (t.zone) set.add(t.zone); });
    return Array.from(set).sort();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tables.length]);

  const filteredTables = useMemo(() => {
    return tables.filter((table) => {
      if (selectedZone !== "ALL" && table.zone !== selectedZone) return false;
      if (statusFilter !== "ALL") {
        if (statusFilter === "BILLING" && table.status !== "BILL_REQUESTED" && table.status !== "BILLING") return false;
        const inFilter = table.status === statusFilter || (statusFilter === "OCCUPIED" && isHeldForFood(table));
        if (statusFilter !== "BILLING" && !inFilter) return false;
      }
      return true;
    });
  }, [tables, selectedZone, statusFilter]);

  const stats = useMemo(() => computeStats(tables), [tables]);

  const handleTableClick = useCallback((table: DiningTable) => {
    sound.play('click');
    setActiveDrawerTable(table);
  }, []);

  const handleOpenTable = useCallback((e: React.MouseEvent, table: DiningTable) => {
    e.stopPropagation();
    sound.play('click');
    const result = setSelectedTable(table);
    if (!result.ok) { setFloorNotice(result.reason); return; }
    setActiveTab("MENU");
  }, [setSelectedTable, setActiveTab, setFloorNotice]);

  const handleAddDishes = useCallback((e: React.MouseEvent, table: DiningTable) => {
    e.stopPropagation();
    sound.play('click');
    const result = loadOrderFromTable(table);
    if (!result.ok) setFloorNotice(result.reason);
  }, [loadOrderFromTable, setFloorNotice]);

  const handleViewOrder = useCallback((e: React.MouseEvent, table: DiningTable) => {
    e.stopPropagation();
    sound.play('click');
    setActiveDrawerTable(table);
  }, []);

  return (
    <div className="flex-1 flex flex-col h-full bg-jaman-cream p-4 sm:p-6 overflow-hidden select-none">
      {floorNotice && (
        <div role="status" className="mb-3 shrink-0 rounded-xl border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-800 flex items-center justify-between gap-3">
          <span>{floorNotice}</span>
          <button type="button" onClick={() => setFloorNotice(null)} className="underline cursor-pointer shrink-0">Dismiss</button>
        </div>
      )}
      {/* Header */}
      <div className="mb-3 shrink-0 xl:sr-only">
        <div>
          <h1 className="text-xl sm:text-2xl font-extrabold text-jaman-navy flex items-center gap-2">
            <LayoutGrid className="w-6 h-6 text-jaman-saffronText" />
            <span>Floor Plan &amp; Dining Tables</span>
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Monitor real-time table occupancy, orders and billing.
          </p>
        </div>
      </div>

      {/* Live Stat Counters (clickable as filters) */}
      <div className="flex items-center gap-2 flex-wrap mb-4 shrink-0">
        <button
          onClick={() => setStatusFilter("ALL")}
          className={`flex items-center gap-1.5 h-9 px-3 rounded-lg text-xs font-semibold border cursor-pointer ${statusFilter === "ALL" ? "bg-slate-800 text-white border-slate-800" : "bg-white border-jaman-border text-slate-600 hover:bg-slate-50"}`}
        >
          <span className="w-2 h-2 rounded-full bg-slate-400" /> All {stats.total}
        </button>
        <button
          onClick={() => setStatusFilter("AVAILABLE")}
          className={`flex items-center gap-1.5 h-9 px-3 rounded-lg text-xs font-semibold border cursor-pointer ${statusFilter === "AVAILABLE" ? "bg-jaman-navy text-white border-jaman-navy" : "bg-white border-jaman-border text-slate-600 hover:bg-emerald-50"}`}
        >
          <span className="w-2 h-2 rounded-full bg-emerald-500" /> Available {stats.available}
        </button>
        <button
          onClick={() => setStatusFilter("OCCUPIED")}
          className={`flex items-center gap-1.5 h-9 px-3 rounded-lg text-xs font-semibold border cursor-pointer ${statusFilter === "OCCUPIED" ? "bg-jaman-navy text-white border-jaman-navy" : "bg-white border-jaman-border text-slate-600 hover:bg-slate-50"}`}
        >
          <span className="w-2 h-2 rounded-full bg-jaman-navy" /> Occupied {stats.occupied}
        </button>
        <button
          onClick={() => setStatusFilter("BILLING")}
          className={`flex items-center gap-1.5 h-9 px-3 rounded-lg text-xs font-semibold border cursor-pointer ${statusFilter === "BILLING" ? "bg-jaman-navy text-white border-jaman-navy" : "bg-white border-jaman-border text-slate-600 hover:bg-teal-50"}`}
        >
          <CreditCard className="w-3.5 h-3.5 text-teal-500" /> Billing {stats.billing}
        </button>
        <button
          onClick={() => setStatusFilter("RESERVED")}
          className={`flex items-center gap-1.5 h-9 px-3 rounded-lg text-xs font-semibold border cursor-pointer ${statusFilter === "RESERVED" ? "bg-jaman-navy text-white border-jaman-navy" : "bg-white border-jaman-border text-slate-600 hover:bg-purple-50"}`}
        >
          <Calendar className="w-3.5 h-3.5 text-purple-500" /> Reserved {stats.reserved}
        </button>
        <button
          onClick={() => setActiveTab("SETTINGS")}
          className="ml-auto h-9 flex items-center gap-1.5 px-3 rounded-lg cursor-pointer bg-white border border-jaman-border text-xs font-bold text-slate-600 hover:bg-[#F5F0E8] transition-colors shadow-2xs"
        >
          <Settings className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Manage Tables</span>
        </button>
      </div>

      {/* Zone Filter */}
      {zones.length > 0 && (
        <div className="flex items-center gap-1.5 flex-wrap mb-4 shrink-0">
          <span className="text-[10px] font-bold uppercase text-slate-500 mr-1">Zone:</span>
          <button
            onClick={() => setSelectedZone("ALL")}
            className={`h-8 px-3 rounded-lg text-xs font-semibold cursor-pointer ${selectedZone === "ALL" ? "bg-jaman-navy text-white shadow-xs" : "bg-white border border-jaman-border text-slate-600 hover:bg-slate-50"}`}
          >
            All Zones
          </button>
          {zones.map((z) => (
            <button
              key={z}
              onClick={() => setSelectedZone(z)}
              className={`h-8 px-3 rounded-lg text-xs font-semibold cursor-pointer whitespace-nowrap ${selectedZone === z ? "bg-jaman-navy text-white shadow-xs" : "bg-white border border-jaman-border text-slate-600 hover:bg-slate-50"}`}
            >
              {z}
            </button>
          ))}
        </div>
      )}

      {/* Table Grid or Empty State */}
      <div className="flex-1 overflow-y-auto pr-1">
        {tables.length === 0 ? (
          <EmptyState
            icon={<AlertTriangle className="w-8 h-8" />}
            title="No Tables Configured"
            description="No dining tables found. Please configure your floor layout in Settings."
            actionText="Configure Tables"
            onAction={() => setActiveTab("SETTINGS")}
          />
        ) : filteredTables.length === 0 ? (
          <EmptyState
            icon={<LayoutGrid className="w-8 h-8" />}
            title="No tables match this filter"
            actionText="Clear Filters"
            onAction={() => { setSelectedZone("ALL"); setStatusFilter("ALL"); }}
          />
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(168px,1fr))] gap-2.5">
            {filteredTables.map((table) => (
              <TableCard
                key={table.id}
                table={table}
                onClick={handleTableClick}
                onOpenTable={handleOpenTable}
                onViewOrder={handleViewOrder}
                onAddDishes={handleAddDishes}
              />
            ))}
          </div>
        )}
      </div>

      {/* Selected Table Drawer */}
      {activeDrawerTable && (
        <PosTableDrawer
          table={activeDrawerTable}
          onClose={() => setActiveDrawerTable(null)}
        />
      )}
    </div>
  );
};
