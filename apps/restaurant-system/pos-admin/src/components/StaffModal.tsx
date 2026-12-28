import React, { useState, useEffect } from 'react';
import { User as UserType } from '@jamanvaar/types';
import { Modal, Button, FormInput, FormSelect } from '@jamanvaar/ui';
import { StaffRepository, StaffScheduleRepository } from '@jamanvaar/database';
import { syncStaffUsers, pendingStaffChanges } from '@jamanvaar/sync';
import { copyText } from '@jamanvaar/utils';
import { Check, Copy, KeyRound } from 'lucide-react';

interface StaffModalProps {
  isOpen: boolean;
  onClose: () => void;
  staffToEdit: UserType | null;
  onSaved: () => void;
}

/**
 * BUG-005/006/009/010/011: this used to offer a fixed, hardcoded set of role values
 * (OWNER/MANAGER/CASHIER/CAPTAIN/CHEF) that matched none of the real role ids
 * (`role-cashier`, `role-manager`, ...), so Edit Employee always fell back to the first
 * option — "Restaurant Owner" — even for a cashier, and saving without touching the
 * dropdown silently promoted that employee. The dropdown now lists this restaurant's
 * real roles. It also no longer invents an "@jamanvaar.local" email, and issues (or
 * resets) a real, working PIN — shown once — which is the "assign PIN to staff from
 * Restaurant Admin" the owner asked for.
 */
export const StaffModal: React.FC<StaffModalProps> = ({
  isOpen,
  onClose,
  staffToEdit,
  onSaved
}) => {
  const roles = StaffRepository.getAllRoles();
  // B2-012: this defaulted to roles[0]?.id, which happens to be 'role-super-admin' /
  // "Super Admin / Owner" — the *most* privileged role, given by accident to any new
  // employee whose creator didn't touch the dropdown. Fail-safe default is the other way
  // round: the least-privileged role in the list (Kitchen Chef, view-only), same principle
  // BUG-084 already applied to the platform-side team-invite dialog. This also covers the
  // "staffToEdit.roleId is falsy" fallback a few lines down, which had the identical bug.
  const leastPrivilegedRoleId = roles[roles.length - 1]?.id ?? roles[0]?.id ?? '';
  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [roleId, setRoleId] = useState(leastPrivilegedRoleId);
  const [isActive, setIsActive] = useState(true);
  const [hourlyPay, setHourlyPay] = useState('');
  const [formError, setFormError] = useState('');
  const [pinMode, setPinMode] = useState<'keep' | 'auto' | 'custom'>('auto');
  const [customPin, setCustomPin] = useState('');
  const [repeatPin, setRepeatPin] = useState('');
  const [saving, setSaving] = useState(false);
  const [customSaved, setCustomSaved] = useState(false);
  const apps = (['POS', 'Captain', 'KDS'] as const).filter(name =>
    StaffRepository.canUseTerminal(roleId, name === 'Captain' ? 'CAPTAIN' : name));
  const access = [...apps, ...(['role-super-admin', 'role-manager'].includes(roleId) ? ['Kiosk Staff Mode'] : [])].join(', ');
  const [issuedPin, setIssuedPin] = useState<string | null>(null);
  const [pinCopied, setPinCopied] = useState(false);
  const [pinSyncStatus, setPinSyncStatus] = useState<'syncing' | 'synced' | 'pending'>('syncing');

  // BUG: a PIN just issued here worked on POS/Captain/KDS/Kiosk only once the admin had
  // clicked "Done" and walked over -- not because Done does anything, but because the actual
  // cloud push ran as a fire-and-forget microtask nobody waited on, so it just happened to
  // land by the time they got there. Awaiting the same syncStaffUsers({push:true}) call
  // StaffRolesModule already uses for staff removal tells the admin the true state instead.
  const syncIssuedPin = async () => {
    setPinSyncStatus('syncing');
    try {
      await syncStaffUsers({ push: true });
      setPinSyncStatus(pendingStaffChanges() ? 'pending' : 'synced');
    } catch {
      setPinSyncStatus('pending');
    }
  };

  useEffect(() => {
    setPinMode(staffToEdit ? 'keep' : 'auto');
    setCustomPin('');
    setRepeatPin('');
    setCustomSaved(false);
    setFormError('');
    setIssuedPin(null);
    setPinCopied(false);
    if (staffToEdit) {
      setFullName(staffToEdit.fullName);
      setUsername(staffToEdit.username);
      setEmail(staffToEdit.email || '');
      setPhone(staffToEdit.phone || '');
      setRoleId(staffToEdit.roleId || leastPrivilegedRoleId);
      setIsActive(staffToEdit.isActive ?? true);
      const rate = StaffScheduleRepository.getPayRates()[staffToEdit.id];
      setHourlyPay(rate ? String(rate) : '');
    } else {
      setFullName('');
      setUsername('');
      setEmail('');
      setPhone('');
      setRoleId(leastPrivilegedRoleId);
      setIsActive(true);
      setHourlyPay('');
    }
  }, [staffToEdit, isOpen]);

  const handleNameChange = (val: string) => {
    setFullName(val);
    if (!staffToEdit) {
      setUsername(val.toLowerCase().replace(/[^a-z0-9]+/g, ''));
    }
  };

  const handleResetPin = async (id: string) => {
    const result = await StaffRepository.resetPin(id, pinMode === 'custom' ? customPin : undefined);
    if (!result) throw new Error('Employee no longer available. Reopen Team and permissions.');
    if (pinMode === 'custom') setCustomSaved(true);
    else setIssuedPin(result.issuedPin);
    setPinCopied(false);
    StaffRepository.updateUser(id, { fullName, username, email, phone, roleId, isActive });
    void syncIssuedPin();
  };

  const handleCopyPin = async () => {
    if (!issuedPin) return;
    if (await copyText(issuedPin)) {
      setPinCopied(true);
      setTimeout(() => setPinCopied(false), 2000);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    if (saving) return;
    if (!fullName.trim() || !username.trim()) {
      setFormError('Full name and username are required.');
      return;
    }
    if (!roleId) {
      setFormError('Choose a role.');
      return;
    }

    if (pinMode === 'custom' && (!/^[0-9]{4}$/.test(customPin) || customPin !== repeatPin)) {
      setFormError('Enter the same four digits in both PIN fields.');
      return;
    }
    setSaving(true);
    try {
      const fields = { fullName, username, email, phone, roleId, isActive };
      if (staffToEdit) {
        if (pinMode === 'keep') StaffRepository.updateUser(staffToEdit.id, fields);
        else await handleResetPin(staffToEdit.id);
        StaffScheduleRepository.setPayRate(staffToEdit.id, Number(hourlyPay));
        onSaved();
        if (pinMode === 'keep') onClose();
      } else {
        const created = await StaffRepository.createUser(fields, pinMode === 'custom' ? customPin : undefined);
        StaffScheduleRepository.setPayRate(created.id, Number(hourlyPay));
        if (pinMode === 'custom') setCustomSaved(true);
        else setIssuedPin(created.issuedPin ?? null);
        onSaved();
        if (created.issuedPin) void syncIssuedPin();
      }
      setCustomPin('');
      setRepeatPin('');
    } catch (error) {
      setFormError(error instanceof Error && /^(Choose |The staff list|Employee no longer)/.test(error.message)
        ? error.message : 'Could not save this employee. Check the staff list and retry.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={() => { if (!saving) onClose(); }}
      title={staffToEdit ? `Edit Employee: ${staffToEdit.fullName}` : 'Add New Staff Member'}
      maxWidth="md"
    >
      {issuedPin || customSaved ? (
        <div className="space-y-4 py-1">
          <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 text-center space-y-2">
            {customSaved ? <p className="text-sm font-bold">Custom PIN saved for {fullName}.</p> : <>
            <p className="text-xs font-bold text-emerald-800">
              {staffToEdit ? 'New PIN issued.' : 'Staff member created.'} This PIN is shown only once — note it down now.
            </p>
            <div className="text-3xl font-bold tracking-[0.3em] text-jaman-navy font-mono">{issuedPin}</div>
            <button
              type="button"
              onClick={handleCopyPin}
              className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-700 hover:text-emerald-900 cursor-pointer"
            >
              {pinCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {pinCopied ? 'Copied' : 'Copy PIN'}
            </button>
            </>}
            <p className="text-[11px] text-emerald-700">
              {isActive ? 'Allowed apps: ' + access : 'Inactive employee. Sign-in is disabled.'}
            </p>
            {pinSyncStatus === 'syncing' && (
              <p className="text-[11px] font-bold text-amber-700">Syncing staff changes...</p>
            )}
            {pinSyncStatus === 'synced' && (
              <p className="text-xs font-bold">Saved to cloud. Connected terminals apply it on their next sync.</p>
            )}
            {pinSyncStatus === 'pending' && (
              <div className="text-xs text-amber-800" role="status">
                Saved here. Other devices need to sync before the new PIN works.
                <button type="button" className="font-bold underline ml-2" onClick={syncIssuedPin}>Retry sync</button>
              </div>
            )}
          </div>
          <div className="flex justify-end pt-2 border-t border-slate-200">
            <Button
              variant="primary"
              onClick={() => {
                onClose();
              }}
            >
              Done
            </Button>
          </div>
        </div>
      ) : (
      <form onSubmit={handleSubmit} className="space-y-4 py-1">
        <div>
          <label className="block text-xs font-bold text-slate-600 mb-1">Full Employee Name *</label>
          <FormInput
            type="text"
            required
            value={fullName}
            onChange={(e) => handleNameChange(e.target.value)}
            placeholder="Employee's full name"

          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">Username / Login ID *</label>
            <FormInput
              type="text"
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="e.g. amitdave"
              mono
            />
          </div>
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">Assigned Role</label>
            <FormSelect
              value={roleId}
              onChange={(e) => setRoleId(e.target.value)}

            >
              {roles.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </FormSelect>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">Contact Phone</label>
            <FormInput
              type="text"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="e.g. +91 98250 12345"

            />
          </div>
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">Email Address (optional)</label>
            <FormInput
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="staff@example.com"

            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-bold text-slate-600 mb-1">Pay per hour, in rupees (optional)</label>
          <FormInput
            type="number"
            min="0"
            step="1"
            inputMode="decimal"
            value={hourlyPay}
            onChange={(e) => setHourlyPay(e.target.value)}
            placeholder="e.g. 120"

          />
          <p className="text-[11px] text-slate-500 mt-1">Used only for the labour cost report. Kept on this computer; it is never sent to POS, Captain or KDS.</p>
        </div>

        <div className="flex items-center justify-between gap-2 pt-1">
          <label className="flex items-center gap-2 text-xs font-bold text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={isActive}
              onChange={(e) => setIsActive(e.target.checked)}
              className="rounded"
            />
            <span>Active Employee (Permitted to log in and operate)</span>
          </label>
        </div>
        <fieldset disabled={saving} className="rounded-xl border border-slate-200 p-3 space-y-2 text-xs">
          <legend className="font-bold px-1"><KeyRound className="inline w-4 h-4 mr-1" />Staff sign-in PIN</legend>
          <div className="flex flex-wrap gap-3">
            {(['keep', 'auto', 'custom'] as const).map(mode => mode === 'keep' && !staffToEdit ? null : (
              <label key={mode} className="flex items-center gap-1 cursor-pointer">
                <input type="radio" name="staffPinMode" checked={pinMode === mode} onChange={() => {
                  setPinMode(mode); setCustomPin(''); setRepeatPin(''); setFormError('');
                }} />
                {mode === 'keep' ? 'Keep current PIN' : mode === 'auto' ? 'Generate a PIN' : 'Set my own PIN'}
              </label>
            ))}
          </div>
          {pinMode === 'custom' && <>
            <div className="grid grid-cols-2 gap-2">
              {(['New PIN', 'Confirm PIN'] as const).map((label, i) => (
                <label className="font-semibold" key={label}>{label}
                  <input className="block w-full mt-1 rounded-lg border border-slate-300 p-2 text-base tracking-widest"
                    type="password" inputMode="numeric" autoComplete="new-password" required maxLength={4}
                    value={i ? repeatPin : customPin}
                    onChange={e => (i ? setRepeatPin : setCustomPin)(e.target.value.replace(/[^0-9]/g, '').slice(0, 4))} />
                </label>
              ))}
            </div>
            <p>Choose a four-digit PIN for this employee only. Avoid simple sequences and repeated patterns.</p>
          </>}
          {staffToEdit && pinMode !== 'keep' && <p className="text-amber-800">Saving replaces the old PIN. Offline terminals update when they sync.</p>}
          <p className="text-slate-600">{isActive ? 'Works after sync on: ' + access : 'Sign-in disabled until this employee is active.'}</p>
        </fieldset>

        {formError && (
          <p className="text-xs font-bold text-rose-600 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2">
            {formError}
          </p>
        )}

        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
          <Button variant="outline" size="sm" type="button" disabled={saving} onClick={onClose}>
            Cancel
          </Button>
          <button
            disabled={saving}
            type="submit"
            className="min-h-11 px-4 py-2 bg-brand hover:bg-brand-hover active:bg-brand-press text-white font-bold text-sm rounded-xl shadow-xs transition-all active:scale-95"
          >
            {saving ? 'Saving...' : staffToEdit ? pinMode === 'keep' ? 'Save Changes' : 'Save & Reset PIN' : 'Create Staff Member & Issue PIN'}
          </button>
        </div>
      </form>
      )}
    </Modal>
  );
};
