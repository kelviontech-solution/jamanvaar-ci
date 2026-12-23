import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * security-audit: a deleted restaurant's subscription still listed with Renew and Change Tier
 * fully clickable, since the list never even selected restaurant.deletedAt. Both actions are now
 * hidden once it's set.
 */
describe('SubscriptionsListPage: Renew/Change Tier are hidden for a deleted restaurant', () => {
  const src = readFileSync(join(__dirname, '../pages/Subscriptions/SubscriptionsListPage.tsx'), 'utf8');

  it('wraps Renew and Change Tier in a !deletedAt guard', () => {
    const start = src.indexOf('<div className="row-actions">');
    const block = src.slice(start, start + 600);
    expect(block).toMatch(/\{!s\.restaurant\.deletedAt && \(/);
    expect(block).toMatch(/Renew/);
    expect(block).toMatch(/Change Tier/);
  });
});
