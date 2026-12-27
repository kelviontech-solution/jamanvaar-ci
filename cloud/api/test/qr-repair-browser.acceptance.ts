import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page, type Route, type Response as PlaywrightResponse } from 'playwright';
import { createServer, request as proxyRequest, type Server } from 'node:http';
import { existsSync, statSync, createReadStream, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, extname, sep } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createTestApp, createTestPlatformUser, platformLogin, ownerDeviceSession, readFixtureLoginMail } from './helpers';
import { PrismaService } from '../src/prisma/prisma.service';

describe('real QR customer browser acceptance on isolated API', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let server: Server;
  let browser: Browser;
  let page: Page;
  let restaurantId: string;
  let planId: string;
  let qrToken: string;
  let orderId: string;
  let auth: string;
  const stamp = Date.now();
  const email = `repair-browser-${stamp}@example.invalid`;
  const origin = 'http://localhost:5528';
  const root = resolve(__dirname, '../../..');
  const build = process.env.QR_BROWSER_BUILD || resolve(root, '.jamanvaar/repair-build/qr-journey');
  const evidence = process.env.QR_BROWSER_EVIDENCE || resolve(root, '.jamanvaar/repair-browser-journey');
  const platformBuild=process.env.QR_BROWSER_PLATFORM_BUILD;
  const adminBuild=process.env.QR_BROWSER_OWNER_BUILD;
  const ownerEmail=`repair-owner-${stamp}@example.invalid`;
  const ownerPassword='Browser-owner-fixture-'+stamp;
  let activeBranch:string;
  const pageErrors: string[] = [];
  const platform = (method: 'post' | 'get', path: string) => request(app.getHttpServer())[method](path).set('Authorization', `Bearer ${auth}`);
  const required = (response: request.Response, status = 201) => {
    expect(response.status, JSON.stringify(response.body)).toBe(status);
    return response.body;
  };

  beforeAll(async () => {
    if (!existsSync(resolve(build, 'index.html')))
      throw Error('Build .jamanvaar/repair-build/qr-journey with its API origin set to http://localhost:5528 before this acceptance run');
    mkdirSync(evidence, { recursive: true });
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await app.listen(0);
    const port = (app.getHttpServer().address() as AddressInfo).port;
    await createTestPlatformUser(prisma, { email, password: 'isolated-browser-fixture-password' });
    auth = (await platformLogin(app, email, 'isolated-browser-fixture-password')).body.accessToken;
    const rest = required(
      await platform('post', '/api/v1/restaurants').send({
        name: 'Repair Browser Restaurant',
        ownerName: 'Test Owner',
        ownerEmail,ownerPassword,skipInviteEmail:true
      })
    );
    restaurantId = rest.restaurant.id;
    planId = required(
      await platform('post', '/api/v1/plans').send({
        tier: 'PRO',
        name: `Repair Browser ${stamp}`,
        priceMonthly: 10000,
        maxBranches: 3,
        maxDevices: 10,
        maxUsers: 10,
          entitlements: { restaurantAdmin: true, posTerminal: true, qrTableOrdering: true, qrRestaurantPage: true, kotKdsRouting: true }
      })
    ).id;
    required(
      await platform('post', '/api/v1/subscriptions').send({ restaurantId, planId, status: 'ACTIVE', expiresAt: new Date(Date.now() + 86400000).toISOString() })
    );
    const branch = await prisma.runAsTenant(restaurantId, (tx) => tx.branch.findFirstOrThrow({ where: { restaurantId } }));
    activeBranch=branch.id;
    const key = required(
      await platform('post', '/api/v1/activation-keys').send({
        restaurantId,
        allowedDeviceType: 'POS_ADMIN',
        branchId: branch.id,
        expiresAt: new Date(Date.now() + 86400000).toISOString()
      })
    );
    const device = required(await request(app.getHttpServer()).post('/api/v1/activation/redeem').send({ code: key.code, deviceType: 'POS_ADMIN' }));
    const owner = await ownerDeviceSession(prisma, device.deviceToken);
    const admin = (path: string) =>
      request(app.getHttpServer()).post(path).set('Authorization', `Bearer ${device.deviceToken}`).set('x-owner-authorization', owner);
    const push = async (type: string, id: string, payload: Record<string, unknown>) => {
      const result = required(
        await admin('/api/v1/entity-sync/' + type).send({ events: [{ externalId: id, payload: { id, ...payload, updatedAt: new Date().toISOString() } }] })
      );
      expect(result.results[0].status, JSON.stringify(result)).toBe('ok');
    };
    await push('MENU_CATEGORY', 'repair-main', { name: 'Meals', isActive: true, sortOrder: 0 });
    await push('MODIFIER_GROUP', 'repair-bread', {
      name: 'Choose your bread',
      isRequired: true,
      minSelections: 1,
      maxSelections: 1,
      sortOrder: 0,
      options: [{ id: 'repair-roti', groupId: 'repair-bread', name: 'Roti', priceDelta: 0, isAvailable: true, sortOrder: 0 }]
    });
    await push('MENU_ITEM', 'repair-thali', {
      name: 'Repair Thali',
      categoryId: 'repair-main',
      price: 100,
      isAvailable: true,
      dietaryType: 'VEG',
      modifierGroupIds: ['repair-bread'],
      minQuantity: 2,
      maxQuantity: 3
    });
    await push('DINING_TABLE', 'repair-table', { tableNumber: 'R1', capacity: 4, branchId: branch.id, isActive: true });
    required(await admin('/api/v1/menu/publish').send({}));
    const code = required(await admin('/api/v1/restaurant/qr/tables/repair-table/generate').send({ branchId: branch.id }));
    qrToken = code.url.split('/q/')[1];
    server = createServer((req, res) => {
      const pathname = new URL(req.url ?? '/', origin).pathname;
      if (pathname.startsWith('/api/')) {
        const upstream = proxyRequest(
          { hostname: 'localhost', port, method: req.method, path: req.url, headers: { ...req.headers, host: `localhost:${port}` } },
          (response) => {
            res.writeHead(response.statusCode ?? 502, response.headers);
            response.pipe(res);
          }
        );
        upstream.on('error', () => {
          res.writeHead(502);
          res.end();
        });
        req.pipe(upstream);
        return;
      }
      // The QR production app is mounted under /q/, so its absolute asset URLs carry that
      // prefix. Match the deployed mount without serving an HTML fallback as a JS module.
      const assetPath = pathname.replace(/^\/q\/assets\//, '/assets/');
      const owner=adminBuild && pathname.startsWith('/qr/');
      const platformPage=platformBuild && pathname.startsWith('/platform/');
      const directory=owner?adminBuild!:platformPage?platformBuild!:build;
      let file=resolve(directory,'.'+(owner?pathname.slice(3):platformPage?pathname.slice('/platform'.length):assetPath));
      if(!file.startsWith(directory+sep)||!existsSync(file)||!statSync(file).isFile()) file=resolve(directory,owner?'qr.html':'index.html');
      res.setHeader(
        'Content-Type',
        ({ '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg':'image/svg+xml', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.png':'image/png', '.webp':'image/webp' } as Record<string, string>)[extname(file)] ??
          'application/octet-stream'
      );
      createReadStream(file).pipe(res);
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(5528, 'localhost', resolve);
    });
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.on('pageerror', (error: Error) => pageErrors.push(error.message));
  });

  afterAll(async () => {
    if (page) {
      await page.screenshot({ path: resolve(evidence, 'qr-final.png'), fullPage: true }).catch(() => undefined);
      writeFileSync(
        resolve(evidence, 'browser-observations.json'),
        JSON.stringify({ scope: 'Actual customer QR browser with isolated real API; no live online money or physical devices', pageErrors }, null, 2)
      );
    }
    await browser?.close();
    if (server?.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (prisma) {
      if (restaurantId) await prisma.runAsPlatform((tx) => tx.restaurant.delete({ where: { id: restaurantId } }));
      if (planId) await prisma.runAsPlatform((tx) => tx.plan.delete({ where: { id: planId } }));
      await prisma.platformUser.deleteMany({ where: { email } });
    }
    await app?.close();
  });

  it.runIf(!!platformBuild)('reviews branch readiness and previews a package via platform login and test email', async()=>{
    const consolePage=await browser.newPage({viewport:{width:1600,height:1000}});
    const errors:string[]=[];
    consolePage.on('pageerror',e=>errors.push(e.message));
    consolePage.setDefaultTimeout(15000);
    try {
      await consolePage.goto(origin+'/platform/login',{waitUntil:'domcontentloaded'});
      await consolePage.locator('input[type=email]').fill(email);
      await consolePage.locator('input[type=password]').fill('isolated-browser-fixture-password');
      await consolePage.locator('button[type=submit]').click();
      const input=consolePage.getByPlaceholder('123456');
      await input.waitFor();
      await input.fill(readFixtureLoginMail(email));
      await consolePage.locator('button[type=submit]').click();
      await consolePage.waitForURL(url=>!url.pathname.endsWith('/login'),{waitUntil:'domcontentloaded'});
      await consolePage.goto(origin+'/platform/qr-ordering',{waitUntil:'domcontentloaded'});
      await consolePage.getByPlaceholder(/Search restaurant, branch/).fill('Repair Browser Restaurant');
      const row=consolePage.getByRole('row').filter({hasText:'Repair Browser Restaurant'}).first();
      await row.getByRole('button',{name:'Review setup'}).click();
      await consolePage.getByText('Branch launch checks',{exact:true}).waitFor();
      await consolePage.getByText('Order destination',{exact:false}).first().waitFor();
      await consolePage.screenshot({path:resolve(evidence,'platform-branch.png')});
      await consolePage.getByRole('button',{name:'Manage QR settings'}).click();
      const add=consolePage.getByRole('button',{name:/Add [0-9]+ to draft/}).first();
      await add.click();
      await consolePage.getByText('Undo package',{exact:true}).click();
      await add.click();
      await consolePage.getByText('Undo package',{exact:true}).waitFor();
      await consolePage.screenshot({path:resolve(evidence,'platform-packages.png')});
      await consolePage.getByRole('button',{name:'Discard changes'}).click();
      expect(errors).toEqual([]);
    } finally {
      await consolePage.close();
    }
  });

  it.runIf(!!adminBuild)('lets a new restaurant owner set up tables and return to the inline guide',async()=>{
    const activation=required(await platform('post','/api/v1/activation-keys').send({
      restaurantId,allowedDeviceType:'POS_ADMIN',branchId:activeBranch,expiresAt:new Date(Date.now()+86400000).toISOString()
    }));
    const admin=await browser.newPage({viewport:{width:1440,height:980}});
    admin.setDefaultTimeout(12000);
    const errors:string[]=[];
    admin.on('pageerror',e=>errors.push(e.message));
    try{
      await admin.goto(origin+'/qr/activate/');
      await admin.locator('input[autocomplete=username]').fill(ownerEmail);
      await admin.locator('input[autocomplete=current-password]').fill(ownerPassword);
      await admin.getByLabel('Management activation key').fill(activation.code);
      await admin.getByRole('button',{name:'Sign in & activate'}).click();
      await admin.waitForURL('**/qr/admin/**');
      await admin.getByRole('button',{name:'Setup guide',exact:true}).first().click();
      await admin.getByRole('button',{name:'Start guided setup'}).click();
      await admin.getByRole('heading',{name:'Check the guest menu'}).waitFor();
      await admin.getByText('Jump to a step',{exact:true}).click();
      await admin.getByRole('button',{name:/Connect tables/}).click();
      await admin.getByRole('button',{name:'Add table',exact:true}).waitFor();
      await admin.getByRole('button',{name:'Add table',exact:true}).click();
      await admin.getByLabel('Table number or name').fill('A01');
      await admin.getByLabel('Number of tables').fill('2');
      await admin.getByRole('button',{name:'Add 2 tables'}).click();
      await admin.getByRole('button',{name:'Generate selected QR codes (2)'}).waitFor();
      await admin.locator('.qg-tables').scrollIntoViewIfNeeded();
      await admin.screenshot({path:resolve(evidence,'owner-tables.png'),animations:'disabled'});
      await admin.getByText('Guest preview',{exact:true}).click();
      await admin.getByRole('button',{name:'Add Repair Thali'}).first().click();
      await admin.getByText('Review practice cart (1)').click();
      await admin.getByText('Confirm practice order (1)').click();
      await admin.getByText('Simulate kitchen handoff').click();
      await admin.getByText('Mark practice ticket ready').click();
      await admin.getByText('Complete practice service').click();
      await admin.getByText('Practice complete').waitFor();
      expect(await prisma.runAsTenant(restaurantId,tx=>tx.syncedOrder.count({where:{restaurantId,source:'QR'}}))).toBe(0);
      await admin.getByRole('button',{name:'All steps',exact:true}).first().click();
      await admin.getByRole('button',{name:'Start guided setup'}).waitFor();
      await admin.screenshot({path:resolve(evidence,'owner-guide.png')});
      await admin.setViewportSize({width:390,height:844});
      await admin.waitForFunction(()=>document.querySelector('#qr-admin-sidebar')!.getBoundingClientRect().right<=1);
      await admin.screenshot({path:resolve(evidence,'owner-mobile.png'),animations:'disabled'});
      await admin.getByRole('button',{name:'Start guided setup'}).click();
      await admin.getByRole('heading',{name:'Check the guest menu'}).waitFor();
      await admin.getByText('Guest preview',{exact:true}).click();
      await admin.locator('.qg-mobile-preview').scrollIntoViewIfNeeded();
      await admin.screenshot({path:resolve(evidence,'owner-mobile-preview.png'),animations:'disabled'});
      await admin.getByRole('button',{name:'All steps',exact:true}).first().click();
      expect(await admin.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
      await admin.setViewportSize({width:1440,height:980});
      await admin.getByRole('button',{name:/^Website Entrance/}).click();
      await admin.getByRole('button',{name:'Start guided setup'}).click();
      await admin.getByText('Edit this preview',{exact:true}).click();
      await admin.getByLabel('Website title',{exact:true}).fill('Garden Cafe');
      await admin.locator('.qpb-device').getByText('Garden Cafe',{exact:true}).first().waitFor();
      await admin.locator('.qpb-quick-edit').evaluate(el=>el.scrollIntoView({block:'start'}));
      await admin.screenshot({path:resolve(evidence,'owner-website.png'),animations:'disabled'});
      expect(errors).toEqual([]);
    }catch(e){
      console.log('Owner page errors',errors,'alerts',await admin.getByRole('alert').allTextContents());
      throw e;
    }finally{await admin.close();}
  });

  it('enforces required bread and configured minimum before creating a cart line', async () => {
    await page.goto(`${origin}/q/${qrToken}`);
    await page.getByRole('button', { name: 'Add Repair Thali', exact: true }).waitFor();
    await page.getByRole('searchbox',{name:'Search the menu'}).fill('no matches here');
    await page.getByRole('button',{name:'Clear all filters'}).click();
    await page.waitForFunction(()=>Array.from(document.querySelectorAll<HTMLImageElement>('.top img,.items img')).every(img=>img.complete && img.naturalWidth>0), undefined, {timeout:8000});
    await page.screenshot({path:resolve(evidence,'menu.png'),fullPage:true});
    await page.getByRole('button', { name: 'Add Repair Thali', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Repair Thali', exact: true });
    expect(await dialog.getByRole('button', { name: /^Choose / }).isDisabled()).toBe(true);
    expect(await dialog.getByRole('button', { name: 'Fewer', exact: true }).isDisabled()).toBe(true);
    await dialog.getByRole('button', { name: 'More', exact: true }).click();
    expect(await dialog.getByRole('button', { name: 'More', exact: true }).isDisabled()).toBe(true);
    await dialog.getByRole('button', { name: 'Fewer', exact: true }).click();
    await dialog.getByText('Roti', { exact: true }).click();
    await dialog.getByRole('button', { name: /^Add 2/ }).click();
    await page.getByText('2 in cart',{exact:true}).waitFor();
    await page.getByRole('button', { name: /View Cart/ }).click();
    await page.screenshot({path:resolve(evidence,'cart.png'),fullPage:true});
    await page.getByRole('button', { name: 'Checkout', exact: true }).click();
  });
  it('preserves guest details when reviewing the cart and returning to checkout', async () => {
    await page.screenshot({path:resolve(evidence,'checkout.png'),fullPage:true});
    await page.getByPlaceholder('How should we call you?').fill('Browser Guest');
    await page.getByPlaceholder('Your mobile number').fill('9876543210');
    await page.getByPlaceholder('Any special requests?').fill('Keep these instructions');
    await page.getByRole('button', { name: /^← Cart$/ }).click();
    await page.getByRole('button', { name: 'Checkout', exact: true }).click();
    expect(await page.getByPlaceholder('How should we call you?').inputValue()).toBe('Browser Guest');
    expect(await page.getByPlaceholder('Your mobile number').inputValue()).toBe('9876543210');
    expect(await page.getByPlaceholder('Any special requests?').inputValue()).toBe('Keep these instructions');
  });
  it('recovers a real quote after an injected price-check outage without losing the cart', async () => {
    await page.route('**/api/v1/public/qr/*/quote', (route: Route) =>
      route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ message: 'Temporary acceptance-test quote outage' }) })
    );
    await page.getByRole('button', { name: /^← Cart$/ }).click();
    await page.getByRole('button', { name: 'Retry price check', exact: true }).waitFor();
    expect(await page.getByRole('button', { name: 'Checkout', exact: true }).isDisabled()).toBe(true);
    await page.unroute('**/api/v1/public/qr/*/quote');
    await page.getByRole('button', { name: 'Retry price check', exact: true }).click();
    await page.getByRole('button', { name: 'Checkout', exact: true }).click();
    expect(await page.getByPlaceholder('How should we call you?').inputValue()).toBe('Browser Guest');
  });
  it('places exactly one valid counter order, retains instructions and restores its status after reload', async () => {
    const response = page.waitForResponse((response: PlaywrightResponse) => response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith('/orders'));
    await page.getByRole('button', { name: /^Place order/ }).click();
    const placed = await response;
    expect(placed.status()).toBe(201);
    const body = await placed.json();
    orderId = body.publicOrderId;
    expect(body.paymentStatus).not.toBe('SUCCESS');
    const orders = await prisma.runAsTenant(restaurantId, (tx) => tx.syncedOrder.findMany({ where: { restaurantId, publicOrderId: orderId } }));
    expect(orders).toHaveLength(1);
    expect(orders[0]).toMatchObject({ source: 'QR', paymentStatus: 'PENDING' });
    const items = orders[0].items as Array<{ quantity: number; modifiers: string[] }>;
    expect(items[0].quantity).toBe(2);
    expect(JSON.stringify(orders[0])).toContain('Roti');
    expect(JSON.stringify(orders[0])).toContain('Keep these instructions');
    await page.reload();
    await page.getByText(body.orderNumber, { exact: true }).first().waitFor();
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 2)).toBe(false);
    expect(pageErrors).toEqual([]);
  });
  it('shows ready and completed after real KDS transitions without falsely marking the bill paid', async () => {
    const order = await prisma.runAsTenant(restaurantId, tx => tx.syncedOrder.findUniqueOrThrow({ where: { publicOrderId: orderId } }));
    const key = required(await platform('post', '/api/v1/activation-keys').send({ restaurantId, branchId: order.branchId, allowedDeviceType: 'KDS', expiresAt: new Date(Date.now() + 86400000).toISOString() }));
    const device = required(await request(app.getHttpServer()).post('/api/v1/activation/redeem').send({ code: key.code, deviceType: 'KDS' }));
    const kds = (method: 'get' | 'post', path: string) => request(app.getHttpServer())[method](path).set('Authorization', `Bearer ${device.deviceToken}`);
    const pull = required(await kds('get', '/api/v1/orders/sync?afterSeq=0'), 200);
    const remote = pull.orders.find((candidate: { externalOrderId: string }) => candidate.externalOrderId === order.externalOrderId);
    expect(remote).toBeDefined();
    const wire = Object.fromEntries(Object.entries(remote).filter(([, value]) => value !== null));
    const ready = { ...wire, status: 'READY', updatedAt: new Date().toISOString(), items: remote.items.map((item: Record<string, unknown>) => ({ ...item, kitchenStatus: 'READY' })) };
    expect(required(await kds('post', '/api/v1/orders/sync').send({ events: [ready] })).results[0].status).toBe('ok');
    await page.getByRole('heading', { name: 'Your order is ready', exact: true }).waitFor();
    const served = { ...ready, status: 'COMPLETED', updatedAt: new Date().toISOString(), items: ready.items.map((item: Record<string, unknown>) => ({ ...item, kitchenStatus: 'SERVED' })) };
    expect(required(await kds('post', '/api/v1/orders/sync').send({ events: [served] })).results[0].status).toBe('ok');
    await page.getByRole('heading', { name: 'Order completed', exact: true }).waitFor();
    const completed = await prisma.runAsTenant(restaurantId, tx => tx.syncedOrder.findUniqueOrThrow({ where: { id: order.id } }));
    expect(completed).toMatchObject({ status: 'COMPLETED', paymentStatus: 'PENDING' });
    expect(pageErrors).toEqual([]);
  });
});
