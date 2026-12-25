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

/**
 * Kept with the terminal's other sign-in state, so it survives closing and reopening the app. It used to live in sessionStorage,
 * which a closed app loses: the staff member was still signed in on screen (SessionPersistence, 2-hour idle rule), but the server
 * had no proof of who they were, and a manager's cancel, refund, big discount or credit then failed to sync (STAFF_UNVERIFIED).
 * Logging out, the 2-hour idle lock and a failed sign-in all clear it.
 */
function load(): Held {
  try {
    const raw = globalThis.localStorage?.getItem(KEY) ?? globalThis.sessionStorage?.getItem(KEY); // sessionStorage: held before this change
    return JSON.parse(raw ?? '{}') as Held;
  } catch {
    return {};
  }
}

function save(h: Held): void {
  try {
    if (globalThis.localStorage) {
      globalThis.localStorage.setItem(KEY, JSON.stringify(h));
      globalThis.sessionStorage?.removeItem(KEY);
    } else {
      globalThis.sessionStorage?.setItem(KEY, JSON.stringify(h)); // no durable storage here: this session only
    }
  } catch {
    /* storage unavailable: the proof lives only until reload */
  }
}

/** Renew a session once it has less than this left (sessions last 12 hours), so a long shift never runs out. */
export const STAFF_SESSION_RENEW_WHEN_LEFT_MS = 6 * 60 * 60 * 1000;

const alive = (expiresAt: string | undefined) => !!expiresAt && Date.parse(expiresAt) > Date.now();

async function post(fetcher: Fetcher, path: string, pin: string, scope?: RefundApprovalScope): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetcher(path, { method: 'POST', body: JSON.stringify({ pin, ...(scope ? { scope } : {}) }) });
    if (!res.ok) return null;
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return null; // offline or unreachable
  }
}

export class StaffSession {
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
    const r = await post(fetcher, '/api/v1/staff/sign-in', pin);
    if (!r || typeof r.sessionToken !== 'string') {
      this.clear();
      return false;
    }
    save({ session: { token: r.sessionToken, expiresAt: String(r.expiresAt), staffId: String(r.staffId), staffName: String(r.staffName), roleId: String(r.roleId) } });
    return true;
  }

  /** Called after a manager override PIN is accepted on the terminal: asks the server for the approval to stamp onto that action. */
  static async approve(pin: string, fetcher: Fetcher, scope?: RefundApprovalScope): Promise<boolean> {
    const r = await post(fetcher, '/api/v1/staff/verify-manager-pin', pin, scope);
    if (!r || typeof r.approvalToken !== 'string') return false;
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
      if (load().session?.token === s.token) save({ ...load(), session: undefined });
      return;
    }
    if (!res.ok) return;
    const r = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!r || typeof r.sessionToken !== 'string' || load().session?.token !== s.token) return; // signed out or replaced meanwhile
    save({ ...load(), session: { token: r.sessionToken, expiresAt: String(r.expiresAt), staffId: s.staffId, staffName: String(r.staffName ?? s.staffName), roleId: String(r.roleId ?? s.roleId) } });
  }

  static clear(): void {
    save({});
  }
}
