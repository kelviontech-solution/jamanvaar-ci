import React from 'react';
import { SettingsPageHeader } from '@jamanvaar/ui';
import { GraduationCap, ShoppingBag, Receipt, Users, Clock } from 'lucide-react';
import { AnnotatedScreenshot } from './AnnotatedScreenshot';

/**
 * Real screenshots of this exact app (apps/restaurant-system/pos/public/training), with numbered
 * red markers on the actual buttons — not icons standing in for the idea of a button. Replaces an
 * earlier icon-card version that, while cleaner than the old interactive sandbox, still wasn't the
 * real app a new cashier was about to open.
 */
const WHERE_THINGS_ARE: Array<{ icon: React.ElementType; label: string; detail: string }> = [
  { icon: ShoppingBag, label: 'Live Orders', detail: 'Every order still being cooked or served, right now.' },
  { icon: Receipt, label: 'Bills & Invoices', detail: 'Every bill already collected, searchable any time.' },
  { icon: Users, label: 'Customers CRM', detail: 'Guest phone numbers, repeat visits and loyalty points.' },
  { icon: Clock, label: 'Shift & Cash', detail: 'Start/end a cash drawer shift and count the cash in it.' }
];

export const PosTrainingView: React.FC = () => {
  return (
    <div className="flex-1 flex flex-col h-full bg-jaman-cream p-4 sm:p-6 overflow-y-auto select-none space-y-6">
      <SettingsPageHeader
        title="Staff Training"
        description="How a bill actually works in this app, with real screens from this app — read this once before your first shift."
        icon={<GraduationCap className="w-6 h-6 text-jaman-saffronText" aria-hidden="true" />}
      />

      <div>
        <h3 className="text-sm font-black text-jaman-navy uppercase tracking-wide mb-3">Step 1 — Pick where the order is for</h3>
        <div className="max-w-3xl">
          <AnnotatedScreenshot
            src="/training/step1-pick-table.png"
            alt="The Tables screen, showing free tables to pick from"
            callouts={[{ xPercent: 77, yPercent: 45, label: 'Tap any FREE table (or Takeaway / Delivery / Token above, if the guest isn\u2019t sitting down)' }]}
          />
        </div>
      </div>

      <div>
        <h3 className="text-sm font-black text-jaman-navy uppercase tracking-wide mb-3">Steps 2–4 — Add dishes, send to kitchen, collect payment</h3>
        <div className="max-w-3xl">
          <AnnotatedScreenshot
            src="/training/step3-send-kot-and-pay.png"
            alt="The Billing screen for a table, showing the dish list and the Send KOT / Pay buttons"
            callouts={[
              { xPercent: 44, yPercent: 38, label: 'Dishes appear here — tap one to add it to this order' },
              { xPercent: 82.5, yPercent: 85.5, label: 'Send KOT — the kitchen gets the ticket right away' },
              { xPercent: 88, yPercent: 80, label: 'When the guest is ready, tap here to collect payment' }
            ]}
          />
        </div>
      </div>

      <div>
        <h3 className="text-sm font-black text-jaman-navy uppercase tracking-wide mb-3">Where to find things</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {WHERE_THINGS_ARE.map((item) => {
            const Icon = item.icon;
            return (
              <div key={item.label} className="bg-white border border-jaman-border rounded-2xl p-4 flex items-center gap-3 shadow-2xs">
                <div className="w-10 h-10 rounded-full bg-jaman-cream flex items-center justify-center shrink-0">
                  <Icon className="w-5 h-5 text-jaman-navy" aria-hidden="true" />
                </div>
                <div>
                  <div className="font-extrabold text-xs text-jaman-navy">{item.label}</div>
                  <div className="text-xs text-slate-600 mt-0.5">{item.detail}</div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 text-xs text-amber-900">
        <strong>Stuck on something real?</strong> Ask your manager, or tap <strong>JAMAN AI</strong> at the top of the screen and ask it
        in your own words — it knows this app.
      </div>
    </div>
  );
};

export default PosTrainingView;
