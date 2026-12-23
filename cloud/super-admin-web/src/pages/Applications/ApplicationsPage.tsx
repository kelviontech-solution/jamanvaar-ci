import React, { useEffect, useState } from 'react';
import { api, ApiError } from '../../api/client';
import type { ApplicationSummary } from '../../api/types';
import { Button, Card, Badge, Modal, Input, EmptyState, useAdminConfirm } from '../../components/ui';
import { useAuth } from '../../auth/AuthContext';
import {
  Layers,
  Laptop2,
  Smartphone,
  ChefHat,
  Monitor,
  Download,
  Plus,
  Clock,
  CheckCircle2,
  ExternalLink,
  ChevronDown,
  ChevronUp,
  Tag,
  ShieldCheck
} from 'lucide-react';

/**
 * security-audit MED-04/SAW-04: the server now validates each downloadUrls entry as
 * `https://` only (see cloud/api's `publishReleaseSchema`), but this page renders it as a
 * raw `<a href>` — defense-in-depth in case a row was written before that validation
 * existed, or the check is ever bypassed. `target="_blank"` + `noopener` alone does not
 * stop a `javascript:` URL from executing in this page's own origin.
 */
function isSafeHttpsUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}
import '../../components/shared.css';
import './applications.css';

export function ApplicationsPage() {
  const { can } = useAuth();
  const canWrite = can('ops', 'write');
  const { confirm, confirmDialog } = useAdminConfirm();
  const [apps, setApps] = useState<ApplicationSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Publish release modal state
  const [publishModalApp, setPublishModalApp] = useState<ApplicationSummary | null>(null);
  const [newVersion, setNewVersion] = useState('');
  const [newChannel, setNewChannel] = useState<'STABLE' | 'BETA'>('STABLE');
  const [newPlatforms, setNewPlatforms] = useState<string[]>(['windows']);
  const [newReleaseNotes, setNewReleaseNotes] = useState('');
  const [newDownloadUrls, setNewDownloadUrls] = useState<Record<string, string>>({});
  // Only "windows" is meaningful here -- the desktop auto-updater refuses to install
  // downloadUrls.windows without a matching signature (the .sig file CI produces
  // alongside the installer when the signing secrets are set).
  const [newSignatures, setNewSignatures] = useState<Record<string, string>>({});
  const [androidHash, setAndroidHash] = useState('');
  const [windowsHash, setWindowsHash] = useState('');
  const [isMandatory, setIsMandatory] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [publishError, setPublishError] = useState<string | null>(null);

  const [expandedHistory, setExpandedHistory] = useState<Record<string, boolean>>({});

  function loadApplications() {
    setLoading(true);
    api
      .get<ApplicationSummary[]>('/api/v1/applications')
      .then((data) => {
        setApps(data);
        setError(null);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Failed to load applications'))
      .finally(() => setLoading(false));
  }

  useEffect(() => {
    loadApplications();
  }, []);

  function getAppIcon(code: string) {
    switch (code) {
      case 'POS':
        return <Laptop2 className="w-5 h-5" />;
      case 'RESTAURANT_ADMIN':
        return <Monitor className="w-5 h-5" />;
      case 'CAPTAIN':
        return <Smartphone className="w-5 h-5" />;
      case 'KDS':
        return <ChefHat className="w-5 h-5" />;
      case 'KIOSK':
      case 'KIOSK_ADMIN':
        return <Layers className="w-5 h-5" />;
      default:
        return <Layers className="w-5 h-5" />;
    }
  }

  function openPublishModal(app: ApplicationSummary) {
    setPublishModalApp(app);
    // suggest next version (e.g. 2.4.0 -> 2.4.1)
    const parts = (app.currentVersion ?? '').split('.');
    if (parts.length === 3 && !isNaN(Number(parts[2]))) {
      setNewVersion(`${parts[0]}.${parts[1]}.${Number(parts[2]) + 1}`);
    } else {
      setNewVersion(app.currentVersion ?? '1.0.0');
    }
    setNewPlatforms(app.supportedPlatforms || ['web']);
    // security-audit: defaults to BETA (staged), not STABLE (every device on the channel,
    // immediately) -- publishing straight to every terminal must be a deliberate choice made in
    // the form below, not whatever this reset left selected last. Promote to STABLE is its own,
    // separately confirmed step once the BETA artifact has been verified (see the release list).
    setNewChannel('BETA');
    setNewReleaseNotes('');
    setNewDownloadUrls({}); // Never accidentally republish the preceding version's artifact.
    setNewSignatures({});
    setAndroidHash('');
    setWindowsHash('');
    setIsMandatory(false);
    setPublishError(null);
  }

  async function handlePublishRelease(e: React.FormEvent) {
    e.preventDefault();
    if (!publishModalApp) return;

    // security-audit: publishing straight to STABLE puts every device on the channel onto this
    // version immediately -- the same action Promote to STABLE (above) already gates behind its
    // own confirmation for an already-verified BETA artifact. A brand-new, unverified upload
    // going straight to STABLE needs at least the same pause to reconsider.
    if (newChannel === 'STABLE' && !(await confirm({
      title: `Publish v${newVersion.trim()} straight to STABLE?`,
      message: `Every device on ${publishModalApp.name}'s STABLE channel updates to this version as soon as it checks in — there is no staged rollout. Consider publishing to BETA first and promoting it once verified.`,
      confirmLabel: 'Publish to STABLE',
      danger: true
    }))) return;

    setPublishing(true);
    setPublishError(null);
    try {
      const downloadUrls = Object.fromEntries(
        Object.entries(newDownloadUrls)
          .map(([platform, url]) => [platform, url.trim()] as const)
          .filter(([, url]) => url.length > 0)
      );
      await api.post('/api/v1/applications/releases', {
        appCode: publishModalApp.code,
        version: newVersion.trim(),
        channel: newChannel,
        supportedPlatforms: newPlatforms,
        releaseNotes: newReleaseNotes.trim() || undefined,
        downloadUrls: Object.keys(downloadUrls).length > 0 ? downloadUrls : undefined,
        signatures: newSignatures.windows?.trim() ? { windows: newSignatures.windows.trim() } : undefined,
        artifactHashes: { ...(androidHash.trim() ? { android: androidHash.trim() } : {}), ...(windowsHash.trim() ? { windows: windowsHash.trim() } : {}) },
        isMandatory
      });
      setPublishModalApp(null);
      loadApplications();
    } catch (err) {
      setPublishError(err instanceof ApiError ? err.message : 'Failed to publish application release');
    } finally {
      setPublishing(false);
    }
  }

  function togglePlatform(platform: string) {
    setNewPlatforms((prev) =>
      prev.includes(platform) ? prev.filter((p) => p !== platform) : [...prev, platform]
    );
  }

  function setDownloadUrlForPlatform(platform: string, url: string) {
    setNewDownloadUrls((prev) => ({ ...prev, [platform]: url }));
  }

  const totalFleetDevices = apps.reduce((sum, a) => sum + a.totalDevices, 0);
  const totalOnlineDevices = apps.reduce((sum, a) => sum + a.onlineDevices, 0);
  const fleetSyncRate = totalFleetDevices > 0 ? Math.round((totalOnlineDevices / totalFleetDevices) * 100) : null;

  return (
    <>
    <div>
      <div className="page-header">
        <div>
          {/* security-audit: matches the sidebar's own "Applications & Releases" label. */}
          <h1 className="page-title">Applications & Releases</h1>
          <p className="page-subtitle">
            Central software release registry and client application distribution across POS, Restaurant Admin, Captain, KDS, and Kiosk.
          </p>
        </div>
      </div>

      {error && <div className="page-error">{error}</div>}

      <div className="stat-grid">
        <Card className="stat-tile">
          <div className="stat-tile-top">
            <div className="stat-label">Client Applications</div>
            <div className="stat-tile-icon stat-tile-icon-blue">
              <Layers className="w-5 h-5" />
            </div>
          </div>
          <div>
            <div className="stat-value">{apps.length}</div>
            <div className="stat-sub">POS, KDS, Captain, Kiosks & Admin</div>
          </div>
        </Card>

        <Card className="stat-tile">
          <div className="stat-tile-top">
            <div className="stat-label">Registered Terminals</div>
            <div className="stat-tile-icon stat-tile-icon-purple">
              <Laptop2 className="w-5 h-5" />
            </div>
          </div>
          <div>
            <div className="stat-value">{totalFleetDevices}</div>
            <div className="stat-sub">Across All Onboarded Outlets</div>
          </div>
        </Card>

        <Card className="stat-tile">
          <div className="stat-tile-top">
            <div className="stat-label">Active / Online Terminals</div>
            <div className="stat-tile-icon stat-tile-icon-green">
              <CheckCircle2 className="w-5 h-5" />
            </div>
          </div>
          <div>
            <div className="stat-value" style={{ color: totalOnlineDevices > 0 ? '#059669' : 'inherit' }}>
              {totalOnlineDevices}
            </div>
            <div className="stat-sub">
              {totalOnlineDevices > 0 ? `${totalOnlineDevices} Synchronizing Live` : 'Standby / Local Mesh Mode'}
            </div>
          </div>
        </Card>

        <Card className="stat-tile">
          <div className="stat-tile-top">
            {/* Was "Fleet Sync Rate" — this is online/total connectivity (see the subtitle below), not
                a measure of successful syncs; a connected device with failing syncs still counts here. */}
            <div className="stat-label">Fleet Online Rate</div>
            <div className="stat-tile-icon stat-tile-icon-amber">
              <ShieldCheck className="w-5 h-5" />
            </div>
          </div>
          <div>
            <div className="stat-value" style={{ color: fleetSyncRate !== null && fleetSyncRate < 100 ? '#B45309' : '#059669' }}>
              {fleetSyncRate !== null ? `${fleetSyncRate}%` : '—'}
            </div>
            <div className="stat-sub">
              {totalFleetDevices > 0 ? `${totalOnlineDevices} of ${totalFleetDevices} Terminals Online` : 'No Terminals Registered Yet'}
            </div>
          </div>
        </Card>
      </div>

      {loading ? (
        <div className="page-loading">Loading application catalog…</div>
      ) : (
        <div className="apps-grid">
          {apps.map((app) => {
            const isHistoryOpen = Boolean(expandedHistory[app.code]);
            return (
              <div className="app-card" key={app.code}>
                <div className="app-card-header">
                  <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center' }}>
                    <div className="app-icon-box">{getAppIcon(app.code)}</div>
                    <div>
                      <div className="app-card-title">{app.name}</div>
                      <div className="app-card-category">{app.category}</div>
                    </div>
                  </div>
                  <Badge tone={app.channel === 'STABLE' ? 'success' : 'accent'}>
                    {app.currentVersion ? `v${app.currentVersion}` : 'No release yet'}
                  </Badge>
                </div>

                <p className="app-card-desc">{app.description}</p>

                <div className="app-specs-grid">
                  <div className="app-spec-item">
                    <span className="app-spec-label">Fleet Terminals</span>
                    <span className="app-spec-value">
                      {app.activeDevices} Active ({app.onlineDevices} Online
                      {app.degradedDevices ? `, ${app.degradedDevices} degraded` : ''}
                      {app.offlineDevices ? `, ${app.offlineDevices} offline` : ''})
                    </span>
                  </div>
                  <div className="app-spec-item">
                    <span className="app-spec-label">Terminals on an older version</span>
                    <span className="app-spec-value">{app.currentVersion ? app.behindDevices ?? 0 : 'n/a'}</span>
                  </div>
                  <div className="app-spec-item">
                    <span className="app-spec-label">Release Channel</span>
                    <span className="app-spec-value">{app.channel}</span>
                  </div>
                </div>

                <div className="app-platforms-row">
                  {app.supportedPlatforms.map((p) => (
                    <span className="platform-pill" key={p}>
                      {p.toUpperCase()}
                    </span>
                  ))}
                  {app.defaultPort && (
                    <span className="platform-pill" style={{ color: 'var(--jv-accent-text)' }}>
                      PORT {app.defaultPort}
                    </span>
                  )}
                </div>

                <div className="app-card-actions">
                  <Button size="sm" variant="accent" disabled={!canWrite} title={canWrite ? undefined : "You don't have permission to publish releases"} onClick={() => openPublishModal(app)}>
                    <Plus className="w-3.5 h-3.5" />
                    <span>Publish Version</span>
                  </Button>

                  {app.downloadUrls &&
                    Object.entries(app.downloadUrls)
                      .filter(([, url]) => isSafeHttpsUrl(url))
                      .map(([platform, url]) => (
                        <a
                          key={platform}
                          href={url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="btn btn-ghost btn-sm"
                          style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>{platform.toUpperCase()}</span>
                        </a>
                      ))}

                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    style={{ marginLeft: 'auto', padding: '0.4rem' }}
                    onClick={() =>
                      setExpandedHistory((prev) => ({ ...prev, [app.code]: !prev[app.code] }))
                    }
                    title="Toggle Release History"
                  >
                    {isHistoryOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                  </button>
                </div>

                {isHistoryOpen && (
                  <div className="release-history-box">
                    <div style={{ fontWeight: 600, marginBottom: '0.5rem', color: 'var(--jv-text)' }}>
                      Recent Releases ({app.recentReleases.length})
                    </div>
                    {app.updateTelemetry && <p>Device-reported updates: {app.updateTelemetry.reportedVerified} verified after restart · {app.updateTelemetry.awaitingVerification} awaiting verification · {app.updateTelemetry.reportedFailed} failed or not installed</p>}
                    {app.recentReleases.length === 0 ? (
                      <div style={{ color: 'var(--jv-text-muted)' }}>No previous releases recorded.</div>
                    ) : (
                      app.recentReleases.map((rel) => (
                        <div className="release-history-item" key={rel.id}>
                          <span>
                            <strong>v{rel.version}</strong> ({rel.channel})
                          </span>
                          <span>{new Date(rel.releasedAt).toLocaleDateString('en-IN')}</span>
                          <span>{rel.status ?? 'PUBLISHED'} · {rel.artifactVerifiedAt ? 'Artifact verified' : 'Legacy metadata'}</span>
                          {rel.channel === 'BETA' && rel.status !== 'PAUSED' && <button type="button" className="btn btn-ghost btn-sm" disabled={!canWrite} title={canWrite ? undefined : "You don't have permission to promote releases"} onClick={async () => {
                            if (!(await confirm({ title: `Promote version ${rel.version} to STABLE?`, message: 'This makes the same already-verified artifact available on the STABLE channel — no new upload. It does not affect devices already on BETA.', confirmLabel: 'Promote to STABLE' }))) return;
                            try { await api.post(`/api/v1/applications/releases/${rel.id}/promote`, {}); loadApplications(); }
                            catch (err) { setError(err instanceof ApiError ? err.message : 'Could not promote release'); }
                          }}>Promote to STABLE</button>}
                          {rel.status !== 'PAUSED' && <button type="button" className="btn btn-ghost btn-sm" disabled={!canWrite} title={canWrite ? undefined : "You don't have permission to pause releases"} onClick={async () => {
                            if (!(await confirm({ title: `Pause version ${rel.version}?`, message: 'Installed apps will stop receiving this release.', confirmLabel: 'Pause release', danger: true }))) return;
                            try { await api.post(`/api/v1/applications/releases/${rel.id}/pause`, {}); loadApplications(); }
                            catch (err) { setError(err instanceof ApiError ? err.message : 'Could not pause release'); }
                          }}>Pause release</button>}
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* ── Publish Release Modal ── */}
      {publishModalApp && (
        <Modal
          title={`Publish Release — ${publishModalApp.name}`}
          onClose={() => setPublishModalApp(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setPublishModalApp(null)} disabled={publishing}>
                Cancel
              </Button>
              <Button variant="accent" onClick={handlePublishRelease} disabled={publishing}>
                {publishing ? 'Publishing…' : 'Publish Release'}
              </Button>
            </>
          }
        >
          <form onSubmit={handlePublishRelease} className="modal-form">
            {publishError && <div className="page-error">{publishError}</div>}

            <div style={{ background: 'var(--jv-surface-subtle)', border: '1px solid var(--jv-border)', borderRadius: 8, padding: '10px 14px', marginBottom: 4, fontSize: 13 }}>
              About to publish <strong>{publishModalApp.name} v{newVersion || '—'}</strong> on <strong>{newChannel}</strong> for{' '}
              <strong>{newPlatforms.length ? newPlatforms.map((p) => p.toUpperCase()).join(', ') : 'no platforms selected'}</strong>.
            </div>

            <div className="form-row">
              <div className="form-field">
                <label>Version Number *</label>
                <Input
                  value={newVersion}
                  onChange={(e) => setNewVersion(e.target.value)}
                  placeholder="e.g. 2.4.1"
                  required
                />
              </div>
              <div className="form-field">
                <label>Release Channel</label>
                <select
                  value={newChannel}
                  onChange={(e) => setNewChannel(e.target.value as 'STABLE' | 'BETA')}
                  className="input-select"
                >
                  <option value="STABLE">STABLE (Production)</option>
                  <option value="BETA">BETA (Preview)</option>
                </select>
              </div>
            </div>

            <div className="form-field">
              <label>Target Platforms</label>
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginTop: '0.25rem' }}>
                {['windows', 'android', 'web'].map((p) => {
                  const selected = newPlatforms.includes(p);
                  return (
                    <button
                      type="button"
                      key={p}
                      className={`btn btn-sm ${selected ? 'btn-accent' : 'btn-ghost'}`}
                      onClick={() => togglePlatform(p)}
                    >
                      {p.toUpperCase()}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="form-field">
              <label>Binary / Setup Download URL (per platform)</label>
              {newPlatforms.length === 0 ? (
                <p style={{ color: 'var(--jv-text-muted)', margin: '0.25rem 0 0' }}>
                  Select a target platform above to set its download URL.
                </p>
              ) : (
                newPlatforms.map((platform) => (
                  <div key={platform} style={{ marginTop: '0.5rem' }}>
                    <label style={{ fontSize: '0.8rem', color: 'var(--jv-text-muted)' }}>
                      {platform.toUpperCase()}
                    </label>
                    <Input
                      value={newDownloadUrls[platform] || ''}
                      onChange={(e) => setDownloadUrlForPlatform(platform, e.target.value)}
                      placeholder="https://system.kelviontech.in/downloads/..."
                    />
                  </div>
                ))
              )}
            </div>

            {newPlatforms.includes('android') && (
              <div className="form-field">
                <label>Android signed APK SHA-256</label>
                <Input value={androidHash} onChange={e => setAndroidHash(e.target.value)} placeholder="64-character checksum from SHA256SUMS.txt" />
              </div>
            )}
            {newPlatforms.includes('windows') && (
              <div className="form-field">
                <label>Windows signed installer SHA-256</label>
                <Input value={windowsHash} onChange={e => setWindowsHash(e.target.value)} placeholder="64-character checksum from SHA256SUMS.txt" />
                <label>Windows Updater Signature (.sig file contents)</label>
                <p style={{ color: 'var(--jv-text-muted)', fontSize: '0.8rem', margin: '0 0 0.25rem' }}>
                  The trusted signing workstation writes a matching <code>.sig</code> file next to the installer.
                  Paste its complete contents. Publication verifies the hosted bytes and signature before making the release available.
                </p>
                <textarea
                  value={newSignatures.windows || ''}
                  onChange={(e) => setNewSignatures((prev) => ({ ...prev, windows: e.target.value }))}
                  rows={2}
                  className="input-textarea"
                  placeholder="dW50cnVzdGVkIGNvbW1lbnQ6..."
                />
              </div>
            )}

            <div className="form-field">
              <label>Changelog & Release Notes</label>
              <textarea
                value={newReleaseNotes}
                onChange={(e) => setNewReleaseNotes(e.target.value)}
                rows={3}
                className="input-textarea"
                placeholder="Key features, bug fixes, thermal printer driver updates..."
              />
            </div>

            <div className="form-field" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <input
                type="checkbox"
                id="isMandatory"
                checked={isMandatory}
                onChange={(e) => setIsMandatory(e.target.checked)}
              />
              <label htmlFor="isMandatory" style={{ margin: 0, cursor: 'pointer' }}>
                Mandatory Update (terminals must update before starting shift)
              </label>
            </div>
          </form>
        </Modal>
      )}
    </div>
    {confirmDialog}
    </>
  );
}
