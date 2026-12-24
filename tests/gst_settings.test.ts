import { beforeEach, describe, expect, it } from 'vitest';
import { db, ReceiptRepository } from '@jamanvaar/database';
import { PrinterService } from '@jamanvaar/api';
import { PosPrinterService } from '../apps/restaurant-system/pos/src/services/printerService';
import { resolveDefaultTaxGroup } from '@jamanvaar/utils';
import { groupRate, gstExample, readGstSettings, saveGstSettings, setDishGst, taxGroupIdForRate } from '../apps/restaurant-system/pos-admin/src/components/gst/gstSettings';

const group = (id: string, rate: number, extra = {}) => ({
  id, name: `CSV GST ${rate}%`, cgstPercent: rate / 2, sgstPercent: rate / 2, igstPercent: rate, isInclusive: false, isActive: true, ...extra
});
const rateOf = (i: number) => {
  const own = db.taxGroups.find((t) => t.id === db.menuItems[i].taxGroupId && t.isActive);
  return groupRate((own ?? resolveDefaultTaxGroup(db.taxGroups))!);
};

describe('restaurant GST settings', () => {
  beforeEach(() => { db.taxGroups = [] as typeof db.taxGroups; });

  it('charges every dish 5%, split 2.5 + 2.5, on top of the price', () => {
    saveGstSettings({ chargesGst: true, rate: 5, inclusive: false });
    const def = resolveDefaultTaxGroup(db.taxGroups)!;
    expect([def.cgstPercent, def.sgstPercent, def.isInclusive]).toEqual([2.5, 2.5, false]);
    expect(db.menuItems.every((_, i) => rateOf(i) === 5)).toBe(true);
    expect(gstExample(5, false)).toMatchObject({ total: 105 });
    expect(gstExample(5, true)).toMatchObject({ total: 100 });
  });

  it('merges duplicate groups at the same rate and leaves one default', () => {
    db.taxGroups = [group('a', 5, { isDefault: true }), group('b', 5, { isDefault: true })] as typeof db.taxGroups;
    db.menuItems[0].taxGroupId = 'a'; db.menuItems[1].taxGroupId = 'b';
    saveGstSettings({ chargesGst: true, rate: 5, inclusive: false });
    expect(db.taxGroups.filter((t) => groupRate(t) === 5)).toHaveLength(1);
    expect(db.taxGroups.filter((t) => t.isDefault)).toHaveLength(1);
    expect([rateOf(0), rateOf(1)]).toEqual([5, 5]);
  });

  it('lets one dish differ, then return to the restaurant rate', () => {
    saveGstSettings({ chargesGst: true, rate: 5, inclusive: false });
    setDishGst([db.menuItems[0].id], 18);
    expect([rateOf(0), rateOf(1)]).toEqual([18, 5]);
    setDishGst([db.menuItems[0].id], null);
    expect(rateOf(0)).toBe(5);
  });

  it('stores "no GST" as a real 0% default', () => {
    saveGstSettings({ chargesGst: false, rate: 0, inclusive: false });
    expect(groupRate(resolveDefaultTaxGroup(db.taxGroups)!)).toBe(0);
    expect(readGstSettings()).toMatchObject({ configured: true, chargesGst: false });
  });

  it('composition scheme: no tax, and bills say so; any other choice switches it off', () => {
    saveGstSettings({ chargesGst: false, rate: 0, inclusive: false, composition: true });
    expect(readGstSettings()).toMatchObject({ chargesGst: false, composition: true });
    db.restaurant.gstin = '24AAACR5055K1Z1';
    const order = { orderNumber: 'A-1', tokenNumber: '1', createdAt: new Date().toISOString(), orderType: 'TAKEAWAY', items: [], subtotal: 100, discountAmount: 0, taxAmount: 0, cgstAmount: 0, sgstAmount: 0, roundOffAmount: 0, totalAmount: 100, paymentMethod: 'CASH', paymentStatus: 'SUCCESS' } as never;
    for (const size of ['80mm', '58mm'] as const) for (const text of [PosPrinterService.generateReceiptText(order, size), PrinterService.generateReceiptText(order, undefined, size)]) {
      expect(text).toContain('BILL OF SUPPLY');
      expect(text.replace(/\s+/g, ' ')).toContain('Composition taxable person, not eligible to collect tax on supplies');
      expect(text).not.toMatch(/CGST|SGST|TAX INVOICE/);
    }
    // A bill that charged GST before the switch is still a tax invoice when reprinted.
    expect(PosPrinterService.generateReceiptText({ ...(order as object), taxAmount: 5, cgstAmount: 2.5, sgstAmount: 2.5 } as never)).toMatch(/CGST[\s\S]*End of Tax Invoice/);
    // Saving receipt settings must not store the derived flag: the synced settings schema would refuse it.
    ReceiptRepository.updateConfig(ReceiptRepository.getConfig());
    expect(db.receiptConfig).not.toHaveProperty('compositionScheme');
    saveGstSettings({ chargesGst: true, rate: 5, inclusive: false });
    expect(readGstSettings().composition).toBe(false);
    expect(ReceiptRepository.getConfig().compositionScheme).toBeUndefined();
  });

  it('reuses a group for the same rate', () => {
    saveGstSettings({ chargesGst: true, rate: 5, inclusive: false });
    expect(taxGroupIdForRate(18)).toBe(taxGroupIdForRate(18));
  });
});
