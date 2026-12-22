import React from 'react';
import { SettingsPageHeader } from '@jamanvaar/ui';
import {
  GraduationCap,
  LayoutGrid,
  UtensilsCrossed,
  ChefHat,
  Banknote,
  CheckCircle2,
  Receipt,
  ShoppingBag,
  Users,
  Clock
} from 'lucide-react';

/**
 * Replaces the old interactive "practice sandbox" (an abstract ₹100-dish counter with no real
 * screenshots or real button names) — confusing to a first-day cashier rather than teaching them
 * anything about the actual app. This is a plain, illustrated walkthrough of the real five steps
 * every bill follows, in the real app's own words, plus a one-line map of where everything else
 * lives. Nothing here is interactive or simulated; it is read-only, so there is nothing to get
 * wrong while reading it.
 */
const ORDER_STEPS: Array<{ icon: React.ElementType; title: string; detail: string }> = [
  { icon: LayoutGrid, title: '1. Pick where the order is for', detail: 'Tap a table on Floor & Tables — or Takeaway, Delivery or Token if the guest isn\u2019t sitting down.' },
  { icon: UtensilsCrossed, title: '2. Tap dishes to add them', detail: 'On Billing / Menu, tap a dish to add it. Tap it again to add one more.' },
  { icon: ChefHat, title: '3. Send it to the kitchen', detail: 'Tap "Send KOT" — the kitchen screen gets the ticket right away. Skip this with "Instant Bill" for a quick takeaway sale.' },
  { icon: Banknote, title: '4. Collect the payment', detail: 'When the guest is ready to pay, tap "Collect" and choose Cash, UPI or Card.' },
  { icon: CheckCircle2, title: '5. Done', detail: 'The bill is saved and the table is free again. It shows up in Bills & Invoices any time.' }
];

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
        description="How a bill actually works in this app, in five steps — read this once before your first shift."
        icon={<GraduationCap className="w-6 h-6 text-jaman-saffronText" aria-hidden="true" />}
      />

      <div>
        <h3 className="text-sm font-black text-jaman-navy uppercase tracking-wide mb-3">How to take an order</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          {ORDER_STEPS.map((step) => {
            const Icon = step.icon;
            return (
              <div key={step.title} className="bg-white border border-jaman-border rounded-2xl p-4 flex flex-col items-start gap-3 shadow-2xs">
                <div className="w-12 h-12 rounded-full bg-[#FFF2E8] flex items-center justify-center shrink-0">
                  <Icon className="w-6 h-6 text-jaman-saffronText" aria-hidden="true" />
                </div>
                <div>
                  <div className="font-extrabold text-sm text-jaman-navy">{step.title}</div>
                  <div className="text-xs text-slate-600 mt-1 leading-relaxed">{step.detail}</div>
                </div>
              </div>
            );
          })}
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
