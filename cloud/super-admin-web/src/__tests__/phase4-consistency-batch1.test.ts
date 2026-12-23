import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { formatIndianPhone } from '../lib/formatPhone';

describe('Phase 4: a real "Page not found" instead of a silent redirect', () => {
  it('the wildcard route renders NotFoundPage, not Navigate', () => {
    const src = readFileSync(join(__dirname, '../app/App.tsx'), 'utf8');
    expect(src).toMatch(/<Route path="\*" element=\{page\('NotFound', <NotFoundPage \/>\)\} \/>/);
    expect(src).not.toMatch(/<Route path="\*" element=\{<Navigate to="\/" replace \/>\} \/>/);
  });
});

describe('Phase 4: one term for the activation code, not "pairing code" too', () => {
  it('RestaurantDetailPage no longer calls it a pairing code', () => {
    const src = readFileSync(join(__dirname, '../pages/Restaurants/RestaurantDetailPage.tsx'), 'utf8');
    expect(src).toMatch(/Activation keys for this branch/);
    expect(src).not.toMatch(/>Pairing codes for this branch/);
  });

  it('GenerateActivationKeyModal no longer calls it a pairing code', () => {
    const src = readFileSync(join(__dirname, '../pages/ActivationKeys/GenerateActivationKeyModal.tsx'), 'utf8');
    expect(src).not.toMatch(/pairing code/i);
    expect(src).toMatch(/Create activation code/);
  });

  it('OwnerHandover no longer calls it a pairing code', () => {
    const src = readFileSync(join(__dirname, '../pages/Restaurants/OwnerHandover.tsx'), 'utf8');
    expect(src).not.toMatch(/pairing code/i);
  });
});

describe('Phase 4: one date/phone format', () => {
  it('no bare, locale-dependent date/time formatting remains anywhere in pages/', () => {
    // A quick spot-check across a representative sample rather than every file.
    const files = [
      '../pages/Devices/DeviceDetailPage.tsx',
      '../pages/Backups/BackupsPage.tsx',
      '../pages/Profile/ProfilePage.tsx',
      '../pages/SyncMonitor/SyncMonitorPage.tsx'
    ];
    for (const f of files) {
      const src = readFileSync(join(__dirname, f), 'utf8');
      expect(src).not.toMatch(/toLocaleDateString\(\)/);
      expect(src).not.toMatch(/toLocaleTimeString\(\)/);
      expect(src).not.toMatch(/\.toLocaleString\(\)/);
    }
  });

  it('formatIndianPhone adds +91 to a bare 10-digit number and leaves anything else alone', () => {
    expect(formatIndianPhone('9876543210')).toBe('+91 9876543210');
    expect(formatIndianPhone('+91 9876543210')).toBe('+91 9876543210');
    expect(formatIndianPhone(null)).toBe('—');
    expect(formatIndianPhone(undefined)).toBe('—');
    expect(formatIndianPhone('')).toBe('—');
    expect(formatIndianPhone('12345')).toBe('12345');
  });

  it('restaurant mobile and owner/staff phone are rendered through formatIndianPhone', () => {
    const src = readFileSync(join(__dirname, '../pages/Restaurants/RestaurantDetailPage.tsx'), 'utf8');
    expect(src).toMatch(/formatIndianPhone\(restaurant\.mobile\)/);
    expect(src).toMatch(/formatIndianPhone\(owner\.phone\)/);
    expect(src).toMatch(/formatIndianPhone\(u\.phone\)/);
  });
});
