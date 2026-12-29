import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { createTestApp, createTestPlatformUser, platformLogin } from './helpers';
import { PrismaService } from '../src/prisma/prisma.service';
import { ActivationKeysService } from '../src/modules/activation-keys/activation-keys.service';

describe('One shared first password and personal Restaurant Admin sessions', () => {
  let app: INestApplication, prisma: PrismaService, platformToken: string, planId: string;
  const stamp=Date.now(), email=`onboarding-platform-${stamp}@example.invalid`, restaurants:string[]=[];
  const phone='9876543210', password='Owner!Setup48-ChoiceX';let serial=0;
  const api=(method:'get'|'post'|'patch',route:string)=>request(app.getHttpServer())[method]('/api/v1/'+route);
  const platform=(route:string,body:any)=>api('post',route).set('Authorization','Bearer '+platformToken).send(body);
  beforeAll(async()=>{
    app=await createTestApp();prisma=app.get(PrismaService);
    await createTestPlatformUser(prisma,{email,password:'Platform!Test48-ChoiceX'});
    platformToken=(await platformLogin(app,email,'Platform!Test48-ChoiceX')).body.accessToken;
    const plan=await platform('plans',{tier:'PRO',name:`TEST Owner setup ${stamp}`,priceMonthly:700000,maxBranches:5,maxDevices:30,maxUsers:20,entitlements:{posTerminal:true,captainApp:true}});expect(plan.status).toBe(201);planId=plan.body.id;
  });
  afterAll(async()=>{
    await prisma.runAsPlatform(async tx=>{await tx.restaurant.deleteMany({where:{id:{in:restaurants}}});if(planId)await tx.plan.delete({where:{id:planId}});});
    await prisma.platformUser.deleteMany({where:{email}});await app.close();
  });
  async function fixture(){
    const ownerEmail=`owner-setup-${stamp}-${++serial}@example.invalid`;
    const r=await platform('restaurants',{name:`TEST Owner setup ${stamp}-${serial}`,ownerName:'Test Owner',ownerEmail,ownerPhone:phone,usePhoneAsInitialPassword:true,skipInviteEmail:true});expect(r.status).toBe(201);
    const id=r.body.restaurant.id,code=r.body.restaurant.restaurantCode;restaurants.push(id);
    const sub=await platform('subscriptions',{restaurantId:id,planId,status:'ACTIVE',expiresAt:new Date(Date.now()+30*86400000).toISOString(),applications:['POS','POS_ADMIN','CAPTAIN','KDS','KIOSK','KIOSK_ADMIN']});expect(sub.status).toBe(201);
    return{id,code,email:ownerEmail};
  }
  async function key(r:{id:string},type:string){const k=await platform('activation-keys',{restaurantId:r.id,allowedDeviceType:type,expiresAt:new Date(Date.now()+86400000).toISOString()});expect(k.status).toBe(201);return k.body;}
  const login=(r:{code:string},type:string,pw=phone,identifier=r.code,extra={})=>api('post','tenant-auth/login-owner').send({restaurantCode:identifier,password:pw,deviceType:type,...extra});
  const activate=(type:string,code:string,session:string)=>type==='POS_ADMIN'
    ?api('post','tenant-auth/activate-device').send({activationKey:code,activationSessionToken:session,deviceType:type})
    :api('post','activation/redeem').send({code,deviceType:type,activationSessionToken:session});
  async function readyAdmin(){
    const r=await fixture(),k=await key(r,'POS_ADMIN'),l=await login(r,'POS_ADMIN');
    const challenge=await activate('POS_ADMIN',k.code,l.body.activationSessionToken);expect(challenge.body.status).toBe('PASSWORD_CHANGE_REQUIRED');
    const changed=await api('post','tenant-auth/complete-first-login').send({setupToken:challenge.body.setupToken,newPassword:password});expect(changed.status).toBe(200);
    const activated=await activate('POS_ADMIN',k.code,changed.body.activationSessionToken);expect(activated.status).toBe(200);
    return{...r,key:k,activated:activated.body};
  }
  it.each(['POS','KDS','CAPTAIN','KIOSK','POS_ADMIN'])('first entry through %s changes the password only once for the account',async(type)=>{
    const r=await fixture(),k=await key(r,type);const l=await login(r,type,phone,r.email.toUpperCase());expect(l.body.status).toBe('ACTIVATION_REQUIRED');
    const challenge=await activate(type,k.code,l.body.activationSessionToken);expect(challenge.body.status).toBe('PASSWORD_CHANGE_REQUIRED');expect(challenge.body.accessToken).toBeUndefined();expect(challenge.body.deviceToken).toBeUndefined();expect(challenge.headers['set-cookie']).toBeUndefined();
    expect(await prisma.runAsPlatform(tx=>tx.device.count({where:{restaurantId:r.id}}))).toBe(0);
    expect((await prisma.runAsPlatform(tx=>tx.activationKey.findUnique({where:{id:k.id}})))?.status).toBe('ACTIVE');
    const change=await api('post','tenant-auth/complete-first-login').send({setupToken:challenge.body.setupToken,newPassword:password});expect(change.status).toBe(200);
    if(type==='POS_ADMIN')expect((await activate(type,k.code,l.body.activationSessionToken)).status).toBe(401);
    expect((await activate(type,k.code,change.body.activationSessionToken)).status).toBe(type==='POS_ADMIN'?200:201);
    expect((await login(r,'KDS',phone)).status).toBe(401);
    expect((await login(r,'KDS',password,r.email)).body.status).toBe('ACTIVATION_REQUIRED');
    const user=await prisma.runAsPlatform(tx=>tx.user.findFirst({where:{restaurantId:r.id,role:'OWNER'}}));expect(user?.mustChangePassword).toBe(false);expect(user?.firstLoginChallengeHash).toBeNull();
    expect((await api('post','tenant-auth/complete-first-login').send({setupToken:challenge.body.setupToken,newPassword:'Different!New48Password'})).status).toBe(401);
  });
  it('the temporary phone password cannot mint a direct API session',async()=>{
    const r=await fixture();const result=await api('post','tenant-auth/login-owner').send({restaurantCode:r.code,password:phone});expect(result.status).toBe(403);expect(result.body.accessToken).toBeUndefined();
    const emailLogin=await api('post','tenant-auth/login').send({email:r.email,password:phone});expect(emailLogin.status).toBe(403);
  });
  it('a key alone cannot bypass first-time owner credential verification',async()=>{
    const r=await fixture(),k=await key(r,'POS');const result=await api('post','activation/redeem').send({code:k.code,deviceType:'POS'});expect(result.status).toBe(401);
    expect(await prisma.runAsPlatform(tx=>tx.device.count({where:{restaurantId:r.id}}))).toBe(0);
  });
  it('a different restaurant owner proof cannot authorize the password change',async()=>{
    const a=await fixture(),b=await fixture(),k=await key(a,'POS'),l=await login(b,'POS');expect((await activate('POS',k.code,l.body.activationSessionToken)).status).toBe(401);
  });
  it('weak passwords do not consume the setup or activation key',async()=>{
    const r=await fixture(),k=await key(r,'POS'),l=await login(r,'POS'),c=await activate('POS',k.code,l.body.activationSessionToken);
    expect((await api('post','tenant-auth/complete-first-login').send({setupToken:c.body.setupToken,newPassword:phone})).status).toBe(400);
    expect((await prisma.runAsPlatform(tx=>tx.user.findFirst({where:{restaurantId:r.id}})))?.mustChangePassword).toBe(true);
    expect((await prisma.runAsPlatform(tx=>tx.activationKey.findUnique({where:{id:k.id}})))?.status).toBe('ACTIVE');
  });
  it('parallel password submissions have exactly one winner',async()=>{
    const r=await fixture(),k=await key(r,'POS'),l=await login(r,'POS'),c=await activate('POS',k.code,l.body.activationSessionToken);
    const results=await Promise.all([1,2].map(()=>api('post','tenant-auth/complete-first-login').send({setupToken:c.body.setupToken,newPassword:password})));expect(results.map(x=>x.status).sort()).toEqual([200,401]);
  });
  it('revoking the key invalidates an outstanding first-password challenge',async()=>{
    const r=await fixture(),k=await key(r,'POS'),l=await login(r,'POS'),c=await activate('POS',k.code,l.body.activationSessionToken);
    await prisma.runAsPlatform(tx=>tx.activationKey.update({where:{id:k.id},data:{status:'REVOKED'}}));
    expect((await api('post','tenant-auth/complete-first-login').send({setupToken:c.body.setupToken,newPassword:password})).status).toBe(401);
  });
  it('Restaurant Admin activation is shared across new browsers, but credentials are not shared',async()=>{
    const r=await readyAdmin();const a=await login(r,'POS_ADMIN',password,r.email,{returnRefreshToken:true}),b=await login(r,'POS_ADMIN',password,r.code,{returnRefreshToken:true});
    expect(a.body.status).toBe('LOGIN_SUCCESS');expect(b.body.status).toBe('LOGIN_SUCCESS');expect(a.body.deviceId).not.toBe(b.body.deviceId);expect(a.body.deviceToken).not.toBe(b.body.deviceToken);
    expect(await prisma.runAsPlatform(tx=>tx.activationKey.count({where:{restaurantId:r.id}}))).toBe(1);
    expect((await api('get','tenant/me').set('Authorization','Bearer '+a.body.accessToken)).status).toBe(200);
  });
  it('a personal Admin device token alone cannot access device APIs',async()=>{
    const r=await readyAdmin();const a=await login(r,'POS_ADMIN',password);
    expect((await api('get','entity-sync/MENU_ITEM').set('Authorization','Bearer '+a.body.deviceToken)).status).toBe(401);
  });
  it('logout revokes this Admin browser immediately while another browser remains signed in',async()=>{
    const r=await readyAdmin(),a=await login(r,'POS_ADMIN',password,r.code,{returnRefreshToken:true}),b=await login(r,'POS_ADMIN',password,r.code,{returnRefreshToken:true});
    const logout=await api('post','tenant-auth/logout').set('Authorization','Bearer '+a.body.accessToken).set('x-refresh-transport','body').send({refreshToken:a.body.refreshToken});expect(logout.status).toBe(200);
    expect((await api('get','tenant/me').set('Authorization','Bearer '+a.body.accessToken)).status).toBe(401);
    expect((await api('get','tenant/me').set('Authorization','Bearer '+b.body.accessToken)).status).toBe(200);
  });
  it('background refresh cannot extend the seven-day inactivity deadline',async()=>{
    const r=await readyAdmin(),a=await login(r,'POS_ADMIN',password,r.code,{returnRefreshToken:true});
    const refreshed=await api('post','tenant-auth/refresh').set('x-refresh-transport','body').send({refreshToken:a.body.refreshToken});expect(refreshed.status).toBe(200);expect(refreshed.body.refreshTokenExpiresAt).toBe(a.body.refreshTokenExpiresAt);
  });
  it('active Admin refresh renews inactivity and does not apply the terminal 12-hour cap',async()=>{
    const r=await readyAdmin(),a=await login(r,'POS_ADMIN',password,r.code,{returnRefreshToken:true});
    const user=await prisma.runAsPlatform(tx=>tx.user.findFirstOrThrow({where:{restaurantId:r.id,role:'OWNER'}}));
    await prisma.runAsPlatform(tx=>tx.tenantRefreshToken.updateMany({where:{userId:user.id,revokedAt:null},data:{sessionStartedAt:new Date(Date.now()-13*3600000),expiresAt:new Date(Date.now()+86400000)}}));
    const refreshed=await api('post','tenant-auth/refresh').set('x-refresh-transport','body').set('x-admin-user-active','1').send({refreshToken:a.body.refreshToken});expect(refreshed.status).toBe(200);expect(new Date(refreshed.body.refreshTokenExpiresAt).getTime()).toBeGreaterThan(Date.now()+6.99*86400000);
  });
  it('an expired personal Admin session cannot be revived by background refresh',async()=>{
    const r=await readyAdmin(),a=await login(r,'POS_ADMIN',password,r.code,{returnRefreshToken:true});
    await prisma.runAsPlatform(tx=>tx.tenantRefreshToken.updateMany({where:{deviceId:a.body.deviceId,revokedAt:null},data:{expiresAt:new Date(Date.now()-1000)}}));
    expect((await api('post','tenant-auth/refresh').set('x-refresh-transport','body').set('x-admin-user-active','1').send({refreshToken:a.body.refreshToken})).status).toBe(401);
    expect((await api('get','tenant/me').set('Authorization','Bearer '+a.body.accessToken)).status).toBe(401);
  });
  it('revoking the restaurant management grant also revokes personal Admin browsers',async()=>{
    const r=await readyAdmin(),a=await login(r,'POS_ADMIN',password);const actor=await prisma.platformUser.findUniqueOrThrow({where:{email}});
    await app.get(ActivationKeysService).revoke(r.key.id,actor);
    expect((await api('get','tenant/me').set('Authorization','Bearer '+a.body.accessToken)).status).toBe(401);
    expect((await login(r,'POS_ADMIN',password)).body.status).toBe('ACTIVATION_REQUIRED');
  });
  it.each(['POS','ANY'])('a %s key cannot unlock Restaurant Admin',async(type)=>{
    const r=await fixture(),k=await key(r,type),l=await login(r,'POS_ADMIN');
    expect((await activate('POS_ADMIN',k.code,l.body.activationSessionToken)).status).toBe(400);
  });
  it('Admin keys do not expire, but terminal keys retain their expiry',async()=>{
    const r=await fixture(),admin=await key(r,'POS_ADMIN'),terminal=await key(r,'POS');expect(admin.neverExpires).toBe(true);expect(terminal.neverExpires).toBe(false);
    await prisma.runAsPlatform(tx=>tx.activationKey.updateMany({where:{id:{in:[admin.id,terminal.id]}},data:{expiresAt:new Date(Date.now()-1000)}}));
    await app.get(ActivationKeysService).expireDueKeys();
    expect((await prisma.runAsPlatform(tx=>tx.activationKey.findUnique({where:{id:admin.id}})))?.status).toBe('ACTIVE');
    expect((await prisma.runAsPlatform(tx=>tx.activationKey.findUnique({where:{id:terminal.id}})))?.status).toBe('EXPIRED');
    const l=await login(r,'POS_ADMIN');expect((await activate('POS_ADMIN',admin.code,l.body.activationSessionToken)).body.status).toBe('PASSWORD_CHANGE_REQUIRED');
    const p=await login(r,'POS');expect((await activate('POS',terminal.code,p.body.activationSessionToken)).status).toBe(410);
  });
  it('a replaced or expired setup challenge cannot change the password',async()=>{
    const r=await fixture(),k=await key(r,'POS'),l=await login(r,'POS');const a=await activate('POS',k.code,l.body.activationSessionToken),b=await activate('POS',k.code,l.body.activationSessionToken);
    expect((await api('post','tenant-auth/complete-first-login').send({setupToken:a.body.setupToken,newPassword:password})).status).toBe(401);
    await prisma.runAsPlatform(tx=>tx.user.updateMany({where:{restaurantId:r.id},data:{firstLoginChallengeExpiresAt:new Date(Date.now()-1000)}}));
    expect((await api('post','tenant-auth/complete-first-login').send({setupToken:b.body.setupToken,newPassword:password})).status).toBe(401);
  });
  it('one Admin browser cannot pair its device token with another browser session',async()=>{
    const r=await readyAdmin(),a=await login(r,'POS_ADMIN',password),b=await login(r,'POS_ADMIN',password);
    expect((await api('get','entity-sync/MENU_ITEM').set('Authorization','Bearer '+a.body.deviceToken).set('x-owner-authorization',b.body.accessToken)).status).toBe(401);
  });
  it('a STAFF account cannot use the Admin account activation grant',async()=>{
    const r=await readyAdmin();await prisma.runAsPlatform(tx=>tx.user.updateMany({where:{restaurantId:r.id,role:'OWNER'},data:{role:'STAFF'}}));
    expect((await api('post','tenant-auth/login').send({email:r.email,password,deviceType:'POS_ADMIN'})).status).toBe(403);
  });
  it('expiring one inactive Admin browser does not sign out an active browser',async()=>{
    const r=await readyAdmin(),a=await login(r,'POS_ADMIN',password,r.code,{returnRefreshToken:true}),b=await login(r,'POS_ADMIN',password,r.code,{returnRefreshToken:true});
    await prisma.runAsPlatform(tx=>tx.tenantRefreshToken.updateMany({where:{deviceId:a.body.deviceId,revokedAt:null},data:{expiresAt:new Date(Date.now()-1000)}}));
    expect((await api('post','tenant-auth/refresh').set('x-refresh-transport','body').send({refreshToken:a.body.refreshToken})).status).toBe(401);
    expect((await api('get','tenant/me').set('Authorization','Bearer '+b.body.accessToken)).status).toBe(200);
  });
  it('an audited Admin-key reactivation restores sign-in without reviving old sessions or exposing the key in audits',async()=>{
    const r=await readyAdmin(),a=await login(r,'POS_ADMIN',password);const actor=await prisma.platformUser.findUniqueOrThrow({where:{email}});
    await app.get(ActivationKeysService).revoke(r.key.id,actor);await app.get(ActivationKeysService).reactivate(r.key.id,actor);
    expect((await api('get','tenant/me').set('Authorization','Bearer '+a.body.accessToken)).status).toBe(401);
    expect((await login(r,'POS_ADMIN',password)).body.status).toBe('LOGIN_SUCCESS');
    const audit=await prisma.auditLog.findFirstOrThrow({where:{restaurantId:r.id,action:'ACTIVATION_KEY_REACTIVATED'}});expect((audit.details as any).code).toBeUndefined();expect((audit.details as any).codeLast4).toBe(r.key.code.slice(-4));
  });
  it('Admin and terminal owner sessions keep separate cookies in the same browser',async()=>{
    const r=await readyAdmin(),agent=request.agent(app.getHttpServer());
    const admin=await agent.post('/api/v1/tenant-auth/login-owner').send({restaurantCode:r.code,password,deviceType:'POS_ADMIN'});expect(admin.status).toBe(200);
    expect(admin.headers['set-cookie'].some((c:string)=>c.startsWith('jamanvaar_admin_refresh='))).toBe(true);
    const k=await key(r,'POS'),terminal=await api('post','activation/redeem').send({code:k.code,deviceType:'POS'});expect(terminal.status).toBe(201);
    const terminalLogin=await agent.post('/api/v1/tenant-auth/login-owner').send({restaurantCode:r.code,password,deviceType:'POS',deviceId:terminal.body.device.id,deviceToken:terminal.body.deviceToken});expect(terminalLogin.status).toBe(200);
    expect(terminalLogin.headers['set-cookie'].some((c:string)=>c.startsWith('jamanvaar_tenant_refresh='))).toBe(true);
    const refreshed=await agent.post('/api/v1/tenant-auth/refresh').set('x-admin-session','1').set('x-admin-user-active','1').send({});expect(refreshed.status).toBe(200);
    const claims=JSON.parse(Buffer.from(refreshed.body.accessToken.split('.')[1],'base64url').toString());expect(claims.did).toBe(admin.body.deviceId);expect(claims.asid).toBeDefined();
    const terminalRefresh=await agent.post('/api/v1/tenant-auth/refresh').send({});expect(terminalRefresh.status).toBe(200);expect(JSON.parse(Buffer.from(terminalRefresh.body.accessToken.split('.')[1],'base64url').toString()).did).toBe(terminal.body.device.id);
    const logout=await agent.post('/api/v1/tenant-auth/logout').set('x-admin-session','1').set('Authorization','Bearer '+refreshed.body.accessToken).send({});expect(logout.status).toBe(200);
    expect((await agent.post('/api/v1/tenant-auth/refresh').set('x-admin-session','1').send({})).status).toBe(401);
    expect((await agent.post('/api/v1/tenant-auth/refresh').send({})).status).toBe(200);
  });
  it('a default-password sign-in proof cannot mint an owner session after that password is changed',async()=>{
    const r=await fixture(),k=await key(r,'POS'),l=await login(r,'POS'),c=await activate('POS',k.code,l.body.activationSessionToken);
    const changed=await api('post','tenant-auth/complete-first-login').send({setupToken:c.body.setupToken,newPassword:password});expect(changed.status).toBe(200);
    const stale=await api('post','tenant-auth/activate-device').send({activationSessionToken:l.body.activationSessionToken,activationKey:k.code,deviceType:'POS'});expect(stale.status).toBe(401);
    const current=await api('post','tenant-auth/activate-device').send({activationSessionToken:changed.body.activationSessionToken,activationKey:k.code,deviceType:'POS'});expect(current.status).toBe(200);
  });
  it('a management key cannot mint an indefinitely authorized Admin device on the public key-only route',async()=>{
    const r=await readyAdmin(),k=await key(r,'POS_ADMIN');const before=await prisma.runAsPlatform(tx=>tx.device.count({where:{restaurantId:r.id}}));
    expect((await api('post','activation/redeem').send({code:k.code,deviceType:'POS_ADMIN'})).status).toBe(400);
    expect(await prisma.runAsPlatform(tx=>tx.device.count({where:{restaurantId:r.id}}))).toBe(before);
  });
  it('an ambiguous registered email requires Jaman ID and cannot select an arbitrary restaurant',async()=>{
    const a=await fixture(),b=await fixture();
    await prisma.runAsPlatform(tx=>tx.user.updateMany({where:{restaurantId:b.id,role:'OWNER'},data:{email:a.email}}));
    const ambiguous=await login(a,'POS',phone,a.email);
    expect(ambiguous.status).toBe(400);expect(ambiguous.body.accessToken).toBeUndefined();expect(ambiguous.body.activationSessionToken).toBeUndefined();
    expect((await login(a,'POS')).body.status).toBe('ACTIVATION_REQUIRED');
    expect((await login(b,'POS')).body.status).toBe('ACTIVATION_REQUIRED');
  });
});
