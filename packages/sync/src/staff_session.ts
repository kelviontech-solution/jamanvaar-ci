import { persistProof, restoreProof } from './staff_vault';
/**
 * Proof of WHO is at this terminal. After a staff member signs in with their PIN, the server hands back a signed session (and, for a
 * manager override, a short approval). The terminal keeps them here and stamps them onto the orders it syncs, so the server can read
 * the person's role from the proof instead of trusting a name typed on the terminal. Everything here is best effort: with no
 * connection the terminal still takes ordinary sales from its local sign-in. Sensitive changes require valid manager proof when synchronized.
 */
const KEY = 'jamanvaar_staff_session';
export interface RefundApprovalScope { action: 'REFUND'; paymentId: string; amountPaise: number; idempotencyKey: string }

interface Held {
  session?: { token: string; expiresAt: string; staffId: string; staffName: string; roleId: string };
  approval?: { token: string; expiresAt: string; staffName: string; scope?: RefundApprovalScope };
}

type Fetcher = (path: string, init?: RequestInit) => Promise<Response>;

let held: Held = {};
let scope = '';
let terminal: 'pos' | 'captain' | undefined;
const vaultScope = (app: string, restaurantId: string | null) =>
  restaurantId ? 'jamanvaar:proof:' + app + ':' + restaurantId : '';

function invalidateOtherTab(event: StorageEvent) {
  if (event.key === null || (scope && event.key === scope)) {
    epoch++;
    held = {};
  }
}
let epoch = 0;

function load(): Held {
  if (held.approval && !alive(held.approval.expiresAt)) held.approval = undefined;
  if (held.session && !alive(held.session.expiresAt)) { epoch++; save({}); }
  return held;
}

function save(next: Held): Promise<void> {
  const changed = held.session !== next.session || !next.session;
  held = next;
  if (!scope || !changed) return Promise.resolve();
  return persistProof(scope, next.session && JSON.stringify(next.session)).catch(() => {
    // Memory-only on insecure origins, private browsers or exhausted device storage.
  });
}

/** Renew a session once it has less than this left (sessions last 12 hours), so a long shift never runs out. */
export const STAFF_SESSION_RENEW_WHEN_LEFT_MS = 6 * 60 * 60 * 1000;

const alive = (expiresAt: string | undefined) => !!expiresAt && Date.parse(expiresAt) > Date.now();

async function post(fetcher: Fetcher, path: string, pin: string, scope?: RefundApprovalScope, auditContext?: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetcher(path, { method: 'POST', body: JSON.stringify({ pin, ...(scope ? { scope } : {}), ...(auditContext ? { auditContext } : {}) }) });
    if (!res.ok) return null;
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return null; // offline or unreachable
  }
}

export class StaffSession {
  static async initialize(app: 'pos' | 'captain', restaurantId: string | null): Promise<void> {
    const start = ++epoch;
    held = {};
    terminal = app;
    scope = vaultScope(app, restaurantId);
    if (typeof window !== 'undefined') window.addEventListener('storage', invalidateOtherTab);
    try {
      const previous = localStorage.getItem(KEY) ?? sessionStorage.getItem(KEY);
      localStorage.removeItem(KEY);
      sessionStorage.removeItem(KEY);
      if (!scope) return;
      const restore = JSON.parse(localStorage.getItem('jamanvaar:session:' + app + ':v1') || 'null');
      if (!restore || restore.restaurantId !== restaurantId || restore.appType !== app ||
          !Number.isSafeInteger(restore.lastActiveAt) || restore.lastActiveAt > Date.now() || Date.now() - restore.lastActiveAt > 7200000) {
        await save({});
        return;
      }
      const raw = await restoreProof(scope).catch(() => undefined);
      if (epoch !== start) return;
      const record = raw ? JSON.parse(raw) : previous ? JSON.parse(previous)?.session : null;
      if (!record || record.staffId !== restore.userId || typeof record.token !== 'string' || !alive(record.expiresAt)) {
        await save({});
        return;
      }
      const { token, staffId, staffName, roleId, expiresAt } = record;
      held = { session: { token, staffId, staffName, roleId, expiresAt } };
      if (!raw) await persistProof(scope, JSON.stringify(held.session));
    } catch { /* Terminal billing remains usable without persistent storage. */ }
  }


  /** The signed session of whoever is signed in, or undefined when none is held (or it has expired). */
  static sessionToken(): string | undefined {
    const s = load().session;
    return s && alive(s.expiresAt) ? s.token : undefined;
  }

  /** The signed manager approval, valid for a few minutes after a manager override. */
  static approvalToken(): string | undefined {
    const a = load().approval;
    return a && alive(a.expiresAt) ? a.token : undefined;
  }

  static approvalScope(): RefundApprovalScope | undefined {
    const a = load().approval; return a && alive(a.expiresAt) ? a.scope : undefined;
  }
  /** Accept only a server-issued, short-lived, action-scoped remote refund approval. */
  static acceptRemoteApproval(token:string,expiresAt:string,staffName:string,scope:RefundApprovalScope):boolean {
    if(!token||!alive(expiresAt)||Date.parse(expiresAt)>Date.now()+3*60_000||scope.action!=='REFUND')return false;
    save({...load(),approval:{token,expiresAt,staffName,scope}});return true;
  }

  /** Called after the local PIN check succeeds. Asks the server to sign the person in; a manager session is also a standing approval. */
  static async signIn(pin: string, fetcher: Fetcher): Promise<boolean> {
    const start = ++epoch;
    void save({});
    // The app can be activated after boot, while the sign-in screen is open.
    if (terminal) {
      try { scope = vaultScope(terminal, localStorage.getItem('jamanvaar_' + terminal + '_restaurant_id')); }
      catch { scope = ''; }
    }
    const r = await post(fetcher, '/api/v1/staff/sign-in', pin);
    if (start !== epoch) return false;
    if (!r || typeof r.sessionToken !== 'string') {
      this.clear();
      return false;
    }
    await save({ session: { token: r.sessionToken, expiresAt: String(r.expiresAt), staffId: String(r.staffId), staffName: String(r.staffName), roleId: String(r.roleId) } });
    return start === epoch;
  }

  /**
   * Called after a manager override PIN is accepted on the terminal: asks the server for the
   * approval to stamp onto that action. `auditContext` (POS audit follow-up #6) is purely
   * descriptive -- it has no say in the approval itself, it only tells the server's audit entry
   * WHAT was approved (e.g. a high discount's amount/percent/order) when the action isn't a
   * REFUND, which already carries that detail in its own signed `scope`.
   */
  static async approve(pin: string, fetcher: Fetcher, scope?: RefundApprovalScope, auditContext?: Record<string, unknown>): Promise<boolean> {
    const start = epoch;
    const r = await post(fetcher, '/api/v1/staff/verify-manager-pin', pin, scope, auditContext);
    if (start !== epoch || !r || typeof r.approvalToken !== 'string') return false;
    save({ ...load(), approval: { token: r.approvalToken, expiresAt: String(r.approvalExpiresAt), staffName: String(r.staffName ?? ''), scope } });
    return true;
  }

  /** Who the held session names, or undefined. */
  static staffId(): string | undefined {
    const s = load().session;
    return s && alive(s.expiresAt) ? s.staffId : undefined;
  }

  /**
   * Called when a terminal restores its signed-in staff member at startup: keeps the server proof only if it names that same
   * person (or clears it when nobody is restored), so a proof can never outlive, or belong to someone other than, the person
   * signed in on screen.
   */
  static keepOnlyFor(staffId: string | null | undefined): void {
    const s = load().session;
    if (s && s.staffId !== staffId) this.clear();
  }

  /**
   * While the terminal is in use, swaps the held session for a fresh one before it runs out (the server checks the person is
   * still active in the same role). Best effort: offline, or a server without this endpoint, keeps the current one; a refusal
   * (the person was deactivated or changed role) drops it, exactly as an expired one would be.
   */
  static async renewIfDue(fetcher: Fetcher, now = Date.now()): Promise<void> {
    const held = load();
    const s = held.session;
    if (!s || !alive(s.expiresAt) || Date.parse(s.expiresAt) - now > STAFF_SESSION_RENEW_WHEN_LEFT_MS) return;
    let res: Response;
    try {
      res = await fetcher('/api/v1/staff/session/renew', { method: 'POST', body: JSON.stringify({ sessionToken: s.token }) });
    } catch {
      return; // offline: try again on the next heartbeat
    }
    if (res.status === 403) {
      if (load().session?.token === s.token) this.clear();
      return;
    }
    if (!res.ok) return;
    const r = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!r || typeof r.sessionToken !== 'string' || load().session?.token !== s.token) return; // signed out or replaced meanwhile
    await save({ ...load(), session: { token: r.sessionToken, expiresAt: String(r.expiresAt), staffId: s.staffId, staffName: String(r.staffName ?? s.staffName), roleId: String(r.roleId ?? s.roleId) } });
  }

  /**
   * POS audit follow-up #1/#3: a wrong PIN the terminal checked against its own locally-synced
   * copy -- staff sign-in or a manager override -- used to never tell the server at all, so the
   * server's own lockout counters only ever moved for a script calling verify-manager-pin/sign-in
   * directly, never for a human standing at the counter. This reports the failure (never the
   * guessed PIN itself) so both paths share one lockout. Best effort: offline, or if the request
   * fails outright, the local-only lockout is still what runs; this never blocks the UI on it.
   */
  static async reportFailedAttempt(context: 'STAFF_LOGIN' | 'MANAGER_OVERRIDE', fetcher: Fetcher): Promise<{ locked: boolean; lockedForMs: number } | null> {
    try {
      const res = await fetcher('/api/v1/staff/pin-attempt-failed', { method: 'POST', body: JSON.stringify({ context }) });
      if (!res.ok) return null;
      const r = (await res.json()) as { locked?: unknown; lockedForMs?: unknown };
      return { locked: r.locked === true, lockedForMs: typeof r.lockedForMs === 'number' ? r.lockedForMs : 0 };
    } catch {
      return null; // offline or unreachable -- the local lockout is the fallback
    }
  }

  static clear(): void {
    epoch++;
    void save({});
  }
}
