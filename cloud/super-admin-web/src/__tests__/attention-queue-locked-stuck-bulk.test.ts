import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * security-audit (Phase 5): home screen led by locked terminals/overdue tickets/stuck payments,
 * with a bulk action. Support tickets and restaurant health already led the dashboard; this
 * adds locked terminals and stuck payments (merging two distinct "stuck" signals), plus bulk
 * reassignment of tickets instead of one at a time.
 */
describe('Phase 5: AttentionQueue — locked terminals, stuck payments, bulk assign', () => {
  const src = readFileSync(join(__dirname, '../pages/Dashboard/AttentionQueue.tsx'), 'utf8');

  it('shows locked terminals with an Unlock action, gated by write permission', () => {
    expect(src).toMatch(/Locked terminals/);
    expect(src).toMatch(/\/api\/v1\/devices\/\$\{id\}\/unlock/);
    expect(src).toMatch(/canUnlock=can\('devices','write'\)/);
  });

  it('shows stuck payments merging stale-pending and unfulfilled-after-payment', () => {
    expect(src).toMatch(/Stuck payments/);
    expect(src).toMatch(/\/api\/v1\/payments\/stale-pending/);
    expect(src).toMatch(/\/api\/v1\/payments\/attention/);
  });

  it('supports bulk-reassigning selected tickets', () => {
    expect(src).toMatch(/\/api\/v1\/support-tickets\/bulk-assign/);
    expect(src).toMatch(/canAssign=can\('support','write'\)/);
  });
});
