import { useStaffLanguage } from '@jamanvaar/ui';
import React, { useEffect } from 'react';
import { usePosStore } from '../../store/posStore';
import { PosOrderTypeBar } from '../menu/PosOrderTypeBar';
import { PosOperationalShortcuts } from '../layout/PosOperationalShortcuts';
import { PosTableGrid } from './PosTablePickerModal';

/**
 * Step one of a dine-in bill: choose the table before any dish is picked. It fills the whole
 * billing workspace; choosing a table (or switching to a takeaway-style order) reveals the menu.
 */
export const PosTableSelectionScreen: React.FC = () => {
  const { t: tr } = useStaffLanguage();
  const { setActiveTab, floorNotice, setFloorNotice } = usePosStore() as any;

  useEffect(() => {
    if (!floorNotice) return;
    const timer = setTimeout(() => setFloorNotice(null), 6000);
    return () => clearTimeout(timer);
  }, [floorNotice, setFloorNotice]);

  return (
    <div className="flex-1 flex flex-col min-w-0 bg-white rounded-2xl border border-jaman-border overflow-hidden" data-testid="pos-table-selection">
      <div className="px-3 border-b border-jaman-border flex flex-wrap items-center justify-between gap-x-3 shrink-0">
        <h1 className="sr-only">{tr('Select a table')}</h1>
        <PosOrderTypeBar />
        <div className="flex items-center gap-2 ml-auto">
          <button
            type="button"
            onClick={() => setActiveTab('TABLES')}
            className="h-9 px-2 text-xs font-semibold text-slate-700 hover:text-jaman-saffronText underline cursor-pointer"
          >
            {tr('Full floor plan')}
          </button>
          <PosOperationalShortcuts />
        </div>
      </div>
      {floorNotice && (
        <div role="status" className="mx-3 mt-2 shrink-0 rounded-xl border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-800 flex items-center justify-between gap-3">
          <span>{floorNotice}</span>
          <button type="button" onClick={() => setFloorNotice(null)} className="underline cursor-pointer shrink-0">{tr('Dismiss')}</button>
        </div>
      )}
      <div className="flex-1 overflow-y-auto p-3">
        <PosTableGrid large />
      </div>
    </div>
  );
};
