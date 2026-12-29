import React, { useEffect, useRef, useState } from 'react';
import { registerFirstLoginHandler, type FirstLoginRequest } from '@jamanvaar/sync';

/** A single shared owner setup screen. It never stores a password or setup token. */
export function FirstLoginPasswordGate() {
  const [pending, setPending] = useState<FirstLoginRequest | null>(null);
  const resolveRef = useRef<{ resolve: (replacementSession: string) => void; reject: (error: Error) => void }>();
  const [password, setPassword] = useState(''), [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  useEffect(() => {
    const unregister = registerFirstLoginHandler(request => new Promise<string>((resolve, reject) => {
      if (resolveRef.current) { reject(new Error('Finish the password setup already open on this screen.')); return; }
      resolveRef.current = { resolve, reject };setPending(request);setPassword('');setConfirm('');setError('');
    }));
    return () => { unregister();resolveRef.current?.reject(new Error('Password setup closed. Your activation key has not been consumed.'));resolveRef.current=undefined; };
  }, []);
  if (!pending) return null;
  async function submit(event: React.FormEvent) {
    event.preventDefault();if (!pending) return;
    if (password !== confirm) { setError('Passwords do not match.');return; }
    setBusy(true);setError('');
    try {
      const response = await fetch(`${pending.apiBase}/api/v1/tenant-auth/complete-first-login`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ setupToken: pending.setupToken, newPassword: password }) });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(Array.isArray(data?.message) ? data.message.join('. ') : data?.message || 'Could not set your password. Try again.');
      if (typeof data?.activationSessionToken !== 'string') throw new Error('Sign in with your new password to finish activation. Your key is still available.');
      const done = resolveRef.current;resolveRef.current=undefined;setPending(null);setPassword('');setConfirm('');done?.resolve(data.activationSessionToken);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not set your password.'); }
    finally { setBusy(false); }
  }
  function cancel() { const done=resolveRef.current;resolveRef.current=undefined;setPending(null);setPassword('');setConfirm('');done?.reject(new Error('Password setup cancelled. Your activation key is still available.')); }
  const input='mt-2 w-full rounded-xl border border-slate-300 px-4 py-3 text-base';
  return <div className="fixed inset-0 z-[10000] flex items-center justify-center overflow-auto bg-slate-100 p-5" role="dialog" aria-modal="true" aria-labelledby="first-password-heading">
    <form onSubmit={submit} className="w-full max-w-md space-y-5 rounded-3xl bg-white p-7 shadow-xl">
      <p className="text-sm font-bold text-emerald-700">Activation key verified</p>
      <h1 id="first-password-heading" className="text-2xl font-bold text-slate-900">Choose your restaurant password</h1>
      <p className="text-sm text-slate-600">Do this once. Use this same password with your email or Jaman ID in all JAMANVAAR apps. Your phone number will stop working as a password.</p>
      <label className="block text-sm font-semibold">New password<input className={input} type="password" autoComplete="new-password" required autoFocus value={password} onChange={e=>setPassword(e.target.value)} /></label>
      <p className="text-xs text-slate-500">Use a strong password with uppercase and lowercase letters, a number and a symbol.</p>
      <label className="block text-sm font-semibold">Confirm new password<input className={input} type="password" autoComplete="new-password" required value={confirm} onChange={e=>setConfirm(e.target.value)} /></label>
      {error&&<p role="alert" className="text-sm text-rose-700">{error}</p>}
      <button type="submit" disabled={busy||!password||!confirm} className="w-full rounded-xl bg-slate-900 px-4 py-3 font-bold text-white disabled:opacity-50">{busy?'Saving…':'Save password and continue'}</button>
      <button type="button" disabled={busy} onClick={cancel} className="w-full text-sm text-slate-600">Cancel setup</button>
    </form>
  </div>;
}
