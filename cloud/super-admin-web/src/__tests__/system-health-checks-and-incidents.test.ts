import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * security-audit (Phase 5): "health checks/alerts for payments/sync/jobs/disk, auto-open
 * incidents". Also pins a real crash this change would otherwise introduce: a SYSTEM-opened
 * incident has createdBy: null, and IncidentsPage used to read `inc.createdBy.fullName`
 * unconditionally.
 */
describe('Phase 5: system health checks grid + incidents null-safety', () => {
  it('SystemHealthPage renders the checks array and can trigger run-checks', () => {
    const src = readFileSync(join(__dirname, '../pages/SystemHealth/SystemHealthPage.tsx'), 'utf8');
    expect(src).toMatch(/health\.checks\.map/);
    expect(src).toMatch(/\/api\/v1\/platform\/system-health\/run-checks/);
  });

  it('IncidentsPage never dereferences createdBy without a null check', () => {
    const src = readFileSync(join(__dirname, '../pages/Incidents/IncidentsPage.tsx'), 'utf8');
    expect(src).not.toMatch(/inc\.createdBy\.fullName/);
    expect(src).toMatch(/inc\.createdBy\?\.fullName/);
    expect(src).toMatch(/Auto-detected/);
  });
});
