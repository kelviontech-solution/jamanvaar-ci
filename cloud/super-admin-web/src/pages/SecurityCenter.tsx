import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../api/client';
import type { AuditLogPage, AuditLogRow } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { Button, Card, ConfirmModal } from '../components/ui';
import { ProfilePage } from './Profile/ProfilePage';
import type { Health } from './Backups/RecoveryPanel';
import './security-center.css';

const events = {
  PLATFORM_LOGIN: 'Signed in',
  PLATFORM_LOGIN_FAILED: 'Failed sign-in',
  PLATFORM_ACCOUNT_LOCKED: 'Account locked',
  PLATFORM_SESSION_LIMIT_REACHED: 'Session limit reached',
  PLATFORM_LOGIN_OTP_NOT_SENT: 'Sign-in email failed',
  PLATFORM_PASSWORD_CHANGED: 'Password changed',
  PLATFORM_TEAM_SESSION_REVOKED: 'Team session revoked',
  PLATFORM_SESSION_REVOKED: 'Session revoked',
  PLATFORM_LOGOUT: 'Signed out',
  PLATFORM_TEAM_ROLE_CHANGED: 'Platform role changed',
};
const warnings = new Set(['PLATFORM_LOGIN_FAILED', 'PLATFORM_ACCOUNT_LOCKED', 'PLATFORM_SESSION_LIMIT_REACHED', 'PLATFORM_LOGIN_OTP_NOT_SENT']);

function useReport<T>(url: string) {
  const [result, setResult] = useState<T | null | undefined>();
  useEffect(() => {
    let active = true;
    api.get<T>(url).then(value => { if (active) setResult(value); })
      .catch(() => { if (active) setResult(null); });
    return () => { active = false; };
  }, [url]);
  return result;
}

function Devices() {
  const data = useReport<{ total: number }>('/api/v1/devices?page=1&pageSize=10');
  return <Card className="detail-card">
    <h2>Registered devices</h2>
    <strong>{data ? data.total : data === null ? 'Unavailable' : 'Loading...'}</strong>
    <p className="muted">Restaurant terminals across the fleet</p>
    <Link to="/devices">Review devices</Link>
  </Card>;
}

function Backups() {
  const health = useReport<Health[]>('/api/v1/platform/backups/health');
  const active = health?.filter(row => !row.deletedAt);
  const attention = active?.filter(row => !row.protected || row.alerts.length);
  return <Card className="detail-card">
    <h2>Backup protection</h2>
    <strong>{active && attention ? (active.length ? (active.length - attention.length) + ' of ' + active.length + ' protected' : 'No active restaurants') : health === null ? 'Unavailable' : 'Loading...'}</strong>
    {attention && <p className="muted">{attention.length ? 'Review ' + attention.map(row => row.name).slice(0, 3).join(', ') + (attention.length > 3 ? ' and more' : '') : 'No outstanding backup alerts for active restaurants'}</p>}
    <Link to="/backups">Review backups</Link>
  </Card>;
}

function History({ roles = false }: { roles?: boolean }) {
  const [filter, setFilter] = useState('All');
  const report = useReport<AuditLogPage>('/api/v1/audit-logs?actorType=PLATFORM&limit=100&category=' +
    (roles ? 'TEAM&action=PLATFORM_TEAM_ROLE_CHANGED' : 'AUTH'));
  const rows = report?.rows.filter(row => Object.prototype.hasOwnProperty.call(events, row.action)) ?? [];
  const groups: Record<string, AuditLogRow[]> = {
    All: rows,
    Alerts: rows.filter(row => warnings.has(row.action)),
    'Failed sign-ins': rows.filter(row => ['PLATFORM_LOGIN_FAILED', 'PLATFORM_ACCOUNT_LOCKED'].includes(row.action)),
    'Successful sign-ins': rows.filter(row => row.action === 'PLATFORM_LOGIN')
  };
  return <Card className="detail-card">
    <h2>{roles ? 'Platform role changes' : 'Sign-ins and security alerts'}</h2>
    <p className="muted">{roles ? 'Latest platform team role changes. The name shown is the administrator who made the change.' :
      'Selected events from the latest 100 platform authentication records. Alerts include failed sign-ins, lockouts, session limits and email failures.'}</p>
    {!roles && report && <div className="security-filters">{Object.entries(groups).map(([name, list]) =>
      <button key={name} aria-pressed={name === filter} onClick={() => setFilter(name)}>{name} ({list.length})</button>)}</div>}
    {!report ? <p role="status">{report === null ? 'History unavailable. Use Refresh to retry.' : 'Loading history...'}</p> :
      !groups[filter].length ? <p>No matching events in these records.</p> :
      <ul className="security-events">{groups[filter].map(row =>
        <li key={row.id}>
          <b className={warnings.has(row.action) ? 'security-warning' : ''}>{events[row.action as keyof typeof events]}
            {roles && typeof row.details?.previousRole === 'string' && typeof row.details.newRole === 'string' &&
              <small style={{ display: 'block' }}>{row.details.previousRole.replace(/_/g, ' ')} &rarr; {row.details.newRole.replace(/_/g, ' ')}</small>}
          </b>
          <span>{row.actorName || 'Administrator name unavailable'}</span>
          <time dateTime={row.createdAt}>{new Date(row.createdAt).toLocaleString()}</time>
        </li>)}</ul>}
    <Link to="/audit-logs">Open full audit history</Link>
  </Card>;
}

type TeamSession = { id: string; name: string; role: string; device: string; lastActiveAt: string };

function TeamSessions() {
  const rows = useReport<TeamSession[]>('/api/v1/platform/sessions/team');
  const [target, setTarget] = useState<TeamSession | null>(null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const [removed, setRemoved] = useState<string[]>([]);
  const visible = rows?.filter(row => !removed.includes(row.id));
  async function revoke() {
    if (!target || pending) return;
    setPending(true);
    try {
      await api.delete('/api/v1/platform/sessions/team/' + encodeURIComponent(target.id));
      setRemoved(old => [...old, target.id]);
      setMessage('Signed out ' + target.name + ' on ' + target.device + '.');
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : 'Could not confirm sign-out. Refresh to check the current sessions.');
    } finally {
      setTarget(null);
      setPending(false);
    }
  }
  return <Card className="detail-card">
    <h2>Platform team sessions</h2>
    <p className="muted">Active sessions for non-owner team members, ordered by last activity. Signing out one browser leaves other devices connected.</p>
    {message && <p role="status">{message}</p>}
    {!visible ? <p>{rows === null ? 'Sessions unavailable. Refresh to retry.' : 'Loading sessions...'}</p> :
      !visible.length ? <p>No active team sessions.</p> :
      <ul className="security-events">{visible.map(row => <li key={row.id}>
        <span><b>{row.name}</b><br />{row.role.replace(/_/g, ' ')}</span>
        <span>{row.device}<br />{new Date(row.lastActiveAt).toLocaleString()}</span>
        <Button variant="danger" size="sm" disabled={pending} onClick={() => setTarget(row)}>Sign out device</Button>
      </li>)}</ul>}
    <ConfirmModal isOpen={!!target} isPending={pending} title="Sign out this team member?"
      message={target ? target.name + ' will need to sign in again on ' + target.device + ' (last active ' + new Date(target.lastActiveAt).toLocaleString() + ').' : ''}
      confirmLabel="Confirm sign-out" onConfirm={revoke} onClose={() => setTarget(null)} />
  </Card>;
}

export function SecurityCenter() {
  const { can, user } = useAuth();
  const [version, setVersion] = useState(0);
  if (!can('audit')) return <p>Audit access required.</p>;
  return <div className="security-center">
    <div className="page-header">
      <div><h1 className="page-title">Security Center</h1>
        <p className="page-subtitle">Review platform activity and sign out your own devices. Times use your browser's time zone.</p></div>
      <Button variant="ghost" onClick={() => setVersion(v => v + 1)}>Refresh</Button>
    </div>
    <div className="security-panels" key={user?.id + '-' + version}>
      {(can('devices') || can('ops')) && <div className="security-summary">
        {can('devices') && <Devices />}
        {can('ops') && <Backups />}
      </div>}
      <ProfilePage sessionsOnly />
      {user?.role === 'PLATFORM_OWNER' && can('team', 'write') && <TeamSessions />}
      <History />
      <History roles />
    </div>
  </div>;
}
