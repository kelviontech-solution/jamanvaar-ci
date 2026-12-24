import { describe, expect, it } from 'vitest';
import { billTitle } from './receipt-pdf.util';

describe('billTitle', () => {
  it('calls it a tax invoice only when a registered restaurant charged GST', () => {
    expect(billTitle('24ABCDE1234F1Z5', 500)).toBe('TAX INVOICE');
    expect(billTitle('24ABCDE1234F1Z5', 0)).toBe('BILL OF SUPPLY');
    expect(billTitle(null, 500)).toBe('BILL');
    expect(billTitle(' ', 0)).toBe('BILL');
    expect(billTitle('24ABCDE1234F1Z5', 0, true)).toBe('BILL OF SUPPLY');
    expect(billTitle('24ABCDE1234F1Z5', 500, true)).toBe('TAX INVOICE');
  });
});
