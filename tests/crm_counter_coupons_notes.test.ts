import { describe, it, expect, beforeEach } from 'vitest';
import { db, CustomerRepository, CouponRepository } from '@jamanvaar/database';
import type { Coupon } from '@jamanvaar/types';
import { extrasToUpdate, EMPTY_EXTRAS } from '../apps/restaurant-system/pos/src/components/customers/CustomerExtraFields';

/**
 * The owner's real-restaurant complaints of 2026-12-27: a coupon made in Restaurant Admin could not be used at the POS,
 * a note written in Restaurant Admin never showed at the counter, and the POS could only take a name and phone number.
 */
const coupon = (over: Partial<Coupon>): Coupon => ({
  id: `cpn-${Math.random()}`, code: 'KTN50', description: '', discountType: 'FLAT', discountValue: 50, minOrderValue: 100,
  validFrom: new Date(Date.now() - 60_000).toISOString(), validUntil: new Date(Date.now() + 86_400_000).toISOString(),
  usageCount: 0, isActive: true, ...over
});

describe('coupons made in Restaurant Admin work at the counter', () => {
  beforeEach(() => {
    db.coupons.splice(0, db.coupons.length);
    if (!CustomerRepository.getByPhone('9855478958')) CustomerRepository.createCustomer({ phone: '9855478958', name: 'Ktn' });
  });

  it('a typed code works out the discount itself: flat, percent, and percent with a cap', () => {
    CouponRepository.createCoupon(coupon({ code: 'FLAT50' }));
    CouponRepository.createCoupon(coupon({ code: 'TEN', discountType: 'PERCENTAGE', discountValue: 10 }));
    CouponRepository.createCoupon(coupon({ code: 'TENCAP', discountType: 'PERCENTAGE', discountValue: 10, maxDiscountAmount: 30 }));
    expect(CouponRepository.checkForBill('flat50', 400)).toMatchObject({ ok: true, discountAmount: 50 });
    expect(CouponRepository.checkForBill('TEN', 400)).toMatchObject({ ok: true, discountAmount: 40 });
    expect(CouponRepository.checkForBill('TENCAP', 400)).toMatchObject({ ok: true, discountAmount: 30 });
  });

  it('explains why a code cannot be used, in plain words', () => {
    CouponRepository.createCoupon(coupon({ code: 'MIN', minOrderValue: 500 }));
    CouponRepository.createCoupon(coupon({ code: 'OLD', validUntil: new Date(Date.now() - 1000).toISOString() }));
    CouponRepository.createCoupon(coupon({ code: 'USED', usageLimit: 1, usageCount: 1 }));
    CouponRepository.createCoupon(coupon({ code: 'OFF', isActive: false }));
    expect(CouponRepository.checkForBill('NOPE', 400)).toMatchObject({ ok: false, message: expect.stringContaining('No coupon called NOPE') });
    expect(CouponRepository.checkForBill('MIN', 400)).toMatchObject({ ok: false, message: expect.stringContaining('at least') });
    expect(CouponRepository.checkForBill('OLD', 400)).toMatchObject({ ok: false, message: expect.stringContaining('expired') });
    expect(CouponRepository.checkForBill('USED', 400)).toMatchObject({ ok: false, message: expect.stringContaining('maximum number') });
    expect(CouponRepository.checkForBill('OFF', 400)).toMatchObject({ ok: false, message: expect.stringContaining('switched off') });
  });

  it('a coupon made for one customer works only on that customer\'s bill, and is offered on their card', () => {
    CouponRepository.createCoupon(coupon({ code: 'KTN50', customerPhone: '9855478958' }));
    expect(CouponRepository.checkForBill('KTN50', 400)).toMatchObject({ ok: false, message: expect.stringContaining('Attach that customer') });
    expect(CouponRepository.checkForBill('KTN50', 400, '9999999999')).toMatchObject({ ok: false, message: expect.stringContaining('another customer') });
    expect(CouponRepository.checkForBill('KTN50', 400, '+91 98554 78958')).toMatchObject({ ok: true, discountAmount: 50 });
    expect(CouponRepository.forCustomer('9855478958').map((c) => c.code)).toEqual(['KTN50']);
    expect(CustomerRepository.getGuestSnapshot('9855478958')!.coupons).toEqual([{ code: 'KTN50', off: '₹50 off' }]);
  });

  it('counting a use marks the coupon changed, so the count reaches the other devices', () => {
    CouponRepository.createCoupon(coupon({ code: 'COUNT', usageLimit: 2 }));
    CouponRepository.incrementUsage('COUNT');
    const c = db.coupons.find((x) => x.code === 'COUNT')!;
    expect(c.usageCount).toBe(1);
    expect(c.updatedAt).toBeTruthy();
  });
});

describe('notes from the office reach the counter', () => {
  it('the guest card shows the newest follow-up notes with who wrote them', () => {
    const phone = '9811100001';
    if (!CustomerRepository.getByPhone(phone)) CustomerRepository.createCustomer({ phone, name: 'Note Guest' });
    CustomerRepository.addFollowup(phone, 'Forgot to pay ₹100 last time', 'Jayesh Patel');
    const snap = CustomerRepository.getGuestSnapshot(phone)!;
    expect(snap.followups[0]).toMatchObject({ note: 'Forgot to pay ₹100 last time', by: 'Jayesh Patel' });
  });
});

describe('a new customer at the counter can be saved with full details', () => {
  it('only filled-in details are saved, so a blank box never wipes an existing value', () => {
    expect(extrasToUpdate(EMPTY_EXTRAS)).toEqual({});
    const out = extrasToUpdate({ ...EMPTY_EXTRAS, email: ' a@b.in ', dob: '1990-05-01', notes: 'Jain', tags: ['JAIN'], whatsappConsent: true }, 'Cashier Ravi');
    expect(out).toMatchObject({ email: 'a@b.in', dob: '1990-05-01', notes: 'Jain', tags: ['JAIN'], marketingConsent: { whatsapp: true, source: 'POS_STAFF_ENTRY', actorId: 'Cashier Ravi' } });
    expect(out.address).toBeUndefined();
  });
});
