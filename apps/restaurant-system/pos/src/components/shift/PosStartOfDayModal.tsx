import { ModalBackdrop } from '@jamanvaar/ui';
import React, { useState } from 'react';
import { usePosStore } from '../../store/posStore';
import { ShiftRepository } from '@jamanvaar/database';
import { Sunrise, X } from 'lucide-react';

/**
 * POS audit "what can be better" #3: who's on duty is already known (the PIN that just
 * unlocked this terminal) -- the only thing left before billing can accept cash is an
 * opening float. This asks for it once, right after sign-in, instead of staff having to
 * separately discover Shift & Cash and click "Open Cashier Shift Now" before their first
 * cash sale. Dismissible, not a hard gate: UPI/card sales never needed a shift (Phase 4),
 * and a manager may genuinely want to defer it (e.g. floor duty before the till opens).
 */
export const PosStartOfDayModal: React.FC = () => {
  const { isStartOfDayModalOpen, setIsStartOfDayModalOpen, currentUser, posTerminalId, setActiveTab } = usePosStore();
  const [openingFloat, setOpeningFloat] = useState('0');
  const [error, setError] = useState('');

  if (!isStartOfDayModalOpen || !currentUser) return null;

  // A second sign-in (e.g. unlocking the terminal again) while a shift is already open
  // from the first one has nothing to ask -- close quietly rather than show a stale prompt.
  if (ShiftRepository.getActiveShift()) {
    setIsStartOfDayModalOpen(false);
    return null;
  }

  const handleStart = (e: React.FormEvent) => {
    e.preventDefault();
    const floatVal = parseFloat(openingFloat);
    if (!Number.isFinite(floatVal) || floatVal < 0) { setError('Enter a valid opening amount (0 or more).'); return; }
    try {
      ShiftRepository.openShift(currentUser.id, currentUser.fullName, floatVal, posTerminalId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not open the shift.');
      return;
    }
    setIsStartOfDayModalOpen(false);
  };

  return (
    <ModalBackdrop className="flex items-center justify-center p-4 select-none animate-in fade-in duration-150">
      <div className="bg-jaman-cream border border-jaman-border rounded-3xl max-w-sm w-full shadow-2xl overflow-hidden">
        <div className="bg-jaman-navy text-white p-5 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Sunrise className="w-5 h-5 text-jaman-saffronText" />
            <div>
              <h2 className="text-base font-bold text-white leading-tight">Start of Day</h2>
              <span className="text-xs text-slate-300">On duty: {currentUser.fullName}</span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setIsStartOfDayModalOpen(false)}
            className="p-2 rounded-xl bg-white/10 hover:bg-white/20 text-slate-200 cursor-pointer"
            aria-label="Skip for now"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleStart} className="p-5 space-y-4">
          <p className="text-xs text-slate-600">
            No cashier shift is open on this terminal yet. Count the starting cash drawer float and open one now
            — cash sales need it; UPI and card sales don't.
          </p>

          <div>
            <label htmlFor="start-of-day-float" className="text-xs font-bold text-slate-700 block mb-1">
              Opening Cash Float (₹) *
            </label>
            <input
              id="start-of-day-float"
              type="number"
              min="0"
              step="any"
              required
              autoFocus
              value={openingFloat}
              onChange={(e) => { setOpeningFloat(e.target.value); setError(''); }}
              placeholder="e.g. 2000"
              className="w-full bg-white border border-slate-300 rounded-xl px-3.5 py-2.5 text-sm font-mono font-bold text-jaman-navy focus:outline-none focus:border-jaman-saffron"
            />
            {error && <p className="text-xs font-semibold text-rose-700 mt-1.5">{error}</p>}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => { setIsStartOfDayModalOpen(false); setActiveTab('SHIFTS'); }}
              className="flex-1 h-11 rounded-xl border border-slate-300 text-slate-700 font-bold text-xs hover:bg-white cursor-pointer"
            >
              Skip for now
            </button>
            <button
              type="submit"
              className="flex-[2] h-11 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-xs uppercase tracking-wider shadow-md shadow-emerald-600/25 cursor-pointer"
            >
              Start Shift & Begin Billing
            </button>
          </div>
        </form>
      </div>
    </ModalBackdrop>
  );
};
