# Proposal: per-restaurant subdomains for the guest QR ordering site

**Status:** Proposal — owed from the Control Center audit's Phase 1 ("propose a subdomain
migration plan"). Not started; no code changes in this document.

**Assumption stated up front:** the original audit item didn't specify which part of the
platform should move to subdomains. Of everything in this monorepo, the guest-facing QR
ordering site (`apps/qr-guest`) is the one place a subdomain genuinely changes the product —
it's the only URL a restaurant's own *customers* see and share. The Super Admin Control Center
is already on its own dedicated subdomain in production (`system.kelviontech.in`, confirmed in
`docs/deployment/KIOSK_AWS_DEPLOYMENT_GUIDE.md`), and the terminal apps (POS, KDS, Captain,
Kiosk) are desktop/PWA installs with no public domain at all. If "subdomain migration" meant
something else, redirect me and I'll redo this against the right target.

## Current state (verified by reading the code, not assumed)

`apps/qr-guest` resolves everything from the URL **path**, on one shared origin, matched in
`App.tsx`:

- `/q/<table-token>` — an opaque per-table ordering link (what's actually printed on the QR
  code at a table).
- `/q/site/<restaurant-slug>` — a restaurant's own standalone guest website (menu, loyalty,
  "Manage QR features" in Super Admin links here).

Every restaurant shares the same domain and path prefix; only the opaque token or the slug
segment tells the app which restaurant it is. `Restaurant.restaurantCode` already exists as a
stable, unique identifier — nothing new needed there.

## Why this is worth doing for a SaaS platform

- **Brand presence for the restaurant, not just for us.** `jamanvaar.app/q/site/pizza-palace`
  reads as our product with their name in it. `pizza-palace.order.jamanvaar.app` reads as
  *their* ordering page — the same reason Shopify stores get `*.myshopify.com` before anyone
  buys a custom domain.
- **A path to real custom domains later.** Once a restaurant resolves by subdomain instead of
  by path, pointing their *own* domain (`order.pizzapalace.com`) at us later is a CNAME + one
  row of config, not a rewrite. Skipping straight to custom domains without this step is much
  more work per restaurant.
- **Cleaner to print, read aloud, and type.** A table-side QR code doesn't care, but a
  restaurant that wants to put the link on a receipt, a poster, or Instagram bio benefits from
  something memorable.

## What should NOT change

- `/q/<table-token>` (the actual printed QR code) — it already works, is already opaque and
  short, and re-printing every table's QR code across every live restaurant is exactly the
  kind of disruption this proposal should avoid. It can keep working unchanged, forever, on
  the shared root domain, or be mirrored under the new subdomain — restaurant's choice, not a
  forced migration.
- RLS-based tenant isolation in Postgres — resolving a restaurant by subdomain instead of by
  path is purely a routing-layer change in front of the same backend; no change to how tenant
  data is scoped.
- Any already-printed material. Nothing here should ever 404 an old link.

## Target architecture

1. **DNS:** one wildcard record, `*.order.<root-domain>`, pointed at the same box/load
   balancer already serving `qr-guest`.
2. **TLS:** one wildcard certificate (Let's Encrypt supports wildcard via DNS-01 challenge;
   no per-restaurant certificate needed).
3. **Routing:** the reverse proxy (nginx, per the existing deployment guides) passes the
   `Host` header through unchanged to `qr-guest`; a small resolver at the top of `App.tsx`
   reads `location.hostname`, extracts the subdomain, and looks up the restaurant by
   `restaurantCode` the same way `/q/site/<slug>` already does — same API call, different
   source for the slug.
4. **Fallback, always:** if the hostname isn't a recognized subdomain (or on the root domain
   entirely), fall straight back to today's path-based resolution. This is what makes the
   migration zero-risk: the new resolver is additive, the old one is never removed.

## Phased rollout

1. **Infra only** — wildcard DNS + cert, no product change yet. Verifiable on a staging
   restaurant before anything customer-facing ships.
2. **New restaurants default to a subdomain link** when Super Admin generates their QR
   site/ordering links; existing restaurants are entirely unaffected.
3. **Opt-in migration for existing restaurants** — a button in Super Admin ("Switch this
   restaurant's guest site to its own subdomain") that starts handing out the new link
   alongside the old one, never instead of it.
4. **Revisit custom domains** only after step 3 has been live and stable for a while — that's
   a separate decision with its own support-load implications (a restaurant's own DNS,
   someone else's CNAME, certificate renewal on their domain).

## Open decisions for you

- Root domain to use for the wildcard (`order.jamanvaar.app`? something under
  `kelviontech.in`, matching how `system.kelviontech.in` is already set up?).
- Whether the per-table ordering link (`/q/<token>`) should ever move to the subdomain too,
  or deliberately stay on the shared root domain forever since nothing about it benefits from
  branding.
