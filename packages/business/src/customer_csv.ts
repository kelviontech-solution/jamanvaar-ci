import { db, CustomerRepository } from '@jamanvaar/database';
import { parseCsv, isValidIndianPhone, normalizeIndianPhone } from '@jamanvaar/utils';

export interface CustomerCsvIssue { row: number; message: string }
export interface CustomerCsvRow {
  row: number;
  name: string;
  phone: string;
  email?: string;
  address?: string;
  tags: string[];
  dob?: string;
  anniversary?: string;
  notes?: string;
  existingPhone?: string;
}
export interface CustomerCsvPreview { rowsDetected: number; rows: CustomerCsvRow[]; errors: CustomerCsvIssue[]; warnings: CustomerCsvIssue[] }
export type CustomerCsvStrategy = 'SKIP_DUPLICATE' | 'UPDATE_EXISTING';

export const CUSTOMER_CSV_SAMPLE =
  '\uFEFFname,phone,email,address,tags,dob,anniversary,notes\r\n' +
  'Ramesh Patel,9876543210,ramesh@example.com,"Satellite, Ahmedabad",VIP;REGULAR,1990-05-12,2015-11-20,Prefers window table\r\n' +
  'Priya Shah,9123456780,,,"REGULAR",,,\r\n';

const alias: Record<string, string> = { customername: 'name', fullname: 'name', phonenumber: 'phone', mobile: 'phone', dateofbirth: 'dob', birthday: 'dob' };
const SUPPORTED_COLUMNS = new Set(['name', 'phone', 'email', 'address', 'tags', 'dob', 'anniversary', 'notes']);
const headerKey = (s: string) => { const n = s.toLowerCase().replace(/[\s_-]/g, ''); return alias[n] || n; };
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Preview/apply split mirrors previewMenuCsv/applyMenuCsv (menu_csv.ts): parse once, validate and
 * dedupe-check every row up front so a staff member sees exactly what will happen before anything
 * is written, then apply separately once they've confirmed. Deliberately narrower than the
 * CustomerModal/CRM "Add Customer" form — no loyaltyPoints column, matching security-audit
 * pos-loyalty-01's existing rule that a staff-entered points balance is never accepted verbatim;
 * a bulk CSV import is exactly the kind of staff-entered path that rule exists for. Marketing
 * consent is likewise never set by import — R09 already treats consent as something that must be
 * actually recorded from the customer, not assumed from a spreadsheet.
 */
export function previewCustomerCsv(text: string): CustomerCsvPreview {
  const preview: CustomerCsvPreview = { rowsDetected: 0, rows: [], errors: [], warnings: [] };
  if (text.includes('\uFFFD')) { preview.errors.push({ row: 1, message: 'The file contains invalid UTF-8 text. Save it as UTF-8 CSV.' }); return preview; }
  if (new TextEncoder().encode(text).length > 2 * 1024 * 1024) { preview.errors.push({ row: 1, message: 'CSV must be under 2MB.' }); return preview; }

  let records: string[][];
  try { records = parseCsv(text); } catch (error) { preview.errors.push({ row: 1, message: (error as Error).message }); return preview; }
  if (!records.length) { preview.errors.push({ row: 1, message: 'The file is empty.' }); return preview; }

  const headerFields = records.shift()!;
  const headers = headerFields.map(headerKey);
  if (new Set(headers).size !== headers.length || !['name', 'phone'].every((key) => headers.includes(key))) {
    preview.errors.push({ row: 1, message: 'Invalid column headers. Required: name, phone. Download the CSV template.' });
    return preview;
  }
  headers.forEach((key) => { if (!SUPPORTED_COLUMNS.has(key)) preview.warnings.push({ row: 1, message: `Unknown column '${key}' will be ignored. Check the CSV template before importing.` }); });

  preview.rowsDetected = records.length;
  if (records.length > 5000) { preview.errors.push({ row: 1, message: 'Import at most 5,000 rows per file.' }); return preview; }

  const seenPhones = new Set<string>();
  records.forEach((fields, idx) => {
    const row = idx + 2; // +1 for 1-indexing, +1 for the header row already shifted off
    try {
      if (fields.length !== headers.length) throw Error(`Expected ${headers.length} columns; found ${fields.length}. Quote fields containing commas.`);
      const cells = Object.fromEntries(headers.map((key, i) => [key, fields[i].trim()]));

      if (!cells.phone) throw Error('Phone is required.');
      if (!isValidIndianPhone(cells.phone)) throw Error('Enter a valid 10-digit Indian phone number.');
      const normalizedPhone = normalizeIndianPhone(cells.phone);

      if (!cells.name || cells.name.length > 200 || /[<>]/.test(cells.name)) throw Error('Name is required, at most 200 characters, without < or >.');
      if (cells.email && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cells.email) || cells.email.length > 200)) throw Error('Email looks invalid.');
      if ((cells.address || '').length > 500) throw Error('Address is too long (max 500 characters).');
      if ((cells.notes || '').length > 2000) throw Error('Notes is too long (max 2000 characters).');
      if (cells.dob && !DATE_RE.test(cells.dob)) throw Error('Date of birth must be YYYY-MM-DD.');
      if (cells.anniversary && !DATE_RE.test(cells.anniversary)) throw Error('Anniversary must be YYYY-MM-DD.');

      const tags = (cells.tags || '').split(/[;|,]/).map((t) => t.trim().toUpperCase()).filter(Boolean);
      if (tags.length > 20 || tags.some((t) => t.length > 40)) throw Error('Use at most 20 tags, each up to 40 characters.');

      if (seenPhones.has(normalizedPhone)) throw Error('Duplicate phone number within this file (an earlier row already uses it).');
      seenPhones.add(normalizedPhone);

      const existing = CustomerRepository.getByPhone(normalizedPhone);
      if (existing) preview.warnings.push({ row, message: `Already exists: ${existing.name} (${existing.phone}). Default: update their profile.` });

      preview.rows.push({
        row,
        name: cells.name,
        phone: normalizedPhone,
        email: cells.email || undefined,
        address: cells.address || undefined,
        tags,
        dob: cells.dob || undefined,
        anniversary: cells.anniversary || undefined,
        notes: cells.notes || undefined,
        existingPhone: existing?.phone
      });
    } catch (error) {
      preview.errors.push({ row, message: (error as Error).message });
    }
  });

  return preview;
}

export function applyCustomerCsv(preview: CustomerCsvPreview, strategy: CustomerCsvStrategy = 'UPDATE_EXISTING') {
  const result = { customersCreated: 0, customersUpdated: 0, customersSkipped: 0, errors: preview.errors };
  for (const row of preview.rows) {
    const existing = CustomerRepository.getByPhone(row.phone);
    if (existing && strategy === 'SKIP_DUPLICATE') { result.customersSkipped++; continue; }
    CustomerRepository.createCustomer({
      phone: row.phone,
      name: row.name,
      email: row.email,
      address: row.address,
      tags: row.tags.length ? row.tags : undefined,
      dob: row.dob,
      anniversary: row.anniversary,
      notes: row.notes
    });
    if (existing) result.customersUpdated++; else result.customersCreated++;
  }
  db.notify();
  return result;
}
