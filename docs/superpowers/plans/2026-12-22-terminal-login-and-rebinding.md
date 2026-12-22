# Terminal login & re-binding Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give every terminal app (POS, KDS, Captain, Kiosk) the same owner/manager
ID+password escape hatch `pos-admin` already has, plus a self-service way — locally on
the terminal and centrally from `pos-admin` — to release a terminal from its current
restaurant so a different restaurant can claim it with a fresh activation key, with no
reinstall and no way for a party without rights over the *current* binding to take it
over.

**Architecture:** Reuses the existing `tenant-auth` login/activate-device endpoints
unchanged (they already take a `deviceType` parameter and already work for any device
type), adds one new pair of tenant-scoped endpoints for listing/releasing a
restaurant's own devices (mirroring the existing Super-Admin-only
`DevicesService.revoke()`), and wires the existing, already-present
`resetTerminal()` + `DeviceGate.onIdentityInvalid()` machinery in each app to a release
the user actually asked for instead of only one the cloud detected after the fact.

**Tech Stack:** NestJS + Prisma + Vitest/Supertest (`cloud/api`); React + Zustand/local
state, Tauri, the existing `@jamanvaar/sync` `device_cloud_client.ts` factory (POS,
KDS, Captain, Kiosk-user, pos-admin).

**Spec:** [docs/superpowers/specs/2026-12-22-terminal-login-and-rebinding-design.md](../specs/2026-12-22-terminal-login-and-rebinding-design.md)

## Global Constraints

- Releasing a device from the terminal itself requires a password belonging to the
  restaurant the device is *currently* paired to — never any other restaurant's
  (anti-goal in the spec).
- Releasing a device is OWNER/MANAGER only, never ACCOUNTANT or STAFF.
- A release is always audit-logged (`actorType: 'TENANT'`); an email to the owner is
  sent only when the device being released is a *different* device than the one the
  request came in on.
- Kiosk's escape hatch lives inside its existing manager-PIN-gated Staff Mode menu,
  never on the public ordering screen.
- No new client-side device type strings; reuse `POS` / `KDS` / `CAPTAIN` / `KIOSK` /
  `POS_ADMIN` exactly as `Device.type` already stores them.

## Review Focus

- Releasing a device that was never activated (no matching restaurantId) must 404,
  not silently succeed.
- Releasing an already-revoked device must return a clear conflict, not a second
  "success".
- Login-as-owner at a terminal whose stored device credential doesn't match any row
  (e.g. was already revoked) must fall into `ACTIVATION_REQUIRED`/clean failure, not
  crash the login call.
- A STAFF or ACCOUNTANT tenant user must be rejected by the release endpoint even if
  they somehow obtain a valid tenant access token for that restaurant.
- The owner-notification email must not fire when the owner releases a device from
  that same device (self-release), only when acting from a different one.

---

## Task 1: Backend — tenant device list + release service methods

**Files:**
- Modify: `cloud/api/src/modules/devices/devices.service.ts`
- Modify: `cloud/api/src/modules/notifications/email-templates.ts`
- Test: `cloud/api/test/tenant-devices.e2e.spec.ts`

**Interfaces:**
- Consumes: `PrismaService.runAsTenant`, `AuditService.log` (both already injected into
  `DevicesService`); `EmailService.send` (already injected into `TenantAuthService`,
  not yet into `DevicesService` — inject it here).
- Produces:
  - `DevicesService.listForTenant(restaurantId: string): Promise<Array<{ id: string; type: string; name: string | null; branchId: string | null; status: string; lastSeenAt: Date | null; health: DeviceHealth; isLocked: boolean }>>`
  - `DevicesService.releaseForTenant(restaurantId: string, deviceId: string, actor: User, requestingDeviceId?: string): Promise<{ id: string; status: string }>`
  - `deviceReleasedEmail(input: { fullName: string; deviceName: string; deviceType: string }): { subject: string; html: string }` in `email-templates.ts`, same shape as the existing templates there (e.g. `passwordResetOtpEmail`).

- [ ] **Step 1: Write the failing e2e test**

```ts
// cloud/api/test/tenant-devices.e2e.spec.ts
it('lists only this restaurant\'s own devices, never another restaurant\'s', async () => {
  const res = await authed('get', '/api/v1/tenant/me/devices', ownerToken);
  expect(res.status).toBe(200);
  expect(res.body.devices.every((d: { id: string }) => ownDeviceIds.has(d.id))).toBe(true);
});

it('rejects a release request from a STAFF token', async () => {
  const res = await authed('patch', `/api/v1/tenant/me/devices/${posDeviceId}/release`, staffToken);
  expect(res.status).toBe(403);
});

it('releases this restaurant\'s own device, then rejects releasing it again', async () => {
  const first = await authed('patch', `/api/v1/tenant/me/devices/${posDeviceId}/release`, ownerToken);
  expect(first.status).toBe(200);
  expect(first.body.status).toBe('REVOKED');

  const second = await authed('patch', `/api/v1/tenant/me/devices/${posDeviceId}/release`, ownerToken);
  expect(second.status).toBe(409);
});

it('404s releasing a device id that belongs to a different restaurant', async () => {
  const res = await authed('patch', `/api/v1/tenant/me/devices/${otherRestaurantDeviceId}/release`, ownerToken);
  expect(res.status).toBe(404);
});
```

Seed `ownDeviceIds`/`posDeviceId`/`staffToken`/`otherRestaurantDeviceId` in a
`beforeAll` following the existing pattern in `tenant-auth.e2e.spec.ts` (create a
restaurant via platform login, set the owner's password, create a STAFF login via
`createStaffUser`, activate a POS device via `/api/v1/tenant-auth/activate-device` to
get a real `Device` row, and create one more restaurant + device for the
cross-tenant 404 case).

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter cloud-api test tenant-devices.e2e.spec.ts`
Expected: FAIL — route does not exist yet (404s from a missing route, not the
asserted 403/409/404 bodies).

- [ ] **Step 3: Implement `listForTenant` and `releaseForTenant` in `devices.service.ts`**

`listForTenant` mirrors `list()`'s `present()` shaping but scoped to one
`restaurantId` with no platform-only fields (no `deviceTokenHash`, already stripped by
`present`). `releaseForTenant`:
- 404 (`NotFoundException`) if no device matches `{ id: deviceId, restaurantId }`.
- 409 (`ConflictException`) if `status === 'REVOKED'` already (reuse `revoke()`'s own
  check).
- Otherwise: set `status: 'REVOKED'`, end that device's tenant refresh tokens (same two
  statements `revoke()` already has), `audit.log({ actorType: 'TENANT', actorId:
  actor.id, restaurantId, action: 'DEVICE_RELEASED', category: 'DEVICE', details: {
  deviceId, previousStatus, requestingDeviceId } })`.
- If `requestingDeviceId !== undefined && requestingDeviceId !== deviceId`: fire (don't
  await) `this.email.send(ownerEmail, ...deviceReleasedEmail(...))` for the restaurant's
  OWNER — look the owner up the same way `TenantAuthService.impersonateOwner` does
  (`tx.user.findFirst({ where: { restaurantId, role: 'OWNER', status: 'ACTIVE' } })`).

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter cloud-api test tenant-devices.e2e.spec.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add cloud/api/src/modules/devices/devices.service.ts cloud/api/src/modules/notifications/email-templates.ts cloud/api/test/tenant-devices.e2e.spec.ts
git commit -m "feat(cloud-api): tenant-scoped device list and release"
```

---

## Task 2: Backend — expose the two endpoints on `TenantMeController`

**Files:**
- Modify: `cloud/api/src/modules/tenant-auth/tenant-auth.controller.ts`
- Test: `cloud/api/test/tenant-devices.e2e.spec.ts` (extends Task 1's file; the route
  tests in Task 1 already exercise this task — no new test file)

**Interfaces:**
- Consumes: `DevicesService.listForTenant`/`releaseForTenant` (Task 1);
  `CurrentTenantUser()` decorator and `TenantAuthGuard` (both already used by every
  other method on `TenantMeController`).
- Produces: `GET /api/v1/tenant/me/devices`, `PATCH /api/v1/tenant/me/devices/:id/release`.

- [ ] **Step 1: Add a `CurrentTenantDeviceId` decorator**

`TenantAuthGuard` already attaches `request.tenantDeviceId = payload.did` (see
`tenant-auth.guard.ts`'s last two lines before `return true`), but nothing reads it yet.
Create `cloud/api/src/common/decorators/current-tenant-device-id.decorator.ts`,
mirroring `current-tenant-user.decorator.ts` exactly:

```ts
export const CurrentTenantDeviceId = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string | undefined => {
    const request = ctx.switchToHttp().getRequest<Request & { tenantDeviceId?: string }>();
    return request.tenantDeviceId;
  }
);
```

- [ ] **Step 2: Add `DevicesService` to `TenantMeController`'s constructor and the two routes**

```ts
@Get('me/devices')
listDevices(@CurrentTenantUser() user: User) {
  return this.devices.listForTenant(user.restaurantId).then(devices => ({ devices }));
}

@Patch('me/devices/:id/release')
releaseDevice(
  @Param('id') id: string,
  @CurrentTenantUser() user: User,
  @CurrentTenantDeviceId() requestingDeviceId: string | undefined
) {
  if (user.role !== 'OWNER' && user.role !== 'MANAGER') {
    throw new ForbiddenException('Only an owner or manager can release a terminal.');
  }
  return this.devices.releaseForTenant(user.restaurantId, id, user, requestingDeviceId);
}
```

Register `DevicesService` as a provider dependency of whatever Nest module declares
`TenantAuthController`/`TenantMeController` if it isn't already (check
`tenant-auth.module.ts` imports `DevicesModule` or similar — add it if missing).

- [ ] **Step 3: Run the full Task 1 test file again**

Run: `pnpm --filter cloud-api test tenant-devices.e2e.spec.ts`
Expected: PASS (all four tests from Task 1, now actually hitting real routes)

- [ ] **Step 4: Commit**

```bash
git add cloud/api/src/modules/tenant-auth/tenant-auth.controller.ts cloud/api/src/modules/tenant-auth/tenant-auth.module.ts
git commit -m "feat(cloud-api): expose tenant device list/release endpoints"
```

---

## Task 3: POS — client functions for the escape-hatch login and self-release

**Files:**
- Modify: `apps/restaurant-system/pos/src/cloud/cloudClient.ts`

**Interfaces:**
- Consumes: `request`/`parseJsonResponse`/`CloudApiError` patterns already in this
  file; `resetTerminal()` already in this file; `getPosDeviceToken`/`getPosRestaurantId`
  already exported from this file.
- Produces:
  - `posOwnerLogin(restaurantCode: string, password: string): Promise<{ matchesThisRestaurant: boolean; user: { fullName: string; role: string }; restaurant: { id: string; name: string } }>`
  - `releasePosTerminal(): Promise<void>` — calls the new tenant endpoint for this
    terminal's own `deviceId`, then calls the existing local `resetTerminal()`.

- [ ] **Step 1: Implement `posOwnerLogin`**

POST `${API_BASE}/api/v1/tenant-auth/login-owner` with `{ restaurantCode,
password, deviceId: getStoredPosDeviceId(), deviceToken: getStoredPosDeviceToken(),
deviceType: 'POS', adminOnly: true }` (mirrors `cloudLoginOwner` in `pos-admin`'s
`cloudClient.ts`, `deviceType: 'POS'` instead of `'POS_ADMIN'`). On
`status === 'LOGIN_SUCCESS'`, this terminal's own device id is already paired (it's the
only way this call could have reached `LOGIN_SUCCESS` with its own stored
`deviceId`/`deviceToken`), so `matchesThisRestaurant` is always `true` in that branch;
on `status === 'ACTIVATION_REQUIRED'`, return `matchesThisRestaurant: false` — the
credential is valid but belongs to a restaurant this physical terminal has never been
activated for, which is the signal `PosLogin.tsx` uses to show the "ask the current
owner to release it" message instead of treating this as a successful sign-in. Does
not call `activateDevice` itself (Task 4's UI decides what to do with each shape).

- [ ] **Step 2: Implement `releasePosTerminal`**

```ts
export async function releasePosTerminal(): Promise<void> {
  const deviceId = getPosDeviceToken() ? JSON.parse(localStorage.getItem(DEVICE_ID_KEY) ?? 'null') : null;
  // use the already-exported getter instead of reaching into localStorage directly if one exists for device id
  ...
  await request(`/api/v1/tenant/me/devices/${deviceId}/release`, 'Could not release this terminal', { method: 'PATCH' });
  resetTerminal();
}
```

Use whatever authenticated request helper this file already has for tenant-scoped
calls bearing the owner's access token from `posOwnerLogin` (the device-token
`deviceFetch` used by every other function in this file authenticates as the
*device*, not the owner — this call needs the owner's tenant access token instead, so
it must run immediately after a successful `posOwnerLogin`, passing that call's
access token through, not through `deviceFetch`). Store the access token only
in memory for the duration of this one follow-up call; never persist it.

- [ ] **Step 3: Manual verification**

This repo has no component/unit tests for POS's `cloudClient.ts`; verify manually once
Task 4 wires a UI to these functions (folded into Task 4's own verification step
instead of a separate one here).

- [ ] **Step 4: Commit**

```bash
git add apps/restaurant-system/pos/src/cloud/cloudClient.ts
git commit -m "feat(pos): owner-login and self-release client calls"
```

---

## Task 4: POS — PIN screen escape hatch + Settings release action

**Files:**
- Modify: `apps/restaurant-system/pos/src/components/auth/PosLogin.tsx`
- Modify: `apps/restaurant-system/pos/src/components/settings/PosSettingsView.tsx` (near
  the existing `isManagerOrAboveRole(currentUser) && <DeviceRecoveryPanel/>` block at
  line 871)
- Create: `apps/restaurant-system/pos/src/components/settings/ReleaseTerminalPanel.tsx`

**Interfaces:**
- Consumes: `posOwnerLogin`, `releasePosTerminal` (Task 3).
- Produces: nothing a later task depends on — this is the leaf UI.

- [ ] **Step 1: Add the collapsed "Use ID & password instead" link to `PosLogin.tsx`**

Below the existing `UNLOCK TERMINAL` button. Toggles a small form (Restaurant ID +
password, copy mirrors `pos-admin`'s `PosAdminLoginScreen` labels) calling
`posOwnerLogin`. On `matchesThisRestaurant: true`, call the store's existing session-
setting path the same way a successful PIN login does (reuse whatever
`usePosStore` action already marks `isAuthenticated: true` with a `currentUser`, so
look up `loginWithPin`'s success branch in `posStore.ts` and factor its "mark signed in
as this user" tail into something this new success path can call too, instead of
duplicating it). On `matchesThisRestaurant: false`, show: *"This terminal belongs to a
different restaurant. Ask its current owner or manager to release it — from this
terminal's Settings, or from Restaurant Admin — before activating it here."*

- [ ] **Step 2: Create `ReleaseTerminalPanel.tsx`**

Manager-role-gated (same `isManagerOrAboveRole` check as `DeviceRecoveryPanel`'s
sibling). A single button, "Release This Terminal", opens a confirm dialog with the
copy from the design doc (*"[Device name] will stop working as a POS terminal for
[Restaurant]. Any device can then be activated with its own key. Continue?"*)
requiring the same owner/manager password box as Step 1 (not just a tap — releasing is
destructive) before calling `posOwnerLogin` then `releasePosTerminal()`, then
`window.location.reload()`.

- [ ] **Step 3: Mount `ReleaseTerminalPanel` in `PosSettingsView.tsx`**

Alongside `DeviceRecoveryPanel` in the existing manager-only block.

- [ ] **Step 4: Manual verification**

Run the POS dev server (`pnpm --filter pos dev`), activate a test terminal, log out
to the PIN screen, confirm the new link appears, confirm a wrong-restaurant password
shows the refusal copy, confirm a matching owner password signs in, and confirm
"Release This Terminal" returns the app to the activation screen after confirming
with a password and reloading.

- [ ] **Step 5: Commit**

```bash
git add apps/restaurant-system/pos/src/components/auth/PosLogin.tsx apps/restaurant-system/pos/src/components/settings/PosSettingsView.tsx apps/restaurant-system/pos/src/components/settings/ReleaseTerminalPanel.tsx
git commit -m "feat(pos): owner-password escape hatch and terminal release UI"
```

---

## Task 5: KDS — mirror Tasks 3-4

**Files:**
- Modify: `apps/restaurant-system/kds/src/cloud/cloudClient.ts`
- Modify: `apps/restaurant-system/kds/src/components/auth/KdsSignInScreen.tsx`
- Modify: KDS's own Settings view (find it under `apps/restaurant-system/kds/src/components/settings/`, following whatever name mirrors `PosSettingsView.tsx`)
- Create: `apps/restaurant-system/kds/src/components/settings/ReleaseTerminalPanel.tsx`

**Interfaces:**
- Consumes: Task 3/4's shapes, with `deviceType: 'KDS'`.
- Produces: nothing later tasks depend on.

- [ ] **Step 1: Port Task 3's two functions into KDS's `cloudClient.ts`, `deviceType: 'KDS'`**
- [ ] **Step 2: Port Task 4's `PosLogin.tsx` escape-hatch addition into `KdsSignInScreen.tsx`**
- [ ] **Step 3: Port Task 4's `ReleaseTerminalPanel.tsx` into KDS, mounted in its Settings view**
- [ ] **Step 4: Manual verification** (same procedure as Task 4 Step 4, run against `pnpm --filter kds dev`)
- [ ] **Step 5: Commit**

```bash
git add apps/restaurant-system/kds/src/cloud/cloudClient.ts apps/restaurant-system/kds/src/components/auth/KdsSignInScreen.tsx apps/restaurant-system/kds/src/components/settings/ReleaseTerminalPanel.tsx
git commit -m "feat(kds): owner-password escape hatch and terminal release UI"
```

---

## Task 6: Captain — mirror Tasks 3-4

**Files:**
- Modify: `apps/restaurant-system/captain/src/cloud/cloudClient.ts`
- Modify: `apps/restaurant-system/captain/src/components/auth/CaptainSignInScreen.tsx`
- Modify/Create: Captain's Settings view and a `ReleaseTerminalPanel.tsx`, mirroring Task 5

**Interfaces:**
- Consumes: Task 3/4's shapes, with `deviceType: 'CAPTAIN'`.

- [ ] **Step 1: Port the client functions, `deviceType: 'CAPTAIN'`**
- [ ] **Step 2: Port the sign-in screen escape hatch**
- [ ] **Step 3: Port the release panel into Captain's own settings surface**
- [ ] **Step 4: Manual verification** (`pnpm --filter captain dev`)
- [ ] **Step 5: Commit**

```bash
git add apps/restaurant-system/captain/src/cloud/cloudClient.ts apps/restaurant-system/captain/src/components/auth/CaptainSignInScreen.tsx
git commit -m "feat(captain): owner-password escape hatch and terminal release UI"
```

---

## Task 7: Kiosk — escape hatch and release inside the existing Staff Mode menu

**Files:**
- Modify: `apps/kiosk-system/kiosk-user/src/cloud/cloudClient.ts` (or wherever its
  `activateKioskDevice` already lives — confirmed present from the earlier grep)
- Modify: `apps/kiosk-system/kiosk-user/src/App.tsx` (the `STAFF ACTION MENU` modal
  around line 4267, and the `isStaffActionMenuOpen` state it already toggles)

**Interfaces:**
- Consumes: Task 3's shapes, with `deviceType: 'KIOSK'`.
- Produces: nothing later tasks depend on.

- [ ] **Step 1: Port `posOwnerLogin`/`releasePosTerminal` equivalents into kiosk-user's `cloudClient.ts`, `deviceType: 'KIOSK'`**
- [ ] **Step 2: Add a "Release This Kiosk" button to the existing `STAFF ACTION MENU` modal** (next to "Configure Kiosk Printer"/"Software Update"), gated by the same manager-PIN that already opens this whole modal — so, unlike POS/KDS/Captain, no extra password box is needed here; the manager PIN that unlocked Staff Mode already proves manager rights over *this* kiosk's current restaurant. Confirm dialog copy as in Task 4 Step 2, then call the release function and reload.
- [ ] **Step 3: Manual verification** (`pnpm --filter kiosk-user dev`, open Staff Mode, confirm the new button appears and returns the kiosk to its activation screen)
- [ ] **Step 4: Commit**

```bash
git add apps/kiosk-system/kiosk-user/src/cloud/cloudClient.ts apps/kiosk-system/kiosk-user/src/App.tsx
git commit -m "feat(kiosk-user): release-this-kiosk action in Staff Mode"
```

---

## Task 8: pos-admin — "My Terminals" panel (central list + release)

**Files:**
- Modify: `apps/restaurant-system/pos-admin/src/cloud/cloudClient.ts`
- Create: `apps/restaurant-system/pos-admin/src/components/settings/MyTerminalsPanel.tsx`
- Modify: wherever `CloudDeviceLoginsPanel` is mounted in pos-admin's Settings, to mount `MyTerminalsPanel` alongside it

**Interfaces:**
- Consumes: `GET /api/v1/tenant/me/devices`, `PATCH /api/v1/tenant/me/devices/:id/release` (Task 2); the existing `request`/`accessToken` plumbing already in pos-admin's `cloudClient.ts` (the same one `fetchCloudLogins`/`createCloudLogin` already use, since this is an owner/manager-session call, not a device-token one).
- Produces: nothing later tasks depend on.

- [ ] **Step 1: Add `fetchMyDevices()` and `releaseDevice(id: string)` to `cloudClient.ts`**

```ts
export async function fetchMyDevices(): Promise<Array<{ id: string; type: string; name: string | null; branchId: string | null; status: string; lastSeenAt: string | null; health: string; isLocked: boolean }>> {
  const result = await request<{ devices: Array<...> }>('/api/v1/tenant/me/devices');
  return result.devices;
}
export async function releaseDevice(id: string): Promise<void> {
  await request(`/api/v1/tenant/me/devices/${id}/release`, { method: 'PATCH' });
}
```

Match the exact `request()` call shape already used a few lines above by
`fetchCloudLogins`/`setCloudLoginStatus` in this same file.

- [ ] **Step 2: Create `MyTerminalsPanel.tsx`**

Modeled directly on `CloudDeviceLoginsPanel.tsx`'s structure (same card styling, same
`if (!connected) return null` / `if (!loggedIn)` guards, same `refresh()`-on-mount
pattern). Lists each device: name/type/branch/health/last-seen, with a "Deactivate"
icon button (reuse the `Ban` icon pattern from `CloudDeviceLoginsPanel`'s
`handleToggleStatus`) that confirms, then calls `releaseDevice(id)` and refreshes the
list.

- [ ] **Step 3: Mount `MyTerminalsPanel`**

Next to `CloudDeviceLoginsPanel` wherever that's rendered today (grep its import in
pos-admin's settings views to find the exact mount point).

- [ ] **Step 4: Manual verification**

Run `pnpm --filter pos-admin dev`; sign in as owner; confirm the panel lists the
restaurant's own POS/KDS/Captain/Kiosk devices (and not another restaurant's);
deactivate one and confirm the corresponding terminal (left running from an earlier
task's manual verification) drops to its activation screen on its next heartbeat/
reload without any local action on that terminal.

- [ ] **Step 5: Commit**

```bash
git add apps/restaurant-system/pos-admin/src/cloud/cloudClient.ts apps/restaurant-system/pos-admin/src/components/settings/MyTerminalsPanel.tsx
git commit -m "feat(pos-admin): My Terminals panel to list and release devices remotely"
```
