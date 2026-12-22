import { describe, it, expect, beforeEach } from 'vitest';
import { db } from '../packages/database/src';
import { previewCustomerCsv, applyCustomerCsv } from '../packages/business/src/customer_csv';

/**
 * Customer CSV import (CRM completeness pass): CRM had export but no import. Mirrors the
 * preview/apply split already established for menu CSV import (menu_csv.ts) -- validate and
 * dedupe-check every row up front, then apply only once confirmed.
 */
describe('Customer CSV import', () => {
  beforeEach(() => {
    db.customerAccounts = [];
  });

  const HEADER = 'name,phone,email,address,tags,dob,anniversary,notes';
  // Builds one data row from exactly the 8 header columns, so a test never has to hand-count commas.
  const row = (name: string, phone: string, email = '', address = '', tags = '', dob = '', anniversary = '', notes = '') =>
    [name, phone, email, address, tags, dob, anniversary, notes].join(',');
  const csv = (rows: string[]) => [HEADER, ...rows].join('\r\n');

  it('imports valid rows as new customers', () => {
    const preview = previewCustomerCsv(csv([
      row('Ramesh Patel', '9876543210', 'ramesh@example.com', '"Satellite, Ahmedabad"', 'VIP;REGULAR', '1990-05-12', '2015-11-20', 'Prefers window table'),
      row('Priya Shah', '9123456780', '', '', 'REGULAR')
    ]));
    expect(preview.errors).toHaveLength(0);
    expect(preview.rows).toHaveLength(2);

    const result = applyCustomerCsv(preview);
    expect(result.customersCreated).toBe(2);
    expect(result.customersUpdated).toBe(0);
    expect(db.customerAccounts).toHaveLength(2);
    const ramesh = db.customerAccounts.find((c) => c.phone === '9876543210')!;
    expect(ramesh.name).toBe('Ramesh Patel');
    expect(ramesh.email).toBe('ramesh@example.com');
    expect(ramesh.tags).toEqual(['VIP', 'REGULAR']);
    expect(ramesh.dob).toBe('1990-05-12');
  });

  it('reports a bad row (invalid phone, missing name) without aborting the rest of the file', () => {
    const preview = previewCustomerCsv(csv([
      row('No Phone Guest', ''),
      row('', '9876543211'),
      row('Good Guest', '9876543212')
    ]));
    expect(preview.errors).toHaveLength(2);
    expect(preview.rows).toHaveLength(1);
    expect(preview.errors[0].row).toBe(2); // header is row 1

    const result = applyCustomerCsv(preview);
    expect(result.customersCreated).toBe(1);
    expect(db.customerAccounts.map((c) => c.phone)).toEqual(['9876543212']);
  });

  it('rejects duplicate phone numbers within the same file', () => {
    const preview = previewCustomerCsv(csv([
      row('First', '9876543213'),
      row('Second', '9876543213')
    ]));
    expect(preview.errors).toHaveLength(1);
    expect(preview.rows).toHaveLength(1);
  });

  it('flags an existing customer and, by default, updates their profile instead of duplicating', () => {
    db.customerAccounts.push({ phone: '9876543214', name: 'Old Name', loyaltyPoints: 50, favoriteItemIds: [], recentOrderIds: [] });
    const preview = previewCustomerCsv(csv([row('New Name', '9876543214', 'new@example.com')]));
    expect(preview.warnings.some((w) => w.message.includes('Already exists'))).toBe(true);

    const result = applyCustomerCsv(preview, 'UPDATE_EXISTING');
    expect(result.customersUpdated).toBe(1);
    expect(result.customersCreated).toBe(0);
    expect(db.customerAccounts).toHaveLength(1);
    expect(db.customerAccounts[0].name).toBe('New Name');
    expect(db.customerAccounts[0].email).toBe('new@example.com');
  });

  it('skips an existing customer entirely under the SKIP_DUPLICATE strategy', () => {
    db.customerAccounts.push({ phone: '9876543215', name: 'Old Name', loyaltyPoints: 50, favoriteItemIds: [], recentOrderIds: [] });
    const preview = previewCustomerCsv(csv([row('New Name', '9876543215')]));

    const result = applyCustomerCsv(preview, 'SKIP_DUPLICATE');
    expect(result.customersSkipped).toBe(1);
    expect(result.customersUpdated).toBe(0);
    expect(db.customerAccounts[0].name).toBe('Old Name');
  });

  it('a blank cell on re-import never wipes an existing value', () => {
    db.customerAccounts.push({ phone: '9876543216', name: 'Kept Name', email: 'kept@example.com', loyaltyPoints: 50, favoriteItemIds: [], recentOrderIds: [] });
    const preview = previewCustomerCsv(csv([row('Kept Name', '9876543216')]));
    applyCustomerCsv(preview, 'UPDATE_EXISTING');
    expect(db.customerAccounts[0].email).toBe('kept@example.com');
  });

  it('warns on an unknown column but does not error', () => {
    const preview = previewCustomerCsv('name,phone,unknown_column\r\nGuest,9876543217,x\r\n');
    expect(preview.warnings.some((w) => w.message.includes("Unknown column 'unknowncolumn'"))).toBe(true);
    expect(preview.errors).toHaveLength(0);
  });

  it('rejects a file missing the required phone column', () => {
    const preview = previewCustomerCsv('name,email\r\nGuest,x@example.com\r\n');
    expect(preview.errors).toHaveLength(1);
    expect(preview.errors[0].message).toContain('Required: name, phone');
  });
});
