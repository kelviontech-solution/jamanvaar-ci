import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** security-audit (Phase 5): "payment reminders" -- a manual follow-up an operator can send
 *  for an invoice that's ignored the one automatic dunning email. */
describe('Phase 5: Billing — manual Send Payment Reminder', () => {
  const src = readFileSync(join(__dirname, '../pages/Billing/BillingPage.tsx'), 'utf8');

  it('calls the send-reminder endpoint', () => {
    expect(src).toMatch(/\/api\/v1\/invoices\/\$\{invoice\.id\}\/send-reminder/);
  });

  it('is offered only for an invoice that is not already paid', () => {
    expect(src).toMatch(/\{!isPaid && \(\s*<button\s*\n\s*type="button"\s*\n\s*onClick=\{\(\) => handleSendReminder\(inv\)\}/);
  });
});
