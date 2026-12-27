export type Copy = { createdAt: string; verificationStatus?: string; sourceKind?: string };
export type BackupStatus = {
  offsite?: boolean;
  encryptionEnabled?: boolean;
  monthlySince?: string;
  deviceId: string;
  requested: string | null;
  device: Copy | null;
  daily: Copy | null;
  weekly: Copy | null;
  monthly: Copy | null;
  dailySince: string;
  weeklySince: string;
  next: string | null;
  weeklyNext: string | null;
  monthlyNext: string | null;
  timezone: string;
};
export type Protection = {
  phase: 'inactive' | 'checking' | 'offline' | 'retry' | 'uploading' | 'saved' | 'busy';
  status?: BackupStatus;
  pending?: number;
  message?: string;
  nextCheck?: number;
  checked?: number;
};
const idle: Protection = { phase: 'inactive' };
let view = idle;
const listeners = new Set<() => void>();
function publish(next: Protection) {
  view = next;
  listeners.forEach((fn) => fn());
}
export function readProtection() {
  return view;
}
export function subscribeProtection(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
let active: ((force: boolean) => void) | undefined;
export function requestDeviceBackup() {
  active?.(true);
}

interface Options {
  device: () => string | null;
  scope: () => string;
  pending: () => number;
  snapshot: () => Promise<unknown>;
  minutes: number;
  fetch: (path: string, options: RequestInit) => Promise<Response>;
}
const path = '/api/v1/devices/me/backups';
export async function fingerprint(text: string) {
  if (!globalThis.crypto?.subtle) return '';
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, '0')).join('');
}
type Checkpoint = {
  force?: boolean;
  issue?: 'SIZE' | 'CAPTURE' | 'UPLOAD' | null;
  status?: BackupStatus;
  digest?: string;
  id?: string;
  retry?: boolean;
  checked?: number;
};
function read(key: string): Checkpoint {
  try {
    return JSON.parse(localStorage.getItem(key) || '{}') ?? {};
  } catch {
    return {};
  }
}
function write(key: string, state: Checkpoint) {
  try {
    localStorage.setItem(key, JSON.stringify(state));
  } catch {
    /* An unavailable cache only disables deduplication. */
  }
}

// Persist only retry intent. Rebuild from the device's current durable records so
// retries coalesce and never leave an unencrypted second copy in localStorage.
export function startAutomaticBackup(opts: Options) {
  let stopped = false,
    running = false,
    failures = 0,
    timer: ReturnType<typeof setTimeout> | undefined;
  const controller = new AbortController();
  let bound: string | undefined,
    queued = false;
  async function post(route: string, body: string) {
    const response = await opts.fetch(route, { method: 'POST', body, signal: controller.signal });
    if (!response.ok) throw new Error(String(response.status));
    return response.json();
  }
  const schedule = (ms: number) => {
    clearTimeout(timer);
    if (!stopped) timer = setTimeout(() => void tick(false), ms);
  };
  async function tick(force: boolean) {
    if (stopped) return;
    if (running) {
      if (force) queued = true;
      return;
    }
    const id = opts.device();
    if (!id) {
      publish(idle);
      schedule(60000);
      return;
    }
    const scope = opts.scope();
    const key = 'jamanvaar:device-backup:v1:' + id + ':' + scope;
    if (bound !== key) {
      bound = key;
      publish({ phase: 'checking' });
    }
    const current = () => !stopped && opts.device() === id && opts.scope() === scope;
    const checkpoint = read(key);
    force = force || !!checkpoint.force;
    if (force) {
      checkpoint.force = true;
      write(key, checkpoint);
    }
    if (!view.status && checkpoint.status?.deviceId === id)
      publish({ ...view, status: checkpoint.status, checked: checkpoint.checked });
    running = true;
    let delay = 60000;
    let stage: 'status' | 'capture' | 'upload' = 'status';
    try {
      const pending = opts.pending();
      if (view.pending !== pending) publish({ ...view, pending });
      if (force) queued = false;
      if (navigator.onLine === false) throw new Error('offline');
      const status: BackupStatus = await post(path + '/status', JSON.stringify({ pending, issue: checkpoint.issue }));
      if (!current()) return;
      if (status.deviceId !== id) throw new Error('identity');
      publish({ ...view, status, pending });
      const next = (checkpoint.checked || 0) + opts.minutes * 60000;
      const fresh =
        !!status.device &&
        Date.now() - Date.parse(status.device.createdAt) < 86400000 &&
        status.device.verificationStatus !== 'CORRUPT';
      const saved = (checked: number) => {
        failures = 0;
        publish({ phase: 'saved', status, pending, checked, nextCheck: checked + opts.minutes * 60000 });
      };
      if (
        !force &&
        !status.requested &&
        !checkpoint.retry &&
        fresh &&
        checkpoint.checked &&
        Date.now() < next &&
        checkpoint.checked <= Date.now()
      ) {
        saved(checkpoint.checked);
        delay = Math.min(delay, next - Date.now());
        return;
      }
      write(key, { ...checkpoint, force: force || queued, retry: true });
      stage = 'capture';
      const data = await opts.snapshot();
      if (!current()) return;
      if (!data) {
        publish({ phase: 'busy', status, pending });
        delay = 30000;
        return;
      }
      const text = JSON.stringify(data);
      const digest = await fingerprint(text);
      if (!current()) return;
      if (
        force ||
        status.requested ||
        !fresh ||
        !digest ||
        digest !== checkpoint.digest ||
        checkpoint.id !== status.device?.createdAt
      ) {
        stage = 'upload';
        publish({ phase: 'uploading', status, pending });
        const copy = await post(path, JSON.stringify({ data, requested: status.requested }));
        if (!current()) return;
        if (
          !copy?.id ||
          !Number.isFinite(Date.parse(copy.createdAt)) ||
          copy.status !== 'COMPLETED' ||
          copy.verificationStatus === 'CORRUPT'
        )
          throw new Error('unconfirmed');
        status.device = { createdAt: copy.createdAt, verificationStatus: copy.verificationStatus, sourceKind: copy.sourceKind };
        status.requested = null;
      }
      const checked = Date.now();
      write(key, { status, digest, id: status.device?.createdAt, checked, force: queued, retry: false, issue: null });
      saved(checked);
    } catch (error) {
      if (!current()) return;
      const code = error instanceof Error ? error.message : '';
      if (stage !== 'status') checkpoint.issue = code === '413' ? 'SIZE' : stage === 'capture' ? 'CAPTURE' : 'UPLOAD';
      write(key, { ...checkpoint, force: force || queued, retry: true });
      delay = Math.min(300000, 15000 * 2 ** Math.min(5, failures++));
      publish({
        ...view,
        phase: navigator.onLine === false ? 'offline' : 'retry',
        nextCheck: Date.now() + delay,
        message:
          code === '413'
            ? 'The backup exceeds the upload limit. Contact support.'
            : stage === 'capture'
              ? 'Could not read local records. We will retry automatically.'
              : ['401', '403', 'identity'].includes(code)
                ? 'Check device activation and sign in again.'
                : 'The cloud has not confirmed this backup. We will retry automatically.'
      });
    } finally {
      running = false;
      if (queued && !stopped) {
        queued = false;
        void tick(true);
      } else schedule(delay);
    }
  }
  const wake = () => void tick(false);
  const resume = () => {
    if (!document.hidden) wake();
  };
  const run = (force: boolean) => {
    if (force && running && bound) {
      write(bound, { ...read(bound), force: true });
    }
    void tick(force);
  };
  active = run;
  window.addEventListener('online', wake);
  window.addEventListener('offline', wake);
  document.addEventListener('visibilitychange', resume);
  wake();
  return () => {
    stopped = true;
    controller.abort();
    clearTimeout(timer);
    window.removeEventListener('online', wake);
    window.removeEventListener('offline', wake);
    document.removeEventListener('visibilitychange', resume);
    if (active === run) {
      active = undefined;
      publish(idle);
    }
  };
}
