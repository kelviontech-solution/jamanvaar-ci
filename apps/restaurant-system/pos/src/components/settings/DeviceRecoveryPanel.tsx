import React from 'react';
import { ShieldCheck } from 'lucide-react';

/**
 * This terminal's local-only data (today's not-yet-synced orders, local settings) now backs up to the
 * cloud on its own whenever the device is online — see pushAutomaticDeviceBackup in usePosDeviceSync.ts
 * and POST /api/v1/devices/me/backups. There used to be a manual passphrase-protected export/verify flow
 * here, asking the restaurant owner to generate, remember and safely store an encryption passphrase
 * themselves — exactly the kind of thing "Offline First, it just works" is supposed to mean nobody has
 * to think about. Nothing here needs the owner's attention, so nothing here asks for it.
 */
export function DeviceRecoveryPanel() {
  return (
    <section className="rounded-2xl border border-jaman-border bg-white p-5 flex items-start gap-3">
      <ShieldCheck className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
      <div>
        <h3 className="text-sm font-bold text-jaman-navy">Device backup</h3>
        <p className="text-xs text-slate-600 mt-1">
          This terminal's data backs up to your restaurant's account automatically whenever it's online. There's nothing to set up or remember.
        </p>
      </div>
    </section>
  );
}
