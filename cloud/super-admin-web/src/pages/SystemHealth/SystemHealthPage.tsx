import { useCallback, useEffect, useState, type ComponentType } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../../api/client';
import type { HealthCheckResult, SystemHealth } from '../../api/types';
import { Badge, BadgeTone, Button, Card, SkeletonCard } from '../../components/ui';
import { RefreshCw, Server, Database, CheckCircle2, AlertTriangle, CreditCard, RefreshCcw, Clock, HardDrive } from 'lucide-react';
import '../../components/shared.css';
import { DeploymentHealthPanel } from './DeploymentHealthPanel';

const CHECK_ICON: Record<string, ComponentType<{ className?: string }>> = {
  database: Database,
  jobs: Clock,
  sync: RefreshCcw,
  payments: CreditCard,
  disk: HardDrive
};
const STATUS_TONE: Record<HealthCheckResult['status'], BadgeTone> = { OK: 'success', WARNING: 'warning', CRITICAL: 'error' };

export function SystemHealthPage() {
  const [health, setHealth] = useState<SystemHealth | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [checkedAt, setCheckedAt] = useState<Date | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [running, setRunning] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  async function runChecksNow() {
    setRunning(true);
    try {
      const res = await api.post<{ checked: number; opened: number; resolved: number }>('/api/v1/platform/system-health/run-checks', {});
      setToast(`Checked ${res.checked}: ${res.opened} issue(s) opened/updated, ${res.resolved} resolved.`);
      check();
    } catch (err) {
      setToast(err instanceof ApiError ? err.message : 'Could not run checks.');
    } finally {
      setRunning(false);
      setTimeout(() => setToast(null), 5000);
    }
  }

  const check = useCallback(() => {
    setLoading(true);
    api
      .get<SystemHealth>('/api/v1/platform/system-health')
      .then((h) => {
        setHealth(h);
        setCheckedAt(new Date());
        setError(null);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Health check failed'))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    check();
  }, [check]);

  // Periodic auto-refresh every 30 seconds
  useEffect(() => {
    if (!autoRefresh) return;
    const interval = setInterval(check, 30000);
    return () => clearInterval(interval);
  }, [autoRefresh, check]);

  const uptimeMinutes = health ? Math.floor(health.uptimeSeconds / 60) : 0;
  const uptimeHours = Math.floor(uptimeMinutes / 60);
  const remainingMinutes = uptimeMinutes % 60;

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">System Health &amp; Infrastructure</h1>
          <p className="page-subtitle">
            Live operational diagnostics, database roundtrip latency, and core cloud microservices telemetry.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={autoRefresh}
              onChange={(e) => setAutoRefresh(e.target.checked)}
            />
            <span>Auto-refresh (30s)</span>
          </label>
          <Button variant="ghost" size="sm" onClick={check} disabled={loading}>
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Re-check Now</span>
          </Button>
          <Button variant="accent" size="sm" onClick={runChecksNow} disabled={running} title="Runs the checks below and opens or resolves the matching incident for each, instead of waiting for the next scheduled run.">
            {running ? 'Running…' : 'Run Checks & Update Incidents'}
          </Button>
        </div>
      </div>

      {toast && <div role="status" style={{ padding: '10px 16px', background: '#0B253A', color: '#fff', borderRadius: 8, marginBottom: 16, fontSize: 13, fontWeight: 600 }}>{toast}</div>}

      {error && <div className="page-error">{error}</div>}

      {/* Global Status Banner */}
      <div
        style={{
          background: health?.database === 'UP' ? '#f0fdf4' : '#fef2f2',
          border: `1px solid ${health?.database === 'UP' ? '#bbf7d0' : '#fecaca'}`,
          borderRadius: 12,
          padding: '16px 20px',
          marginBottom: 20,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 12
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          {health?.database === 'UP' ? (
            <CheckCircle2 className="w-6 h-6 text-emerald-600" />
          ) : (
            <AlertTriangle className="w-6 h-6 text-rose-600" />
          )}
          <div>
            <h3 style={{ margin: 0, fontSize: 15, fontWeight: 800, color: 'var(--jv-text)' }}>
              {health?.database === 'UP' ? 'API and database are reachable' : 'Database check needs attention'}
            </h3>
            <p style={{ margin: '2px 0 0 0', fontSize: 13, color: 'var(--jv-text-secondary)' }}>
              {health?.database === 'UP'
                ? 'The API answered and the database ping succeeded. Review the measured latency below and check frontend/release readiness separately.'
                : 'The database ping failed on the last check — the API process itself is still responding, but requests that touch the database will fail.'}
            </p>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 8 }}>
          <Badge tone={health?.database === 'UP' ? 'success' : 'error'} pulse={health?.database === 'UP'}>
            {health?.database === 'UP' ? 'API / DB REACHABLE' : 'DATABASE CHECK FAILED'}
          </Badge>
        </div>
      </div>

      {loading && !health ? (
        <div className="detail-grid">
          <SkeletonCard rows={3} />
          <SkeletonCard rows={3} />
        </div>
      ) : health ? (
        <div className="detail-grid">
          {/* Cloud API Node Runtime */}
          <Card className="detail-card">
            <div className="detail-card-title">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Server className="w-4 h-4 text-emerald-600" />
                <span>Cloud API Gateway</span>
              </div>
              <Badge tone="success">{health.api}</Badge>
            </div>
            <dl className="detail-list">
              <dt>Service Status</dt>
              <dd style={{ fontWeight: 700, color: 'var(--jv-success-text)' }}>OPERATIONAL</dd>
              <dt>Runtime Uptime</dt>
              <dd style={{ fontWeight: 600 }}>
                {uptimeHours > 0 ? `${uptimeHours}h ` : ''}{remainingMinutes}m {health.uptimeSeconds % 60}s
              </dd>
              <dt>Node.js Engine</dt>
              <dd className="mono">{health.nodeVersion}</dd>
              <dt>Process Architecture</dt>
              <dd className="mono">{health.arch} ({health.platform})</dd>
            </dl>
          </Card>

          {/* Database Cluster */}
          <Card className="detail-card">
            <div className="detail-card-title">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Database className={`w-4 h-4 ${health.database === 'UP' ? 'text-emerald-600' : 'text-rose-600'}`} />
                <span>PostgreSQL Primary Cluster</span>
              </div>
              <Badge tone={health.database === 'UP' ? 'success' : 'error'}>{health.database}</Badge>
            </div>
            <dl className="detail-list">
              <dt>Connection Pool</dt>
              <dd style={{ fontWeight: 700, color: health.database === 'UP' ? '#16a34a' : '#dc2626' }}>
                {health.database === 'UP' ? 'ACTIVE & HEALTHY' : 'UNREACHABLE'}
              </dd>
              <dt>Ping Latency</dt>
              <dd style={{ fontFamily: 'monospace', fontWeight: 800, color: 'var(--jv-text)', fontSize: 15 }}>
                {health.databaseLatencyMs !== null ? `${health.databaseLatencyMs} ms` : '—'}
              </dd>
              <dt>Database Schema</dt>
              <dd className="mono">public (Prisma ORM)</dd>
              <dt>Last Check</dt>
              <dd>
                <Badge tone={health.database === 'UP' ? 'success' : 'error'}>
                  {health.database === 'UP' ? 'SELECT 1 SUCCEEDED' : 'SELECT 1 FAILED'}
                </Badge>
              </dd>
            </dl>
          </Card>
        </div>
      ) : null}

      {health && health.checks.length > 0 && (
        <Card style={{ marginTop: 16 }}>
          <div className="detail-card-title">
            <span>Alerting checks</span>
            <Link to="/status-history" className="btn btn-ghost btn-sm">View incidents</Link>
          </div>
          <p className="muted" style={{ fontSize: 12.5, margin: '0 0 12px' }}>
            Re-run every 15 minutes on its own. A WARNING or CRITICAL result opens or updates an incident automatically; it closes on its own once the check is OK again.
          </p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
            {health.checks.map((c) => {
              const Icon = CHECK_ICON[c.key] ?? Server;
              return (
                <div key={c.key} style={{ border: '1px solid var(--jv-border-subtle)', borderRadius: 10, padding: 12, display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: 13 }}>
                      <Icon className="w-3.5 h-3.5" /> {c.label}
                    </span>
                    <Badge tone={STATUS_TONE[c.status]}>{c.status}</Badge>
                  </div>
                  <span className="muted" style={{ fontSize: 12 }}>{c.detail}</span>
                </div>
              );
            })}
          </div>
        </Card>
      )}

      <DeploymentHealthPanel />
      {checkedAt && (
        <p className="muted" style={{ marginTop: 20, fontSize: 12 }}>
          Diagnostic snapshot taken at {checkedAt.toLocaleTimeString('en-IN')} (auto-checks every 30 seconds)
        </p>
      )}
    </div>
  );
}
