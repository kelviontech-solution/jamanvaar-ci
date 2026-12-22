import { describe, it, expect, beforeEach } from 'vitest';
import type { CustomerAccount } from '@jamanvaar/types';
import { db } from '../db';
import { MarketingRepository } from '../repositories';

/**
 * "Today's Celebrations" -- a tighter, day-exact match than the existing birthdayThisMonth/
 * anniversaryThisMonth segment filters (built for monthly campaign targeting), for a daily
 * "who to greet today" list a staff member acts on right now.
 */
describe('MarketingRepository.getTodaysCelebrations', () => {
  beforeEach(() => {
    db.customerAccounts = [];
  });

  const customer = (overrides: Partial<CustomerAccount> & { phone: string }): CustomerAccount => ({
    name: 'Guest', loyaltyPoints: 0, favoriteItemIds: [], recentOrderIds: [], ...overrides
  });

  it('finds a customer whose birthday is today, regardless of birth year', () => {
    const today = new Date();
    const dob = new Date(1990, today.getMonth(), today.getDate()).toISOString();
    db.customerAccounts.push(customer({ phone: '9000000001', name: 'Birthday Guest', dob }));
    const results = MarketingRepository.getTodaysCelebrations(today);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ occasion: 'BIRTHDAY' });
    expect(results[0].customer.phone).toBe('9000000001');
  });

  it('finds a customer whose anniversary is today', () => {
    const today = new Date();
    const anniversary = new Date(2015, today.getMonth(), today.getDate()).toISOString();
    db.customerAccounts.push(customer({ phone: '9000000002', name: 'Anniversary Guest', anniversary }));
    const results = MarketingRepository.getTodaysCelebrations(today);
    expect(results).toHaveLength(1);
    expect(results[0].occasion).toBe('ANNIVERSARY');
  });

  it('lists both occasions when a customer has both today', () => {
    const today = new Date();
    const iso = new Date(2000, today.getMonth(), today.getDate()).toISOString();
    db.customerAccounts.push(customer({ phone: '9000000003', name: 'Double Guest', dob: iso, anniversary: iso }));
    const results = MarketingRepository.getTodaysCelebrations(today);
    expect(results.map((r) => r.occasion).sort()).toEqual(['ANNIVERSARY', 'BIRTHDAY']);
  });

  it('excludes a birthday or anniversary on a different day, even within the same month', () => {
    const today = new Date();
    const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
    const dob = new Date(1990, tomorrow.getMonth(), tomorrow.getDate()).toISOString();
    db.customerAccounts.push(customer({ phone: '9000000004', name: 'Tomorrow Guest', dob }));
    expect(MarketingRepository.getTodaysCelebrations(today)).toHaveLength(0);
  });

  it('ignores a customer with no dob or anniversary at all', () => {
    db.customerAccounts.push(customer({ phone: '9000000005', name: 'No Dates' }));
    expect(MarketingRepository.getTodaysCelebrations(new Date())).toHaveLength(0);
  });
});
