import { LayoutGrid, ShoppingBag, UtensilsCrossed } from 'lucide-react';
import { useStaffLanguage } from '@jamanvaar/ui';
import { usePosStore } from '../../store/posStore';

/** The existing everyday-task actions, shared by the billing and other POS workspaces. */
export function PosOperationalShortcuts() {
  const { t } = useStaffLanguage();
  const { activeTab, orderType, selectedTable, cart, setActiveTab, setOrderInboxMode, showTablePicker } = usePosStore();
  // "Tables" is the billing table choice; the floor plan stays under "Floor & Tables" in the sidebar.
  const choosingTable = activeTab === 'MENU' && orderType === 'DINE_IN' && !selectedTable && cart.items.length === 0;
  const current = activeTab === 'MENU' ? (choosingTable ? 'TABLES' : 'MENU') : activeTab;
  return (
    <nav aria-label="Everyday tasks" className="flex flex-wrap items-center gap-1 max-w-full shrink-0">
      {([
        { id: 'MENU', label: 'Billing', icon: UtensilsCrossed },
        { id: 'ORDERS', label: 'Orders', icon: ShoppingBag },
        { id: 'TABLES', label: 'Tables', icon: LayoutGrid }
      ] as const).map(item => {
        const active = current === item.id;
        return (
        <button
          key={item.label} type="button"
          aria-current={active ? 'page' : undefined}
          onClick={() => {
            if (item.id === 'TABLES') { showTablePicker(); return; }
            setOrderInboxMode('ALL');
            setActiveTab(item.id);
          }}
          className={`min-h-10 rounded-xl px-2.5 text-xs font-bold flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors ${active ? 'bg-jaman-saffron/10 text-jaman-saffronText' : 'text-slate-600 hover:bg-white hover:text-jaman-navy'}`}
        >
          <item.icon size={18} className="shrink-0" aria-hidden="true" />
          {t(item.label)}
        </button>
        );
      })}
    </nav>
  );
}
