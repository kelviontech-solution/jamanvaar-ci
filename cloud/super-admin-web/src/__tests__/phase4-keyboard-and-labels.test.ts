import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * security-audit: "keyboard-openable rows" and "label every icon button" findings.
 * The ticket list row was the only clickable <tr> in the app with no keyboard path;
 * these four icon-only buttons rendered with no accessible name at all.
 */
describe('Phase 4: keyboard-openable rows and icon-button labels', () => {
  it('the clickable ticket row is keyboard-operable', () => {
    const src = readFileSync(join(__dirname, '../pages/Tickets/TicketsPage.tsx'), 'utf8');
    expect(src).toMatch(/tabIndex=\{0\}/);
    expect(src).toMatch(/role="button"/);
    expect(src).toMatch(/onKeyDown=\{/);
  });

  it('EditRestaurantModal close button has an accessible name', () => {
    const src = readFileSync(join(__dirname, '../pages/Restaurants/EditRestaurantModal.tsx'), 'utf8');
    expect(src).toMatch(/className="modal-close" onClick=\{onClose\} aria-label="Close"/);
  });

  it('BranchesListPage clear-search button has an accessible name', () => {
    const src = readFileSync(join(__dirname, '../pages/Branches/BranchesListPage.tsx'), 'utf8');
    expect(src).toMatch(/onClick=\{\(\) => setSearch\(''\)\}\s*\n\s*title="Clear search"\s*\n\s*aria-label="Clear search"/);
  });

  it('MasterCatalogPage category Edit/Delete buttons have accessible names', () => {
    const src = readFileSync(join(__dirname, '../pages/Catalog/MasterCatalogPage.tsx'), 'utf8');
    expect(src).toMatch(/title="Edit category"/);
    expect(src).toMatch(/title="Delete category"/);
  });
});
