/**
 * JAMANVAAR Session Persistence Service
 * =======================================
 * Offline-first, multi-app session persistence.
 * Stores auth tokens in localStorage under namespaced keys.
 * NEVER stores plain-text passwords or PINs.
 *
 * Key schema: jamanvaar:session:<app>
 * Apps: pos | admin | captain | kds | kiosk-admin | kiosk-user
 */

export type JamanAppType = 'pos' | 'admin' | 'captain' | 'kds' | 'kiosk-admin' | 'kiosk-user';

export type AuthStatus =
  | 'AUTH_LOADING'     // App startup: checking persisted session
  | 'AUTHENTICATED'    // Valid session found/restored
  | 'UNAUTHENTICATED'  // No valid session → show login
  | 'AUTH_EXPIRED'     // Session was found but is expired
  | 'AUTH_LOGGING_OUT'; // Logout in progress

export interface PersistedSession {
  /** Unique session token (non-sensitive) */
  sessionToken: string;
  /** App namespace — prevents cross-app session bleed */
  appType: JamanAppType;
  /** User identity */
  userId: string;
  fullName: string;
  roleId: string;
  /** Restaurant context */
  restaurantId: string;
  /** Terminal/Station context */
  terminalId?: string;
  stationId?: string;
  stationName?: string;
  /** Business day context */
  businessDayId?: string;
  /** Active POS tab to restore navigation */
  activeTab?: string;
  /**
   * security-audit LOW-05: whether the terminal was locked when this session
   * was last touched. Persisted (not just held in component/store state) so
   * a webview reload — Ctrl+R, a crash-recovery "Restore Workspace" button,
   * or the accelerator itself — restores a locked terminal locked, instead of
   * silently dropping back into the previously signed-in user's unlocked
   * session with no PIN prompt.
   */
  locked?: boolean;
  /** Expiry timestamp (ms since epoch) */
  expiresAt: number;
  /** Wall-clock of last activity (used for lock-after-inactivity) */
  lastActiveAt: number;
}

const SESSION_VERSION = 1;
const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
export const ADMIN_SESSION_IDLE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Staff terminals (POS, KDS, Captain) ask for the staff PIN again after this long with nobody using the screen --
 * the restaurant's own choice: short enough that a walk-up stranger can't use an unattended counter, long enough that
 * a quiet afternoon doesn't mean re-typing the PIN all day. Restaurant Admin keeps its own owner sign-in instead.
 */
export const TERMINAL_IDLE_LOCK_MS = 2 * 60 * 60 * 1000;
const IDLE_LOCKED_APPS: ReadonlySet<JamanAppType> = new Set<JamanAppType>(['pos', 'kds', 'captain']);
const idleFor = (session: { lastActiveAt?: number }, now: number) => (typeof session.lastActiveAt === 'number' ? now - session.lastActiveAt : 0);

function storageKey(app: JamanAppType): string {
  return `jamanvaar:session:${app}:v${SESSION_VERSION}`;
}

/** Generate a non-cryptographic session token (sufficient for offline-first) */
function generateToken(): string {
  const rand = () => Math.random().toString(36).slice(2);
  return `${rand()}${rand()}${Date.now().toString(36)}`;
}

export const SessionPersistence = {
  /**
   * Save a session after successful login.
   * Must NOT include passwords or PINs.
   */
  save(app: JamanAppType, data: Omit<PersistedSession, 'sessionToken' | 'expiresAt' | 'lastActiveAt' | 'appType'>): PersistedSession {
    const session: PersistedSession = {
      ...data,
      appType: app,
      sessionToken: generateToken(),
      expiresAt: Date.now() + (app === 'admin' ? ADMIN_SESSION_IDLE_MS : SESSION_TTL_MS),
      lastActiveAt: Date.now()
    };
    try {
      localStorage.setItem(storageKey(app), JSON.stringify(session));
    } catch {
      // localStorage may be unavailable (private mode, storage full) — fail silently
    }
    return session;
  },

  /** Load and validate a session for a specific app. Returns null if missing/expired. */
  load(app: JamanAppType): PersistedSession | null {
    try {
      const raw = localStorage.getItem(storageKey(app));
      if (!raw) return null;
      const session = JSON.parse(raw) as PersistedSession;
      // Guard: must belong to this app
      if (session.appType !== app) return null;
      // Guard: must not be expired. Staff terminals have no fixed end: only the 2-hour idle rule below asks for the PIN
      // again, so a counter in constant use is not interrupted once a day (the owner's choice, 2026-12-25).
      if (app === 'admin' && idleFor(session, Date.now()) >= ADMIN_SESSION_IDLE_MS) {
        SessionPersistence.clear(app);
        return null;
      }
      if (app !== 'admin' && !IDLE_LOCKED_APPS.has(app) && Date.now() > session.expiresAt) {
        SessionPersistence.clear(app);
        return null;
      }
      // Guard: a staff terminal left untouched for TERMINAL_IDLE_LOCK_MS needs the PIN again.
      if (IDLE_LOCKED_APPS.has(app) && idleFor(session, Date.now()) > TERMINAL_IDLE_LOCK_MS) {
        SessionPersistence.clear(app);
        return null;
      }
      return session;
    } catch {
      return null;
    }
  },

  /** Touch last-active timestamp to extend inactivity window */
  touch(app: JamanAppType): void {
    try {
      const raw = localStorage.getItem(storageKey(app));
      if (!raw) return;
      const session = JSON.parse(raw) as PersistedSession;
      if (app === 'admin' && idleFor(session, Date.now()) >= ADMIN_SESSION_IDLE_MS) { SessionPersistence.clear(app); return; }
      session.lastActiveAt = Date.now();
      if (app === 'admin') session.expiresAt = Date.now() + ADMIN_SESSION_IDLE_MS;
      localStorage.setItem(storageKey(app), JSON.stringify(session));
    } catch {
      // silently ignore
    }
  },

  /** Update a field inside the active session (e.g. activeTab) */
  update(app: JamanAppType, patch: Partial<PersistedSession>): void {
    try {
      const raw = localStorage.getItem(storageKey(app));
      if (!raw) return;
      const session = { ...JSON.parse(raw) as PersistedSession, ...patch };
      localStorage.setItem(storageKey(app), JSON.stringify(session));
    } catch {
      // silently ignore
    }
  },

  /** Clear the session for a specific app (called on logout) */
  clear(app: JamanAppType): void {
    try {
      localStorage.removeItem(storageKey(app));
    } catch {
      // silently ignore
    }
  },

  /** Check whether a valid (non-expired) session exists */
  isValid(app: JamanAppType): boolean {
    return SessionPersistence.load(app) !== null;
  }
};

/**
 * Keeps a staff terminal's session alive while people use it, and ends it after TERMINAL_IDLE_LOCK_MS of no taps or key
 * presses (also checked when the app comes back from the background). `onIdle` should run the app's own staff logout, which
 * shows the PIN pad. Returns a cleanup function. Safe outside a browser (does nothing).
 */
export function startTerminalIdleLock(app: JamanAppType, onIdle: () => void, options: { idleMs?: number; checkEveryMs?: number } = {}): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const idleMs = options.idleMs ?? TERMINAL_IDLE_LOCK_MS;
  let lastTouch = 0;
  const activity = () => {
    const now = Date.now();
    if (now - lastTouch < 30_000) return; // at most one storage write every 30 s
    lastTouch = now;
    SessionPersistence.touch(app);
  };
  // A screen that reads its own session (KDS shows the chef's name) runs SessionPersistence.load(), which deletes a session
  // idle for too long: a session that was there and is now gone is the same as idle, or an open screen never locked.
  let seenSession = false;
  const check = () => {
    try {
      const raw = localStorage.getItem(storageKey(app));
      if (!raw) {
        if (seenSession) onIdle();
        return;
      }
      seenSession = true;
      const session = JSON.parse(raw) as { lastActiveAt?: number };
      if (idleFor(session, Date.now()) > idleMs) onIdle();
    } catch {
      // unreadable session: the next load() decides
    }
  };
  const events = ['pointerdown', 'keydown', 'touchstart', 'wheel'] as const;
  events.forEach((e) => window.addEventListener(e, activity, { passive: true }));
  const onVisible = () => { if (document.visibilityState === 'visible') check(); };
  document.addEventListener('visibilitychange', onVisible);
  const timer = window.setInterval(check, options.checkEveryMs ?? 60_000);
  activity();
  return () => {
    events.forEach((e) => window.removeEventListener(e, activity));
    document.removeEventListener('visibilitychange', onVisible);
    window.clearInterval(timer);
  };
}
