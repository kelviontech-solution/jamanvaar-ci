import { BackupCadence } from '@prisma/client';
import { z } from 'zod';

export const policySchema = z
  .object({
    hour: z.number().int().min(0).max(23),
    weekday: z.number().int().min(0).max(6),
    hourly: z.boolean().transform(() => false), // Ignore legacy hourly cloud overrides.
    monthly: z.boolean()
  })
  .strict();
export type Policy = z.infer<typeof policySchema>;
export const defaults: Policy = { hour: 3, weekday: 0, hourly: false, monthly: true };
export const retention = { HOURLY: 2, DAILY: 30, WEEKLY: 90, MONTHLY: 365 };
export const policyPrefix = 'backup.schedule.';
const hour = 3600000,
  day = 24 * hour;
const clocks = new Map<string, Intl.DateTimeFormat>();
function localClock(timezone: string, time: number) {
  let fmt = clocks.get(timezone);
  if (!fmt) {
    const options: Intl.DateTimeFormatOptions = {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    };
    try {
      fmt = new Intl.DateTimeFormat('en-GB', options);
    } catch {
      fmt = new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' });
    }
    clocks.set(timezone, fmt);
  }
  const parts = Object.fromEntries(fmt.formatToParts(time).map((p) => [p.type, Number(p.value)]));
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
}

// Calendar boundaries follow the restaurant, even if the API host uses UTC.
export function windows(timezone: string, policy: Policy, now = Date.now()) {
  const clock = localClock(timezone, now);
  const instant = (wall: number) => {
    let utc = wall;
    for (let i = 0; i < 3; i++) {
      const diff = wall - localClock(timezone, utc);
      if (!diff) break;
      utc += diff;
    }
    return new Date(utc);
  };
  const today = Math.floor((clock - policy.hour * hour) / day) * day + policy.hour * hour;
  const date = new Date(today);
  const sunday = today - ((date.getUTCDay() - policy.weekday + 7) % 7) * day;
  const month = (offset: number) => Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + offset, 1, policy.hour);
  const h = Math.floor(clock / hour) * hour;
  const range = (start: number, next: number, enabled = true) => ({ start: instant(start), next: instant(next), enabled });
  return {
    DAILY: range(today, today + day),
    WEEKLY: range(sunday, sunday + 7 * day),
    MONTHLY: range(month(0), month(1), policy.monthly),
    HOURLY: range(h, h + hour, policy.hourly)
  } satisfies Record<BackupCadence, unknown>;
}
