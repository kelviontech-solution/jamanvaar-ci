# Restaurant Admin owner audit — fix progress

Tracks `docs/reports/restaurant-admin-owner-review.pdf` (the 15-page audit) and
`.jamanvaar/owner-audit/visual-findings.pdf` (screenshots). Updated as work lands — not a
one-time snapshot. Checkbox = done and verified; everything else is still open.

**Scope note:** Phase 1 (trust/correctness bugs) is safe to fix incrementally, file by file.
Phase 2-4 (the full navigation redesign into 11 sidebar sections, merging ~36+31 duplicate
pages) is a multi-week architectural rewrite touching nearly every route in the app — it is
**not started**, and should not be, without first agreeing the exact target navigation with
the owner. Doing that silently risks breaking bookmarks, permissions and muscle memory across
the whole product at once.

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

## P0/P1 UI redesigns from this session, already shipped (pre-dates this audit read)

- [x] Printers & Devices — consolidated duplicate LAN address fields, real pairing status,
      gave Print Job Queue a proper header (see commit `e4b4e19c`)
- [x] Kiosk welcome-screen video feature, RLS fix, nginx body-size fix (commits `0fef5fbc`,
      `27f07b1d`, `616bd34b`)

## Not started (P1/P2 page findings, QR workspace groups A-F, the 8 creation forms, the 7 shared
visual defects, and the full Phase 2-4 navigation rewrite)

See the PDF directly — restating all ~90 remaining items here would just be a second copy to
keep in sync. This file tracks **status**, the PDF stays the source of **content**.
