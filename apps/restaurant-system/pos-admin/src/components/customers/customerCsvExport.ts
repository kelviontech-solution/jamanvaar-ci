import { CustomerAccount } from '@jamanvaar/types';
import { formatDate, toCsvRow } from '@jamanvaar/utils';

/**
 * Shared CSV builder for a customer list, used by both the full CRM directory export
 * (CustomersCrmModule) and a single saved segment's export (SegmentBuilderModal). Columns match
 * the directory export exactly except for Total Visits/Lifetime Spend/Avg Order Value: the
 * directory recomputes those from live paid orders (richCustomers), while here they come straight
 * off the CustomerAccount record -- correct and useful on their own, just not re-derived from the
 * order ledger the way the full directory export is.
 */
export function buildCustomerExportCsv(customers: CustomerAccount[]): string {
  const headers = [
    'Customer Name',
    'Phone Number',
    'Email',
    'Address',
    'Tags',
    'Total Visits',
    'Lifetime Spend (₹)',
    'Loyalty Points',
    'Date of Birth',
    'Anniversary',
    'Last Visit Date',
    'Notes',
    'WhatsApp Marketing Consent'
  ];

  const rows = customers.map((c) => [
    c.name || 'Valued Guest',
    c.phone,
    c.email || '',
    c.address || '',
    (c.tags || []).join(', '),
    c.totalVisits || 0,
    c.totalSpend || 0,
    c.loyaltyPoints || 0,
    c.dob || '',
    c.anniversary || '',
    c.lastVisitAt ? formatDate(c.lastVisitAt) : '',
    c.notes || '',
    c.marketingConsent?.whatsapp === false ? 'Declined' : c.marketingConsent?.whatsapp === true ? 'Opted in' : 'Not asked'
  ]);

  return [toCsvRow(headers), ...rows.map(toCsvRow)].join('\r\n');
}

export function downloadCustomerCsv(customers: CustomerAccount[], filenamePrefix: string): void {
  const csvContent = buildCustomerExportCsv(customers);
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${filenamePrefix}_${Date.now()}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
