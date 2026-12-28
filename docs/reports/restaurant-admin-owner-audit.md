# JAMANVAAR Restaurant Admin | Owner usability audit

## Decision for the product team

Start with the owner’s opening, service and closing tasks. Give the owner one reliable answer to each of these questions within the first screen.

* Can we serve guests right now? Show branch, shift, orders waiting, oldest ticket, unavailable items and sync status.
* Where is today’s money? Show accepted order value, collected amount, refunds, unpaid amount and discrepancies. Open the matching filtered records when a number is clicked.
* What needs me? Sort urgent issues by financial or guest impact. Show the reason, age, responsible role and a single next action.
* Is my data safe? Separate sales sync, local recovery and cloud copy status. Show the last successful time and pending count. Explain what remains usable offline.

## Scope and evidence

Read-only walkthrough of the signed-in Restaurant Admin owner workspace in Edge at a 1920 × 1080 desktop resolution. The selected branch was Main Dining & Kitchen. The observations describe one restaurant and its actual data state. I opened all 36 main entries and 31 additional QR destinations. Each numbered entry covers the landing view unless a deeper screen is named. Existing user screenshots supplement the QR review. No real orders, payment collections, cash movements, tax changes, publishing, restores or permissions changes were performed. A visible button does not prove the action succeeds or is authorized. Mobile, alternate roles, keyboard-only navigation, full shift close and offline recovery need separate acceptance tests. Times refer to the session, not current live totals.

## Test evidence | 28 December 2026

* Selected 245 files from the repository's offline Vitest suite. The first run passed 1,571 of 1,572 tests across 244 fully passing files. The 15 files named pos_admin_* accounted for 65 tests, all passing. The overall run also included shared business logic, QR, kiosk, billing, inventory, sync, reporting and other admin tests. It was not 1,572 live browser scenarios.
* The one failure was tests/super_admin_copy_feedback.test.tsx line 49. A blocked clipboard test expected failed but observed idle. Rerunning just that file with the original assertions passed all four tests. Treat it as intermittent until reproduced. Review the reset timer and use controlled time in the test. There is no evidence from this failure that Restaurant Admin's clipboard is broken.
* See restaurant-admin-test-results.csv for every case. A blank rerun column means that test ran only in the broad run. The live walkthrough, the separate visual evidence PDF and the test suite cover different risks. No application source changes were made for this audit.

## First changes to ship

| Priority | Owner problem | Required outcome |
|---|---|---|
| P0 | One unpaid order appears as ₹439 in Orders and ₹438.90 in Billing. | Use integer paise and one INR formatter everywhere. Preserve full precision for settlement. Show ₹0.00 instead of negative zero. A single order must agree across Orders, Billing, reports, receipt, export and payment screen. This is a display discrepancy. An accounting error was not established. |
| P0 | Devices & sync shows a failed send while Operations hub shows zero devices needing attention. | The hub counts device connectivity. A connected terminal can still have an upload failure. Show connectivity and pending uploads separately, include the error in Today and link to a read-only queue. Keep retry idempotent. |
| P0 | Multiple money screens use different meanings for amounts. | Define order value, collected, outstanding, refund and payout. Keep open orders separate from realized sales. Explain differences inline and show date, branch, taxes and last sync on all drill-downs. |
| P1 | Onboarding, configuration and daily operations compete for the first screen. | Put live operations first. Collapse completed or optional setup. Repeat only blockers for enabled channels. |
| P1 | The same task can start in several places with inconsistent labels. | Keep one canonical editor per entity. Retain shortcuts, permissions, old links and unsaved-change protection. |
| P1 | Content widths vary widely, the header consumes two rows, and the floating assistant sits over work areas. | Use a common responsive shell. Keep branch selection clear, remove duplicate assistant entry points and reserve room for sticky actions. |

## Navigation proposal

Use one persistent branch selector. Lead with Today, Orders, Menu and Money. Allow up to three pinned pages. Put optional modules under a second level with a clear active path. Preserve existing deep links, branch constraints and permission checks.

| Group | Contents |
|---|---|
| Today | Service overview, tasks, start or close shift |
| Orders & service | Orders, kitchen, tables, reservations |
| Menu & stock | Items and categories, modifiers, recipes, stock, purchases |
| Money | Bills, payments, cash drawer, reconciliation and settlements |
| Guests | Customer profiles, loyalty, offers and feedback |
| Online ordering | QR setup, public website, kiosk setup, channel previews |
| Reports | Sales, item performance, taxes, staff, exceptions |
| Manage | Team, restaurant, printers, receipts, tax, subscription, backup, support |
| Advanced | Device diagnostics, local server, technical audit, app installation |

“Advanced” should be a disclosure inside Manage. Hide irrelevant hardware and channels by entitlement and configuration. If access is disabled, explain the reason and who can enable it. Never remove historic records for disabled modules. Never hide a financial or sync warning because a module is collapsed.

## Page-by-page findings and proposed changes


## Cross-screen bugs and follow-up tests

### A. Payment precision — confirmed, P0
I opened Orders → View, closed the dialog, then selected Yesterday in Billing. Order detail displayed ₹439 for the unpaid QR ticket. Billing showed ₹438.90 pending. The Today task link printed ₹438.9. In packages/utils/src/currency.ts, formatINR defaults to Math.round unless showDecimals is true. OrderDetailModal.tsx calls it without the flag for the total and the outstanding amount. AttentionTasks.tsx interpolates a number directly. Fix these financial render paths with one tested INR display function. Do not change the stored amount and do not silently change every whole-rupee marketing label. Include ₹0.00, ₹0.01, ₹438.90 and ₹1,23,456.78 in the regression suite.

### B. Zero unpaid versus a visible unpaid bill — confirmed ambiguity, P0
In Today, the summary action said “0 unpaid bills · ₹0” while the attention action listed QR-1 for ₹438.9. Operations Hub also counted one unpaid bill. The branch dashboard uses data.summary.pendingPayments and the attention list uses attention.unpaidBills. Different scopes may be legitimate. Use separate headings for “New unpaid bills in this period” and “All bills still open, including earlier days”. Clicking each number must return precisely the rows it counted. Test with a single unpaid order spanning midnight.

### C. Business dates — confirmed label risk, P0
Orders displayed 27 December as the active day. Yesterday in Billing also selected 27 December. Reports used 28 December for Today. I switched to Last 7 Days and opened Custom Range. ReportDataEngine.getDateRange derives the start from a canonical business day but formats the end using the current wall clock. Verify the cutoff, branch timezone, range start, date label and export. A seven-business-day range can span eight calendar labels. Make the distinction explicit rather than simply subtracting a day. Custom Range should show valid inputs and the exact range applied.

### D. Kitchen state and duplicate routes — confirmed duplicate UI, status needs reproduction
The active sidebar entry changed between Kitchen progress and Kitchen tickets while the screen content stayed identical. App.tsx renders both under the same condition. Verify the station appears only after acceptance if manual acceptance is configured. Check if the owner-facing “Cooking” state represents an unaccepted ticket. Display elapsed hours and minutes instead of a large raw minute count. Include an escalation action for an abandoned ticket.

### E. Navigation and search
I navigated into the QR workspace and returned to management, opened the order detail and closed it, selected Yesterday, changed report period, opened date controls, entered “pizza” and an impossible query in Menu search, cleared it and selected the Pizzas category followed by All Categories. Controls responded and the result layout changed. These were interaction smoke checks. They do not prove exact search ranking, counts, saved edits or export contents.

### F. What is still unproven
The screenshots capture first views, selected dialogs and specific interactions. No claim is made that all nested flows, role combinations or financial calculations were validated. Prioritize an isolated end-to-end order with a known total, a close-and-reopen business day, an offline sync retry, then a receipt and a refund. Test with a second restaurant to rule out branch and tenant leakage. The separate automated test report identifies the actual scope of existing checks.

### 01 · Today — P1
Observed “Launch & handover”, 2 of 8 checks verified, channel buttons, onboarding steps and technical disclosures above “Today at your restaurant”. A working restaurant with one kitchen order should not have to scroll to find it. Put a 4-card summary first, followed by “Needs your attention” and recent orders. Show “Finish setup · 2/8” as a compact secondary action. A takeaway outlet should never be blocked by a missing dine-in table or kiosk.

### 02 · Orders — P0
The view starts with a day ledger and summaries, including “Back to Order History (All Days)”, negative zero and small View, print and Void actions. The one unpaid order competes with empty performance tiles. Default to Open, Unpaid, All today and History tabs. Put table, age, amount, kitchen and payment status first. The primary row action is Open bill. Put Void in More with permissions, reason, confirmation and audit record. Preserve date, filters, sort and scroll when returning.

### 03 · Menu — P1
For 40 items, a new owner gets many tools at once, including template, upload, CSV, price adjustment, duplicate cleanup and channel checking. Keep Add dish, category picker and search visible. Group import/export and bulk tools under Tools. The channel warning belongs on affected items. Show per-channel availability and the impact on other branches before publishing. Keep the food photography. Add an optional dense list for quick price and stock edits.

### 04 · Customers & loyalty — P1
An empty directory still shows four zero-value metrics, many segment options and multiple marketing controls. Start with “Add your first customer” or “Import customers”. Explain how customer details arrive from billing. When populated, prioritize phone search, last visit, total spend and balance. Combine Campaigns and Marketing Campaigns into one entry with clear channel choices. Never assume a zero-profile directory proves there is no customer data while sync is failing.

### 05 · Devices & sync — P0
The failed-send warning competes with on-site server setup and menu publishing. The owner needs “What has not reached the cloud?”, “Can we keep billing?” and “When was the last successful sync?”. Show pending counts by type, oldest age, last success and retry status. Retry safely, show progress and list unresolved records. Move core pairing, ping, force sync and diagnostics into a support view. Link menu publishing to Menu.

### 06 · Operations hub — P1
The hub has its own task search, a large secondary navigation, a rush-hour section and a service queue. Today and the global search already compete for this role. Move live exceptions to Today. Keep the hub as a manager task library with search and task groups. Rename the zero-device indicator “Offline or degraded terminals” and add a separate queue health indicator. A new ticket that is aging must show elapsed time, station and the next safe action.

### 07 · Billing / Invoices — P0
The displayed accepted order value is ₹438.90, pending collection ₹438.90 and collected revenue ₹0.00. This is useful but it takes many cards, a mode toggle and filters before the actual bill is visible. Surface “1 bill awaiting payment · ₹438.90” with a direct drill-down. Lead with pending, received and refunded. Move tender and channel analysis into a collapsible breakdown. Keep open bills distinct from issued invoices. Export the active date range and filters.

### 08 · Register shifts & cash — P0
“No Active Register Shift” is clear, but a report and Record Cash Movement remain visible. Verify whether those actions are enabled. With no shift, make Open shift the only cash-changing action. Keep previous closed shifts available. Explain who must open a shift, on which register and how opening cash works. At close, show expected, counted, variance and manager approval before confirmation. Prevent duplicate submission and retain an audit trail.

### 09 · Kitchen progress — P1
The page showed one long-running QR ticket, two dishes, a station, a timer and Mark Ready. It also showed “1 Tickets”. Fix singular/plural, add clear overdue severity and an “Order received → Cooking → Ready → Served” indicator tied to authoritative status. An owner should see exceptions without being encouraged to advance production accidentally. Preserve station filters.

### 10 · Kitchen tickets — P1
I reached exactly the same Kitchen Display & KOT Station Queue from both kitchen links, with the same ticket and actions. App.tsx also routes LIVE_KDS and KITCHEN_KOT to a shared render branch. Keep one Kitchen link with Live queue and Ticket history tabs. Give history search, printed/reprinted status, time and cancellation reason. Preserve incoming links to either view. Never reprint on navigation.

### 11 · Floor / Tables — P1
Ten table cards, nine vacant and one busy. The busy card shows four guests and an order. Each card repeats an availability dropdown and small edit/delete controls. Separate live floor service from Edit layout. On the floor, show elapsed dining time, order stage, amount due and next service action. Verify that guest occupancy reflects seated people rather than seat capacity. Table QR remains a shortcut from the same table record. Guard deletion and status changes when a bill is open.

### 12 · Reservations — P2
The empty day shows three zero counters, a date input, two create actions and large blank space. Give owners Today, Tomorrow, Next seven days and a date picker, then show a timeline by time and party size. Use one creation flow with defaults. Explain walk-ins, table conflicts, branch time and whether a booking is confirmed. Do not send a customer message when merely previewing.

### 13 · Inventory & Recipes — P1
Zero ingredients, zero stock value, zero alerts and zero formulas currently look reassuring despite no setup. Show “Stock tracking not set up” with steps to add ingredients, enter opening stock, link a recipe and preview deductions. Disable recipe creation with an explanation if prerequisites are missing. Once populated, show below-minimum and negative stock by unit, last movement and estimated spend.

### 14 · Purchasing & Stock Control — P1
The empty account shows a wide row of purchase orders, receiving, suppliers, stock counts, waste, production, transfers, logs and settings before explaining that stock items are required. Lead with Add stock item and Receive stock. Group the rest into Buy, Count, Adjust and History. Return the owner to the original task after item setup. Verify partial receiving, units, duplicate submission and branch destination.

### 15 · Kiosk Terminals — P1
A large three-step activation guide remains above an existing terminal and exposes device identifiers. Start with connected terminals, latest heartbeat, assigned menu and payment readiness. Put activation in Add kiosk. Show pairing codes only when requested by an authorized owner. Hide software downloads until installation is needed. Separate reconnect from reset.

### 16 · Customer experience — P1
The top tabs and nested appearance editor create multiple headings and repeat branch scope. Keep a single preview with steps for welcome, menu, payment, receipt and guest testing. Clearly distinguish saved draft, live configuration and pending terminal refresh. Show a compact “Applies to” summary next to Publish, with the exact number of kiosks.

### 17 · Welcome screens — P1
This is also the Welcome & language editor inside Customer experience. Remove the duplicate top-level destination and deep-link to the shared editor. Use restaurant terminology consistently instead of “Hotel name”. Move Reset and Restore previous version away from Apply. Preview the actual screen dimensions with a sample name and long translation before saving.

### 18 · Kiosk Combos & Deals — P1
The landing page goes directly into a long creation form, even though an existing deal is shown as a small button. Start with a list of active, draft and expired deals showing price, savings, availability and channels. Open an editor only after selection. Replace image URL as the default with an upload/choose image action. Preview effective customer price and required selections.

### 19 · Kiosk payment settings — P0
The page repeats its own title and uses raw connection and payout states. Replace status codes with owner language. Separate “Can my customers pay?” from “Where will I receive the money?”. Show enabled methods, approval status, next step and last confirmed test. Centralize bank details under Payments and link here. Explain whether an activation request was sent and avoid duplicate submissions.

### 20 · Kiosk feedback — P2
Three empty counters and a blank strip give the owner no way forward. Show one empty state explaining the customer feedback prompt, how to preview it and where reviews arrive. When populated, prioritize recurring issues, ratings over time, responses and a kiosk filter. Combine feedback inboxes by channel while keeping privacy and permissions intact.

### 21 · QR Ordering — P1
Opening QR replaces the management sidebar with an extensive second workspace. A small ON label is easy to confuse with the status of each ordering method. Keep branch, breadcrumbs and a clearly labeled Return to restaurant button. Show readiness for each channel separately and flag unresolved tickets before promotions. Detailed review follows.

### 22 · Reports & Analytics — P0
The view leads with report controls and an online payment provider, then summary numbers. Reports showed 28 December while Orders opened on Sunday 27 December. This may be a business-day boundary. Show business date, calendar date, timezone and the cutoff explicitly. Do not label different ranges “Today” without explanation. Present net sales, orders, average bill and unpaid bills first. Add a trend with a comparison baseline, item ranking, payment mix, hour-of-day and channel filters. A click should open matching orders. Move provider detail and exports next to the related report.

### 23 · Activity history — P1
The wide audit table shows long comma-separated configuration field names and event codes. Render human-readable sentences such as “Manager changed kiosk welcome settings”, a timestamp, affected branch and a short summary. Put technical event IDs and the field-level diff in a drawer. Redact secrets and customer identifiers. Preserve the immutable event and add date, actor and action filters.

### 24 · GST & Tax — P0
The screen shows a selected GST rate and a missing-registration warning. Use one setup summary for registration, rate, pricing mode, scope and effective date. Show a sample receipt and before/after totals before applying. Confirm which branches will change. Keep historical invoices immutable. Do not automatically change tax policy based on the warning.

### 25 · Menu templates — P1
The page consists almost entirely of one distant Load Restaurant Menu Template button. It looks unfinished. Move templates inside Menu → Add/import. Show templates with cuisine, dish count, example items and a preview. Before applying, identify duplicates and give explicit merge/skip choices. Keep existing menu data unless the owner explicitly confirms a change.

### 26 · Customisations — P1
Repeated similar modifier groups and small edit/delete icons make it hard to see which dish uses which group. The guest publish panel competes with the editor even when up to date. Show group name, required/optional, allowed quantity, extra charge and linked dishes. Offer a guest preview and warn before changing a shared group. Hide unnecessary publish actions when nothing has changed.

### 27 · Offers & Coupons — P2
The empty screen offers both Add Coupon Code and Create coupon. Use one primary action and a few optional examples. Preview a qualifying basket and an ineligible basket. Show validity, branches, channels, limits and whether an offer stacks. Share the underlying campaign list with QR promotions and distinguish a combo price from a coupon.

### 28 · Team & permissions — P0
Team cards, scheduling, attendance and delivery personnel compete on one page. The single manager card exposes edit and delete icons with little explanation. Split team, schedules and attendance. Use role presets with a plain-language permission preview. Require a safe handover before removing the final authorized manager. Show invite status and branch access separately from role.

### 29 · Payments & Split — P0
The page reports zero received, labels educational material as active smart settlement and uses technical headings. Start with received, pending, refunded and reconciliation differences. Make a mixed-tender bill searchable with a full transaction timeline. Collapse the how-to article. Clarify that “received” and “paid out to bank” are different amounts. Use one term per metric across Billing and Reports.

### 30 · Printers & Devices — P1
Hardware status cards, a no-printer empty state and local server pairing share a page. Show actual configured hardware first. Distinguish detected, configured, tested, offline and unknown. A missing printer should have one guided path through model, connection, station, test and save. Move port and bridge setup into advanced support. Confirm test print before sending anything to hardware.

### 31 · Receipt & E-Bill — P1
Keep the live receipt preview. The title, branch notice, branding redirect and technical UPI fields need clearer grouping. Offer paper width, branding, tax display and payment QR in distinct sections. Label sample values, preserve draft edits when visiting branding and show which device receives the change. Test long restaurant names, mixed scripts, long item names and 58 mm paper.

### 32 · Restaurant Settings — P1
“Mixed scopes”, links to other editors, table-service rules, a zoom slider and accessibility settings appear together. Organize into Restaurant, Branch and This device. Show an affected-scope badge next to each save action. Keep device zoom out of restaurant-wide settings. A branch change should prompt on unsaved edits and reload values for the newly selected branch.

### 33 · Subscription Plans — P1
The default Plans tab starts with Change owner password, then cloud plan details, terminals and account recovery. Move password and recovery to My account → Security. Put plan name, renewal date, price, allowed devices, included features and invoices first. Explain available upgrades using owner tasks. Never show a plan as expired while the service is still loading.

### 34 · Backup & Restore — P0
Edge showed pending sync, a server-only storage warning, a 15-minute device check message, two backup actions and dense timestamp rows. A check interval is not an upload schedule. Show local recovery time, latest device upload, restaurant cloud copy, next due time and unsynced records separately. Explain that a verified copy may exclude pending changes. Group history by day. Keep destructive restore behind preview and authorization. Compare the live build with the newer local scheduler before classifying this as a new regression.

### 35 · Help & Support — P2
The landing view shows a ticket title, state and New Ticket with substantial unused space. Show common fixes for sync, printer, payment and order issues, then open tickets with last response, age and next owner. Pre-fill the current page and branch only after showing what will be shared. Never attach private records automatically.

### 36 · App Downloads — P2
Many similar orange download buttons and an unavailable release make the owner choose across products and platforms. Ask what device is being set up. Recommend the matching installer and explain activation, current version and compatibility. Keep other platforms in a secondary list. A missing release needs an explanation and a safe path back.

## QR workspace — second-level review

The owner currently enters a second admin console with 32 destinations including its own Today, Analytics, Reservations, Customers, Payments and Support. Keep channel-specific functionality inside six groups. Preserve deep links and the selected restaurant and branch. Keep the shared guest-facing website and the table order destination distinct.

### Group A · Live service

| Page | What appeared and what to change |
|---|---|
| QR Today | One attention ticket and nine tables missing codes appeared together. Give overdue service issues priority. Put missing codes under setup, show which tables are affected and provide a batch preview. |
| QR Orders | The attention alert and the order card repeat the same ticket. The QR view offers Accept / prepare while the kitchen view already lists the ticket in Cooking. Verify whether this is the same ticket and whether an unaccepted order can reach a prep station. Separate received, accepted, in preparation, ready and served. Prevent a second kitchen dispatch on acceptance. |
| Service Requests | The empty request queue immediately exposes cooldown, expiry and escalation fields. Put configuration behind Manage requests. Show waiting time, table, assigned staff and acknowledge/complete on active requests. |
| Pickup Calendar | Date and empty state take most of the view. Show upcoming time slots, capacity, promised time and handover status. If scheduled pickup is off, link to enable it with a reason. |
| Reservations | Pending, confirmed and seated bookings live apart from the main date-based reservations screen. Use the same calendar and a QR source filter. Show a badge for unconfirmed requests in both places. |
| Operations Hub | The main task console reappears inside QR. Link to the original with the QR filter applied. Preserve the previous view on Back. |

### Group B · Menu and performance

| Page | What appeared and what to change |
|---|---|
| Analytics | A funnel and order donut are helpful. Label denominators, local date cutoff and payment basis. Give the owner a next action for abandoned baskets. Do not present one order as a meaningful trend. |
| Menu & Availability | Shared menu notice, draft/live choices, build tools and publication counts all stack vertically. Show one status line with draft changes, unavailable dishes, last publish and Review changes. Use the original menu editor for shared items. |
| Guided Menu Setup | “Guest menu setup complete” coexists with an unfinished readiness checklist. Distinguish menu published from ordering tested. Give exactly one next action and ensure it opens the correct setup step. |
| Menu Performance | Eight zero metrics and multiple blank charts sit under a different default date range from Analytics. Share date selection. Show whether tracking is off, no events have arrived or there are zero conversions. Hide graphs with no usable data. |

### Group C · Website, brand and table codes

| Page | What appeared and what to change |
|---|---|
| Restaurant website | A live website status, five-step flow, three actions, templates and a phone preview compete. Keep the mobile preview. Lead with Edit draft, then Preview, then Publish. Show draft changes and how to revert before changing a live site. |
| Restaurant Page QR | The website wizard reappears at step four. Move this into Website → Share. Say “Opens your website without a table” and display the destination before download. |
| Tables & QR | One active row and nine rows without codes; repeated row actions and disabled bulk buttons. Show “Generate 9 missing codes” with branch/table confirmation, a select-all-missing shortcut and preview. Put rotate, deactivate and delete under More. Explain that rotating can invalidate printed cards. |
| Table QR Design | The design gallery uses placeholder restaurant names while the preview uses live branding. Populate thumbnails from the current branch. Offer one default template, table number, scan instruction, real-size preview and contrast check. Do not regenerate the destination when design changes. |
| QR Print Packs | The page presents ZIP, PDF and inventory controls for one active code. Make Print step three of Tables → Design → Print. Show selected count, missing codes, last printed version and safe reprint. Let users switch from all to missing or changed only. |
| Customer Branding | Another editor handles guest colors, logo, welcome text and buttons. Use a shared brand theme with explicit overrides for website, ordering and kiosk. Label which customer surfaces change before publishing. |

### Group D · Guests

| Page | What appeared and what to change |
|---|---|
| Customers & Loyalty | Loyalty setup takes priority over finding a person. Use a link to CRM filtered to QR customers. Keep setup in one Loyalty settings drawer. Explain sign-in and reward eligibility in plain language. |
| Feature controls | The guest-engagement title, plan summary, branch settings and save area consume the top of the page. Use one row per feature with Included, Enabled here and Visible to guests states. Explain prerequisites next to each switch. |
| Translations | A large “included, but switched off” warning appears above the editor. Replace raw language codes with a searchable language picker. Show untranslated item count, fallback language, test preview and a guided enable action. |
| Promotions | The same plan and disabled notices repeat before coupon entry. Start with current offers and eligibility. Link to the shared offer editor with QR channel already selected. |
| Feedback | Filters, rating breakdown and CSV actions appear in a disabled feature. Keep previous reports accessible. Explain how to collect future feedback separately from viewing past feedback. |
| Alerts | The alert screen gives a settings instruction and a disabled notice. Give a direct link to the exact alert switch. Include destination device, last successful notification and a safe test mode. |
| Collections | Selecting an order and paging by newest/older is hard to discover under Guest engagement. Move to Money. Search by order, table or amount and show a single timeline of attempts, confirmations and refunds. |
| License | A large capability grid mostly says Included. Move to Plan → Features. Prioritize blocked actions, current usage, limits and the administrator who can resolve them. |

### Group E · Money and receipts

| Page | What appeared and what to change |
|---|---|
| Payments | Online setup and default inheritance sit beside the channel toggle. Display accepted methods, who collects, example fees and estimated net receipt. Avoid showing a green ordering badge as proof that online payment works. |
| Payment Acceptance | Test checkout instructs the owner to use the real customer flow. Label clearly whether it creates a real charge. Provide a sandbox rehearsal and an explicit warning before any live payment. Never count a manual checkbox as settlement evidence. |
| Collection Reconciliation | Separate page and tab for the same workflow. Put cash due, cash recorded, digital confirmation and unresolved differences together. Allow drill-down by collector and date. Keep export and reconciliation authorization. |
| Bills & receipts | The QR receipt editor repeats header, footer and tax configuration. Inherit receipt branding by default. Show only QR-specific differences and identify the sample receipt as a preview. |

### Group F · Configuration and support

| Page | What appeared and what to change |
|---|---|
| Ordering Rules | Accept orders and automatic kitchen dispatch are near other switches with different risk. Show a short order-flow preview, branch scope, manual/automatic choice and confirmation for automatic dispatch. |
| Pickup Scheduling | Numeric slots, advance days and daily hours remain visible when scheduling is off. Collapse the form until enabled or edited. Provide copy-to-weekdays, timezone, slot conflict checks and a preview of the next three bookable slots. |
| QR Settings | Device display settings, online payment setup and ordering controls are mixed. Keep device preferences under This device. Route payment and ordering settings to their single editor. |
| QR Help & Support | The same existing support ticket appears in both consoles. Use one inbox with QR context attached and a breadcrumb back to the exact source screen. |

## Remove from the default view, preserve in the product

* Duplicate destinations for kitchen, kiosk welcome design, CRM, reservations, payments, support and QR print workflows.
* Owner password and account recovery inside the Plans landing page.
* Unconfigured hardware statistics, server pairing and technical fields in ordinary service flows.
* Zero charts, empty percentage comparisons, unexplained status codes and repeated branch notices.
* Long tutorials above active transactions. Use help on demand.
* Multiple competing orange actions and tiny unlabeled destructive icons. One primary action per task.
* Repeated Assistant buttons. Keep one accessible entry that never covers customer, total or action cells.


## Interaction checks in the signed-in test account

I opened the following eight create flows without submitting them. These findings concern discoverability, sensible defaults and layout. Validation, saved data and delivery need separate tests.

| Form | Observed design | Required change and acceptance check |
|---|---|---|
| New reservation | Compact form with date, time, party, preferred table and deposit. | Validate branch-local time and table size before taking a deposit. Keep the party details if availability changes. Test a past time, overlap and same-time adjacent bookings. |
| Add dish | The narrow modal filled almost the entire screen. Tax, portioning and quantity controls appear before any visible final action. | Keep name, price, category and availability up front. Use sections for tax, stock, modifiers and channels. Pin Cancel and Save outside the scrollable body. Test a long description, duplicate SKU and 200% zoom. |
| Register customer | Birth date, anniversary, points, referral, multiple tags, consent and notes make a first-time checkout slow. | Start with phone and optional display name where business rules permit. Check duplicates by phone. Keep rewards, important dates and marketing permissions separate, with no preselected consent. |
| Add employee | Employee identity, login PIN, role, contact and pay appear together. | Show the actual powers granted by the selected role and separate pay details. Use secure PIN entry with no disclosure to other users. Confirm before issuing access. |
| New raw ingredient | Many numeric fields with different units plus optional supplier fields. | Elicit stock unit, opening quantity and purchase unit first. Show an example conversion. Prevent an incompatible unit and never interpret an empty cost as confirmed zero. |
| Create promotional coupon | Discount and minimum order are visible with a usage limit. Validity, channel scope and stacking were not visible in this dialog. | Add a plain-language preview plus an advanced section for restrictions. Validate percentages, minimums, end dates and branch time. |
| New dining table | The form exposes floor/section, size and initial availability, including a technical-looking status. | Ask for table number and seats, suggest section, default to Available. Detect duplicate table IDs. Offer batch setup and an optional QR preview. Never create a second table for the same label on retry. |
| Support ticket | Topic, urgency and a diagnostics option are visible. The diagnostics checkbox was already selected. | Name the fields to be shared, provide a preview, exclude secrets and let the sender choose. Show success with a trackable ticket ID and protect against duplicate sends. |

## Shared visual defects

1. Width and rhythm change abruptly across routes. Orders and CRM sit in a narrower center column while kitchen, receipt and setup stretch almost edge to edge. Use a single main grid with a readable form width and wider data tables. Keep headers, gutters and button positions stable.
2. A global top bar, a branch row, local banners and secondary tabs can use most of the first screen. Keep the branch visible in one place. Use a single compact scope line when the action affects more than one branch.
3. Blank states look unfinished. The clearest examples are Menu templates, kiosk feedback and empty stock control. Use a brief explanation, a sample outcome and one next step. Render loading, no data, no matching results, disabled, denied and error differently.
4. Too many small inline controls. The order table, QR rows and table cards need labeled actions, visible focus, consistent confirmation and touch spacing. Keep destructive actions away from the main action.
5. The floating assistant appears alongside a header Assistant and sits on top of content near the lower right. Provide one entry and reserve space if a floating control remains.
6. Banner colors should carry a stable meaning. A module being included, enabled, published, paid, verified or online are different facts. Show them separately with words and timestamps.
7. A form must keep Save or the next step visible at typical laptop height. Use 90% viewport maximum height, scroll only the form body and keep the footer outside it. The narrow Add dish modal is the first example to fix.
