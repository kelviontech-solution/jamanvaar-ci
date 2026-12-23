import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * security-audit: the Publish Release form defaulted its channel to STABLE -- every device on
 * that channel for the app would start downloading the new version as soon as the operator opened
 * the form and clicked Publish, with no extra confirmation. It now defaults to BETA (staged), and
 * choosing STABLE directly (skipping the already-separate Promote step) requires an explicit
 * confirmation naming the blast radius.
 */
describe('ApplicationsPage: publishing a release defaults to BETA, not STABLE', () => {
  const src = readFileSync(join(__dirname, '../pages/Applications/ApplicationsPage.tsx'), 'utf8');

  it('resets the publish form to BETA, not STABLE', () => {
    const start = src.indexOf('function openPublishModal');
    const block = src.slice(start, start + 900);
    expect(block).toMatch(/setNewChannel\('BETA'\)/);
    expect(block).not.toMatch(/setNewChannel\('STABLE'\)/);
  });

  it('requires an explicit confirmation before publishing straight to STABLE', () => {
    const start = src.indexOf('async function handlePublishRelease');
    const block = src.slice(start, start + 900);
    expect(block).toMatch(/newChannel === 'STABLE' && !\(await confirm\(\{/);
  });

  it('still requires a typed version number to publish', () => {
    expect(src).toMatch(/<label>Version Number \*<\/label>/);
  });
});
