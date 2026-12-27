import { useStaffLanguage } from '@jamanvaar/ui';
import { useEffect, useState } from 'react';
import { db } from '@jamanvaar/database';
import { usePosStore } from '../../store/posStore';
import { deviceFetch } from '../../cloud/cloudClient';
import { cashierSettings, saveCashierSettings, type CashierSettings } from '../../cashierSpeed';
import { PosOperationalShortcuts } from '../layout/PosOperationalShortcuts';
import { PosOrderTypeBar } from './PosOrderTypeBar';
/** Repeat-last-order and the cashier's favourite dishes. */
export function CashierQuickPicks() {
  const { t: tr } = useStaffLanguage();
  const [settings, setSettings] = useState(cashierSettings);
  const { quickAddOrCustomize, repeatLastOrder, cart } = usePosStore();
  useEffect(() => {
    let live = true;
    const load = async () => {
      try {
        const r = await deviceFetch('/api/v1/operations/device/cashier-settings');
        if (!r.ok) return;
        const data = await r.json();
        if (live) {
          saveCashierSettings(data.data as CashierSettings);
          setSettings(cashierSettings());
        }
      } catch {
        /* Cached settings support offline billing. */
      }
    };
    void load();
    const timer = setInterval(() => void load(), 60000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, []);
  const add = (id: string) => {
    const item = db.menuItems.find((i) => i.id === id && i.isAvailable !== false);
    if (item) quickAddOrCustomize(item);
  };
  return (
    <>
      <button
        type="button"
        disabled={cart.items.length > 0}
        className="h-9 shrink-0 whitespace-nowrap rounded-lg border border-jaman-border bg-white px-3 text-xs font-semibold text-jaman-navy hover:border-slate-400 disabled:opacity-40 disabled:hover:border-jaman-border"
        onClick={() => { repeatLastOrder(); }}
      >
        {tr('Repeat last order')}
      </button>
      {settings.favoriteItemIds.map((id) => {
        const item = db.menuItems.find((i) => i.id === id);
        return (
          item && (
            <button key={id} type="button" disabled={item.isAvailable === false} className="h-9 shrink-0 whitespace-nowrap rounded-lg border border-jaman-border bg-white px-3 text-xs font-medium text-jaman-navy hover:border-slate-400 disabled:opacity-40" onClick={() => add(id)}>
              {item.name}
            </button>
          )
        );
      })}
    </>
  );
}

/** The one toolbar above the dishes: how the order is served, and where else to go. */
export function CashierSpeedBar({ orderLocked = false }: { orderLocked?: boolean }) {
  return (
    <section className="shrink-0 flex flex-wrap items-center justify-between gap-x-3 border-b border-jaman-border text-sm">
      <PosOrderTypeBar disabled={orderLocked} />
      <PosOperationalShortcuts />
    </section>
  );
}
