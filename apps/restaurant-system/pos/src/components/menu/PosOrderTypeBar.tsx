import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { Bike, ShoppingBag, Ticket, Utensils } from 'lucide-react';
import { Modal, useStaffLanguage } from '@jamanvaar/ui';
import { OrderType } from '@jamanvaar/types';
import { usePosStore } from '../../store/posStore';

const ORDER_TYPES: { id: OrderType; label: string; icon: React.ElementType }[] = [
  { id: 'DINE_IN', label: 'Dine-In', icon: Utensils },
  { id: 'TAKEAWAY', label: 'Takeaway', icon: ShoppingBag },
  { id: 'DELIVERY', label: 'Delivery', icon: Bike },
  { id: 'TOKEN_QR', label: 'Token', icon: Ticket }
];

/** How this order is served. Lives above the dishes, and asks before unsent dishes are left behind. */
export function PosOrderTypeBar({ disabled = false }: { disabled?: boolean }) {
  const { t: tr } = useStaffLanguage();
  const { orderType, setOrderType, selectedTable, cart } = usePosStore();
  // The order type the cashier asked for while this bill still had dishes not sent to the kitchen.
  const [pendingType, setPendingType] = useState<OrderType | null>(null);
  const unsentCount = cart.items.reduce((n, ci) => n + Math.max(0, ci.quantity - (ci.kotSentQty || 0)), 0);
  const chooseOrderType = (type: OrderType) => {
    const result = setOrderType(type);
    if (!result.ok && result.needsUnsentChoice) setPendingType(type);
  };
  const finishTypeChange = (unsent: 'SAVE' | 'DISCARD') => {
    if (pendingType) setOrderType(pendingType, unsent);
    setPendingType(null);
  };

  return (
    <>
      <div role="group" aria-label={tr('Order type')} className="flex items-stretch gap-4 min-w-0">
        {ORDER_TYPES.map((t) => {
          const active = orderType === t.id;
          return (
            <button
              key={t.id}
              type="button"
              disabled={disabled}
              aria-pressed={active}
              onClick={() => chooseOrderType(t.id)}
              className={`h-11 border-b-2 text-sm font-semibold flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-40 ${
                active ? 'border-jaman-saffron text-jaman-navy' : 'border-transparent text-slate-500 hover:text-jaman-navy'
              }`}
            >
              <t.icon className={`w-4 h-4 shrink-0 ${active ? 'text-jaman-saffronText' : ''}`} aria-hidden="true" />
              {tr(t.label)}
            </button>
          );
        })}
      </div>
      {pendingType && createPortal(
        <Modal isOpen onClose={() => setPendingType(null)} title={tr('Dishes not sent to the kitchen')} maxWidth="sm">
          <p className="text-sm text-slate-700">
            {selectedTable ? `${tr('Table')} ${selectedTable.tableNumber}` : tr('This bill')} {tr('has')} {unsentCount} {unsentCount === 1 ? tr('dish') : tr('dishes')} {tr('not sent yet. Dishes already sent stay with this bill either way.')}
          </p>
          <div className="mt-4 flex flex-col gap-2">
            <button type="button" onClick={() => finishTypeChange('SAVE')} className="min-h-11 rounded-xl bg-jaman-saffron hover:bg-[#C95A12] text-white font-bold text-sm">
              {selectedTable ? `${tr('Save them with Table')} ${selectedTable.tableNumber}` : tr('Save them with this bill')}
            </button>
            <button type="button" onClick={() => finishTypeChange('DISCARD')} className="min-h-11 rounded-xl border border-rose-300 text-rose-700 hover:bg-rose-50 font-bold text-sm">{tr('Discard the unsent dishes')}</button>
            <button type="button" onClick={() => setPendingType(null)} className="min-h-11 rounded-xl border border-jaman-border text-jaman-navy font-bold text-sm">{tr('Cancel, keep this order')}</button>
          </div>
        </Modal>,
        document.body
      )}
    </>
  );
}
