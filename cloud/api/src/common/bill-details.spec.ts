import { describe, expect, it } from 'vitest';
import { MAX_BILL_NUMBER, isCompositionRestaurant, printedBillNumber, serverBillNumber, shortBranchCode } from './bill-details';

describe('bill numbers made by the server', () => {
  it('fit GST rule 46(b) and differ by day and branch', () => {
    expect(serverBillNumber('AHD', '20261225', 'Q', 12)).toBe('AHD-6CP-Q12');
    expect(serverBillNumber('AHD', '20261226', 'Q', 12)).not.toBe(serverBillNumber('AHD', '20261225', 'Q', 12));
    for (const code of ['MAIN', 'KORAMANGALA', 'SG ROAD', 'શાખા']) {
      const n = serverBillNumber(code, '20261231', 'Q', 9999);
      expect(n.length, n).toBeLessThanOrEqual(MAX_BILL_NUMBER);
      expect(n).toMatch(/^[A-Z0-9/-]+$/);
    }
  });
  it('keeps similar long branch codes apart', () => {
    expect(shortBranchCode('KORAMANGALA')).not.toBe(shortBranchCode('KORAMANGALB'));
    expect(shortBranchCode('SG-1')).not.toBe(shortBranchCode('SG1'));
  });
  it('shows the number printed on the paper bill, else the old reference', () => {
    expect(printedBillNumber({ orderNumber: 'AHD-6CP-7' }, 'abcdef-1234567890')).toBe('AHD-6CP-7');
    expect(printedBillNumber(null, 'abcdef-1234567890')).toBe('1234567890');
  });
});

describe('isCompositionRestaurant', () => {
  const tx = (payloads: unknown[]) => ({ syncedEntity: { findMany: async () => payloads.map((payload) => ({ payload })) } }) as never;
  it('reads only the live default tax setting', async () => {
    expect(await isCompositionRestaurant(tx([{ isDefault: true, isActive: true, isComposition: true }]), 'r')).toBe(true);
    expect(await isCompositionRestaurant(tx([{ isDefault: true, isActive: true }, { isActive: true, isComposition: true }]), 'r')).toBe(false);
    expect(await isCompositionRestaurant(tx([{ isDefault: true, isActive: true, isComposition: true, deleted: true }]), 'r')).toBe(false);
    expect(await isCompositionRestaurant(tx([]), 'r')).toBe(false);
  });
});
