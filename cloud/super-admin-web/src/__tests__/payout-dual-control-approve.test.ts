import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** security-audit (Phase 5): "dual-control approval for large payouts". */
describe('Phase 5: Payouts — Approve action (dual control)', () => {
  const src = readFileSync(join(__dirname, '../pages/Payouts/PayoutsListPage.tsx'), 'utf8');

  it('offers an Approve action for a PENDING payout, calling the approve endpoint', () => {
    expect(src).toMatch(/p\.status === 'PENDING' && \(/);
    expect(src).toMatch(/\/api\/v1\/payments\/payouts\/\$\{modal\.payout\.id\}\/approve/);
  });

  it('explains that a different admin still needs to mark it paid', () => {
    expect(src).toMatch(/A different admin will still need to mark it paid/);
  });
});
