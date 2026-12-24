/**
 * Collision-free human numbers (orders, KOTs) across devices that may be offline at the same time.
 *
 * While online a device leases a block of numbers from the server (POST /sync/number-leases); blocks
 * are disjoint per branch and business day, so numbering from a block cannot collide with any other
 * device. If a block runs out (or none was ever leased) before the device can reach the server, it
 * falls back to `<device>-<date>-<n>`, which no other device can produce. Every number is
 * persisted before it is handed out, so a restart never reissues one.
 *
 * Order numbers are also the bill numbers, so they follow GST rule 46(b): consecutive, at most 16
 * characters, only letters, digits, "-" and "/". Where the full date would not fit, it is shortened
 * to three characters (20261225 -> "6CP": year digit, then month and day in base 36).
 *
 * `next` returns null when the device isn't configured (not activated). Orders then use `nextLocal`;
 * kitchen tickets keep their legacy numbering.
 */

export type NumberKind = 'ORDER' | 'KOT';

export interface NumberLease {
  kind: NumberKind;
  prefix: string;
  businessDate: string; // YYYYMMDD
  start: number;
  count: number;
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

interface State {
  config: { deviceCode: string; branchCode: string; timezone: string } | null;
  /** Unused leased blocks, oldest first. `used` counts numbers already issued from the block. */
  leases: Array<NumberLease & { used: number }>;
  /** Fallback counters keyed `kind:date`. */
  fallback: Record<string, number>;
  /** This install's own series, used for orders until the device is activated. */
  localCode?: string;
}

const KEY = 'jamanvaar_number_alloc_v1';

function businessDateOf(now: Date, timezone: string): string {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  } catch {
    parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  }
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return `${get('year')}${get('month')}${get('day')}`;
}

const pad = (n: number) => String(n).padStart(3, '0');

/** Longest bill number GST allows. */
export const MAX_BILL_NUMBER = 16;

const base36 = (n: string) => Number(n).toString(36).toUpperCase();
/** YYYYMMDD in three characters. The server's copy is cloud/api/src/common/bill-details.ts. */
const compactDate = (date: string) => date[3] + base36(date.slice(4, 6)) + base36(date.slice(6, 8));

/** Branch code in at most 6 letters/digits. A shortened code carries a hash, so two similar branch codes stay different. */
function shortBranchCode(code: string): string {
  const upper = code.toUpperCase();
  if (/^[A-Z0-9]{1,6}$/.test(upper)) return upper;
  let hash = 7;
  for (const ch of upper) hash = (hash * 31 + ch.charCodeAt(0)) % 46656;
  return upper.replace(/[^A-Z0-9]/g, '').slice(0, 3) + hash.toString(36).toUpperCase().padStart(3, '0');
}

function leasedNumber(prefix: string, date: string, n: number): string {
  const full = `${prefix}-${date}-${pad(n)}`;
  return full.length <= MAX_BILL_NUMBER && /^[A-Z0-9-]+$/.test(full) ? full : `${shortBranchCode(prefix)}-${compactDate(date)}-${pad(n)}`;
}

export class NumberAllocator {
  private static storage: StorageLike | null = null;
  private static state: State = { config: null, leases: [], fallback: {} };

  private static defaultStorage(): StorageLike | null {
    try {
      return typeof localStorage === 'undefined' ? null : localStorage;
    } catch {
      return null;
    }
  }

  private static persist(): void {
    try {
      (this.storage ?? this.defaultStorage())?.setItem(KEY, JSON.stringify(this.state));
    } catch {
      // Storage full/unavailable: numbering continues from memory for this session.
    }
  }

  /** Loads persisted state; call once at startup (and in tests to simulate a restart). */
  static reload(storage: StorageLike | null = this.defaultStorage()): void {
    this.storage = storage;
    try {
      const raw = storage?.getItem(KEY);
      if (raw) this.state = { config: null, leases: [], fallback: {}, ...JSON.parse(raw) };
    } catch {
      this.state = { config: null, leases: [], fallback: {} };
    }
  }

  static reset(storage: StorageLike | null = null): void {
    this.storage = storage;
    this.state = { config: null, leases: [], fallback: {} };
  }

  static configure(config: { deviceCode: string; branchCode: string; timezone?: string }): void {
    this.state.config = { deviceCode: config.deviceCode, branchCode: config.branchCode, timezone: config.timezone ?? 'Asia/Kolkata' };
    this.persist();
  }

  static isConfigured(): boolean {
    return this.state.config !== null;
  }

  static addLease(lease: NumberLease): void {
    this.state.leases.push({ ...lease, used: 0 });
    this.persist();
  }

  /** Numbers still available from leased blocks for today. */
  static remaining(kind: NumberKind, now: Date = new Date()): number {
    const cfg = this.state.config;
    if (!cfg) return 0;
    const date = businessDateOf(now, cfg.timezone);
    return this.state.leases
      .filter((l) => l.kind === kind && l.businessDate === date)
      .reduce((sum, l) => sum + (l.count - l.used), 0);
  }

  static needsRefill(kind: NumberKind, now: Date = new Date(), threshold = 10): boolean {
    return this.isConfigured() && this.remaining(kind, now) <= threshold;
  }

  static next(kind: NumberKind, now: Date = new Date()): string | null {
    const cfg = this.state.config;
    if (!cfg) return null;
    const date = businessDateOf(now, cfg.timezone);

    // Drop blocks from earlier days: they are never reused.
    this.state.leases = this.state.leases.filter((l) => l.businessDate >= date);

    const lease = this.state.leases.find((l) => l.kind === kind && l.businessDate === date && l.used < l.count);
    let result: string;
    if (lease) {
      result = leasedNumber(lease.prefix, date, lease.start + lease.used);
      lease.used++;
    } else {
      result = `${cfg.deviceCode}-${compactDate(date)}-${pad(this.count(`${kind}:${date}`))}`;
    }
    this.persist();
    return result;
  }

  /** The next number in this install's own series, for a device that has never been activated. */
  static nextLocal(kind: NumberKind, now: Date = new Date()): string {
    const date = businessDateOf(now, this.state.config?.timezone ?? 'Asia/Kolkata');
    this.state.localCode ??= 'L' + Array.from({ length: 6 }, () => Math.floor(Math.random() * 16).toString(16)).join('').toUpperCase();
    const result = `${this.state.localCode}-${compactDate(date)}-${pad(this.count(`local:${kind}:${date}`))}`;
    this.persist();
    return result;
  }

  private static count(key: string): number {
    return (this.state.fallback[key] = (this.state.fallback[key] ?? 0) + 1);
  }
}
