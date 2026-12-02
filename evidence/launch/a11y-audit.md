# Accessibility audit: staging (WCAG 2.1 AA, axe-core)

Generated: 2026-12-02T03:03:15.890Z (finished 2026-12-02T03:05:43.326Z). Staging project ref `ydkhgclfjdksicpwqzmw`. Origin `http://localhost:5301`.

## Method

- axe-core 4.14.1, tags `wcag2a`, `wcag2aa`, `wcag21aa`, `best-practice`.
- Viewports: mobile 390x844, desktop 1280x900.
- Roles: anonymous, agency-owner, driver, admin. Keyboard: first 15 tab stops per page.
- axe "incomplete" results (needs manual review) are counted per page but not listed as violations.
- Focus visibility is computed from the focused element outline or box-shadow after a keyboard Tab press.
- Only the first screen state of each page is audited; modals, menus and data-dependent empty or error states are not exercised.
- A redirected page is audited where it lands and flagged; a redirect for a signed-in role can mean the role lacks access.

## Counts

| Impact | Rules | Instances (nodes) |
| --- | --- | --- |
| critical | 1 | 4 |
| serious | 3 | 175 |
| moderate | 5 | 248 |
| minor | 0 | 0 |
| unknown | 0 | 0 |

Pages audited: 48 (errored: 0, redirected: 0). Keyboard issue entries: 15 across 15 page(s).

## Violations grouped by rule

| Impact | Rule | Help | Instances | Pages | Example selector (page, viewport) |
| --- | --- | --- | --- | --- | --- |
| critical | `button-name` | Buttons must have discernible text | 4 | 4 | `.right-4` (/login, mobile) |
| serious | `color-contrast` | Elements must meet minimum color contrast ratio thresholds | 172 | 22 | `.dark\:bg-slate-800.border-slate-200.p-7:nth-child(1) > .gap-4.items-center.flex > .text-s` (/, mobile) |
| serious | `link-in-text-block` | Links must be distinguishable without relying on color | 2 | 2 | `a` (/terms, mobile) |
| serious | `scrollable-region-focusable` | Scrollable region must have keyboard access | 1 | 1 | `section[aria-labelledby="mileage-heading"] > .overflow-x-auto` (/agency/fuel, mobile) |
| moderate | `region` | All page content should be contained by landmarks | 216 | 10 | `.border-primary-200\/80 > span` (/, mobile) |
| moderate | `landmark-unique` | Landmarks should have a unique role or role/label/title (i.e. accessible name) combination | 14 | 12 | `section[aria-labelledby="fuel-history-heading"]` (/agency/fuel, mobile) |
| moderate | `landmark-one-main` | Document should have one main landmark | 10 | 10 | `html` (/, mobile) |
| moderate | `heading-order` | Heading levels should only increase by one | 6 | 6 | `h3` (/agency/dashboard, mobile) |
| moderate | `page-has-heading-one` | Page should contain a level-one heading | 2 | 2 | `html` (/driver/dashboard, mobile) |

## Per page

| Role | Viewport | Route | Final path | Status | Violations | Keyboard: missing focus | Title / lang / main-or-skip |
| --- | --- | --- | --- | --- | --- | --- | --- |
| anonymous | mobile | / | / | audited | 3 | 0 of 15 | yes / en / NO |
| anonymous | mobile | /login | /login | audited | 2 | 0 of 14 | yes / en / yes |
| anonymous | mobile | /pricing | /pricing | audited | 3 | 0 of 15 | yes / en / NO |
| anonymous | mobile | /terms | /terms | audited | 3 | 0 of 12 | yes / en / NO |
| anonymous | mobile | /privacy | /privacy | audited | 2 | 0 of 12 | yes / en / NO |
| anonymous | mobile | /contact | /contact | audited | 2 | 0 of 14 | yes / en / NO |
| agency-owner | mobile | /agency/dashboard | /agency/dashboard | audited | 2 | 0 of 14 | yes / en / yes |
| agency-owner | mobile | /agency/fleet | /agency/fleet | audited | 0 | 0 of 15 | yes / en / yes |
| agency-owner | mobile | /agency/drivers | /agency/drivers | audited | 1 | 0 of 15 | yes / en / yes |
| agency-owner | mobile | /agency/jobs | /agency/jobs | audited | 1 | 0 of 15 | yes / en / yes |
| agency-owner | mobile | /agency/fuel | /agency/fuel | audited | 2 | 1 of 15 | yes / en / yes |
| agency-owner | mobile | /agency/tyres | /agency/tyres | audited | 1 | 1 of 15 | yes / en / yes |
| agency-owner | mobile | /agency/expenses | /agency/expenses | audited | 0 | 2 of 15 | yes / en / yes |
| agency-owner | mobile | /agency/invoices | /agency/invoices | audited | 0 | 0 of 15 | yes / en / yes |
| agency-owner | mobile | /agency/payroll | /agency/payroll | audited | 0 | 1 of 15 | yes / en / yes |
| agency-owner | mobile | /agency/reports | /agency/reports | audited | 1 | 2 of 15 | yes / en / yes |
| agency-owner | mobile | /agency/availability | /agency/availability | audited | 2 | 0 of 15 | yes / en / yes |
| agency-owner | mobile | /agency/routes | /agency/routes | audited | 0 | 0 of 15 | yes / en / yes |
| agency-owner | mobile | /agency/orders/import | /agency/orders/import | audited | 0 | 0 of 14 | yes / en / yes |
| driver | mobile | /driver/dashboard | /driver/dashboard | audited | 2 | 0 of 14 | yes / en / yes |
| driver | mobile | /driver/earnings | /driver/earnings | audited | 2 | 0 of 14 | yes / en / yes |
| driver | mobile | /driver/profile | /driver/profile | audited | 1 | 0 of 14 | yes / en / yes |
| admin | mobile | /admin | /admin | audited | 3 | 0 of 15 | yes / en / yes |
| admin | mobile | /admin/agencies | /admin/agencies | audited | 1 | 0 of 15 | yes / en / yes |
| anonymous | desktop | / | / | audited | 3 | 0 of 15 | yes / en / NO |
| anonymous | desktop | /login | /login | audited | 2 | 0 of 14 | yes / en / yes |
| anonymous | desktop | /pricing | /pricing | audited | 3 | 0 of 14 | yes / en / NO |
| anonymous | desktop | /terms | /terms | audited | 3 | 0 of 12 | yes / en / NO |
| anonymous | desktop | /privacy | /privacy | audited | 2 | 0 of 12 | yes / en / NO |
| anonymous | desktop | /contact | /contact | audited | 2 | 0 of 14 | yes / en / NO |
| agency-owner | desktop | /agency/dashboard | /agency/dashboard | audited | 2 | 0 of 15 | yes / en / yes |
| agency-owner | desktop | /agency/fleet | /agency/fleet | audited | 0 | 0 of 15 | yes / en / yes |
| agency-owner | desktop | /agency/drivers | /agency/drivers | audited | 1 | 0 of 15 | yes / en / yes |
| agency-owner | desktop | /agency/jobs | /agency/jobs | audited | 1 | 0 of 15 | yes / en / yes |
| agency-owner | desktop | /agency/fuel | /agency/fuel | audited | 1 | 0 of 15 | yes / en / yes |
| agency-owner | desktop | /agency/tyres | /agency/tyres | audited | 1 | 0 of 15 | yes / en / yes |
| agency-owner | desktop | /agency/expenses | /agency/expenses | audited | 0 | 0 of 15 | yes / en / yes |
| agency-owner | desktop | /agency/invoices | /agency/invoices | audited | 0 | 0 of 15 | yes / en / yes |
| agency-owner | desktop | /agency/payroll | /agency/payroll | audited | 0 | 0 of 15 | yes / en / yes |
| agency-owner | desktop | /agency/reports | /agency/reports | audited | 1 | 0 of 15 | yes / en / yes |
| agency-owner | desktop | /agency/availability | /agency/availability | audited | 2 | 0 of 15 | yes / en / yes |
| agency-owner | desktop | /agency/routes | /agency/routes | audited | 0 | 0 of 15 | yes / en / yes |
| agency-owner | desktop | /agency/orders/import | /agency/orders/import | audited | 0 | 0 of 15 | yes / en / yes |
| driver | desktop | /driver/dashboard | /driver/dashboard | audited | 2 | 0 of 14 | yes / en / yes |
| driver | desktop | /driver/earnings | /driver/earnings | audited | 2 | 0 of 14 | yes / en / yes |
| driver | desktop | /driver/profile | /driver/profile | audited | 1 | 0 of 14 | yes / en / yes |
| admin | desktop | /admin | /admin | audited | 4 | 0 of 15 | yes / en / yes |
| admin | desktop | /admin/agencies | /admin/agencies | audited | 2 | 0 of 15 | yes / en / yes |

## Skipped

- driver mobile /driver/trip/:jobId: no assigned trip link on the staging driver dashboard
- driver desktop /driver/trip/:jobId: no assigned trip link on the staging driver dashboard


## Ranked fix list

Ranked by impact (critical, serious, moderate), then by instance count. File paths are under `frontend/src/`. Each item needs a re-run of `scripts/staging/a11y_audit.browser.mjs` after the fix.

### Critical and serious

1. **[critical] `button-name`, 4 instances on 4 pages** (`/login` mobile and desktop, `/admin` and `/admin/agencies` desktop). Icon-only buttons have no accessible name. Add `aria-label` to the password show/hide toggle in `pages/auth/LoginPage.tsx` (about line 525) and to the icon-only header button in `layouts/MobileLayout.tsx` (class `relative p-2 text-slate-600 dark:text-slate-300`).
2. **[serious] `color-contrast`, 172 instances on 22 pages.** Most failing text is `text-slate-400` helper, caption and count text on white or slate-100 backgrounds. Examples: "Secure" caption in `pages/auth/LoginPage.tsx` (about line 735); "0 jobs completed" in `pages/AgencyDashboardPage.tsx` (about line 198); "Go online to start receiving job offers" on the driver dashboard (`pages/DriverDashboardPage.tsx`); count badges on the drivers, jobs and availability pages (`text-slate-500` on `bg-slate-100`, or `opacity-70` counts); billing-period toggle buttons on `pages/PricingPage.tsx`. `text-slate-400` appears in 63 files under `pages/`, `components/` and `layouts/`, so fix it at the token or shared-class level (use `text-slate-500` or darker in light mode, check dark-mode pairs), then re-run.
3. **[serious] `link-in-text-block`, 2 instances on `/terms`.** The "Privacy Policy" link is distinguished only by colour. Make the link underlined by default (`underline` instead of `hover:underline`) in `pages/TermsPage.tsx` (about line 78).
4. **[serious] `scrollable-region-focusable`, 1 instance on `/agency/fuel` (mobile).** The mileage table wrapper scrolls horizontally but cannot be reached by keyboard. Add `tabIndex={0}`, `role="region"` and an `aria-label` to the `div className="overflow-x-auto"` at `pages/AgencyFuelPage.tsx` (about line 218). The same pattern is already used at `pages/AgencyFuelPage.tsx` (about line 327) and `pages/AgencyAvailabilityPage.tsx` (about line 262).

### Moderate

5. **[moderate] `region` (216 instances) and `landmark-one-main` (10 instances), plus 10 keyboard entries "no main landmark and no skip link".** The public pages have no `<main>` landmark and no skip link. Wrap the page content in `<main id="main-content">` and add a skip link in the public shell, in `pages/LandingPage.tsx`, `pages/PricingPage.tsx`, `pages/TermsPage.tsx`, `pages/PrivacyPage.tsx` and `pages/ContactPage.tsx`, or in the public route wrapper in `App.tsx`. Fixing this also clears most of the `region` count.
6. **[moderate] `landmark-unique`, 14 instances on 12 pages.** Repeated `<section aria-labelledby>` regions have the same accessible names, and `layouts/MobileLayout.tsx` has two unlabelled `<aside>` elements (about lines 285 and 400). Give each landmark a unique label, or change the `<section>` to a `<div>` where it does not need landmark semantics. Files: `pages/AgencyFuelPage.tsx` (about line 320), `pages/AgencyExpensesPage.tsx` (about line 829), `pages/AgencyTyresPage.tsx`, `pages/AgencyReportsPage.tsx`, `pages/AgencyAvailabilityPage.tsx` (about line 260).
7. **[moderate] `heading-order`, 6 instances.** Section titles are `<h3>` with no `<h2>` above them. Examples: "Quick Actions" in `pages/AgencyDashboardPage.tsx` (about lines 198 and 366, the heading text appears twice on the page); "My pay" in the driver earnings page (`#my-pay-heading`); the `h3` titles on the admin dashboard. Promote section titles to `<h2>`.
8. **[moderate] `page-has-heading-one`, 2 instances on `/driver/dashboard`.** The page has no `<h1>`. Add a visible or screen-reader-only `<h1>` in `pages/DriverDashboardPage.tsx`.
9. **[keyboard, needs manual verification] no visible focus on mobile date inputs, 7 tab stops on 5 pages.** The computed style shows `outline: none 3px` with no box-shadow on `input#fuel-filledOn` (`pages/AgencyFuelPage.tsx`, about line 265), `input#tyre-event-eventOn` (`pages/AgencyTyresPage.tsx`, about line 422), `input#period-from` and `input#period-to` (`pages/AgencyExpensesPage.tsx`, about line 319), `input#period-start` (`pages/AgencyPayrollPage.tsx`, about line 606), and `input#reports-from` and `input#reports-to` (`pages/AgencyReportsPage.tsx`, about line 293). These inputs share a `focus-visible:ring-2` class, so the cause could be a Chromium date-input rendering quirk rather than a missing ring. Confirm in a real browser before changing code.

## Verification notes

- Counts come from `evidence/launch/a11y-audit.json` (generated in this run, axe-core 4.14.1). No secret value appears in the output; the script refuses to write if one does.
- `incomplete` axe results (needs manual review) were counted but not analysed. The sum across pages is in each page record.
- The driver trip page (`/driver/trip/:jobId`) was skipped on both viewports: the staging driver dashboard has no assigned trip link. It is not audited.
- Only the first screen state of each page was audited. Modals, menus, empty, loading and error states, and data-dependent states were not exercised.
- Keyboard checks cover the first 15 tab stops from the top of each page. They do not cover full keyboard operation or screen reader output.
- Environment: the clone's root `node_modules` is a local copy. The frontend `node_modules` is a junction to a copy under `D:/scratch-deps/truckopti-a11y/node_modules`, because the E: drive was full during the run. No file under `D:/Github/Truck_Opti` was written.
