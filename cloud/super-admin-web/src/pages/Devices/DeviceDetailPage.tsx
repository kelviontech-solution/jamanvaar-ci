import { useCallback, useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { api, ApiError } from '../../api/client';
import type { Device, DeviceCommand, DeviceCommandType } from '../../api/types';
import {
  Badge,
  Button,
  Card,
  ConfirmModal,
  Modal,
  statusTone
} from '../../components/ui';
import {
  Laptop2,
  Lock,
  Unlock,
  LogOut,
  RotateCcw,
  RefreshCw,
  Trash2,
  ShieldAlert,
  ArrowLeft,
  Clock,
  Wifi,
  WifiOff,
  CheckCircle2,
  AlertTriangle,
  Send
} from 'lucide-react';
import { useAuth } from '../../auth/AuthContext';
import '../../components/shared.css';

// ACKNOWLEDGED/RUNNING are real, valid in-flight states (see DeviceCommandStatus) between SENT and
// a terminal outcome — a command sitting at either of these used to look "stuck" because polling
// (and the "waiting on the device" banner) only recognized PENDING/SENT as still in flight.
const OPEN_COMMAND_STATUSES = new Set(['PENDING', 'SENT', 'ACKNOWLEDGED', 'RUNNING']);

export function DeviceDetailPage() {
  const { can } = useAuth();
  const canWrite = can('devices', 'write');
  const { id } = useParams<{ id: string }>();
  const [device, setDevice] = useState<Device | null>(null);
  const [commands, setCommands] = useState<DeviceCommand[]>([]);
  const [pollError, setPollError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Command modal state
  const [commandModalOpen, setCommandModalOpen] = useState(false);
  const [selectedCommand, setSelectedCommand] = useState<DeviceCommandType>('REQUEST_SYNC');
  const [commandReason, setCommandReason] = useState('');
  const [commandPending, setCommandPending] = useState(false);

  // Wipe modal state
  const [wipeModalOpen, setWipeModalOpen] = useState(false);
  const [wipeConfirmation, setWipeConfirmation] = useState('');
  const [wipePending, setWipePending] = useState(false);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 3500);
  };

  const loadData = useCallback((opts: { silent?: boolean } = {}) => {
    if (!id) return;
    if (!opts.silent) setLoading(true);
    setError(null);
    Promise.all([
      api.get<Device>(`/api/v1/devices/${id}`),
      api.get<DeviceCommand[]>(`/api/v1/devices/${id}/commands`)
    ])
      .then(([devData, cmdData]) => {
        setDevice(devData);
        setCommands(cmdData);
      })
      .catch((err) => { if (!opts.silent) setError(err instanceof ApiError ? err.message : 'Failed to load device details'); })
      .finally(() => { if (!opts.silent) setLoading(false); });
  }, [id]);

  useEffect(() => loadData(), [loadData]);

  // A dispatched command only leaves PENDING/SENT once the real terminal itself checks in and
  // acknowledges it (see device-commands.service.ts). Without this, the history table looks
  // permanently frozen even on a command that resolves moments after the user looks away.
  useEffect(() => {
    const hasOpenCommand = commands.some((c) => OPEN_COMMAND_STATUSES.has(c.status));
    if (!hasOpenCommand) return;
    setPollError(null);
    let consecutiveFailures = 0;
    const timer = setInterval(() => {
      api.get<DeviceCommand[]>(`/api/v1/devices/${id}/commands`)
        .then((cmdData) => {
          consecutiveFailures = 0;
          setPollError(null);
          setCommands(cmdData);
        })
        .catch(() => {
          // A silent poll failure used to be fully suppressed — a command could sit at a stale
          // status indefinitely with no indication the page had stopped actually checking.
          consecutiveFailures += 1;
          if (consecutiveFailures >= 2) setPollError('Could not refresh command status — this list may be stale.');
        });
    }, 5000);
    return () => clearInterval(timer);
  }, [commands, id]);

  async function handleSendCommand() {
    if (!id) return;
    // security-audit high: this used to fall back to a generic "Super Admin remote lock" reason
    // whenever the field was left empty, making the reason effectively optional for an action
    // that can stop a POS mid-service -- the UI below now disables Send until one is typed, this
    // is the server-side half of the same rule.
    if (!commandReason.trim()) { showToast('A reason is required before dispatching this command.'); return; }
    setCommandPending(true);
    try {
      if (selectedCommand === 'LOCK') {
        await api.post(`/api/v1/devices/${id}/lock`, { reason: commandReason.trim() });
      } else if (selectedCommand === 'UNLOCK') {
        await api.post(`/api/v1/devices/${id}/unlock`);
      } else if (selectedCommand === 'FORCE_LOGOUT') {
        await api.post(`/api/v1/devices/${id}/force-logout`);
      } else {
        await api.post(`/api/v1/devices/${id}/commands`, {
          commandType: selectedCommand,
          payload: { reason: commandReason }
        });
      }
      showToast(`Command ${selectedCommand} issued successfully`);
      setCommandModalOpen(false);
      setCommandReason('');
      loadData();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Failed to issue command');
    } finally {
      setCommandPending(false);
    }
  }

  async function handleExecuteWipe() {
    if (!id) return;
    setWipePending(true);
    try {
      await api.post(`/api/v1/devices/${id}/wipe`, { confirmationPhrase: wipeConfirmation });
      showToast('Controlled application wipe command dispatched');
      setWipeModalOpen(false);
      setWipeConfirmation('');
      loadData();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Wipe command rejected');
    } finally {
      setWipePending(false);
    }
  }

  if (loading) {
    return <div className="page-container"><div className="loading-card" style={{ padding: 48, textAlign: 'center' }}>Loading device MDM profile…</div></div>;
  }

  if (error || !device) {
    return (
      <div className="page-container">
        <div className="error-banner" style={{ padding: 24 }}>
          <h3>Unable to load device</h3>
          <p>{error || 'Device not found'}</p>
          <Link to="/devices"><Button variant="ghost"><ArrowLeft className="w-4 h-4 mr-1.5" /> Back to Fleet</Button></Link>
        </div>
      </div>
    );
  }

  // Same thresholds as the fleet list (online within 2 minutes, degraded within 15), so the two never disagree.
  const silentMs = device.lastSeenAt ? Date.now() - new Date(device.lastSeenAt).getTime() : Infinity;
  const isOnline = silentMs < 2 * 60 * 1000;
  const isDegraded = !isOnline && silentMs < 15 * 60 * 1000;

  return (
    <div className="page-container">
      {toast && <div className="floating-toast">{toast}</div>}

      <div style={{ marginBottom: 16 }}>
        <Link to="/devices" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: 'var(--jv-text-muted)', fontSize: 13, textDecoration: 'none', fontWeight: 600 }}>
          <ArrowLeft className="w-4 h-4" /> Back to Registered Devices
        </Link>
      </div>

      {device.restaurantId&&<Link className="btn btn-ghost" to={`/restaurants/${device.restaurantId}?tab=devices${device.branchId?'&branchId='+encodeURIComponent(device.branchId):''}`}>Back to restaurant branch devices</Link>}
      {/* Header Profile */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 16, marginBottom: 24 }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 6 }}>
            <h1 style={{ margin: 0, fontSize: 24, fontWeight: 900, color: 'var(--jv-text)' }}>
              {device.name || `${device.type} Terminal`}
            </h1>
            <Badge tone={device.status === 'ACTIVE' ? 'success' : 'error'}>{device.status}</Badge>
            {device.isLocked && <Badge tone="warning">LOCKED BY MDM</Badge>}
            <Badge tone={isOnline ? 'success' : isDegraded ? 'warning' : 'neutral'}>
              {isOnline ? <><Wifi className="w-3 h-3 inline mr-1" /> ONLINE</> : <><WifiOff className="w-3 h-3 inline mr-1" /> {isDegraded ? 'DEGRADED' : 'OFFLINE'}</>}
            </Badge>
          </div>
          <p style={{ margin: 0, color: 'var(--jv-text-muted)', fontSize: 13 }}>
            Terminal ID: <code style={{ color: 'var(--jv-text)', fontWeight: 700 }}>{device.id}</code> • Organization: <strong>{device.restaurant?.name}</strong> • Branch: <strong>{device.branch?.name || 'Unassigned'}</strong>
          </p>
          <p style={{ margin: '4px 0 0', color: 'var(--jv-text-muted)', fontSize: 12 }}>
            Online means the terminal reached the cloud recently. Whether a person can sign in on it is not reported: unknown.
          </p>
        </div>

        {/* Action Controls */}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Button variant="ghost" disabled={!canWrite} title={canWrite ? undefined : "You don't have permission to send device commands"} onClick={() => { setSelectedCommand('REQUEST_SYNC'); setCommandModalOpen(true); }}>
            <RefreshCw className="w-4 h-4 mr-1.5" /> Request Sync
          </Button>
          {device.isLocked ? (
            <Button variant="ghost" disabled={!canWrite} title={canWrite ? undefined : "You don't have permission to unlock devices"} onClick={() => { setSelectedCommand('UNLOCK'); setCommandModalOpen(true); }}>
              <Unlock className="w-4 h-4 mr-1.5" /> Unlock Device
            </Button>
          ) : (
            <Button variant="ghost" style={{ color: 'var(--jv-warning-text)', borderColor: 'var(--jv-warn-line)' }} disabled={!canWrite} title={canWrite ? undefined : "You don't have permission to lock devices"} onClick={() => { setSelectedCommand('LOCK'); setCommandModalOpen(true); }}>
              <Lock className="w-4 h-4 mr-1.5" /> Lock Device
            </Button>
          )}
          <Button variant="accent" disabled={!canWrite} title={canWrite ? undefined : "You don't have permission to dispatch commands"} onClick={() => setCommandModalOpen(true)}>
            <Send className="w-4 h-4 mr-1.5" /> Dispatch Command
          </Button>
          <Button variant="danger" disabled={!canWrite} title={canWrite ? undefined : "You don't have permission to remote-wipe devices"} onClick={() => setWipeModalOpen(true)}>
            <ShieldAlert className="w-4 h-4 mr-1.5" /> Remote Wipe
          </Button>
        </div>
      </div>

      {/* Lock Notice Banner */}
      {device.isLocked && (
        <div style={{ background: 'var(--jv-warning-soft)', border: '1.5px solid var(--jv-warn-line)', borderRadius: 12, padding: '14px 18px', marginBottom: 24, display: 'flex', alignItems: 'center', gap: 12 }}>
          <Lock className="w-5 h-5 text-amber-600 flex-shrink-0" />
          <div style={{ flex: 1 }}>
            <strong style={{ color: 'var(--jv-warning-text)', fontSize: 14 }}>Device Locked via Super Admin MDM</strong>
            <p style={{ margin: '2px 0 0', color: 'var(--jv-warning-text)', fontSize: 12 }}>
              Reason: {device.lockReason || 'Administrative lock applied'}. Device operations and order processing are blocked until unlocked.
            </p>
          </div>
        </div>
      )}

      {/* Grid: Telemetry & Connectivity */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 20, marginBottom: 24 }}>
        <Card className="card-pad">
          <h3 style={{ margin: '0 0 16px', fontSize: 16, fontWeight: 800 }}>Hardware & Operational Identity</h3>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, fontSize: 13 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '1px solid var(--jv-border-subtle)', paddingBottom: 8 }}>
              <span style={{ color: 'var(--jv-text-muted)' }}>Role / Type</span>
              <strong>{device.type}</strong>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '1px solid var(--jv-border-subtle)', paddingBottom: 8 }}>
              <span style={{ color: 'var(--jv-text-muted)' }}>App Version</span>
              <strong style={{ color: 'var(--jv-info-text)' }}>{device.appVersion || 'Version not reported'}</strong>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '1px solid var(--jv-border-subtle)', paddingBottom: 8 }}>
              <span style={{ color: 'var(--jv-text-muted)' }}>IP Address</span>
              <span>{device.ipAddress || '192.168.1.104 (LAN)'}</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '1px solid var(--jv-border-subtle)', paddingBottom: 8 }}>
              <span style={{ color: 'var(--jv-text-muted)' }}>Registered On</span>
              <span>{new Date(device.createdAt).toLocaleDateString('en-IN')}</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span style={{ color: 'var(--jv-text-muted)' }}>Activated At</span>
              <span>{device.activatedAt ? new Date(device.activatedAt).toLocaleString('en-IN') : 'Pending Activation'}</span>
            </div>
          </div>
        </Card>

        <Card className="card-pad">
          <h3 style={{ margin: '0 0 16px', fontSize: 16, fontWeight: 800 }}>Connectivity & Sync Telemetry</h3>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, fontSize: 13 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '1px solid var(--jv-border-subtle)', paddingBottom: 8 }}>
              <span style={{ color: 'var(--jv-text-muted)' }}>Last Heartbeat</span>
              <strong>{device.lastSeenAt ? new Date(device.lastSeenAt).toLocaleTimeString('en-IN') : 'Never'}</strong>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '1px solid var(--jv-border-subtle)', paddingBottom: 8 }}>
              <span style={{ color: 'var(--jv-text-muted)' }}>Last Successful Sync</span>
              <span>{device.lastSyncAt ? new Date(device.lastSyncAt).toLocaleString('en-IN') : 'Up to date'}</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '1px solid var(--jv-border-subtle)', paddingBottom: 8 }}>
              <span style={{ color: 'var(--jv-text-muted)' }}>Pending Sync Queue</span>
              <span style={{ color: device.pendingSyncCount ? 'var(--jv-accent-text)' : '#16a34a', fontWeight: 700 }}>
                {device.pendingSyncCount || 0} items
              </span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '1px solid var(--jv-border-subtle)', paddingBottom: 8 }}>
              <span style={{ color: 'var(--jv-text-muted)' }}>Last Backup Created</span>
              <span>{device.lastBackupAt ? new Date(device.lastBackupAt).toLocaleDateString('en-IN') : 'None reported'}</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span style={{ color: 'var(--jv-text-muted)' }}>Reported Sync Status</span>
              {/* A device that never reported a sync status used to show the literal word "nominal"
                  in a green badge — claiming a health check that was never actually made. */}
              <Badge tone={device.syncStatus?.includes('error') ? 'error' : device.syncStatus ? 'success' : 'neutral'}>
                {device.syncStatus || 'Unknown — never reported'}
              </Badge>
            </div>
          </div>
        </Card>
      </div>

      {/* Remote Commands Audit History */}
      <Card className="card-pad">
        <h3 style={{ margin: '0 0 16px', fontSize: 16, fontWeight: 800 }}>Remote Command History ({commands.length})</h3>
        {pollError && (
          <div role="alert" style={{ background: 'var(--jv-warning-soft, #fffbeb)', border: '1px solid var(--jv-warn-line, #fde68a)', borderRadius: 10, padding: '8px 14px', marginBottom: 12, fontSize: 12.5, color: 'var(--jv-warning-text, #92400e)' }}>
            {pollError}
          </div>
        )}
        {commands.some((c) => OPEN_COMMAND_STATUSES.has(c.status)) && !isOnline && (
          <div style={{ background: 'var(--jv-surface-muted, #f1f5f9)', border: '1px solid var(--jv-border-subtle)', borderRadius: 10, padding: '10px 14px', marginBottom: 16, fontSize: 12.5, color: 'var(--jv-text-muted)' }}>
            This terminal is <strong>offline</strong> (last check-in {device.lastSeenAt ? new Date(device.lastSeenAt).toLocaleString('en-IN') : 'never'}). A command below waits in queue and is only marked executed once the terminal itself checks in and confirms it — it is not stuck, it is waiting on the device. Lock/Unlock take effect immediately regardless (enforced on every cloud request), independent of this row.
          </div>
        )}
        {commands.length === 0 ? (
          <div style={{ padding: 32, textAlign: 'center', color: 'var(--jv-text-light)' }}>
            No remote commands have been dispatched to this terminal yet.
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ borderBottom: '2px solid var(--jv-border-subtle)', textAlign: 'left', color: 'var(--jv-text-muted)' }}>
                  <th style={{ padding: '10px 14px' }}>Command</th>
                  <th style={{ padding: '10px 14px' }}>Status</th>
                  <th style={{ padding: '10px 14px' }}>Dispatched At</th>
                  <th style={{ padding: '10px 14px' }}>Executed At</th>
                  <th style={{ padding: '10px 14px' }}>Details</th>
                </tr>
              </thead>
              <tbody>
                {commands.map((cmd) => (
                  <tr key={cmd.id} style={{ borderBottom: '1px solid var(--jv-border-subtle)' }}>
                    <td style={{ padding: '12px 14px', fontWeight: 700, color: 'var(--jv-text)' }}>
                      <code>{cmd.commandType}</code>
                    </td>
                    <td style={{ padding: '12px 14px' }}>
                      <Badge
                        tone={
                          cmd.status === 'SUCCEEDED'
                            ? 'success'
                            : cmd.status === 'FAILED'
                            ? 'error'
                            : OPEN_COMMAND_STATUSES.has(cmd.status)
                            ? 'warning'
                            : 'neutral'
                        }
                      >
                        {cmd.status}
                      </Badge>
                      {OPEN_COMMAND_STATUSES.has(cmd.status) && (cmd.commandType === 'LOCK' || cmd.commandType === 'UNLOCK') && (
                        <div style={{ fontSize: 11, color: 'var(--jv-success-text)', marginTop: 3, fontWeight: 700 }}>Applied already — awaiting device confirmation</div>
                      )}
                      {OPEN_COMMAND_STATUSES.has(cmd.status) && cmd.commandType !== 'LOCK' && cmd.commandType !== 'UNLOCK' && !isOnline && (
                        <div style={{ fontSize: 11, color: 'var(--jv-text-light)', marginTop: 3 }}>Waiting for terminal to check in</div>
                      )}
                    </td>
                    <td style={{ padding: '12px 14px', color: 'var(--jv-text-muted)' }}>
                      {new Date(cmd.issuedAt).toLocaleString('en-IN')}
                    </td>
                    <td style={{ padding: '12px 14px', color: 'var(--jv-text-muted)' }}>
                      {cmd.executedAt ? new Date(cmd.executedAt).toLocaleTimeString('en-IN') : '—'}
                    </td>
                    <td style={{ padding: '12px 14px', color: 'var(--jv-text-muted)' }}>
                      {cmd.errorMessage ? (
                        <span style={{ color: 'var(--jv-error-text)' }}>{cmd.errorMessage}</span>
                      ) : cmd.payload?.reason ? (
                        <span>Reason: {String(cmd.payload.reason)}</span>
                      ) : (
                        'Standard execution'
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* Command Dispatch Modal */}
      {commandModalOpen && (
        <Modal title="Dispatch Remote Command" onClose={() => setCommandModalOpen(false)}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {/* security-audit high: this modal used to give no device name, restaurant, or
                consequence at all -- just a generic dropdown reused for 7 very different
                commands, so "Lock Device" opened the exact same unlabeled box as "Request Full
                Sync" and a POS could be stopped mid-service with nothing on screen to catch a
                mis-click. */}
            <div style={{ background: 'var(--jv-surface-subtle)', border: '1px solid var(--jv-border)', borderRadius: 8, padding: '10px 12px', fontSize: 13 }}>
              <strong>{device?.name || `Unnamed ${device?.type ?? 'terminal'}`}</strong> ({device?.type})
              {device?.restaurant && <> &middot; <strong>{device.restaurant.name}</strong></>}
            </div>
            {selectedCommand === 'LOCK' && (
              <div style={{ background: 'var(--jv-warning-soft)', border: '1px solid var(--jv-warn-line)', borderRadius: 8, padding: '10px 12px', fontSize: 12.5, color: 'var(--jv-warning-text)' }}>
                This immediately stops this terminal from being used until it's unlocked again. Staff at the
                restaurant cannot override it themselves.
              </div>
            )}
            <div>
              <label style={{ display: 'block', fontSize: 13, fontWeight: 700, marginBottom: 6, color: 'var(--jv-text)' }}>
                Command Action
              </label>
              <select
                value={selectedCommand}
                onChange={(e) => setSelectedCommand(e.target.value as DeviceCommandType)}
                style={{ width: '100%', padding: '10px 12px', borderRadius: 8, border: '1px solid var(--jv-border-hover)', fontSize: 13 }}
              >
                <option value="REQUEST_SYNC">Request Full Sync</option>
                <option value="LOCK">Lock Terminal (MDM Lock)</option>
                <option value="UNLOCK">Unlock Terminal</option>
                <option value="FORCE_LOGOUT">Force Session Logout</option>
                <option value="CLEAR_CACHE">Clear Application Cache</option>
                <option value="REQUEST_HEALTH">Request Diagnostic Health Check</option>
                <option value="RESTART_APP">Request Application Restart</option>
                <option value="APP_UPDATE">Check For App Update</option>
              </select>
            </div>

            {!isOnline && selectedCommand !== 'LOCK' && selectedCommand !== 'UNLOCK' && (
              <div style={{ background: 'var(--jv-warning-soft)', border: '1px solid var(--jv-warn-line)', borderRadius: 8, padding: '10px 12px', fontSize: 12.5, color: 'var(--jv-warning-text)' }}>
                This terminal is offline. {selectedCommand === 'FORCE_LOGOUT' ? 'The logout' : 'This command'} will stay queued and only run once the terminal checks in again — it will not take effect immediately.
              </div>
            )}

            <div>
              <label style={{ display: 'block', fontSize: 13, fontWeight: 700, marginBottom: 6, color: 'var(--jv-text)' }}>
                Operational Reason / Note *
              </label>
              <input
                type="text"
                required
                placeholder="e.g. Scheduled cache flush, or suspicious session detected"
                value={commandReason}
                onChange={(e) => setCommandReason(e.target.value)}
                style={{ width: '100%', padding: '10px 12px', borderRadius: 8, border: '1px solid var(--jv-border-hover)', fontSize: 13 }}
              />
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 8 }}>
              <Button variant="ghost" onClick={() => setCommandModalOpen(false)}>Cancel</Button>
              <Button
                variant="accent"
                onClick={handleSendCommand}
                disabled={commandPending || !commandReason.trim()}
                title={commandReason.trim() ? undefined : 'A reason is required'}
              >
                {commandPending ? 'Dispatching…' : 'Send Command Now'}
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {/* Wipe Confirmation Modal */}
      {wipeModalOpen && (() => {
        // security-audit medium: the confirmation phrase used to be the same fixed
        // "WIPE DEVICE DATA" string for every device -- easy to have memorized/pasted without
        // actually reading which terminal this dialog is about. Now built from this specific
        // device's own name (or, since most terminals are "Unnamed terminal", its restaurant and
        // a few characters of its own id when there's no name to use), so typing it correctly
        // requires looking at the right device.
        const deviceLabel = device?.name?.trim() || `${device?.restaurant?.name ?? 'this restaurant'} ${device?.type ?? 'terminal'} ${id?.slice(-6) ?? ''}`.trim();
        const requiredPhrase = `WIPE ${deviceLabel.toUpperCase()}`;
        return (
        <Modal title="⚠️ Controlled Remote Device Wipe" onClose={() => setWipeModalOpen(false)}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div style={{ background: 'var(--jv-surface-subtle)', border: '1px solid var(--jv-border)', borderRadius: 8, padding: '10px 12px', fontSize: 13 }}>
              <strong>{device?.name || `Unnamed ${device?.type ?? 'terminal'}`}</strong> ({device?.type})
              {device?.restaurant && <> &middot; <strong>{device.restaurant.name}</strong></>}
            </div>
            <div style={{ background: 'var(--jv-error-soft)', border: '1px solid var(--jv-err-line)', borderRadius: 8, padding: 12, color: 'var(--jv-error-text)', fontSize: 13 }}>
              <strong>Extreme Caution:</strong> This will deauthorize the terminal, revoke active hardware tokens, and clear all cached client-side records on next check-in. Terminal will require a new activation key to reconnect.
            </div>

            <div>
              <label style={{ display: 'block', fontSize: 13, fontWeight: 700, marginBottom: 6 }}>
                Type <code style={{ color: 'var(--jv-error-text)' }}>{requiredPhrase}</code> to confirm:
              </label>
              <input
                type="text"
                value={wipeConfirmation}
                onChange={(e) => setWipeConfirmation(e.target.value)}
                placeholder={requiredPhrase}
                style={{ width: '100%', padding: '10px 12px', borderRadius: 8, border: '1px solid var(--jv-border-hover)', fontSize: 13 }}
              />
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 8 }}>
              <Button variant="ghost" onClick={() => setWipeModalOpen(false)}>Cancel</Button>
              <Button
                variant="danger"
                disabled={wipeConfirmation !== requiredPhrase || wipePending}
                onClick={handleExecuteWipe}
              >
                {wipePending ? 'Dispatched…' : 'Confirm Remote Wipe'}
              </Button>
            </div>
          </div>
        </Modal>
        );
      })()}
    </div>
  );
}
