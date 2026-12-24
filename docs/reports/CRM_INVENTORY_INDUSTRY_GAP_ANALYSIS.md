# CRM & Inventory — Industry Gap Analysis

Written 2026-12-24. This file covers what restaurant software in the industry (especially in India) is expected to do in CRM and inventory, compared with what JAMANVAAR already does, so we build what's missing and stop building what isn't needed.

Bugs in what already exists are in [`CRM_INVENTORY_FIX_LIST.md`](./CRM_INVENTORY_FIX_LIST.md). Fix those first. Several items below build on them.

**Inputs:**
- The ChatGPT report "Restaurant CRM & Inventory Management Industry Report"
- Competitor pages and help docs: Petpooja, Toast/xtraCHEF, Square, Restroworks reviews
- Indian regulation and market news: DPDP Rules 2025, WhatsApp pricing, GST on restaurants, Zomato's data-sharing change
- A walk through this codebase

Sources are listed at the end.

**Benchmark.** This product is an offline-first, multi-terminal suite (POS, Captain, KDS, Kiosk, QR, Restaurant Admin, cloud) for Indian restaurants and small chains. The benchmark is **Petpooja** for everyday Indian workflows, and **Toast/xtraCHEF** for cost-control depth. Enterprise ERP features (approval chains, FIFO costing, AI forecasting) are left out on purpose.

**Priority meaning:**
- **P0**: a gap a paying Indian restaurant will notice in the first month, or one that makes numbers wrong.
- **P1**: expected once a restaurant is serious or has two or more outlets.
- **P2**: differentiation. Skip until P0 and P1 are done.

---

## 1. Where the product already stands (don't rebuild these)

The ChatGPT report is written as if nothing exists yet. Most of its P0 list is already built, often better than it describes. Use this table to avoid redoing work.

| ChatGPT "P0/P1" item | Status here | Where |
|---|---|---|
| Customer profiles, mobile-number lookup, order history | ✅ Built | `CustomerRepository`, `CustomersCrmModule.tsx`, POS search drawer |
| Duplicate prevention and merge | ✅ Built | phone normalisation, `scanCustomerDuplicates`, `CustomerDuplicateModal` |
| Tags, filters, saved segments | ✅ Built (dynamic segments) | `SegmentRepository`, `SegmentBuilderModal` |
| Points loyalty, tiers, rewards catalogue, referral | ✅ Built, with a ledger that can't lose points | `loyalty.ts`, `LoyaltyProgramModal` |
| No double rewards, reversal on refund | ✅ Built (`earn:` / `redeem:` / `refund:` keys) | `refundOrder` |
| Marketing consent | ✅ Captured; campaigns exclude guests who declined | `marketingConsent` |
| Complaints with status and assignment | ✅ Built and synced | `ComplaintRepository` |
| CSV import and export (formula-injection safe) | ✅ Built | `CustomerImportModal`, `toCsvRow` |
| Ingredients, categories, custom units with conversion | ✅ Built | `InventoryRepository`, `convertQuantity` |
| Recipes with automatic deduction, no double deduction across devices | ✅ Built | `reconcileOrder` |
| Stock ledger, never overwritten, synced across devices | ✅ Built (stronger than most competitors) | `inventory_ledger_sync.ts`, `InventoryMovement` |
| Suppliers, purchase orders, goods received (partial), weighted-average cost | ✅ Built | `inventory_control.ts` |
| Physical counts with variance and manager-PIN approval | ✅ Built | `recordStockCount` |
| Wastage with reason codes and photo | ✅ Built | `WastageLogModal` |
| Low, negative and out-of-stock alerts; dish auto-off | ✅ Built | `alertIfLow`, `syncDishAvailability` |
| Batches, expiry, first-expiry-first-out | ✅ Built | `InventoryBatch`, `consumeBatches` |
| Stock locations and transfers (within one outlet) | ✅ Built | `Warehouse`, `transferStock` |
| Reorder suggestions from usage | ✅ Built | `getReorderSuggestions` |
| Supplier price history | ✅ Built | `getSupplierPriceHistory` |
| Dish cost and food-cost % | ⚠️ Calculated but not shown in Reports | `getDishCosts` (see FX-04) |
| Offline operation with idempotent sync | ✅ Core architecture | whole platform |

**Conclusion.** The foundation is solid. The real gaps are the next layer: what links these pieces to how an Indian kitchen and counter actually work (modifiers, prepared items, purchase GST, credit customers, real messaging). That layer is what Petpooja sells.

---

## 2. Inventory: genuine gaps

### I-01 Modifiers and variants that consume ingredients (P0)
- **Today:** a recipe belongs to the menu item only. "Extra cheese", "Large", "No onion" and a half/full portion deduct exactly the same as the plain dish.
- **Industry:** Toast/xtraCHEF map add-on modifiers to ingredients and let removals subtract their cost.
- **Why it matters:** food cost and stock drift every day for pizza, burger, beverage and thali menus.
- **Build:**
  - Optional ingredient lines on a modifier option: `+qty`, or `−qty` for a removal.
  - A size or variant multiplier on the recipe.
  - `reconcileOrder` deducts the base recipe plus the chosen modifiers, using the same deterministic movement ids.

### I-02 Prepared items, sub-recipes and production batches (P0)
- **Today:** recipes can only use raw ingredients.
- **Industry:** Indian kitchens run on bases: gravies (makhani, white, yellow), dough, marinades, chutneys. Petpooja advertises multi-stage recipes with semi-prepared items. The ChatGPT report also names this.
- **Build:**
  - An `InventoryItem` flag `isPrepared` with its own recipe (input ingredients and output yield).
  - A "Production" action: "made 10 kg makhani gravy". It books movements out of the raw ingredients and into the prepared item, using a new pair of movement types, `PRODUCTION_OUT` and `PRODUCTION_IN`. This reuses the ledger and transfer pattern that already exists.
  - Dish recipes can then use the prepared item.
  - Cost of the prepared item = cost of its inputs ÷ yield.

### I-03 Purchase unit vs stock unit (P0)
- **Today:** goods are received in the item's stock unit only. Custom units with a factor exist, but receiving and purchase orders can't use them.
- **Example:** suppliers sell "1 tray = 30 eggs", "1 tin = 15 L", "1 bag = 25 kg". Staff currently have to convert in their heads, which is a common cause of stock errors.
- **Build:** a purchase unit and pack factor per item, optionally per supplier. Purchase orders and goods receipts take the quantity in purchase units; the ledger stays in stock units.

### I-04 Purchase invoice: GST, charges, supplier payables and payments (P0)
- **Today:** a goods receipt has a unit cost and an optional invoice number. No tax, discount, freight, or amount owed to the supplier.
- **India-specific point:** most standalone restaurants charge 5% GST **with no input tax credit**. The GST paid on purchases is a cost and belongs in the ingredient cost, not a recoverable asset. Hotel restaurants charging 18% can claim the credit.
- **Build:**
  - Tax % and amount per goods-receipt line, plus invoice-level discount and charges.
  - A restaurant setting "purchase GST is recoverable (yes/no)". When it's no, GST is added into `costPerUnit`.
  - A supplier ledger: invoices raised, payments made (cash, UPI, bank, cheque), outstanding balance, ageing.
  - Optional: a "paid from drawer" link to the existing shift cash movements.
- **Why it matters:** owners ask "how much do I owe the vegetable vendor?" every week. Today they keep that in a notebook.

### I-05 Purchase returns and short or damaged deliveries (P0)
- **Today:** nothing. A wrong delivery can only be fixed with a manual adjustment, which loses the supplier link.
- **Build:**
  - "Return to supplier" against a goods receipt, booked as a `PURCHASE_RETURN` movement. It reduces stock and the batch, and creates a debit note in the supplier ledger.
  - On receiving, allow "accepted qty" to be less than "delivered qty", with a reason.

### I-06 Actual vs theoretical (AvT) usage report (P0)
- **Today:** a count's variance against system stock exists, and so does a consumption report (sold, wasted, adjusted). There is no period report that puts them side by side.
- **Industry:** Toast's variance report compares actual and theoretical usage between two counts. Petpooja's close-of-day report compares actual with expected usage.
- **Build:** for a period between two stock counts, show per item:
  - Opening count
  - Purchases
  - Transfers in and out
  - Closing count
  - Actual usage = opening + purchases ± transfers − closing
  - Theoretical usage = recipe usage from sales + recorded waste
  - Variance in quantity and in ₹

  Sort by ₹ variance. This is mostly a query over data that already exists, so it's a cheap win and the single most valued inventory report.

### I-07 Store-to-kitchen issue (P1)
- **The common setup:** many Indian restaurants with a store room work as "store → issue to kitchen", with requisitions. Under that setup, kitchen stock is not counted daily; store stock is.
- **Build (optional, per restaurant):** an "Issue to kitchen" document. It is a transfer from a Store location to a Kitchen location, using the existing transfer engine with a requisition header.
- **Prerequisite:** make sure sale deductions come from the kitchen location.
- **Skip this** for small cafés; they deduct straight from a single stock.

### I-08 Cancel policy: cooked food is waste, not stock (P1)
- **Today:** a void, cancel or full refund always gives the ingredients back.
- **Industry:** if the kitchen already cooked the dish, those ingredients are gone.
- **Build:** use the KDS line status that already exists. If a line was started or finished, the cancel books `WASTE`, reason `CUSTOMER_RETURN` or `CANCELLED_AFTER_PREP`, instead of a give-back. Make it a restaurant setting. This depends on FX-02.

### I-09 Central kitchen, indents and transfers between branches (P1, for chains)
- **Today:** branches are separate stock books and transfers only work within one outlet.
- **Industry:** Petpooja's central kitchen flow is: the outlet raises an indent, the central kitchen approves and dispatches, and the outlet receives.
- **Build:**
  - An indent document (outlet → central kitchen).
  - A dispatch, which books stock out at the source branch.
  - A receive with accepted quantity, which books stock in at the destination branch.
  - Both ends are ledger movements with a shared transfer id.
  - The cloud already scopes movements by branch, so this needs a pair of movements on different branches plus an "in transit" state.
- **Also:** an owner view of stock across all branches (Restaurant Admin is branch-scoped per local database today).

### I-10 Par/max levels and supplier lead time in reorder (P1)
- **Today:** reorder uses the reorder level and 14-day usage, with a fixed 7-day target.
- **Build:** a par (max) level per item and a lead time in days per supplier. Suggested quantity = par − stock + usage during the lead time.
- **Also:** "Create PO from suggestions", grouped by each item's usual supplier. Today suggestions and purchase orders are separate steps.

### I-11 Daily or weekly counting sheets for top items (P1)
- **Build:** a saved "count list" (for example the 20 costliest items) that staff count daily on a tablet. It reuses `recordStockCount`. Industry calls this cycle counting; it keeps AvT meaningful without full stock-takes.

### Inventory: don't build (not worth it at this size)
- **FIFO/batch costing:** weighted average is the industry default for restaurants and is what the product has. FIFO costing adds complexity with no value for owners.
- **Multi-step purchase-order approval workflows:** one manager-PIN gate, which already exists for counts, is enough. If needed, add it on purchase orders above ₹X.
- **Server-side stock reservation at order time** (ChatGPT §9.1): this conflicts with offline-first design. The ledger already lets stock go negative and alerts on it, which is the correct trade-off for restaurants. Sales must never be blocked because the cloud is unreachable. Keep it as is. QR counted-dish stock is the one place a reservation already exists, and that is right because QR is online-only.
- **Barcode/RFID, AI demand forecasting:** P2 at best.

---

## 3. CRM: genuine gaps

### C-01 Points expiry and redemption rules (P0)
- **Today:** points never expire. There is no minimum bill to redeem, no maximum per bill, and no "earn only above ₹X".
- **Industry:** Petpooja lets owners set expiry on loyalty wallets and points. Square makes expiry optional, warns guests 14 days before, and applies a changed rule only to points earned afterwards.
- **Why it matters:** points that never expire are an open-ended debt on the books.
- **Build:**
  - Program settings: `pointsExpiryMonths`, `minBillToEarn`, `minBillToRedeem` and `maxRedeemPerBill` (points or % of the bill).
  - Expiry is booked as an `expire:<period>` ledger event, which fits the existing ledger.
  - A loyalty liability report: outstanding points × ₹ value, plus points expiring next month.

### C-02 Customer confirmation before redeeming points at POS (P0)
- **Today:** any cashier can redeem any customer's points just by typing their phone number. The QR app already has OTP sign-in (`qr-loyalty.service.ts`).
- **Industry:** Petpooja calls out OTP because "a billing-counter employee could drain a customer's wallet".
- **Build:** an OTP, sent through the WhatsApp or SMS provider in C-05, required when a redemption is above a threshold. Offline, fall back to a manager PIN.

### C-03 Feedback after the visit, with low-rating alerts (P0)
- **Today:** only kiosk star ratings exist. They are not linked to the customer, raise no alert, and have no link to complaints.
- **Industry:** Petpooja sends a rating link by WhatsApp or SMS after the meal, alerts the manager on a 2/5 "before a Google review goes up", and supports NPS.
- **Build:**
  - A feedback link on the bill and e-bill (QR code), and optionally in the post-visit message.
  - The link is tied to the order, and so to the customer.
  - A rating of 2 or below creates a notification and a draft complaint (`ComplaintRepository` already exists).
  - Report: average rating by day, by staff member and by dish.

### C-04 Customer credit / house account ledger (P0 for India)
- **Today:** the HOUSE_ACCOUNT payment option exists but no ledger does (FX-05).
- **Industry:** credit customers (offices, regulars, caterers) are common in Indian restaurants. The ChatGPT "corporate accounts" item is the larger version of this.
- **Build:**
  - Mark a customer (or a company record with GSTIN) as a credit account with a credit limit.
  - A bill paid on account becomes a receivable.
  - Record payments received, show the outstanding balance and a statement, and send WhatsApp reminders.
  - Settlement payments go into the shift and drawer like any other collection.
- **Also: prepaid wallet (top-ups).** This is the same ledger running the other way. Add it here rather than as a separate system.

### C-05 Real message sending: WhatsApp and SMS (P1, depends on the WhatsApp connector)
- **Today:** campaigns open one `wa.me` link per guest by hand, and campaigns aren't synced (FX-09).
- **What exists:** the WhatsApp connector work in `docs/integrations/` already exists.
- **Build:**
  - Approved message templates, sent through the restaurant's own WhatsApp Business account, using that existing connector.
  - Per-message delivery and read status.
  - Opt-out by reply ("STOP"), which updates `marketingConsent`.
  - Recording the redemption when a campaign coupon is used.
- **Cost to show the owner before sending:** about ₹0.86 per marketing message (Meta's India rate from 1 Jan 2026), plus the provider's fee and 18% GST. Utility messages cost about ₹0.12.
- **SMS:** needs DLT-registered templates through a compliant provider. Optional; WhatsApp alone is enough for most.
- **Never** automate a personal WhatsApp account.

### C-06 Automatic triggers (P1, after C-05)
- **Build:** rules like "birthday in 3 days → send coupon", "no visit in 45 days → win-back offer", "points expiring in 14 days → reminder" and "first visit → thank-you".
- **How:** each trigger is a saved segment plus a template plus a schedule. Segments and templates already exist; only the scheduler and the sending part are missing. The messages should run from the cloud, because the device may be offline.

### C-07 One promotion engine (P1)
- **Today:** three separate discount models.
  - Local `Coupon`, used by POS and kiosk: percentage or flat, min/max, usage limit, dates.
  - `Offer`: adds BOGO and a sales-channel field.
  - The cloud QR promotions: add branch, item, category and first-order-only.
- **Gaps against the industry list:** POS and kiosk coupons can't be limited to items or categories, a branch, a time of day ("3–6 PM") or a day of the week ("weekends"), first orders, or loyalty tiers. They also can't be marked "can't combine with other offers".
- **Build:** one promotion definition with all of these conditions, evaluated by one shared function in `packages/business`. POS, kiosk, QR and cloud all call it. Retire the duplicates.

### C-08 Guest preferences shown where service happens (P1)
- **Today:** tags (VEGAN, JAIN) and notes exist but are only shown in the CRM.
- **Industry:** a recognised regular gets a heads-up, e.g. "frequently orders Paneer Tikka, prefers less spicy".
- **Build:**
  - Allergies and dietary needs as structured fields.
  - Favourite dishes, computed from order history.
  - When a customer is attached to an order, show a one-line card on POS and Captain: tier, points, last visit, favourites, allergies, open complaint.
  - Print allergies on the KOT.

### C-09 DPDP Act readiness (P1, deadline-driven)
- **Deadline:** the DPDP Rules were notified in November 2025. The duties on consent notices, security, breach reporting and erasure start 18 months later, around **May 2027**. Restaurants using this software are the data fiduciaries; this product is the tool they rely on to comply.
- **Build:**
  - A short consent notice, in plain language, shown wherever a phone number is collected (kiosk, QR, POS) and stored with `marketingConsent` (this partly exists).
  - Withdraw consent and erase the customer in one action. Erasing should also blank the phone number and name on that customer's past orders (FX-12), keeping the bill amounts.
  - Export one customer's data on request.
  - A retention setting, for example to anonymise customers inactive for N years.
  - An audit entry whenever the customer list is exported.

### C-10 Delivery-app customers in the CRM (P1, watch)
- **News:** Zomato announced in November 2025 that, with the customer's opt-in, it will share their phone number with the restaurant, and only the phone number. Swiggy is reported to be in talks.
- **Today:** the aggregator design (UrbanPiper) is design-only.
- **When it's built:** delivery orders should attach to a CRM profile only when a real, unmasked, consented number arrives. Record the platform and its order id; never create profiles from masked numbers.

### C-11 Better CRM analytics (P1)
- **Build:**
  - RFM segments (recency, frequency, monetary) as ready-made saved segments: "Champions", "At risk", "Lost".
  - A monthly cohort retention chart.
  - Campaign results: sent → coupon used → revenue.
  - Coupon performance.
  - The loyalty liability report from C-01.
- **Fix first:** FX-04 (tiles that show the wrong panel).

### C-12 Multiple delivery addresses (P1, if delivery is offered)
`CustomerAccount.address` is one free-text string. Delivery and phone orders need several labelled addresses (home, office) with a landmark.

### CRM: don't build
- **Gender field:** ChatGPT also says "only if justified". It isn't justified here, and it adds DPDP risk.
- **AI churn prediction:** RFM "At risk" plus a win-back trigger gives the owner 90% of the value.
- **A separate customer app:** the QR guest app already plays that role.

---

## 4. What to remove or merge

| Item | Action | Reason |
|---|---|---|
| Report tiles that don't show their report (FX-04) | Connect them or remove them | They undermine trust in every other number |
| HOUSE_ACCOUNT / WALLET payment options without a ledger (FX-05) | Hide until C-04 | They hide money that is still owed |
| Three discount models (`Coupon`, `Offer`, QR promotions) | Merge into one engine (C-07) | Rules differ by channel today |
| Two CRM surfaces (the local Customers CRM, and the QR console's cloud CRM tab) | Keep one customer screen. Let the cloud API back it when online. Remove the QR-specific copy | Same data, two screens, two sets of rules |
| `inventoryManagement` / `customerManagement` plan flags (FX-06) | Enforce or remove | They are switches that do nothing |
| Hardcoded VIP (₹5000 / 5 visits) and fixed 30-day segments (FX-10) | Replace with tiers and saved segments | They contradict the owner's own settings |
| `packages/business/src/license_entitlements.ts` marketing list | Delete (already flagged in `super-admin-architecture.md`) | A fourth, unused plan catalogue |

---

## 5. Where the ChatGPT report doesn't fit this product

| ChatGPT says | For this product |
|---|---|
| "Backend must be the source of truth; don't trust frontend stock checks; reserve stock" | Wrong for an offline-first POS. The ledger, plus negative stock with alerts, is the correct design. Reserve only in online-only channels (QR already does this). |
| "API endpoints for FastAPI" | The backend is NestJS + Prisma. Ignore. |
| Database table list (§8) | Already modelled, mostly as synced records plus ledgers. Don't migrate to that schema; add only the new records listed above. |
| "Refund after preparation: do not restore ingredients" (fixed rule) | Make it a setting, driven by the KDS line status (I-08). |
| "FIFO costing" as a goal | Not needed; weighted average is the restaurant norm. |
| Corporate accounts as a separate module | Build the credit ledger (C-04); a company is just a credit customer with a GSTIN. |
| Generic "P0" list | About 80% already exists (section 1). The real P0s are I-01 to I-06 and C-01 to C-04. |

---

## 6. Suggested order

1. **Fix first:** FX-01 to FX-05, then FX-06 to FX-08. Wrong numbers and the permissions gap come before new features.
2. **Inventory accuracy:** I-01 (modifiers), I-03 (purchase units), I-06 (AvT report), then I-02 (prepared items and production).
3. **Money:** I-04 (purchase GST and supplier payables), I-05 (returns), C-04 (customer credit ledger).
4. **Loyalty rules and safety:** C-01 (expiry and limits), C-02 (OTP).
5. **Guest loop:** C-03 (feedback), C-08 (guest card on POS and Captain).
6. **Messaging:** C-05 and C-06 on top of the WhatsApp connector; C-07 (one promotion engine).
7. **Chains and compliance:** I-09 (central kitchen), I-10 and I-11, C-09 (DPDP, before May 2027), C-11.

---

## Sources

- Petpooja inventory (central kitchen, multi-stage recipes, purchase orders): https://www.petpooja.com/inventory
- Petpooja central-kitchen indent flow: https://blog.petpooja.com/procurement-cost-control/central-kitchen-management-multi-outlet-stock-guide/
- Petpooja consumption / opening + purchases − closing method: https://blog.petpooja.com/procurement-cost-control/ultimate-guide-to-restaurant-inventory-management/ and https://blog.petpooja.com/procurement-cost-control/build-consumption-report-columns-and-steps/
- Petpooja loyalty wallet (expiry, OTP, top-up): https://www.petpooja.com/restaurant-loyalty-program and https://www.petpooja.com/loyalty-wallet
- Petpooja CRM: https://www.petpooja.com/crm
- Indian loyalty software comparison (feedback alerts, NPS, WhatsApp add-ons): https://blog.petpooja.com/industry-business-guides/best-restaurant-loyalty-software-india/
- Toast inventory variance (AvT): https://support.toasttab.com/en/article/Toast-Inventory-Inventory-Variance-Reports-Canada-Ireland-and-UK and https://support.toasttab.com/en/article/xtraCHEF-Get-Started-With-Actual-vs-Theoretical-Analysis-Reports
- Toast modifier-to-recipe costing: https://support.toasttab.com/en/article/xtraCHEF-Recipe-Reporting
- Toast loyalty redemption: https://support.toasttab.com/en/article/Redeeming-Points-with-Toast-Loyalty
- Square loyalty points expiry: https://squareup.com/help/us/en/article/6462-square-loyalty-faqs
- Store-to-kitchen requisitions (Indian workflow): https://restaurantdaily.vercel.app/tools/material-requisition and https://ecampusontario.pressbooks.pub/basickitchenandfoodservicemanagement/chapter/basic-inventory-procedures/
- GST on restaurants (5% without input credit): https://tallysolutions.com/gst/gst-impact-on-restaurants and https://www.patronaccounting.com/blog/restaurant-food-business-accounting-india-gst-inventory
- DPDP Rules 2025 (notified Nov 2025, 18-month phase-in): https://pib.gov.in/PressReleasePage.aspx?PRID=2190655 and https://www.taxmann.com/post/blog/analysis-indias-dpdp-act-and-rules/
- WhatsApp Business Platform pricing: https://developers.facebook.com/docs/whatsapp/pricing and https://montymobile.com/blogs/whatsapp-business-api-pricing-in-india-inr-rates-gst-and-the-2026-currency-migration-deadline
- Zomato opt-in customer phone sharing (Nov 2025): https://www.outlookbusiness.com/news/zomato-to-end-data-masking-sharing-customer-contacts-with-restaurants-after-opt-in-consent

Vendor pages and blogs are marketing material. Their feature claims are used here only as a picture of what restaurants are told to expect, not as independently verified facts. Check the DPDP dates and WhatsApp rates against the official texts before quoting them to customers.
