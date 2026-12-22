# Terminal login & re-binding — design doc

## Intent / why

A JAMANVAAR terminal (POS, KDS, Captain, Kiosk) binds to exactly one restaurant
the first time it redeems an activation key, and that binding is permanent
from the terminal's own point of view: there is no in-app action anywhere
that un-binds it. The only way today to put a terminal that was set up for
restaurant A to work for restaurant B is to destroy and reinstall the app,
which wipes local storage and incidentally clears the pairing as a side
effect. That's the bug this closes: a legitimate, in-app way to move a
terminal from one restaurant to another (or to recover one that's stuck),
without reinstalling, and without opening a hole a thief could use to make a
stolen terminal usable again.

This also makes the login flow consistent: right now `pos-admin` has a full
owner ID + password + activation-key flow; POS/KDS/Captain/Kiosk have only a
bare activation-key field with no password step at all. Staff terminals stay
on the fast activation-key path (a cashier setting up a counter shouldn't
need the owner's password), but every terminal gains the same password-based
escape hatch pos-admin already has, for the moments the fast path isn't
enough.

## Goals

- One extra action, from the terminal itself, to detach it from its current
  restaurant and make it available for a fresh activation key — no
  reinstall, no uninstall.
- The same action available centrally, from `pos-admin`, so an owner can
  detach a terminal they can't physically reach or don't trust (lost,
  stolen, sold).
- Consistent login shape across POS, KDS, Captain, Kiosk: fast PIN for daily
  use, activation key for first-time setup, and an owner/manager
  ID+password option on every one of them for the cases the PIN can't cover.
- A terminal that changes restaurants is auditable and visible to the
  restaurant it left, not silent.

## Non-goals

- Not changing how staff PIN login/logout works day to day — that flow is
  fine and stays as is.
- Not changing `pos-admin`'s existing login screen's shape — it already has
  the ID+password+activation-key pattern this doc extends to the other apps.
- Not building a device transfer "wizard" between two restaurants in one
  step. Releasing a terminal and claiming it are two separate actions,
  possibly done by two different people, possibly days apart.

## Anti-goals (would make this a failure even if it "works")

- A terminal that's still active on restaurant A must never be claimable by
  typing restaurant B's owner credentials on it. That would turn "lost my
  PIN" recovery into "anyone who steals a terminal can re-register it for
  themselves" — the single worst outcome for this feature. Claiming only
  ever works on a terminal that has already been released (by its current
  restaurant, or by the platform).
- The password escape hatch must not become the easy way to skip the PIN day
  to day — it's for the cases PIN can't handle, not a shortcut staff reach
  for out of habit.

## Current state (verified in code)

- **Activation (POS/KDS/Captain/Kiosk):** `PosActivationScreen.tsx` (and its
  KDS/Captain/Kiosk equivalents) ask only for an activation key, posted to
  `/api/v1/activation/redeem`. No login step. On success, three keys go into
  `localStorage` (`..._restaurant_id`, `..._device_id`, `..._device_token`) —
  see `packages/sync/src/device_cloud_client.ts`. Nothing in the client ever
  clears them except `resetTerminal()`.
- **`resetTerminal()`** already exists in every one of the four apps'
  `cloud/cloudClient.ts` and already does exactly what's needed locally:
  clears the three keys and resets `DeviceGate`. Today it is wired to exactly
  one caller — `DeviceGate.onIdentityInvalid()` in each app's `main.tsx`,
  which fires only when the cloud has already told the terminal its
  credential is no longer recognized (i.e., someone already revoked it
  server-side). There is no voluntary, in-app trigger for it anywhere.
- **Staff PIN (POS; KDS/Captain equivalent):** `PosLogin.tsx` / `posStore.ts`
  `logout()` only clears the staff session, never the device pairing.
- **`pos-admin`'s own login (`PosAdminLoginScreen.tsx` +
  `tenant-auth.service.ts`):** already the exact ID + password (+
  Restaurant ID, + activation key on first connection) flow this doc wants
  everywhere else. `TenantAuthService.login()` / `loginOwner()` already
  take a `deviceType` parameter and branch generically: known+active device
  → `LOGIN_SUCCESS`; unknown device → `ACTIVATION_REQUIRED` (short-lived
  `activationSessionToken`) → `activateDevice()` redeems a key and mints a
  device token. None of this is POS_ADMIN-specific; it is already reusable
  as-is for POS/KDS/Captain/Kiosk device types.
- **Revoke (server):** `DevicesService.revoke()` already sets a device to
  `REVOKED`, ends its tenant refresh tokens, and is audited
  (`DEVICE_REVOKED`). It exists only behind `DevicesController`, guarded by
  `PlatformAuthGuard` — Super Admin / platform support only. No tenant
  (restaurant owner) endpoint exists to revoke their own device. Once a
  device is `REVOKED`, its next heartbeat/API call fails auth, which is
  exactly what `DeviceGate.onIdentityInvalid()` is already listening for —
  so a platform-side revoke already causes a hands-off local reset today.
- **Device-count accounting:** `ApplicationEntitlementsService` already
  tracks `activeDevicesCount` against the plan's `maxDevices`/per-app quota
  at activation time (`assertDeviceQuotaAvailable`). Revoking already frees
  the seat, since the count query filters on device `status`.
- **`pos-admin` has no terminal-management screen today** — `Settings`
  there shows printers/peripherals only; nothing lists or manages the
  restaurant's own POS/KDS/Captain/Kiosk device rows.

## Approaches considered

1. **Local-only password escape hatch.** Add the "ID & password instead"
   box straight to the PIN screen; on success, immediately `resetTerminal()`
   regardless of whose restaurant it is. Rejected: this is the anti-goal —
   it lets anyone who can guess or has ever seen any restaurant's owner
   password repurpose any physical terminal they can reach, including a
   stolen one.
2. **Release-then-claim, local trigger gated by the current restaurant's
   own credentials, plus a central release in `pos-admin`.** The escape
   hatch on the terminal only works when the password entered belongs to
   the restaurant the terminal is *currently* paired to (proving the
   person asking to release it already has rights over it); `pos-admin`
   additionally gets a self-service "My Terminals" panel so an owner can
   release a terminal from a different device entirely (lost phone/laptop
   terminal, a device they don't trust the current holder of). Either path
   ends with the device `REVOKED` server-side, which the existing
   `DeviceGate.onIdentityInvalid()` already turns into a local reset with
   zero new client wiring for that half. A released device is then exactly
   like a brand-new one: any restaurant's valid activation key claims it.
3. **Same as 2, plus platform-only override.** Keeps today's Super Admin
   revoke for the case neither of the above covers: the current
   restaurant is gone, unreachable, or the terminal's whereabouts are
   disputed (support decides).

**Chosen: 2, with 3 kept as the existing fallback (no change needed there —
it already works).** It directly fixes the reported problem (no exit
without reinstalling) from the terminal itself, adds the equivalent
self-service control centrally, and never lets a party without rights over
the *current* binding take it over.

## The design

### 1. A uniform auth box on every terminal's login screen

POS, KDS and Captain each get the same small addition beneath their
existing PIN pad (mirroring `pos-admin`'s existing screen, not a new
pattern). Kiosk is different on purpose: its idle screen faces customers,
not staff, so it has no PIN pad to add this to today — it already gates
settings/overrides behind a separate manager-PIN step
(`App.tsx`'s existing manager-override PIN). Kiosk's version of this
escape hatch lives inside that existing manager-gated area, not on the
public ordering screen.

```
  ○ ○ ○ ○            (PIN dots, unchanged)
  1 2 3 / 4 5 6 / 7 8 9 / C 0 ⌫
  [ UNLOCK TERMINAL ]

  Use ID & password instead →
```

Tapping it reveals Restaurant ID + Owner/Manager password fields (same
labels/copy as `pos-admin`'s `PosAdminLoginScreen`), posting to the same
`tenant-auth` `login()`/`loginOwner()` endpoint used today, with
`deviceType` set to the calling app (`POS`, `KDS`, `CAPTAIN`, `KIOSK`)
instead of `POS_ADMIN`. Two outcomes:

- **Credentials belong to the restaurant this terminal is already paired
  to:** logs that owner/manager straight into the terminal (an emergency
  door when no PIN is set up or every PIN is forgotten) — no device change.
- **Credentials belong to a different restaurant:** rejected with a clear
  message — *"This terminal belongs to a different restaurant. Ask its
  owner to release it, from this terminal or from Restaurant Admin, before
  connecting it here."* Nothing changes locally. (This is approach 1,
  ruled out above, made explicit as a refusal rather than silently
  allowed.)

### 2. Releasing a terminal — two ways to reach the same server action

**From the terminal itself** (for "I'm standing at it and want it gone"):
a **"Release this terminal"** action appears once signed in as that
restaurant's own owner/manager (reachable either via the escape hatch above,
or already-logged-in Settings, manager role gated like the existing
`DeviceRecoveryPanel`). Confirms destructively — *"[Device name] will stop
working as a [POS/KDS/Captain/Kiosk] for [Restaurant]. Any device can then
be activated with its own key. Continue?"* — then calls the new release
endpoint (below) for its own `deviceId`, and finally runs the existing
`resetTerminal()` + reload.

**From `pos-admin`** (for "I'm not at it, or don't trust who is"): a new
**My Terminals** panel in Settings — the first tenant-facing device list —
showing this restaurant's own POS/KDS/Captain/Kiosk rows (name, type,
branch, last seen, health — the same fields `DevicesService.list()` already
computes for Super Admin, just scoped and tenant-guarded) with a
**Deactivate** button per row.

Both call one new, tenant-scoped, OWNER/MANAGER-only endpoint
(`DevicesService.revoke()`'s existing body, reused, with a tenant guard
instead of `PlatformAuthGuard`, and a restaurantId check so one restaurant
can never touch another's device). It:

- Sets the device `REVOKED` (exactly today's `revoke()`).
- Ends its tenant refresh tokens (already there).
- **New:** notifies the restaurant — an audit entry at minimum (matching
  every other security-relevant action in this codebase), extended to an
  email to the owner when releasing from `pos-admin` acting on a *different*
  terminal than the one making the request (so a release that happens
  without that owner's hands on the device doesn't pass silently). A
  release the owner just performed *from the terminal itself, as
  themselves* doesn't need a redundant notification of their own action —
  only the audit entry.

The already-wired `DeviceGate.onIdentityInvalid()` → `resetTerminal()` →
reload in every app's `main.tsx` means a device released from `pos-admin`
drops to its activation screen on its own next heartbeat, with no new
client code needed for that half at all.

### 3. Claiming a released (or brand-new) terminal

Unchanged from today for the common case: activation key only, fast path,
on the existing activation screen. A released device has no record that
ties it to its old restaurant beyond history — a new key for a different
restaurant activates it exactly as if it were new hardware.

## What's left to the builder

- Exact copy/wording for the per-app escape hatch and the release
  confirmation dialog (follow `pos-admin`'s existing tone).
- Whether "My Terminals" is its own Settings tab or folds into the existing
  license/terminal-ID block in `PosSettingsView.tsx` (pos' own identity) —
  it's a `pos-admin`-only addition regardless, since that's the one console
  with an owner session long enough to manage other devices.
  the exact DTO/route naming for the new tenant device-list and
  release endpoints, following the existing tenant-auth / entity-sync
  module conventions.
- Whether the local "Release this terminal" action also needs its own
  owner/manager PIN-based confirmation when reached from an
  already-logged-in session (vs. the password already entered to reach it
  via the escape hatch).
- Email copy/template for the "released while not at the device" notice,
  matching `notifications/email-templates`'s existing style.
