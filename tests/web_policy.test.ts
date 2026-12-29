import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, it } from 'vitest';

for (const app of ['restaurant-system/pos-admin', 'qr-guest']) {
  it('allows the bundled bootstrap script for ' + app, () => {
    const read = (path: string) => readFileSync('apps/' + app + '/' + path, 'utf8').replace(/\r\n/g, '\n');
    const html = read('index.html');
    const script = html.split('<script>')[1].split('</script>')[0];
    const hash = createHash('sha256').update(script).digest('base64');
    const nginx = read('nginx.conf');
    const policy = app === 'restaurant-system/pos-admin'
      ? createRequire(import.meta.url)('../tooling/deployment/render-admin-csp.cjs').renderAdminHeaders(html)
      : nginx;
    if (app === 'restaurant-system/pos-admin') expect(nginx).toContain('include /etc/nginx/admin-security-headers.conf;');
    const headers = policy.split('\n').filter((line: string) => line.includes('Content-Security-Policy'));
    expect(headers.length).toBeGreaterThan(0);
    for (const header of headers) {
      expect(header).toContain("'sha256-" + hash + "'");
      expect(header).toContain("script-src-attr 'none'");
      if (app === 'qr-guest') expect(header).toContain('https://checkout.razorpay.com');
    }
  });
}
