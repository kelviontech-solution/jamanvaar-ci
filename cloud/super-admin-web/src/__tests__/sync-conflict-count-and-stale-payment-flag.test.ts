import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('SyncMonitorPage: the conflict tab label uses the real total, not the capped rows array', () => {
  const src = readFileSync(join(__dirname, '../pages/SyncMonitor/SyncMonitorPage.tsx'), 'utf8');

  it('reads the conflicts endpoint as {rows, total, truncated}, not a bare array', () => {
    expect(src).toMatch(/rows: SyncConflict\[\]; total: number; truncated: boolean/);
    expect(src).toMatch(/setConflicts\(c\.rows\)/);
  });

  it('the tab label and the KPI tile both use the real total (metrics.pendingConflicts)', () => {
    expect(src).not.toMatch(/conflicts\.filter\(\(c\) => c\.resolution === 'PENDING'\)\.length/);
    expect(src).toMatch(/Sync Conflict Inspector \(\{metrics\?\.pendingConflicts/);
  });

  it('shows a truncation notice when the rows array is incomplete', () => {
    expect(src).toMatch(/conflictsTruncated/);
  });
});

describe('RestaurantDetailPage: a stale pending payment is flagged, not silently expired', () => {
  const src = readFileSync(join(__dirname, '../pages/Restaurants/RestaurantDetailPage.tsx'), 'utf8');

  it('flags CREATED/PENDING/AUTHORIZED payments older than 24h without changing their status', () => {
    const start = src.indexOf('function isStalePending');
    expect(start).toBeGreaterThan(-1);
    const block = src.slice(start, start + 400);
    expect(block).toMatch(/'CREATED', 'PENDING', 'AUTHORIZED'/);
    expect(src).not.toMatch(/paymentTransaction\.update/);
  });

  it('renders the stale flag next to the status badge', () => {
    expect(src).toMatch(/isStalePending\(p\) &&/);
    expect(src).toMatch(/Stale — never resolved since/);
  });
});
