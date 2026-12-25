# QR Guest Ordering — Menu & Browsing Redesign

**Date:** 2026-12-26
**Scope:** `apps/qr-guest` (guest-facing menu/ordering) and the restaurant-admin menu-management screens that feed it (`apps/restaurant-system/pos-admin/src/components/menu/*`). Not in scope: checkout/payment, KOT routing, POS/Captain/KDS.

## Why

Live-compared our QR guest ordering page (`system.kelviontech.in/q/<token>`) against PetPooja's Dine-In QR flow (`dinein.petpooja.com`, a direct competitor product), both in a real browser, both as the actual logged-out guest would see them. Our backend/flow logic is already sound and in places *more* thoughtful than PetPooja's (dietary filter, a genuine low-bandwidth "text-only menu" mode, direct one-tap add for simple items, a persistent cart bar that already exists). The gap is specifically **visual richness of the menu browsing screen** — exactly what the person who owns this project flagged. This document is the brief for closing that gap, screen by screen, including what has to change in Restaurant Admin for a restaurant to actually produce a menu that looks this good.

## What already works (keep, don't touch)

- Direct one-tap "Add" for items with no modifiers; a picker sheet only appears when a dish actually has choices to make. PetPooja always opens a sheet, even for plain items — ours is less friction for the common case.
- Persistent bottom cart bar (`N items · ₹total · View Cart`) that survives scrolling and category switches.
- VEG / NON VEG dietary filter as a first-class top-level control, not buried in a sheet.
- "Text-only menu (save data)" toggle — a real accessibility/low-bandwidth affordance PetPooja's flow doesn't have at all. This is a genuine differentiator; keep it and make sure the redesign below doesn't regress it (the richer image-led layout must still collapse cleanly to text-only).
- Search, hero banner with restaurant photo, footer with address/hours/WhatsApp/directions.

## Mobile-specific bug (fix first, separately from the redesign)

Checked this live at a real mobile viewport (393×852), not just desktop. One genuine CSS bug, confirmed via computed styles, not guesswork:

**The sticky header ghosts scrolled content through it.** `apps/qr-guest/src/styles.css:78` (the default "CARDS" layout's `.top` rule) sets `background:rgba(255,255,255,.96)` with no `backdrop-filter`. At 96% opacity and no blur, dark item text (names, prices, the VEG badge) visibly shows through the header as it scrolls underneath — confirmed by reading the live computed style (`background-color: rgba(255, 255, 255, 0.96)`) and by screenshot (faint "Hara Bhara Kebab (6 Pcs)" / "Margherita Pizza" text ghosting through the header bar). Fix: either make it fully opaque (`rgba(255,255,255,1)` / solid), or keep the translucency but add `backdrop-filter: blur(8–12px)` (and `-webkit-backdrop-filter` for Safari) so it reads as frosted glass instead of a leak. This is a one-line CSS fix, independent of the rest of this redesign — worth shipping on its own first.

(For the record: the floating cart bar appearing to "cover" the bottom row of item cards while scrolling is normal persistent-bar behavior — PetPooja's own cart/toast bar does the same thing — not a bug, no change needed there.)

**Also worth reconsidering (deliberate, not a bug):** `styles.css:236` deliberately hides the hero photo entirely below 430px width (`.menu-hero .hero-photo {display:none}`), presumably for mobile bandwidth/space. Given this whole redesign is about making the menu feel more food-forward, and most guests will be on exactly this viewport width, this specific choice is working directly against the goal — worth revisiting (e.g. a shorter/cropped hero photo instead of none, gated behind the existing "text-only menu" toggle instead of a hard breakpoint) rather than carried forward unquestioned.

## The actual gap

### 1. Category navigation has no images
**Current:** `apps/qr-guest/src/App.tsx:363-365` renders categories as plain text pill buttons (`<button className="chip">{name}</button>`).
**Reference:** PetPooja shows a horizontal strip of real dish photos in rounded squares per category, with the active one underlined/highlighted.
**The important finding:** we don't need new backend work for this. Restaurant Admin's `MenuCategoriesModule.tsx:406-417` already computes a `categoryCover` for every category (an explicit cover photo if the owner set one, otherwise falling back to the first non-placeholder dish photo in that category) and already renders it as a 40×40 thumbnail in the admin's own category list. The guest app's category API payload should already be carrying (or can trivially be made to carry) this same cover image — this is a frontend rendering gap in `apps/qr-guest`, not a missing feature in Restaurant Admin.

**Design direction:** replace the text-pill category nav with a horizontal scrollable strip of image chips (≈64–72px square, rounded corners, photo + label below or overlaid at the bottom with a gradient), matching the existing "chip on"/"chip" active-state pattern already in the CSS, just richer. Keep a graceful fallback (today's plain-text pill) for any category that truly has no cover and no dish photos yet — never block rendering on a missing image.

### 2. Item grid — correction: this is already fine, do not rebuild it
**Correcting an error from the first pass of this doc**, caught by actually reading `styles.css` line by line instead of just the JSX: the default "CARDS" layout already renders a true photo-forward card grid — `.items { display:grid; grid-template-columns:repeat(3,...) }` (desktop) / `repeat(2,...)` (mobile, `styles.css:191`), each `.item > img` full card width at `aspect-ratio:4/3` (`styles.css:108`). The earlier draft of this section, based on reading only the `<li>` markup in `App.tsx`, wrongly assumed the CSS kept it as a single-column list — it doesn't. My own live mobile screenshots (both before and after scrolling) show this grid rendering correctly. **Do not rebuild this — it already matches PetPooja's layout closely.**

The only real, narrow gaps here, both minor polish, not structural:
- The veg/non-veg badge renders as its own pill below the photo (`.diet`, `styles.css:112`), not as a small corner badge overlapping the photo itself like PetPooja's. Purely cosmetic; low priority.
- The "Add" button is absolutely positioned over the card's bottom-right corner (`styles.css:118`, `position:absolute`), with `padding-right` on the price to avoid collision (`styles.css:117,196`) — this works today but is a fragile pairing (any future price-text length change has to remember to keep that padding in sync). Worth switching to a normal flex row (price + Add side by side, no absolute positioning) the next time this component is touched, but not worth a dedicated pass on its own.

### 3. Item detail / customization sheet — correction here too, smaller gap than first stated
**Checked the actual component (`App.tsx:410-462`) before writing this, after the §2 mistake above.** Most of what I originally wrote here was also wrong: the CTA button **already** shows a live running total that updates with qty and add-ons (`` `${initial ? 'Save changes' : `Add ${qty}`} · ${inr(unit * qty)}` ``, `App.tsx:458`), and already tells the guest exactly what's missing before they can proceed (`` `Choose ${missing.name}` ``). That part is already as good as or better than PetPooja's (ours tells you *which* required group is unmet by name; PetPooja just disables the button).

Two real, narrow gaps, both confirmed by reading the component, not assumed:
- **The CTA isn't sticky.** It's a normal `<button class="primary">` at the end of the scrollable panel (`styles.css` has no fixed/sticky rule for `.sheet .primary`) — on a dish with several modifier groups, the guest has to scroll all the way down to find it again after making choices, instead of it staying visible at the bottom of the sheet throughout, like PetPooja's.
- **The dish description disappears once the sheet opens.** It's shown on the grid card (`.idesc`) but `item.description` is never rendered anywhere inside the sheet itself — a guest who taps into a dish to customize it loses the one piece of text that told them what it actually is. PetPooja's sheet keeps the description (truncated, with "Read More") visible throughout.

**Design direction, scoped to just these two:** make the CTA `position: sticky; bottom: 0` within `.sheet .panel` (with its own solid background so content doesn't show through, same opacity-vs-blur lesson as the header bug above), and add the description back in near the top of the sheet, truncated to 2 lines with a "Read more" expand — no deeper restructure needed, the rest of the sheet is already sound.

### 4. No equivalent of "Order together with friends" (Group Order)
PetPooja has a persistent header button that opens "Order together with friends — one bill, easy ordering," with an invite flow so multiple phones at the same table build one shared cart/bill. We have no equivalent concept at all right now.
**This is a scope decision, not just a design one** — flag it as optional/phase 2 rather than bundling it into the menu visual redesign, since it needs its own session-sharing/multi-device backend design (how do two guest sessions at table 3 see the same cart safely, what happens if a group order is used across devices with the existing per-device guest-session proof mechanism). Note it here so it doesn't get silently dropped, but don't block the visual redesign on deciding this.

## Restaurant Admin changes needed to support the richer guest UI

The guest-side redesign only looks as good as the photos the restaurant actually uploads. Today:

- **Category cover photo already exists** (`CategoryModal.tsx` sets it, `MenuCategoriesModule.tsx` displays it) but it's an optional, easy-to-miss field. Once category photos become load-bearing in the guest UI (the whole point of §1 above), Restaurant Admin needs to **make this visible as a completion signal**, not just an optional field — e.g. a plain "X of Y categories have a cover photo" indicator on the Menu screen, and/or defaulting a sensible photo in from the category's own dishes automatically on creation (it already does this as a *display* fallback — surface that same fallback back to the owner as "using [dish]'s photo, replace it" rather than silently using it with no visibility).
- **Per-dish photo coverage** needs the same visibility treatment: today an item with no photo just silently shows a placeholder to the guest with no warning anywhere in Restaurant Admin that it's missing. Add a simple "N dishes have no photo yet" nudge on the Menu screen (not a hard block — a restaurant can legitimately choose to run text-only for some items), so an owner filling out "MY Restaurant" for the first time (as in the screenshots this was compared against) discovers gaps before a guest does, not after.
- **Bulk photo workflow**: uploading 50+ dish photos one at a time via `ItemModal.tsx`'s single-file picker (confirmed: base64 data-URL upload, 2MB/PNG-JPEG-WebP only, per dish) is the realistic bottleneck to actually getting a menu to look like the reference. Consider a bulk-upload mode scoped to this redesign's rollout: a grid of "dish name → drop a photo here" tiles for every photo-less dish in one screen, instead of opening each dish's edit modal individually. This is the single highest-leverage admin change for actually getting restaurants to a PetPooja-grade menu, more so than any further guest-side polish.
- **Existing master-catalog/stock-photo dishes**: several of the gap dishes in the demo restaurant already *do* have a reasonable stock/template photo (`template-photos-v1/dish-*.webp`) assigned automatically — confirm this auto-matching path is also exposed as a one-tap "use suggested photo" action in Restaurant Admin for any dish that has one available but hasn't accepted it yet, rather than only applying silently somewhere.

## Constraints / non-goals for this pass

- Do not change checkout, payment, or KOT dispatch logic — this is browsing/menu visual layer only.
- Do not regress the "text-only menu" low-bandwidth mode; every new image-led element must have a clean, already-tested fallback to the current text layout.
- Do not silently drop the one-tap-add-without-sheet behavior for simple items — that's a real UX advantage over the reference, not a gap.
- Group Order (§4) is explicitly out of scope for this pass; call it out as a separate future decision, don't implement it alongside the visual work.

## Restaurant Admin: the guided setup flow itself has real friction

Read the actual onboarding wizard (`apps/restaurant-system/pos-admin/src/components/qrconsole/QrOnboarding.tsx`) end to end, not just the menu photo gap above. This is the "Set up your guest menu" 4-step flow (Choose template → Review dishes → Options & taxes → Publish review). Concrete problems, by step:

1. **The whole guided flow only serves the prebuilt-template path.** Step 0 is a dropdown of cuisine templates (`PREBUILT_MENU_TEMPLATES`) — there is no guided path at all for a restaurant bringing its own existing menu from scratch. That's most real, already-operating restaurants, not just new ones using a template. They land straight in the unguided "Menu & Availability" screen with zero onboarding. The "MY Restaurant" test data used throughout this whole investigation (Margherita Pizza, Hara Bhara Kebab, template-photos-v1 stock photos) is itself template-sourced — so the one onboarding path that exists was the one tested; the harder, more common case (a real menu) has never had a guided flow at all.
2. **Step 1's safety checkbox is weak and the undo story is confusing.** Publishing is gated on a single "I reviewed these prices and tax settings" checkbox that covers every dish at once, however many there are — it doesn't actually force a look at each price, just an honor-system tick. Worse, the step's own helper text admits the failure mode plainly: *"A failed batch can leave draft records already saved. Retrying keeps duplicates; review all records before publishing."* — i.e., a known duplicate-record risk on retry, surfaced as a warning instead of being prevented.
3. **Step 2 ("Options & taxes") isn't really a step — it's an exit door.** It offers three unrelated actions (open a "create option group" modal, open a "create tax group" modal, or `<a href="?tab=MENU">` — leave the wizard entirely for the regular Menu & Availability screen) and a "Review publication" button that works whether or not you did any of them. Nothing on this step is required, nothing shows what (if anything) still needs doing, and the one path that actually lets you attach an option group *to a dish* requires leaving the numbered wizard and coming back. A numbered step in a guided flow that can't tell you whether it's done, and whose real work happens somewhere else, defeats the point of a wizard.
4. **No draft persistence for in-progress price edits.** Reviewed prices (`prices` state in step 1) live only in component state until "Save selected template to draft" is clicked at the very end of step 1 — a page refresh, an accidental tab close, or getting pulled away mid-setup (an owner running a live restaurant, the single most likely interruption there is) loses every price edit made so far, with only a generic "leave this page?" confirm as a safety net, not an actual save.
5. **Two separate "setup progress" systems overlap with no visible relationship.** This 4-step wizard sits above a second, broader `PlanOnboarding` checklist widget (menu/tables/staff/printers/kiosks counts) rendered at the bottom of the same screen. It's not clear from the code, and almost certainly not clear to an owner, how finishing the 4-step wizard relates to that broader checklist — whether finishing one completes an item in the other, or they're tracked completely independently.

**Recommendation:** treat this as a second, separate workstream from the guest-menu visual redesign above — it's a different surface (admin onboarding UX, not guest browsing) and a different kind of problem (flow/trust, not visual polish). Priority order if picking one first: #1 (no guided path for a real, non-template menu) is the biggest gap, since it means the guided flow literally doesn't apply to most restaurants that will ever use this product.

## Open questions for whoever picks this up

1. Does the category API response already include the cover photo URL to the guest app, or does that endpoint need a field added? (Needs a quick check of the actual `/q/<token>` menu payload shape before frontend work starts — likely a small, additive API change if not already present.)
2. Grid columns on desktop: 3 or 4? PetPooja uses 4 on a wide viewport; depends on our existing breakpoint system for `apps/qr-guest`.
3. Bulk photo upload (admin): new screen, or a mode toggle on the existing Menu screen? Affects implementation size meaningfully — worth a short follow-up design pass of its own rather than deciding inline here.
4. The setup-flow problems (previous section) are real but are a genuinely separate piece of work from the guest-menu visual redesign — confirm whether that's picked up in the same pass or scheduled as its own follow-up before implementation starts, so it doesn't get silently folded in or silently dropped.
