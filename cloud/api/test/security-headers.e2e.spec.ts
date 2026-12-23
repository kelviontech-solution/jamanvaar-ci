import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createTestApp } from './helpers';

/**
 * security-audit (Phase 1, SEC-012): "I loaded Super Admin in a hidden iframe from the browser
 * console and its content stayed fully readable." The real fix for that exact exploit is at
 * the nginx layer that serves the super-admin-web HTML page (X-Frame-Options: DENY,
 * frame-ancestors 'none' -- see cloud/super-admin-web/nginx.conf, not exercised by this e2e
 * suite since nginx isn't part of it). This API's own responses are tightened to match for
 * defense in depth. createTestApp() now applies the exact same middleware main.ts does (see
 * common/security-headers.ts), so this is a real assertion against the real stack, not a
 * hand-verified claim.
 */
describe('HTTP security headers (SEC-012)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createTestApp();
  }, 60_000);

  afterAll(async () => {
    await app.close();
  });

  it('refuses to be framed at all, by header and by CSP directive', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/health');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
  });

  it('sends nosniff, a restrictive default CSP, and HSTS', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/health');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toContain("default-src 'self'");
    expect(res.headers['strict-transport-security']).toMatch(/max-age=\d+/);
  });

  it('sends a Referrer-Policy', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/health');
    expect(res.headers['referrer-policy']).toBeTruthy();
  });

  it('the same headers are present on an authenticated-route 401, not only the public health check', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/platform/me');
    expect(res.status).toBe(401);
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
  });
});
