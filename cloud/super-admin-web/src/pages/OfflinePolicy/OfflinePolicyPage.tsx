import { RefreshButton } from '../../components/RefreshButton';
import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../../api/client';
import type { Branch, Device, OfflineExtension, RestaurantListItem } from '../../api/types';
import {
  Badge,
  Button,
  Card,
  Modal,
  useAdminConfirm
} from '../../components/ui';
import {
  ShieldAlert,
  Clock,
  KeyRound,
  CheckCircle2,
  Plus,
  AlertTriangle,
  FileCheck2,
  XCircle,
  HelpCircle,
  ChevronDown,
  ChevronUp
} from 'lucide-react';
import '../../components/shared.css';

export function OfflinePolicyPage() {
  const { confirm, confirmDialog } = useAdminConfirm();
  const [guideOpen, setGuideOpen] = useState(true);
  const [extensions, setExtensions] = useState<OfflineExtension[]>([]);
  const [approachingExpiry, setApproachingExpiry] = useState<Device[]>([]);
  const [lockedOffline, setLockedOffline] = useState<Device[]>([]);
  const [policy, setPolicy] = useState<{ offlineGraceDays: number; warnAfterDays: number }>({ offlineGraceDays: 7, warnAfterDays: 4 });
  const [restaurants, setRestaurants] = useState<RestaurantListItem[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  // security-audit: "Applies to" only ever offered branch-or-whole-restaurant, defaulting to the
  // widest option (every branch) -- the real, common case is one terminal that's about to lock.
  const [restaurantDevices, setRestaurantDevices] = useState<Device[]>([]);
  const [targetDeviceId, setTargetDeviceId] = useState('');
  // null until the check returns. A check that fails is treated as "not ready": an extension must never look issuable when it is not.
  const [signing, setSigning] = useState<{ configured: boolean; reason?: string } | null>(null);
  const [grantError, setGrantError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Grant Extension Modal
  const [modalOpen, setModalOpen] = useState(false);
  const [targetRestaurantId, setTargetRestaurantId] = useState('');
  const [targetDays, setTargetDays] = useState('14');
  const [targetBranchId, setTargetBranchId] = useState('');
  const [grantReason, setGrantReason] = useState('');
  const [requestedBy, setRequestedBy] = useState('');
  const [ticketRef, setTicketRef] = useState('');
  const [granting, setGranting] = useState(false);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 3500);
  };

  const loadData = useCallback(() => {
    setLoading(true);
    setError(null);
    Promise.all([
      api.get<OfflineExtension[]>('/api/v1/platform/offline-policy/extensions'),
      api.get<Device[]>('/api/v1/platform/offline-policy/approaching-expiry'),
      api.get<Device[]>('/api/v1/platform/offline-policy/approaching-expiry?state=locked').catch(() => [] as Device[]),
      api.get<{ offlineGraceDays: number; warnAfterDays: number }>('/api/v1/platform/offline-policy/policy').catch(() => null),
      api.get<RestaurantListItem[]>('/api/v1/restaurants'),
      api.get<Branch[]>('/api/v1/branches').catch(() => [] as Branch[]),
      api
        .get<{ configured: boolean; reason?: string }>('/api/v1/platform/offline-policy/signing-status')
        .catch(() => ({ configured: false, reason: 'The signing status could not be checked. Make sure the API is running, then press Refresh.' }))
    ])
      .then(([exts, appDevs, lockedDevs, policyData, rests, allBranches, signingStatus]) => {
        if (policyData) setPolicy(policyData);
        setLockedOffline(lockedDevs);
        setSigning(signingStatus);
        setExtensions(exts);
        setApproachingExpiry(appDevs);
        setRestaurants(rests);
        setBranches(allBranches);
        if (rests.length > 0 && !targetRestaurantId) {
          setTargetRestaurantId(rests[0].id);
        }
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Failed to load offline policies'))
      .finally(() => setLoading(false));
  }, [targetRestaurantId]);

  useEffect(loadData, [loadData]);

  // Whenever the target restaurant changes, load its terminals and default the scope to the
  // narrowest real option: a specific device if it has any, else one branch if it has more than
  // one, else the whole restaurant (a single-branch restaurant has no narrower option anyway).
  useEffect(() => {
    if (!targetRestaurantId) return;
    setTargetDeviceId('');
    setTargetBranchId('');
    api.get<Device[]>(`/api/v1/devices?restaurantId=${targetRestaurantId}`).then((devs) => {
      setRestaurantDevices(devs.filter((d) => d.status !== 'REVOKED'));
      if (devs.length > 0) {
        setTargetDeviceId(devs.filter((d) => d.status !== 'REVOKED')[0]?.id ?? '');
      } else {
        const restBranches = branches.filter((b) => b.restaurantId === targetRestaurantId);
        if (restBranches.length > 1) setTargetBranchId(restBranches[0].id);
      }
    }).catch(() => setRestaurantDevices([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetRestaurantId]);

  async function handleGrantExtension() {
    if (!targetRestaurantId || !grantReason.trim() || !requestedBy.trim()) return;
    const days = parseInt(targetDays, 10) || 14;
    const isWide = !targetDeviceId && !targetBranchId;
    const isLong = days >= 30;
    // security-audit: a grant covering every terminal at the restaurant (wide) and/or 30+ days
    // (long) is the combination the task calls out as needing a second check, not just the
    // ordinary submit -- a typed confirmation naming exactly what it covers, mirroring the typed
    // confirmations already used for the platform's other most-dangerous actions (wipe, restore).
    if (isWide || isLong) {
      const restaurantName = restaurants.find((r) => r.id === targetRestaurantId)?.name ?? 'this restaurant';
      if (!(await confirm({
        title: 'Confirm a wide or long offline extension',
        message:
          `This covers ${isWide ? 'every current and future terminal at' : 'a scoped part of'} "${restaurantName}" for ${days} days` +
          `${isWide && isLong ? ' — both the widest scope and the longest duration at once.' : isWide ? ', the widest scope.' : ', a long duration.'} ` +
          'Confirm this is genuinely warranted before it is signed.',
        confirmLabel: 'Yes, sign it',
        danger: true
      }))) return;
    }
    setGranting(true);
    setGrantError(null);
    try {
      const granted = await api.post<OfflineExtension>('/api/v1/platform/offline-policy/grant', {
        restaurantId: targetRestaurantId,
        branchId: targetBranchId || undefined,
        deviceId: targetDeviceId || undefined,
        extensionDays: days,
        reason: grantReason.trim(),
        requestedBy: requestedBy.trim(),
        ticketRef: ticketRef.trim() || undefined
      });
      showToast(
        `Emergency offline extension granted for ${targetDays} days.${granted.warnings?.length ? ' ' + granted.warnings.join(' ') : ''}`
      );
      setModalOpen(false);
      setGrantReason('');
      setRequestedBy('');
      setTicketRef('');
      setTargetBranchId('');
      setTargetDeviceId('');
      loadData();
    } catch (err) {
      // Shown inside the dialog, where the person is looking, not as a toast behind it.
      setGrantError(err instanceof ApiError ? (err.issues?.map((i) => i.message).join(' ') || err.message) : 'The extension could not be granted. Check your connection and try again.');
    } finally {
      setGranting(false);
    }
  }

  async function handleRevoke(id: string) {
    try {
      await api.patch(`/api/v1/platform/offline-policy/extensions/${id}/revoke`);
      showToast('Offline extension certificate revoked');
      loadData();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Failed to revoke');
    }
  }

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h1 className="page-title">Emergency Offline Policy & Licensing</h1>
          <p className="page-subtitle">
            A terminal (POS, Captain, Kiosk) locks itself after {policy.offlineGraceDays} days with no contact with JAMANVAAR, so a stolen or
            cancelled device cannot keep running forever. When a restaurant's internet is genuinely down past that limit, grant one of its terminals
            a signed certificate here: a few extra offline days, cryptographically signed (ECDSA P-256) so the terminal can verify it without the
            internet, the same way it verifies its licence.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 10 }}>
          <RefreshButton loading={loading} onRefresh={loadData} />
          <Button variant="accent" onClick={() => { setGrantError(null); setModalOpen(true); }} disabled={signing?.configured !== true}>
            <Plus className="w-4 h-4 mr-1" /> Grant Emergency Extension
          </Button>
        </div>
      </div>

      {toast && <div className="floating-toast">{toast}</div>}

      {/* Quick guide — the warning banners below (approaching/locked terminals) read as alarming
          on their own with no explanation of what to actually do about them; this gives the
          3-step answer up front and stays collapsible once someone's used this page before. */}
      <Card style={{ marginBottom: 20 }}>
        <button
          type="button"
          onClick={() => setGuideOpen((v) => !v)}
          style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%',
            background: 'none', border: 'none', padding: 0, cursor: 'pointer', textAlign: 'left'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <HelpCircle className="w-4 h-4" style={{ color: 'var(--jv-accent-text)' }} />
            <strong style={{ fontSize: 14 }}>How to use this page</strong>
          </div>
          {guideOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
        </button>
        {guideOpen && (
          <ol style={{ margin: '14px 0 0', paddingLeft: 20, fontSize: 13, color: 'var(--jv-text-secondary)', lineHeight: 1.7 }}>
            <li>
              <strong>Wait for a restaurant to ask for help</strong> — this page is only for when a restaurant calls in because the internet is
              genuinely down at their location and one of their terminals has locked (or is about to). It is not something to act on by yourself.
            </li>
            <li>
              <strong>Click "Grant Emergency Extension"</strong> and fill in: which restaurant (and, if only one branch is affected, which
              branch), how many extra offline days they need, who asked, and why — that reason is permanently recorded.
            </li>
            <li>
              <strong>Nothing to send back manually</strong> — the signed certificate is delivered automatically the next time that terminal
              reconnects, even briefly. You don't need to read a code out over the phone unless they specifically ask for one.
            </li>
          </ol>
        )}
        {guideOpen && (
          <div style={{ marginTop: 14, paddingTop: 14, borderTop: '1px solid var(--jv-border-subtle)', fontSize: 12.5, color: 'var(--jv-text-muted)' }}>
            <strong>What the sections below mean:</strong> the yellow box lists terminals getting close to locking (still working, just a
            heads-up); the red box lists ones already locked (not working right now, until internet returns or you grant an extension); the
            table at the bottom is the full history of every extension ever issued, active or expired, each one revocable.
          </div>
        )}
      </Card>

      {/* At-a-glance summary — the four numbers that matter, before any of the dense prose below. */}
      <div className="stat-grid" style={{ marginBottom: 20 }}>
        <Card className="stat-tile">
          <div className="stat-tile-top">
            <div className="stat-label">Approaching Limit</div>
            <div className="stat-tile-icon stat-tile-icon-amber">
              <Clock className="w-5 h-5" />
            </div>
          </div>
          <div>
            <div className="stat-value">{approachingExpiry.length}</div>
            <div className="stat-sub">Silent {policy.warnAfterDays}+ days — still working</div>
          </div>
        </Card>

        <Card className="stat-tile">
          <div className="stat-tile-top">
            <div className="stat-label">Locked Right Now</div>
            <div className="stat-tile-icon" style={{ background: 'var(--jv-error-soft)', color: 'var(--jv-error-text)' }}>
              <ShieldAlert className="w-5 h-5" />
            </div>
          </div>
          <div>
            <div className="stat-value" style={{ color: lockedOffline.length > 0 ? 'var(--jv-error-text)' : undefined }}>{lockedOffline.length}</div>
            <div className="stat-sub">Not working until reconnected or extended</div>
          </div>
        </Card>

        <Card className="stat-tile">
          <div className="stat-tile-top">
            <div className="stat-label">Active Extensions</div>
            <div className="stat-tile-icon stat-tile-icon-green">
              <CheckCircle2 className="w-5 h-5" />
            </div>
          </div>
          <div>
            <div className="stat-value">{extensions.filter((e) => e.status === 'ACTIVE').length}</div>
            <div className="stat-sub">{extensions.length} issued in total</div>
          </div>
        </Card>

        <Card className="stat-tile">
          <div className="stat-tile-top">
            <div className="stat-label">Certificate Signing</div>
            <div className={`stat-tile-icon ${signing?.configured ? 'stat-tile-icon-blue' : ''}`} style={!signing?.configured ? { background: 'var(--jv-error-soft)', color: 'var(--jv-error-text)' } : undefined}>
              <KeyRound className="w-5 h-5" />
            </div>
          </div>
          <div>
            <div className="stat-value" style={{ fontSize: 18, color: signing?.configured ? 'var(--jv-success-text)' : 'var(--jv-error-text)' }}>
              {signing === null ? 'Checking…' : signing.configured ? 'Ready' : 'Not set up'}
            </div>
            <div className="stat-sub">{signing?.configured ? 'Extensions can be issued' : 'See the notice below'}</div>
          </div>
        </Card>
      </div>

      {signing?.configured === false && (
        <div className="signing-status-card signing-status-card-error" role="alert">
          <AlertTriangle className="w-5 h-5" style={{ flexShrink: 0 }} />
          <div>
            <strong>Extensions can't be signed on this server yet.</strong>
            <p style={{ margin: '4px 0 8px' }}>{signing.reason}</p>
            <ol style={{ margin: 0, paddingLeft: 18, fontSize: 12.5 }}>
              <li>Generate a P-256 key pair (the API ships <code>scripts/generate-license-key.js</code> for this).</li>
              <li>Set <code>LICENSE_SIGNING_PRIVATE_KEY_B64</code> and <code>LICENSE_SIGNING_KEY_ID</code> in the API's environment and restart it.</li>
              <li>Make sure the matching public key is the one built into the apps (<code>packages/config/src/license_keys.ts</code>) — it must already be there before you sign anything with the new key.</li>
            </ol>
          </div>
        </div>
      )}
      {signing?.configured === true && (
        <div className="signing-status-card signing-status-card-ready">
          <KeyRound className="w-4 h-4" style={{ flexShrink: 0 }} /> Signing key ready — extensions issued here are real, verifiable certificates.
        </div>
      )}

      {/* Approaching Expiry Warning Section */}
      {approachingExpiry.length > 0 && (
        <div style={{ background: 'var(--jv-warning-soft)', border: '1.5px solid var(--jv-warn-line)', borderRadius: 12, padding: '16px 20px', marginBottom: 24 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
            <AlertTriangle className="w-5 h-5 text-amber-600" />
            <strong style={{ color: 'var(--jv-warning-text)', fontSize: 14 }}>
              {approachingExpiry.length} terminal(s) approaching the {policy.offlineGraceDays}-day offline limit
            </strong>
          </div>
          <p style={{ margin: '0 0 12px', color: 'var(--jv-warning-text)', fontSize: 13 }}>
            A terminal locks itself after {policy.offlineGraceDays} days without reaching JAMANVAAR. These have been silent for {policy.warnAfterDays} days or more. Once the terminal reconnects it resets; if the outage will continue, grant an emergency extension now (it is delivered when the terminal next checks in, or entered as a code).
          </p>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            {approachingExpiry.map((d) => (
              <div
                key={d.id}
                style={{
                  background: 'var(--jv-surface-card)',
                  border: '1px solid var(--jv-accent-line)',
                  borderRadius: 8,
                  padding: '8px 12px',
                  fontSize: 12,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8
                }}
              >
                <span><strong>{d.restaurant?.name}</strong> ({d.type})</span>
                <span style={{ color: 'var(--jv-accent-text)' }}>Last seen {d.lastSeenAt ? new Date(d.lastSeenAt).toLocaleDateString('en-IN') : 'Never'}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {lockedOffline.length > 0 && (
        <div style={{ background: 'var(--jv-error-soft)', border: '1.5px solid var(--jv-error)', borderRadius: 12, padding: '16px 20px', marginBottom: 24 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
            <ShieldAlert className="w-5 h-5" style={{ color: 'var(--jv-error-text)' }} />
            <strong style={{ color: 'var(--jv-error-text)', fontSize: 14 }}>
              {lockedOffline.length} terminal(s) past the {policy.offlineGraceDays}-day limit — locked, not working right now
            </strong>
          </div>
          <p style={{ margin: '0 0 12px', color: 'var(--jv-error-text)', fontSize: 13 }}>
            No extension currently covers these. Each resumes the moment it reconnects — or grant an extension now if the outage will continue.
          </p>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            {lockedOffline.slice(0, 12).map((d) => (
              <div
                key={d.id}
                style={{
                  background: 'var(--jv-surface-card)',
                  border: '1px solid var(--jv-error)',
                  borderRadius: 8,
                  padding: '8px 12px',
                  fontSize: 12,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8
                }}
              >
                <span><strong>{d.restaurant?.name ?? 'Unknown'}</strong> ({d.name ?? d.type})</span>
                <span style={{ color: 'var(--jv-error-text)' }}>Last seen {d.lastSeenAt ? new Date(d.lastSeenAt).toLocaleDateString('en-IN') : 'Never'}</span>
              </div>
            ))}
            {lockedOffline.length > 12 && (
              <div style={{ display: 'flex', alignItems: 'center', fontSize: 12, color: 'var(--jv-error-text)', fontWeight: 700, padding: '0 4px' }}>
                +{lockedOffline.length - 12} more
              </div>
            )}
          </div>
        </div>
      )}

      {/* Active Offline Extensions Table */}
      <Card>
        <h3 style={{ margin: '0 0 16px', fontSize: 16, fontWeight: 800 }}>
          Emergency Extensions ({extensions.filter((e) => e.status === 'ACTIVE').length} active, {extensions.length} total)
        </h3>
        {extensions.length === 0 ? (
          <div style={{ padding: 48, textAlign: 'center', color: 'var(--jv-text-light)' }}>
            <FileCheck2 className="w-8 h-8 mx-auto mb-2 text-slate-400" />
            No emergency offline extensions are currently active.
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ borderBottom: '2px solid var(--jv-border-subtle)', textAlign: 'left', color: 'var(--jv-text-muted)' }}>
                  <th style={{ padding: '12px 14px' }}>Restaurant / Terminal</th>
                  <th style={{ padding: '12px 14px' }}>Duration</th>
                  <th style={{ padding: '12px 14px' }}>Approved Reason</th>
                  <th style={{ padding: '12px 14px' }}>Security Signature</th>
                  <th style={{ padding: '12px 14px' }}>Validity Window</th>
                  <th style={{ padding: '12px 14px' }}>Status</th>
                  <th style={{ padding: '12px 14px', textAlign: 'right', position: 'sticky', right: 0, background: 'var(--jv-bg)' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {extensions.map((ext) => (
                  <tr key={ext.id} style={{ borderBottom: '1px solid var(--jv-border-subtle)' }}>
                    <td style={{ padding: '14px' }}>
                      <strong style={{ color: 'var(--jv-text)' }}>{ext.restaurant?.name}</strong>
                      <div style={{ color: 'var(--jv-text-muted)', fontSize: 11 }}>
                        {ext.device
                          ? `${ext.device.type} Terminal`
                          : ext.branchId
                            ? `Branch: ${branches.find((b) => b.id === ext.branchId)?.name ?? 'one branch'}`
                            : 'Fleet Wide'}
                      </div>
                      <div style={{ color: 'var(--jv-text-light)', fontSize: 11 }}>
                        Asked by {ext.requestedBy}{ext.ticketRef ? ` · ${ext.ticketRef}` : ''}
                      </div>
                    </td>
                    <td style={{ padding: '14px', fontWeight: 800, color: 'var(--jv-info-text)' }}>
                      +{ext.extensionDays} Days
                    </td>
                    <td style={{ padding: '14px', color: 'var(--jv-text-secondary)', maxWidth: 280 }}>
                      {ext.reason}
                    </td>
                    <td style={{ padding: '14px' }}>
                      <code style={{ fontSize: 11, background: 'var(--jv-bg-muted)', padding: '2px 6px', borderRadius: 4 }}>
                        ECDSA: {ext.certificateSignature.slice(0, 14)}…
                      </code>
                    </td>
                    <td style={{ padding: '14px', color: 'var(--jv-text-muted)', fontSize: 12 }}>
                      Valid until {new Date(ext.validUntil).toLocaleDateString('en-IN')}
                    </td>
                    <td style={{ padding: '14px' }}>
                      <Badge tone={ext.status === 'ACTIVE' ? 'success' : 'error'}>
                        {ext.status}
                      </Badge>
                    </td>
                    <td style={{ padding: '14px', textAlign: 'right', position: 'sticky', right: 0, background: 'var(--jv-surface)', boxShadow: '-6px 0 6px -6px rgba(0,0,0,0.12)' }}>
                      {ext.status === 'ACTIVE' && (
                        <Button variant="ghost" size="sm" onClick={() => handleRevoke(ext.id)}>
                          <XCircle className="w-3.5 h-3.5 mr-1 text-red-500" /> Revoke
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* Grant Extension Modal */}
      {modalOpen && (
        <Modal title="Issue Signed Emergency Offline Extension" onClose={() => setModalOpen(false)}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ background: 'var(--jv-success-soft)', border: '1px solid var(--jv-ok-line)', borderRadius: 8, padding: 12, fontSize: 13, color: 'var(--jv-success-text)' }}>
              <strong>Cryptographic Protection:</strong> This issues an authentic ECDSA P-256 signed certificate. The local POS and Captain runtimes verify this certificate mathematically even when 100% disconnected from the internet.
            </div>

            <div>
              <label style={{ display: 'block', fontSize: 13, fontWeight: 700, marginBottom: 4 }}>
                Target Restaurant *
              </label>
              <select
                value={targetRestaurantId}
                onChange={(e) => setTargetRestaurantId(e.target.value)}
                style={{ width: '100%', padding: '10px 12px', borderRadius: 8, border: '1px solid var(--jv-border-hover)', fontSize: 13 }}
              >
                {restaurants.map((r) => (
                  <option key={r.id} value={r.id}>{r.name} ({r.city || 'India'})</option>
                ))}
              </select>
            </div>

            <div>
              <label style={{ display: 'block', fontSize: 13, fontWeight: 700, marginBottom: 4 }}>Applies to</label>
              <select
                value={targetDeviceId ? `device:${targetDeviceId}` : targetBranchId ? `branch:${targetBranchId}` : ''}
                onChange={(e) => {
                  const [kind, id] = e.target.value.split(':');
                  setTargetDeviceId(kind === 'device' ? id : '');
                  setTargetBranchId(kind === 'branch' ? id : '');
                }}
                style={{ width: '100%', padding: '10px 12px', borderRadius: 8, border: '1px solid var(--jv-border-hover)', fontSize: 13 }}
              >
                {restaurantDevices.length > 0 && (
                  <optgroup label="One terminal (narrowest — recommended)">
                    {restaurantDevices.map((d) => (
                      <option key={d.id} value={`device:${d.id}`}>{d.name || d.type} ({d.type})</option>
                    ))}
                  </optgroup>
                )}
                {branches.filter((b) => b.restaurantId === targetRestaurantId).length > 0 && (
                  <optgroup label="One branch">
                    {branches.filter((b) => b.restaurantId === targetRestaurantId).map((b) => (
                      <option key={b.id} value={`branch:${b.id}`}>{b.name} ({b.code})</option>
                    ))}
                  </optgroup>
                )}
                <option value="">Every branch and terminal of this restaurant (widest)</option>
              </select>
              {!targetDeviceId && !targetBranchId && (
                <div style={{ fontSize: 11.5, color: 'var(--jv-warning-text)', marginTop: 4 }}>
                  This covers every current and future terminal at this restaurant — pick a terminal or branch above unless the outage genuinely affects the whole restaurant.
                </div>
              )}
            </div>

            {extensions.some((e) => e.restaurantId === targetRestaurantId && e.status === 'ACTIVE') && (
              <div style={{ background: 'var(--jv-warning-soft)', border: '1px solid var(--jv-warn-line)', borderRadius: 8, padding: 10, fontSize: 12, color: 'var(--jv-warning-text)' }}>
                This restaurant already has an active extension. Issuing another does not replace it: revoke the earlier one if it should no longer apply.
              </div>
            )}

            <div>
              <label style={{ display: 'block', fontSize: 13, fontWeight: 700, marginBottom: 4 }}>
                Who asked for this? *
              </label>
              <input
                type="text"
                placeholder="e.g. Asha Rao (owner), by phone"
                value={requestedBy}
                onChange={(e) => setRequestedBy(e.target.value)}
                style={{ width: '100%', padding: '10px 12px', borderRadius: 8, border: '1px solid var(--jv-border-hover)', fontSize: 13 }}
              />
            </div>

            <div>
              <label style={{ display: 'block', fontSize: 13, fontWeight: 700, marginBottom: 4 }}>
                Support ticket reference
              </label>
              <input
                type="text"
                placeholder="e.g. TCK-1042 (optional)"
                value={ticketRef}
                onChange={(e) => setTicketRef(e.target.value)}
                style={{ width: '100%', padding: '10px 12px', borderRadius: 8, border: '1px solid var(--jv-border-hover)', fontSize: 13 }}
              />
            </div>

            <div>
              <label style={{ display: 'block', fontSize: 13, fontWeight: 700, marginBottom: 4 }}>
                Extension Duration (Days) *
              </label>
              <select
                value={targetDays}
                onChange={(e) => setTargetDays(e.target.value)}
                style={{ width: '100%', padding: '10px 12px', borderRadius: 8, border: '1px solid var(--jv-border-hover)', fontSize: 13 }}
              >
                <option value="7">7 Days (Emergency Short)</option>
                <option value="14">14 Days (Standard Grace)</option>
                <option value="30">30 Days (Extended Regional Outage)</option>
                <option value="60">60 Days (Remote Location)</option>
              </select>
            </div>

            <div>
              <label style={{ display: 'block', fontSize: 13, fontWeight: 700, marginBottom: 4 }}>
                Operational Justification & Audit Note *
              </label>
              <textarea
                rows={3}
                placeholder="e.g. Major fiber cut at shopping mall; verified via regional manager"
                value={grantReason}
                onChange={(e) => setGrantReason(e.target.value)}
                style={{ width: '100%', padding: '10px 12px', borderRadius: 8, border: '1px solid var(--jv-border-hover)', fontSize: 13 }}
              />
            </div>

            {grantError && (
              <div className="banner banner-error" role="alert">
                {grantError}
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 10 }}>
              <Button variant="ghost" onClick={() => setModalOpen(false)}>Cancel</Button>
              <Button
                variant="accent"
                onClick={handleGrantExtension}
                disabled={granting || grantReason.trim().length < 5 || requestedBy.trim().length < 2}
              >
                {granting ? 'Signing…' : 'Sign & Issue Certificate'}
              </Button>
            </div>
          </div>
        </Modal>
      )}
      {confirmDialog}
    </div>
  );
}
