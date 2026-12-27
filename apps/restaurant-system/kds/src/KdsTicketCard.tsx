import React from 'react';
import { useStaffLanguage } from '@jamanvaar/ui';
import type { KOTItem, KOTRecord } from '@jamanvaar/types';
import { Flame, Bell, CheckCheck, Check, Clock, AlertTriangle, AlertCircle, RotateCcw, X, Printer, MoreHorizontal, History, Zap } from 'lucide-react';
import { COURSE_LABEL, dishAllergy, effectiveItemStatus, allergyText, type TicketAge } from './kdsLogic';

interface Props {
  kot: KOTRecord;
  age: TicketAge;
  /** How many of this order's dishes are ready across every station's ticket. */
  progress: { ready: number; total: number; tickets: number };
  orderTypeLabel: string;
  takenBy: string | null;
  onToggleDish: (kot: KOTRecord, item: KOTItem) => void;
  onStart: (kot: KOTRecord) => void;
  onAllReady: (kot: KOTRecord) => void;
  onServe: (kot: KOTRecord) => void;
  /** False when this restaurant has no Captain app: then the kitchen is the only one who can ever mark a table order served. */
  captainHandlesService: boolean;
  onRecall: (kot: KOTRecord) => void;
  onDismiss: (kot: KOTRecord) => void;
  priority: 'NORMAL' | 'URGENT';
  onPriority: (kot: KOTRecord, priority: 'NORMAL' | 'URGENT') => void;
  onReprint: (kot: KOTRecord) => void;
  onActivity?: (kot: KOTRecord) => void;
}

const BTN = 'w-full min-w-0 min-h-[52px] rounded-xl font-extrabold text-sm sm:text-base uppercase tracking-wide flex items-center justify-center gap-2 active:scale-95 transition-all cursor-pointer';

export const KdsTicketCard: React.FC<Props> = ({ kot, age, progress, orderTypeLabel, takenBy, onToggleDish, onStart, onAllReady, onServe, captainHandlesService, onRecall, onDismiss, priority, onPriority, onReprint, onActivity }) => {
  const {t} = useStaffLanguage();
  const cancelled = kot.status === 'CANCELLED';
  const isReady = kot.status === 'READY';
  const isServed = kot.status === 'SERVED';
  const isPending = kot.status === 'PENDING' || kot.status === 'ACCEPTED';
  const isPreparing = !cancelled && !isReady && !isServed && !isPending;
  const hasCancelledDish = !cancelled && kot.items.some((i) => i.status === 'CANCELLED');
  // A table order is handed to a guest by whoever walks it there — the kitchen confirming "served" for a
  // dine-in ticket it never carried out is exactly the gap Captain's own Food Ready queue exists to close.
  // A counter/takeaway order (no table) has nobody else to do it, so the kitchen keeps the button for those.
  const kitchenMayServe = !kot.tableNumber || !captainHandlesService;
  const ticketAllergy = allergyText(kot.orderNotes) || kot.items.some((i) => i.status !== 'CANCELLED' && dishAllergy(i));
  const showCourses = new Set(kot.items.map((i) => i.course).filter(Boolean)).size > 1;

  // BUG-FIX #5: lateness is a property of a ticket still being cooked, not a permanent mark once it's
  // done. Ready/served/cancelled tickets used to keep a red "late" border forever (the color check ran
  // before the stage check), even though by then the kitchen had nothing left to be late about.
  const isLate = isPreparing && age.level === 'late';
  const isWarn = isPreparing && age.level === 'warn';

  const ring = cancelled
    ? 'border-rose-500 ring-2 ring-rose-500/30'
    : isReady
    ? 'border-emerald-500 ring-2 ring-emerald-500/20'
    : isServed
    ? 'border-slate-200 opacity-75'
    : isLate
    ? 'border-rose-400'
    : isWarn
    ? 'border-amber-500'
    : 'border-jaman-border';
  const bar = cancelled ? 'bg-rose-600' : isReady ? 'bg-emerald-500' : isServed ? 'bg-slate-300' : isLate ? 'bg-rose-500' : isWarn ? 'bg-amber-500' : isPending ? 'bg-blue-400' : 'bg-emerald-400';

  // Item 8/9: the primary heading is whatever the floor actually asks for a ticket by -- the table
  // number for dine-in, the token for everything else -- with order type and the timer always visible
  // next to it, colored the same way as the border/bar above (never color alone: the timer also says
  // "Late" in text).
  const heading = kot.tableNumber ? `Table ${kot.tableNumber}` : `#${kot.tokenNumber}`;
  const timerTone = cancelled || isServed
    ? 'bg-slate-100 text-slate-500 border-slate-200'
    : isLate
    ? 'bg-rose-50 text-rose-700 border-rose-300 animate-pulse'
    : isWarn
    ? 'bg-amber-50 text-amber-800 border-amber-300'
    : isReady
    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
    : 'bg-jaman-cream text-slate-600 border-jaman-border';

  return (
    <article
      data-testid="kds-ticket"
      data-status={kot.status}
      aria-label={`Token ${kot.tokenNumber}, ${kot.station}, ${kot.status.toLowerCase()}`}
      className={`bg-white rounded-3xl border-2 shadow-xs flex flex-col justify-between overflow-hidden relative select-none min-w-0 kds-ticket ${ring}`}
    >
      <div className={`h-2 w-full ${bar}`} />

      <div className="kds-ticket-body p-3 sm:p-4 space-y-3 min-w-0">
        {cancelled && (
          <div className="rounded-2xl bg-rose-600 text-white px-3 py-2 text-xs sm:text-sm font-black flex items-center gap-2 animate-pulse" role="alert">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span> {t("CANCELLED: stop cooking this ticket")} </span>
          </div>
        )}
        {hasCancelledDish && (
          <div className="rounded-2xl bg-rose-50 border border-rose-300 text-rose-800 px-3 py-1.5 text-[11px] sm:text-xs font-black flex items-center gap-2" role="alert">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span> {t("A dish on this ticket was cancelled: do not cook it.")} </span>
          </div>
        )}

        {/* HEADER: large table/token, order type, large timer, and the "..." menu for everything secondary. */}
        <div className="flex items-start justify-between gap-2 border-b border-jaman-border pb-2.5">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="kds-token font-black break-words text-jaman-navy leading-none">{heading}</span>
              {priority === 'URGENT' && !cancelled && !isServed && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 text-[11px] font-black uppercase">
                  <Zap className="w-3 h-3" /> {t('Urgent')}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5 text-xs text-slate-600 font-bold mt-1 flex-wrap">
              <span className="uppercase text-[11px] bg-slate-100 px-1.5 py-0.5 rounded font-black text-slate-700">{orderTypeLabel}</span>
              {kot.tableNumber && <span className="text-slate-500">#{kot.tokenNumber}</span>}
              <span className="text-slate-500">•</span>
              <span className="text-slate-500">{kot.station}</span>
              {/* Two orders can carry the same token (different terminals); the order number tells them apart. */}
              <span className="text-slate-500">• {kot.orderNumber}</span>
            </div>
          </div>

          <div className="flex items-start gap-1.5 shrink-0">
            {!isServed && !cancelled && (
              <span
                className={`kds-timer inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl font-black font-mono border ${timerTone}`}
                title={`Usually about ${age.prep} minutes`}
              >
                {isLate ? <AlertTriangle className="w-4 h-4" /> : <Clock className="w-4 h-4 text-slate-500" />}
                {isLate ? `${t('LATE')} ${age.mins}m` : age.timeStr}
              </span>
            )}

            {/* Item 12: priority, print, order history, cashier and the ticket's own id code all live behind this menu. */}
            <details className="kds-more relative">
              <summary
                aria-label={`More actions for token ${kot.tokenNumber}`}
                className="min-h-[44px] min-w-[44px] rounded-xl border border-jaman-border flex items-center justify-center text-jaman-navy bg-white hover:bg-jaman-cream cursor-pointer list-none"
              >
                <MoreHorizontal className="w-5 h-5" />
              </summary>
              <div className="absolute right-0 top-full mt-1 w-64 max-w-[85vw] bg-white border border-jaman-border rounded-2xl shadow-lg z-20 p-3 space-y-3 text-xs">
                <label className="block text-[11px] font-bold text-slate-600">
                  {t('Priority')}
                  <select
                    aria-label={`Priority for token ${kot.tokenNumber}`}
                    value={priority}
                    disabled={cancelled || isServed}
                    onChange={(e) => onPriority(kot, e.target.value as 'NORMAL' | 'URGENT')}
                    className={`mt-1 block w-full min-h-[44px] rounded-xl border px-2 text-xs font-bold ${priority === 'URGENT' ? 'bg-rose-50 text-rose-800 border-rose-300' : 'bg-jaman-cream text-jaman-navy border-jaman-border'}`}
                  >
                    <option value="NORMAL"> {t("Normal priority")} </option><option value="URGENT"> {t("Urgent · cook first")} </option>
                  </select>
                </label>
                <button type="button" onClick={() => onReprint(kot)} className="w-full min-h-[44px] rounded-xl border border-jaman-border flex items-center gap-2 px-3 font-bold text-jaman-navy bg-white hover:bg-jaman-cream">
                  <Printer className="w-4 h-4" /> {t('Reprint ticket')}
                </button>
                {onActivity && (
                  <button type="button" onClick={() => onActivity(kot)} className="w-full min-h-[44px] rounded-xl border border-jaman-border flex items-center gap-2 px-3 font-bold text-jaman-navy bg-white hover:bg-jaman-cream">
                    <History className="w-4 h-4" /> {t('Order history')}
                  </button>
                )}
                <div className="pt-2 border-t border-slate-100 text-[11px] text-slate-500 space-y-1">
                  {takenBy && <p className="truncate">{takenBy}</p>}
                  <p className="font-mono">{t('ID')} #{kot.id.slice(-5)}</p>
                  <p className="font-mono">{kot.kotNumber}</p>
                </div>
              </div>
            </details>
          </div>
        </div>

        {progress.tickets > 0 && progress.total > 0 && !cancelled && (progress.tickets > 1 || progress.ready > 0) && (
          <div className="text-[11px] font-bold text-slate-600 flex items-center gap-1.5">
            <span className="inline-block h-1.5 flex-1 rounded-full bg-slate-100 overflow-hidden">
              <span className="block h-full bg-emerald-500" style={{ width: `${Math.round((progress.ready / progress.total) * 100)}%` }} />
            </span>
            <span className="font-mono">{progress.ready}/{progress.total} {t("of the order ready")} </span>
          </div>
        )}

        {kot.pickupAt&&<div className="rounded-xl border border-indigo-200 bg-indigo-50 p-3 text-sm font-bold text-indigo-900"> {t("Scheduled pickup:")} {new Date(kot.pickupAt).toLocaleString(undefined,{timeZone:kot.pickupTimezone})}<p className="mt-1 text-xs"> {t("Start preparation by")} {new Date(Date.parse(kot.pickupAt)-age.prep*60000).toLocaleString(undefined,{timeZone:kot.pickupTimezone})}</p></div>}
        {kot.orderNotes && (
          <div className={`px-2.5 py-1.5 rounded-xl text-xs font-bold flex items-start gap-1.5 border ${allergyText(kot.orderNotes) ? 'bg-rose-100 text-rose-900 border-rose-400' : 'bg-amber-100/80 text-amber-900 border-amber-300/60'}`}>
            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span className="min-w-0 break-words">{kot.orderNotes}</span>
          </div>
        )}

        {/* DISH LIST: grows to show every item (BUG-FIX #3 -- no inner scroll cap, see index.css), quantity-first, large text. */}
        <ul className="kds-dishes space-y-2" aria-label={`Dishes for token ${kot.tokenNumber}`}>
          {kot.items.map((it, idx) => {
            const status = cancelled ? 'CANCELLED' : effectiveItemStatus(kot, it);
            const done = status === 'READY';
            const served = status === 'SERVED';
            const gone = status === 'CANCELLED';
            const tappable = !cancelled && !gone && !served && !isPending;
            const allergy = gone ? null : dishAllergy(it);
            return (
              <li key={it.id ?? idx}>
                <button
                  type="button"
                  disabled={!tappable}
                  onClick={() => onToggleDish(kot, it)}
                  aria-pressed={done}
                  aria-label={`${it.quantity} ${it.name}: ${gone ? 'cancelled' : served ? 'served' : done ? 'ready, tap to undo' : 'cooking, tap when ready'}`}
                  className={`w-full text-left p-2.5 sm:p-3 rounded-2xl border flex items-start gap-2.5 min-h-[52px] transition-colors ${
                    gone
                      ? 'bg-rose-50 border-rose-300'
                      : allergy
                      ? 'bg-rose-50 border-rose-400'
                      : done
                      ? 'bg-emerald-50 border-emerald-300'
                      : 'bg-jaman-cream border-jaman-border'
                  } ${tappable ? 'cursor-pointer active:scale-[0.99] hover:brightness-95' : 'cursor-default'}`}
                >
                  <span
                    className={`mt-0.5 w-8 h-8 shrink-0 rounded-full border-2 flex items-center justify-center font-mono font-black text-sm ${
                      gone ? 'border-rose-500 bg-rose-500 text-white' : served ? 'border-slate-300 bg-slate-300 text-white' : done ? 'border-emerald-500 bg-emerald-500 text-white' : 'border-amber-500 text-amber-700 bg-white'
                    }`}
                    aria-hidden="true"
                  >
                    {gone ? <X className="w-4 h-4" /> : served || done ? <Check className="w-4 h-4" /> : it.quantity}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline gap-1.5 flex-wrap">
                      <span className={`min-w-0 flex-1 kds-dish-name font-extrabold text-jaman-navy leading-snug break-words ${gone ? 'line-through text-rose-700' : ''}`}>{it.name}</span>
                      {showCourses && it.course && !gone && (
                        <span className="text-[10px] font-black uppercase bg-indigo-100 text-indigo-800 px-1.5 py-0.5 rounded shrink-0">{COURSE_LABEL[it.course] ?? it.course}</span>
                      )}
                    </span>
                    {gone && <span className="block text-xs font-black text-rose-700 mt-0.5"> {t("CANCELLED")} {it.cancelReason ? `: ${it.cancelReason}` : ''}</span>}
                    {!gone && it.modifiers && it.modifiers.length > 0 && (
                      <span className="block text-sm font-bold text-slate-800 pt-0.5">
                        {it.modifiers.map((m, i) => (
                          <span key={i} className="block break-words">• {m.optionName}</span>
                        ))}
                      </span>
                    )}
                    {!gone && it.specialInstructions && (
                      <span className={`mt-1 px-2 py-0.5 rounded-lg text-xs font-bold inline-flex items-start gap-1 border max-w-full ${allergy ? 'bg-rose-200 text-rose-900 border-rose-500' : 'bg-amber-100/80 text-amber-900 border-amber-300/60'}`}>
                        <AlertCircle className="w-3 h-3 shrink-0 mt-0.5" />
                        <span className="break-words min-w-0">{allergy ? 'ALLERGY / DIET: ' : ''}{it.specialInstructions}</span>
                      </span>
                    )}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        {ticketAllergy && !cancelled && (
          <p className="text-[11px] font-black text-rose-700 uppercase tracking-wide flex items-center gap-1"><AlertTriangle className="w-3 h-3" /> {t("Allergy or diet request on this ticket")} </p>
        )}
      </div>

      {/* FOOTER: one large primary action (item 11); Recall stays visible, not in the menu, on served tickets (item 12). */}
      <div className="kds-ticket-footer p-3 sm:p-4 bg-jaman-cream border-t border-jaman-border">
        {cancelled && (
          <button type="button" onClick={() => onDismiss(kot)} className={`${BTN} bg-rose-600 hover:bg-rose-700 text-white shadow-md`}>
            <Check className="w-5 h-5" /> {t("Got it: dismiss")} </button>
        )}

        {isPending && (
          <button type="button" onClick={() => onStart(kot)} className={`${BTN} bg-gradient-to-r from-amber-500 to-amber-600 text-white shadow-md shadow-amber-500/25`}>
            <Flame className="w-5 h-5" /> {t('Start Cooking')}
          </button>
        )}

        {isPreparing && (
          <button type="button" onClick={() => onAllReady(kot)} className={`${BTN} bg-gradient-to-r from-emerald-600 to-emerald-700 text-white shadow-md shadow-emerald-600/25`}>
            <Bell className="w-5 h-5" /> {t('All Dishes Ready')}
          </button>
        )}

        {isReady && (
          kitchenMayServe ? (
            <button type="button" onClick={() => onServe(kot)} className={`${BTN} bg-gradient-to-r from-jaman-navy to-jaman-darkBorder text-white shadow-md shadow-slate-900/20`}>
              <CheckCheck className="w-5 h-5 text-emerald-400" /> {t('Served')}
            </button>
          ) : (
            <div
              className="w-full min-w-0 min-h-[52px] rounded-xl font-extrabold text-sm uppercase tracking-wide flex items-center justify-center gap-2 bg-amber-50 border border-amber-300 text-amber-800"
              title="Only the captain who delivers this dish to the table marks it served"
            >
              <Bell className="w-5 h-5" /> {t("Waiting for captain")} </div>
          )
        )}

        {isServed && (
          <div className="flex items-center gap-2">
            <div className="flex-1 min-h-[52px] rounded-2xl bg-slate-100 text-slate-500 font-bold text-sm flex items-center justify-center gap-1.5">
              <Check className="w-5 h-5 text-emerald-700" /> {t('Served')}
            </div>
            <button type="button" onClick={() => onRecall(kot)} className={`${BTN} !w-auto shrink-0 whitespace-nowrap px-4 bg-white text-slate-700 border border-jaman-border hover:bg-slate-50`} title="Served by mistake? Bring the ticket back">
              <RotateCcw className="w-5 h-5" /> {t("Recall")} </button>
          </div>
        )}
      </div>
    </article>
  );
};
