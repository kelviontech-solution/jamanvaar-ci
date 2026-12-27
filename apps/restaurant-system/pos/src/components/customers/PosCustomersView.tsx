import { useSeesMoney } from '../common/useSeesMoney';
import { ModalBackdrop, useConfirm } from '@jamanvaar/ui';
import React, { useEffect, useMemo, useState } from 'react';
import { usePosStore, isManagerOrAboveRole } from '../../store/posStore';
import { db, CustomerRepository } from '@jamanvaar/database';
import { CustomerAccount } from '@jamanvaar/types';
import { formatINR } from '@jamanvaar/utils';
import { Users, Search, UserPlus, Gift, ShoppingBag, X, Trash2, Pencil, Mail, MapPin, Calendar, Tag, FileText, Sparkles, Award } from 'lucide-react';
import { CustomerExtraFields, EMPTY_EXTRAS, extrasToUpdate, type CustomerExtras } from './CustomerExtraFields';

const PROFILE_TAGS = ['VIP', 'REGULAR', 'CORPORATE', 'FAMILY', 'VEGAN', 'JAIN'];

export const PosCustomersView: React.FC = () => {
  const { setSelectedCustomer, setActiveTab, currentUser } = usePosStore();
  const canEditPoints = isManagerOrAboveRole(currentUser);
  const seesMoney = useSeesMoney();
  const [search, setSearch] = useState('');
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newName, setNewName] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [newReferredBy, setNewReferredBy] = useState('');
  const [newExtras, setNewExtras] = useState<CustomerExtras>(EMPTY_EXTRAS);
  const [noteDraft, setNoteDraft] = useState('');
  const [createError, setCreateError] = useState('');
  const [detailCustomer, setDetailCustomer] = useState<CustomerAccount | null>(null);
  const [editName, setEditName] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editAddress, setEditAddress] = useState('');
  const [editDob, setEditDob] = useState('');
  const [editAnniversary, setEditAnniversary] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [editTags, setEditTags] = useState<string[]>([]);
  const [editPoints, setEditPoints] = useState('0');
  const [editWhatsappConsent, setEditWhatsappConsent] = useState(false);
  const [editEmailConsent, setEditEmailConsent] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [deleting, setDeleting] = useState(false);
  const { confirm, confirmDialog } = useConfirm();

  useEffect(() => {
    setEditName(detailCustomer?.name || '');
    setEditEmail(detailCustomer?.email || '');
    setEditAddress(detailCustomer?.address || '');
    setEditDob(detailCustomer?.dob || '');
    setEditAnniversary(detailCustomer?.anniversary || '');
    setEditNotes(detailCustomer?.notes || '');
    setEditTags(detailCustomer?.tags && detailCustomer.tags.length > 0 ? detailCustomer.tags : ['REGULAR']);
    setEditPoints(String(detailCustomer?.loyaltyPoints ?? 0));
    setEditWhatsappConsent(detailCustomer?.marketingConsent?.whatsapp ?? false);
    setEditEmailConsent(detailCustomer?.marketingConsent?.email ?? false);
    setDetailError('');
  }, [detailCustomer]);

  const detailOrders = useMemo(
    () => (detailCustomer ? db.orders.filter((o) => o.customerPhone === detailCustomer.phone).sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()) : []),
    [detailCustomer]
  );
  const detailTotalSpend = useMemo(() => detailOrders.reduce((sum, o) => sum + o.totalAmount, 0), [detailOrders]);

  const toggleEditTag = (tag: string) => {
    setEditTags((prev) => (prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]));
  };

  const handleSaveDetail = (e: React.FormEvent) => {
    e.preventDefault();
    if (!detailCustomer) return;
    if (!editName.trim()) { setDetailError('Enter a name for this guest.'); return; }
    // security-audit MEDIUM pos-loyalty-01 (same class, different screen): loyalty points are real,
    // redeemable discount value, so only a manager or above can change an existing balance here — a
    // cashier can view it, but their own edit never reaches the saved record, even if the field were
    // tampered with client-side.
    let points = detailCustomer.loyaltyPoints;
    if (canEditPoints) {
      points = Number(editPoints);
      if (!Number.isFinite(points) || points < 0) { setDetailError('Enter a valid loyalty points balance.'); return; }
    }
    const consentChanged =
      editWhatsappConsent !== (detailCustomer.marketingConsent?.whatsapp ?? false) ||
      editEmailConsent !== (detailCustomer.marketingConsent?.email ?? false);
    CustomerRepository.updateCustomer(detailCustomer.phone, {
      name: editName.trim(),
      email: editEmail.trim(),
      address: editAddress.trim(),
      dob: editDob,
      anniversary: editAnniversary,
      notes: editNotes.trim(),
      tags: editTags,
      loyaltyPoints: points,
      ...(consentChanged
        ? { marketingConsent: { ...detailCustomer.marketingConsent, whatsapp: editWhatsappConsent, email: editEmailConsent, source: 'POS_STAFF_ENTRY', at: new Date().toISOString() } }
        : {})
    });
    db.notify();
    setDetailCustomer(null);
  };

  const handleDeleteCustomer = async () => {
    if (!detailCustomer || !canEditPoints) return;
    const ok = await confirm({
      title: 'Delete Customer',
      message: `Delete the record for ${detailCustomer.name || detailCustomer.phone}? Their past orders stay on record but will no longer be linked to a named customer, and ${detailCustomer.loyaltyPoints} unredeemed loyalty point(s) will be lost. This cannot be undone.`,
      confirmLabel: 'Delete Customer',
      tone: 'danger'
    });
    if (!ok) return;
    setDeleting(true);
    CustomerRepository.deleteCustomer(detailCustomer.phone);
    setDeleting(false);
    setDetailCustomer(null);
  };

  const accounts = db.customerAccounts;

  const filteredAccounts = accounts.filter((a) => {
    if (search.trim()) {
      const q = search.toLowerCase();
      return a.phone.includes(q) || a.name?.toLowerCase().includes(q);
    }
    return true;
  });

  const handleCreateCustomer = (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError('');
    if (!newPhone.trim()) return;

    const referredByCode = newReferredBy.trim().toUpperCase();
    if (referredByCode && !CustomerRepository.isValidReferralCode(referredByCode)) {
      setCreateError(`"${newReferredBy.trim()}" isn't a referral code on file for any guest.`);
      return;
    }

    // security-audit MEDIUM pos-loyalty-01: this used to take an arbitrary cashier-entered
    // points value with no cap or approval, and that value became real, server-accepted
    // discount value for QR-ordering redemption. New customers now get only the repository's
    // own standard welcome bonus (CustomerRepository.createCustomer's default), the same as
    // every other creation path -- a cashier can no longer fabricate a balance here.
    const existing = CustomerRepository.getByPhone(newPhone.trim());
    if (existing) {
      setCreateError(`${newPhone.trim()} is already saved as ${existing.name || 'a guest'}. Open their card to change details.`);
      return;
    }
    const created = CustomerRepository.createCustomer({ phone: newPhone.trim(), name: newName.trim() || 'Valued Guest', ...(referredByCode ? { referredByCode } : {}) });
    const extras = extrasToUpdate(newExtras, currentUser?.fullName);
    if (Object.keys(extras).length) CustomerRepository.updateCustomer(created.phone, extras);
    db.notify();

    // This directory isn't always opened mid-billing -- a manager registering a regular guest in
    // a quiet moment has no "current order" to jump into. Every other customer card on this page
    // already treats attaching to an order as its own deliberate action (the "Attach to Current
    // Order" button below); a fresh registration now follows the same pattern instead of forcing
    // a surprise navigation to the menu that existing (not just new) customers never triggered.
    setShowCreateModal(false);
    setNewName('');
    setNewPhone('');
    setNewReferredBy('');
    setNewExtras(EMPTY_EXTRAS);
  };

  const handleAttachToCart = (customer: CustomerAccount) => {
    setSelectedCustomer(customer);
    setActiveTab('MENU');
  };

  return (
    <div className="flex-1 flex flex-col h-full bg-jaman-cream p-4 sm:p-6 overflow-hidden select-none">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between xl:justify-end gap-4 mb-4 shrink-0">
        <div className="xl:sr-only">
          <h1 className="text-xl sm:text-2xl font-extrabold text-jaman-navy flex items-center gap-2">
            <Users className="w-6 h-6 text-jaman-saffronText" />
            <span>Customer Directory & CRM</span>
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Search regular patrons, manage loyalty rewards points, and attach customers to orders.
          </p>
        </div>

        <button
          onClick={() => setShowCreateModal(true)}
          className="px-4 py-2.5 rounded-xl bg-jaman-saffron hover:bg-jaman-orange text-white font-bold text-xs flex items-center gap-1.5 shadow-md shadow-jaman-saffron/25"
        >
          <UserPlus className="w-4 h-4" />
          <span>+ New Customer</span>
        </button>
      </div>

      {/* Search */}
      <div className="mb-4 shrink-0 max-w-md">
        <div className="relative">
          <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search customers" placeholder="Search by phone number or guest name..."
            className="w-full bg-white border border-jaman-border rounded-xl pl-9 pr-3 py-2 text-xs font-semibold text-jaman-navy placeholder:text-slate-500 focus:outline-none focus:border-jaman-saffron shadow-2xs"
          />
        </div>
      </div>

      {filteredAccounts.length === 0 && <div className="rounded-2xl border border-jaman-border bg-white p-6 mb-4 text-center space-y-3">
        <h2 className="text-lg font-bold text-jaman-navy">{search ? 'No matching customers' : 'Welcome your first regular guest'}</h2>
        <p className="text-sm text-slate-500">{search ? 'Try another name or phone number.' : 'Create a customer, then attach them to an order. Available loyalty rewards appear at checkout when your restaurant enables the program.'}</p>
        <button className="rounded-xl bg-jaman-saffron text-white px-4 py-3 font-bold" onClick={() => search ? setSearch('') : setShowCreateModal(true)}>{search ? 'Clear search' : 'Create customer'}</button>
        <button className="rounded-xl border px-4 py-3 ml-2" onClick={() => {setSelectedCustomer(null); setActiveTab('MENU');}}>Continue as guest</button>
      </div>}
      {/* Customers Grid */}
      <div className="flex-1 overflow-y-auto pr-1">
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {filteredAccounts.map((account) => (
            <div
              key={account.phone}
              role="button"
              tabIndex={0}
              onClick={() => setDetailCustomer(account)}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setDetailCustomer(account); } }}
              className="bg-white border border-jaman-border rounded-2xl p-4 flex flex-col justify-between shadow-2xs hover:border-jaman-saffron transition-all cursor-pointer"
            >
              <div>
                <div className="flex items-start justify-between">
                  <div className="flex items-center gap-2.5">
                    <div className="w-10 h-10 rounded-xl bg-jaman-navy text-white flex items-center justify-center font-bold text-sm">
                      {account.name?.charAt(0) || 'G'}
                    </div>
                    <div>
                      <h3 className="font-bold text-sm text-jaman-navy leading-tight">
                        {account.name || 'Valued Guest'}
                      </h3>
                      <span className="text-xs text-slate-500 font-mono">{account.phone}</span>
                    </div>
                  </div>

                  <span className="text-xs font-bold text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full flex items-center gap-1 font-mono">
                    <Gift className="w-3 h-3 text-amber-600" />
                    {account.loyaltyPoints} pts
                  </span>
                </div>

                <div className="mt-3 pt-2.5 border-t border-slate-100 text-[11px] text-slate-500 space-y-1">
                  <div>Recent Orders: <strong>{account.totalVisits ?? account.recentOrderIds?.length ?? 0} visits</strong></div>
                  <div>Rewards available: <strong className="text-emerald-700">{CustomerRepository.getRewards().filter(r => r.isActive && (!r.expiresAt || Date.parse(r.expiresAt)>Date.now()) && r.pointsCost <= account.loyaltyPoints && (r.discountAmount || r.id === 'reward-100off')).length}</strong></div>
                </div>
              </div>

              <div className="mt-4 pt-2 border-t border-slate-100 flex gap-2">
                <button
                  onClick={(e) => { e.stopPropagation(); handleAttachToCart(account); }}
                  className="w-full py-2 rounded-xl bg-jaman-navy hover:bg-jaman-darkBorder text-white font-bold text-xs flex items-center justify-center gap-1 shadow-2xs"
                >
                  <ShoppingBag className="w-3.5 h-3.5 text-jaman-saffronText" />
                  <span>Attach to Current Order</span>
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Quick Customer Create Modal */}
      {showCreateModal && (
        <ModalBackdrop className="flex items-center justify-center p-4">
          <div className="bg-white border border-jaman-border rounded-3xl max-w-md w-full max-h-[92vh] overflow-y-auto p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-base font-bold text-jaman-navy">Register New Customer</h3>
              <button aria-label="Close customer registration" onClick={() => setShowCreateModal(false)} className="text-slate-500 hover:text-slate-600">
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateCustomer} className="space-y-3">
              <div>
                <label className="text-xs font-bold text-slate-700 block mb-1">Phone Number *</label>
                <input
                  type="tel"
                  required
                  value={newPhone}
                  onChange={(e) => setNewPhone(e.target.value)}
                  placeholder="e.g. 9876543210"
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-bold text-jaman-navy focus:outline-none focus:border-jaman-saffron"
                />
              </div>

              <div>
                <label className="text-xs font-bold text-slate-700 block mb-1">Guest Full Name</label>
                <input
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="e.g. Priya Sharma"
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs text-jaman-navy focus:outline-none focus:border-jaman-saffron"
                />
              </div>

              <div>
                <label className="text-xs font-bold text-slate-700 block mb-1">Referred by (code, optional)</label>
                <input
                  type="text"
                  value={newReferredBy}
                  onChange={(e) => setNewReferredBy(e.target.value)}
                  placeholder="e.g. RAME1234"
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-bold font-mono uppercase text-jaman-navy focus:outline-none focus:border-jaman-saffron"
                />
              </div>

              <CustomerExtraFields value={newExtras} onChange={setNewExtras} />

              {createError && (
                <p className="text-xs font-bold text-rose-600 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2">{createError}</p>
              )}

              <div className="pt-2 flex gap-2">
                <button
                  type="submit"
                  className="flex-1 py-2.5 rounded-xl bg-jaman-saffron hover:bg-jaman-orange text-white font-bold text-xs"
                >
                  Save Customer
                </button>
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="px-4 py-2.5 rounded-xl bg-slate-100 text-slate-600 font-bold text-xs"
                >
                  Cancel
                </button>
              </div>
            </form>
          </div>
        </ModalBackdrop>
      )}

      {/* Customer Detail / Edit / Delete Modal */}
      {detailCustomer && (
        <ModalBackdrop className="flex items-center justify-center p-4">
          <div className="bg-white border border-jaman-border rounded-3xl max-w-2xl w-full max-h-[92vh] flex flex-col shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-100 p-5 pb-3 shrink-0">
              <h3 className="text-base font-bold text-jaman-navy flex items-center gap-2">
                <Pencil className="w-4 h-4 text-jaman-saffronText" />
                <span>Customer 360 Profile: {detailCustomer.name || 'Valued Guest'}</span>
              </h3>
              <button aria-label="Close customer profile" onClick={() => setDetailCustomer(null)} className="text-slate-500 hover:text-slate-600">
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveDetail} className="space-y-4 p-5 pt-3 overflow-y-auto">
              {/* Lifetime stats */}
              <div className="bg-jaman-cream p-3.5 rounded-2xl border border-jaman-border space-y-2">
                <span className="text-[11px] font-bold uppercase text-slate-500 block">Lifetime dining intelligence</span>
                <div className="grid grid-cols-3 gap-2 text-center text-xs">
                  {seesMoney && (<div className="bg-white p-2 rounded-xl border border-slate-200">
                    <span className="text-[10px] text-slate-500 block font-bold">Total Spent</span>
                    <strong className="font-mono text-emerald-700">{formatINR(detailCustomer.totalSpend || detailTotalSpend)}</strong>
                  </div>)}
                  <div className="bg-white p-2 rounded-xl border border-slate-200">
                    <span className="text-[10px] text-slate-500 block font-bold">Visits</span>
                    <strong className="font-mono text-jaman-navy">{detailCustomer.totalVisits || detailOrders.length}</strong>
                  </div>
                  <div className="bg-white p-2 rounded-xl border border-slate-200">
                    <span className="text-[10px] text-slate-500 block font-bold">Phone</span>
                    <strong className="font-mono text-jaman-navy">{detailCustomer.phone}</strong>
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2 text-xs font-bold text-violet-800 bg-violet-50 border border-violet-200 rounded-xl px-3 py-2.5">
                <Gift className="w-3.5 h-3.5 text-violet-600" />
                <span>Referral code:</span>
                {detailCustomer.referralCode
                  ? <code className="px-2 py-0.5 bg-white border border-violet-200 rounded-lg font-mono">{detailCustomer.referralCode}</code>
                  : <span className="text-violet-600 font-normal">Not generated yet</span>}
                {detailCustomer.referredByCode && <span className="text-violet-600 font-normal">· Referred by {detailCustomer.referredByCode}</span>}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-bold text-slate-700 block mb-1">Guest Full Name *</label>
                  <input type="text" required value={editName} onChange={(e) => setEditName(e.target.value)}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-bold text-jaman-navy focus:outline-none focus:border-jaman-saffron" />
                </div>
                <div>
                  <label className="text-xs font-bold text-slate-700 block mb-1 flex items-center gap-1"><Mail className="w-3.5 h-3.5" /> Email Address</label>
                  <input type="email" value={editEmail} onChange={(e) => setEditEmail(e.target.value)} placeholder="e.g. guest@example.com"
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs text-jaman-navy focus:outline-none focus:border-jaman-saffron" />
                </div>
              </div>

              <div>
                <label className="text-xs font-bold text-slate-700 block mb-1 flex items-center gap-1"><MapPin className="w-3.5 h-3.5" /> Delivery / Home Address</label>
                <input type="text" value={editAddress} onChange={(e) => setEditAddress(e.target.value)} placeholder="e.g. Satellite Towers, Bodakdev"
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs text-jaman-navy focus:outline-none focus:border-jaman-saffron" />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="text-xs font-bold text-slate-700 block mb-1 flex items-center gap-1"><Calendar className="w-3.5 h-3.5" /> Birthday</label>
                  <input type="date" value={editDob} onChange={(e) => setEditDob(e.target.value)}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs text-jaman-navy focus:outline-none focus:border-jaman-saffron" />
                </div>
                <div>
                  <label className="text-xs font-bold text-slate-700 block mb-1 flex items-center gap-1"><Sparkles className="w-3.5 h-3.5 text-rose-500" /> Anniversary</label>
                  <input type="date" value={editAnniversary} onChange={(e) => setEditAnniversary(e.target.value)}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs text-jaman-navy focus:outline-none focus:border-jaman-saffron" />
                </div>
                <div>
                  <label className="text-xs font-bold text-slate-700 block mb-1 flex items-center gap-1"><Award className="w-3.5 h-3.5 text-amber-500" /> Loyalty Points</label>
                  <input type="number" min={0} value={editPoints} onChange={(e) => setEditPoints(e.target.value)} disabled={!canEditPoints}
                    title={canEditPoints ? undefined : 'A manager PIN is needed to change a loyalty points balance'}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-mono font-bold text-amber-800 focus:outline-none focus:border-jaman-saffron disabled:opacity-60" />
                </div>
              </div>

              <div>
                <label className="text-xs font-bold text-slate-700 block mb-1.5 flex items-center gap-1"><Tag className="w-3.5 h-3.5" /> Profile Tags & Dining Preferences</label>
                <div className="flex flex-wrap gap-1.5">
                  {PROFILE_TAGS.map((tag) => (
                    <button type="button" key={tag} onClick={() => toggleEditTag(tag)}
                      className={`px-3 py-1 rounded-xl text-xs font-bold transition-all ${editTags.includes(tag) ? 'bg-jaman-saffron/10 text-jaman-saffronText ring-1 ring-inset ring-jaman-saffron/40' : 'bg-slate-50 border border-slate-200 text-slate-600 hover:bg-slate-100'}`}>
                      {tag}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="flex items-center gap-2 text-xs font-bold text-slate-600 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 cursor-pointer">
                  <input type="checkbox" checked={editWhatsappConsent} onChange={(e) => setEditWhatsappConsent(e.target.checked)} />
                  <span>The guest agreed to WhatsApp offers</span>
                </label>
                <label className="flex items-center gap-2 text-xs font-bold text-slate-600 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 cursor-pointer">
                  <input type="checkbox" checked={editEmailConsent} onChange={(e) => setEditEmailConsent(e.target.checked)} />
                  <span>The guest agreed to email offers</span>
                </label>
              </div>

              <div>
                <label className="text-xs font-bold text-slate-700 block mb-1 flex items-center gap-1"><FileText className="w-3.5 h-3.5" /> Notes & Dietary Instructions</label>
                <textarea rows={2} value={editNotes} onChange={(e) => setEditNotes(e.target.value)} placeholder="e.g. Strict Jain (no onion/garlic), prefers table 12."
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-xs text-jaman-navy focus:outline-none focus:border-jaman-saffron" />
              </div>

              {(() => {
                const live = CustomerRepository.getByPhone(detailCustomer.phone) ?? detailCustomer;
                const notes = [...(live.followups ?? [])].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
                return (
                  <div data-testid="pos-customer-notes">
                    <span className="text-xs font-bold text-slate-700 block mb-1.5">Notes about this guest ({notes.length})</span>
                    <div className="flex gap-2 mb-1.5">
                      <input type="text" value={noteDraft} onChange={(e) => setNoteDraft(e.target.value)} aria-label="New note about this guest" placeholder="e.g. Paid the ₹100 left from last time"
                        className="flex-1 min-w-0 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs text-jaman-navy focus:outline-none focus:border-jaman-saffron" />
                      <button type="button" disabled={!noteDraft.trim()} onClick={() => { CustomerRepository.addFollowup(live.phone, noteDraft.trim(), currentUser?.fullName || 'Cashier', db.outlet?.id ?? null); setNoteDraft(''); }}
                        className="px-3 py-2 rounded-xl bg-jaman-navy text-white font-bold text-xs disabled:opacity-50">Add note</button>
                    </div>
                    {notes.length > 0 && (
                      <div className="max-h-28 overflow-y-auto rounded-xl border border-slate-200 divide-y divide-slate-100">
                        {notes.map((n) => (
                          <div key={n.id} className="px-3 py-1.5 text-[11px]">
                            <span className="text-slate-500">{new Date(n.at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} · {n.actorId}</span>
                            <p className="text-jaman-navy font-semibold">{n.note}</p>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })()}

              {detailOrders.length > 0 && (
                <div>
                  <span className="text-xs font-bold text-slate-700 block mb-1.5">Recent orders ({detailOrders.length})</span>
                  <div className="max-h-28 overflow-y-auto rounded-xl border border-slate-200 divide-y divide-slate-100">
                    {detailOrders.slice(0, 10).map((o) => (
                      <div key={o.id} className="flex items-center justify-between px-3 py-1.5 text-[11px]">
                        <span className="text-slate-500">{new Date(o.createdAt).toLocaleDateString('en-IN')} · #{o.orderNumber}</span>
                        <strong className="font-mono text-jaman-navy">{formatINR(o.totalAmount)}</strong>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {detailError && (
                <p className="text-xs font-bold text-rose-600 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2">{detailError}</p>
              )}

              <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={handleDeleteCustomer}
                  disabled={deleting || !canEditPoints}
                  title={canEditPoints ? undefined : 'A manager PIN is needed to delete a customer record'}
                  className="flex items-center gap-1.5 px-3 py-2 text-rose-600 hover:text-rose-700 hover:bg-rose-50 font-bold text-xs rounded-xl transition-colors disabled:opacity-40"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete Customer</span>
                </button>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setDetailCustomer(null)}
                    className="px-4 py-2.5 rounded-xl bg-slate-100 text-slate-600 font-bold text-xs"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="px-4 py-2.5 rounded-xl bg-jaman-saffron hover:bg-jaman-orange text-white font-bold text-xs"
                  >
                    Save Changes
                  </button>
                </div>
              </div>
            </form>
          </div>
        </ModalBackdrop>
      )}
      {confirmDialog}
    </div>
  );
};
