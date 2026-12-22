import React from 'react';
import { StaffPracticePanel, SettingsPageHeader } from '@jamanvaar/ui';
import { GraduationCap } from 'lucide-react';

/**
 * A new cashier's practice run-through of the real order lifecycle (Menu -> Orders -> Cooking ->
 * Served -> Collect -> Done), with no real order, payment, stock change or printing — safe to hand
 * someone on their first day. Used to sit wedged above the real Settings page as a collapsed
 * accordion, easy to mistake for a broken/stray widget; it's a first-class tab now.
 */
export const PosTrainingView: React.FC = () => {
  return (
    <div className="flex-1 flex flex-col h-full bg-jaman-cream p-4 sm:p-6 overflow-y-auto select-none space-y-5">
      <SettingsPageHeader
        title="Staff Training"
        description="A safe practice run of a real order, start to finish — nothing here touches real sales, stock, payments or printing. Good for a new cashier's first day, or a refresher any time."
        icon={<GraduationCap className="w-6 h-6 text-jaman-saffronText" aria-hidden="true" />}
      />
      <StaffPracticePanel defaultOpen />
    </div>
  );
};

export default PosTrainingView;
