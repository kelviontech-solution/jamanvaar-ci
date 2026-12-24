import React, { useState } from 'react';
import { captainDb } from '@jamanvaar/database';
import { JamanvaarAuthLayout, APP_HERO_IMAGES, JAMANVAARStartup, TerminalLogoutButton } from '@jamanvaar/ui';
import { captainOwnerLogin, releaseCaptainTerminal, CloudApiError, TERMINAL_API_BASE, getCaptainDeviceId, getCaptainDeviceTokenForLogout, resetTerminal } from '../../cloud/cloudClient';
import { AlertCircle, ArrowRight, KeyRound } from 'lucide-react';

/**
 * The PIN keypad sign-in screen. Extracted from App.tsx. Owns its own PIN-entry state (pinInput,
 * pinError) since nothing outside this screen needs them -- the parent only needs to know the
 * result of a login attempt via `login`.
 */
export const CaptainSignInScreen: React.FC<{
  login: (pin: string) => Promise<boolean>;
  loginError: string | null;
  loginAsOwnerOrManager: (fullName: string, role: 'OWNER' | 'MANAGER') => void;
}> = ({ login, loginError, loginAsOwnerOrManager }) => {
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState(false);

  // Owner/manager password escape hatch (design:
  // docs/superpowers/specs/2026-12-22-terminal-login-and-rebinding-design.md) — Captain has no
  // separate Settings screen, so release lives here too, alongside sign-in.
  const [ownerPanelOpen, setOwnerPanelOpen] = useState(false);
  const [restaurantCode, setRestaurantCode] = useState('');
  const [ownerPassword, setOwnerPassword] = useState('');
  const [ownerBusy, setOwnerBusy] = useState(false);
  const [ownerError, setOwnerError] = useState('');
  const [ownerAccessToken, setOwnerAccessToken] = useState<string | null>(null);
  const [ownerFullName, setOwnerFullName] = useState('');
  const [ownerRole, setOwnerRole] = useState<'OWNER' | 'MANAGER'>('MANAGER');

  async function handleOwnerLogin(e: React.FormEvent) {
    e.preventDefault();
    setOwnerBusy(true);
    setOwnerError('');
    try {
      const result = await captainOwnerLogin(restaurantCode.trim(), ownerPassword);
      if (!result.matchesThisRestaurant) {
        setOwnerError('This tablet belongs to a different restaurant. Ask its current owner or manager to release it from here, or from Restaurant Admin, before activating it for this one.');
        return;
      }
      // The server's login-owner call also accepts ACCOUNTANT (same adminOnly rule pos-admin
      // uses), but an accountant login must never grant a manager-level floor session.
      if (result.user.role !== 'OWNER' && result.user.role !== 'MANAGER') {
        setOwnerError('This login can\u2019t be used to sign in at a terminal. Ask an owner or manager.');
        return;
      }
      setOwnerAccessToken(result.accessToken);
      setOwnerFullName(result.user.fullName);
      setOwnerRole(result.user.role);
    } catch (err) {
      setOwnerError(err instanceof CloudApiError ? err.message : 'Could not sign in. Check this device\u2019s internet connection and try again.');
    } finally {
      setOwnerBusy(false);
    }
  }

  async function handleRelease() {
    if (!ownerAccessToken) return;
    setOwnerBusy(true);
    setOwnerError('');
    try {
      await releaseCaptainTerminal(ownerAccessToken);
      window.location.reload();
    } catch (err) {
      setOwnerError(err instanceof CloudApiError ? err.message : 'Could not release this tablet.');
    } finally {
      setOwnerBusy(false);
    }
  }

  // One path for typed and keypad entry, so a wrong PIN always shows the error and clears the
  // entry (BUG-105: the keypad path used to ignore the result and jam at four digits).
  const attemptLogin = async (candidate: string) => {
    const ok = await login(candidate);
    setPinError(!ok);
    setPinInput('');
  };

  const handlePinSubmit = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!pinInput.trim()) return;
    attemptLogin(pinInput);
  };

  return (
    <JAMANVAARStartup appName="CAPTAIN APP" appType="CAPTAIN" minDurationMs={1500}>
      <JamanvaarAuthLayout
        appIdentity="CAPTAIN"
        appTitle="Floor Captain & Service"
        appSubtitle="High-Speed Table Orders & Service"
        restaurantName={captainDb.restaurant?.name}
        isLocalCoreUnauthorized={captainDb.isLocalCoreUnauthorized()}
        isLocalCoreConnected={captainDb.isLocalCoreConnected()}
        localCoreUrl={captainDb.getSyncServerUrl()}
        onPairLocalCore={(pin, url) => captainDb.pairLocalCore(pin, url)}
        healthCheckUrl={captainDb.localCoreHealthUrl()}
        heroHeadline="Touch-First Restaurant Floor Command"
        heroHighlightWord="Instant KOT"
        heroDescription="Real-time table ordering, live KDS food ready alerts, and fast billing requests with zero cloud latency."
        heroImages={APP_HERO_IMAGES.CAPTAIN}
      >
        <div className="space-y-6">
          <div>
            <h2 className="text-xl sm:text-2xl font-bold text-jaman-navy tracking-tight">
              Floor Captain Sign In
            </h2>
            <p className="text-xs sm:text-sm text-slate-500 font-medium mt-1">
              Enter your authorized 4-digit staff PIN to unlock this tablet
            </p>
          </div>

          {/* Authorized Staff Help Notice */}
          <div className="p-3.5 rounded-2xl bg-[#FDFBF7] border border-jaman-border flex items-center justify-between">
            <div>
              <span className="text-xs font-bold text-jaman-navy block">🔒 Registered Staff Access</span>
              <span className="text-[11px] text-slate-600 font-medium">Ask your manager for your 4-digit staff PIN</span>
            </div>
          </div>

          {/* PIN Input & Keypad */}
          <form onSubmit={handlePinSubmit} className="space-y-4">
            <div>
              <label htmlFor="captain-pin" className="block text-xs font-bold text-jaman-navy uppercase tracking-wider mb-2">
                Staff 4-Digit PIN
              </label>
              <div className="relative">
                <input
                  id="captain-pin"
                  type="password"
                  maxLength={4}
                  value={pinInput}
                  onChange={(e) => {
                    setPinError(false);
                    setPinInput(e.target.value);
                  }}
                  placeholder="• • • •"
                  className="w-full text-center text-2xl tracking-[0.5em] font-mono py-3.5 px-4 rounded-2xl bg-white border border-jaman-border focus:border-jaman-saffron focus:ring-2 focus:ring-jaman-saffron/20 outline-none text-jaman-navy"
                />
              </div>
              {pinError && (
                <p className="text-xs font-bold text-rose-600 mt-2 flex items-center gap-1">
                  <AlertCircle className="w-3.5 h-3.5" />
                  {loginError ?? 'Invalid staff PIN code. Please enter your authorized 4-digit PIN.'}
                </p>
              )}
            </div>

            {/* Touch Numpad */}
            <div className="grid grid-cols-3 gap-2 pt-2">
              {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((num) => (
                <button
                  key={num}
                  type="button"
                  onClick={() => {
                    if (pinInput.length < 4) {
                      setPinError(false);
                      const next = pinInput + num;
                      setPinInput(next);
                      if (next.length === 4) {
                        setTimeout(() => attemptLogin(next), 50);
                      }
                    }
                  }}
                  className="h-14 rounded-2xl bg-jaman-cream hover:bg-[#FFF4ED] hover:border-jaman-saffron border border-jaman-border text-lg font-bold font-mono text-jaman-navy active:scale-95 transition-all cursor-pointer flex items-center justify-center shadow-2xs"
                >
                  {num}
                </button>
              ))}
              <button
                type="button"
                onClick={() => {
                  setPinInput('');
                  setPinError(false);
                }}
                className="h-14 rounded-2xl bg-slate-100 hover:bg-slate-200 text-slate-600 text-xs font-bold uppercase tracking-wider active:scale-95 transition-all cursor-pointer flex items-center justify-center"
              >
                Clear
              </button>
              <button
                type="button"
                onClick={() => {
                  if (pinInput.length < 4) {
                    setPinError(false);
                    const next = pinInput + '0';
                    setPinInput(next);
                    if (next.length === 4) {
                      setTimeout(() => attemptLogin(next), 50);
                    }
                  }
                }}
                className="h-14 rounded-2xl bg-jaman-cream hover:bg-[#FFF4ED] hover:border-jaman-saffron border border-jaman-border text-lg font-bold font-mono text-jaman-navy active:scale-95 transition-all cursor-pointer flex items-center justify-center shadow-2xs"
              >
                0
              </button>
              <button
                type="button"
                onClick={() => setPinInput((prev) => prev.slice(0, -1))}
                className="h-14 rounded-2xl bg-slate-100 hover:bg-slate-200 text-slate-600 text-sm font-bold active:scale-95 transition-all cursor-pointer flex items-center justify-center"
              >
                ⌫
              </button>
            </div>

            <button
              type="submit"
              disabled={pinInput.length === 0}
              className="w-full py-4 rounded-2xl bg-jaman-navy hover:bg-[#163E5E] disabled:opacity-100 disabled:bg-[#5F6F80] disabled:shadow-none disabled:cursor-not-allowed text-white font-bold text-sm shadow-md transition-all active:scale-98 cursor-pointer flex items-center justify-center gap-2"
            >
              <span>Unlock Captain Terminal</span>
              <ArrowRight className="w-4 h-4 text-jaman-saffronText" />
            </button>
          </form>

          {!ownerPanelOpen ? (
            <button
              type="button"
              onClick={() => { setOwnerPanelOpen(true); setOwnerError(''); setOwnerAccessToken(null); }}
              className="w-full text-center text-xs font-bold text-slate-500 hover:text-jaman-navy underline cursor-pointer"
            >
              Use ID &amp; password instead
            </button>
          ) : ownerAccessToken ? (
            <div className="space-y-2.5 p-3.5 bg-jaman-cream border border-jaman-border rounded-2xl">
              <p className="text-xs font-bold text-jaman-navy">Signed in as {ownerFullName}. Choose what you need:</p>
              {ownerError && <div className="text-xs font-bold text-rose-700 bg-rose-50 border border-rose-200 px-3 py-2 rounded-xl text-center">{ownerError}</div>}
              <button type="button" disabled={ownerBusy} onClick={() => loginAsOwnerOrManager(ownerFullName, ownerRole)} className="w-full py-2.5 rounded-xl bg-jaman-navy hover:bg-[#163E5E] text-white font-black text-xs cursor-pointer">
                Continue to Floor Handheld
              </button>
              <button type="button" disabled={ownerBusy} onClick={() => void handleRelease()} className="w-full py-2.5 rounded-xl border border-rose-300 text-rose-700 hover:bg-rose-50 font-bold text-xs cursor-pointer disabled:opacity-50">
                {ownerBusy ? 'Releasing\u2026' : 'Release This Tablet'}
              </button>
            </div>
          ) : (
            <form onSubmit={handleOwnerLogin} className="space-y-2.5 p-3.5 bg-jaman-cream border border-jaman-border rounded-2xl">
              <div className="flex items-center gap-1.5 text-xs font-bold text-jaman-navy">
                <KeyRound className="w-3.5 h-3.5" />
                <span>Sign in with Restaurant ID &amp; owner password</span>
              </div>
              <input type="text" value={restaurantCode} onChange={(e) => { setRestaurantCode(e.target.value); setOwnerError(''); }} placeholder="Restaurant ID, e.g. JM9876543210" autoComplete="off" className="w-full bg-white border border-jaman-border rounded-xl px-3 py-2.5 text-sm font-semibold text-jaman-navy focus:outline-hidden focus:border-jaman-saffron" />
              <input type="password" value={ownerPassword} onChange={(e) => { setOwnerPassword(e.target.value); setOwnerError(''); }} placeholder="Owner or manager password" autoComplete="current-password" className="w-full bg-white border border-jaman-border rounded-xl px-3 py-2.5 text-sm font-semibold text-jaman-navy focus:outline-hidden focus:border-jaman-saffron" />
              {ownerError && <div className="text-xs font-bold text-rose-700 bg-rose-50 border border-rose-200 px-3 py-2 rounded-xl text-center">{ownerError}</div>}
              <div className="flex gap-2">
                <button type="button" onClick={() => { setOwnerPanelOpen(false); setOwnerError(''); setRestaurantCode(''); setOwnerPassword(''); }} className="flex-1 py-2.5 rounded-xl text-xs font-bold text-slate-500 hover:text-jaman-navy cursor-pointer">Cancel</button>
                <button type="submit" disabled={ownerBusy || !restaurantCode.trim() || !ownerPassword} className="flex-1 py-2.5 rounded-xl bg-jaman-navy hover:bg-[#163E5E] disabled:opacity-50 text-white font-black text-xs cursor-pointer">
                  {ownerBusy ? 'Signing In\u2026' : 'Sign In'}
                </button>
              </div>
            </form>
          )}
          <div className="flex justify-center">
            <TerminalLogoutButton apiBase={TERMINAL_API_BASE} deviceType="CAPTAIN" restaurantName={captainDb.restaurant?.name || 'this restaurant'} deviceId={getCaptainDeviceId()} deviceToken={getCaptainDeviceTokenForLogout()} onLoggedOut={() => { resetTerminal(); window.location.reload(); }} />
          </div>
        </div>
      </JamanvaarAuthLayout>
    </JAMANVAARStartup>
  );
};
