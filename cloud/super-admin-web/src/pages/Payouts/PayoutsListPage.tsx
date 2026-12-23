import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../../api/client';
import { useDebounced } from '../../hooks/usePagedList';
import { useAuth } from '../../auth/AuthContext';
import { Badge, Button, Card, EmptyState, FilterTabs, SearchBar, SkeletonTable, useAdminConfirm } from '../../components/ui';
import { Wallet } from 'lucide-react';
import '../../components/shared.css';

interface PayoutOverview {
  grossCollection: number;
  platformFee: number;
  restaurantPayable: number;
  pendingPayout: number;
  paidPayout: number;
  heldPayable: number;
  unallocatedCollection: number;
}

interface ReconciliationRow {
  restaurantId: string;
  name: string;
  bankVerificationStatus: 'NOT_ADDED' | 'PENDING' | 'VERIFIED' | 'REJECTED';
  claimableAmount: number;
  blockedAmount: number;
  reason: 'BANK_NOT_VERIFIED' | 'READY_FOR_NEXT_BATCH' | 'ONLY_BLOCKED_TRANSACTIONS';
}

const RECONCILIATION_REASON_LABEL: Record<ReconciliationRow['reason'], string> = {
  BANK_NOT_VERIFIED: 'Waiting on bank verification',
  READY_FOR_NEXT_BATCH: 'Ready for next EOD batch',
  ONLY_BLOCKED_TRANSACTIONS: 'Blocked by refund/status, excluded from every batch'
};

interface Payout {
  id: string;
  restaurantId: string;
  restaurant: { id: string; name: string };
  businessDate: string;
  status: 'PENDING' | 'APPROVED' | 'PROCESSING' | 'PAID' | 'ON_HOLD' | 'FAILED';
  grossAmount: number;
  feeAmount: number;
  netAmount: number;
  paymentCount: number;
  bankAccountMasked: string | null;
  bankIfsc: string | null;
  utr: string | null;
  paidAt: string | null;
  holdReason: string | null;
  createdAt: string;
}

type StatusFilter = 'ALL' | Payout['status'];
type ModalAction = { payout: Payout; kind: 'mark-paid' | 'hold' | 'release' | 'approve' };

function formatRupees(paise: number): string {
  return `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
}

function statusTone(status: Payout['status']): 'success' | 'warning' | 'error' | 'neutral' {
  if (status === 'PAID') return 'success';
  if (status === 'ON_HOLD' || status === 'FAILED') return 'error';
  return 'warning';
}

export function PayoutsListPage() {
  const { confirm, confirmDialog } = useAdminConfirm();
  const { can } = useAuth();
  const canWrite = can('billing', 'write');
  const [overview, setOverview] = useState<PayoutOverview | null>(null);
  const [reconciliation, setReconciliation] = useState<ReconciliationRow[] | null>(null);
  const [payouts, setPayouts] = useState<Payout[] | null>(null);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [limit] = useState(25);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [reconciliationError, setReconciliationError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const [runningEod, setRunningEod] = useState(false);
  const [modal, setModal] = useState<ModalAction | null>(null);
  const [utr, setUtr] = useState('');
  const [transferConfirmed, setTransferConfirmed] = useState(false);
  const [holdReason, setHoldReason] = useState('');
  const [password, setPassword] = useState('');
  const [actionPending, setActionPending] = useState(false);
  const debouncedSearch = useDebounced(search);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 3500);
  };

  const loadOverview = useCallback(() => {
    setOverviewError(null);
    api
      .get<PayoutOverview>('/api/v1/payments/payouts/overview')
      .then(setOverview)
      // A failed load used to leave the summary tiles blank with no indication why — rather than
      // replace real totals with zero, keep the last known numbers (if any) and say so.
      .catch((err) => setOverviewError(err instanceof ApiError ? err.message : 'Failed to load the payout summary'));
  }, []);

  const loadReconciliation = useCallback(() => {
    setReconciliationError(null);
    api
      .get<{ rows: ReconciliationRow[] }>('/api/v1/payments/payouts/reconciliation')
      .then((d) => setReconciliation(d.rows))
      .catch((err) => setReconciliationError(err instanceof ApiError ? err.message : 'Failed to load the reconciliation board'));
  }, []);

  const loadPayouts = useCallback(() => {
    setLoading(true);
    setError(null);
    const params = new URLSearchParams();
    if (statusFilter !== 'ALL') params.set('status', statusFilter);
    if (debouncedSearch.trim()) params.set('search', debouncedSearch.trim());
    params.set('page', String(page));
    params.set('limit', String(limit));
    api
      .get<{ rows: Payout[]; total: number }>(`/api/v1/payments/payouts?${params.toString()}`)
      .then((d) => {
        setPayouts(d.rows);
        setTotal(d.total);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Failed to load payouts'))
      .finally(() => setLoading(false));
  }, [statusFilter, debouncedSearch, page, limit]);

  // A new search (or status filter) can match far fewer rows than the page we were on — stay on
  // page 1 so a match doesn't appear to vanish just because it isn't on whatever page was active.
  useEffect(() => {
    setPage(1);
  }, [debouncedSearch, statusFilter]);

  useEffect(loadOverview, [loadOverview]);
  useEffect(loadPayouts, [loadPayouts]);
  useEffect(loadReconciliation, [loadReconciliation]);

  const refreshAll = useCallback(() => {
    loadOverview();
    loadPayouts();
    loadReconciliation();
  }, [loadOverview, loadPayouts, loadReconciliation]);

  async function handleRunEod() {
    // security-audit: ran immediately on click with no preview of what it would claim. The
    // reconciliation board already loaded on this page tells us exactly that (READY_FOR_NEXT_BATCH
    // rows are what the batch would claim), so show it here instead of a blind confirmation.
    const ready = (reconciliation ?? []).filter((r) => r.reason === 'READY_FOR_NEXT_BATCH');
    const readyTotal = ready.reduce((sum, r) => sum + r.claimableAmount, 0);
    if (!(await confirm({
      title: 'Run the EOD batch now?',
      message:
        ready.length > 0
          ? `This claims ${formatRupees(readyTotal)} across ${ready.length} restaurant(s) currently "Ready for next EOD batch" into new PENDING payouts. Nothing is transferred — you mark each PAID separately after sending the real bank transfer.`
          : 'No restaurant is currently "Ready for next EOD batch" on the reconciliation board below, so this is expected to create nothing. Running it is still safe to do.',
      confirmLabel: 'Run EOD batch'
    }))) return;
    setRunningEod(true);
    try {
      const result = await api.post<{ restaurantsConsidered: number; payoutsCreated: number }>('/api/v1/payments/payouts/run-eod', {});
      showToast(`Considered ${result.restaurantsConsidered} restaurant(s), created ${result.payoutsCreated} new payout(s). Nothing was transferred — mark each PAID after you actually send the bank transfer.`);
      refreshAll();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Could not run the EOD batch');
    } finally {
      setRunningEod(false);
    }
  }

  async function handleExecuteModal() {
    if (!modal) return;
    if (modal.kind === 'mark-paid' && !transferConfirmed) { showToast('Confirm that the bank transfer was completed'); return; }
    setActionPending(true);
    try {
      if (modal.kind === 'mark-paid') {
        if (!utr.trim()) {
          showToast('A UTR / transfer reference is required');
          setActionPending(false);
          return;
        }
        await api.patch(`/api/v1/payments/payouts/${modal.payout.id}/mark-paid`, { utr: utr.trim(), password });
        showToast(`${modal.payout.restaurant.name}: payout marked PAID`);
      } else if (modal.kind === 'approve') {
        await api.patch(`/api/v1/payments/payouts/${modal.payout.id}/approve`, { password });
        showToast(`${modal.payout.restaurant.name}: payout approved — a different admin can now mark it paid`);
      } else if (modal.kind === 'hold') {
        if (!holdReason.trim()) {
          showToast('A reason is required to put a payout on hold');
          setActionPending(false);
          return;
        }
        await api.patch(`/api/v1/payments/payouts/${modal.payout.id}/hold`, { reason: holdReason.trim(), password });
        showToast(`${modal.payout.restaurant.name}: payout put on hold`);
      } else {
        await api.patch(`/api/v1/payments/payouts/${modal.payout.id}/release`, { password });
        showToast(`${modal.payout.restaurant.name}: payout released back to pending`);
      }
      setModal(null);
      setUtr(''); setTransferConfirmed(false);
      setHoldReason('');
      setPassword('');
      refreshAll();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : `${modal.kind} failed`);
    } finally {
      setActionPending(false);
    }
  }

  const tile = (label: string, value: string, tone?: 'good' | 'warn') => (
    <Card>
      <div style={{ padding: 16 }}>
        <div className="muted" style={{ fontSize: 12 }}>{label}</div>
        <div style={{ fontSize: 22, fontWeight: 700, color: tone === 'good' ? '#16a34a' : tone === 'warn' ? 'var(--jv-accent-text)' : undefined }}>{value}</div>
      </div>
    </Card>
  );

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Restaurant Payouts</h1>
          <p className="page-subtitle">
            Razorpay Route is pending, so Jamanvaar collects every restaurant's online payments and pays its net share out manually.
            Running the EOD batch only calculates and creates PENDING payouts — nothing is ever transferred automatically. Mark a
            payout PAID only after you have actually sent the bank transfer and have a real UTR.
          </p>
        </div>
        <Button variant="accent" disabled={runningEod || !canWrite} title={canWrite ? undefined : "You don't have permission to run the EOD batch"} onClick={handleRunEod}>{runningEod ? 'Running…' : 'Run EOD batch now'}</Button>
      </div>

      {error && (
        <div className="page-error" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span>{error}</span>
          <Button variant="ghost" size="sm" onClick={loadPayouts}>Retry</Button>
        </div>
      )}
      {toast && (
        <div style={{ padding: '10px 16px', background: '#0B253A', color: '#fff', borderRadius: 8, marginBottom: 16, fontSize: 13, fontWeight: 600 }}>{toast}</div>
      )}

      {overviewError && (
        <div role="alert" style={{ marginBottom: 16, padding: '10px 16px', background: 'var(--jv-error-soft, #fef2f2)', border: '1px solid var(--jv-err-line, #fecaca)', borderRadius: 8, fontSize: 13, color: 'var(--jv-error-text, #991b1b)', display: 'flex', alignItems: 'center', gap: 10 }}>
          <span>{overviewError}{overview ? ' — showing last known totals below.' : ''}</span>
          <Button size="sm" variant="ghost" onClick={loadOverview}>Retry</Button>
        </div>
      )}
      {overview && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 16, marginBottom: 16 }}>
          {tile('Gross Collection', formatRupees(overview.grossCollection))}
          {tile('Jamanvaar Fee', formatRupees(overview.platformFee), 'good')}
          {tile('Net Payable after holds (all time)', formatRupees(overview.restaurantPayable))}
          {tile('Held for review', formatRupees(overview.heldPayable), 'warn')}
          {tile('Historical collection needing split review', formatRupees(overview.unallocatedCollection), 'warn')}
          {tile('Pending payout', formatRupees(overview.pendingPayout), 'warn')}
          {tile('Paid out', formatRupees(overview.paidPayout), 'good')}
        </div>
      )}

      {reconciliationError && (
        <div role="alert" style={{ marginBottom: 16, padding: '10px 16px', background: 'var(--jv-error-soft, #fef2f2)', border: '1px solid var(--jv-err-line, #fecaca)', borderRadius: 8, fontSize: 13, color: 'var(--jv-error-text, #991b1b)', display: 'flex', alignItems: 'center', gap: 10 }}>
          <span>{reconciliationError} — the "Why money is stuck" board below may be missing restaurants.</span>
          <Button size="sm" variant="ghost" onClick={loadReconciliation}>Retry</Button>
        </div>
      )}
      {reconciliation && reconciliation.length > 0 && (
        <Card style={{ marginBottom: 16 }}>
          <h3 style={{ margin: '0 0 4px', fontSize: 15, fontWeight: 800 }}>Why money is stuck</h3>
          <p className="muted" style={{ margin: '0 0 14px', fontSize: 12 }}>
            Every restaurant with collection not yet paid out, and the specific reason it hasn't moved —
            instead of cross-checking Payment Gateways' bank status against this page's totals by hand.
          </p>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ borderBottom: '2px solid var(--jv-border-subtle)', textAlign: 'left', color: 'var(--jv-text-muted)' }}>
                  <th style={{ padding: '10px 12px' }}>Restaurant</th>
                  <th style={{ padding: '10px 12px' }}>Bank status</th>
                  <th style={{ padding: '10px 12px' }}>Claimable</th>
                  <th style={{ padding: '10px 12px' }}>Blocked</th>
                  <th style={{ padding: '10px 12px' }}>Why</th>
                </tr>
              </thead>
              <tbody>
                {reconciliation.map((r) => (
                  <tr key={r.restaurantId} style={{ borderBottom: '1px solid var(--jv-border-subtle)' }}>
                    <td style={{ padding: '10px 12px' }}>
                      <Link to={`/restaurants/${r.restaurantId}`} className="table-link" style={{ fontWeight: 600 }}>
                        {r.name}
                      </Link>
                    </td>
                    <td style={{ padding: '10px 12px' }}>
                      <Badge tone={r.bankVerificationStatus === 'VERIFIED' ? 'success' : 'warning'}>
                        {r.bankVerificationStatus.replace('_', ' ')}
                      </Badge>
                    </td>
                    <td style={{ padding: '10px 12px' }}>{formatRupees(r.claimableAmount)}</td>
                    <td style={{ padding: '10px 12px' }}>{formatRupees(r.blockedAmount)}</td>
                    <td style={{ padding: '10px 12px', color: 'var(--jv-text-muted)' }}>{RECONCILIATION_REASON_LABEL[r.reason]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <div className="toolbar" style={{ marginTop: 12 }}>
        <SearchBar value={search} onChange={setSearch} placeholder="Search by restaurant or business date (YYYYMMDD)…" width="340px" />
        <FilterTabs<StatusFilter>
          value={statusFilter}
          onChange={(v) => { setStatusFilter(v); setPage(1); }}
          options={[
            { id: 'ALL', label: 'All' },
            { id: 'PENDING', label: 'Pending' },
            { id: 'ON_HOLD', label: 'On hold' },
            { id: 'PAID', label: 'Paid' }
          ]}
        />
        <div className="spacer" />
        <span className="muted" style={{ fontSize: 13 }}>{total} total</span>
      </div>

      {loading && !payouts && <SkeletonTable rows={5} cols={6} />}

      {payouts && (
        <Card>
          {payouts.length === 0 ? (
            <EmptyState
              icon={<Wallet className="w-6 h-6 text-slate-400" />}
              title={debouncedSearch.trim() || statusFilter !== 'ALL' ? 'No payouts match this filter' : 'No payouts yet'}
              description={debouncedSearch.trim() || statusFilter !== 'ALL' ? 'Try a different search term or status.' : "Run the EOD batch to claim any verified restaurant's unpaid, unrefunded collections into a payout."}
            />
          ) : (
            <div className="data-table-container">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Restaurant</th>
                    <th>Business date</th>
                    <th>Net amount</th>
                    <th>Status</th>
                    <th>Bank / UTR</th>
                    <th className="col-actions">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {payouts.map((p) => (
                    <tr key={p.id}>
                      <td>
                        <Link to={`/restaurants/${p.restaurantId}`} className="table-link" style={{ fontWeight: 600 }}>
                          {p.restaurant.name}
                        </Link>
                      </td>
                      <td style={{ fontSize: 12 }}>{p.businessDate}</td>
                      <td style={{ fontWeight: 700 }}>
                        {formatRupees(p.netAmount)}
                        <div className="muted" style={{ fontSize: 11, fontWeight: 400 }}>
                          gross {formatRupees(p.grossAmount)} − fee {formatRupees(p.feeAmount)} · {p.paymentCount} payment{p.paymentCount === 1 ? '' : 's'}
                        </div>
                      </td>
                      <td>
                        <Badge tone={statusTone(p.status)}>{p.status.replace('_', ' ')}</Badge>
                        {p.holdReason && <div className="muted" style={{ fontSize: 11 }}>{p.holdReason}</div>}
                      </td>
                      <td style={{ fontSize: 12 }}>
                        {p.bankAccountMasked ? `${p.bankAccountMasked} (${p.bankIfsc ?? ''})` : '—'}
                        {p.utr && <div className="muted" style={{ fontSize: 11 }}>UTR {p.utr}</div>}
                      </td>
                      <td className="col-actions">
                        <div style={{ display: 'flex', gap: 6 }}>
                          {p.status === 'PENDING' && (
                            <Button size="sm" variant="ghost" disabled={!canWrite} title={canWrite ? undefined : "You don't have permission to approve payouts"} onClick={() => { setModal({ payout: p, kind: 'approve' }); setPassword(''); }}>Approve</Button>
                          )}
                          {(p.status === 'PENDING' || p.status === 'APPROVED' || p.status === 'ON_HOLD') && (
                            <Button size="sm" variant="accent" disabled={!canWrite} title={canWrite ? undefined : "You don't have permission to mark payouts paid"} onClick={() => { setModal({ payout: p, kind: 'mark-paid' }); setUtr(''); setTransferConfirmed(false); setPassword(''); }}>Mark paid</Button>
                          )}
                          {p.status === 'ON_HOLD' ? (
                            <Button size="sm" variant="ghost" disabled={!canWrite} title={canWrite ? undefined : "You don't have permission to release payouts"} onClick={() => { setModal({ payout: p, kind: 'release' }); setPassword(''); }}>Release</Button>
                          ) : p.status !== 'PAID' ? (
                            <Button size="sm" variant="danger" disabled={!canWrite} title={canWrite ? undefined : "You don't have permission to hold payouts"} onClick={() => { setModal({ payout: p, kind: 'hold' }); setHoldReason(''); setPassword(''); }}>Hold</Button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {total > limit && (
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, padding: 12 }}>
              <Button size="sm" variant="ghost" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</Button>
              <span className="muted" style={{ fontSize: 12, alignSelf: 'center' }}>Page {page} of {Math.ceil(total / limit)}</span>
              <Button size="sm" variant="ghost" disabled={page >= Math.ceil(total / limit)} onClick={() => setPage((p) => p + 1)}>Next</Button>
            </div>
          )}
        </Card>
      )}

      {modal && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 50 }}>
          <div style={{ background: 'var(--jv-surface-card)', borderRadius: 12, padding: 20, width: 360 }}>
            <div style={{ fontWeight: 700, marginBottom: 8 }}>
              {modal.kind === 'mark-paid' ? 'Mark payout PAID' : modal.kind === 'approve' ? 'Approve payout for payment' : modal.kind === 'hold' ? 'Put payout on hold' : 'Release payout'}
            </div>
            <div className="muted" style={{ fontSize: 12, marginBottom: 12 }}>
              {modal.payout.restaurant.name} — {formatRupees(modal.payout.netAmount)} ({modal.payout.businessDate})
              {modal.kind === 'mark-paid' && ' — only confirm this after you have actually sent the bank transfer.'}
              {modal.kind === 'approve' && ' — confirms this payout is correct and ready to pay. A different admin will still need to mark it paid.'}
            </div>
            {modal.kind === 'mark-paid' && (
              <input
                placeholder="UTR / transfer reference"
                value={utr}
                onChange={(e) => setUtr(e.target.value)}
                style={{ width: '100%', marginBottom: 10 }}
                autoFocus
              />
            )}
            {modal.kind === 'mark-paid' && <label style={{ display: 'block', fontSize: 12, marginBottom: 12 }}>
              <input type="checkbox" checked={transferConfirmed} onChange={e => setTransferConfirmed(e.target.checked)} /> I have completed the bank transfer for this amount.
            </label>}
            {modal.kind === 'hold' && (
              <input
                placeholder="Reason (required)"
                value={holdReason}
                onChange={(e) => setHoldReason(e.target.value)}
                style={{ width: '100%', marginBottom: 10 }}
                autoFocus
              />
            )}
            <input
              type="password"
              placeholder="Confirm your password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              style={{ width: '100%', marginBottom: 12 }}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <Button size="sm" variant="ghost" onClick={() => setModal(null)}>Cancel</Button>
              <Button size="sm" variant={modal.kind === 'hold' ? 'danger' : 'primary'} disabled={actionPending || (modal.kind === 'mark-paid' && !transferConfirmed)} onClick={handleExecuteModal}>
                Confirm
              </Button>
            </div>
          </div>
        </div>
      )}
      {confirmDialog}
    </div>
  );
}
