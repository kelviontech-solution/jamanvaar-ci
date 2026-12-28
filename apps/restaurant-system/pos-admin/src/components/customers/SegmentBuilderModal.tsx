import React, { useMemo, useState } from 'react';
import { CustomerSegmentFilter, SavedCustomerSegment } from '@jamanvaar/types';
import { SegmentRepository, CustomerRepository } from '@jamanvaar/database';
import { Modal, Button, useConfirm } from '@jamanvaar/ui';
import { Plus, Edit2, Trash2, Users as UsersIcon, FileSpreadsheet } from 'lucide-react';
import { downloadCustomerCsv } from './customerCsvExport';

interface SegmentBuilderModalProps {
  isOpen: boolean;
  onClose: () => void;
  showToast: (msg: string) => void;
}

const EMPTY_FILTER: CustomerSegmentFilter = {};
const EMPTY_FORM = { name: '', description: '', filter: EMPTY_FILTER as CustomerSegmentFilter };

/** A named, reusable version of CustomerSegmentFilter — the same filter shape Marketing
 * Campaigns already builds ad-hoc, saved once so it can be reused for targeting and for
 * directory filtering without re-building it by hand every time. Always dynamic: matching
 * customers are re-evaluated live every time this opens, never a frozen member list. */
export const SegmentBuilderModal: React.FC<SegmentBuilderModalProps> = ({ isOpen, onClose, showToast }) => {
  const { confirm, confirmDialog } = useConfirm();
  const [segments, setSegments] = useState<SavedCustomerSegment[]>(() => SegmentRepository.getAll());
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [showForm, setShowForm] = useState(false);
  const tiers = useMemo(() => CustomerRepository.getTiers(), []);

  const refresh = () => setSegments(SegmentRepository.getAll());
  const liveMatchCount = useMemo(() => SegmentRepository.matching(form.filter).length, [form.filter]);

  const openCreate = () => { setEditingId(null); setForm(EMPTY_FORM); setShowForm(true); };
  const openEdit = (seg: SavedCustomerSegment) => { setEditingId(seg.id); setForm({ name: seg.name, description: seg.description ?? '', filter: seg.filter }); setShowForm(true); };

  const handleSave = () => {
    if (!form.name.trim()) { showToast('Name this segment before saving.'); return; }
    if (editingId) {
      SegmentRepository.update(editingId, { name: form.name.trim(), description: form.description.trim() || undefined, filter: form.filter });
      showToast('Segment updated.');
    } else {
      SegmentRepository.create(form.name.trim(), form.filter, form.description.trim() || undefined);
      showToast('Segment created.');
    }
    setShowForm(false);
    refresh();
  };

  const handleDelete = (seg: SavedCustomerSegment) => {
    confirm({ title: 'Delete this segment?', message: `"${seg.name}" will no longer be available for targeting or filtering.`, confirmLabel: 'Delete', tone: 'danger' }).then((ok) => {
      if (!ok) return;
      SegmentRepository.delete(seg.id);
      refresh();
      showToast('Segment deleted.');
    });
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Customer Segments" maxWidth="2xl">
      {confirmDialog}
      <div className="space-y-4 max-h-[75vh] overflow-y-auto pr-1">
        {!showForm && (
          <div className="flex justify-end">
            <Button size="sm" variant="primary" onClick={openCreate}>
              <Plus className="w-3.5 h-3.5" />
              <span>New Segment</span>
            </Button>
          </div>
        )}

        {showForm ? (
          <div className="p-4 bg-jaman-cream border border-jaman-border rounded-2xl space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-bold text-slate-700 block mb-1">Segment name *</label>
                <input value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder="e.g. At-Risk Regulars" className="w-full bg-white border border-jaman-border rounded-xl px-3 py-2 text-xs font-bold" />
              </div>
              <div>
                <label className="text-xs font-bold text-slate-700 block mb-1">Description (optional)</label>
                <input value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} placeholder="What is this segment for?" className="w-full bg-white border border-jaman-border rounded-xl px-3 py-2 text-xs" />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <div>
                <span className="block text-[11px] text-slate-500 font-bold uppercase mb-1">Minimum Tier</span>
                <select value={form.filter.minTierId || ''} onChange={(e) => setForm((f) => ({ ...f, filter: { ...f.filter, minTierId: e.target.value || undefined } }))} className="w-full bg-white border border-jaman-border rounded-lg px-2 py-1.5 text-xs font-bold">
                  <option value="">Any tier</option>
                  {tiers.map((t) => <option key={t.id} value={t.id}>{t.name}+</option>)}
                </select>
              </div>
              <div>
                <span className="block text-[11px] text-slate-500 font-bold uppercase mb-1">Min Lifetime Spend (₹)</span>
                <input type="number" value={form.filter.minLifetimeSpend ?? ''} onChange={(e) => setForm((f) => ({ ...f, filter: { ...f.filter, minLifetimeSpend: e.target.value ? Number(e.target.value) : undefined } }))} placeholder="Any" className="w-full bg-white border border-jaman-border rounded-lg px-2 py-1.5 text-xs font-mono" />
              </div>
              <div>
                <span className="block text-[11px] text-slate-500 font-bold uppercase mb-1">Max Lifetime Spend (₹)</span>
                <input type="number" value={form.filter.maxLifetimeSpend ?? ''} onChange={(e) => setForm((f) => ({ ...f, filter: { ...f.filter, maxLifetimeSpend: e.target.value ? Number(e.target.value) : undefined } }))} placeholder="Any" className="w-full bg-white border border-jaman-border rounded-lg px-2 py-1.5 text-xs font-mono" />
              </div>
              <div>
                <span className="block text-[11px] text-slate-500 font-bold uppercase mb-1">Min Visits</span>
                <input type="number" value={form.filter.minVisits ?? ''} onChange={(e) => setForm((f) => ({ ...f, filter: { ...f.filter, minVisits: e.target.value ? Number(e.target.value) : undefined } }))} placeholder="Any" className="w-full bg-white border border-jaman-border rounded-lg px-2 py-1.5 text-xs font-mono" />
              </div>
              <div>
                <span className="block text-[11px] text-slate-500 font-bold uppercase mb-1">Max Visits</span>
                <input type="number" value={form.filter.maxVisits ?? ''} onChange={(e) => setForm((f) => ({ ...f, filter: { ...f.filter, maxVisits: e.target.value ? Number(e.target.value) : undefined } }))} placeholder="Any" className="w-full bg-white border border-jaman-border rounded-lg px-2 py-1.5 text-xs font-mono" />
              </div>
              <div>
                <span className="block text-[11px] text-slate-500 font-bold uppercase mb-1">Inactive For (days)</span>
                <input type="number" value={form.filter.inactiveForDays ?? ''} onChange={(e) => setForm((f) => ({ ...f, filter: { ...f.filter, inactiveForDays: e.target.value ? Number(e.target.value) : undefined } }))} placeholder="Any" className="w-full bg-white border border-jaman-border rounded-lg px-2 py-1.5 text-xs font-mono" />
              </div>
              <div>
                <span className="block text-[11px] text-slate-500 font-bold uppercase mb-1">Min Loyalty Points</span>
                <input type="number" value={form.filter.minLoyaltyPoints ?? ''} onChange={(e) => setForm((f) => ({ ...f, filter: { ...f.filter, minLoyaltyPoints: e.target.value ? Number(e.target.value) : undefined } }))} placeholder="Any" className="w-full bg-white border border-jaman-border rounded-lg px-2 py-1.5 text-xs font-mono" />
              </div>
              <label className="flex items-center gap-2 text-xs font-bold text-slate-600 cursor-pointer">
                <input type="checkbox" checked={!!form.filter.birthdayThisMonth} onChange={(e) => setForm((f) => ({ ...f, filter: { ...f.filter, birthdayThisMonth: e.target.checked || undefined } }))} />
                Birthday this month
              </label>
              <label className="flex items-center gap-2 text-xs font-bold text-slate-600 cursor-pointer">
                <input type="checkbox" checked={!!form.filter.anniversaryThisMonth} onChange={(e) => setForm((f) => ({ ...f, filter: { ...f.filter, anniversaryThisMonth: e.target.checked || undefined } }))} />
                Anniversary this month
              </label>
              <label className="flex items-center gap-2 text-xs font-bold text-slate-600 cursor-pointer">
                <input type="checkbox" checked={!!form.filter.hasEmail} onChange={(e) => setForm((f) => ({ ...f, filter: { ...f.filter, hasEmail: e.target.checked || undefined } }))} />
                Has an email on file
              </label>
            </div>

            <div className="flex items-center gap-1.5 text-xs font-bold text-jaman-navy bg-brand/[0.07] border border-brand/30 rounded-lg px-2.5 py-1.5 w-fit">
              <UsersIcon className="w-3.5 h-3.5 text-slate-500" />
              {liveMatchCount} customer{liveMatchCount === 1 ? '' : 's'} match right now
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
              <Button variant="ghost" onClick={() => setShowForm(false)}>Cancel</Button>
              <Button variant="primary" onClick={handleSave}>{editingId ? 'Save Changes' : 'Create Segment'}</Button>
            </div>
          </div>
        ) : segments.length === 0 ? (
          <div className="text-center py-10 text-slate-500 text-sm">
            <UsersIcon className="w-8 h-8 mx-auto mb-2 text-slate-400" />
            No saved segments yet. Create one to reuse it for campaigns and directory filtering.
          </div>
        ) : (
          <div className="space-y-2">
            <p className="text-[11px] text-slate-500">Only guests who agreed to WhatsApp offers are counted. Record it on the customer's profile when they say yes.</p>
            {segments.map((seg) => {
              const count = SegmentRepository.matching(seg).length;
              return (
                <div key={seg.id} className="bg-white border border-jaman-border rounded-2xl p-3.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="font-bold text-sm text-jaman-navy truncate">{seg.name}</div>
                    {seg.description && <div className="text-[11px] text-slate-500 truncate">{seg.description}</div>}
                    <div className="text-[11px] font-bold text-brand mt-0.5">{count} customer{count === 1 ? '' : 's'} right now</div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      onClick={() => { downloadCustomerCsv(SegmentRepository.matching(seg), `segment_${seg.name.replace(/\s+/g, '_')}`); showToast(`Exported ${count} customer${count === 1 ? '' : 's'} from "${seg.name}"`); }}
                      disabled={count === 0}
                      className="min-w-11 min-h-11 flex items-center justify-center text-slate-600 hover:text-emerald-700 hover:bg-emerald-50 rounded-lg disabled:opacity-40 disabled:cursor-not-allowed"
                      title="Export this segment's members to CSV"
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5" />
                    </button>
                    <button onClick={() => openEdit(seg)} aria-label={`Edit segment ${seg.name}`} className="min-w-11 min-h-11 flex items-center justify-center text-slate-600 hover:text-brand hover:bg-slate-100 rounded-lg"><Edit2 className="w-3.5 h-3.5" /></button>
                    <button onClick={() => handleDelete(seg)} aria-label={`Delete segment ${seg.name}`} className="min-w-11 min-h-11 flex items-center justify-center text-rose-500 hover:text-rose-700 hover:bg-rose-50 rounded-lg"><Trash2 className="w-3.5 h-3.5" /></button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </Modal>
  );
};
