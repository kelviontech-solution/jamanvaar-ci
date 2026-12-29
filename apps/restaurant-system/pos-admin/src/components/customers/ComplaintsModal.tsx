import React, { useMemo, useState } from 'react';
import { ComplaintCategory, ComplaintPriority, ComplaintStatus, CustomerComplaint } from '@jamanvaar/types';
import { db, ComplaintRepository } from '@jamanvaar/database';
import { Modal, Button, useConfirm } from '@jamanvaar/ui';
import { formatDate, formatTime } from '@jamanvaar/utils';
import { getCurrentAdminName } from '../../currentAdminIdentity';
import { Plus, AlertTriangle, User, Phone } from 'lucide-react';

interface ComplaintsModalProps {
  isOpen: boolean;
  onClose: () => void;
  showToast: (msg: string) => void;
}

const CATEGORY_LABELS: Record<ComplaintCategory, string> = {
  FOOD_QUALITY: 'Food Quality',
  SERVICE: 'Service',
  CLEANLINESS: 'Cleanliness',
  BILLING: 'Billing',
  STAFF_BEHAVIOR: 'Staff Behaviour',
  OTHER: 'Other'
};

const PRIORITY_STYLES: Record<ComplaintPriority, string> = {
  LOW: 'bg-slate-100 text-slate-700 border-slate-200',
  MEDIUM: 'bg-blue-50 text-blue-700 border-blue-200',
  HIGH: 'bg-amber-50 text-amber-800 border-amber-300',
  URGENT: 'bg-rose-50 text-rose-700 border-rose-300'
};

const STATUS_STYLES: Record<ComplaintStatus, string> = {
  NEW: 'bg-rose-50 text-rose-700 border-rose-200',
  OPEN: 'bg-amber-50 text-amber-800 border-amber-200',
  IN_PROGRESS: 'bg-blue-50 text-blue-700 border-blue-200',
  WAITING_FOR_CUSTOMER: 'bg-violet-50 text-violet-700 border-violet-200',
  RESOLVED: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  CLOSED: 'bg-slate-100 text-slate-600 border-slate-200'
};

const STATUS_FILTERS: Array<{ id: ComplaintStatus | 'ALL' | 'ACTIVE'; label: string }> = [
  { id: 'ACTIVE', label: 'Active' },
  { id: 'ALL', label: 'All' },
  { id: 'NEW', label: 'New' },
  { id: 'OPEN', label: 'Open' },
  { id: 'IN_PROGRESS', label: 'In Progress' },
  { id: 'RESOLVED', label: 'Resolved' },
  { id: 'CLOSED', label: 'Closed' }
];

const EMPTY_FORM = { phone: '', name: '', category: 'OTHER' as ComplaintCategory, priority: 'MEDIUM' as ComplaintPriority, description: '' };

export const ComplaintsModal: React.FC<ComplaintsModalProps> = ({ isOpen, onClose, showToast }) => {
  const { confirm, confirmDialog } = useConfirm();
  const [complaints, setComplaints] = useState<CustomerComplaint[]>(() => ComplaintRepository.getAll());
  const [statusFilter, setStatusFilter] = useState<ComplaintStatus | 'ALL' | 'ACTIVE'>('ACTIVE');
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [resolutionDraft, setResolutionDraft] = useState('');

  const refresh = () => setComplaints(ComplaintRepository.getAll());
  const activeStaff = db.users.filter((u) => u.isActive);

  const filtered = useMemo(() => {
    return complaints
      .filter((c) => {
        if (statusFilter === 'ALL') return true;
        if (statusFilter === 'ACTIVE') return c.status !== 'RESOLVED' && c.status !== 'CLOSED';
        return c.status === statusFilter;
      })
      .sort((a, b) => b.number - a.number);
  }, [complaints, statusFilter]);

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.description.trim()) { showToast('Describe the complaint before saving.'); return; }
    ComplaintRepository.create({
      customerPhone: form.phone.trim() || undefined,
      customerName: form.name.trim() || undefined,
      category: form.category,
      priority: form.priority,
      description: form.description.trim(),
      branchId: db.outlet?.id ?? null,
      createdByName: getCurrentAdminName()
    });
    setForm(EMPTY_FORM);
    setShowCreate(false);
    setStatusFilter('ACTIVE');
    refresh();
    showToast('Complaint logged.');
  };

  const handleAssign = (complaint: CustomerComplaint, userId: string) => {
    const staff = db.users.find((u) => u.id === userId);
    if (!staff) return;
    ComplaintRepository.assign(complaint.id, staff.id, staff.fullName);
    refresh();
    showToast(`Assigned to ${staff.fullName}.`);
  };

  const handleSetStatus = (complaint: CustomerComplaint, status: ComplaintStatus) => {
    ComplaintRepository.setStatus(complaint.id, status);
    refresh();
  };

  const handleResolve = (complaint: CustomerComplaint) => {
    if (!resolutionDraft.trim()) { showToast('Describe how this was resolved before closing it.'); return; }
    ComplaintRepository.resolve(complaint.id, resolutionDraft.trim());
    setResolutionDraft('');
    setExpandedId(null);
    refresh();
    showToast('Complaint marked resolved.');
  };

  const handleDelete = (complaint: CustomerComplaint) => {
    confirm({
      title: 'Delete this complaint record?',
      message: `This removes complaint #${String(complaint.number).padStart(4, '0')} from the list. This cannot be undone.`,
      confirmLabel: 'Delete',
      tone: 'danger'
    }).then((ok) => {
      if (!ok) return;
      ComplaintRepository.delete(complaint.id);
      refresh();
      showToast('Complaint deleted.');
    });
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Customer Complaints" maxWidth="lg">
      {confirmDialog}
      <div className="space-y-4 max-h-[75vh] overflow-y-auto pr-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5">
            {STATUS_FILTERS.map((f) => (
              <button
                key={f.id}
                onClick={() => setStatusFilter(f.id)}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-bold border transition-colors ${
                  statusFilter === f.id ? 'bg-jaman-navy text-white border-jaman-navy' : 'bg-white border-jaman-border text-slate-600 hover:bg-jaman-cream'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
          <Button size="sm" variant="primary" onClick={() => setShowCreate((v) => !v)}>
            <Plus className="w-3.5 h-3.5" />
            <span>New Complaint</span>
          </Button>
        </div>

        {showCreate && (
          <form onSubmit={handleCreate} className="p-4 bg-jaman-cream border border-jaman-border rounded-2xl space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-bold text-slate-700 block mb-1">Customer phone (optional)</label>
                <input value={form.phone} onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))} placeholder="e.g. 9876543210" className="w-full bg-white border border-jaman-border rounded-xl px-3 py-2 text-xs font-bold" />
              </div>
              <div>
                <label className="text-xs font-bold text-slate-700 block mb-1">Customer name (optional)</label>
                <input value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder="e.g. Priya Sharma" className="w-full bg-white border border-jaman-border rounded-xl px-3 py-2 text-xs" />
              </div>
              <div>
                <label className="text-xs font-bold text-slate-700 block mb-1">Category</label>
                <select value={form.category} onChange={(e) => setForm((f) => ({ ...f, category: e.target.value as ComplaintCategory }))} className="w-full bg-white border border-jaman-border rounded-xl px-3 py-2 text-xs font-bold">
                  {Object.entries(CATEGORY_LABELS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                </select>
              </div>
              <div>
                <label className="text-xs font-bold text-slate-700 block mb-1">Priority</label>
                <select value={form.priority} onChange={(e) => setForm((f) => ({ ...f, priority: e.target.value as ComplaintPriority }))} className="w-full bg-white border border-jaman-border rounded-xl px-3 py-2 text-xs font-bold">
                  {(['LOW', 'MEDIUM', 'HIGH', 'URGENT'] as ComplaintPriority[]).map((p) => <option key={p} value={p}>{p}</option>)}
                </select>
              </div>
            </div>
            <div>
              <label className="text-xs font-bold text-slate-700 block mb-1">What happened? *</label>
              <textarea
                required
                value={form.description}
                onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
                rows={3}
                placeholder="Describe the complaint in the customer's own words where possible."
                className="w-full bg-white border border-jaman-border rounded-xl px-3 py-2 text-xs"
              />
            </div>
            <div className="flex gap-2">
              <Button type="submit" variant="primary" size="sm">Log Complaint</Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => { setShowCreate(false); setForm(EMPTY_FORM); }}>Cancel</Button>
            </div>
          </form>
        )}

        {filtered.length === 0 ? (
          <div className="text-center py-10 text-slate-500 text-sm">
            <AlertTriangle className="w-8 h-8 mx-auto mb-2 text-slate-400" />
            No complaints in this view.
          </div>
        ) : (
          <div className="space-y-2.5">
            {filtered.map((c) => (
              <div key={c.id} className="bg-white border border-jaman-border rounded-2xl p-3.5 space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono font-bold text-xs text-slate-500">CMP-{String(c.number).padStart(4, '0')}</span>
                      <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold border ${STATUS_STYLES[c.status]}`}>{c.status.replace(/_/g, ' ')}</span>
                      <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold border ${PRIORITY_STYLES[c.priority]}`}>{c.priority}</span>
                      <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-jaman-cream border border-jaman-border text-jaman-navy">{CATEGORY_LABELS[c.category]}</span>
                    </div>
                    {(c.customerName || c.customerPhone) && (
                      <div className="flex items-center gap-3 mt-1.5 text-xs text-slate-600">
                        {c.customerName && <span className="flex items-center gap-1"><User className="w-3 h-3" />{c.customerName}</span>}
                        {c.customerPhone && <span className="flex items-center gap-1 font-mono"><Phone className="w-3 h-3" />{c.customerPhone}</span>}
                      </div>
                    )}
                    <p className="text-xs text-slate-700 mt-1.5">{c.description}</p>
                    {c.resolutionNotes && (
                      <p className="text-[11px] text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-2.5 py-1.5 mt-1.5">
                        Resolution: {c.resolutionNotes}
                      </p>
                    )}
                  </div>
                  <div className="text-right shrink-0 text-[11px] text-slate-500">
                    <div>{formatDate(c.createdAt)}</div>
                    <div>{formatTime(c.createdAt)}</div>
                    {c.assignedToName && <div className="font-bold text-jaman-navy mt-0.5">→ {c.assignedToName}</div>}
                  </div>
                </div>

                {c.status !== 'RESOLVED' && c.status !== 'CLOSED' && (
                  <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
                    <select
                      value=""
                      onChange={(e) => { if (e.target.value) handleAssign(c, e.target.value); }}
                      className="text-[11px] font-bold border border-jaman-border rounded-lg px-2 py-1 bg-jaman-cream"
                    >
                      <option value="">{c.assignedToName ? 'Reassign…' : 'Assign to…'}</option>
                      {activeStaff.map((u) => <option key={u.id} value={u.id}>{u.fullName}</option>)}
                    </select>
                    {c.status !== 'IN_PROGRESS' && (
                      <button onClick={() => handleSetStatus(c, 'IN_PROGRESS')} className="text-[11px] font-bold px-2.5 py-1 rounded-lg bg-blue-50 border border-blue-200 text-blue-700">
                        Mark In Progress
                      </button>
                    )}
                    <button onClick={() => handleSetStatus(c, 'WAITING_FOR_CUSTOMER')} className="text-[11px] font-bold px-2.5 py-1 rounded-lg bg-violet-50 border border-violet-200 text-violet-700">
                      Waiting on Customer
                    </button>
                    {expandedId === c.id ? (
                      <div className="w-full flex gap-2 mt-1">
                        <input
                          autoFocus
                          value={resolutionDraft}
                          onChange={(e) => setResolutionDraft(e.target.value)}
                          placeholder="What was done to resolve this? (required)"
                          className="flex-1 text-xs border border-jaman-border rounded-lg px-2.5 py-1.5"
                        />
                        <button onClick={() => handleResolve(c)} className="text-[11px] font-bold px-2.5 py-1.5 rounded-lg bg-emerald-600 text-white">Confirm Resolved</button>
                        <button onClick={() => { setExpandedId(null); setResolutionDraft(''); }} className="text-[11px] font-bold px-2.5 py-1.5 rounded-lg bg-white border border-jaman-border">Cancel</button>
                      </div>
                    ) : (
                      <button onClick={() => { setExpandedId(c.id); setResolutionDraft(''); }} className="text-[11px] font-bold px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-700">
                        Mark Resolved
                      </button>
                    )}
                    <button onClick={() => handleDelete(c)} className="min-h-11 text-[11px] font-bold px-2.5 py-1 rounded-lg bg-white border border-rose-200 text-rose-600 ml-auto">
                      Delete
                    </button>
                  </div>
                )}
                {(c.status === 'RESOLVED' || c.status === 'CLOSED') && (
                  <div className="flex items-center gap-2 pt-2 border-t border-slate-100">
                    {c.status === 'RESOLVED' && (
                      <button onClick={() => handleSetStatus(c, 'CLOSED')} className="text-[11px] font-bold px-2.5 py-1 rounded-lg bg-slate-100 border border-slate-200 text-slate-600">
                        Close
                      </button>
                    )}
                    <button onClick={() => handleDelete(c)} className="min-h-11 text-[11px] font-bold px-2.5 py-1 rounded-lg bg-white border border-rose-200 text-rose-600 ml-auto">
                      Delete
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
};
