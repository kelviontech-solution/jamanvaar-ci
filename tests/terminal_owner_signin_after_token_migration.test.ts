// @vitest-environment jsdom
/**
 * Audit POS-10: after activation, the shared device client moves the stored device token into an httpOnly cookie and
 * removes it from localStorage. KDS/Captain owner sign-in still read localStorage, sent no token, and the cloud's
 * ACTIVATION_REQUIRED answer was shown as "this terminal belongs to a different restaurant".
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EndpointResolver } from '@jamanvaar/sync';

const RESTAURANT = 'rest-1';
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let sentToOwnerLogin: any;
/** What the cloud does: LOGIN_SUCCESS only when this terminal proves itself with its own token. */
function fakeCloud(url: string, init?: RequestInit): Response {
  if (url.endsWith('/devices/me/migrate-token-cookie')) return json({ ok: true });
  if (url.endsWith('/devices/me/token')) return json({ deviceToken: 'tok-1' });
  if (url.endsWith('/tenant-auth/login-owner')) {
    sentToOwnerLogin = JSON.parse(String(init?.body));
    return sentToOwnerLogin.deviceToken === 'tok-1'
      ? json({ status: 'LOGIN_SUCCESS', accessToken: 'a', user: { fullName: 'Owner', role: 'OWNER' }, restaurant: { id: RESTAURANT } })
      : json({ status: 'ACTIVATION_REQUIRED', restaurant: { id: sentToOwnerLogin.restaurantCode === 'JMOTHER' ? 'rest-2' : RESTAURANT } });
  }
  return json({}, 404);
}

const APPS = [
  { app: 'KDS', prefix: 'jamanvaar_kds', load: async () => (await import('../apps/restaurant-system/kds/src/cloud/cloudClient')).kdsOwnerLogin },
  { app: 'CAPTAIN', prefix: 'jamanvaar_captain', load: async () => (await import('../apps/restaurant-system/captain/src/cloud/cloudClient')).captainOwnerLogin },
  { app: 'POS', prefix: 'jamanvaar_pos', load: async () => (await import('../apps/restaurant-system/pos/src/cloud/cloudClient')).posOwnerLogin }
];

describe.each(APPS)('$app owner sign-in on an activated terminal', ({ prefix, load }) => {
  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    sentToOwnerLogin = undefined;
    vi.stubGlobal('__APP_VERSION__', 'test');
    vi.stubGlobal('fetch', vi.fn(async (input: any, init?: RequestInit) => fakeCloud(String(input), init)));
    localStorage.setItem(`${prefix}_restaurant_id`, RESTAURANT);
    localStorage.setItem(`${prefix}_device_id`, 'dev-1');
  });

  it('sends this terminal\'s token even when it is no longer in storage (only in the cookie)', async () => {
    const login = await load();
    const result = await login('JM123', 'pw');
    expect(sentToOwnerLogin.deviceToken).toBe('tok-1');
    expect(result.matchesThisRestaurant).toBe(true);
  });

  it('still refuses another restaurant\'s owner', async () => {
    const login = await load();
    fetchRejectsToken();
    await expect(login('JMOTHER', 'pw')).resolves.toEqual({ matchesThisRestaurant: false });
  });

  it('does not call its own restaurant "different" when the terminal cannot be verified', async () => {
    const login = await load();
    fetchRejectsToken();
    await expect(login('JM123', 'pw')).rejects.toThrow(/could not be verified/);
  });
});

/** The cloud no longer accepts (or can no longer recover) this terminal's token. */
function fetchRejectsToken() {
  vi.stubGlobal('fetch', vi.fn(async (input: any, init?: RequestInit) =>
    String(input).endsWith('/devices/me/token') ? json({}, 401) : fakeCloud(String(input), init)));
}

void EndpointResolver;
