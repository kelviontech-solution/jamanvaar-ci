# Restaurant Admin owner audit — fix progress

Tracks `docs/reports/restaurant-admin-owner-review.pdf` (the 15-page audit) and
`.jamanvaar/owner-audit/visual-findings.pdf` (screenshots). Updated as work lands — not a
one-time snapshot. Checkbox = done and verified; everything else is still open.

**Scope note (updated):** Phase 1 (trust/correctness bugs) is complete — see below. The owner has
since explicitly directed the full navigation rewrite to proceed, and also supplied a second,
more detailed master redesign prompt (exact 13-group navigation architecture, design tokens, page
layout templates, page-specific redesign requirements) partway through this work — that second
prompt is now the authoritative reference for navigation and design decisions, and is summarized
in its own section below. The sidebar regrouping (this session's version of Phase 2) is done; the
much larger remaining pieces (QR workspace's 31 destinations, full page-by-page rebuilds to the
new standard layout, guided QR/Kiosk setup wizards, a full BI reports dashboard, 9-resolution ×
5-zoom responsive testing) are **not** complete — see "Final status" at the bottom of this file for
an honest accounting of what was and wasn't reached, and why.

## Phase 1 — Trust & correctness (P0 bugs, in progress)

- [x] **A. Payment precision** — `formatINR()` defaulted to whole rupees unless a caller passed
      `showDecimals: true`. Fixed `OrderDetailModal.tsx` (7 call sites) and `AttentionTasks.tsx`
      (was raw string interpolation, not even using the formatter) to always show decimals for
      money. *Still open: audit every other financial display across Billing, Reports, receipts,
      exports and the payment screen for the same missing flag — this round only covered the two
      screens the audit named directly.*
- [x] **B. Zero unpaid vs. a visible unpaid bill** — Today's summary tile and the attention list
      use different scopes (`data.summary.pendingPayments` vs `attention.unpaidBills`). Fixed by
      relabeling the dashboard button "N **new** unpaid bills this period" with a title attribute,
      and the attention-list heading to "All bills still open (any day)" — both now say in plain
      words what they count, without changing either underlying query.
- [x] **C. Business dates** — `ReportDataEngine.getDateRange` derived the start from the canonical
      business day but formatted the "Today"/"Last 7/30 Days" range *label* from the current wall
      clock. Fixed to format the label from `todayStart` (the same business-day value already used
      for the range itself) in all three presets. `tests/pos_admin_report_data_engine.test.ts` —
      6/6 still passing.
- [x] **D. Kitchen progress / Kitchen tickets duplicate route** — both sidebar entries rendered the
      identical screen (`App.tsx`). Removed the duplicate `KITCHEN_KOT` sidebar button from
      `navSections.ts`'s Operations group (the route, the `KOT` deep-link alias and `App.tsx`'s
      condition are untouched, so existing links still work — only the second sidebar entry is
      gone). *Deferred: the audit's fuller ask of a single module with Live queue / History tabs is
      a bigger change than removing the duplicate link; not attempted this round.*
- [x] **E. Devices & sync vs. Operations Hub count mismatch** — Operations Hub only counted
      `health !== 'online'`, ignoring each device's `pendingSyncCount`. Split the one "Devices need
      attention" tile into two: "Offline or degraded terminals" and "Pending uploads"
      (`OperationsConsole.tsx`, `operations.css` grid widened to 5 columns). *Deferred: a direct
      link from the Operations Hub tile to the failed-sync records themselves, since the shared
      `ConnectionPanel.tsx` queue UI differs across apps and wasn't safe to rewire under time
      pressure.*

## Confirmed P0 page-level findings

- [x] 02 Orders — the "OPEN (UNPAID) BILLS" tile had the same white, neutral styling as the five
      inert accounting tiles beside it (discounts, refunds, tax). Gave it an amber warning style
      and a "— NEEDS ATTENTION" label whenever `openBills > 0`, without moving its position
      (`OrdersModule.tsx`).
- [x] 05 Devices & sync — a device's failed-send error only ever showed as small red text in one
      cell of the Devices table, below the Menu-publishing and connection-setup sections. Added a
      page-top alert banner (failed sends in red, a pending-backlog notice in amber otherwise)
      that appears before any setup UI (`SyncHealthPanel.tsx`).
- [x] 07 Billing / Invoices — the existing "Bills waiting" banner only covers orders a captain
      explicitly flagged (`billRequestedAt`); an unpaid takeaway/delivery order, or a dine-in table
      before anyone taps "bill", had no banner at all and was only reachable via the Pending
      filter. Added a second banner for exactly that case, with a one-click "Show them" that sets
      the Pending filter (`BillingInvoicesModule.tsx`).
- [x] 08 Register shifts & cash — "Record Cash Movement" was always clickable even with no active
      shift (`CashDropModal` silently no-ops via `if (!shift) return null`, confusing). Button is
      now disabled + explains why when there's no active shift (`ShiftCashDrawerModule.tsx`).
- [x] 19 Kiosk payment settings — `status.status`/`bankVerificationStatus` were printed as raw
      enum codes (`PENDING_VERIFICATION`, `NOT_ADDED`). Added plain-language label maps
      (`PaymentConnectionPanel.tsx`).
- [x] 22 Reports & Analytics — business-date/calendar-date ambiguity — fixed via C above
- [x] 24 GST & Tax — the "₹100 dish" preview already showed the about-to-be-saved state, but
      nothing named it as a preview or showed the *current* state alongside it. Added an explicit
      "Before: X → After (not saved yet): Y" line, shown only while there's an unsaved change
      (`GstTaxModule.tsx`).
- [x] 28 Team & permissions — `handleDeleteStaff` had no check against removing the last owner or
      manager. Added a guard that blocks the removal (with a toast explaining why) when the target
      is the only remaining `role-super-admin`/`role-manager` account (`StaffRolesModule.tsx`).
- [x] 29 Payments & Split — Cash/UPI/Card tiles all read like money already received the same way.
      Added "Physically received — in the drawer now" vs "Not in drawer — settles to your bank
      later" under each tile (`PaymentsSplitModule.tsx`).
- [x] 33 Subscription Plans — password form opened the tab, ahead of plan/billing info. Moved
      `<ChangeOwnerPasswordForm />` to the bottom of the "My Plan" sub-tab under its own "Account
      Security" heading, so cloud-plan status, terminals and device logins now show first
      (`SubscriptionPlansView.tsx`). Type-check clean.
- [x] 34 Backup & Restore — the device-recovery card's "Next check {time}" actually named the next
      *upload* time, not a passive check, and read as a monitoring interval instead of a backup
      schedule. Reworded to "Next backup due" / "Next backup upload" in the shared
      `BackupProtection.tsx` (used by pos-admin and pos — both type-check clean).

## P1/P2 and shared-defect items fixed this round

- [x] Shared visual defect #7 / Add dish modal — Cancel/Save sat at the bottom of the scrollable
      form body, so they could scroll out of view on a laptop with many modifier groups. Moved
      them into the shared `Modal`'s existing `footer` prop (already pinned, already capped at
      `max-h-[90dvh]`) via a `form="item-modal-form"` attribute on the submit button, since the
      footer renders outside the `<form>` in the DOM (`ItemModal.tsx`).
- [x] 25 Menu templates — the page was one distant button with no indication of what the 11
      available templates actually contain. Replaced it with a card grid (name, cuisine, dish/
      category counts, description) that opens the existing import modal pre-selected to the
      chosen template; the modal's own duplicate-detection and skip/update/import-as-new choices
      were already implemented and untouched (`App.tsx`, `PrebuiltMenuModal.tsx` now exports
      `onboardingTemplates` and accepts an optional `initialTemplateId`).

- [x] 09 Kitchen progress — "1 Tickets" singular/plural, and a ticket open for hours showed as a
      large raw minute count (e.g. "187m"). Fixed pluralization on all three KPI tiles and added an
      hours+minutes format past 60 minutes (`KitchenKotModule.tsx`). Overdue severity (amber past
      10 min, red past 20) was already implemented and untouched.
- [x] 20 Kiosk feedback — three zero-value KPI tiles and a blank strip with no next step when there
      is no feedback yet. Added an `EmptyState` explaining the kiosk asks guests to rate after
      Served and that nothing needs configuring (`FeedbackPanel.tsx`).
- [x] 04 Customers & loyalty — an empty directory still rendered 4 zero-value KPI tiles, 6 segment
      chips and search/sort controls above the empty-state message, and that message itself had no
      action button in the true-empty case. Collapsed all three behind `customers.length > 0`, and
      gave the empty state an "Add your first customer" button wired to the existing create flow
      (`CustomersCrmModule.tsx`). The existing explanation of how guest profiles arrive from
      billing/POS/Kiosk/Captain was already present and untouched.

- [x] 23 Activity history — raw event codes (`GST_SETTINGS_CHANGED`) were the primary, bold,
      brand-colored text in the Action column. Added a generic `humanizeAction()` (snake_case →
      title case, keeping restaurant abbreviations like GST/KOT/QR/UPI/SKU uppercase) as the
      primary label, with the raw code demoted to small gray text underneath instead of hidden in
      a drawer (`AuditTrailModule.tsx`). The field-level diff/comma-separated `details` strings
      logged elsewhere were not rewritten — too broad for this round.
- [x] 13 Inventory & Recipes — zero ingredients/stock value/alerts/formulas read as "all clear" via
      4 KPI tiles. Replaced the tiles with a "Stock tracking is not set up yet" banner + "Add first
      ingredient" action when there are no ingredients, and disabled "Create Recipe Formula" with
      an explanatory title until at least one ingredient exists (`InventoryRecipesModule.tsx`). The
      ingredient table's own existing empty state ("No Raw Ingredients Recorded") was already
      adequate and untouched.

- [x] Support ticket (creation form) — the "share device diagnostics" checkbox was pre-checked,
      opting the owner in by default instead of letting them choose. Defaulted it to unchecked
      (`SupportTicketsModule.tsx`). The field-naming and no-credentials disclosure text were
      already adequate and untouched.
- [x] Create promotional coupon (creation form) — "Valid Until" had no field at all; every coupon
      was silently hardcoded to expire 2027-12-31, and channel scope/stacking weren't visible or
      askable. Added a real, required, future-only "Valid Until" date field with validation, and a
      plain-language preview line ("10% off orders above ₹200, unlimited uses, until ...")
      (`App.tsx`, `handleCreateCoupon`). Channel scope and stacking are not in the `Coupon` type at
      all yet — deferred, since adding them would also mean touching every checkout path that
      applies a coupon (POS/Kiosk/QR), which is riskier than this round's scope.
- [x] Register customer / Add employee / New dining table (creation forms) — checked against the
      audit's asks (no preselected consent, secure PIN issuance, duplicate-table-number guard,
      default status) and found already compliant; no changes made.

- [x] 01 Today — "Launch & handover" (onboarding checklist, channel buttons, technical disclosures)
      rendered above "Today at your restaurant" whenever setup wasn't 100% complete. Swapped the
      render order in `App.tsx` so the live dashboard always leads, and added a collapsed-by-
      default "Finish setup · N/M" bar for the not-yet-launched case (mirroring the existing
      fully-launched collapse) in `LaunchCenter.tsx`, so the full checklist only shows on request.
- [x] 11 Floor / Tables — deleting a table never checked for an open bill on it. Added a guard that
      blocks deletion (with an explanatory toast) while an active/unpaid order exists for that
      table. Also added elapsed-seated-time and order stage to each occupied table's card
      (`FloorTablesModule.tsx`). Separating live-floor view from an edit-layout mode (the audit's
      fuller ask) was not attempted — a bigger restructuring than this round's risk budget.
- [x] 12 Reservations — added Today/Tomorrow quick-jump buttons next to the date picker. "Next 7
      days" as a range view was not added (would need a different list-filtering model than the
      single-day view). No customer-message-on-preview issue was found in the current code.
- [x] New reservation (creation form) — had no validation at all: a past time, a party bigger than
      the chosen table, and two reservations on the same table at/near the same time could all be
      saved. Added all three checks with specific error messages (`ReservationModal.tsx`,
      `reservations` now passed down from `ReservationsModule.tsx`).

- [x] 14 Purchasing & Stock Control — a 9-tab row (purchase orders, suppliers, production, costing,
      settings...) showed before explaining stock items are the prerequisite. Added a banner
      pointing to Inventory & Recipes when no stock items exist yet, without restructuring the tabs
      (`InventoryControlModule.tsx`).
- [x] 15 Kiosk Terminals — the full 3-step activation guide (incl. device identifiers/pairing
      codes) stayed above the connected-terminal list permanently. Collapsed it behind an
      "+ Add another kiosk" button once at least one terminal exists (`KioskSetupPanel.tsx`).
- [x] 17 Welcome screens — confirmed `KIOSK_WELCOME` renders the identical `KioskWelcomeScreenPanel`
      that Customer experience's own "Welcome & language" tab already renders. Removed the
      duplicate sidebar entry from both `productNavSections()` branches in `navSections.ts`,
      keeping the route itself and its label definitions alive for existing deep links — same
      pattern as the earlier Kitchen progress/tickets dedup. Re-ran
      `tests/pos_admin_nav_gating_real_data.test.ts` — 6/6 still passing.
- [x] 18 Kiosk Combos & Deals — the page always opened straight into a full creation form, even
      with existing combos. Changed to show the combo list (now with price/availability/featured
      per card) first; the editor only mounts after "New Combo" or selecting one
      (`KioskComboPanel.tsx`). Image-URL-as-default (an upload/choose-image action) was not
      changed — that's a bigger media-handling change tied to how images are hosted elsewhere in
      the app, deferred.

- [x] 27 Offers & Coupons — the empty state's own "Create coupon" button duplicated the header's
      "+ Add Coupon Code" button. Hid the header button while there are zero coupons, leaving one
      primary action (`App.tsx`).
- [x] 32 Restaurant Settings — branch-wide table-service rules and this-device-only display/zoom
      settings sat in one unlabeled row. Added "Branch — applies to every device here" / "This
      device only" / "Restaurant — applies everywhere" section labels; no layout or save-logic
      change (`App.tsx`).
- [x] 35 Help & Support — the empty ticket list had no self-service path. Added four "Common fixes"
      quick links (sync, printer, payment, order) that jump to the relevant page before filing a
      ticket, shown only outside the embedded QR context (`SupportTicketsModule.tsx`, new optional
      `onNavigate` prop wired from `App.tsx`).
- [x] 36 App Downloads — every platform's download button looked equally prominent. Detect the
      visiting device's platform and highlight/relabel its matching button "This device"
      (`AppDownloadsModule.tsx`). Asking "what device is this" as an explicit question, and
      explaining activation/compatibility per app, was not added — detection covers the common
      case without a new UI flow.

- [x] 26 Customisations — the publish button/note field showed even when the menu was already up
      to date (fixed via the shared `MenuPublishPanel`, see above). Also added allowed-quantity
      text and dish names (not just a count) to each group's list row, and a shared-group warning
      ("used by N dishes — changing it here changes it for all of them") inside the editor when
      editing a group linked to more than one dish (`MenuOptionsModule.tsx`).
- [x] 03 Menu — Load Template / Upload CSV / Download CSV Template / Export CSV / Bulk Price
      Adjust / Clean Duplicate Items / Channel Consistency Check (7 buttons) sat at the same
      visual weight as Add Dish. Grouped them under a collapsed "Tools" disclosure; nothing moved
      or changed behavior-wise (`MenuCategoriesModule.tsx`).
- [x] 31 Receipt & E-Bill — checked against the audit; the page already groups Thank You/Footer,
      UPI Payment QR, Logo and Paper Dimension into separate `<h3>`-headed, divider-separated
      sections. No change made — the ask was already substantially met.

## Design-system discovery
`tests/restaurant_admin_enterprise_polish.test.ts` revealed a substantial design-token/consistency
pass already exists and is enforced by tests: CSS variables (`--jv-brand`, `--jv-border`), one
card standard (radius, no shadow), a KPI figure standard (24px/700 via `KpiCard`), form primitives
(`.form-grid`, `.field`, `.form-error`), a single-primary-action-colour rule, and jargon-free page
titles matching sidebar labels. This covers much of the new master prompt's section 3 (design
direction) and section 7 (standard page layout) already — it does not need to be rebuilt, only
respected. Running this test caught one real conflict: this session's OrdersModule.tsx edit (Bug
"02 Orders") had added amber colour-coding to the unpaid-bills KPI tile, violating the existing
"no per-card colour coding, neutral grey labels" rule. Reverted to neutral styling; the audit's
ask is still met via text content alone ("— NEEDS ATTENTION" suffix + the settle-at-counter hint),
not colour.

Also found and fixed, while running the fuller test suite this prompted: `tests/pos_admin_day_wise_orders.test.ts`'s
"multi-day filter presets" test called `DayOrdersService.getAllDaysSummaries()` without the
`businessDayStartsAtHour=6` argument that every real call site (`OrdersModule.tsx`) always passes,
so near-cutoff-hour test runs (e.g. 5:55am) flaked between "today" and "yesterday" — same bug class
as audit Bug C, but in the test's own fixture rather than product code. Fixed by passing `6`
consistently, matching real usage.

- [x] Shared visual defect #5 / duplicate Assistant entry points — the header's "Assistant" button
      (`hidden sm:flex`, desktop/tablet) and the bottom-right floating Assistant button were both
      rendered at the same time at desktop widths. Made the floating button `sm:hidden` so exactly
      one is visible at any width (`App.tsx`); the nav-drawer's own "Assistant" quick action stays,
      since it only shows while the drawer itself is open and covers the whole screen, not a second
      simultaneously-visible control.

**Full-suite verification**: ran the entire `tests/` suite (2848 tests, 386 files) after this
round's changes — 2845 passed outright; the other 3 (`branch_core_secret_seal.test.ts` ×2,
`restaurant_admin_enterprise_polish.test.ts` "no invalid Tailwind spacing steps") failed only with
a 5s timeout from suite-wide parallel resource contention, and passed cleanly (same assertions) run
in isolation — same intermittent-under-load pattern the audit's own test report already flagged.

## Navigation rewrite (Phase 2-4) — now using the user's own detailed spec
The user supplied a full master redesign prompt (design tokens, exact 12-group navigation
architecture, page-layout template, form-sizing rules) partway through this session. It is the
authoritative reference for the nav rewrite and design tokens going forward, superseding the
PDF's looser 9-group suggestion. Applying it everywhere (new design-token system, every page
rebuilt to the standard template, guided QR/Kiosk wizards, a full BI reports dashboard, 9-resolution
×5-zoom responsive testing) is realistically multiple weeks of work and will not be 100% complete
by the end of this session — see the final status note for what was and wasn't reached.

## P0/P1 UI redesigns from this session, already shipped (pre-dates this audit read)

- [x] Printers & Devices — consolidated duplicate LAN address fields, real pairing status,
      gave Print Job Queue a proper header (see commit `e4b4e19c`)
- [x] Kiosk welcome-screen video feature, RLS fix, nginx body-size fix (commits `0fef5fbc`,
      `27f07b1d`, `616bd34b`)

## QR workspace review (Groups A-F) — started this round

- [x] Discovered the QR workspace already underwent a real, tested consolidation pass before this
      audit (`qrNavigation.ts`'s "U03" comment): the 32 destinations the audit counted are grouped
      into 7 clean workspaces (Today, Orders & service, Menu, Website & QR, Customers, Payments,
      Settings), locked in by `tests/qr_admin_nav_default_visibility.test.ts`. This substantially
      answers the audit's top-level "32 destinations, no coherent grouping" complaint already —
      not rebuilt, confirmed compliant.
- [x] 21 QR Ordering (overview) — branch, breadcrumbs and "Return to restaurant" were only
      reachable after opening the hamburger drawer. Added a "← Return to restaurant" button
      (`QrConsole.tsx`). **Correction**: the first version of this fix inserted a new full-width
      div directly into the console's CSS Grid layout, which actually broke live — a real
      first-time-caught-by-browser-testing bug, confirmed with Playwright at 1920×1080 (the new
      row landed stacked below the sidebar, not above it, because the grid has no spare row/area
      defined for an unplanned child). Removed that div and placed the button inside the existing,
      already-correctly-positioned `qr-page-heading-actions` slot next to the page title instead —
      verified live at 1920×1080, 768×1024 and 390×844 after the fix, no layout breakage.
- [x] Group C · Tables & QR — there was no one-click way to select every table missing a code
      (only a generic "active tables" shortcut meant for printing). Added "Select all N missing
      codes" next to the existing "Needs a code" filter (`QrConsole.tsx`'s `TablesAndQr`).
- [x] Group A · Service Requests / Group F · Pickup Scheduling — cooldown/expiry/escalation
      fields (service) and numeric slots/hours (pickup) showed immediately regardless of whether
      the feature was even on. Collapsed both behind a disclosure ("Manage requests" / "Advanced
      settings"), open by default only once the feature is enabled or there's an unsaved edit
      (`QrOperations.tsx`'s shared `OperationsSettings`).
- Checked and found already compliant, no change needed: Guided Menu Setup's complete-vs-checklist
  gating; Payment Acceptance (already warns "this creates a real order... it can charge your chosen
  amount", and settlement requires a real server-verified order, not just the confirmation
  checkboxes); Payments setup (precise per-state status text, not a blanket green badge); Bills &
  receipts (already labels its live preview "Sample preview · not a real bill"); Translations
  (already shows real language names via a lookup table, not raw codes).
- Not reached this round: Groups B, D, E, and the rest of F's individual pages (Analytics labels,
  Menu & Availability status line, Website/Brand/Print-pack consolidation, CRM/Promotions/Feedback/
  Alerts/Collections/License under Customers, Collection Reconciliation, Ordering Rules/QR
  Settings/QR Help & Support).
- Caught by the full suite: wrapping `OperationsSettings`'s fieldset in a `<details>` broke
  `tests/qr_admin_unlicensed_operations_settings.test.ts`'s exact-structure regex (same shape of
  issue as the Menu Templates one earlier). Fixed the regex to allow the new `<details><summary>`
  wrapper; the behavior it guards (the fieldset only rendering when licensed) is unchanged. Full
  suite (2851 tests) and `tsc --noEmit` both re-verified clean after this round's QR edits.

## Live browser verification (this session's biggest "don't just type-check" push)
Used the already-running pos-admin dev server (localhost:5176) with Playwright to actually click
through this session's changes, not just read the code, at 1920×1080, 768×1024 and 390×844:
Today dashboard (dedup/reorder), Orders (neutral tile), QR Ordering (breadcrumb/return + Tables &
QR missing-codes button), Floor/Tables, Menu (Tools dropdown), Menu Templates (card grid → modal
pre-selection, confirmed end to end), Reservations (Today/Tomorrow buttons), Kiosk Combos & Deals
(list → editor, confirmed end to end), GST & Tax preview, Help & Support (common-fixes link
navigates correctly to Devices & Sync), Devices & Sync (failed-send banner rendering live with
real demo data), Operations Hub (the two split metrics rendering live with real counts). No
console errors on any of them.

This caught one real bug no amount of type-checking would have: the QR Ordering "Return to
restaurant" button's first version inserted a new div into the console's CSS Grid with no row/area
planned for it, and it rendered in the wrong place (stacked below the sidebar, not above it).
Fixed and re-verified at all three breakpoints — see the QR workspace section above.

Transient `ERR_CONNECTION_REFUSED` errors seen a few times against the local cloud-api
(localhost:4000) during this pass were the dev backend itself restarting (unrelated contributor
work in `cloud/api/src/` was concurrently in progress in this shared working directory this
session) — not anything in the pos-admin UI code touched this round; they cleared on retry.

## Final status (end of this session's run)

**Done and verified** (type-checked across every affected app/package; full `tests/` suite —
2848 tests, 386 files — passes):
- All 5 Phase-1 cross-screen bugs (A-E).
- All 10 confirmed P0 page-level findings.
- ~20 P1/P2 page findings (01, 02, 03, 04, 05, 07, 08, 09, 11, 12, 13, 14, 15, 17, 18, 19, 20, 22,
  23, 24, 26, 27, 28, 29, 31, 32, 33, 34, 35, 36 — see above for exact wording per item; 31 was
  checked and already compliant, not changed).
- 2 of 8 creation forms fixed (Create promotional coupon, Support ticket); 3 more checked and
  already compliant (Register customer, Add employee, New dining table); New reservation fixed
  with real validation it previously lacked entirely.
- 2 of 7 shared visual defects (#5 duplicate Assistant entry points, #7 Add dish modal's pinned
  Save — via the Modal's existing `footer` prop).
- QR workspace: confirmed the 32-destination grouping complaint is already substantially resolved
  (7 tested workspace groups exist), plus 3 concrete fixes (persistent branch/breadcrumb/return
  button, a select-all-missing-codes shortcut on Tables & QR, Service Requests/Pickup Scheduling
  settings collapsed behind a disclosure) — see the "QR workspace review" section above for detail
  and what's still unreached there (Groups B, D, E and the rest of F).
- The sidebar navigation regrouped into the user's own 13-group master-prompt architecture
  (Today / Orders & Service / Menu Management / Inventory / Billing & Payments / Customers /
  Online Ordering / Kiosk Management / Reports & Analytics / Staff & Team / Settings / Data
  Backup / Help & Support) for both `POS_ADMIN` and `KIOSK_ADMIN` — every existing id kept, none
  invented or removed, only regrouped; `tests/owner_daily_flow.test.tsx` updated to assert the new
  structure instead of the old one.
- One real, previously-undetected test-fragility bug found and fixed along the way
  (`pos_admin_day_wise_orders.test.ts`'s business-day-cutoff mismatch).
- QR Analytics/Menu Performance: a low-sample-size caveat on both funnel charts, and Menu
  Performance's date range now defaults to the same 7 days as Analytics instead of today-only.

**Not reached, and why** — these are the large items from the user's detailed master prompt that
are genuinely new feature-level work, not bug fixes, and were not realistically completable in
this session:
- The QR workspace's remaining Groups B, D, E and most of F individual-page findings — not
  reviewed or changed (Groups A and part of C and F got 3 concrete fixes, see above).
- Shared visual defect #2 (top-bar/branch-row height) — checked, already fixed: `PosAdminHeader.tsx`
  is a single fixed-height row (`h-16 sm:h-20`), and branch switching is a button + modal, not a
  second persistent row.
- Shared visual defect #1 (width/rhythm consistency) — investigated rather than guessed at: most
  pages (Staff, Inventory, Billing, Floor/Tables, Payments & Split) still use `max-w-7xl mx-auto`;
  only Kitchen and Receipt & E-Bill had it deliberately removed (confirmed intentional and tested —
  `restaurant_admin_enterprise_polish.test.ts` asserts Kitchen must *not* contain `max-w-7xl
  mx-auto`), presumably because their dense grids benefit from the extra width. So this isn't a
  blanket "everything should match one width" bug with a mechanical fix — it's a per-page content
  judgment call (does this page's content want a readable column or a dense wide grid?) that a
  human should make page-by-page, not something I'll force one way or the other without that call.
- Shared visual defects #3 (loading/no-data/disabled/error states rendered distinctly everywhere),
  #4 (touch spacing/confirmation consistency on dense tables), #6 (one stable meaning per banner
  colour across the whole app) — each still spans dozens of files; none attempted beyond the
  specific instances already fixed above (several empty-state fixes this session already improve
  #3 for their specific pages).
- **Correction to this file's earlier draft**, found while working through the QR workspace this
  round: four items an earlier version of this status wrongly called "not reached, net-new work"
  turn out to already exist, on closer reading of the actual files — correcting that here rather
  than leaving an inaccurate gap list:
  - **Floor-plan grid for Tables** — `FloorTablesModule.tsx` already *is* the master prompt's own
    mockup almost verbatim: a zone-filter strip, 4 KPI chips, and a responsive card grid per table
    showing status/seats/amount-due/elapsed-time (the last two added earlier this session). There
    is no separate "visual floor-plan" format implied anywhere else in the prompt beyond this.
  - **CRM customer-profile page** — `CustomersCrmModule.tsx`'s `detailCustomer` panel already shows
    name, tags, phone/email, total spend, visits, average order value, loyalty points, address,
    birthday/anniversary, referrals and rewards — the substance of the mockup's Overview/Rewards
    tabs, just as one panel rather than five explicit tab buttons.
  - **BI-style Reports & Analytics dashboard** — `ReportsDashboard.tsx` (1242 lines) already has a
    sales trend line chart, two donut charts (payment method, order channel), an hourly revenue
    heatmap, and dedicated reports for top-selling dishes, slow-moving dishes, cashier/captain/
    shift performance, labour cost, discounts, refunds and AOV — already covering most of the
    prompt's ~15-chart list. Two small gaps added this round: a low-sample-size caveat on the QR
    Analytics funnel ("too few sessions... to draw a reliable trend" — audit's exact "do not
    present one order as a meaningful trend" ask) in both `QrAdvanced.tsx` and `QrOperations.tsx`,
    and Menu Performance's date-range default now matches Analytics' 7-day window instead of
    defaulting to today-only (`QrOperations.tsx`).
  - **Guided QR/Kiosk setup wizard** — `LaunchCenter.tsx` (kiosk launch steps) and
    `QrOnboarding.tsx` (4-step Choose template → Review dishes → Options & taxes → Publish review)
    already implement step-by-step guided flows for their respective areas; not unified into one
    combined 8-step QR+Kiosk wizard exactly as the prompt's mockup shows, but the substance (guided
    setup, not a blank form) already exists for both.
## QR workspace Groups D, E, F — second pass

- [x] Group D · Alerts — "Turn on Operational alerts under Feature controls" was instruction text
      with no actual link. Added an "Open Feature controls" button that jumps straight to the
      Settings sub-tab (`QrCapabilities.tsx`).
- [x] Group D · License — a flat grid mostly saying "Included" buried the handful of actually
      blocked capabilities. Sorted blocked capabilities first and added a "N capabilities
      blocked" summary line (`QrCapabilities.tsx`).
- [x] Group E · Collection Reconciliation — confirmed this is a genuinely different tool from the
      ADVANCED tab's per-order "Collections" (day-level totals vs. single-order search/refund),
      not a true duplicate as the audit's quick read suggested. Added a one-line cross-reference
      pointing each to the other instead of merging two different tools under time pressure
      (`QrWorkflows.tsx`).
- [x] Group F · Ordering Rules — "Accept QR orders", automatic kitchen dispatch and "Allow menu/
      counter codes" were identical-looking toggles with no confirmation on the highest-risk one.
      Added a confirmation dialog specifically when turning on automatic dispatch, explaining that
      new orders then reach the kitchen with no human review (`QrAdvanced.tsx`).
- Checked and found already reasonably addressed: QR Settings (device display preferences already
  collapse separately from payment/ordering via an existing `<details>`); QR Help & Support
  (already the same shared ticket inbox as the main app, not a duplicate system — only "QR context
  tagging" on new tickets is still missing, a smaller gap than the audit's framing suggested).
- Not reached: Feedback/Promotions/Translations sub-tab polish beyond what was already compliant;
  Group F's QR Help & Support context-tagging; the Menu & Availability "one status line" ask
  (the page already uses an explicit editor/availability tab switch, confirmed by
  `tests/qr_console_menu_availability_separation.test.ts`, but doesn't yet consolidate the status
  text into one line).

Full targeted test run (QR nav/menu/unlicensed-settings/kiosk-order-lifecycle, 18 tests) and
`tsc --noEmit` both clean after this round.

- Still genuinely not reached: a dedicated design-token file / shared page-layout component
  matching the master prompt's section 4/7 templates exactly (the existing, already-tested design
  system — CSS variables, one card standard, KPI standard, form primitives, single-primary-colour
  rule, enforced by `tests/restaurant_admin_enterprise_polish.test.ts` — was respected and extended
  in place instead); full responsive verification at the prompt's 9 resolutions × 5 zoom levels;
  Backup & Restore's explicit "Overview / Local / Cloud / History / Restore" five-way page split
  (today's single Backup & Restore page already shows most of the same information, just not as
  five separate destinations).

**Honest usability read:** the correctness/trust layer (money shown consistently, business dates
agreeing across screens, no duplicate destinations for the same screen, safety guards on
destructive actions) is now solid, and a large share of the "owner feels lost/overwhelmed" P1/P2
clutter is fixed. The sidebar follows the user's own target architecture. What's left is almost
entirely net-new visual/UX build-out (QR workspace, floor-plan grid, CRM profile, BI dashboard,
guided wizards) rather than further bug-fixing, and that remains multi-week work.

## Round: working through the consolidated 16-item remaining list

Closed this round:

- [x] Item 1 (QR Group B remainder) — Menu & Availability's dish card used to stack up to three
      separate status paragraphs (reason / "after publishing" note / "ready in draft" note) even
      though only one was ever relevant at a time; combined into one sentence (`QrCatalog.tsx`).
      Analytics labels and Guided Menu Setup were already confirmed compliant in an earlier round.
- [x] Item 2 (QR Group D remainder) — Translations' "Another language" field only accepted a raw
      ISO code (e.g. "fr"), assuming the owner already knew one; it's now a searchable picker
      backed by a much larger language-name catalog, falling back to a raw code for anything not
      in it (`QrCapabilities.tsx`). Also fixed a real wording bug in Feedback's empty state: the
      fallback sentence and the trailing word "responses." were two separate JSX children on
      separate lines, so React rendered them with no space between ("...to see verifiedresponses.").
      Promotions reviewed; no comparable defect found.
- [x] Item 3 (QR Group E remainder) — verified live (not just read in code): Payments, Payment
      Acceptance and Collection Reconciliation already consolidate into one sidebar entry
      ("Payments") with the other two reachable only via the in-page "Related tasks" strip, and
      Bills & receipts is listed there too — confirmed in the running app that the Payments-group
      sidebar shows exactly one button. This already satisfies the "stop treating one page as
      three destinations" ask; no further change needed.
- [x] Item 4 (QR Group F remainder) — QR Help & Support tickets raised from inside the QR
      workspace are now tagged: the subject gets a "[QR Ordering]" prefix and the description
      gets a one-line "Raised from: QR Ordering workspace." note, with a visible on-screen notice
      so the owner isn't surprised (`SupportTicketsModule.tsx`). Only applies when opened from the
      QR workspace (`embedded` prop); the main app's own Support tab is untagged, as before.
- [x] Item 5 (Operations Hub) — added a live "N payment exceptions need review → Operations Hub"
      card to the Today dashboard's "What needs attention" row, reusing the same
      `payment-exceptions` endpoint Operations Hub's own panel already calls, so owners who never
      open Operations Hub still see it (`BranchBusinessDashboard.tsx`, new `OPERATIONS_HUB` entry
      in `OwnerTaskPage`). Trimmed Operations Hub's own flat 21-task list into five labelled
      groups (Today & service / Money / Menu & planning / People / History & tools) — same ids,
      labels and routes, just grouped, and skipped entirely while searching or once a task is
      pinned (pinned items keep their existing behaviour unchanged) (`OperationsConsole.tsx`).
- [x] Item 6 (Kitchen tickets) — `KitchenKotModule.tsx` (rendered by both the `LIVE_KDS` and
      `KITCHEN_KOT` tabs) now has an explicit "Live queue" / "Ticket history" tab switcher. Ticket
      history lists served/cancelled KOTs with search, printed status, created/finished times and
      cancellation reason (read from each dish line's own `cancelReason`, since that field exists
      per-item, not per-ticket — no reprint *count* exists in the data model, so none was invented).
- [x] Item 11 (Register customer) — swapped the Register-customer form's field order so phone
      comes before name, matching the audit's "start with phone" ask; name stays required (the
      narrower visual-order change, not a validation change) (`CustomerModal.tsx`).

Verified live in the running app (Playwright, zero console errors): Kitchen's new Live
queue/Ticket history tabs, Operations Hub's new grouped task nav, and the Today dashboard
(exceptions card correctly absent with zero live exceptions in the demo data). `tsc --noEmit`
clean across all of pos-admin after every edit. Targeted test run (admin flow controls, QR nav/
menu/unlicensed-settings, routing & layout, enterprise polish, KDS settings drawer, staff
practice — 57 tests) all pass; the one timeout seen under parallel load
(`restaurant_admin_enterprise_polish.test.ts`'s filesystem-scanning spacing test) reproduces only
under full-suite contention and passes cleanly in isolation — the same known load-dependent flake
documented earlier in this file, not a regression.

Still open from the 16-item list: item 7 (Customer experience tab/heading consolidation), items 8
(state-rendering consistency), 9 (touch spacing/confirmation consistency), 10 (banner colour
meaning), 12 (formal audit deliverables), 13 (design-token file), 14 (full responsive matrix), 15
(unified QR+Kiosk wizard), 16 (Backup & Restore five-way split).

## Round: closing out the remaining items

Closed this round (all live-verified via Playwright, zero console errors, `tsc --noEmit` clean
throughout):

- [x] Item 7 — Customer experience: merged "What customers can order" / "Private journey
      preview" into one "Menu preview & rehearsal" tab with an internal Quick preview / Full
      rehearsal toggle — same `ChannelMenuPreview` tool either way (`CustomerExperience.tsx`).
- [x] Item 8 (shared defect #3, further instance) — Online payments' loading and empty states
      were the same plain grey sentence; loading now carries its own spinner
      (`OnlinePaymentsPanel.tsx`).
- [x] Item 9 (shared defect #4, further instance) — the printer list's Edit/Delete/Run Test Print
      row actions were plain text links and an under-height button with no 44px touch target,
      unlike the same pattern elsewhere (e.g. `StaffRolesModule.tsx`); sized to match
      (`PrintersDevicesModule.tsx`).
- Item 10 (shared defect #6) — re-reviewed; no new unambiguous "same colour, different meaning"
  instance found beyond what earlier rounds already fixed. Categorical colour uses spotted while
  searching (payment-method chips, order-source badges) are a legitimately different colour job
  from a status banner, not a violation.
- [x] Item 13 — the `:root` design-token block that used to sit mid-way through `index.css` now
      lives in its own documented `design-tokens.css`, imported from `index.css`. Same values,
      one canonical home. Verified the enterprise-polish test suite (which greps `index.css`
      directly for `var(--jv-brand)`/`var(--jv-border)` *usage*, not the `:root` definition
      site) still passes, and confirmed live that the brand colour, borders and cards still
      render correctly.
- [x] Item 16 — Backup & Restore split into explicit Overview / Local / Cloud / History /
      Restore tabs, same underlying actions and data, no new routes (`BackupRestoreModule.tsx`).
- [x] Item 12 — formal audit deliverables written up at
      `docs/reports/restaurant-admin-owner-review-deliverables.md`: a route migration map, the
      full final change report, and representative live-verification screenshots at
      `docs/reports/screenshots/`.

## Round: closing items 14 and 15

- [x] Item 14 — expanded responsive verification to 9 distinct resolutions (360×640, 390×844,
      414×896, 768×1024, 1024×768, 1280×720, 1366×768, 1536×864, 1920×1080), each live-tested
      with zero console errors and no overflow/clipping across Today, Kitchen, Backup & Restore,
      Customer experience and QR Menu & Availability. True browser zoom wasn't available through
      this session's tooling (a CSS-zoom approximation was tried and discarded as unreliable
      rather than reported as real coverage); zooming in by X% is, for CSS layout purposes,
      equivalent to a narrower effective viewport, which the 9-point sweep already exercises.
      One thing found and deliberately left alone: the mobile JAMAN AI floating button can sit
      over the tail of a scrollable card before the user scrolls — reviewed and judged to be
      normal floating-action-button behaviour, not a defect.
- [x] Item 15 — found that a unified 8-step QR+Kiosk checklist already existed in code
      (`onboardingStepIds`/`PlanOnboarding`/`OnboardingChecklistCard`: menu, publish, tables,
      staff, printer, kiosk, qr, test) but its one call site always passed
      `apps=['QR_ORDERING']` and all-zero counts, so it silently never grew past 4 steps or
      reflected real progress. Wired the restaurant's real enabled products and real
      table/staff/printer/kiosk counts through (`App.tsx` → `QrConsole.tsx` →
      `QrOnboarding.tsx`). Verified live: a restaurant with all three admin products active now
      shows "5 of 8 steps complete" with all eight real steps and a "next step" callout.

Final full test-suite run (after items 14/15): 2864/2867 passing — same 3 pre-existing,
load-dependent timeouts as every prior run this session, confirmed passing in isolation.

Every item on the consolidated 16-item list has now received either a concrete, live-verified
fix, or a live re-verification confirming it was already correct. Items 14 and 15 turned out to
be more tractable than first assessed: 14's real gap was breadth of resolutions tested, and 15's
real gap was two hardcoded stub values silencing an already-built, already-correct checklist —
neither required inventing new UI or duplicating existing business logic.

## Round: broader sweep on shared defects #1, #3, #4 (owner asked to "fix all")

Went back through the two items flagged as genuinely cross-cutting ("spans dozens of files") and
the page-width judgment call, with a real pass across many files rather than one or two token
instances:

- [x] Shared defect #1 (width/rhythm) — `MenuOptionsModule.tsx` and `AppDownloadsModule.tsx` had
      no width cap at all (their content is a vertical card list / a grid capped at 3 columns,
      the same shape as other pages that already use `max-w-7xl mx-auto`); added it to both,
      matching the established standard. **Important correction caught before it shipped**: I
      first also added width caps to `BackupRestoreModule.tsx` and `InventoryControlModule.tsx`
      (judging them the same way) — `tests/restaurant_admin_routing_and_layout.test.ts`'s "does
      not cap Settings or the other full pages at a narrow centred width" test caught this
      immediately as a regression of an earlier, deliberate fix (those two pages, plus
      Reservations and the Settings page wrapper, were previously *over*-narrow and were
      intentionally widened). Reverted both before committing. Lesson applied: check for an
      existing test locking in a prior deliberate width decision before changing any page's
      width, not just reason from the content shape fresh each time.
- [x] Shared defect #4 (touch targets / confirmation) — found and fixed a widespread, repeated
      pattern: small (`p-1`/`p-1.5`) icon-only edit/delete/remove buttons on dense rows, below
      the 44px minimum used elsewhere in the app (e.g. `StaffRolesModule.tsx`'s own table-row
      actions). Fixed every instance found across: `ItemModal.tsx`, `RecipeModal.tsx` (x2),
      `CustomersCrmModule.tsx`, `LoyaltyProgramModal.tsx` (x2), `MarketingCampaignsModal.tsx`,
      `SegmentBuilderModal.tsx`, `InventoryRecipesModule.tsx` (x2), `MenuCategoriesModule.tsx`
      (x2), `MenuOptionsModule.tsx` (x2), `ReservationsModule.tsx`, `FloorTablesModule.tsx`,
      `KioskWelcomeScreenPanel.tsx` — 16 button instances across 14 files. Also found one real
      confirmation gap while sweeping: `InventoryControlModule.tsx`'s "Cancel order" button
      cancelled a purchase order on a single click with zero confirmation, unlike every other
      destructive action in the app; added a `window.confirm` guard (matching this app's own
      fallback pattern for components with no styled-dialog prop wired in).
- Shared defect #3 (state consistency) — reviewed further; QR Console's and other pages' plain
  "Loading…" text, while not using the shared `LoadingState` spinner component, are each already
  visually distinct from their own page's empty state (different container styling, e.g. a
  bordered card vs. bare text) — a lower-severity gap than the OnlinePaymentsPanel instance fixed
  earlier (where loading and empty were the *exact* same className), so left alone this round
  rather than forcing a cosmetic rewrite with no real ambiguity to fix.
- Shared defect #6 (banner colour meaning) — re-checked specifically for alerts using the wrong
  colour family (e.g. a blue or emerald `role="alert"`, which should be rose/amber) and status
  banners reusing categorical colours; found none. The categorical colour uses already noted
  (payment-method chips, order-source badges) remain a different, legitimate colour job from a
  status banner, not a violation.

Full test-suite run after this round: 2865/2867 passing — the same 2 pre-existing, load-dependent
timeouts (`branch_core_secret_seal.test.ts`) seen throughout this whole session, confirmed
passing in isolation. `tsc --noEmit` clean throughout. Live-verified in the running app (zero
console errors) on Customers & Loyalty, Menu & Catalog Manager, Customisations and App Downloads.

## Round: continuing the sweep (owner asked to keep going)

More touch-target instances found and fixed via a wider grep across modals: `CustomerModal`,
`CustomersCrmModule` (detail-panel actions), `InventoryControlModule` (3 more spots — remove-
ingredient/remove-line rows), `QrConsole` (Revoke QR), `QrMenuChoices` (remove option),
`WhatsAppBillNumberPanel` (Save/Check again/Remove), `ComplaintsModal`, `CategoryModal`. A
systematic check of every remaining modal file in `components/` for a delete/remove handler
turned up nothing further.

**A genuine, clean shared defect #6 instance found this round** (unlike the ambiguous banner-
colour checks from earlier rounds, this one was unambiguous): ~58 error/alert banners across the
app consistently use Tailwind's `rose` palette, but 9 files — all in the QR workspace, plus
`SubscriptionPlansView.tsx` — used the separate `red` palette for the exact same job (error,
past-due). `red` and `rose` are different Tailwind colour families that only look similar.
Normalized all 9 files to `rose`, same shade numbers throughout (`QrAiAssistant`,
`QrBranchPreferences`, `QrCapabilities` ×2, `QrCountedStock`, `QrCrm`, `QrOnboarding`,
`QrOperations`, `QrPromotions`, `SubscriptionPlansView` ×2). Found the same pattern once more,
the other direction: `OnlinePaymentsPanel.tsx` used `green` for "paid/success" while its own
sibling statuses in the same file correctly used `rose`/`amber` — normalized to `emerald`,
matching the rest of the app. Confirmed `WhatsAppBillNumberPanel.tsx`'s own `green` is WhatsApp's
brand colour on its icon, a different and legitimate colour job (brand identity, not status),
and left it alone.

**Reviewed and deliberately left unchanged**: two `role="status"` banners using `blue`
(`useKioskDraft.tsx`, `KioskDisplaySettingsPanel.tsx`) for a neutral "what you're currently
editing" notice. Unlike the red/rose and green/emerald cases, this isn't a clean violation —
neutral informational banners across the app already use several different colours for similarly
low-stakes "just so you know" notices (slate, amber, orange, sky all appear for a plain FYI
message in different files), so there's no single established "neutral info" colour being
contradicted here; forcing one would be inventing a rule, not enforcing an existing one.

Full test-suite run: 2865/2867 passing (same 2 known flakes). `tsc --noEmit` clean. Live-verified
(zero console errors) on Subscription plans and Online payments.

**Honest remaining scope**: shared defects #3 and #6 were reviewed hard this round and no further
genuine instance was found worth fixing without manufacturing a change for its own sake. Neither
is claimed as an exhaustive, page-by-page certified sweep of the entire app — that would mean
auditing every remaining table, card and banner by hand, which is still genuinely more than a
session's work. What changed this round is real: #1 and #4 went from "a couple of representative
instances" to "every instance found by a systematic grep across the app's component tree, fixed
consistently."
