# Implementation prompt | JAMANVAAR Restaurant Admin

You are responsible for redesigning the existing Restaurant Admin in apps/restaurant-system/pos-admin. Work in the existing application and shared packages. Use the attached owner audit as the page backlog. Inspect the current branch and deployed version first. Some backup and QR changes may already exist locally. Keep working code and existing data. Produce code, tests, a route migration map, before/after screenshots and a change report.

## Goal

An owner opening the restaurant during a rush should be able to see what requires attention, find an unpaid bill, change an item's availability, check the kitchen and understand yesterday's collections without training. Optimize for these five tasks. Keep setup and platform operations available through clearly labeled secondary paths.

## Phase 1 — Fix trust and correctness

1. Trace a single order from guest submission to kitchen, bill, payment, report and receipt. Write tests with a ₹438.90 unpaid QR order, mixed cash and UPI, a partial refund, discount, reopened bill, void and failed network response. Use integer paise internally. Format every financial value consistently to two decimals, including zero. Never double count split payments or run another charge on retry.
2. Use one branch-aware business-date selector and one source of truth for period boundaries. Cover 23:59, 00:01, after midnight before closing, closed shift and a second branch. Display the actual dates under Today and Yesterday. Keep calendar reports explicit. Include timezone and filter basis in exports.
3. Unify connectivity, upload queue and backup reporting. Model terminal connection, change sync, local copy, cloud copy and verification independently. Simulate online with failed uploads, offline with queued orders, invalid activation, reconnect, full storage, corrupt file and server-only storage. Never show false success. Preserve local data. Verify repeated retries do not duplicate orders.
4. Reproduce the QR ticket that appears in the kitchen while awaiting acceptance. Follow the same ticket ID and inspect state transitions before changing code. Test manual and automatic dispatch, table moves, two competing devices, repeated taps and refresh. Only an authorized action should advance a ticket.
5. Guard shift, void, refund, publish, tax, role removal, device pairing and restore actions in both UI and API. Use confirmation and an audit record for dangerous actions. Preserve existing scope and permissions. Never expose secrets in test evidence.

## Phase 2 — Common interface and owner navigation

Create shared page header, branch scope indicator, money display, status badge, date controls, metric card, searchable responsive table, empty/error/loading state, editor drawer, confirmation dialog and dirty-state footer. Reuse current tokens and typography. Suggested starting rules are a 4/8/12/16/24/32 spacing scale, 14–16 px body copy, 22–26 px page titles, 44 px touch targets, 16–24 px card padding and a 4/2/1 metric grid. Validate these on actual devices. Provide visible keyboard focus and readable light/dark contrast.

Use one compact header and one sidebar. Put Today, Orders, Menu and Money first. Group service, stock, guests, online ordering, reports and management according to the owner audit. Keep a single branch switcher and show where changes apply. Use action words such as “Add dish”, “Open bill” and “Review failed uploads”. Replace raw codes, internal database names, inherited-scope paragraphs, unnecessary technical badges and duplicate assistant buttons. Keep one support entry. Render phone-width forms in a full-screen sheet with a visible title, Back and Save. On a laptop use a labeled drawer or dialog. Do not let sticky navigation, the keyboard or the assistant obscure the final row or save button.

Unify duplicated destinations behind aliases. Preserve role-based launch routes, old bookmarks, browser back, selected branch, entitlement checks and dirty forms. Route Kitchen progress and Kitchen tickets to one module with distinct tabs. Put welcome design inside Customer experience. Put templates and modifiers under Menu. Move account security out of Plans. Share payments, receipts, reservations, support, loyalty and feedback across channels with source filters. Keep dedicated operational controls when workflows differ.

## Phase 3 — Daily service and management

Implement Today with a compact readiness line, four live cards, an actionable queue and shortcuts to pending bills, kitchen and stock. Put onboarding below these except for a blocking prerequisite. Give Orders fast open/unpaid/history filters, a mobile card view and one order drawer. Make the table grid safe to operate without accidentally changing layout. Put shift actions in context. Make receiving, count, waste and recipe steps teach the next prerequisite. Provide owner-readable team roles, invite state, last-manager protection and separate attendance. Use contextual empty states and keep old records available if a channel is paused.

## Phase 4 — QR, kiosk and guest experience

Keep a clear path from restaurant to channel and back. Group QR into Live service, Menu, Website & QR, Guests, Money and Settings. Offer distinct paths for restaurant website QR, menu-only QR and table ordering QR. Each path needs purpose, destination preview, branch, readiness, test and print. Selecting a template must not invalidate issued codes. Bulk generation previews missing tables, skips existing codes and reports partial failures. Show draft and live differences, restore previous design and clear publish scope. Put payment test mode behind a clear sandbox badge. Real charges, live publishing and real print jobs are outside automated testing.

## Phase 5 — Analytics, backup and support

Build a sales trend, previous-period comparison, order volume by hour, payment mix, top dishes, discounts, refunds and outstanding bills. Make every chart accessible by keyboard and include a table fallback. Show gaps in received data separately from true zero sales. Use common definitions for Orders, Billing, Reports and exports. Group backup history by date and source. Show latest local, device upload and restaurant cloud copies with next due times. Keep manual upload and local export distinct. Show what a restore changes before confirmation. Separate operator health information from owner troubleshooting.

## Acceptance and delivery

* Start with the actual routes and matched components in src/App.tsx, src/adminProducts.ts, src/navSections.ts and src/navigation. Inspect components/kiosk/LaunchCenter.tsx, components/operations/OperationsConsole.tsx, the QR console, backup components and shared UI before inventing new modules.
* For each screen test empty, populated, loading, failure, denied, offline, reconnect, long text, unsaved edits, double click and branch switch. Test owner, manager, cashier and a restricted user. Run at 360×800, 390×844, 768×1024, 1366×768 and 1920×1080 plus 125% and 200% zoom. Include keyboard-only use, large text, mixed English/Hindi/Gujarati content and landscape touch screens.
* Test quick search with spaces, case, no match and clear. Check filters, pagination, sort, export scope, returning from detail, browser reload, modal focus, cancel, unsaved navigation and form validation. Compare totals against known fixture values. Test the entire real business-day flow in a disposable database with simulated payments, printer, messaging and storage.
* A page passes only if every displayed control has a meaningful outcome, an intentional disabled state with reason, or an explicit access restriction. No page-wide horizontal overflow, clipped text, hidden save buttons, empty white panels, overlapping widgets or stale information from another branch. A wide table may scroll within its own labeled region.
* Keep changes reviewable by workflow. Run relevant existing unit, integration and browser tests after each group and the full affected suite at completion. Add regression tests for each confirmed defect. Do not weaken assertions to make a build pass.
* Return a checklist with page, issue, root cause, changed files, screenshot, test result and outstanding risks. Clearly state which conditions were simulated, which were observed and which still require hardware or production verification. No production deployment or live customer actions.
