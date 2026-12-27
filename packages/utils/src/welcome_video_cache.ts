/**
 * Mirrors WelcomeImageCache exactly, for the one difference that matters: a welcome-screen
 * video is never inlined as a data: URL (see WelcomeScreenPresentation.backgroundVideoUrl) --
 * it is always a real HTTPS URL, downloaded once and served from here after that, so a kiosk
 * that goes offline mid-shift keeps looping the same clip it already cached.
 */
export class WelcomeVideoCache {
  static readonly cacheName = 'jamanvaar-welcome-video-v1';
  private static downloads = new Map<string, Promise<Response | null>>();
  static async source(source: string): Promise<string> {
    if (!source) return source;
    try {
      if (!globalThis.caches) return source;
      const address = new URL(source, window.location.href).href;
      const cache = await caches.open(this.cacheName);
      let response = await cache.match(address);
      if (response && !response.headers.get('content-type')?.startsWith('video/')) { await cache.delete(address); response = undefined; }
      if (!response) {
        let download = this.downloads.get(address);
        if (!download) {
          download = (async () => {
            const downloaded = await fetch(address, { mode: 'cors' });
            if (!downloaded.ok || !downloaded.headers.get('content-type')?.startsWith('video/')) return null;
            await cache.put(address, downloaded.clone()); return downloaded;
          })().finally(() => this.downloads.delete(address));
          this.downloads.set(address, download);
        }
        const downloaded = await download;
        if (!downloaded) return source;
        response = downloaded.clone();
      }
      return URL.createObjectURL(await response.blob());
    } catch { return source; }
  }
  static async retain(sources: string[]): Promise<void> {
    try {
      if (!globalThis.caches) return;
      const cache = await caches.open(this.cacheName);
      const wanted = new Set(sources.filter(Boolean).map(source => new URL(source, window.location.href).href));
      for (const key of await cache.keys()) if (!wanted.has(key.url)) await cache.delete(key);
    } catch { /* Cache storage can be unavailable in private browsing. */ }
  }
}
