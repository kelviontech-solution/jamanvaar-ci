# Legal and GST fix list

Started 2026-12-24. Live figures below are read-only counts from the production database on that date.
Status: `TODO`, `DOING`, `DONE` (code finished and tested), `LIVE` (deployed), `OWNER` (needs the owner, not code).
Code fixes went live on 2026-12-24 (commit 986936d2).

## A. GST settings for restaurants

| # | Problem | Status |
|---|---|---|
| A1 | GST is hidden inside "Customisations & Tax" as free-form "tax groups"; admins create duplicates (Padmavati bhojnalay has two 5% groups, both marked default) and nonsense rates (one is 50%) | LIVE. New "GST & Tax" page: one rate for the whole menu |
| A2 | Most restaurants have no tax group at all, so their dishes carry no tax and nothing tells the admin | DOING. New restaurants start on 5% (2.5% + 2.5%), on top. Existing ones see a warning; their data is not changed yet |
| A3 | Dish form says "No tax (0%)" for a dish with no group, but the restaurant default is charged | LIVE |
| A4 | CSV import and QR setup create another tax group instead of reusing the restaurant's own | LIVE |
| A5 | Day-end report assumes 5% instead of using the tax billed | LIVE. Uses the tax on each bill |

## B. Customer bills

| # | Problem | Status |
|---|---|---|
| B1 | Emailed PDF always says "TAX INVOICE", even with no GSTIN (no live restaurant has one saved) | LIVE. "Tax invoice" needs a GSTIN and GST charged; otherwise "Bill" or "Bill of supply" |
| B2 | POS print always ends "End of Tax Invoice" | LIVE. Same rule. The kiosk's shared receipt is untouched |
| B3 | No setting for composition-scheme restaurants, which cannot charge GST on bills | BUILT, not deployed. New "Composition scheme" choice on the GST & Tax page; bills say "Bill of Supply" with the required wording and no tax rows |
| B4 | Fallback bill numbers are random; GST needs a consecutive serial of 16 characters or fewer | BUILT, not deployed. Every POS, captain, kiosk and QR bill number is serial and at most 16 characters. QR bills used to restart at QR-1 daily. Still open: WhatsApp orders restart at WA-1 daily (code sits in the payments service) |

## C. Our own subscription invoices

| # | Problem | Status |
|---|---|---|
| C1 | Invoices name "KELVIONTECH PRIVATE LIMITED" and a GSTIN. The business is a proprietorship | LIVE. Shows only what is saved in Platform Settings; the invented values are treated as blank |
| C2 | 18% GST is always added. Live: 23 invoices carry it, 2 of them marked paid (Rs 2,880 GST) | LIVE. No GSTIN saved, no GST. Invoices already issued keep their tax |
| C3 | Two different hardcoded bank accounts and two UPI IDs are shown to restaurants | LIVE |
| C4 | Decide with a CA how to correct the invoices already issued | OWNER |

## D. Online payments

| # | Problem | Status |
|---|---|---|
| D1 | Diners' money is collected in our Razorpay account and paid out by hand. Live key; 5 restaurants active; Rs 2.05 collected, no payouts | OWNER. Deferred by the owner on 2026-12-24; must be settled before real restaurants take online payments |
| D2 | One Rs 45 payment is stuck in REFUND_PENDING since 2026-10-06 | OWNER |

## E. Privacy and security

| # | Problem | Status |
|---|---|---|
| E1 | WhatsApp marketing consent is ticked by default; customers never asked are included in campaigns | LIVE. Offers go only to guests who agreed |
| E2 | API accepts Aadhaar numbers and stores them unencrypted (live: none stored) | TODO. Part of the payments area, deferred with D1 |
| E3 | No privacy notice in the kiosk or QR ordering screens | DOING. Done for QR ordering; the kiosk needs the owner's go-ahead |
| E4 | Server logs are capped at about 30 MB; CERT-In requires 180 days | DOING. API logs raised to 500 MB; whether that covers 180 days must be checked. The proxy (visitor logs, still 10 MB) also serves other sites, so restarting it needs a planned time |
| E5 | Published privacy policy names Cashfree, not Razorpay, and omits diners' data (separate website repo) | TODO |
| E6 | Photo rights confirmed for 12 of 77 dishes | OWNER |

## F. Found while fixing (not started)

| # | Problem | Status |
|---|---|---|
| F1 | A restaurant can type any reference number under "Pay Invoice"; the invoice is marked PAID and the subscription renewed with nobody checking the money arrived (`invoices.service.ts`, `processTenantPayment`) | OWNER to decide |
| F2 | Day-end report guesses cash refunds as 30% of all refunds, always shows the cash drawer as balanced, and subtracts refunds from sales that never included them (`eod_service.ts`) | TODO |
