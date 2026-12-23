import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * security-audit (Phase 5): "bulk notify/update" for devices -- an operator could only issue
 * a command (sync/update-check/cache-clear/etc) to one terminal at a time, via its own MDM page.
 * Also: APP_UPDATE existed as a DeviceCommandType in the schema/types but was never exposed in
 * any dropdown, single-device or bulk.
 */
describe('Phase 5: bulk device commands + exposing APP_UPDATE', () => {
  const listSrc = readFileSync(join(__dirname, '../pages/Devices/DevicesListPage.tsx'), 'utf8');
  const detailSrc = readFileSync(join(__dirname, '../pages/Devices/DeviceDetailPage.tsx'), 'utf8');

  it('the fleet list supports selecting multiple terminals and dispatching one command to all of them', () => {
    expect(listSrc).toMatch(/selectedIds/);
    expect(listSrc).toMatch(/toggleSelectAllOnPage/);
    expect(listSrc).toMatch(/handleBulkCommand/);
    expect(listSrc).toMatch(/\/commands`, \{ commandType: bulkCommand/);
  });

  it('bulk dispatch requires a reason before it can be sent', () => {
    expect(listSrc).toMatch(/disabled=\{bulkPending \|\| !bulkReason\.trim\(\)\}/);
  });

  it('APP_UPDATE is now selectable both in bulk and on a single device', () => {
    expect(listSrc).toMatch(/<option value="APP_UPDATE">Check for app update<\/option>/);
    expect(detailSrc).toMatch(/<option value="APP_UPDATE">Check For App Update<\/option>/);
  });
});
