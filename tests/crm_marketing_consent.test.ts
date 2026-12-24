import { describe, expect, it } from 'vitest';
import { db, MarketingRepository } from '@jamanvaar/database';

describe('WhatsApp offers go only to guests who agreed', () => {
  it('leaves out guests who said no and guests who were never asked', () => {
    const base = db.customerAccounts[0] ?? {};
    const guest = (phone: string, marketingConsent?: object) => ({ ...base, id: phone, phone, name: phone, marketingConsent });
    db.customerAccounts = [guest('9000000001', { whatsapp: true }), guest('9000000002', { whatsapp: false }), guest('9000000003')] as unknown as typeof db.customerAccounts;
    expect(MarketingRepository.getMatchingCustomers({}).map((c) => c.phone)).toEqual(['9000000001']);
  });
});
