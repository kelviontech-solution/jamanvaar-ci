import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * security-audit (Phase 5): notifications were a flat list with no restaurant grouping, no
 * way to acknowledge "I've seen this, remind me later" (snooze), and no way for a resolved
 * condition to ever leave the list on its own.
 */
describe('Phase 5: notifications grouped by restaurant, with resolve/snooze', () => {
  const src = readFileSync(join(__dirname, '../pages/Notifications/NotificationsPage.tsx'), 'utf8');

  it('groups the list by restaurant (falling back to Platform-wide)', () => {
    expect(src).toMatch(/function groupByRestaurant/);
    expect(src).toMatch(/'Platform-wide'/);
  });

  it('offers a snooze action per notification, and an "include resolved" history toggle', () => {
    expect(src).toMatch(/\/snooze`, \{ days \}\)/);
    expect(src).toMatch(/Include resolved \(history\)/);
    expect(src).toMatch(/includeResolved: showResolved \? 'true' : ''/);
  });

  it('shows a distinct Resolved badge instead of the type badge once resolved', () => {
    expect(src).toMatch(/n\.resolvedAt \? 'Resolved' : TYPE_LABELS\[n\.type\] \?\? n\.type/);
  });
});
