import React, { useState } from 'react';
import type { CustomerAccount } from '@jamanvaar/types';

/** The optional details a cashier can take while the guest is at the counter, beyond phone and name. */
export interface CustomerExtras {
  email: string;
  dob: string;
  anniversary: string;
  address: string;
  notes: string;
  tags: string[];
  whatsappConsent: boolean;
}

export const EMPTY_EXTRAS: CustomerExtras = { email: '', dob: '', anniversary: '', address: '', notes: '', tags: [], whatsappConsent: false };

const TAGS = ['VIP', 'REGULAR', 'CORPORATE', 'FAMILY', 'VEGAN', 'JAIN'];

/** What to save on the customer record: only what was filled in, so a blank field never wipes an existing value. */
export function extrasToUpdate(extras: CustomerExtras, staffName?: string): Partial<CustomerAccount> {
  const out: Partial<CustomerAccount> = {};
  if (extras.email.trim()) out.email = extras.email.trim();
  if (extras.dob) out.dob = extras.dob;
  if (extras.anniversary) out.anniversary = extras.anniversary;
  if (extras.address.trim()) out.address = extras.address.trim();
  if (extras.notes.trim()) out.notes = extras.notes.trim();
  if (extras.tags.length) out.tags = extras.tags;
  if (extras.whatsappConsent) out.marketingConsent = { email: false, whatsapp: true, source: 'POS_STAFF_ENTRY', at: new Date().toISOString(), ...(staffName ? { actorId: staffName } : {}) };
  return out;
}

const input = 'w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs text-jaman-navy focus:outline-none focus:border-jaman-saffron';

/** "More details" for a new customer, folded away so a quick sign-up stays two fields. */
export const CustomerExtraFields: React.FC<{ value: CustomerExtras; onChange: (next: CustomerExtras) => void }> = ({ value, onChange }) => {
  const [open, setOpen] = useState(false);
  const set = <K extends keyof CustomerExtras>(key: K, v: CustomerExtras[K]) => onChange({ ...value, [key]: v });
  return (
    <div className="rounded-xl border border-slate-200">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="w-full flex items-center justify-between px-3 py-2 text-xs font-bold text-jaman-navy">
        <span>{open ? '− Fewer details' : '+ More details (email, birthday, address, food notes)'}</span>
      </button>
      {open && (
        <div className="px-3 pb-3 space-y-2.5" data-testid="customer-extra-fields">
          <div>
            <label htmlFor="cx-email" className="text-xs font-bold text-slate-700 block mb-1">Email</label>
            <input id="cx-email" type="email" value={value.email} onChange={(e) => set('email', e.target.value)} placeholder="e.g. guest@example.com" className={input} />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label htmlFor="cx-dob" className="text-xs font-bold text-slate-700 block mb-1">Birthday</label>
              <input id="cx-dob" type="date" value={value.dob} onChange={(e) => set('dob', e.target.value)} className={input} />
            </div>
            <div>
              <label htmlFor="cx-anniversary" className="text-xs font-bold text-slate-700 block mb-1">Anniversary</label>
              <input id="cx-anniversary" type="date" value={value.anniversary} onChange={(e) => set('anniversary', e.target.value)} className={input} />
            </div>
          </div>
          <div>
            <label htmlFor="cx-address" className="text-xs font-bold text-slate-700 block mb-1">Address (for delivery)</label>
            <input id="cx-address" type="text" value={value.address} onChange={(e) => set('address', e.target.value)} placeholder="e.g. 12 Satellite Towers, Bodakdev" className={input} />
          </div>
          <div>
            <label htmlFor="cx-notes" className="text-xs font-bold text-slate-700 block mb-1">Food notes / allergies</label>
            <textarea id="cx-notes" rows={2} value={value.notes} onChange={(e) => set('notes', e.target.value)} placeholder="e.g. Jain, no onion or garlic. Likes table 12." className={input} />
          </div>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Customer tags">
            {TAGS.map((tag) => (
              <button type="button" key={tag} aria-pressed={value.tags.includes(tag)} onClick={() => set('tags', value.tags.includes(tag) ? value.tags.filter((t) => t !== tag) : [...value.tags, tag])}
                className={`px-2.5 py-1 rounded-xl text-[11px] font-bold ${value.tags.includes(tag) ? 'bg-jaman-saffron/10 text-jaman-saffronText ring-1 ring-inset ring-jaman-saffron/40' : 'bg-slate-50 border border-slate-200 text-slate-600'}`}>
                {tag}
              </button>
            ))}
          </div>
          <label className="flex items-center gap-2 text-xs font-bold text-slate-600">
            <input type="checkbox" checked={value.whatsappConsent} onChange={(e) => set('whatsappConsent', e.target.checked)} />
            <span>The guest agreed to get offers on WhatsApp</span>
          </label>
        </div>
      )}
    </div>
  );
};
