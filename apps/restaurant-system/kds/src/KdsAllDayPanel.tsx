import React from 'react';
import { X, ClipboardList } from 'lucide-react';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  dishes: Array<{ name: string; qty: number }>;
  stationName: string;
}

/**
 * Item 14: total quantity of every dish still owed across the board, summed across tickets so a
 * cook can batch -- the data is the same prepSummary() the thin "To cook" strip already uses, just
 * reachable as its own panel from any status tab (the strip only showed on Active/Cooking), and
 * readable at a glance instead of a horizontally-scrolling row of chips.
 */
export const KdsAllDayPanel: React.FC<Props> = ({ isOpen, onClose, dishes, stationName }) => {
  if (!isOpen) return null;
  const total = dishes.reduce((sum, d) => sum + d.qty, 0);
  return (
    <>
      <div className="fixed inset-0 bg-black/30 z-40" onClick={onClose} aria-hidden="true" />
      <div role="dialog" aria-modal="true" aria-label="All day dish totals" className="fixed inset-x-3 sm:inset-x-auto sm:right-5 top-16 sm:w-96 max-w-full bg-white rounded-3xl shadow-2xl z-50 border border-jaman-border overflow-hidden">
        <div className="bg-jaman-navy text-white px-4 py-3 flex items-center justify-between">
          <h2 className="font-black flex items-center gap-2"><ClipboardList className="w-5 h-5" /> All Day · {stationName}</h2>
          <button type="button" aria-label="Close all day panel" onClick={onClose} className="min-h-11 min-w-11 rounded-xl flex items-center justify-center hover:bg-white/10"><X className="w-5 h-5" /></button>
        </div>
        <div className="p-4 max-h-[60vh] overflow-y-auto">
          <p className="text-xs font-bold text-slate-500 uppercase mb-3">{total} dish{total === 1 ? '' : 'es'} still to cook</p>
          {dishes.length === 0 ? (
            <p className="text-sm text-slate-500">Nothing pending right now.</p>
          ) : (
            <ul className="space-y-1.5">
              {dishes.map((d) => (
                <li key={d.name} className="flex items-center justify-between gap-3 bg-jaman-cream border border-jaman-border rounded-2xl px-3 py-2.5">
                  <span className="font-bold text-jaman-navy text-sm break-words">{d.name}</span>
                  <span className="font-mono font-black text-lg text-jaman-saffronText shrink-0">{d.qty}×</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </>
  );
};
