import React, { useState } from 'react';
import { usePosStore } from '../../store/posStore';
import { db, StaffRepository } from '@jamanvaar/database';
import { JamanvaarAuthLayout, TerminalLogoutButton } from '@jamanvaar/ui';
import { posOwnerLogin, CloudApiError, TERMINAL_API_BASE, getPosDeviceId, resolvePosDeviceToken, resetTerminal } from '../../cloud/cloudClient';
import {
  Unlock,
  Delete,
  ShieldAlert,
  Check,
  KeyRound
} from 'lucide-react';

export const PosLogin: React.FC = () => {
  const { loginWithPin, loginAsOwnerOrManager, isOnline, toggleNetworkStatus } = usePosStore();
  const [ownerPanelOpen, setOwnerPanelOpen] = useState(false);
  const [restaurantCode, setRestaurantCode] = useState('');
  const [ownerPassword, setOwnerPassword] = useState('');
  const [ownerBusy, setOwnerBusy] = useState(false);
  const [ownerError, setOwnerError] = useState('');

  async function handleOwnerLogin(e: React.FormEvent) {
    e.preventDefault();
    setOwnerBusy(true);
    setOwnerError('');
    try {
      const result = await posOwnerLogin(restaurantCode.trim(), ownerPassword);
      if (!result.matchesThisRestaurant) {
        setOwnerError('This terminal belongs to a different restaurant. Ask its current owner or manager to release it — from this terminal\u2019s Settings, or from Restaurant Admin — before activating it here.');
        return;
      }
      // The server's login-owner call also accepts ACCOUNTANT (same adminOnly rule pos-admin
      // uses), but an accountant login must never grant a manager-level counter session here.
      if (result.user.role !== 'OWNER' && result.user.role !== 'MANAGER') {
        setOwnerError('This login can\u2019t be used to sign in at a terminal. Ask an owner or manager.');
        return;
      }
      loginAsOwnerOrManager(result.user.fullName, result.user.role);
    } catch (err) {
      setOwnerError(err instanceof CloudApiError ? err.message : 'Could not sign in. Check this device\u2019s internet connection and try again.');
    } finally {
      setOwnerBusy(false);
    }
  }
  // Only the people who work the counter are offered (BUG-118); a waiter's or chef's PIN is refused.
  const activeStaff = db.users.filter((u) => u.isActive && StaffRepository.canUseTerminal(u.roleId, 'POS'));
  const [selectedUser, setSelectedUser] = useState<(typeof db.users)[0] | null>(activeStaff[0] || null);
  const [pin, setPin] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [isVerifying, setIsVerifying] = useState(false);

  // B2-015: a `useEffect` keyed on `pin` used to clear the error message whenever `pin` changed
  // for *any* reason — including the failure path's own `setPin('')` right after
  // `setErrorMessage(res.error)`, which fires this effect on the very next render and erased
  // the message before it could ever be seen (checked live: not at 100ms, not at 2.5s — it was
  // gone immediately). Clearing the error only on a deliberate new keypress (here) — not as a
  // passive reaction to `pin` changing — means a failed attempt's message survives until the
  // cashier actually starts a new PIN.
  const handleKeyPress = (num: string) => {
    if (pin.length < 4) {
      if (errorMessage) setErrorMessage('');
      const next = pin + num;
      setPin(next);
      // Auto-submit at 4 digits, matching Captain's and KDS's PIN pads —
      // requiring a separate "unlock" tap after typing the full PIN is
      // friction hit on every login/shift-change, on every terminal.
      if (next.length === 4) {
        setTimeout(() => handleSubmit(next), 50);
      }
    }
  };

  const handleDelete = () => {
    setPin((prev) => prev.slice(0, -1));
  };

  const handleClear = () => {
    setPin('');
    setErrorMessage('');
  };

  const handleSubmit = (overridePin?: string) => {
    const pinToUse = overridePin || pin;
    if (pinToUse.length !== 4) {
      setErrorMessage('Please enter your complete 4-digit staff PIN.');
      return;
    }

    setIsVerifying(true);
    setTimeout(async () => {
      if (!selectedUser) {
        setIsVerifying(false);
        setErrorMessage('Select your name first.');
        setPin('');
        return;
      }
      const res = await loginWithPin(pinToUse, selectedUser.id);
      setIsVerifying(false);
      if (!res.success) {
        setErrorMessage(res.error || 'Incorrect PIN. Please try again.');
        setPin('');
      }
    }, 200);
  };

  return (
    <JamanvaarAuthLayout
      appIdentity="POS"
      appTitle="POS Counter"
      appSubtitle="Enter your 4-digit staff PIN to continue"
      restaurantName={db.restaurant.name}
      isOnline={isOnline}
      onToggleNetwork={toggleNetworkStatus}
      isLocalCoreUnauthorized={db.isLocalCoreUnauthorized()}
          isLocalCoreConnected={db.isLocalCoreConnected()}
          localCoreUrl={db.getSyncServerUrl()}
          onPairLocalCore={(pin, url) => db.pairLocalCore(pin, url)}
      healthCheckUrl={db.localCoreHealthUrl()}
      heroHeadline="Smart Billing."
      heroHighlightWord="Better Dining."
      heroDescription="Fast, reliable and easy-to-use restaurant POS software built for modern Indian restaurants."
      capabilities={[
        { label: 'Fast Billing', icon: 'zap' },
        { label: 'Instant KOT', icon: 'printer' },
        { label: 'Table Management', icon: 'table' },
        { label: 'Offline First', icon: 'cloud' }
      ]}
      footerNote="Role-Based Security • Instant Offline Boot • Role-based access"
    >
      {/* Staff Profile Cards (48-56px Touch Targets) — every active staff member this
          restaurant's owner/manager has actually created in Restaurant Admin, not a
          fixed "first 4" slice and no demo shortcut (BUG-005). */}
      {activeStaff.length === 0 ? (
        <div className="text-center py-4 px-3 bg-[#FFF7ED] border border-[#FDBA74] rounded-xl">
          <p className="text-xs font-bold text-jaman-navy">No staff have been set up yet.</p>
          <p className="text-[11px] text-slate-500 mt-1">
            Ask the restaurant owner or manager to add staff and issue PINs from Restaurant Admin → Staff &amp; Roles.
          </p>
        </div>
      ) : (
      <div className="space-y-1.5 pt-1" role="group" aria-labelledby="pos-staff-label">
        <p id="pos-staff-label" className="text-[10px] font-black uppercase tracking-wider text-slate-600 block text-left">
          Select Staff Profile
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-48 overflow-y-auto pr-0.5">
          {activeStaff.map((user, idx) => {
            const isSelected = selectedUser?.id === user.id;
            const avatarBg =
              idx === 0
                ? 'bg-emerald-100 text-emerald-800'
                : idx === 1
                ? 'bg-blue-100 text-blue-800'
                : idx === 2
                ? 'bg-amber-100 text-amber-800'
                : 'bg-purple-100 text-purple-800';

            return (
              <button
                key={user.id}
                type="button"
                onClick={() => {
                  setSelectedUser(user);
                  setPin('');
                  setErrorMessage('');
                }}
                className={`min-h-[52px] p-2.5 sm:p-3 rounded-2xl border text-left flex items-center gap-3 transition-all cursor-pointer ${
                  isSelected
                    ? 'bg-[#FFF7ED] border-2 border-jaman-saffron text-jaman-navy shadow-xs'
                    : 'bg-white border-jaman-border text-slate-700 hover:border-slate-300'
                }`}
              >
                <div
                  className={`w-9 h-9 rounded-full flex items-center justify-center font-black text-sm shrink-0 ${avatarBg}`}
                >
                  {user.fullName.charAt(0)}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="font-extrabold text-xs text-jaman-navy truncate leading-tight">
                    {user.fullName}
                  </div>
                  <div className="text-[10px] text-slate-500 font-medium truncate capitalize mt-0.5">
                    {user.roleId.replace('role-', '').replace('-', ' ')}
                  </div>
                </div>
                {isSelected && (
                  <div className="w-5 h-5 rounded-full bg-jaman-saffron flex items-center justify-center text-white shrink-0 shadow-2xs">
                    <Check className="w-3 h-3 stroke-[3]" />
                  </div>
                )}
              </button>
            );
          })}
        </div>
      </div>
      )}

      {/* 4-Digit PIN Indicator (○ ○ ○ ○) */}
      <div className="pt-2 flex flex-col items-center">
        <div className="flex items-center gap-3.5 my-1">
          {[0, 1, 2, 3].map((idx) => {
            const isFilled = pin.length > idx;
            return (
              <div
                key={idx}
                className={`w-4 h-4 sm:w-5 sm:h-5 rounded-full border-2 transition-all flex items-center justify-center ${
                  isFilled
                    ? 'border-jaman-navy bg-jaman-navy scale-110 shadow-xs'
                    : 'border-slate-300 bg-transparent'
                }`}
              />
            );
          })}
        </div>

        {errorMessage && (
          <div className="text-xs font-bold text-rose-700 bg-rose-50 border border-rose-200 px-3.5 py-1.5 rounded-xl my-1 text-center flex items-center gap-1.5 animate-shake">
            <ShieldAlert className="w-3.5 h-3.5 shrink-0 text-rose-600" />
            <span>{errorMessage}</span>
          </div>
        )}
      </div>

      {/* Large Touchscreen Numeric Keypad (1-9, C, 0, ⌫) */}
      <div className="grid grid-cols-3 gap-2 sm:gap-2.5 w-full max-w-xs mx-auto">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9', 'C', '0', '⌫'].map((key) => {
          const isAction = key === 'C' || key === '⌫';
          return (
            <button
              key={key}
              type="button"
              onClick={() => {
                if (key === 'C') handleClear();
                else if (key === '⌫') handleDelete();
                else handleKeyPress(key);
              }}
              className={`h-13 sm:h-14 rounded-2xl font-black text-xl sm:text-2xl flex items-center justify-center transition-all active:scale-95 select-none cursor-pointer border ${
                isAction
                  ? 'bg-slate-50 border-jaman-border text-rose-600 hover:bg-rose-50'
                  : 'bg-white border-jaman-border text-jaman-navy hover:border-jaman-saffron hover:bg-amber-50/30 shadow-2xs'
              }`}
            >
              {key === '⌫' ? (
                <div className="w-6 h-6 rounded-lg bg-rose-100 flex items-center justify-center text-rose-600">
                  <Delete className="w-4 h-4" />
                </div>
              ) : (
                key
              )}
            </button>
          );
        })}
      </div>

      {/* Large Unlock CTA Button */}
      <button
        type="button"
        onClick={() => handleSubmit()}
        disabled={pin.length !== 4 || isVerifying}
        className={`w-full py-3.5 sm:py-4 rounded-2xl font-black text-xs sm:text-sm uppercase tracking-wider flex items-center justify-center gap-2 transition-all shadow-md mt-1 ${
          pin.length === 4 && !isVerifying
            ? 'bg-jaman-saffron hover:bg-[#EA580C] text-white shadow-orange-500/25 cursor-pointer active:scale-[0.99]'
            : 'bg-slate-200 text-slate-500 cursor-not-allowed'
        }`}
      >
        <Unlock className="w-4 h-4" />
        <span>{isVerifying ? 'VERIFYING...' : 'UNLOCK TERMINAL'}</span>
      </button>

      {/* Log this terminal out of its restaurant (for a terminal connected to the wrong one). Needs that restaurant's own
          owner/manager ID + password, so staff cannot disconnect a counter by accident. */}
      <div className="flex justify-center pt-1">
        <TerminalLogoutButton apiBase={TERMINAL_API_BASE} deviceType="POS" restaurantName={db.restaurant.name || 'this restaurant'} deviceId={getPosDeviceId()} deviceToken={resolvePosDeviceToken} onLoggedOut={() => { resetTerminal(); window.location.reload(); }} />
      </div>

      {/* Owner/manager password escape hatch — not a day-to-day shortcut around the PIN pad above,
          but the exit when a PIN is forgotten, nobody is set up yet, or this terminal needs to be
          released to a different restaurant (see docs/superpowers/specs/2026-12-22-terminal-login-and-rebinding-design.md). */}
      {!ownerPanelOpen ? (
        <button
          type="button"
          onClick={() => { setOwnerPanelOpen(true); setOwnerError(''); }}
          className="w-full text-center text-xs font-bold text-slate-500 hover:text-jaman-navy underline cursor-pointer mt-1"
        >
          Use ID &amp; password instead
        </button>
      ) : (
        <form onSubmit={handleOwnerLogin} className="space-y-2.5 mt-1 p-3.5 bg-jaman-cream border border-jaman-border rounded-2xl">
          <div className="flex items-center gap-1.5 text-xs font-bold text-jaman-navy">
            <KeyRound className="w-3.5 h-3.5" />
            <span>Sign in with Restaurant ID &amp; owner password</span>
          </div>
          <input
            type="text"
            value={restaurantCode}
            onChange={(e) => { setRestaurantCode(e.target.value); setOwnerError(''); }}
            placeholder="Restaurant ID, e.g. JM9876543210"
            autoComplete="off"
            className="w-full bg-white border border-jaman-border rounded-xl px-3 py-2.5 text-sm font-semibold text-jaman-navy focus:outline-hidden focus:border-jaman-saffron"
          />
          <input
            type="password"
            value={ownerPassword}
            onChange={(e) => { setOwnerPassword(e.target.value); setOwnerError(''); }}
            placeholder="Owner or manager password"
            autoComplete="current-password"
            className="w-full bg-white border border-jaman-border rounded-xl px-3 py-2.5 text-sm font-semibold text-jaman-navy focus:outline-hidden focus:border-jaman-saffron"
          />
          {ownerError && (
            <div className="text-xs font-bold text-rose-700 bg-rose-50 border border-rose-200 px-3 py-2 rounded-xl text-center">
              {ownerError}
            </div>
          )}
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => { setOwnerPanelOpen(false); setOwnerError(''); setRestaurantCode(''); setOwnerPassword(''); }}
              className="flex-1 py-2.5 rounded-xl text-xs font-bold text-slate-500 hover:text-jaman-navy cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={ownerBusy || !restaurantCode.trim() || !ownerPassword}
              className="flex-1 py-2.5 rounded-xl bg-jaman-navy hover:bg-[#163E5E] disabled:opacity-50 text-white font-black text-xs cursor-pointer"
            >
              {ownerBusy ? 'Signing In\u2026' : 'Sign In'}
            </button>
          </div>
        </form>
      )}
    </JamanvaarAuthLayout>
  );
};
