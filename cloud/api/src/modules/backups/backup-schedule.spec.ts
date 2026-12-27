import { it, expect } from 'vitest';
import { windows, defaults, policySchema } from './backup-schedule';
it('moves the daily and Sunday boundaries together at 03:00 restaurant time', () => {
  const at = Date.parse('2026-12-26T21:30:00Z');
  const before = windows('Asia/Kolkata', defaults, at - 1),
    after = windows('Asia/Kolkata', defaults, at);
  expect(before.DAILY.next.getTime()).toBe(at);
  expect(before.WEEKLY.next.getTime()).toBe(at);
  expect(after.DAILY.start.getTime()).toBe(at);
  expect(after.WEEKLY.start.getTime()).toBe(at);
  expect(after.MONTHLY.next.toISOString()).toBe('2026-12-31T21:30:00.000Z');
});
it('follows the local closing hour across daylight saving changes', () => {
  const period = windows('America/New_York', defaults, Date.parse('2026-03-07T12:00Z')).DAILY;
  expect(period.next.getTime() - period.start.getTime()).toBe(23 * 3600000);
});

it('ignores old hourly cloud overrides while retaining the restaurant closing hour',()=>{
  expect(policySchema.parse({...defaults,hourly:true,hour:5})).toEqual({...defaults,hourly:false,hour:5});
});
