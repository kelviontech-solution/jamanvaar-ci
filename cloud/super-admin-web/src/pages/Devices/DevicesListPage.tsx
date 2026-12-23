import { RefreshButton } from '../../components/RefreshButton';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../../api/client';
import type { Device } from '../../api/types';
import { Badge, Button, Card, ConfirmModal, EmptyState, FilterTabs, SearchBar, SkeletonTable } from '../../components/ui';
import { Laptop2, Download, Wifi, WifiOff, Lock, Unlock, Eye, Pencil, Check, X, ArrowRight } from 'lucide-react';
import { exportRowsToCsv } from '../../lib/csvExport';
import { fetchAllPages } from '../../lib/fetchAll';
import { absoluteTime, relativeTime } from '../../lib/relativeTime';
import { useDebounced, usePagedList } from '../../hooks/usePagedList';
import { Pager } from '../../components/Pager';
import '../../components/shared.css';
import './devices.css';

type Health = 'online' | 'degraded' | 'offline' | 'never_seen' | 'revoked' | 'pending';
type View = 'ATTENTION' | 'ALL' | 'RESTAURANTS';
type DeviceRow = Device & { health: Health };
type Extra = { healthCounts: Record<Health, number>; lockedCount: number };

interface RestaurantFleetRow {
  restaurantId: string;
  restaurantName: string;
  total: number;
  online: number;
  degraded: number;
  offline: number;
  neverSeen: number;
  revoked: number;
  needsAttention: number;
  deviceTypes: Record<string, number>;
}

const HEALTH_LABEL: Record<Health, string> = {
  online: 'Online', degraded: 'Degraded', offline: 'Offline', never_seen: 'Never seen', revoked: 'Revoked', pending: 'Pending'
};
const HEALTH_TONE: Record<Health, 'success' | 'warning' | 'error' | 'neutral'> = {
  online: 'success', degraded: 'warning', offline: 'error', never_seen: 'neutral', revoked: 'neutral', pending: 'neutral'
};

/** Short, stable order & label for the app chips on each restaurant's fleet card. */
const DEVICE_TYPE_CHIPS: Array<{ type: string; label: string }> = [
  { type: 'POS', label: 'POS' },
  { type: 'POS_ADMIN', label: 'Restaurant Admin' },
  { type: 'CAPTAIN', label: 'Captain' },
  { type: 'KDS', label: 'KDS' },
  { type: 'KIOSK', label: 'Kiosk' },
  { type: 'KIOSK_ADMIN', label: 'Kiosk Admin' }
];

/**
 * Fleet overview. Health is decided once, on the server (online / degraded / offline, with revoked,
 * pending and never-seen kept apart), and the counts, search, filters and paging all happen there too,
 * so a real outage is not buried in a thousand-row table (BUG-067/069).
 */
export function DevicesListPage() {
  // Grouped-by-restaurant cards is the default: a fleet of any real size turns a flat per-terminal
  // table into an endless scroll (the exact complaint this replaces) -- a restaurant with a problem
  // stands out as one card instead of being buried among dozens of individual rows.
  const [view, setView] = useState<View>('RESTAURANTS');
  const [toast, setToast] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [health, setHealth] = useState<Health | 'ALL'>('ALL');
  const [lockedOnly, setLockedOnly] = useState(false);
  const [typeFilter, setTypeFilter] = useState('ALL');
  const [restaurant, setRestaurant] = useState<{ id: string; name: string } | null>(null);
  const q = useDebounced(search);

  const deviceFilters = {
    q,
    type: typeFilter,
    restaurantId: restaurant?.id,
    health: health === 'ALL' ? undefined : health,
    locked: lockedOnly ? 'true' : undefined,
    needsAttention: view === 'ATTENTION' && health === 'ALL' && !lockedOnly ? 'true' : undefined,
    sort: view === 'ATTENTION' ? 'lastSeen' : undefined
  };
  const devices = usePagedList<DeviceRow, Extra>('/api/v1/devices', deviceFilters, 25, view !== 'RESTAURANTS');
  const restaurants = usePagedList<RestaurantFleetRow>('/api/v1/devices/by-restaurant', { q }, 25, view === 'RESTAURANTS');
  const active = view === 'RESTAURANTS' ? restaurants : devices;
  const reload = () => {
    devices.reload();
    restaurants.reload();
  };

  // A lock/unlock takes effect immediately server-side, but other dispatched commands (sync, cache
  // clear, restart...) only resolve once the terminal itself checks in - so health/lock state here
  // can change on its own. Refresh quietly so it does not look frozen between manual reloads.
  useEffect(() => {
    const timer = setInterval(reload, 15000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, q, typeFilter, restaurant?.id, health, lockedOnly]);

  const [confirmTarget, setConfirmTarget] = useState<Device | null>(null);
  const [actionPending, setActionPending] = useState(false);
  const [lockTarget, setLockTarget] = useState<Device | null>(null);
  const [lockReason, setLockReason] = useState('');
  const [lockPending, setLockPending] = useState(false);
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [exporting, setExporting] = useState(false);

  // Bulk fleet actions: selecting terminals across restaurants and dispatching one command
  // (e.g. "check for update now") to all of them, instead of opening each terminal's own
  // MDM page one at a time to do the same thing.
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkCommand, setBulkCommand] = useState<'REQUEST_SYNC' | 'APP_UPDATE' | 'REQUEST_HEALTH' | 'CLEAR_CACHE' | 'RESTART_APP'>('APP_UPDATE');
  const [bulkReason, setBulkReason] = useState('');
  const [bulkPending, setBulkPending] = useState(false);
  const toggleSelected = (id: string) =>
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const toggleSelectAllOnPage = () =>
    setSelectedIds((prev) => {
      const pageIds = devices.items.map((d) => d.id);
      const allSelected = pageIds.length > 0 && pageIds.every((id) => prev.has(id));
      if (allSelected) return new Set([...prev].filter((id) => !pageIds.includes(id)));
      return new Set([...prev, ...pageIds]);
    });
  async function handleBulkCommand() {
    if (selectedIds.size === 0 || !bulkReason.trim()) return;
    setBulkPending(true);
    const ids = [...selectedIds];
    let succeeded = 0;
    let failed = 0;
    for (const id of ids) {
      try {
        await api.post(`/api/v1/devices/${id}/commands`, { commandType: bulkCommand, payload: { reason: bulkReason.trim() } });
        succeeded += 1;
      } catch {
        failed += 1;
      }
    }
    setBulkPending(false);
    setSelectedIds(new Set());
    setBulkReason('');
    showToast(
      failed === 0
        ? `Command queued for ${succeeded} terminal${succeeded === 1 ? '' : 's'} (an offline one runs it the next time it checks in)`
        : `Queued for ${succeeded}, failed for ${failed}`
    );
    reload();
  }

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 3500);
  };

  // "By restaurant" (the default view) never fetches /api/v1/devices (it's disabled while that
  // view is active, to avoid loading the whole flat device list it doesn't display), so
  // devices.extra was always null there -- every summary tile above the restaurant cards showed
  // "-" even though the cards right below it were already showing real online/degraded/offline
  // counts per restaurant. Summed from the same rows already on screen instead of adding a
  // second always-on fetch.
  const counts: Record<Health, number> | undefined =
    view === 'RESTAURANTS'
      ? restaurants.items.reduce(
          (acc, r) => ({
            ...acc,
            online: acc.online + r.online,
            degraded: acc.degraded + r.degraded,
            offline: acc.offline + r.offline,
            never_seen: acc.never_seen + r.neverSeen,
            revoked: acc.revoked + r.revoked
          }),
          { online: 0, degraded: 0, offline: 0, never_seen: 0, revoked: 0, pending: 0 } as Record<Health, number>
        )
      : devices.extra?.healthCounts;
  const hasFilters = !!(search || health !== 'ALL' || lockedOnly || typeFilter !== 'ALL' || restaurant);
  const clearFilters = () => {
    setSearch('');
    setHealth('ALL');
    setLockedOnly(false);
    setTypeFilter('ALL');
    setRestaurant(null);
  };

  async function handleExecuteRevoke() {
    if (!confirmTarget) return;
    setActionPending(true);
    try {
      await api.patch(`/api/v1/devices/${confirmTarget.id}/revoke`);
      showToast(`Device (${confirmTarget.type}) revoked successfully`);
      setConfirmTarget(null);
      reload();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Revoke failed');
    } finally {
      setActionPending(false);
    }
  }

  async function handleToggleLock(device: Device) {
    if (device.isLocked) {
      try {
        await api.post(`/api/v1/devices/${device.id}/unlock`);
        // Takes effect immediately, server-side — the same guard every device request passes through
        // stops blocking it at once. It does not need to check in first; that line used to say
        // otherwise and contradicted the LOCKED badge disappearing from this very table a moment later.
        showToast(`${device.name ?? device.type} is unlocked. It can reach the cloud again immediately.`);
        reload();
      } catch (err) {
        showToast(err instanceof ApiError ? err.message : 'Unlock failed');
      }
    } else {
      setLockTarget(device);
      setLockReason('Operational review by Super Admin');
    }
  }

  async function handleExecuteLock() {
    if (!lockTarget) return;
    setLockPending(true);
    try {
      await api.post(`/api/v1/devices/${lockTarget.id}/lock`, { reason: lockReason });
      showToast(`${lockTarget.name ?? lockTarget.type} is locked. Every cloud request it makes is refused immediately, even if it's offline right now.`);
      setLockTarget(null);
      reload();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Lock failed');
    } finally {
      setLockPending(false);
    }
  }

  async function saveName() {
    if (!editing) return;
    try {
      await api.patch(`/api/v1/devices/${editing.id}`, { name: editing.name });
      showToast('Terminal renamed');
      setEditing(null);
      reload();
    } catch (err) {
      showToast(err instanceof ApiError ? (err.issues?.map((i) => i.message).join(' ') || err.message) : 'Rename failed');
    }
  }

  async function handleExportCsv() {
    setExporting(true);
    try {
      const { rows, truncated } = await fetchAllPages<DeviceRow>('/api/v1/devices', deviceFilters);
      exportRowsToCsv(`jamanvaar_devices_${new Date().toISOString().slice(0, 10)}.csv`, rows, [
        { header: 'Device ID', value: (d) => d.id },
        { header: 'Name', value: (d) => d.name ?? '' },
        { header: 'Type', value: (d) => d.type },
        { header: 'Restaurant', value: (d) => d.restaurant?.name || '' },
        { header: 'Branch', value: (d) => d.branch?.name || '' },
        { header: 'Health', value: (d) => d.health },
        { header: 'Locked', value: (d) => (d.isLocked ? 'YES' : 'NO') },
        { header: 'App version', value: (d) => d.appVersion || '' },
        { header: 'Last seen', value: (d) => (d.lastSeenAt ? new Date(d.lastSeenAt).toISOString() : 'Never') }
      ]);
      showToast(truncated ? `Exported the first ${rows.length} matching devices (limit reached)` : `Exported ${rows.length} devices`);
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Export failed');
    } finally {
      setExporting(false);
    }
  }

  const card = (label: string, value: number | undefined, colour: string, onClick?: () => void) => (
    <button
      type="button"
      onClick={onClick}
      disabled={!onClick}
      style={{ textAlign: 'left', background: 'var(--jv-surface-card)', border: `1px solid ${colour}33`, borderRadius: 12, padding: '14px 18px', cursor: onClick ? 'pointer' : 'default' }}
    >
      <span style={{ fontSize: 12, fontWeight: 700, color: colour, textTransform: 'uppercase' }}>{label}</span>
      <div style={{ fontSize: 24, fontWeight: 900, color: 'var(--jv-text)', marginTop: 4 }}>{value ?? '—'}</div>
    </button>
  );
  const focus = (h: Health) => () => {
    setView('ALL');
    setHealth(h);
    setLockedOnly(false);
  };

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          {/* security-audit: matches the sidebar's own "Devices" label -- was a different name
              ("Device Fleet / MDM Control Center") for the same destination. */}
          <h1 className="page-title">Devices</h1>
          <p className="page-subtitle">
            Terminal health, remote locking and fleet commands. Online means it checked in within the last 2 minutes; degraded within 15.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 10 }}>
          <RefreshButton loading={active.loading} onRefresh={reload} />
          <Button variant="ghost" onClick={handleExportCsv} disabled={exporting || view === 'RESTAURANTS' || devices.total === 0}>
            <Download className="w-4 h-4 mr-1" /> {exporting ? 'Exporting…' : 'Export CSV'}
          </Button>
        </div>
      </div>

      {toast && <div className="floating-toast">{toast}</div>}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12, marginBottom: 20 }}>
        {card('Online', counts?.online, '#16a34a', focus('online'))}
        {card('Degraded', counts?.degraded, '#d97706', focus('degraded'))}
        {card('Offline', counts?.offline, '#dc2626', focus('offline'))}
        {card('Never seen', counts?.never_seen, '#64748b', focus('never_seen'))}
        {card('Revoked', counts?.revoked, '#64748b', focus('revoked'))}
        {card('MDM locked', devices.extra?.lockedCount, '#c2410c', () => { setView('ALL'); setHealth('ALL'); setLockedOnly(true); })}
      </div>

      {active.error && (
        <div className="page-error" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
          <span>{active.error}</span>
          <Button variant="ghost" size="sm" onClick={reload}>Retry</Button>
        </div>
      )}

      <div className="toolbar" style={{ marginTop: 8 }}>
        <FilterTabs<View>
          value={view}
          onChange={(v) => {
            setView(v);
            if (v === 'ATTENTION') { setHealth('ALL'); setLockedOnly(false); }
            if (v === 'RESTAURANTS') setRestaurant(null);
          }}
          options={[
            { id: 'RESTAURANTS', label: 'By restaurant' },
            { id: 'ATTENTION', label: 'Needs attention' },
            { id: 'ALL', label: 'All devices' }
          ]}
        />
        <SearchBar value={search} onChange={setSearch} placeholder={view === 'RESTAURANTS' ? 'Search restaurants…' : 'Search terminal, ID, restaurant or branch…'} width="340px" />
        {view !== 'RESTAURANTS' && (
          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            aria-label="Hardware type"
            style={{ height: 38, padding: '0 12px', borderRadius: 8, border: '1px solid var(--jv-border-hover)', fontSize: 13, background: 'var(--jv-surface-card)' }}
          >
            <option value="ALL">All hardware types</option>
            <option value="POS">Billing POS</option>
            <option value="POS_ADMIN">Restaurant Admin</option>
            <option value="CAPTAIN">Captain Device</option>
            <option value="KDS">Kitchen Display</option>
            <option value="KIOSK">Self-Service Kiosk</option>
            <option value="KIOSK_ADMIN">Kiosk Admin</option>
          </select>
        )}
        {(restaurant || health !== 'ALL' || lockedOnly) && view !== 'RESTAURANTS' && (
          <span style={{ fontSize: 13 }}>
            {restaurant && <>Restaurant: <strong>{restaurant.name}</strong> </>}
            {health !== 'ALL' && <>· {HEALTH_LABEL[health]} </>}
            {lockedOnly && <>· Locked </>}
          </span>
        )}
        {hasFilters && <button type="button" className="btn btn-ghost btn-sm" onClick={clearFilters}>Clear filters</button>}
        <div className="spacer" />
        <span className="muted" style={{ fontSize: 13 }}>{active.total} {view === 'RESTAURANTS' ? 'restaurant' : 'device'}{active.total === 1 ? '' : 's'}</span>
      </div>

      {view !== 'RESTAURANTS' && selectedIds.size > 0 && (
        <div className="banner" role="note" style={{ marginTop: 12, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
          <strong>{selectedIds.size} terminal{selectedIds.size === 1 ? '' : 's'} selected</strong>
          <select
            value={bulkCommand}
            onChange={(e) => setBulkCommand(e.target.value as typeof bulkCommand)}
            aria-label="Bulk command"
            style={{ height: 34, padding: '0 10px', borderRadius: 6, border: '1px solid var(--jv-border-hover)', fontSize: 13 }}
          >
            <option value="APP_UPDATE">Check for app update</option>
            <option value="REQUEST_SYNC">Request full sync</option>
            <option value="REQUEST_HEALTH">Request diagnostic health check</option>
            <option value="CLEAR_CACHE">Clear application cache</option>
            <option value="RESTART_APP">Request application restart</option>
          </select>
          <input
            value={bulkReason}
            onChange={(e) => setBulkReason(e.target.value)}
            placeholder="Reason (required)"
            style={{ height: 34, padding: '0 10px', borderRadius: 6, border: '1px solid var(--jv-border-hover)', fontSize: 13, minWidth: 220 }}
          />
          <Button
            variant="accent"
            size="sm"
            disabled={bulkPending || !bulkReason.trim()}
            title={bulkReason.trim() ? undefined : 'A reason is required'}
            onClick={handleBulkCommand}
          >
            {bulkPending ? 'Dispatching…' : `Send to ${selectedIds.size}`}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setSelectedIds(new Set())}>Clear selection</Button>
        </div>
      )}

      <Card style={{ marginTop: 16 }}>
        {active.loading && active.items.length === 0 ? (
          <SkeletonTable rows={5} cols={6} />
        ) : active.items.length === 0 ? (
          <EmptyState
            icon={<Laptop2 className="w-8 h-8 text-slate-400" />}
            title={view === 'ATTENTION' && !hasFilters ? 'Nothing needs attention' : 'No devices found'}
            description={
              view === 'ATTENTION' && !hasFilters
                ? 'Every active terminal has checked in recently and none is reporting a sync problem.'
                : hasFilters ? 'No devices match your current filters.' : 'No devices have been registered on the platform yet.'
            }
            action={hasFilters ? <Button variant="ghost" onClick={clearFilters}>Clear filters</Button> : undefined}
          />
        ) : view === 'RESTAURANTS' ? (
          <div className="restaurant-fleet-grid">
            {restaurants.items.map((r) => (
              <Card key={r.restaurantId} className="restaurant-fleet-card">
                <div className="restaurant-fleet-card-header">
                  <Link to={`/restaurants/${r.restaurantId}`} className="restaurant-fleet-card-title">{r.restaurantName}</Link>
                  {r.needsAttention > 0 && <Badge tone="warning">{r.needsAttention} need attention</Badge>}
                </div>

                <div className="restaurant-fleet-apps-row">
                  {DEVICE_TYPE_CHIPS.filter((c) => r.deviceTypes[c.type] > 0).map((c) => (
                    <span key={c.type} className="restaurant-fleet-app-chip">{c.label} ×{r.deviceTypes[c.type]}</span>
                  ))}
                  {DEVICE_TYPE_CHIPS.every((c) => !r.deviceTypes[c.type]) && (
                    <span className="muted" style={{ fontSize: 12 }}>No active terminals (all revoked)</span>
                  )}
                </div>

                <div className="restaurant-fleet-health-row">
                  <span><span className="restaurant-fleet-health-dot" style={{ background: '#16a34a' }} />{r.online} online</span>
                  <span><span className="restaurant-fleet-health-dot" style={{ background: '#d97706' }} />{r.degraded} degraded</span>
                  <span><span className="restaurant-fleet-health-dot" style={{ background: '#dc2626' }} />{r.offline} offline</span>
                  {r.neverSeen > 0 && <span><span className="restaurant-fleet-health-dot" style={{ background: '#64748b' }} />{r.neverSeen} never seen</span>}
                </div>

                <Button
                  variant="ghost"
                  size="sm"
                  style={{ justifyContent: 'center' }}
                  onClick={() => { setRestaurant({ id: r.restaurantId, name: r.restaurantName }); setView('ALL'); }}
                >
                  View {r.total} terminal{r.total === 1 ? '' : 's'} <ArrowRight className="w-3.5 h-3.5 ml-1" />
                </Button>
              </Card>
            ))}
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className="data-table" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ borderBottom: '2px solid var(--jv-border-subtle)', textAlign: 'left', color: 'var(--jv-text-muted)' }}>
                  <th style={{ padding: '12px 14px', width: 36 }}>
                    <input
                      type="checkbox"
                      aria-label="Select all terminals on this page"
                      checked={devices.items.length > 0 && devices.items.every((d) => selectedIds.has(d.id))}
                      onChange={toggleSelectAllOnPage}
                    />
                  </th>
                  <th style={{ padding: '12px 14px' }}>Terminal</th>
                  <th style={{ padding: '12px 14px' }}>Type</th>
                  <th style={{ padding: '12px 14px' }}>Restaurant &amp; branch</th>
                  <th style={{ padding: '12px 14px' }}>Health</th>
                  <th style={{ padding: '12px 14px' }} title="MDM lock blocks every cloud call this terminal makes (sync, orders, heartbeat) the instant it's set — even if the terminal is offline right now, it takes effect the moment it next connects.">Lock</th>
                  <th style={{ padding: '12px 14px' }}>Last seen</th>
                  <th style={{ padding: '12px 14px' }}>Version</th>
                  <th className="col-actions" style={{ padding: '12px 14px', textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {devices.items.map((d) => (
                  <tr key={d.id} style={{ borderBottom: '1px solid var(--jv-border-subtle)' }}>
                    <td style={{ padding: '14px' }}>
                      <input type="checkbox" aria-label={`Select ${d.name || 'terminal'}`} checked={selectedIds.has(d.id)} onChange={() => toggleSelected(d.id)} />
                    </td>
                    <td style={{ padding: '14px' }}>
                      {editing?.id === d.id ? (
                        <span style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
                          <input
                            autoFocus
                            aria-label="Terminal name"
                            value={editing.name}
                            maxLength={80}
                            onChange={(e) => setEditing({ id: d.id, name: e.target.value })}
                            onKeyDown={(e) => { if (e.key === 'Enter') void saveName(); if (e.key === 'Escape') setEditing(null); }}
                            style={{ height: 30, width: 150, padding: '0 8px', borderRadius: 6, border: '1px solid var(--jv-border-hover)' }}
                          />
                          <Button variant="ghost" size="sm" aria-label="Save name" onClick={saveName}><Check className="w-3.5 h-3.5 text-green-600" /></Button>
                          <Button variant="ghost" size="sm" aria-label="Cancel" onClick={() => setEditing(null)}><X className="w-3.5 h-3.5" /></Button>
                        </span>
                      ) : (
                        <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                          <Link to={`/devices/${d.id}`} style={{ fontWeight: 800, color: 'var(--jv-text)', textDecoration: 'none' }}>
                            {d.name || 'Unnamed terminal'}
                          </Link>
                          <button type="button" aria-label="Rename terminal" title="Rename" onClick={() => setEditing({ id: d.id, name: d.name ?? '' })} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--jv-text-light)' }}>
                            <Pencil className="w-3 h-3" />
                          </button>
                        </span>
                      )}
                      <div style={{ color: 'var(--jv-text-light)', fontSize: 11, marginTop: 2 }}><code>{d.id.slice(0, 13)}…</code></div>
                    </td>
                    <td style={{ padding: '14px' }}>
                      <Badge tone={d.type === 'POS_ADMIN' || d.type === 'KIOSK_ADMIN' ? 'accent' : 'neutral'}>
                        {d.type === 'POS_ADMIN' ? 'RESTAURANT ADMIN' : d.type === 'KIOSK_ADMIN' ? 'KIOSK ADMIN' : d.type}
                      </Badge>
                    </td>
                    <td style={{ padding: '14px' }}>
                      <div style={{ fontWeight: 700, color: 'var(--jv-text)' }}>{d.restaurant?.name || 'Unknown'}</div>
                      <div style={{ color: 'var(--jv-text-muted)', fontSize: 12 }}>{d.branch?.name ?? 'No branch assigned'}</div>
                    </td>
                    <td style={{ padding: '14px' }}>
                      <Badge tone={HEALTH_TONE[d.health]}>
                        {d.health === 'online' ? <Wifi className="w-3 h-3 inline mr-1" /> : d.health === 'offline' || d.health === 'degraded' ? <WifiOff className="w-3 h-3 inline mr-1" /> : null}
                        {HEALTH_LABEL[d.health]}
                      </Badge>
                      {d.syncError && <div style={{ color: 'var(--jv-error-text)', fontSize: 11, marginTop: 2 }} title={d.syncError}>Sync problem</div>}
                    </td>
                    <td style={{ padding: '14px' }}>
                      {d.isLocked ? <Badge tone="warning"><Lock className="w-3 h-3 inline mr-1" /> LOCKED</Badge> : <span className="muted">—</span>}
                    </td>
                    <td style={{ padding: '14px', color: 'var(--jv-text-muted)' }} title={d.lastSeenAt ?? undefined}>
                      {relativeTime(d.lastSeenAt)}
                      {d.lastSeenAt && <div style={{ fontSize: 11, color: 'var(--jv-text-light)' }}>{absoluteTime(d.lastSeenAt)}</div>}
                    </td>
                    <td style={{ padding: '14px', color: 'var(--jv-text-muted)' }}>{d.appVersion ?? '—'}</td>
                    <td className="col-actions" style={{ padding: '14px', textAlign: 'right' }}>
                      <div style={{ display: 'inline-flex', gap: 6 }}>
                        <Link to={`/devices/${d.id}`}>
                          <Button variant="ghost" size="sm"><Eye className="w-3.5 h-3.5 mr-1" /> MDM</Button>
                        </Link>
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={d.isLocked ? 'Unlock terminal' : 'Lock terminal'}
                          title={d.isLocked ? 'Unlock: this terminal can reach the cloud again on its next request.' : 'Lock: immediately blocks this terminal from syncing, taking orders or checking in, until unlocked here.'}
                          onClick={() => handleToggleLock(d)}
                        >
                          {d.isLocked ? <Unlock className="w-3.5 h-3.5 text-green-600" /> : <Lock className="w-3.5 h-3.5 text-amber-600" />}
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {active.total > 0 && (
        <Pager page={active.page} pageSize={active.pageSize} total={active.total} totalPages={active.totalPages} loading={active.loading} onPage={active.setPage} />
      )}

      {confirmTarget && (
        <ConfirmModal
          isOpen={!!confirmTarget}
          title="Revoke Device Hardware Credential"
          message={`Are you sure you want to permanently revoke ${confirmTarget.type} device (${confirmTarget.id})? It will immediately lose cloud access.`}
          confirmLabel={actionPending ? 'Revoking…' : 'Revoke Device'}
          onConfirm={handleExecuteRevoke}
          onClose={() => setConfirmTarget(null)}
          tone="danger"
        />
      )}

      {lockTarget && (
        <ConfirmModal
          isOpen={!!lockTarget}
          title={`Lock ${lockTarget.name ?? lockTarget.type} terminal`}
          message="The terminal stops working immediately, even if it has not fetched the command, and shows a lock screen until it is unlocked here."
          confirmLabel={lockPending ? 'Locking…' : 'Confirm Lock'}
          onConfirm={handleExecuteLock}
          onClose={() => setLockTarget(null)}
          tone="primary"
        />
      )}
    </div>
  );
}
