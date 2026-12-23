import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * security-audit: "no colored bar for zero values" -- the mini bar charts floored every bar's
 * height at 15% so it stayed visible even for a tiny nonzero value, but that same floor applied
 * to a genuine zero too, so a month/category with no activity at all still drew a solid colored
 * pillar as if something had happened.
 */
describe('Mini bar charts draw a zero value as zero height, not a floored colored bar', () => {
  it('DashboardPage growth and revenue charts', () => {
    const src = readFileSync(join(__dirname, '../pages/Dashboard/DashboardPage.tsx'), 'utf8');
    expect(src).toMatch(/g\.count === 0 \? 0 : Math\.max\(15,/);
    expect(src).toMatch(/r\.revenue === 0 \? 0 : Math\.max\(15,/);
  });

  it('ReportsPage shared bar chart component', () => {
    const src = readFileSync(join(__dirname, '../pages/Reports/ReportsPage.tsx'), 'utf8');
    expect(src).toMatch(/d\.value === 0 \? 0 : Math\.max\(15,/);
  });
});
