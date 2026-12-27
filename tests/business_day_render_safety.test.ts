import { describe, it, expect } from 'vitest';
import { db, BusinessDayRepository } from '@jamanvaar/database';

/** Audit POS-28/29: screens read the business day while rendering, so opening one must not update them mid-render. */
describe('opening a business day from a read', () => {
  it('saves the day at once and tells subscribers only after the caller has finished', async () => {
    db.resetToDefaultSeed();
    db.businessDays = [];
    let calls = 0;
    const stop = db.subscribe(() => { calls += 1; });

    const day = BusinessDayRepository.getActiveBusinessDay();

    expect(db.businessDays[0].id).toBe(day.id);
    expect(calls).toBe(0);
    await Promise.resolve();
    expect(calls).toBe(1);
    stop();
  });
});
