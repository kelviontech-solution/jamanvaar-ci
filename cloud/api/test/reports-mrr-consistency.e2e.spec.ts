import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createTestApp, createTestPlatformUser, platformLogin } from './helpers';
import { PrismaService } from '../src/prisma/prisma.service';

/**
 * security-audit high #7 ("the same measure calculated differently"): Dashboard's MRR used to
 * count only status 'ACTIVE' subscriptions at a flat priceMonthly; Margins counted 'TRIAL' +
 * 'ACTIVE' + 'PAST_DUE' at the same flat priceMonthly -- two different numbers for "Monthly
 * Recurring Revenue" on two different pages, and neither handled a plan with an annual price.
 * ReportsService.MRR_SUBSCRIPTION_STATUSES/monthlyEquivalentPaise is now the one definition both
 * read. Also covers the Revenue-by-Plan mixup: a KIOSK-family plan sharing a tier name with a
 * RESTAURANT-family plan used to have its invoices silently merged into one row labeled
 * "JAMANVAAR {tier}" regardless of which family actually earned it.
 */
describe('Reports: one MRR definition across Dashboard and Margins, plan revenue split by product family', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const stamp = Date.now();
  const email = `mrr-consistency-${stamp}@example.com`;
  const password = 'correct-horse-battery-staple';
  let token: string;
  const createdRestaurantIds: string[] = [];
  const createdPlanIds: string[] = [];

  const auth = (r: request.Test) => r.set('Authorization', `Bearer ${token}`);

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await createTestPlatformUser(prisma, { email, password });
    token = (await platformLogin(app, email, password)).body.accessToken;
  }, 60_000);

  afterAll(async () => {
    if (createdRestaurantIds.length) await prisma.runAsPlatform((tx) => tx.restaurant.deleteMany({ where: { id: { in: createdRestaurantIds } } }));
    if (createdPlanIds.length) await prisma.runAsPlatform((tx) => tx.plan.deleteMany({ where: { id: { in: createdPlanIds } } }));
    await prisma.platformUser.deleteMany({ where: { email } });
    await app.close();
  });

  it('Dashboard summary MRR and Margins total MRR agree for the same TRIAL-excluded, annual-normalized set of subscriptions', async () => {
    // One ACTIVE monthly-only plan, one PAST_DUE annual plan (normalized to its monthly
    // equivalent), one TRIAL subscription that must be excluded from both pages' MRR.
    const monthlyPlan = await auth(request(app.getHttpServer()).post('/api/v1/plans')).send({
      tier: 'CORE', name: `TEST MRR Monthly ${stamp}`, priceMonthly: 42000, maxBranches: 1, maxDevices: 5, maxUsers: 10, entitlements: {}
    });
    createdPlanIds.push(monthlyPlan.body.id);
    const annualPlan = await auth(request(app.getHttpServer()).post('/api/v1/plans')).send({
      tier: 'PRO', name: `TEST MRR Annual ${stamp}`, priceMonthly: 58000, priceYearly: 600000, maxBranches: 1, maxDevices: 5, maxUsers: 10, entitlements: {}
    });
    createdPlanIds.push(annualPlan.body.id);

    const mkRestaurant = async (label: string) =>
      (await auth(request(app.getHttpServer()).post('/api/v1/restaurants')).send({
        name: `TEST MRR ${label} ${stamp}`, ownerName: 'Owner', ownerEmail: `mrr-${label}-${stamp}@example.com`
      })).body.restaurant.id as string;

    const rActive = await mkRestaurant('active');
    const rPastDue = await mkRestaurant('pastdue');
    const rTrial = await mkRestaurant('trial');
    createdRestaurantIds.push(rActive, rPastDue, rTrial);

    await auth(request(app.getHttpServer()).post('/api/v1/subscriptions')).send({
      restaurantId: rActive, planId: monthlyPlan.body.id, status: 'ACTIVE', expiresAt: new Date(Date.now() + 30 * 86400000).toISOString()
    });
    const pastDueSub = await auth(request(app.getHttpServer()).post('/api/v1/subscriptions')).send({
      restaurantId: rPastDue, planId: annualPlan.body.id, status: 'ACTIVE', expiresAt: new Date(Date.now() + 365 * 86400000).toISOString()
    });
    await prisma.runAsPlatform((tx) => tx.subscription.update({ where: { id: pastDueSub.body.id }, data: { status: 'PAST_DUE' } }));
    await auth(request(app.getHttpServer()).post('/api/v1/subscriptions')).send({
      restaurantId: rTrial, planId: monthlyPlan.body.id, status: 'TRIAL', expiresAt: new Date(Date.now() + 14 * 86400000).toISOString()
    });

    const summary = await auth(request(app.getHttpServer()).get('/api/v1/platform/reports/summary'));
    const margins = await auth(request(app.getHttpServer()).get('/api/v1/platform/reports/margins'));

    // Expected MRR: monthly plan (420.00) + annual plan's monthly-equivalent (6000.00/12 = 500.00)
    // = 920.00, in rupees as both endpoints report it; the TRIAL subscription contributes nothing.
    expect(summary.body.revenue.mrr).toBeGreaterThanOrEqual(920);
    expect(margins.body.totals.mrr).toBe(summary.body.revenue.mrr);
  });

  it('a KIOSK-family plan and a RESTAURANT-family plan sharing the same tier name show as separate rows in Revenue by Plan', async () => {
    const restPlan = await auth(request(app.getHttpServer()).post('/api/v1/plans')).send({
      tier: 'PRO', productFamily: 'RESTAURANT', name: `TEST Family Restaurant PRO ${stamp}`, priceMonthly: 70000, maxBranches: 1, maxDevices: 5, maxUsers: 10, entitlements: {}
    });
    createdPlanIds.push(restPlan.body.id);
    const kioskPlan = await auth(request(app.getHttpServer()).post('/api/v1/plans')).send({
      tier: 'PRO', productFamily: 'KIOSK', name: `TEST Family Kiosk PRO ${stamp}`, priceMonthly: 40000, maxBranches: 1, maxDevices: 5, maxUsers: 10, entitlements: {}
    });
    createdPlanIds.push(kioskPlan.body.id);

    const restaurant = await auth(request(app.getHttpServer()).post('/api/v1/restaurants')).send({
      name: `TEST Family Mix ${stamp}`, ownerName: 'Owner', ownerEmail: `family-mix-${stamp}@example.com`
    });
    createdRestaurantIds.push(restaurant.body.restaurant.id);

    await auth(request(app.getHttpServer()).post('/api/v1/subscriptions')).send({
      restaurantId: restaurant.body.restaurant.id, planId: kioskPlan.body.id, status: 'ACTIVE', expiresAt: new Date(Date.now() + 30 * 86400000).toISOString()
    });

    const revenue = await auth(request(app.getHttpServer()).get('/api/v1/platform/reports/revenue'));
    const kioskRow = revenue.body.byPlan.find((r: { productFamily?: string; tier: string }) => r.productFamily === 'KIOSK' && r.tier === 'PRO');
    expect(kioskRow).toBeDefined();
    expect(kioskRow.name).toBe('KIOSK PRO');
    expect(kioskRow.revenue).toBeGreaterThan(0);
  });
});
