# Accessibility audit: staging (WCAG 2.1 AA, axe-core)

Generated: 2026-12-02T03:44:22.763Z (finished 2026-12-02T03:46:40.575Z). Staging project ref `ydkhgclfjdksicpwqzmw`. Origin `http://localhost:5301`.

## Method

- axe-core 4.11.1, tags `wcag2a`, `wcag2aa`, `wcag21aa`, `best-practice`.
- Viewports: mobile 390x844, desktop 1280x900.
- Roles: anonymous, agency-owner, driver, admin. Keyboard: first 15 tab stops per page.
- axe "incomplete" results (needs manual review) are counted per page but not listed as violations.
- Focus visibility is computed from the focused element outline or box-shadow after a keyboard Tab press.
- Only the first screen state of each page is audited; modals, menus and data-dependent empty or error states are not exercised.
- A redirected page is audited where it lands and flagged; a redirect for a signed-in role can mean the role lacks access.

## Counts

| Impact | Rules | Instances (nodes) |
| --- | --- | --- |
| critical | 0 | 0 |
| serious | 1 | 80 |
| moderate | 4 | 12 |
| minor | 0 | 0 |
| unknown | 0 | 0 |

Pages audited: 48 (errored: 0, redirected: 0). Keyboard issue entries: 5 across 5 page(s).

## Violations grouped by rule

| Impact | Rule | Help | Instances | Pages | Example selector (page, viewport) |
| --- | --- | --- | --- | --- | --- |
| serious | `color-contrast` | Elements must meet minimum color contrast ratio thresholds | 80 | 14 | `.dark\:bg-slate-800.border-slate-200.p-7:nth-child(1) > .gap-4.items-center.flex > .text-s` (/, mobile) |
| moderate | `region` | All page content should be contained by landmarks | 8 | 4 | `span` (/terms, mobile) |
| moderate | `landmark-unique` | Landmarks should have a unique role or role/label/title (i.e. accessible name) combination | 2 | 2 | `.space-y-1\.5` (/admin, mobile) |
| moderate | `landmark-one-main` | Document should have one main landmark | 1 | 1 | `html` (/agency/expenses, desktop) |
| moderate | `page-has-heading-one` | Page should contain a level-one heading | 1 | 1 | `html` (/agency/expenses, desktop) |

## Per page

| Role | Viewport | Route | Final path | Status | Violations | Keyboard: missing focus | Title / lang / main-or-skip |
| --- | --- | --- | --- | --- | --- | --- | --- |
| anonymous | mobile | / | / | audited | 1 | 0 of 15 | yes / en / yes |
| anonymous | mobile | /login | /login | audited | 0 | 0 of 14 | yes / en / yes |
| anonymous | mobile | /pricing | /pricing | audited | 1 | 0 of 15 | yes / en / yes |
| anonymous | mobile | /terms | /terms | audited | 1 | 0 of 12 | yes / en / yes |
| anonymous | mobile | /privacy | /privacy | audited | 1 | 0 of 12 | yes / en / yes |
| anonymous | mobile | /contact | /contact | audited | 0 | 0 of 14 | yes / en / yes |
| agency-owner | mobile | /agency/dashboard | /agency/dashboard | audited | 0 | 0 of 14 | yes / en / yes |
| agency-owner | mobile | /agency/fleet | /agency/fleet | audited | 0 | 0 of 15 | yes / en / yes |
| agency-owner | mobile | /agency/drivers | /agency/drivers | audited | 1 | 0 of 15 | yes / en / yes |
| agency-owner | mobile | /agency/jobs | /agency/jobs | audited | 1 | 0 of 15 | yes / en / yes |
| agency-owner | mobile | /agency/fuel | /agency/fuel | audited | 0 | 1 of 15 | yes / en / yes |
| agency-owner | mobile | /agency/tyres | /agency/tyres | audited | 0 | 1 of 15 | yes / en / yes |
| agency-owner | mobile | /agency/expenses | /agency/expenses | audited | 0 | 2 of 15 | yes / en / yes |
| agency-owner | mobile | /agency/invoices | /agency/invoices | audited | 0 | 0 of 15 | yes / en / yes |
| agency-owner | mobile | /agency/payroll | /agency/payroll | audited | 0 | 1 of 15 | yes / en / yes |
| agency-owner | mobile | /agency/reports | /agency/reports | audited | 0 | 2 of 15 | yes / en / yes |
| agency-owner | mobile | /agency/availability | /agency/availability | audited | 1 | 0 of 15 | yes / en / yes |
| agency-owner | mobile | /agency/routes | /agency/routes | audited | 0 | 0 of 15 | yes / en / yes |
| agency-owner | mobile | /agency/orders/import | /agency/orders/import | audited | 0 | 0 of 14 | yes / en / yes |
| driver | mobile | /driver/dashboard | /driver/dashboard | audited | 0 | 0 of 14 | yes / en / yes |
| driver | mobile | /driver/earnings | /driver/earnings | audited | 1 | 0 of 14 | yes / en / yes |
| driver | mobile | /driver/profile | /driver/profile | audited | 0 | 0 of 14 | yes / en / yes |
| admin | mobile | /admin | /admin | audited | 1 | 0 of 15 | yes / en / yes |
| admin | mobile | /admin/agencies | /admin/agencies | audited | 1 | 0 of 15 | yes / en / yes |
| anonymous | desktop | / | / | audited | 1 | 0 of 15 | yes / en / yes |
| anonymous | desktop | /login | /login | audited | 0 | 0 of 14 | yes / en / yes |
| anonymous | desktop | /pricing | /pricing | audited | 1 | 0 of 14 | yes / en / yes |
| anonymous | desktop | /terms | /terms | audited | 1 | 0 of 12 | yes / en / yes |
| anonymous | desktop | /privacy | /privacy | audited | 1 | 0 of 12 | yes / en / yes |
| anonymous | desktop | /contact | /contact | audited | 0 | 0 of 14 | yes / en / yes |
| agency-owner | desktop | /agency/dashboard | /agency/dashboard | audited | 0 | 0 of 15 | yes / en / yes |
| agency-owner | desktop | /agency/fleet | /agency/fleet | audited | 0 | 0 of 15 | yes / en / yes |
| agency-owner | desktop | /agency/drivers | /agency/drivers | audited | 1 | 0 of 15 | yes / en / yes |
| agency-owner | desktop | /agency/jobs | /agency/jobs | audited | 1 | 0 of 15 | yes / en / yes |
| agency-owner | desktop | /agency/fuel | /agency/fuel | audited | 0 | 0 of 15 | yes / en / yes |
| agency-owner | desktop | /agency/tyres | /agency/tyres | audited | 0 | 0 of 15 | yes / en / yes |
| agency-owner | desktop | /agency/expenses | /agency/expenses | audited | 2 | 0 of 15 | yes / en / yes |
| agency-owner | desktop | /agency/invoices | /agency/invoices | audited | 0 | 0 of 15 | yes / en / yes |
| agency-owner | desktop | /agency/payroll | /agency/payroll | audited | 0 | 0 of 15 | yes / en / yes |
| agency-owner | desktop | /agency/reports | /agency/reports | audited | 0 | 0 of 15 | yes / en / yes |
| agency-owner | desktop | /agency/availability | /agency/availability | audited | 1 | 0 of 15 | yes / en / yes |
| agency-owner | desktop | /agency/routes | /agency/routes | audited | 0 | 0 of 15 | yes / en / yes |
| agency-owner | desktop | /agency/orders/import | /agency/orders/import | audited | 0 | 0 of 15 | yes / en / yes |
| driver | desktop | /driver/dashboard | /driver/dashboard | audited | 0 | 0 of 14 | yes / en / yes |
| driver | desktop | /driver/earnings | /driver/earnings | audited | 1 | 0 of 14 | yes / en / yes |
| driver | desktop | /driver/profile | /driver/profile | audited | 0 | 0 of 14 | yes / en / yes |
| admin | desktop | /admin | /admin | audited | 1 | 0 of 15 | yes / en / yes |
| admin | desktop | /admin/agencies | /admin/agencies | audited | 1 | 0 of 15 | yes / en / yes |

## Skipped

- driver mobile /driver/trip/:jobId: no assigned trip link on the staging driver dashboard
- driver desktop /driver/trip/:jobId: no assigned trip link on the staging driver dashboard

