import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * security-audit: "menu names matching page titles" -- five sidebar entries led to a page whose
 * own <h1> used substantially different wording, so landing on it didn't visibly confirm it was
 * the right destination. Fixed each page's title to match its own menu entry (or, where the menu
 * name was itself misleading about what the feature does, fixed the menu entry instead).
 */
describe('Sidebar label and destination page title agree', () => {
  const nav = readFileSync(join(__dirname, '../layout/ProtectedLayout.tsx'), 'utf8');

  it('Devices', () => {
    expect(nav).toMatch(/to:'\/devices',label:'Devices',icon:Laptop2/);
    const src = readFileSync(join(__dirname, '../pages/Devices/DevicesListPage.tsx'), 'utf8');
    expect(src).toMatch(/<h1 className="page-title">Devices<\/h1>/);
  });

  it('Plans & included features', () => {
    expect(nav).toMatch(/label: 'Plans & included features'/);
    const src = readFileSync(join(__dirname, '../pages/Plans/PlansListPage.tsx'), 'utf8');
    expect(src).toMatch(/<h1 className="page-title">Plans & Included Features<\/h1>/);
  });

  it('Applications & Releases', () => {
    expect(nav).toMatch(/label: 'Applications & Releases'/);
    const src = readFileSync(join(__dirname, '../pages/Applications/ApplicationsPage.tsx'), 'utf8');
    expect(src).toMatch(/<h1 className="page-title">Applications & Releases<\/h1>/);
  });

  it('Sync & Conflict Monitor', () => {
    expect(nav).toMatch(/\{ to: '\/sync-monitor', label: 'Sync & Conflict Monitor', icon: Activity \}/);
    const src = readFileSync(join(__dirname, '../pages/SyncMonitor/SyncMonitorPage.tsx'), 'utf8');
    expect(src).toMatch(/<h1 className="page-title">Sync & Conflict Monitor<\/h1>/);
  });

  it('Restaurant Configuration Snapshots (the menu, not the page, was renamed -- "Sandboxes" overstated the feature)', () => {
    expect(nav).toMatch(/label: 'Restaurant Configuration Snapshots'/);
    expect(nav).not.toMatch(/label: 'Staging Sandboxes'/);
    const src = readFileSync(join(__dirname, '../pages/Sandboxes/SandboxesPage.tsx'), 'utf8');
    expect(src).toMatch(/<h1 className="page-title">Restaurant Configuration Snapshots<\/h1>/);
  });
});
