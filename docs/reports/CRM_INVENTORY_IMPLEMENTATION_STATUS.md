# CRM & Inventory: Implementation Status

Updated 2026-12-24. This tracks what was built from [`CRM_INVENTORY_FIX_LIST.md`](./CRM_INVENTORY_FIX_LIST.md) and [`CRM_INVENTORY_INDUSTRY_GAP_ANALYSIS.md`](./CRM_INVENTORY_INDUSTRY_GAP_ANALYSIS.md), what was retracted after checking the code again, and what is left.

Regression tests for everything below are in `tests/crm_inventory_industry.test.ts` and `cloud/api/test/kiosk-loyalty-ledger.unit.spec.ts`. Verification results are at the end.

## Fix list

| Item | Status | What changed |
|---|---|---|
| FX-01 Kiosk loyalty never reached the CRM | **Fixed** | The cloud books kiosk loyalty when the paid order syncs (`cloud/api/src/modules/payments/kiosk-loyalty-ledger.ts`). It uses the restaurant's own earn rate, tiers and minimum bill, and the same `earn:<orderId>` key POS uses, so nothing is counted twice. A refund takes back the matching share of points. The kiosk no longer creates a local 50-point profile or shows a balance it cannot know. |
| FX-02 Stock not given back on synced cancel/refund | **Fixed** | Restore movements have fixed ids (`restore:<order>:<line>:<ingredient>:<qty>>0`), so two devices count a give-back once. A cancel or full refund that arrives by sync now gives stock back. |
| FX-03 POS cashier can delete customers; no CRM/inventory permissions | **Retracted** | Wrong. POS delete is already manager-only (`canEditPoints`), and Restaurant Admin is owner/manager cloud sign-in only. Permissions here are role-based (`isManagerOrAboveRole`), not permission strings. |
| FX-04 Report tiles show the wrong report | **Fixed** | Menu Food Cost % and Estimated Gross Margin show real recipe cost against sales. Ingredient Usage and Purchase vs Consumption show goods received against what was used. Loyalty Points shows points issued, redeemed and owed. Lifetime Value shows all-time spend. Repeat Visit Rate is a real figure. The hardcoded "(65-72%)" text is gone. |
| FX-05 House Account / Wallet have no balance | **Partly retracted, rest built** | Wallet is an external tender (Paytm/PhonePe), not a bug. House Account already needed a customer and a manager PIN. The missing piece, a record of who owes what, is built as C-04. |
| FX-06 Plan flags do nothing | **Fixed** | `customerManagement: false` / `inventoryManagement: false` now hide those sections in Restaurant Admin. A flag that is unset keeps the section, so no current restaurant loses anything: every active production plan has both set to true. |
| FX-07 Inventory actions logged as "Restaurant Admin" | **Fixed** | The signed-in admin's name is recorded on goods receipts, purchase orders, counts, adjustments, wastage, item and recipe edits, returns, payments and production. |
| FX-08 Document numbers can repeat across devices | **Open (low)** | Goods receipts, purchase orders and counts now sync (FX-09), so a second console continues the numbering. Two consoles working offline at the same moment can still produce the same number. |
| FX-09 Campaigns not synced | **Fixed, wider** | Campaigns sync. So do goods receipts, purchase orders, stock counts, purchase returns and supplier payments, which previously lived on one machine only. Expiry batches stay per device on purpose, because every selling device consumes them. |
| FX-10 Hardcoded VIP rule | **Fixed** | VIP follows the owner's highest loyalty tier when two or more tiers exist. The old rule applies only when no tiers are configured. |
| FX-11 Exact phone matching | **Fixed** | Update, delete, follow-up, reward and order matching all compare normalised numbers. |
| FX-12 Customer data plain in the cloud | **Partly addressed** | DPDP erasure is built (C-09). Column-level encryption in Postgres is a policy decision still open. |
| FX-13 Batches not refilled on reversal | **Fixed** | |
| FX-14 Consumption valued at today's cost | **Fixed** | Each sale records its cost at the moment of sale. |
| FX-15 Reorder usage ignores voids | **Fixed** | |
| FX-16 Dish stays on until an ingredient hits zero | **Fixed** | A dish switches off when an ingredient cannot cover one more portion. |
| FX-17 CRM screen slow at scale | **Fixed** | Orders are indexed by phone once per render. |
| FX-18 Captain-typed name lost | **Fixed** | A placeholder "Valued Guest" takes the first real name given (the settle path already passes the order's name). |

## Industry gaps

| Item | Status | Where |
|---|---|---|
| I-01 Modifiers and sizes use ingredients | **Built** | Recipe editor: "Add-ons and sizes". `InventoryRepository.lineRequirements` |
| I-02 Prepared items and production | **Built** | Purchasing & Stock Control → Production. `InventoryControl.produce` |
| I-03 Purchase pack units | **Built** | Item: "Supplier pack". Receive goods: "in tray/bag" |
| I-04 Purchase GST, charges, supplier payables | **Built** | GST % per line, charges and discount, the "GST claimed back" setting, and the supplier account with statement and payments |
| I-05 Purchase returns | **Built** | Receive goods → Return items. `InventoryControl.returnToSupplier` |
| I-06 Actual vs theoretical usage | **Built** | Purchasing & Stock Control → Costing & reports |
| I-07 Store-to-kitchen issue | Not built (P1) | Can reuse transfers between locations |
| I-08 Cooked-then-cancelled food is waste | **Built (opt-in)** | Purchasing → Settings → Costing rules |
| I-09 Central kitchen / transfers between branches | Not built (P1, chains) | |
| I-10 Par levels and lead time | **Built** | Item: "Buy back up to (par level)". Supplier: "Delivers in (days)". Reorder & expiry: "Create purchase orders" (one PO per supplier) |
| I-11 Count lists | Not built (P1) | |
| C-01 Points expiry and redemption rules | **Built** | Loyalty Program → Rules |
| C-02 Approval for large redemptions | **Built (manager PIN)** | Loyalty Program → Rules. An OTP to the guest needs a messaging provider (C-05) |
| C-03 Low ratings open a follow-up | **Built** | A kiosk rating of 2 or below opens a complaint and a notification |
| C-04 House Account ledger | **Built** | Customer profile → House Account; CRM page "due" list; credit limit checked at POS |
| C-05 / C-06 WhatsApp/SMS sending and automation | Not built | Needs the WhatsApp connector repo and a Meta business account |
| C-07 One promotion engine | Not built | Merging three working discount models is a refactor; left for a dedicated pass |
| C-08 Guest card at POS and Captain | **Built** | |
| C-09 DPDP export and erasure | **Built (part)** | Customer profile → Privacy. The consent-notice text at the kiosk, QR and POS is still to be written |
| C-10 Delivery-app customers | Not built | No aggregator integration exists yet |
| C-11 RFM / cohort analytics | Not built | The loyalty and lifetime-value reports are built (FX-04) |
| C-12 Multiple delivery addresses | Not built | |

## Verification (2026-12-24)

| Check | Result |
|---|---|
| New regression tests (`tests/crm_inventory_industry.test.ts`) | 42/42 pass |
| Cloud kiosk-loyalty unit tests | 6/6 pass |
| Full root suite (`npx vitest run`) | 2,792 pass. The 8 that fail also fail on a clean checkout of `89242c84` (before this work): device-token cookie tests, the POS order-panel test, two Restaurant Admin layout source checks, and a Super Admin margin test. One more (branch-core supervisor timing) failed once under load and passes 11/11 when run alone |
| Cloud API suite (QA Postgres, RLS role) | 1,735 pass. 3 fail identically on the clean checkout (sign-in throttle (TF-25), notification resolve, ticket reassignment notice). The receipts kiosk-ownership test flaked once and passed 3/3 on both trees: it picks "the kiosk" with `findFirst` and no ordering |
| Cloud entity-sync, kiosk payments, order sync, kiosk loyalty | 76/76 pass |
| Typecheck: root `tsc -b` and `cloud/api tsc --noEmit` | Clean (2 errors in `tests/segment_csv_export.test.ts` pre-date this work) |
| Production builds: Restaurant Admin, POS, Captain, Kiosk | All succeed |
| Real Chromium, Restaurant Admin (`tooling/testing/crm-inventory-browser-e2e.cjs`, isolated QA stack) | 12/12, three consecutive runs, no page errors. Covers: create item with pack and par; supplier with lead time; receive 2 bags at ₹1,250 + 5% GST + ₹100 charges = ₹2,725; return 5 kg at landed ₹54.50/kg; supplier owes ₹2,452.50, pays ₹452.50, leaving ₹2,000; production run; AvT table; four report tiles; loyalty rules; House Account and Privacy on a new customer; and the cloud database holding the delivery, return, payment, ledger movements and loyalty rules |
| Real Chromium, POS (`tooling/testing/crm-pos-guest-card-e2e.cjs`) | Pass. The guest card shows the attached synced customer, and every synced type is pulled without a 403 |

**Found and fixed by the browser test:** POS shares the inventory sync loop, but `SUPPLIER_PAYMENT` was first made readable by Restaurant Admin only, so every POS sync got a 403 and showed SYNC ERROR. POS can now read it (it never writes it). Separately, `InventoryRepository.createItem` was dropping par level, pack unit and production recipe on create; found by the I-10 test.

**Seen but not caused by this work:** the POS "SYNC ERROR ⚠ 1 change(s) could not be sent" on the QA terminal is TF-21 (QR order updates rejected: event id over 128 chars), already in `docs/testing/FINDINGS_LOG.md`.
