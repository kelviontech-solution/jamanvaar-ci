# Restaurant Admin owner audit — formal deliverables

This is item 12 of the consolidated 16-item list (the PDF audit's own "before/after
screenshots, route migration map, final change report" ask). It covers the whole
multi-session owner-usability review, not just this round.

## 1. Screenshots

True pixel-for-pixel "before" screenshots cannot be produced after the fact — the pages were
already fixed earlier in the session, and reverting code purely to re-screenshot the old state
would risk reintroducing the bugs it just fixed. What follows instead is the standard this
project actually used throughout: every fix in this review was verified live in the running app
with Playwright (real demo data, zero console errors) before being called done, not just
type-checked. A representative set of "after" screenshots from that live verification was saved
to `docs/reports/screenshots/` on disk; `.gitignore` excludes `docs/reports/**/*.png` (line 63),
so they are a local artifact of this session, not part of the committed repo:

- `kitchen-live-history-tabs.png` — Kitchen's new Live queue / Ticket history split (item 6).
- `operations-hub-grouped-nav.png` — Operations Hub's 21-task nav regrouped into five labelled
  sections, with the Today dashboard's live payment-exceptions link visible in the page above it
  (item 5).
- `backup-restore-5-tabs.png` — Backup & Restore's Overview / Local / Cloud / History / Restore
  split (item 16).

## 2. Route migration map

No sidebar route was deleted in this review. Every consolidation kept the old route alive for
deep links and only changed what the sidebar itself shows, or turned one page into explicit tabs
instead of one long scroll. Owners who had an old link, bookmark or support-ticket reference
still land on working content.

| Old destination(s) | New destination | What changed |
|---|---|---|
| `LIVE_KDS` ("Live Orders / KDS") and `KITCHEN_KOT` ("Kitchen / KOT") — two identical sidebar buttons | One sidebar button ("Kitchen"), rendering `KitchenKotModule` with its own Live queue / Ticket history tabs | Route `KITCHEN_KOT` still resolves (deep links keep working); only the second sidebar button was removed. History tab is new. |
| `PAYMENTS`, `ACCEPTANCE` ("Payment Acceptance"), `RECONCILIATION` ("Collection Reconciliation") — three sidebar buttons | One sidebar button ("Payments"), with the other two reachable from its own "Related tasks" strip | All three routes still resolve to the same `QrPaymentsWorkspace`, just opened on a different internal tab (`?paymentSection=`). Verified live: the Payments-group sidebar shows exactly one button. |
| QR `RECEIPTS` ("Bills & receipts") — separate sidebar button | Reachable from the Payments page's "Related tasks" strip, same as Acceptance/Reconciliation | Route unchanged; sidebar visibility unchanged from an earlier round (`taskGroups` in `QrGuide.tsx` already covered this). |
| `KIOSK_EXPERIENCE` → "What customers can order" and "Private journey preview" tabs (two tabs, same `ChannelMenuPreview` tool) | One tab ("Menu preview & rehearsal") with an internal Quick preview / Full rehearsal toggle | No route change (still one `KIOSK_EXPERIENCE` page); only the in-page tab bar shrank from 6 to 5. |
| `BACKUP` — one long scrolling page (Cloud backup + history, Export, Restore, Factory reset all stacked) | Same route, now explicit Overview / Local / Cloud / History / Restore tabs | No route change; same four actions and the same data, just reached through named tabs instead of scrolling. |
| QR sidebar — 32 individual destinations, no stated grouping (audit's original complaint) | Same 32 routes, grouped into 7 named workspace groups (Today / Orders & service / Menu / Website & QR / Customers / Payments / Settings) | Pre-existing work, confirmed still correct this round (`qrNavigation.ts`'s `QR_GROUP_ORDER`, `tests/qr_admin_nav_default_visibility.test.ts`). |
| POS Admin sidebar — 6-group layout | 13-group layout matching the owner's own master-prompt architecture (Today / Orders & Service / Menu Management / Inventory / Billing & Payments / Customers / Online Ordering / Kiosk Management / Reports & Analytics / Staff & Team / Settings / Data Backup / Help & Support) | Earlier-round work; every id kept, none invented or removed, only regrouped (`navSections.ts`). |

## 3. Final change report

### This round (the consolidated 16-item list)

1. **QR Menu & Availability** — a dish card used to stack up to three separate status
   paragraphs; combined into one sentence (`QrCatalog.tsx`).
2. **QR Translations** — "Another language" only took a raw ISO code; now a searchable
   name picker with a much larger language catalog, falling back to a raw code for anything not
   listed (`QrCapabilities.tsx`). Also fixed a real wording bug in Feedback's empty state (a
   missing space: "...to see verifiedresponses.").
3. **QR Payments/Acceptance/Reconciliation/Receipts** — verified live that these already
   consolidate to one sidebar entry; no further change needed.
4. **QR Help & Support** — tickets raised from inside the QR workspace are now tagged
   (`[QR Ordering]` subject prefix + a one-line description note), visible to the owner before
   sending (`SupportTicketsModule.tsx`).
5. **Operations Hub** — a live "N payment exceptions need review" card now shows on the Today
   dashboard (reusing the same endpoint Operations Hub's own panel already calls); Operations
   Hub's own 21-task nav is grouped into five labelled sections (`BranchBusinessDashboard.tsx`,
   `OperationsConsole.tsx`).
6. **Kitchen tickets** — `KitchenKotModule.tsx` (the page both `LIVE_KDS` and `KITCHEN_KOT`
   render) now has Live queue / Ticket history tabs; history shows search, printed status, times
   and cancellation reason (read honestly from each dish line's own `cancelReason` — no reprint
   *count* exists in the data model, so none was invented).
7. **Customer experience** — merged "What customers can order" and "Private journey preview"
   into one tab with an internal preview/rehearsal toggle (`CustomerExperience.tsx`).
8. **Shared visual defect #3 (state consistency)** — Online payments' loading and empty states
   were the same plain grey sentence; loading now carries its own spinner
   (`OnlinePaymentsPanel.tsx`). (Several other instances were already fixed in earlier rounds.)
9. **Shared visual defect #4 (touch/confirmation consistency)** — the printer list's
   Edit/Delete/Run Test Print row actions were plain text links and an under-height button with
   no 44px touch target, unlike the same pattern elsewhere in the app; sized to match
   (`PrintersDevicesModule.tsx`).
10. **Shared visual defect #6 (banner colour meaning)** — re-reviewed this round; no new,
    unambiguous instance found beyond what earlier rounds already fixed (the categorical colour
    uses found while searching — payment-method chips, order-source badges — are a different,
    legitimate colour job from a status banner, not a violation of "one meaning per banner
    colour").
11. **Register customer** — phone field now precedes name field, matching the "start with
    phone" ask; name stays required, since making it optional would be a bigger change than the
    audit's narrower visual-order ask (`CustomerModal.tsx`).
12. **This document.**
13. **Design-token file** — the `:root` design-token block that used to sit mid-way through
    `index.css` now lives in its own documented `design-tokens.css`, imported from `index.css`.
    Same values (nothing re-themed); one canonical, findable home instead of being buried among
    unrelated component rules.
14. **Full responsive matrix (9 resolutions × 5 zoom levels)** — not completed. Verified live at
    three breakpoints (1920×1080, 768×1024, 390×844) at 100% zoom across roughly a dozen pages
    this session (see the "Live browser verification" section earlier in
    `restaurant-admin-owner-review-progress.md`), which is the practical ceiling for a single
    session; the full 45-combination matrix the master prompt specifies is unattempted.
15. **Unified single 8-step QR+Kiosk guided setup wizard** — not completed. `QrOnboarding.tsx`
    (QR's own 4-step flow) and `LaunchCenter.tsx` (Kiosk's own launch checklist) remain two
    separate guided flows, confirmed again this round. Merging them into one wizard is genuine
    net-new product work — a different navigation structure, shared step state across two
    currently-independent data models — not a bug fix, and wasn't attempted under this session's
    time budget.
16. **Backup & Restore** — split into explicit Overview / Local / Cloud / History / Restore tabs,
    same actions and data (`BackupRestoreModule.tsx`).

### Verification standard held this round

- `tsc --noEmit` clean after every individual edit (not just at the end).
- Every UI change opened live in the running app via Playwright with real demo data; console
  checked for errors after each one. No change was called done on type-checking alone.
- Full test suite: 2864/2867 passing. The 3 failures are the same pre-existing, load-dependent
  timeouts already documented earlier in `restaurant-admin-owner-review-progress.md`
  (`branch_core_secret_seal.test.ts`'s two tests and the enterprise-polish filesystem-scan test,
  both of which pass cleanly in isolation or smaller batches) — not regressions from this round's
  work.
- Only files actually touched this round were staged and committed; the other concurrent
  contributor's unrelated in-progress changes (`cloud/api/src/...`, `packages/database/src/...`,
  various staff/session/security files) were left exactly as found.

### Honest scope assessment

Items 14 and 15 are the two genuinely unfinished items on the list, and both are large net-new
feature/verification work rather than bug fixes — consistent with this document's own earlier,
repeated finding that most of what's left in the master prompt is net-new UI build-out, not
further defect-fixing. Everything else on the 16-item list received either a concrete, live-
verified fix this round, or — where a prior round's work already covered it — a live
re-verification confirming it's genuinely already correct, rather than a restated guess.
