import React, { useState } from 'react';
import { LogOut, Store, KeyRound, X } from 'lucide-react';
import { checkTerminalOwner, releaseTerminalOnServer, TerminalOwnerAuthError, type TerminalDeviceType, type TerminalRestaurant } from '@jamanvaar/sync';
import { rememberActivationSession } from '@jamanvaar/sync';

/**
 * Shared owner/manager steps for staff terminals (POS, KDS, Captain, Kiosk):
 *  - TerminalOwnerSignIn: first-time setup step 1 -- Restaurant ID + owner/manager password, so the terminal knows (and shows)
 *    which restaurant it is being connected to before an activation key is spent on it.
 *  - TerminalConnectingTo: shown above the activation key field, with a Log out button back to step 1.
 *  - TerminalLogoutButton: on the PIN screen, logs this terminal out of its restaurant -- only with that restaurant's own
 *    owner/manager ID + password, so a cashier cannot disconnect a counter mid-service.
 * Nothing is stored; daily use stays a staff PIN.
 */

const field = 'w-full rounded-xl border border-[#E5DFD3] bg-white px-3.5 py-3 text-sm text-[#0B253A] outline-none focus:border-[#E66817] focus:ring-2 focus:ring-[#E66817]/20';
const primary = 'w-full min-h-11 rounded-xl bg-[#0B253A] px-4 py-3 text-sm font-bold text-white disabled:opacity-50';
/** "Step 1 of 2 · Sign in" -- the only heading each setup step needs. */
export const TerminalStepHeading: React.FC<{ step: 1 | 2; title: string }> = ({ step, title }) => (
  <div>
    <p className="text-[11px] font-bold uppercase tracking-wide text-[#E66817]">Step {step} of 2</p>
    <h3 className="text-xl font-bold text-[#0B253A]">{title}</h3>
  </div>
);

const errorText = (e: unknown) => (e instanceof TerminalOwnerAuthError || e instanceof Error ? e.message : 'Something went wrong. Please try again.');

export interface TerminalOwnerSignInProps {
  apiBase: string;
  deviceType: TerminalDeviceType;
  /** Called once the owner/manager is verified for a terminal that is not connected yet. */
  onVerified: (session: { restaurant: TerminalRestaurant; ownerName: string }) => void;
  /** Optional restaurant ID to pre-fill (e.g. the last one used on this device). */
  defaultRestaurantCode?: string;
}

export const TerminalOwnerSignIn: React.FC<TerminalOwnerSignInProps> = ({ apiBase, deviceType, onVerified, defaultRestaurantCode }) => {
  const [code, setCode] = useState(defaultRestaurantCode ?? '');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      rememberActivationSession(deviceType);
      const result = await checkTerminalOwner({ apiBase, deviceType, restaurantCode: code, password });
      if (result.kind === 'OTHER_RESTAURANT') { setError('This device is connected to a different restaurant. Log it out there first.'); return; }
      setPassword('');
      if (result.kind === 'NEW_TERMINAL') rememberActivationSession(deviceType, result.activationSessionToken);
      onVerified({ restaurant: result.restaurant, ownerName: result.user.fullName });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} className="space-y-3" data-testid="terminal-owner-signin" noValidate>
      <TerminalStepHeading step={1} title="Sign in" />
      <p className="text-xs text-slate-500 -mt-1">Owner or manager · needed only once</p>
      <label className="block text-xs font-bold text-slate-600">Email or Jaman ID
        <input className={`${field} mt-1`} value={code} onChange={(e) => { setCode(e.target.value); setError(''); }} placeholder="owner@example.com or JM9876543210" autoComplete="username" aria-label="Email or Jaman ID" />
      </label>
      <label className="block text-xs font-bold text-slate-600">Password
        <input className={`${field} mt-1`} type="password" value={password} onChange={(e) => { setPassword(e.target.value); setError(''); }} placeholder="Password" autoComplete="current-password" aria-label="Owner or manager password" />
      </label>
      {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800">{error}</p>}
      <button type="submit" className={primary} disabled={busy || !code.trim() || !password}>{busy ? 'Checking…' : 'Continue'}</button>
    </form>
  );
};

/** "Connecting to <restaurant>" with a Log out button, shown above the activation key field. */
export const TerminalConnectingTo: React.FC<{ restaurant: TerminalRestaurant; ownerName: string; onLogout: () => void }> = ({ restaurant, ownerName, onLogout }) => (
  <div className="flex items-center justify-between gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3" data-testid="terminal-connecting-to">
    <div className="flex items-center gap-2.5 min-w-0">
      <Store className="w-5 h-5 text-emerald-700 shrink-0" />
      <div className="min-w-0">
        <p className="text-sm font-bold text-[#0B253A] truncate" data-testid="terminal-restaurant-name">{restaurant.name}{restaurant.city ? `, ${restaurant.city}` : ''}</p>
        <p className="text-xs text-slate-600 truncate">Signed in as {ownerName}</p>
      </div>
    </div>
    <button type="button" onClick={onLogout} className="shrink-0 inline-flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-white px-3 py-2 text-xs font-bold text-emerald-900" aria-label="Log out">
      <LogOut className="w-3.5 h-3.5" /> Log out
    </button>
  </div>
);

export interface TerminalLogoutButtonProps {
  apiBase: string;
  deviceType: TerminalDeviceType;
  restaurantName: string;
  deviceId: string | null;
  /** This terminal's credential, or how to recover it (it may only live in an httpOnly cookie after a reload). */
  deviceToken?: string | null | (() => Promise<string>);
  /** Clears this terminal's local pairing and reloads (the app's own resetTerminal). Called after the server releases it. */
  onLoggedOut: () => void;
  className?: string;
}

/**
 * "Log out of <restaurant>" for the PIN screen. Needs that restaurant's own owner/manager ID + password (anti-theft and
 * anti-accident: a cashier cannot disconnect a counter). On success the server releases the terminal and it returns to setup.
 */
export const TerminalLogoutButton: React.FC<TerminalLogoutButtonProps> = ({ apiBase, deviceType, restaurantName, deviceId, deviceToken, onLoggedOut, className }) => {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const close = () => { setOpen(false); setCode(''); setPassword(''); setError(''); };
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!deviceId) { onLoggedOut(); return; }
    setBusy(true);
    setError('');
    try {
      const token = typeof deviceToken === 'function' ? await deviceToken() : deviceToken;
      const result = await checkTerminalOwner({ apiBase, deviceType, restaurantCode: code, password, deviceId, deviceToken: token });
      if (result.kind !== 'THIS_TERMINAL') {
        setError(`Wrong Restaurant ID or password for ${restaurantName}.`);
        return;
      }
      await releaseTerminalOnServer({ apiBase, deviceId, accessToken: result.accessToken });
      onLoggedOut();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={className ?? 'inline-flex items-center gap-1.5 rounded-xl border border-[#E5DFD3] bg-white px-3 py-2 text-xs font-bold text-[#0B253A] hover:border-[#E66817]'} data-testid="terminal-logout">
        <LogOut className="w-3.5 h-3.5" /> Log out of this restaurant
      </button>
      {open && (
        <div className="fixed inset-0 z-[300] flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-label="Log out of this restaurant">
          <form onSubmit={submit} className="w-full max-w-sm space-y-3 rounded-2xl bg-white p-5 shadow-xl" noValidate>
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-[#0B253A] flex items-center gap-2"><KeyRound className="w-4 h-4" /> Log out of {restaurantName}?</h3>
                <p className="text-xs text-slate-600 mt-1">The owner or a manager must confirm. To use this terminal again you will need an activation key.</p>
              </div>
              <button type="button" onClick={close} aria-label="Cancel" className="p-1 text-slate-500"><X className="w-4 h-4" /></button>
            </div>
            <input className={field} value={code} onChange={(e) => { setCode(e.target.value); setError(''); }} placeholder="Restaurant ID" aria-label="Restaurant ID" autoComplete="username" />
            <input className={field} type="password" value={password} onChange={(e) => { setPassword(e.target.value); setError(''); }} placeholder="Password" aria-label="Owner or manager password" autoComplete="current-password" />
            {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800">{error}</p>}
            <div className="flex gap-2">
              <button type="button" onClick={close} className="flex-1 min-h-11 rounded-xl border border-[#E5DFD3] px-4 text-sm font-bold text-[#0B253A]">Cancel</button>
              <button type="submit" className="flex-1 min-h-11 rounded-xl bg-rose-600 px-4 text-sm font-bold text-white disabled:opacity-50" disabled={busy || !code.trim() || !password}>{busy ? 'Logging out…' : 'Log out'}</button>
            </div>
          </form>
        </div>
      )}
    </>
  );
};
