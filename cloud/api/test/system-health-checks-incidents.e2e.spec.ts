import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createTestApp, createTestPlatformUser, platformLogin } from './helpers';
import { PrismaService } from '../src/prisma/prisma.service';
import { SystemHealthService } from '../src/modules/system-health/system-health.service';
import { IncidentsService } from '../src/modules/incidents/incidents.service';

/**
 * security-audit (Phase 5): "health checks/alerts for payments/sync/jobs/disk, auto-open
 * incidents". The old /system-health endpoint only ever reported API/DB liveness and nothing
 * ever turned a problem into an incident on its own.
 */
describe('System health checks and auto-opened incidents', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const stamp = Date.now();
  const email = `health-check-${stamp}@example.com`;
  let token: string;

  const authed = (method: 'get' | 'post', url: string) => request(app.getHttpServer())[method](url).set('Authorization', `Bearer ${token}`);

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await createTestPlatformUser(prisma, { email, password: 'correct-horse-battery-staple' });
    token = (await platformLogin(app, email, 'correct-horse-battery-staple')).body.accessToken;
  }, 90_000);

  afterAll(async () => {
    await prisma.runAsPlatform((tx) => tx.platformIncident.deleteMany({ where: { checkKey: { in: ['__test_fake_check__'] } } }));
    await prisma.platformUser.deleteMany({ where: { email } });
    await app.close();
  });

  it('GET /system-health reports a checks array covering jobs, sync, payments and disk', async () => {
    const res = await authed('get', '/api/v1/platform/system-health');
    expect(res.status).toBe(200);
    expect(res.body.api).toBe('UP');
    expect(Array.isArray(res.body.checks)).toBe(true);
    const keys = res.body.checks.map((c: { key: string }) => c.key);
    expect(keys).toEqual(expect.arrayContaining(['database', 'jobs', 'sync', 'payments', 'disk']));
    for (const c of res.body.checks) {
      expect(['OK', 'WARNING', 'CRITICAL']).toContain(c.status);
      expect(typeof c.detail).toBe('string');
    }
  });

  it('checkJobs reflects whatever JobsService currently knows, without fabricating a problem', async () => {
    const health = app.get(SystemHealthService);
    const result = health.checkJobs();
    expect(['OK', 'CRITICAL']).toContain(result.status);
    if (result.status === 'CRITICAL') expect(result.detail.length).toBeGreaterThan(0);
    else expect(result.detail).toContain('successfully');
  });

  it('openOrUpdate opens one incident for a checkKey, and running it again updates the same incident instead of opening a second one', async () => {
    const incidents = app.get(IncidentsService);
    const first = await incidents.openOrUpdate('__test_fake_check__', 'Fake check issue', 'MINOR', 'First detection');
    expect(first.source).toBe('SYSTEM');
    expect(first.status).toBe('INVESTIGATING');

    const second = await incidents.openOrUpdate('__test_fake_check__', 'Fake check issue', 'MINOR', 'Still happening');
    expect(second.id).toBe(first.id);
    const updates = second.updates as Array<{ message: string }>;
    expect(updates.map((u) => u.message)).toEqual(['First detection', 'Still happening']);

    const openCount = await prisma.runAsPlatform((tx) => tx.platformIncident.count({ where: { checkKey: '__test_fake_check__', status: { not: 'RESOLVED' } } }));
    expect(openCount).toBe(1);
  });

  it('autoResolve closes the open incident for that checkKey, and a later openOrUpdate starts a fresh one', async () => {
    const incidents = app.get(IncidentsService);
    const resolved = await incidents.autoResolve('__test_fake_check__', 'Back to normal');
    expect(resolved?.status).toBe('RESOLVED');
    expect(resolved?.resolvedAt).toBeTruthy();

    // Nothing left open -- a second autoResolve is a no-op, not an error.
    expect(await incidents.autoResolve('__test_fake_check__', 'still fine')).toBeNull();

    const reopened = await incidents.openOrUpdate('__test_fake_check__', 'Fake check issue', 'MINOR', 'Happening again');
    expect(reopened.id).not.toBe(resolved?.id);
    expect(reopened.status).toBe('INVESTIGATING');
  });

  it('POST /system-health/run-checks runs every check and reports how many incidents it opened or resolved', async () => {
    const res = await authed('post', '/api/v1/platform/system-health/run-checks');
    expect(res.status).toBe(201);
    expect(typeof res.body.checked).toBe('number');
    expect(typeof res.body.opened).toBe('number');
    expect(typeof res.body.resolved).toBe('number');
    expect(Array.isArray(res.body.results)).toBe(true);
  });

  it('auto-opened incidents are visible in the regular incidents list, marked SYSTEM', async () => {
    const incidents = app.get(IncidentsService);
    await incidents.openOrUpdate('__test_fake_check__', 'Fake check issue', 'MINOR', 'For list visibility');
    const res = await authed('get', '/api/v1/platform/telemetry/incidents');
    expect(res.status).toBe(200);
    const mine = res.body.find((i: { checkKey: string }) => i.checkKey === '__test_fake_check__');
    expect(mine).toBeTruthy();
    expect(mine.source).toBe('SYSTEM');
    expect(mine.createdById).toBeNull();
  });

  it('requires a signed-in platform user', async () => {
    expect((await request(app.getHttpServer()).get('/api/v1/platform/system-health')).status).toBe(401);
    expect((await request(app.getHttpServer()).post('/api/v1/platform/system-health/run-checks')).status).toBe(401);
  });
});
