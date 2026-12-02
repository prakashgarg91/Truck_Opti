# Launch copy audit (2026-12-02)

Scope: public text on the landing, pricing, contact, terms and privacy pages, the login layout footer, `index.html` meta and og tags, the web manifest, the sitemap, `docs/sales/LANDING-COPY.md`, `docs/sales/SALES-CHECKLIST.md`, and the subscription draft. Sources of truth read: `frontend/src/config/pricing.ts`, `frontend/src/config/support.ts`, `docs/TO-152-rulings.md`, `docs/COMPLETION-SCOPE-2026-11-30.md`, `docs/USER-GUIDE-AGENCY-FLEET.md`, `docs/legal/SUBSCRIPTION-POLICY-DRAFT.md`. The live plan prices and limits shown on `/pricing` come from the `subscription_plans` table (seed plus `20261129000000_starter_limits.sql`), so those were checked against the migrations too.

Result: 48 string edits in 11 files, plus 3 test edits. No legal operator details, addresses, mailboxes or governing-law text were changed. No code behaviour was changed.

## 1. Changes made

### 1.1 Landing page (`frontend/src/pages/LandingPage.tsx`)

| # | Before | After | Why |
|---|---|---|---|
| 1 | heroBadge: "Built for high-volume Indian logistics teams" | "For small and mid-size Indian transport agencies" | Volume claim not backed. Target is 6 to 50 truck agencies (pricing.ts). |
| 2 | heroSubtitle: "...live trip tracking, and agency dispatch for Indian logistics." | "...trip tracking, and agency dispatch for Indian transport agencies." | "Live" overstates; location is sent only when the driver opts in. |
| 3 | heroPanelTitle: "...track movement without hopping between tools." | "Plan loads, dispatch trucks, and follow trips in one app." | Unproven ease claim. |
| 4 | heroPanelSubtitle: "packing intelligence, route decisions, and live field visibility" | "packing plans, route estimates, and driver-shared trip updates" | "Intelligence" implies AI. Route order is a distance search. |
| 5 | heroStats value "Live" | "Opt-in" | Same as 2. |
| 6 | heroChecklist: "Live trip and driver visibility" | "Trip status and opt-in driver location" | Same as 2. |
| 7 | Trust card "Secure workflow": "...customer updates from one surface." | "Orders, plans and trip updates on one screen, with access checked on the server." | "Customer updates" not a built feature. Server-side scope checks are in `agencyAccess.ts` (LANDING-COPY verification map). |
| 8 | Trust card title "Always-on operations" | "Daily operations" | Reads as an uptime promise. No uptime commitment exists. |
| 9 | Trust card "Built for scale": "...multi-branch agency dispatch without rebuilding the flow." | "Start with one team and add trucks, drivers and staff within your plan limits." | Multi-branch is not a built feature. |
| 10 | Feature "Packing": "3D bin packing with three optimisation methods" | "3D bin packing heuristics with a 3D view of each truck load" | Packing is a heuristic (skyline, extreme points, genetic). "Three methods" is a Professional feature in pricing.ts. |
| 11 | Feature title "Route Optimization" | "Route Planning" | The route order is a distance search over at most 8 exact stops or nearest-neighbour plus 2-opt. |
| 12 | Feature desc: "Straight-line routes with estimated toll costs" | "Stop order and distance estimates for known cities; no tolls or live traffic" | No toll calculation exists (distance.ts header). Only 30 cities are known (`CITY_COORDINATES`). |
| 13 | Feature "Live Trip Tracking": "Follow shipments with driver-shared location updates" | "Follow trip status, plus location updates the driver chooses to share" | Sharing is opt-in per driver. |
| 14 | Feature "Agency Dispatch": "Connect with transport agencies" | "Assign a free driver and truck to each job" | Describes what the feature does. |
| 15 | featuresIntro: "...every step is designed to reduce dead space, idle time, and manual follow-up." | "From pre-dispatch planning to trip updates, the daily steps are kept in one app." | Outcome claim with no measurement. |
| 16 | whyChooseSubtitle: "...Indian fleet, dispatch, and warehouse operations." | "Built around the daily work of Indian fleet and dispatch teams." | No warehouse features exist. |
| 17 | How-it-works step 3 title "Dispatch & track live" | "Dispatch & track trips" | Same as 2. |
| 18 | Step 3 desc: "...follow the shipment in real time from pickup to delivery." | "Assign a driver and truck, then follow trip status and any location the driver shares." | No real-time pickup-to-delivery tracking. Tracking has no map and shows the latest shared point. |
| 19 | footerTagline: "...live shipment visibility for modern logistics operations." | "Planning, dispatch and trip visibility for Indian transport agencies." | Same as 2. |
| 20 | `document.title` "TruckOpti - Smart Logistics" | "TruckOpti: Load Planning and Dispatch for Indian Transport Agencies" | Matches `index.html` so the title is the same before and after the app mounts. |

### 1.2 Pricing page (`frontend/src/pages/PricingPage.tsx`)

| # | Before | After | Why |
|---|---|---|---|
| 21 | Subtitle: "Smart logistics optimization for every business size" | "Plans for small and mid-size Indian transport agencies" | Enterprise is quote-only. "Every size" is not true. |
| 22 | Business model: "...route optimization, live tracking..." | "...route planning, trip tracking..." | Same as 11 and 2. |
| 23 | "Enterprise rollouts are handled through the on-site contact flow." | "Enterprise plans are quoted by our team through the contact form." | "On-site" is not what the page offers. |

### 1.3 Contact page (`frontend/src/pages/ContactPage.tsx`)

| # | Before | After | Why |
|---|---|---|---|
| 24 | Success toast: "Thank you! We will get back to you soon." | "Thank you! Your message has been sent." | No response commitment exists. |
| 25 | Rail heading "Service level agreements" | "What to expect" | No SLA exists. Owner decision: written SLAs come with pilot terms (SALES-CHECKLIST section 6). |
| 26 | Email row "Reply within 2–4 hours" | "Send your message and we will reply by email" | Unverified reply-time promise. |
| 27 | Rail heading "Operational hours" with "Monday – Saturday" and "9:00 – 19:00 IST" | Heading "Reply times"; text "Not yet published. The team confirms reply times in writing."; 9:00–19:00 line removed | Unverified hours. Removed, not invented. |

### 1.4 Terms (`frontend/src/pages/TermsPage.tsx`)

| # | Before | After | Why |
|---|---|---|---|
| 28 | Section 2: "...a logistics optimization platform that provides truck packing optimization, route planning, fleet management, and GST invoicing for Indian businesses." | "...a logistics software platform that provides 3D truck packing plans, route estimates, fleet and driver records, consignment notes, freight invoices with GST calculation, and payroll records for Indian transport agencies." | The platform does not issue GST invoices for subscriptions or server-made invoice PDFs. The freight invoice screen calculates GST (LANDING-COPY, item 8). |
| 29 | Section 4: "All prices are in Indian Rupees (INR) and inclusive of applicable taxes." | "All prices are in Indian Rupees (INR) and exclude GST. GST is added only while TruckOpti is registered under GST; at present no GST is charged." | Contradicted the pricing page ("excl. GST" / "No GST charged") and the owner's draft (section 1: operator not GST-registered). |

### 1.5 Privacy (`frontend/src/pages/PrivacyPage.tsx`)

| # | Before | After | Why |
|---|---|---|---|
| 30 | "Payment processors (Razorpay, PhonePe), cloud services (Supabase, Vercel)." | "Payment processor (Razorpay), cloud services for hosting and data (for example Supabase)." | PhonePe is not live. TO-152 rulings say never show PhonePe. Vercel as a current host is not verified (the frontend hosting runbook is Cloudflare Pages). |
| 31 | "We use analytics cookies to understand how users interact with the platform." | "We do not use advertising or third-party analytics cookies." and "essential cookies and browser storage" | The only telemetry is Sentry error reporting, which is off without a DSN. No analytics SDK is loaded. |

### 1.6 Other public surfaces

| # | File | Before | After | Why |
|---|---|---|---|---|
| 32 | `frontend/src/layouts/AuthLayout.tsx` (login/signup footer) | "🇮🇳 Made for Indian Logistics" | "🇮🇳 For Indian transport agencies" | "Made for" claim with no basis; audience is agencies. |
| 33 | `frontend/public/manifest.webmanifest` description | "Advanced 3D Bin Packing & Route Optimization for India" | "3D bin packing, route planning and agency dispatch for Indian transport agencies" | "Advanced" and "optimization" overstate. |
| 34 | `frontend/src/pages/RoutesPage.tsx` subtitle (in-app, outside the file list, changed because it is a false AI claim) | "AI-powered route optimization" | "Route planning with distance estimates" | No AI model is used. The user guide (known limits 13) says the same. |
| 35 | `frontend/src/components/driver/LocationConsentDialog.tsx` (consent copy, outside the file list, changed because the consent text was wrong) | "...location is sent about every few seconds to your agency," | "...location is sent at most once a minute to your agency," | `PING_INTERVAL_MS = 60_000` in `tripLocationSharing.ts`: at most one send per minute. |

### 1.7 Sales documents

`docs/sales/LANDING-COPY.md`

| # | Before | After | Why |
|---|---|---|---|
| 36 | Plans table: Starter 3 trucks, 2 staff (no drivers or orders columns); Growth and Professional without drivers or orders | Columns added for Drivers and Orders per month. Starter 6 / 3 / 12 / 200; Growth 20 / 10 / 40 / 500; Professional 50 / 25 / 100 / 2,000; Enterprise "Agreed in writing" | Starter values were stale. The 2026-11-29 raise is in `20261129000000_starter_limits.sql`. The other values match the draft and pricing.ts. |
| 37 | "All prices exclude GST. GST at 18% is added to the subscription." | "All prices exclude GST. GST is added only while TruckOpti is registered under GST; at present no GST is charged." | The operator is not GST-registered (draft, section 1). |
| 38 | "The team answers during working hours." | "The team replies by email; response times are confirmed in writing with the pilot terms." | Unverified hours. |
| 39 | Verification map, plan row | Added the drivers and orders sources (migration and draft section 1). | Traceability. |

`docs/sales/SALES-CHECKLIST.md`

| # | Before | After | Why |
|---|---|---|---|
| 40 | Demo step 7: "Say that nothing is shared until the driver turns it on." | "Say that no location is shared until the driver answers yes to the location question on the trip screen, and that sharing happens only while the trip is in transit." | The consent dialog, not the agency switch, is the gate for automatic sharing. |
| 41 | Section 4: "All prices exclude GST. GST at 18% is added to the subscription." | Same fix as 37. | Same as 37. |
| 42 | Starter "Up to 3 trucks and 2 staff." | "Up to 6 trucks, 3 staff, 12 drivers and 200 orders a month." | Stale limits. |
| 43 | Growth "Up to 20 trucks and 10 staff." | "Up to 20 trucks, 10 staff, 40 drivers and 500 orders a month." | Completes the limits. |
| 44 | Professional "Up to 50 trucks and 25 staff." | "Up to 50 trucks, 25 staff, 100 drivers and 2,000 orders a month." | Completes the limits. |
| 45 | Objection "Do drivers' location...": "Drivers share location only when they switch it on." | "Drivers share location only after they answer yes on the trip screen." | Matches the consent gate. |
| 46 | Section 7 "Not built yet" | Added: "A Play Store Android app. The only Android build is a debug APK for testing." | The Android build is a debug APK, not on the Play Store (user guide, section 8). |

`docs/legal/SUBSCRIPTION-POLICY-DRAFT.md`: no edit. Its limits (Starter 6/3/12/200, Growth 20/10/40/500, Professional 50/25/100/2000) and prices already match the migrations. Its open question 1 is stale (it says the seed has 2 staff for Starter and that the landing copy says Rs 500). The owner can close it.

`frontend/index.html` and `frontend/public/sitemap.xml`: no change. Every sitemap URL exists as a route. The meta description ("load planning, dispatch, consignment notes, tracking, invoices and payroll") names features that exist.

### 1.8 Tests updated

| File | Change |
|---|---|
| `frontend/src/pages/LandingPage.test.ts` | Title pin now matches the new landing title. The packing pin now matches the new packing text. Added a negative assertion for the removed phrases ("in real time", "Always-on", "high-volume", "warehouse", "packing intelligence", "live field visibility", the old toll sentence). |

## 2. Claims verified and left as they are

- 3D packing: `frontend/src/lib/packing.ts` has skyline bottom-left, extreme points, and genetic strategies. "Heuristic" is the accurate word.
- Freight invoices: `frontend/src/lib/freightInvoice.ts` computes GST and the invoice screen records payments. Server-made PDFs are not built, and the copy says so (LANDING-COPY, "Do you do our GST invoice?").
- ERP plan gate: Growth and above (`erp_enabled` in `20261035000000_subscription_write_guards.sql`).
- Trial: one 14-day trial with Starter limits, no card, agency owner after approval (`TRIAL_CONFIG`, `agency_subscription_start_trial`).
- Refund wording on the Terms page matches the draft (section 5).
- Opt-in location: the consent dialog asks once per device and nothing is sent before a "yes".
- Nationwide availability: no public text claims it. The route page only knows 30 cities, and the copy now says "known cities".
- Live payments: no public page claims live payments. The pricing page says "Taxes, if any, are shown at checkout" only when the seller's GST status is unknown.

## 3. Claims I could not verify, left unchanged (for the owner)

1. **Plan feature lists (highest priority).** The `/pricing` cards show the `subscription_plans.features` slugs from the database seed (`supabase/migrations/20260108000000_subscriptions.sql`; the labels are in `pricing.ts` `FEATURE_LABELS`). Three Professional labels have no code behind them: "Custom branding" (no branding feature found), "Webhook integrations" (only the inbound Razorpay webhook exists), and "SLA guarantee" (a service promise the rulings and the sales copy say not to make). Growth's "API access" also has no customer-facing API or key screen. Fix needs a new migration that updates the features JSON, plus the matching fallback strings in `pricing.ts`. Not done here because migrations are not edited and `pricing.ts` is the source of truth.
2. **`pricing.ts` fallback feature strings** (shown only if the plans query fails, and asserted in `PricingPage.test.ts`): "Smart Truck Recommendation AI" (AI word; the recommendation is a deterministic ranking), "Route planning with estimated fuel and toll costs" (no fuel or toll estimate), "Mobile App Access" and "Driver Mobile App" (no store app), "Multi-location Support", "Custom Branding", "Live Location Sharing with Customers". Enterprise (not displayed) lists "24/7 Phone Support" and "SLA Guarantee (99.9% uptime)", which contradict TO-139 (email support only) and the no-uptime-promise rule. Owner should decide the wording; the page test pins some of these strings.
3. **Privacy page, unverified facts.** "Last updated: June 2025" is stale. "Retain your data ... up to 3 years after account closure" has no source in the draft policy. "AES-256 at rest" and "TLS in transit" are Supabase vendor claims to confirm. The "AWS data centers" region is unconfirmed. "Changes ... at least 30 days before" is not in the draft. The Data Protection Officer role and the `privacy@truckopti.in` mailbox are unverified.
4. **Terms page, unverified facts.** "Last updated: June 2025" is stale. "We reserve the right to change pricing with 30 days' notice" is not in the draft. The liability cap (three months of fees) and the governing law (courts of Mumbai) are operator legal terms: the draft's governing-law line says "[OWNER: confirm; suggested: Delhi]", so the two documents disagree. Not changed (legal operator details).
5. **Mailboxes.** `legal@truckopti.in` (Terms) and `privacy@truckopti.in` (Privacy) are not confirmed to exist. The support address in `frontend/src/config/support.ts` is a personal mailbox, which the draft repeats. The owner should confirm the published address and whether to switch it with `VITE_SUPPORT_EMAIL`.
6. **Export formats.** LANDING-COPY and the sales checklist say data exports as "CSV, Excel or JSON". Excel and JSON are confirmed only for the GSTR-1 style billing export (`AgencyBillingPage.tsx`). Order-level and general exports were not confirmed.
7. **Two fuel screens.** The user guide (known limits 1 and 2) says fuel logs and the Expenses fuel tab do not reconcile, and fuel logs do not reach the accounting export. The landing copy lists "fuel" under expenses without caveat. Owner should decide whether to keep it.
8. **Location switch copy (app code, outside the file list).** The `DriverTripPage` help text says the position goes to the customer and admins "whether or not this is on". That is disclosed and true, but reads as contradictory next to "Share live location with your agency". Recommend a designer rewrite. Not changed.
9. **Phone bottom bar.** The LANDING-COPY claim of six phone tabs (Home, Fleet, Drivers, Jobs, Billing, Rates) is marked "confirm before publishing" in the file; not checked against the layout.
10. **Route coverage.** The route planner recognises 30 Indian cities (`CITY_COORDINATES`). Public copy now says "known cities". A list of cities could be published if the owner wants one.
11. **Checkout and subscription pages** were linked from the pricing page but not audited for copy.
12. **SALES-CHECKLIST section 8** says "Frontend tests (2218)" as of 2026-11-18. Today's run is 3665 tests in 181 files. The section is dated, so it was left as a historical record.
13. **Marketing puffery left as is:** "Smart Logistics Control for Indian Fleets" (hero title), "Ready to Transform Your Logistics?", "Get started in 3 simple steps", and "Why Choose TruckOpti" (the section has no body; owner may want to remove it).

## 4. Gates (scratch clone, commit on main)

- `cd frontend && npx vitest run`: `Test Files  181 passed (181)`, `Tests  3665 passed (3665)`, exit 0.
- `cd frontend && npx tsc --noEmit -p .`: exit 0, no output.
- `cd frontend && npx eslint <9 changed ts/tsx files> --max-warnings 0`: exit 0, no output.

Environment note: the scratch clone is on E:, which was full. `node_modules` is linked from a copy on D: (`D:/scratch-nm/fe/node_modules`) through a junction. The source checkout was not modified.
