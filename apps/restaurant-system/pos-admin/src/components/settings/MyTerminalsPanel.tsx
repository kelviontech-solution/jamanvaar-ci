import React, { useEffect, useState } from 'react';
import {
  isCloudConnected,
  isCloudLoggedIn,
  fetchMyDevices,
  releaseDevice,
  CloudApiError,
  type CloudTenantDevice
} from '../../cloud/cloudClient';
import { MonitorSmartphone, Ban, AlertTriangle } from 'lucide-react';

const DEVICE_TYPE_LABEL: Record<string, string> = {
  POS: 'POS Terminal',
  KDS: 'Kitchen Display',
  CAPTAIN: 'Floor Handheld',
  KIOSK: 'Customer Kiosk',
  POS_ADMIN: 'Restaurant Admin Console'
};

/**
 * Self-service remote release (design:
 * docs/superpowers/specs/2026-12-22-terminal-login-and-rebinding-design.md): the owner/manager's
 * view of this restaurant's own terminals, with a Deactivate action that releases one so any
 * restaurant's activation key can claim it next -- no uninstall needed, and no physical access to
 * the terminal required either, since the release already drops it to its activation screen on its
 * own next heartbeat.
 */
export const MyTerminalsPanel: React.FC = () => {
  const [connected] = useState(isCloudConnected());
  const [loggedIn, setLoggedIn] = useState(isCloudLoggedIn());
  const [devices, setDevices] = useState<CloudTenantDevice[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [releasingId, setReleasingId] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  // POS audit follow-up #2: "why" is required before this destructive action runs, recorded
  // in the same audit entry as who released it and when.
  const [reason, setReason] = useState('');

  async function refresh() {
    setLoadError('');
    try {
      setDevices(await fetchMyDevices());
      setLoadError('');
      setLoggedIn(true);
    } catch (err) {
      if (err instanceof CloudApiError && err.status === 401) setLoggedIn(false);
      else setLoadError(err instanceof CloudApiError ? err.message : 'Could not load terminals');
    }
  }

  useEffect(() => {
    if (connected && loggedIn) void refresh();
  }, [connected, loggedIn]);

  if (!connected) return null;
  if (!loggedIn) {
    return (
      <div className="bg-white rounded-2xl p-5 border border-jaman-border shadow-2xs">
        <div className="flex items-center gap-2 mb-1">
          <MonitorSmartphone className="w-4 h-4 text-slate-500" />
          <h3 className="text-sm font-bold text-jaman-navy">My Terminals</h3>
        </div>
        <p className="text-[11px] text-slate-500">Sign in to JAMANVAAR Cloud above to manage this restaurant's terminals.</p>
      </div>
    );
  }

  async function handleRelease(deviceId: string) {
    const trimmedReason = reason.trim();
    if (trimmedReason.length < 3) {
      setLoadError('Enter why this terminal is being released.');
      return;
    }
    setReleasingId(deviceId);
    try {
      await releaseDevice(deviceId, trimmedReason);
      setConfirmId(null);
      setReason('');
      await refresh();
    } catch (err) {
      setLoadError(err instanceof CloudApiError ? err.message : 'Could not release this terminal');
    } finally {
      setReleasingId(null);
    }
  }

  const active = (devices ?? []).filter((d) => d.status !== 'REVOKED');

  if (devices === null) {
    return loadError ? (
      <div role="alert" className="form-error flex flex-wrap items-center justify-between gap-2">
        {loadError}
        <button type="button" className="min-h-11 px-3 font-bold underline" onClick={() => void refresh()}>Retry</button>
      </div>
    ) : (
      <p role="status" className="p-4 text-sm text-slate-600">Loading terminals...</p>
    );
  }

  return (
    <div className="bg-white rounded-2xl p-5 border border-jaman-border shadow-2xs space-y-3">
      <div className="flex items-center gap-2">
        <MonitorSmartphone className="w-4 h-4 text-slate-500" />
        <h3 className="text-sm font-bold text-jaman-navy">My Terminals</h3>
      </div>
      <p className="text-[11px] text-slate-500">
        Every POS, Kitchen Display, Floor Handheld, Kiosk and Restaurant Admin device this restaurant has activated.
        Deactivating one disconnects it from this restaurant &mdash; any restaurant's activation key can then claim
        it, with no reinstall needed on the device itself.
      </p>

      {loadError && <div className="form-error">{loadError}</div>}

      {active.length === 0 ? (
        <p className="text-[11px] text-slate-500">No active terminals yet.</p>
      ) : (
        <div className="divide-y divide-slate-100 border border-jaman-border rounded-2xl overflow-hidden">
          {active.map((d) => (
            <div key={d.id} className="flex items-center justify-between px-3.5 py-2.5 bg-white gap-2">
              <div className="min-w-0">
                <div className="text-xs font-bold text-jaman-navy truncate">{d.name ?? 'Unnamed terminal'}</div>
                <div className="text-[11px] text-slate-500 font-medium">
                  {DEVICE_TYPE_LABEL[d.type] ?? d.type} &middot; {d.health}
                </div>
              </div>
              {confirmId === d.id ? (
                <div className="flex flex-col items-end gap-1.5 shrink-0">
                  <span className="text-[11px] font-bold text-rose-700 flex items-center gap-1">
                    <AlertTriangle className="w-3 h-3" /> Disconnect this terminal?
                  </span>
                  <input
                    type="text"
                    autoFocus
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="Why? (required)"
                    className="min-h-8 w-44 rounded-lg border border-jaman-border px-2 text-[11px]"
                  />
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={releasingId === d.id || reason.trim().length < 3}
                      onClick={() => void handleRelease(d.id)}
                      className="px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold cursor-pointer disabled:opacity-50"
                    >
                      {releasingId === d.id ? 'Releasing\u2026' : 'Confirm'}
                    </button>
                    <button type="button" onClick={() => { setConfirmId(null); setReason(''); }} className="text-[11px] font-bold text-slate-500 hover:underline cursor-pointer">
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmId(d.id)}
                  title="Deactivate this terminal"
                  className="text-slate-500 hover:text-rose-600 cursor-pointer shrink-0"
                >
                  <Ban className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
