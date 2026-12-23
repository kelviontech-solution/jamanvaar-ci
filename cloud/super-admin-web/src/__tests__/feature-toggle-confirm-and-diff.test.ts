import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * security-audit: Activate/Deactivate and the rollout % Save button applied immediately on click,
 * with no confirmation and no old->new value shown. Both now confirm first, stating the old and
 * new value and an honest note about whether this feature has real enforcement wired at all
 * (most features besides QR ordering's capability flags are catalog bookkeeping only today).
 */
describe('FeatureCatalogPage: feature toggles confirm and show old -> new before saving', () => {
  const src = readFileSync(join(__dirname, '../pages/FeatureCatalog/FeatureCatalogPage.tsx'), 'utf8');

  it('toggleActive confirms and states the old and new isActive value', () => {
    const start = src.indexOf('async function toggleActive');
    const block = src.slice(start, start + 700);
    expect(block).toMatch(/await confirm\(\{/);
    expect(block).toMatch(/isActive changes from \$\{feature\.isActive\} to \$\{next\}/);
  });

  it('saveRollout confirms and states the old and new percent', () => {
    const start = src.indexOf('async function saveRollout');
    const block = src.slice(start, start + 700);
    expect(block).toMatch(/await confirm\(\{/);
    expect(block).toMatch(/rolloutPercent changes from \$\{feature\.rolloutPercent\}% to \$\{rounded\}%/);
  });

  it('is honest that enforcement is not universal', () => {
    expect(src).toMatch(/not yet wired to a real enforcement check for most features/);
  });

  it('renders the confirm dialog host', () => {
    expect(src).toMatch(/\{confirmDialog\}/);
  });
});
