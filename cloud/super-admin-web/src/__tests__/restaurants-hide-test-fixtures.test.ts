import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * security-audit (Phase 5): "separate test tenants, random restaurant IDs". Restaurant ID
 * generation was already verified correct (a real crypto-random code with a collision-retry
 * loop when no mobile number is given -- see restaurants.service.ts createRestaurant()); the
 * real gap was no way to tell a test tenant apart from a real one in the list that manages
 * them. Every e2e fixture in this codebase (125+ spec files) names its restaurants "TEST ..."
 * by convention, the same one Plans' excludeTestFixtures already relies on.
 */
describe('Phase 5: Restaurants — Hide test fixtures toggle', () => {
  const src = readFileSync(join(__dirname, '../pages/Restaurants/RestaurantsListPage.tsx'), 'utf8');

  it('filters out TEST-prefixed restaurants when the toggle is on', () => {
    expect(src).toMatch(/if \(hideTestFixtures && r\.name\.startsWith\('TEST '\)\) return false;/);
  });

  it('defaults to off, so the page an operator uses to find and delete a test restaurant still shows it by default', () => {
    expect(src).toMatch(/useState\(false\)/);
    expect(src).toMatch(/Hide test fixtures/);
  });
});
