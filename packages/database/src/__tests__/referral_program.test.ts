import { describe, it, expect, beforeEach } from 'vitest';
import { db } from '../db';
import { CustomerRepository } from '../repositories';

/**
 * Referral program: built on the existing loyalty ledger (no new synced entity) — a referrer's
 * code, carried on a new customer's referredByCode, pays a one-time bonus to both sides on the
 * referred customer's first completed, paid order (earnPointsForOrder), gated by
 * referralBonusPaidAt so it is never paid twice.
 */
describe('Referral program', () => {
  beforeEach(() => {
    db.customerAccounts = [];
    db.loyaltyTiers = [];
    db.loyaltyProgramSettings = [];
    CustomerRepository.updateProgramSettings({
      earnPoints: 1,
      perRupeesSpent: 10,
      enabled: true,
      referralEnabled: true,
      referrerBonusPoints: 100,
      refereeBonusPoints: 50
    });
  });

  it('generates a unique referral code on first request, and keeps returning the same one', () => {
    const code1 = CustomerRepository.getOrCreateReferralCode('9000000001');
    const code2 = CustomerRepository.getOrCreateReferralCode('9000000001');
    expect(code1).toBe(code2);
    expect(code1.length).toBeGreaterThan(0);
  });

  it('attributes a new customer to the referrer code at creation, but never retroactively on an existing one', () => {
    const referrerCode = CustomerRepository.getOrCreateReferralCode('9000000001');
    const referee = CustomerRepository.createCustomer({ phone: '9000000002', name: 'New Guest', referredByCode: referrerCode });
    expect(referee.referredByCode).toBe(referrerCode);

    // Re-attaching an already-existing customer must not retroactively attribute a referral.
    const other = CustomerRepository.createCustomer({ phone: '9000000003', name: 'Other' });
    CustomerRepository.createCustomer({ phone: '9000000003', name: 'Other', referredByCode: referrerCode });
    const reloaded = CustomerRepository.getByPhone('9000000003');
    expect(reloaded?.referredByCode).toBeUndefined();
    expect(other.referredByCode).toBeUndefined();
  });

  it('ignores an unknown or made-up referral code', () => {
    const referee = CustomerRepository.createCustomer({ phone: '9000000004', name: 'Guest', referredByCode: 'NOTREAL9999' });
    expect(referee.referredByCode).toBeUndefined();
  });

  it('pays both bonuses exactly once, on the referred customer\'s first completed order', () => {
    const referrerCode = CustomerRepository.getOrCreateReferralCode('9000000005');
    const referrerPointsBefore = CustomerRepository.getByPhone('9000000005')!.loyaltyPoints;
    CustomerRepository.createCustomer({ phone: '9000000006', name: 'Referred Guest', referredByCode: referrerCode });

    CustomerRepository.earnPointsForOrder('9000000006', 500, 'order-1');

    const referrer = CustomerRepository.getByPhone('9000000005')!;
    const referee = CustomerRepository.getByPhone('9000000006')!;
    expect(referrer.loyaltyPoints).toBe(referrerPointsBefore + 100);
    expect(referee.referralBonusPaidAt).toBeTruthy();
    // Welcome 50 + base earn (50 pts for ₹500 @ 1pt/₹10) + the 50pt referee bonus.
    expect(referee.loyaltyPoints).toBe(50 + 50 + 50);

    // A second order for the same referred customer must not pay the bonus again.
    CustomerRepository.earnPointsForOrder('9000000006', 500, 'order-2');
    expect(CustomerRepository.getByPhone('9000000005')!.loyaltyPoints).toBe(referrerPointsBefore + 100);
  });

  it('does not pay a referral bonus while the referral program is disabled', () => {
    const referrerCode = CustomerRepository.getOrCreateReferralCode('9000000007');
    const referrerPointsBefore = CustomerRepository.getByPhone('9000000007')!.loyaltyPoints;
    CustomerRepository.updateProgramSettings({ earnPoints: 1, perRupeesSpent: 10, enabled: true, referralEnabled: false, referrerBonusPoints: 100, refereeBonusPoints: 50 });
    CustomerRepository.createCustomer({ phone: '9000000008', name: 'Referred Guest', referredByCode: referrerCode });

    CustomerRepository.earnPointsForOrder('9000000008', 500, 'order-3');

    expect(CustomerRepository.getByPhone('9000000007')!.loyaltyPoints).toBe(referrerPointsBefore);
    expect(CustomerRepository.getByPhone('9000000008')!.referralBonusPaidAt).toBeUndefined();
  });

  it('getReferrals lists every account attributed to this customer\'s own code', () => {
    const referrerCode = CustomerRepository.getOrCreateReferralCode('9000000009');
    CustomerRepository.createCustomer({ phone: '9000000010', name: 'Friend A', referredByCode: referrerCode });
    CustomerRepository.createCustomer({ phone: '9000000011', name: 'Friend B', referredByCode: referrerCode });
    const referrals = CustomerRepository.getReferrals('9000000009');
    expect(referrals.map((r) => r.phone).sort()).toEqual(['9000000010', '9000000011']);
  });

  describe('getReferralLeaderboard', () => {
    it('ranks referrers by completed (bonus-paid) referrals, ignoring a referral whose bonus never paid', () => {
      const codeA = CustomerRepository.getOrCreateReferralCode('9000000020');
      const codeB = CustomerRepository.getOrCreateReferralCode('9000000021');
      CustomerRepository.createCustomer({ phone: '9000000022', name: 'Friend A1', referredByCode: codeA });
      CustomerRepository.createCustomer({ phone: '9000000023', name: 'Friend A2', referredByCode: codeA });
      CustomerRepository.createCustomer({ phone: '9000000024', name: 'Friend B1', referredByCode: codeB });
      // Completed: bonus actually paid, via a real first order.
      CustomerRepository.earnPointsForOrder('9000000022', 500, 'o1');
      CustomerRepository.earnPointsForOrder('9000000023', 500, 'o2');
      CustomerRepository.earnPointsForOrder('9000000024', 500, 'o3');
      // An uncompleted referral (code given out, never used to an order) must not count.
      CustomerRepository.createCustomer({ phone: '9000000025', name: 'Friend A3 (no order yet)', referredByCode: codeA });

      const leaderboard = CustomerRepository.getReferralLeaderboard();
      expect(leaderboard[0]).toMatchObject({ phone: '9000000020', referralCount: 2 });
      expect(leaderboard[1]).toMatchObject({ phone: '9000000021', referralCount: 1 });
      expect(leaderboard).toHaveLength(2);
    });

    it('returns nothing when no referral has ever completed', () => {
      expect(CustomerRepository.getReferralLeaderboard()).toEqual([]);
    });

    it('respects a since-date filter, excluding a referral completed before it', () => {
      const code = CustomerRepository.getOrCreateReferralCode('9000000030');
      CustomerRepository.createCustomer({ phone: '9000000031', name: 'Friend', referredByCode: code });
      CustomerRepository.earnPointsForOrder('9000000031', 500, 'o1');
      expect(CustomerRepository.getReferralLeaderboard(new Date(Date.now() + 86_400_000).toISOString())).toEqual([]);
      expect(CustomerRepository.getReferralLeaderboard(new Date(Date.now() - 86_400_000).toISOString())).toHaveLength(1);
    });
  });
});
