import React, { useState } from 'react';
import { db } from '@jamanvaar/database';
import { posOwnerLogin, releasePosTerminal, CloudApiError } from '../../cloud/cloudClient';

/**
 * Self-service release (design: docs/superpowers/specs/2026-12-22-terminal-login-and-rebinding-design.md):
 * frees this terminal from this restaurant so any restaurant's activation key can claim it next — no
 * reinstall needed. Requires this restaurant's own owner/manager password, entered fresh here (not just
 * a tap), since this is destructive to this terminal's current session.
 */
export function ReleaseTerminalPanel() {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [restaurantCode, setRestaurantCode] = useState('');
  const [password, setPassword] = useState('');
  // POS audit follow-up #2: "why" is required, not just the owner/manager credential this was
  // already gated behind — recorded in the same audit entry as who released it and when.
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function handleRelease(e: React.FormEvent) {
    e.preventDefault();
    const trimmedReason = reason.trim();
    if (trimmedReason.length < 3) {
      setError('Enter why this terminal is being released.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const result = await posOwnerLogin(restaurantCode.trim(), password);
      if (!result.matchesThisRestaurant) {
        setError('That ID and password do not match this terminal\u2019s restaurant.');
        return;
      }
      await releasePosTerminal(result.accessToken, trimmedReason);
      window.location.reload();
    } catch (err) {
      setError(err instanceof CloudApiError ? err.message : 'Could not release this terminal. Check this device\u2019s internet connection and try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="rounded-2xl border border-jaman-border bg-white p-5 space-y-4">
      <div>
        <h3 className="text-lg font-bold text-jaman-navy">Release this terminal</h3>
        <p className="text-sm text-slate-600 mt-1">
          Disconnects this terminal from {db.restaurant.name}. Any restaurant's activation key can then
          claim it — no reinstall needed. Do this only when this terminal is moving to a different
          restaurant, or is being retired from this one.
        </p>
      </div>
      {!confirmOpen ? (
        <button
          type="button"
          onClick={() => { setConfirmOpen(true); setError(''); }}
          className="min-h-11 rounded-xl border border-rose-300 text-rose-700 px-4 font-bold hover:bg-rose-50"
        >
          Release this terminal&hellip;
        </button>
      ) : (
        <form onSubmit={handleRelease} className="space-y-3 max-w-sm">
          <p className="text-sm font-bold text-rose-700 bg-rose-50 border border-rose-200 rounded-xl p-3">
            This terminal will stop working as a POS terminal for {db.restaurant.name}. Confirm with the
            owner or manager password to continue.
          </p>
          <label className="block text-sm font-semibold">Restaurant ID
            <input type="text" autoComplete="off" value={restaurantCode} onChange={(e) => { setRestaurantCode(e.target.value); setError(''); }} className="mt-1 block w-full min-h-11 rounded-xl border border-jaman-border px-3" />
          </label>
          <label className="block text-sm font-semibold">Owner or manager password
            <input type="password" autoComplete="current-password" value={password} onChange={(e) => { setPassword(e.target.value); setError(''); }} className="mt-1 block w-full min-h-11 rounded-xl border border-jaman-border px-3" />
          </label>
          <label className="block text-sm font-semibold">Why is this terminal being released?
            <textarea
              rows={2}
              value={reason}
              onChange={(e) => { setReason(e.target.value); setError(''); }}
              placeholder="e.g. Moving to the new counter terminal, old hardware retired"
              className="mt-1 block w-full rounded-xl border border-jaman-border px-3 py-2 text-sm"
            />
          </label>
          {error && <p role="alert" className="text-sm rounded-xl p-3 bg-rose-50 text-rose-800">{error}</p>}
          <div className="flex gap-3">
            <button type="button" onClick={() => { setConfirmOpen(false); setError(''); setRestaurantCode(''); setPassword(''); setReason(''); }} className="min-h-11 rounded-xl px-4 font-semibold text-slate-500 hover:text-jaman-navy">
              Cancel
            </button>
            <button type="submit" disabled={busy || !restaurantCode.trim() || !password || reason.trim().length < 3} className="min-h-11 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-40 text-white px-4 font-bold">
              {busy ? 'Releasing\u2026' : 'Release Terminal'}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
