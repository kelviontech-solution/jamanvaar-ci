# CRM & Inventory — Fix List

Written 2026-12-24, from a code walk of the CRM and inventory modules (Restaurant Admin, POS, Captain, Kiosk, cloud API).

This file covers things that are **already built but wrong, risky or misleading**. New features the product is missing are in [`CRM_INVENTORY_INDUSTRY_GAP_ANALYSIS.md`](./CRM_INVENTORY_INDUSTRY_GAP_ANALYSIS.md).

**How sure each item is:**
- **Verified**: read directly in the code. The cause and effect are both visible.
- **Traced**: followed across files and device types. Not reproduced in a running app.

Baseline: the 16 existing CRM and inventory test files pass (172 tests) as of this date. None of the items below is covered by a failing test.

> **Status (2026-12-24):** most items are now fixed, and two were retracted after a second look at the code (FX-03 and part of FX-05). The current status of each is in [`CRM_INVENTORY_IMPLEMENTATION_STATUS.md`](./CRM_INVENTORY_IMPLEMENTATION_STATUS.md).

---

## High: wrong numbers or a real exposure

### FX-01 Loyalty points earned at the kiosk never reach the CRM (Traced)
- **What happens:** `kioskAdmission.ts` calls `CustomerRepository.earnPointsForOrder` on the kiosk's own local database. The `KIOSK` device type can neither read nor write `CUSTOMER` (`entity-authority.ts`), so that customer record never leaves the kiosk.
- **Why nothing picks it up:** when Restaurant Admin or POS pull the same order, `buildLocalOrderFromRemote` skips side effects. The order carries a `loyaltyPointsEarned` field, but no device writes the matching `earn:<orderId>` ledger event. The cloud only books loyalty for QR orders (`qr-loyalty-ledger.ts`).
- **Also check:** the kiosk's loyalty login calls `getOrCreateAccount` locally. That probably shows a brand-new 50-point balance instead of the guest's real one.
- **Fix:** book loyalty in one trusted place. The cloud's order sync, the way QR already works, is the cleanest choice. When a paid order with a `customerPhone` arrives, write `earn:<orderId>` to the CUSTOMER entity. The ledger key makes repeats harmless. The kiosk should then stop earning locally and read the balance from the cloud, as QR guest does.
- **Test to add:** a kiosk-paid order with a phone number ends up as an `earn:` event on Restaurant Admin's copy of that customer.

### FX-02 Stock is not given back correctly on cancel or refund (Traced)
- **Synced cancels and refunds:** `outbox.ts` re-deducts synced orders, but when an order arrives as CANCELLED or REFUNDED it only skips the deduction. It never calls `restoreForOrder`. Restaurant Admin keeps the ingredients deducted for an order that was later cancelled on POS. The code's own comment admits this for refunds; cancels have the same gap.
- **Random movement ids:** `restoreForOrder` gives its movements random ids (`sm-…`), unlike `reconcileOrder`, whose ids come from the order. If two devices both restore the same order, the ledger counts the give-back twice.
- **Fix:**
  - Give restore movements fixed ids, for example `restore:<orderId>:<lineId>:<ingredientId>:<qty>`.
  - Call the restore when a synced order moves to CANCELLED, or to REFUNDED when fully refunded.
  - Later, decide whether food already cooked counts as waste rather than a give-back (see the gap analysis, I-08).

### FX-03 ~~Any POS user can delete customers~~ (Retracted)

**Retracted on 2026-12-24.** POS delete is already manager-only (`handleDeleteCustomer` returns unless `isManagerOrAboveRole`). Restaurant Admin is owner/manager cloud sign-in only, and access is checked by role, not by permission strings. The original note follows for the record.

- **POS delete:** `PosCustomersView.tsx` calls `CustomerRepository.deleteCustomer` with no permission check, so a cashier can permanently delete a customer and their points.
- **No permissions exist:** `SEED_ROLES` has no `customer.*` or `inventory.*` permissions at all. Nothing separates who may adjust points, export the customer list, change stock, receive goods or edit recipes.
- **Cloud check is too coarse:** the cloud only checks the device type (`ENTITY_WRITE_AUTHORITY`), not the staff role.
- **Fix:**
  - Add `customer.view`, `customer.edit`, `customer.delete`, `customer.export`, `loyalty.adjust`, `inventory.view`, `inventory.adjust`, `inventory.receive`, `inventory.count`, `inventory.approve` and `recipe.edit`.
  - Give them to the seed roles. Add an optional "Storekeeper" role.
  - Check them in every screen that performs these actions.

### FX-04 The inventory and customer report tiles show the wrong report (Verified)
- **What's wrong:** `ReportsDashboard.tsx` lists 7 inventory tiles and 7 customer tiles. All 7 inventory tiles open the same `InventoryReportPanel` (low stock, movements, top wastage), and all 7 customer tiles open the same `CustomerReportPanel`.
- **Tiles that promise something they don't show:**
  - "Menu Food Cost %"
  - "Estimated Gross Margin (65-72%)": the hardcoded range is in the subtitle.
  - "Purchase vs Consumption"
  - "Repeat Visit Rate"
  - "Loyalty Points"
- **Why it matters:** an owner choosing "Menu Food Cost %" sees a stock list. That costs trust.
- **Fix:** connect each tile to real data, or remove it. The data mostly exists already:
  - `InventoryControl.getDishCosts()` gives food cost % and margin.
  - `getConsumptionReport()` gives usage.
  - Purchase totals come from goods receipts.
  - Loyalty totals come from the ledger.

### FX-05 "House Account" has no balance behind it (Partly retracted)

**Corrected on 2026-12-24.** "Wallet" is an external payment method (Paytm/PhonePe), not a gap. House Account already requires an attached customer and a manager PIN, and is recorded as `CREDIT`. What was genuinely missing, a record of who owes what, is now built as C-04. The original note follows.

- **What happens:** `PosPaymentModal.tsx` offers HOUSE_ACCOUNT ("Customer Credit / Ledger") and WALLET. They only appear as totals in the end-of-day report. No receivable, credit limit, statement or wallet balance exists anywhere.
- **Why it matters:** a bill "paid" on house account is money nobody is told to collect. That is a cash leak.
- **Fix:** hide both options until the credit ledger in the gap analysis (C-04) exists. If they stay, at least require a named customer and log an audit entry.

---

## Medium: correctness and trust

### FX-06 Plan feature flags for CRM and inventory are not enforced (Verified)
Super Admin can switch off `customerManagement` or `inventoryManagement` on a plan, but Restaurant Admin's menu only checks which apps are enabled (`navAccess.ts`). Either enforce the flags, in the menu and in the cloud's write checks, or remove them from the plan editor so nobody believes they do something.

### FX-07 Inventory actions record a fixed name, not the person who did it (Verified)
- **Where:**
  - `InventoryControlModule.tsx`: `orderedBy`, `receivedBy`, `countedBy` and `performedBy` are all `'Restaurant Admin'`.
  - `StockAdjustModal.tsx`: `performedBy` is `'Manager'`.
  - `WastageLogModal.tsx`: `performedBy` is `'Manager'`.
  - Inside `InventoryRepository`, the audit entries are also logged as `'Manager'`.
- **Why it matters:** the audit trail can't tell who adjusted stock, which is the whole point of having one.
- **Fix:** use `getCurrentAdminName()` (already used by the CRM module), and pass the actor into the repository calls.

### FX-08 Document numbers can repeat across devices (Verified)
- **Affected:** complaint numbers (`CMP-`), goods receipts (`GRN-`), purchase orders (`PO-`) and stock counts (`COUNT-`).
- **Cause:** each device works out the next number as its highest known number plus one. Two devices working offline produce the same number.
- **Fix:** add a device prefix, or use the number-lease endpoint that orders and KOTs already use.

### FX-09 Marketing campaigns are not synced (Verified)
`db.marketingCampaigns` has no sync, unlike segments, tiers and rewards. Campaigns and their "already sent to" lists live on one Restaurant Admin machine. They are lost on reinstall and invisible on another device.

### FX-10 The CRM screen hardcodes rules that the configurable settings already cover (Verified)
- **Hardcoded rules:** in `CustomersCrmModule.tsx`, VIP means `tags includes VIP || spend >= 5000 || visits >= 5`, and New and Inactive use a fixed 30 days.
- **Why it matters:** these ignore the owner's loyalty tiers and saved segments, so the CRM's "VIP" can disagree with the tier the guest sees.
- **Fix:** base the quick filters on tiers and saved segments.

### FX-11 Phone numbers are matched exactly in some places (Verified)
- **Where:** `updateCustomer`, `deleteCustomer` and `addFollowup` look up by exact phone, and the CRM's order history uses `o.customerPhone === cust.phone`.
- **Why it matters:** older records saved as "+91 …" won't match, unlike `getByPhone`, which normalises.
- **Fix:** normalise in every lookup, and run a one-time cleanup that normalises stored phone numbers.

### FX-12 Customer personal data is plain text in the cloud database (Verified)
- **The gap:** on the device, customer records are encrypted (`pii_encryption.ts`). In Postgres they sit in `SyncedEntity.payload` as plain JSON.
- **After deletion:** the customer record becomes a tombstone without the personal details, but `SyncedOrder` rows keep the phone number and name.
- **Fix:** decide and write down the policy: encrypt at the column level, or accept it with access controls and audit. The DPDP points are in the gap analysis (C-09).

---

## Low: accuracy details

- **FX-13 Batches:** when a sale is reversed, the stock comes back but no batch is refilled. Batch "remaining" quantities drift below the real stock, so expiry alerts under-count.
- **FX-14 Consumption report:** consumption value uses today's cost per unit, not the cost at the time. The cloud already freezes `unitCostPaise` per movement, so use it.
- **FX-15 Reorder suggestions:** average usage counts SALE movements and ignores SALE_REVERSAL, so it overstates usage when there are many voids.
- **FX-16 Dish auto-off:** a dish only switches itself off when an ingredient reaches zero or below, not when what's left is less than one portion (for example 50 g of paneer left for a 200 g dish). Compare against `quantityPerPortion` instead.
- **FX-17 CRM screen speed:** it loops over every order for every customer (customers × orders) and will slow down at a few thousand customers. Build a phone → orders index once per render.
- **FX-18 Captain-created customers:** Captain can create a customer locally (`CaptainCustomerModal`) but may not push customers, so the name typed at the table is lost unless the order's `customerName` carries it. Either let Captain create customers through POS or the cloud, or copy the order's name onto the profile when the order is settled.
