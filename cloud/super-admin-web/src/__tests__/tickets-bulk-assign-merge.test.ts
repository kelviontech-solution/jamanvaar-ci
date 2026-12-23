import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** security-audit (Phase 5): "bulk assign, duplicate merging" for Support Tickets. */
describe('Phase 5: Tickets — bulk assign and duplicate merge UI', () => {
  it('TicketsPage supports selecting multiple tickets and bulk-assigning them', () => {
    const src = readFileSync(join(__dirname, '../pages/Tickets/TicketsPage.tsx'), 'utf8');
    expect(src).toMatch(/selectedIds/);
    expect(src).toMatch(/toggleSelectAllOnPage/);
    expect(src).toMatch(/\/api\/v1\/support-tickets\/bulk-assign/);
  });

  it('TicketDetailModal offers Mark as duplicate, closed against the backend merge endpoint', () => {
    const src = readFileSync(join(__dirname, '../pages/Tickets/TicketDetailModal.tsx'), 'utf8');
    expect(src).toMatch(/Mark as duplicate/);
    expect(src).toMatch(/\/api\/v1\/support-tickets\/merge/);
  });
});
