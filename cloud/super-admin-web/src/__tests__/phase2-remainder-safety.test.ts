import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * security-audit, Phase 2 remainder:
 * - Run EOD batch now applied immediately with no preview of what it would claim.
 * - The platform default commission change showed no old/new value or affected-restaurant count.
 * - Offline extensions defaulted to the widest scope (every branch) with no device-level option
 *   and no extra confirmation for a wide and/or long grant.
 */
describe('Phase 2 remainder: EOD preview, commission diff, offline-extension scoping', () => {
  it('Run EOD batch confirms first and previews what it would claim', () => {
    const src = readFileSync(join(__dirname, '../pages/Payouts/PayoutsListPage.tsx'), 'utf8');
    const start = src.indexOf('async function handleRunEod');
    const block = src.slice(start, start + 900);
    expect(block).toMatch(/await confirm\(\{/);
    expect(block).toMatch(/READY_FOR_NEXT_BATCH/);
  });

  it('the platform default commission prompt states the old and new value and the affected count', () => {
    const src = readFileSync(join(__dirname, '../pages/PaymentConnections/PaymentConnectionsListPage.tsx'), 'utf8');
    const start = src.indexOf('async function handleSaveDefaultCommission');
    const block = src.slice(start, start + 1200);
    expect(block).toMatch(/commissionOverrideBps === null/);
    expect(block).toMatch(/changes from \$\{oldPercent/);
  });

  it('offline extensions offer a device-level scope and default away from the widest option', () => {
    const src = readFileSync(join(__dirname, '../pages/OfflinePolicy/OfflinePolicyPage.tsx'), 'utf8');
    expect(src).toMatch(/One terminal \(narrowest — recommended\)/);
    expect(src).toMatch(/restaurantDevices\.map/);
  });

  it('a wide or long offline extension requires an extra typed-style confirmation', () => {
    const src = readFileSync(join(__dirname, '../pages/OfflinePolicy/OfflinePolicyPage.tsx'), 'utf8');
    const start = src.indexOf('async function handleGrantExtension');
    const block = src.slice(start, start + 1200);
    expect(block).toMatch(/const isWide = !targetDeviceId && !targetBranchId;/);
    expect(block).toMatch(/const isLong = days >= 30;/);
    expect(block).toMatch(/if \(isWide \|\| isLong\) \{/);
    expect(block).toMatch(/await confirm\(\{/);
  });
});
