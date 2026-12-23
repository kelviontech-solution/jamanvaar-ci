import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * security-audit: the Sync Conflict Inspector used to show two raw JSON blobs side by side with
 * no field-level diff, applied "Cloud Wins"/"Local Wins" on a single click with no confirmation,
 * and let an operator type ANY JSON shape into a free-form textarea as the "merged" record
 * (including keys that existed in neither version), which was then written straight to the
 * stored entity. Fixed to show a per-field diff, require explicit confirmation before applying
 * any strategy, and restrict manual merging to choosing local-or-cloud per differing field only.
 */
describe('SyncMonitorPage: conflict resolution is diffed, confirmed, and field-restricted', () => {
  const src = readFileSync(join(__dirname, '../pages/SyncMonitor/SyncMonitorPage.tsx'), 'utf8');

  it('computes a field-level diff instead of showing raw JSON side by side', () => {
    expect(src).toMatch(/function diffFields\(/);
    expect(src).not.toMatch(/JSON\.stringify\(selectedConflict\.localVersion/);
    expect(src).not.toMatch(/JSON\.stringify\(selectedConflict\.cloudVersion/);
  });

  it('requires an explicit confirm before applying any resolution strategy', () => {
    const start = src.indexOf('async function handleResolveConflict');
    const block = src.slice(start, start + 1600);
    expect(block).toMatch(/await confirm\(\{/);
    expect(block).toMatch(/if \(!\(await confirm\(\{[\s\S]*?\}\)\)\) return;/);
  });

  it('has no free-form JSON textarea for the merged record', () => {
    expect(src).not.toMatch(/<textarea/);
    expect(src).not.toMatch(/mergedVersionText/);
    expect(src).not.toMatch(/JSON\.parse\(mergedVersionText\)/);
  });

  it('a manual merge is built only from the known differing fields, never arbitrary input', () => {
    const start = src.indexOf('async function handleResolveConflict');
    const block = src.slice(start, start + 900);
    expect(block).toMatch(/fields\.filter\(\(f\) => fieldChoices\[f\] === 'local'\)/);
    expect(block).toMatch(/\{ \.\.\.cloud, \.\.\.Object\.fromEntries/);
  });

  it('renders the confirm dialog host so confirm() actually shows a UI', () => {
    expect(src).toMatch(/\{confirmDialog\}/);
  });
});
