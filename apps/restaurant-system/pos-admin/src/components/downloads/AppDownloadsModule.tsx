import React, { useEffect, useState } from 'react';
import { Monitor, Smartphone, Globe, Package, Clock, Lock } from 'lucide-react';
import { fetchCloudApplications, type CloudAppCatalogEntry } from '../../cloud/cloudClient';

const PLATFORM_ICON: Record<string, React.ComponentType<{ className?: string }>> = {
  windows: Monitor,
  electron: Monitor,
  android: Smartphone,
  web: Globe
};

/**
 * One card per JAMANVAAR app, backed by the real release data Super Admin publishes
 * (ApplicationsPage's "Publish Version" flow) via GET /api/v1/tenant/applications.
 * `downloadUrls` is null until a release is actually published for that app — shown
 * here as a disabled "Not yet available" state, never a fake/placeholder link. A
 * version can have a different file per platform (Windows .exe vs Android .apk), so
 * each available platform gets its own download button.
 */
// Owner audit (page 36): every platform's download button looked equally prominent, forcing the
// owner to know which one matched their own device. Detect it and recommend that one first.
function detectPlatform(): string {
  const ua = navigator.userAgent;
  if (/android/i.test(ua)) return 'android';
  if (/windows/i.test(ua)) return 'electron';
  return 'web';
}

export function AppDownloadsModule() {
  const [apps, setApps] = useState<CloudAppCatalogEntry[] | null>(null);
  const [error, setError] = useState('');
  const devicePlatform = detectPlatform();

  useEffect(() => {
    let cancelled = false;
    fetchCloudApplications()
      .then((data) => {
        if (!cancelled) setApps(data);
      })
      .catch(() => {
        if (!cancelled) setError('Could not load the app catalog. Check your connection and try again.');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    // Owner audit (shared defect #1, width/rhythm): this page's grid caps at 3 columns
    // (lg:grid-cols-3) with no wider breakpoint, so with no width cap the 3 cards just stretched
    // very wide on large desktop monitors instead of staying a comfortable card width, like the
    // app's other grid/list pages (MenuCategoriesModule, StaffRolesModule) already do.
    <div className="space-y-6 max-w-7xl mx-auto" data-testid="app-downloads-page">
      <div>
        <h1 className="text-2xl sm:text-3xl font-bold text-jaman-navy">App Downloads</h1>
        <p className="text-slate-600 mt-1">
          Install JAMANVAAR's desktop and mobile apps directly on your devices — no browser needed, and you'll be
          notified here whenever a new version is published.
        </p>
      </div>

      {error && (
        <p role="alert" className="text-amber-800">
          {error}
        </p>
      )}
      {!apps && !error && (
        <p role="status" className="text-slate-600">
          Loading app catalog…
        </p>
      )}

      {apps && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {apps.map((app) => {
            const downloads = Object.entries(app.downloadUrls || {});
            const hasRelease = downloads.length > 0;
            const locked = !app.isEnabledForRestaurant;
            return (
              <div
                key={app.code}
                className={`rounded-2xl border border-jaman-border bg-white p-5 flex flex-col gap-3 ${locked ? 'opacity-70' : ''}`}
                data-testid={`app-download-card-${app.code}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h2 className="font-bold text-jaman-navy">{app.name}</h2>
                    <p className="text-xs text-slate-500 mt-0.5">{app.category}</p>
                  </div>
                  {locked ? (
                    <span className="shrink-0 inline-flex items-center gap-1 text-xs font-bold px-2.5 py-1 rounded-full bg-amber-50 text-amber-700">
                      <Lock className="w-3 h-3" />
                      Not in your plan
                    </span>
                  ) : (
                    <span
                      className={`shrink-0 text-xs font-bold px-2.5 py-1 rounded-full ${
                        hasRelease ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'
                      }`}
                    >
                      {hasRelease && app.currentVersion ? `v${app.currentVersion}` : 'No published release'}
                    </span>
                  )}
                </div>

                <p className="text-sm text-slate-600 flex-1">{app.description}</p>

                <div className="flex items-center gap-2 flex-wrap">
                  {app.supportedPlatforms.map((p) => {
                    const Icon = PLATFORM_ICON[p] || Package;
                    return (
                      <span
                        key={p}
                        className="inline-flex items-center gap-1 text-xs font-semibold text-slate-500 bg-jaman-cream rounded-full px-2.5 py-1"
                      >
                        <Icon className="w-3.5 h-3.5" />
                        {p === 'electron' ? 'windows' : p}
                      </span>
                    );
                  })}
                </div>

                {locked ? (
                  <div className="flex flex-col gap-1 mt-1">
                    <button
                      type="button"
                      disabled
                      title="Ask your JAMANVAAR account manager to add this app to your plan"
                      className="inline-flex items-center justify-center gap-2 rounded-xl bg-slate-100 text-slate-400 font-bold text-sm py-2.5 cursor-not-allowed"
                    >
                      <Lock className="w-4 h-4" />
                      Locked — Not in your plan
                    </button>
                    <p className="text-[11px] text-slate-500 text-center">
                      Contact your JAMANVAAR account manager to add this app.
                    </p>
                  </div>
                ) : hasRelease ? (
                  <div className="flex flex-col gap-2 mt-1">
                    {[...downloads].sort(([a], [b]) => (a === devicePlatform ? -1 : b === devicePlatform ? 1 : 0)).map(([platform, url]) => {
                      const Icon = PLATFORM_ICON[platform] || Package;
                      const recommended = platform === devicePlatform;
                      return (
                        <a
                          key={platform}
                          href={url}
                          target="_blank"
                          rel="noreferrer"
                          className={`inline-flex items-center justify-center gap-2 rounded-xl font-bold text-sm py-2.5 transition-colors ${recommended ? 'bg-jaman-navy text-white hover:bg-jaman-navy/90' : 'bg-jaman-cream text-jaman-navy hover:bg-slate-100 border border-jaman-border'}`}
                        >
                          <Icon className="w-4 h-4" />
                          Download for {platform === 'electron' ? 'Windows' : platform[0].toUpperCase() + platform.slice(1)}
                          {recommended && <span className="text-[10px] font-bold uppercase tracking-wide bg-white/20 rounded-full px-1.5 py-0.5">This device</span>}
                        </a>
                      );
                    })}
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled
                    title="This app hasn't had a version published yet"
                    className="mt-1 inline-flex items-center justify-center gap-2 rounded-xl bg-slate-100 text-slate-400 font-bold text-sm py-2.5 cursor-not-allowed"
                  >
                    <Clock className="w-4 h-4" />
                    No published release
                  </button>
                )}

                {app.releaseNotes && hasRelease && !locked && (
                  <p className="text-xs text-slate-500 border-t border-jaman-border pt-2 mt-1 line-clamp-2">
                    {app.releaseNotes}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
