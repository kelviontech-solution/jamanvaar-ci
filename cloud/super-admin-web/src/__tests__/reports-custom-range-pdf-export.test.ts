import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** security-audit (Phase 5): "sales export (CSV/PDF) and custom date range" for Reports & Analytics. */
describe('Phase 5: Reports — custom date range and CSV/PDF export format', () => {
  const src = readFileSync(join(__dirname, '../pages/Reports/ReportsPage.tsx'), 'utf8');

  it('offers a custom date range with two date pickers', () => {
    expect(src).toMatch(/<option value="custom">Custom range…<\/option>/);
    expect(src).toMatch(/aria-label="From date"/);
    expect(src).toMatch(/aria-label="To date"/);
  });

  it('lets the operator choose CSV or PDF, and sends it to the export request', () => {
    expect(src).toMatch(/aria-label="Export format"/);
    expect(src).toMatch(/&format=\$\{exportFormat\}/);
  });
});
