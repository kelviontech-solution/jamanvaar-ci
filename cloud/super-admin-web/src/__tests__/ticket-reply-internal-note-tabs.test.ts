import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * security-audit: a single checkbox toggled whether a composed message went to the restaurant or
 * stayed an internal note, with no reset between modes -- typing in one mode then flipping the
 * checkbox (or forgetting to) could post a reply/note in the wrong place. Replaced with two
 * explicit tabs that clear the draft when switched, so nothing composed for one audience can be
 * sent to the other.
 */
describe('TicketThread: Reply/Internal note are separate tabs, not a silent checkbox', () => {
  const src = readFileSync(join(__dirname, '../pages/Tickets/TicketThread.tsx'), 'utf8');

  it('has no plain checkbox toggling internal visibility', () => {
    expect(src).not.toMatch(/<input type="checkbox" checked=\{internal\}/);
  });

  it('has two explicit, labeled tabs', () => {
    expect(src).toMatch(/role="tab"/);
    expect(src).toMatch(/Reply to restaurant/);
    expect(src).toMatch(/Internal note/);
  });

  it('switching tabs clears the draft so it cannot carry over to the other audience', () => {
    const start = src.indexOf('role="tablist"');
    const block = src.slice(start, start + 1400);
    expect(block).toMatch(/setInternal\(false\); setBody\(''\)/);
    expect(block).toMatch(/setInternal\(true\); setBody\(''\)/);
  });

  it('still posts with the internal flag the real API expects', () => {
    expect(src).toMatch(/body: body\.trim\(\), internal/);
  });
});
