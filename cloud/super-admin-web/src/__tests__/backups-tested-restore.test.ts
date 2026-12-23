import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** security-audit (Phase 5): "off-site backups with tested restore" -- verify only ever proved
 *  the bytes were intact, never that the restore would actually apply. */
describe('Phase 5: Backups — Test Restore action', () => {
  const src = readFileSync(join(__dirname, '../pages/Backups/BackupsPage.tsx'), 'utf8');

  it('calls the test-restore endpoint', () => {
    expect(src).toMatch(/\/api\/v1\/platform\/backups\/\$\{backup\.id\}\/test-restore/);
  });

  it('is gated the same way as other write actions', () => {
    expect(src).toMatch(/disabled=\{testingRestoreId === b\.id \|\| !canWrite\}/);
  });
});
