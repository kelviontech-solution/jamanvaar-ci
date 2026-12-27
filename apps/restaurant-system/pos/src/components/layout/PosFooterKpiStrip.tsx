import { useSeesMoney } from '../common/useSeesMoney';
import { useStaffLanguage } from '@jamanvaar/ui';
import React, { useEffect, useState } from 'react';
import { usePosStore } from '../../store/posStore';
import { db, BusinessDayRepository } from '@jamanvaar/database';
import { CentralReportingService } from '@jamanvaar/business';
import { formatINR } from '@jamanvaar/utils';
import { TrendingUp, ShoppingBag, Clock, ChefHat, LayoutGrid, ShieldCheck, Eye, EyeOff } from 'lucide-react';

export const PosFooterKpiStrip: React.FC = () => {
  const seesMoney = useSeesMoney();
  const { t: tr } = useStaffLanguage();
  const { setActiveTab, currentUser, requestManagerOverride } = usePosStore();
  // Money is never on screen by default. It is shown when asked for, and hides itself again.
  const [figuresShown, setFiguresShown] = useState(false);
  useEffect(() => setFiguresShown(false), [currentUser?.id]);
  useEffect(() => {
    if (!figuresShown) return;
    const timer = setTimeout(() => setFiguresShown(false), 20000);
    return () => clearTimeout(timer);
  }, [figuresShown]);
  const toggleFigures = () => {
    if (figuresShown) return setFiguresShown(false);
    if (seesMoney) return setFiguresShown(true);
    requestManagerOverride('VIEW_SALES_FIGURES', tr('Show sales figures'), tr('Today’s sales are hidden for cashiers.'), () => setFiguresShown(true));
  };

  const activeDay = BusinessDayRepository.getActiveBusinessDay();
  const todayOrders = BusinessDayRepository.getOrdersForBusinessDay(activeDay.id);
  const todaySummary = CentralReportingService.calculateFinancialSummary(todayOrders);
  const todaySales = todaySummary.netSales;
  const totalOrdersCount = todaySummary.ordersCount;
  const aov = todaySummary.avgOrderValue;

  const tables = db.tables;
  // A paid table still waiting to be released is not free for seating, so it counts as in use.
  const occupiedTables = tables.filter((t) => t.status === 'OCCUPIED' || t.status === 'BILLING' || t.status === 'BILL_REQUESTED' || (t.status === 'CLEANING' && Boolean(t.currentOrderId)));
  const occupancyPct = tables.length > 0 ? Math.round((occupiedTables.length / tables.length) * 100) : 0;

  const pendingKots = db.kots.filter((k) => k.status === 'PREPARING' || k.status === 'PENDING' || (k.status as string) === 'NEW');

  return (
    <footer className="h-10 bg-white border border-jaman-border rounded-2xl px-3 sm:px-4 flex items-center justify-between text-jaman-navy select-none shrink-0 z-20 text-xs shadow-2xs">
      {/* Left & Middle KPI Metrics */}
      <div className="flex items-center gap-4 overflow-x-auto scrollbar-none py-0.5">
        <button
          type="button"
          onClick={toggleFigures}
          aria-pressed={figuresShown}
          className="flex items-center gap-1.5 shrink-0 h-7 px-2 rounded-lg border border-jaman-border text-[11px] font-semibold text-slate-600 hover:border-jaman-saffron hover:text-jaman-saffronText transition-colors"
          title={figuresShown ? tr('Hide sales figures') : tr('Show sales figures')}
        >
          {figuresShown ? <EyeOff className="w-3.5 h-3.5" aria-hidden="true" /> : <Eye className="w-3.5 h-3.5" aria-hidden="true" />}
          <span>{figuresShown ? tr('Hide sales') : tr('Show sales')}</span>
        </button>
{figuresShown && (<>
        {/* Sales */}
        <button
          onClick={() => setActiveTab('REPORTS')}
          className="flex items-center gap-1.5 hover:text-jaman-saffronText transition-colors pr-3 border-r border-jaman-border"
          title={tr('Click to open Sales Reports')}
        >
          <TrendingUp className="w-3.5 h-3.5 text-jaman-saffronText" />
          <span className="text-slate-500 text-[11px]">{tr('Today Sales:')}</span>
          <strong className="font-mono font-bold text-jaman-navy text-xs">{formatINR(todaySales)}</strong>
        </button>
</>)}
        {/* Orders */}
        <button
          onClick={() => setActiveTab('ORDERS')}
          className="flex items-center gap-1.5 hover:text-emerald-700 transition-colors pr-3 border-r border-jaman-border"
          title={tr('Orders paid this business day. Open bills are listed under Live Orders.')}
        >
          <ShoppingBag className="w-3.5 h-3.5 text-emerald-700" />
          <span className="text-slate-500 text-[11px]">{tr('Paid Orders:')}</span>
          <strong className="font-mono font-bold text-jaman-navy text-xs">{totalOrdersCount}</strong>
        </button>

{figuresShown && (<>
        {/* AOV */}
        <div className="hidden sm:flex items-center gap-1.5 pr-3 border-r border-jaman-border">
          <Clock className="w-3.5 h-3.5 text-blue-600" />
          <span className="text-slate-500 text-[11px]">{tr('AOV:')}</span>
          <strong className="font-mono font-bold text-jaman-navy text-xs">{formatINR(aov)}</strong>
        </div>
</>)}
        {/* Tables */}
        <button
          onClick={() => setActiveTab('TABLES')}
          className="hidden md:flex items-center gap-1.5 hover:text-amber-600 transition-colors pr-3 border-r border-jaman-border"
          title={tr('Click to open Floor Plan')}
        >
          <LayoutGrid className="w-3.5 h-3.5 text-amber-600" />
          <span className="text-slate-500 text-[11px]">{tr('Tables:')}</span>
          <strong className="font-mono font-bold text-jaman-navy text-xs">
            {occupancyPct}% ({occupiedTables.length}/{tables.length})
          </strong>
        </button>

        {/* Pending KOT */}
        <button
          onClick={() => setActiveTab('KOT')}
          className="hidden lg:flex items-center gap-1.5 hover:text-rose-600 transition-colors"
          title={tr('Kitchen tickets still cooking: one per station for each round sent. Opens Kitchen KOTs.')}
        >
          <ChefHat className="w-3.5 h-3.5 text-rose-600" />
          <span className="text-slate-500 text-[11px]">{tr('Pending KOT:')}</span>
          <strong className="font-mono font-bold text-jaman-navy text-xs">{pendingKots.length}</strong>
        </button>
      </div>

      {/* Right: Security & Sync Status */}
      <div className="flex items-center gap-2 shrink-0 text-[11px] text-slate-500">
        <div className="flex items-center gap-1 text-emerald-700 bg-emerald-50 border border-emerald-200/80 px-2 py-0.5 rounded-lg font-bold shadow-2xs">
          <ShieldCheck className="w-3.5 h-3.5 text-emerald-700" />
          <span>{tr('Local-first billing')}</span>
        </div>
      </div>
    </footer>
  );
};
