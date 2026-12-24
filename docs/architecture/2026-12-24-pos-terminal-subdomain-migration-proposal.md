# Proposal: separate web addresses for POS, KDS, Captain, Kiosk and Restaurant Admin

**Status:** Proposal — owed from the POS audit's Phase 1 ("Move POS off the same web address
as Super Admin, Restaurant Admin, KDS, Kiosk and Captain, so a flaw in one app can't reach
another's browser storage"). Not started; no infrastructure or code changes in this document.

**Assumption stated up front:** the audit's literal ask names only POS, but the root cause and
the fix are identical for every terminal app that is also served as a web build, so this
proposal covers all of them together rather than fixing POS alone and leaving the same gap on
KDS, Captain, Kiosk and Restaurant Admin. If you want POS addressed in isolation, the same
pattern below applies to just that one app.

## Current state (verified by reading the code, not assumed)

- `docker-compose.yml` builds and runs `pos`, `pos-admin`, `captain`, `kds` and `kiosk-user` as
  **separate containers**, each on its **own port**, bound only to `${HOST_BIND_IP:-172.17.0.1}`
  (Docker's loopback bridge — not publicly reachable by itself): `POS_PORT` (8093),
  `POS_ADMIN_PORT` (8094), `KIOSK_USER_PORT` (8092), and similarly for Captain/KDS.
- Every one of those containers is built with `VITE_CLOUD_API_BASE_URL=${PUBLIC_ORIGIN:-}` — the
  **same single address** for all of them.
- `docs/deployment/KIOSK_AWS_DEPLOYMENT_GUIDE.md` (the one production deployment guide that
  exists in this repo) is explicit that it covers only `cloud/api` + `super-admin-web`
  (`system.kelviontech.in`) and says outright, twice, that configuring POS/Captain/KDS/Kiosk in
  production is a **separate, not-yet-written** step. So there is no documented, reviewed
  config for how these apps actually get a public address today — whatever the live deployment
  the auditor tested is doing, it isn't this guide.
- Given each container already has its own port, the only way a browser could see POS, KDS,
  Captain and Restaurant Admin as **sharing an origin** (same scheme + host + port — the
  boundary `localStorage` actually respects) is if the outer reverse proxy maps several of them
  onto the **same hostname**, by path rather than by host or port. That would explain the
  audit's finding exactly: same origin, so one shared `localStorage`, regardless of each app's
  own container being isolated.

## Why this matters more here than it did for the public QR site

The qr-guest subdomain proposal (`2026-12-23-qr-guest-subdomain-migration-proposal.md`) was
about branding and custom domains for an app with no credentials to steal. This one is about a
boundary a browser actually enforces: `localStorage` is scoped per **origin**. Two apps sharing
an origin don't just look alike — a script-injection bug in any one of them (Restaurant Admin's
menu importer, Kiosk's guest-facing screen, anything) can read every other co-hosted app's
stored data from the exact same `window.localStorage`, including device identifiers and
whatever an older, not-yet-updated build still persists there. Giving each app its own origin
makes that cross-app read structurally impossible, independent of how careful any one app's own
code is.

## What should NOT change

- Each app's own container, port, and `docker-compose.yml` service definition — these are
  already correctly separated; only how the **outer proxy** exposes them changes.
- `cloud/api` itself, or its RLS-based tenant isolation — this is purely a routing/origin change
  in front of the same backend.
- A device's already-issued activation key or device token — re-pointing a page at a new
  hostname doesn't require re-activating already-paired terminals (see "Migration" below).

## Target architecture

1. **DNS + TLS:** one subdomain per app under the platform's own domain, e.g.
   `pos.system.kelviontech.in`, `pos-admin.system.kelviontech.in`,
   `captain.system.kelviontech.in`, `kds.system.kelviontech.in`,
   `kiosk.system.kelviontech.in` — matching how `system.kelviontech.in` itself is already a
   dedicated subdomain for Super Admin. A single wildcard cert (`*.system.kelviontech.in`,
   DNS-01 challenge) covers all of them with no per-app certificate.
2. **Routing:** each subdomain gets its own `server_name` block in
   `~/kelviontech/nginx/conf.d/`, `proxy_pass`-ing straight to that app's existing loopback
   port — no change to the app containers themselves, only to the reverse proxy in front of
   them.
3. **CSP adjustment this interacts with:** the Phase 1 #2 fix (`apps/restaurant-system/pos/
   nginx.conf`'s new `Content-Security-Policy`) set `connect-src 'self'` on the assumption that
   the page and the API share an origin (true today, since both resolve to the same
   `PUBLIC_ORIGIN`). Once POS moves to its own subdomain while the API stays on
   `system.kelviontech.in`, that assumption breaks — `connect-src` must explicitly name the API
   origin (`connect-src https://system.kelviontech.in`) instead of `'self'`, or every API call
   gets silently blocked by the browser. Whoever implements this migration should treat that one-line
   CSP change as part of the same change, not a follow-up surprise.
4. **Cookie compatibility, already confirmed, not assumed:** the Phase 1 #3 device-token cookie
   is set on `system.kelviontech.in` (wherever the API lives), not on the page's own origin, and
   is sent automatically on any `credentials: 'include'` request to that origin regardless of
   which page initiated it — cloud/api's CORS config already supports credentialed cross-origin
   requests for a configured allow-list (`cors.ts`, confirmed by reading it). Moving POS's page
   to its own subdomain needs that subdomain added to `CORS_ALLOWED_ORIGINS` — nothing about the
   cookie mechanism itself needs to change.

## Migration — zero re-activation required

An already-activated terminal keeps its device token/cookie exactly as-is; only the **URL staff
open on that machine** changes, the same kind of change as moving any bookmark. The practical
steps:

1. Stand up the new subdomains pointing at the same, unmodified containers (infra-only,
   verifiable before anything staff-facing changes).
2. Update each app's own desktop/PWA shortcut or saved URL to the new subdomain.
3. Leave the old shared address responding (a redirect, or simply left running) for a short
   overlap window so a terminal that hasn't been pointed at the new address yet keeps working
   during the switch, then retire it once every terminal has moved.

## Open decisions for you

- Whether Restaurant Admin (`pos-admin`) should get its own subdomain too, or move further —
  the audit's literal wording groups it with POS/KDS/Captain as part of the same finding, but
  it's also the one app in this group with meaningfully higher-privilege data (it issues staff
  PINs and edits the menu), which might argue for extra isolation rather than just "a
  subdomain of its own."
- Whether this is worth doing before or after a given restaurant's hardware is already in the
  field — a terminal that's hard to walk a staff member through re-pointing (e.g. no remote
  support arranged yet) may need the overlap window in "Migration" above to run longer for that
  specific restaurant.
