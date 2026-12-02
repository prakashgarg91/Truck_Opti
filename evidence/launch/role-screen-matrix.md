# Role x screen matrix (static read, 2026-12-02)

Repo: `D:\Github\Truck_Opti` (branch `main`). Read-only audit: no code, data or git state was changed. Only this file was written.

Method and limits:
- Routes, guards and menus were read from source (file:line given).
- "States" were judged from code signals (loading indicator, empty copy, error/retry branch) plus spot reads of key pages. Nothing was rendered. A signal is evidence of a branch, not proof it works.
- "Test" = a `*.test.ts` file exists for the page (`frontend/src/pages/...`). Most page tests mount the page with `createRoot` and mock services, so they render. Coverage of each state was not checked.
- Hosted results come from `evidence/staging/role-route-sweep.md` (2026-11-30). Not re-run.
- Not used: CodeGraph and graphify (they exist in the repo but the task was a direct read). No index was built.

Abbreviations: L = loading signal, E = empty signal, R = error/retry signal, "-" = not found in code.

---

## 1. Roles that can sign in and their landing path

Role is resolved in `frontend/src/stores/authStore.ts` `resolveAppAccess` (lines 110-157), with this precedence:

| # | Role (as seen by the UI) | How it is granted | Landing path | Source |
|---|---|---|---|---|
| 0 | Guest (signed out) | no session | `/` shows `LandingPage` | `App.tsx:95-100` (RoleHome) |
| 1 | `admin` | `users.role = 'admin'` (checked first, line 133) | `/admin` | `components/ProtectedRoute.tsx:13` |
| 2 | `agency` owner | `transport_agencies.user_id = auth user` (line 138) | `/agency/dashboard` | `ProtectedRoute.tsx:15` |
| 3 | `agency` staff, scope `dispatcher` | active `agency_memberships` row (lines 141-147) | `/agency/dashboard` | same |
| 4 | `agency` staff, scope `fleet_manager` | same | `/agency/dashboard` | same |
| 5 | `agency` staff, scope `finance` | same | `/agency/dashboard` | same |
| 6 | `agency` staff, scope `viewer` | same | `/agency/dashboard` | same |
| 7 | `driver` | `drivers.user_id` row or `users.role = 'driver'` (line 150) | `/driver/dashboard` | `ProtectedRoute.tsx:14` |
| 8 | `user` (customer) | default (line 157) | `/dashboard` | `ProtectedRoute.tsx:16` |

Notes:
- The scope list for staff comes from `frontend/src/lib/agencyAccess.ts:17` (`dispatcher`, `fleet_manager`, `finance`, `viewer`). Staff are not a separate role value. `types/index.ts:11` lists only `admin | agency | driver | user`.
- A driver who is also an agency staff member resolves as `agency` (precedence in authStore lines 138-147 runs before line 150).
- Fallback risk: any exception in the role lookup returns `user` (authStore.ts:154-157). See gap G2.
- Post-login: `LoginPage.tsx:265` goes to `/auth/callback`, which goes to `consumeAuthReturnTo() || '/'` (`AuthCallbackPage.tsx:103`). `/` then redirects by role (`App.tsx:95-100`). A stored return URL can send a user to a page their role cannot use. `RoleGate` (App.tsx:108-113) then redirects them to their home.
- `/login?mode=agency` is read at `LoginPage.tsx:125`, as the agency guide says.

### Route guards

| Guard | Code | Behaviour on wrong role |
|---|---|---|
| `RoleGate` (customer shell children) | `App.tsx:108-113`, used at `App.tsx:169-182` | redirect to own home |
| `ProtectedRoute allowedRoles` (admin, driver, agency groups) | `ProtectedRoute.tsx:45-53`; groups at `App.tsx:185-246` | renders `PermissionDeniedState`, no redirect |
| `ProtectedRoute` only (no role) | `App.tsx:135, 142-143, 146` | any signed-in role |
| Agency per-page read/act | `AgencyLayout.tsx:83-86, 320-328`; map in `lib/agencyAccess.ts:36-62` | page replaced by `PermissionDeniedState`; actions disabled |

---

## 2. Per-role screen tables

Columns: menu entry (where it appears) -> route (`App.tsx` line) -> page file -> data source (service module) -> states (L/E/R) -> page test file.

### 2a. Customer (`user`) and `admin` share the customer shell `MobileLayout`

Menu source: bottom bar and sidebar `navItems` at `layouts/MobileLayout.tsx:40-47`, rendered at lines 522 and 673. This list is **not filtered by role** (gap G3). Admin extras at lines 49-59 and 558.

| Menu entry | Route (App.tsx) | Page | Data source | States | Test |
|---|---|---|---|---|---|
| Home | `/dashboard` (169) | `pages/Dashboard.tsx` | `services/supabaseApi` | L Y, E partial ("No sale orders yet", line 479), R Y | yes (2 files) |
| Sale orders | `/sale-orders` (179) | `pages/SaleOrdersPage.tsx` | `services/supabaseApi`, `hooks/useSubscription` | L Y, E Y, R Y | yes |
| Packing | `/packing` (170) | `pages/PackingPage.tsx` (1301 lines) | `services/supabaseApi`, `hooks/usePackingWorker`, `lib/packing` | L Y, E -, R Y | yes |
| Routes | `/routes` (171, also agency) | `pages/RoutesPage.tsx` | `services/supabaseApi`, `lib/routeOptimizer/*` | L Y, E partial, R Y | yes |
| Track | `/tracking` (172) | `pages/TrackingPage.tsx` (906 lines) | `services/supabaseApi`, `services/tripPhotoUrl` | L Y, E Y, R Y | yes |
| History | `/history` (182) | `pages/ShipmentHistoryPage.tsx` | `services/supabaseApi` | L Y, E Y, R Y | yes |
| Admin Dashboard (admin only) | `/admin` (190) | `pages/AdminDashboardPage.tsx` | `services/adminSupabaseApi` | L Y, E Y, R Y; TODO at line 99 (revenue trend, minor) | yes |
| Driver Approvals (admin) | `/admin/drivers` (191) | `pages/AdminDriversPage.tsx` | `services/adminSupabaseApi` | L Y, E Y (tab copy, 296-298), R Y | yes |
| Driver detail (admin, via list) | `/admin/drivers/:id` (192) | `pages/DriverDetailPage.tsx` | `services/adminSupabaseApi`, `driverKycApi`, `driverKycDocuments` | L Y, E -, R Y | yes |
| Agency Approvals (admin) | `/admin/agencies` (193) | `pages/AdminAgenciesPage.tsx` | `services/adminSupabaseApi` | L Y, E -, R Y | yes |
| Users (admin) | `/admin/users` (196) | `pages/AdminUsersPage.tsx` | `services/adminSupabaseApi` | L Y, E Y, R Y | yes |
| Payouts (admin) | `/admin/payouts` (194) | `pages/AdminPayoutsPage.tsx` | `services/adminSupabaseApi` | L Y, E Y, R Y | yes |
| Subscriptions (admin) | `/admin/subscriptions` (197) | `pages/AdminSubscriptionsPage.tsx` | `services/adminSupabaseApi` | L Y, E Y, R Y | yes |
| Billing Settings (admin) | `/admin/billing-settings` (198) | `pages/AdminBillingSettingsPage.tsx` | `services/adminSupabaseApi` | L Y, E Y, R Y | yes |
| Billing Ops (admin) | `/admin/billing-ops` (199) | `pages/AdminBillingOpsPage.tsx` | `services/adminSupabaseApi` | L Y, E Y, R Y | yes |
| Contact (admin) | `/admin/contact` (195) | `pages/AdminContactPage.tsx` | `services/adminSupabaseApi`, `stores/languageStore` | L Y, E Y, R Y | yes |
| Management (sidebar button) | `/management` (175) | `pages/ManagementPage.tsx` | `services/supabaseApi` | L Y, E n/a (card list), R Y | yes |
| Management > Trucks (card) | `/management/trucks` (176, also agency) | `pages/TrucksPage.tsx` | **`services/localApi` (device-local PGlite), no cloud branch** (TrucksPage.tsx:7) | L Y, E Y, R Y | yes |
| Management > Cartons (card) | `/management/cartons` (177, also agency) | `pages/CartonsPage.tsx` | **`services/localApi`, no cloud branch** (CartonsPage.tsx:5) | L Y, E Y, R Y | **-** |
| Management > Customers (card) | `/management/customers` (178) | `pages/CustomersPage.tsx` | `services/supabaseApi`, `lib/queryClient` | L Y, E Y ("No customers found", 253), R Y | **-** |
| New booking (linked from Dashboard, Tracking) | `/booking/new` (173) | `pages/NewShipmentPage.tsx` (530 lines) | `services/supabaseApi` (`customerShipmentsApi`), `hooks/useSubscription` | L Y, E partial, R Y; **e-way bill "NIC API integration coming soon" (163)** | **-** |
| Invoice (linked from Tracking) | `/invoice/:shipmentId` (180) | `pages/InvoicePage.tsx` | `services/supabaseApi` (`shipmentsSupabaseApi`) | L Y, E n/a, R Y; wide `<table>` without overflow wrapper (350) | **-** |
| Subscription (sidebar "Settings") | `/subscription` (143, no shell) | `pages/SubscriptionPage.tsx` | `services/subscriptionApi`, `hooks/useAgencyAccess` | L Y, E Y, R Y | yes |
| Company Profile (sidebar) | `/settings/company` (181, also agency) | `pages/CompanyProfilePage.tsx` | `lib/supabase`, `services/agencyIdentityApi`, `agencyPortalApi` | L Y, E Y, R Y | yes (2 files) |
| Settings (sidebar) | `/profile` (174, also driver) | `pages/ProfilePage.tsx` | `lib/supabase` | L Y, E n/a, R Y | yes |
| Help & Support (sidebar) | `/support` (142, no shell) | `pages/ContactPage.tsx` (variant authenticated) | `services/contactInquiry` | L n/a, E n/a, R Y (offline and unavailable copy) | yes |
| Checkout (from Pricing, not in menu) | `/checkout` (135, no shell) | `pages/CheckoutPage.tsx` | `services/razorpayPayment`, `subscriptionApi` | L Y, E n/a, R Y | yes |
| Payment return (provider callback) | `/payment/callback` (136) | `pages/PaymentCallbackPage.tsx` | `services/phonepePayment`, `supabaseApi` | L Y, E n/a, R Y | **-** |

Hosted sweep for customer (`evidence/staging/role-route-sweep.md`): 63 PASS, 5 FAIL. Fails: `/otp`, `/auth/callback`, `/checkout` (redirects, likely sweep expectations), `/invite/...` (HTTP 400), `/invoice/<id>` (HTTP 406 on shipments GET, line 117).

### 2b. Driver (`driver`) - `DriverLayout`

Menu source: `layouts/DriverLayout.tsx:8-13`; desktop nav at 54, mobile bottom nav at 116; header sign-out 97-105.

| Menu entry | Route (App.tsx) | Page | Data source | States | Test |
|---|---|---|---|---|---|
| Home | `/driver/dashboard` (208) | `pages/DriverDashboardPage.tsx` (1010 lines) | `lib/supabase`, `services/supabaseApi` | L Y, E Y, R Y; status copy "Verification Pending" 500 | yes |
| Trips | `/driver/history` (211) | `pages/DriverHistoryPage.tsx` | `services/supabaseApi` | L Y, E Y, R Y | yes |
| Earnings | `/driver/earnings` (210) | `pages/DriverEarningsPage.tsx` | `services/supabaseApi`, `services/driverPayrollApi` | L Y, E Y, R Y | yes |
| Profile | `/driver/profile` (212) | `pages/DriverProfilePage.tsx` | `services/driverKycApi`, `driverKycDocuments`, `supabaseApi` | L Y, E n/a, R Y | yes |
| Trip (from Home, not in menu) | `/driver/trip/:jobId` (209) | `pages/DriverTripPage.tsx` (1158 lines) | `services/supabaseApi`, `driverTripProgress`, `driverTrackingApi`, `lib/useTripLocationSharing`, `lib/deviceLocation` | L Y, E n/a, R Y | yes |
| Documents & KYC (from Profile, not in menu) | `/driver/kyc` (213) | `pages/DriverKycPage.tsx` | `services/driverKycApi`, `driverKycDocuments` | L Y, E n/a, R Y | yes |
| Register (public, from Home/invite) | `/driver/register` (144) | `pages/DriverRegisterPage.tsx` | `services/supabaseApi`, `driverKycApi` | L **-** (no loading signal), R Y, E n/a | yes |

Shell gaps: no Help/Support or Subscription entry in the driver shell (DriverLayout.tsx:8-13). Drivers can still open `/profile` (customer shell, App.tsx:174) and `/support`, `/subscription` (no shell).

Hosted sweep (driver): 66 PASS, 2 FAIL (`/otp`, `/checkout`, both redirect expectations).

### 2c. Agency owner and agency staff - `AgencyLayout`

Menu source: primary `NAV` at `layouts/AgencyLayout.tsx:17-23`; "More" sheet `MORE_NAV` at 26-43; both filtered by `access.canRead(route)` at lines 83-84. Header profile link 291-296, bell 279-290, sign-out 297-303.

Read/act rules: `lib/agencyAccess.ts:36-62`. Owner sees all. Staff menus are cut by scope:
- Team (`/agency/team`): owner only (read `'owner'`).
- Earnings (`/agency/billing`), Payroll (`/agency/payroll`): finance only.
- Drivers (`/agency/drivers`): dispatcher, fleet_manager, finance (not viewer).
- Availability (`/agency/availability`), ERP (`/agency/erp`): dispatcher and fleet_manager (ERP: dispatcher only).
- Everything else: readable by every scope. Writes differ by scope (see `act` column).

| Menu entry | Route (App.tsx) | Page | Data source | States | Test |
|---|---|---|---|---|---|
| Home | `/agency/dashboard` (222) | `pages/AgencyDashboardPage.tsx` | `services/agencyPortalApi`; **`services/localApi` when no cloud backend (line 65-75)** | L Y, E n/a, R Y | yes |
| Fleet | `/agency/fleet` (223) | `pages/AgencyFleetPage.tsx` | `services/agencyPortalApi`, `subscriptionGuard`, `billingState` | L Y, E Y, R Y | yes |
| Drivers | `/agency/drivers` (226) | `pages/AgencyDriversPage.tsx` | `services/agencyPortalApi`, `hooks/useAgencyAccess` | L Y, E Y, R Y | yes |
| Jobs | `/agency/jobs` (224) | `pages/AgencyJobsPage.tsx` (1259 lines) | `services/agencyPortalApi`, `agencySupabaseApi`, `agencyPayrollApi`, `lib/truckSelection/*` | L Y, E Y, R Y | yes |
| Earnings | `/agency/billing` (225) | `pages/AgencyBillingPage.tsx` | `services/agencyPortalApi` | L Y, E Y, R Y | yes |
| More > Team | `/agency/team` (229) | `pages/AgencyTeamPage.tsx` | `services/agencyOrganizationApi`, `agencyInvitesApi` | L Y, E Y ("No team members yet", 336), R Y | yes |
| More > Clients | `/agency/clients` (230) | `pages/AgencyClientsPage.tsx` (1221 lines) | `services/agencyOrganizationApi` | L Y, E Y, R Y | yes |
| More > Client tariffs (from Clients) | `/agency/clients/:agreementId/tariffs` (231) | `pages/AgencyTariffsPage.tsx` | `services/agencyOrganizationApi` | L Y, E Y, R Y | yes |
| More > Order import | `/agency/orders/import` (232) | `pages/AgencyOrderImportPage.tsx` | `services/agencyOrdersApi`, `lib/orderImport/*` | L Y, E Y, R Y | yes |
| More > Load plan | `/agency/orders/plan` (244) | `pages/AgencyLoadPlanPage.tsx` | `services/agencyLoadPlansApi`, `lib/loadPlanner` | L Y, E Y, R Y | yes |
| More > Consignments | `/agency/consignments` (233) | `pages/AgencyConsignmentsPage.tsx` | `services/agencyConsignmentsApi` | L Y, E Y, R Y | yes |
| More > Invoices | `/agency/invoices` (234) | `pages/AgencyInvoicesPage.tsx` (1104 lines) | `services/agencyInvoicesApi` | L Y, E Y, R Y | yes |
| More > Expenses | `/agency/expenses` (235) | `pages/AgencyExpensesPage.tsx` (1114 lines) | `services/agencyExpensesApi` | L Y, E Y, R Y; 5 stub-like hits (form labels) | yes |
| More > Fuel logs | `/agency/fuel` (236) | `pages/AgencyFuelPage.tsx` | `services/agencyFleetCareApi` | L Y, E Y, R Y | yes |
| More > Tyres | `/agency/tyres` (237) | `pages/AgencyTyresPage.tsx` | `services/agencyFleetCareApi` | L Y, E Y, R Y | yes |
| More > Tracking | `/agency/tracking` (238) | `pages/AgencyTrackingPage.tsx` | `services/agencyTrackingApi`, `lib/trackingRules` | L Y, E Y, R Y | yes |
| More > Route planner | `/agency/routes` (239) | `pages/RoutesPage.tsx` (same as customer) | `services/supabaseApi`, `lib/routeOptimizer/*` | L Y, E partial, R Y | yes |
| More > Reports | `/agency/reports` (240) | `pages/AgencyReportsPage.tsx` | `services/agencyFleetCareApi`, `agencyExpensesApi`, `lib/reports/*` | L Y, E Y, R Y | yes (+denial) |
| More > Truck availability | `/agency/availability` (241) | `pages/AgencyAvailabilityPage.tsx` | `services/agencyPortalApi`, `lib/truckSelection/busyTrucks` | L Y, E Y, R Y | yes (+denial) |
| More > Payroll | `/agency/payroll` (242) | `pages/AgencyPayrollPage.tsx` | `services/agencyPayrollApi` | L Y, E Y, R Y | yes |
| More > ERP | `/agency/erp` (243) | `pages/AgencyErpPage.tsx` | `services/agencyErpApi` | L Y, E Y, R Y | yes |
| More > Subscription | `/subscription` (143) | `pages/SubscriptionPage.tsx` | `services/subscriptionApi` | L Y, E Y, R Y | yes |
| Profile (header) | `/agency/profile` (245) | `pages/AgencyProfilePage.tsx` | `services/agencyPortalApi` | L Y, E n/a, R Y | yes |
| Company settings (linked from Profile) | `/settings/company` (181) | `pages/CompanyProfilePage.tsx` | as 2a | as 2a | yes |
| Trucks / Cartons (linked from Home tiles 201, 208) | `/management/trucks`, `/management/cartons` (176-177) | `TrucksPage`, `CartonsPage` | **device-local** | as 2a | TrucksPage yes, CartonsPage no |
| Rates (old link, redirect) | `/agency/rates` (228) -> `/agency/clients` | `pages/AgencyRatesPage.tsx` (orphan) | `services/agencyPortalApi` | redirect; page unreachable | yes (orphan) |
| Accept invite (staff) | `/invite/:token` (146, no shell) | `pages/AcceptInvitePage.tsx` | `services/agencyInvitesApi` | L Y, R Y | yes |

Staff-only behaviour: a read-only note (`role="note"`, AgencyLayout.tsx:311-319) appears on pages the staff can read but not act on. Pages a staff member cannot read show `PermissionDeniedState` (323-327).

Hosted sweep (agency owner): 64 PASS, 4 FAIL (`/otp`, `/auth/callback`, `/checkout`, `/invite` 400). Staff: 63 PASS, 5 FAIL (adds `/agency/drivers` HTTP 403 on `agency-portal-drivers`, which may be the viewer scope being correctly denied, and `/agency/rates` ending on `/agency/rates` not `/agency/clients`, line 275).

### 2d. Admin - `MobileLayout` with `ProtectedRoute allowedRoles={['admin']}`

Admin also passes the customer `RoleGate` (App.tsx:104), so admin sees the customer menu too (2a). Admin-only menu: `adminNavItems` (MobileLayout.tsx:49-59, shown at 558). Admin rows are listed in 2a. Admin sweep: 64 PASS, 4 FAIL (`/otp`, `/auth/callback`, `/checkout`, `/invite`).

### 2e. Public and shell-less routes

| Route | Page | Data | States | Test |
|---|---|---|---|---|
| `/` (guest) | `LandingPage` (App.tsx:91, 98) | none | static | yes |
| `/login`, `/signup`, `/otp`, `/forgot-password`, `/reset-password` (App.tsx:154-158) | `pages/auth/*` in `AuthLayout` | `lib/supabase`, `stores/authStore` | Login: R Y, L via pending flags; OTP, Forgot, Reset: R Y, no L signal in OTP | Login yes, Signup yes, **OTP -, Forgot -, Reset -** |
| `/auth/callback` (133) | `pages/auth/AuthCallbackPage.tsx` | auth | L Y, R Y | yes |
| `/pricing` (134) | `PricingPage.tsx` | `services/subscriptionApi` | L Y, R Y | yes |
| `/terms`, `/privacy` (139-140) | `TermsPage`, `PrivacyPage` | static | static | Terms yes, **Privacy -** |
| `/contact` (141) | `ContactPage` | `services/contactInquiry` | R Y | yes |
| `/local-start` (147) | `LocalSetupPage.tsx` (119 lines) | `services/localApi`, `stores/authStore` | R Y | **-** |
| `*` (249) | `NotFoundPage` | none | static | **-** |
| `/test-payment` (148-150) | DEV only; prod renders NotFound (40-42) | n/a | n/a | n/a |
| `/payment/success` (138) | redirect to `/subscription` | n/a | n/a | n/a |

---

## 3. Routes reachable but absent from the role's menu, and menu items pointing at redirects

### 3a. Reachable by a role but not in its menu

| Role | Route | How it is reached | Note |
|---|---|---|---|
| customer/admin | `/booking/new` | links from `Dashboard.tsx` and `TrackingPage.tsx` | not in the sidebar or bottom bar |
| customer/admin | `/invoice/:shipmentId` | link from `TrackingPage.tsx` and WhatsApp share (`utils/whatsappShare.ts`) | no menu entry |
| customer/admin | `/management/trucks`, `/management/cartons`, `/management/customers` | only through `ManagementPage` cards (`ManagementPage.tsx:57-73`) | reached from the "Management" button |
| customer/admin | `/checkout`, `/pricing`, `/payment/callback` | upgrade flow | expected |
| driver | `/driver/trip/:jobId` | `DriverDashboardPage.tsx` navigate | not in the bottom nav (expected) |
| driver | `/driver/kyc` | `DriverProfilePage.tsx:411` | not in the bottom nav (expected) |
| driver | `/profile`, `/support`, `/subscription`, `/settings/company` | allowed by App.tsx 142-143, 174, 181 (RoleGate or none) | customer shell and no-shell pages, not in DriverLayout |
| agency | `/agency/clients/:id/tariffs` | `AgencyClientsPage` | no menu entry (expected) |
| agency | `/agency/profile` | header link only on mobile (`AgencyLayout.tsx:291-296`), sidebar on desktop (line 252) | fine |
| agency | `/management/trucks`, `/management/cartons` | Home tiles (`AgencyDashboardPage.tsx:201, 208`) | not in agency menu; device-local data (G1) |
| agency | `/settings/company` | `AgencyProfilePage.tsx` | not in menu |
| agency | `/invite/:token` | invite link | expected |
| admin | `/admin/drivers/:id` | `AdminDriversPage.tsx` row link | expected |

### 3b. Menu items or links that point to missing or redirecting routes

- **No menu item points to a missing route.** Every path in `navItems`, `adminNavItems`, `driverNavItems`, `NAV` and `MORE_NAV` has a `<Route>` in `App.tsx`.
- **Redirecting links (stale):**
  - `/agency/rates` is linked from `AgencyDashboardPage.tsx:390` and `AgencyProfilePage.tsx:211`. `App.tsx:228` redirects it to `/agency/clients`. The page file `AgencyRatesPage.tsx` is orphaned, but it still has a test. The hosted sweep row (role-route-sweep.md:275) shows staff ending on `/agency/rates`.
- **Role mismatch menu items (menu shows it, role is bounced):**
  - `MobileLayout.tsx:40-47` lists Sale orders, Packing, Routes, Track, History for every role. Drivers and agency staff who reach the customer shell (via `/profile`, `/management/*`, `/settings/company`) see items that bounce them to their home. `Management` (`navigate('/management')`, line 544) is customer/admin only and bounces agency users.
- `/agency/rates` redirect is correct; the link is stale.

---

## 4. GAPS (ranked)

Ranking: user-visible breakage or wrong data first, then missing money/auth tests, then mobile and maintainability.

**G1. Agency and customer fleet screens use a device-only store (highest).**
`pages/TrucksPage.tsx:7` and `pages/CartonsPage.tsx:5` import `services/localApi` (`getLocalDb`, PGlite, `services/localApi.ts:9`). They have no cloud branch (`supabase`/`isSupabaseConfigured` count = 0 in both files). Agency owners and staff reach them from the Home tiles (`AgencyDashboardPage.tsx:201, 208`) and from `/management/*` (App.tsx:176-177). The real agency fleet is `AgencyFleetPage` (cloud). Two sources of truth, and the agency sees the device one. CartonsPage has no test file.

**G2. Role lookup fails open to the customer role.**
`stores/authStore.ts:154-157`: any error in `resolveAppAccess` is logged and then returns `role: 'user'`. A driver or agency user with a transient network or RLS error lands on `/dashboard` (customer shell) and sees the wrong menu. Their own data is not exposed, but the failure is silent and looks like wrong access. Needs a retry/error state, not a role default.

**G3. Customer shell menu is not role-aware.**
`layouts/MobileLayout.tsx:40-47` and render at 522 and 673 are unfiltered. Drivers and agency staff who reach the shell see Sale orders, Packing, Routes, Track, History and a Management button that bounce them. `Help & Support` and `Subscription` exist in the customer shell only (lines 584-614); the driver shell has neither (`DriverLayout.tsx:8-13`).

**G4. E-way bill is a stub on the customer booking page.**
`pages/NewShipmentPage.tsx:156-163` saves the e-way bill fields and then says `'E-way bill saved — NIC API integration coming soon'`. Nothing is validated with NIC. The page is 530 lines, has no test file, and is linked from the dashboard. Users believe an e-way bill was created when it was only stored.

**G5. Payment return page has no test.**
`pages/PaymentCallbackPage.tsx` (265 lines, `phonepePayment` and `supabaseApi`) is the money return path for subscriptions. No `*.test.*` file exists. Checkout (`CheckoutPage.test.ts`) and pricing are tested; the callback that reconciles them is not.

**G6. Customer and auth pages without tests.**
No test file for: `CartonsPage` (device store), `CustomersPage` (`/management/customers`, 498 lines, `supabaseApi`), `InvoicePage` (`/invoice/:id`), `NewShipmentPage`, `PaymentCallbackPage`, `LocalSetupPage`, `NotFoundPage`, `PrivacyPage`, and auth recovery `OTPPage`, `ForgotPasswordPage`, `ResetPasswordPage`. Sign-in recovery is on every role's path.

**G7. Invoice page is not mobile-friendly.**
`pages/InvoicePage.tsx:350` renders `<table className="w-full mb-6">` with no `overflow-x-auto` wrapper (the other 14 pages with tables have one). At 390px the invoice table will overflow the viewport. The hosted sweep also shows HTTP 406 on this route for the customer (role-route-sweep.md:117), which needs a check: it may be the expected deny for a non-owned id.

**G8. Driver and agency bottom navs use undefined safe-area classes.**
`layouts/DriverLayout.tsx:114` uses `safe-bottom` and `layouts/AgencyLayout.tsx:377` uses `safe-area-bottom`. Neither class is defined (only `.safe-area-inset-bottom` and `-top` exist, `index.css:256-262`). `index.html:6` has no `viewport-fit=cover`. On iOS and on Android edge-to-edge, the bottom tabs will sit under the home indicator. The customer shell (`MobileLayout.tsx:152`) uses the defined class, so the three shells differ.

**G9. Orphaned page and stale redirect links.**
`pages/AgencyRatesPage.tsx` (367 lines) is unreachable (App.tsx:228 redirects). Two live links still point to it (`AgencyDashboardPage.tsx:390`, `AgencyProfilePage.tsx:211`). Staff sweep row shows `/agency/rates` not ending on `/agency/clients`. Dead code with its own test.

**G10. Very large page files and unverified states.**
Pages over 1000 lines: `PackingPage.tsx` (1301), `DriverTripPage.tsx` (1158), `AgencyJobsPage.tsx` (1259), `AgencyClientsPage.tsx` (1221), `AgencyExpensesPage.tsx` (1114), `AgencyInvoicesPage.tsx` (1104), `DriverDashboardPage.tsx` (1010). They are hard to review and to test state by state. Also: `DriverRegisterPage.tsx` shows no loading signal (L -) on submit, and `AdminAgenciesPage.tsx` has no empty-state copy (E -).

Lower-priority items seen while reading (not ranked above):
- `AdminDashboardPage.tsx:99` TODO on revenue trend.
- `App.routes.test.ts:18` refers to a "BUG:" block that does not exist in the file (doc drift).
- Hosted sweep failures for `/otp`, `/auth/callback`, `/checkout` across roles look like sweep expectations rather than product bugs. Re-check before treating them as bugs.

---

## 5. Android app (`frontend/android`, Capacitor 6 wrapping the same web build)

Evidence: `frontend/capacitor.config.ts` (appId `in.truckopti.app`, webDir `dist`, androidScheme https); `android/app/src/main/AndroidManifest.xml`; `MainActivity.java` (empty `BridgeActivity`); `android/app/src/main/assets/capacitor.plugins.json` (App, Browser, Geolocation, Preferences); `package.json` (`@capacitor/*`).

Shared native concerns:
- **Back button:** `src/lib/nativeBack.ts:31-51` registers `backButton`; goes back in SPA history if `history.state.idx > 0`, else `App.minimizeApp()`. Registered in `main.tsx:56`. Works for every shell.
- **Google sign-in:** `src/lib/nativeAuth.ts` uses a Custom Tab (`Browser.open`) and PKCE, returns through `in.truckopti.app://auth/callback` (`AndroidManifest.xml:30-35`). Wired from `services/supabaseApi.ts:1021-1025`; client uses PKCE only on native (`lib/supabase.ts:32-34`). Applies to all roles.
- **Deep links:** only the auth callback is an intent filter (`AndroidManifest.xml:30-35`). There is no `https` host filter and no `autoVerify`, so `/invite/:token` links (driver and agency staff invites, which the guides say are shared on WhatsApp) and notification `action_url` links open in Chrome, not the app.
- **Permissions:** INTERNET, ACCESS_COARSE_LOCATION, ACCESS_FINE_LOCATION (`AndroidManifest.xml:52-55`). No camera, storage or notification permission. Photo and file uploads use the WebView file chooser (`accept`, `capture`) with `FileProvider` configured.
- **Backup:** `allowBackup="false"` (`AndroidManifest.xml:8`), deliberate.
- **Cleartext:** blocked for all hosts (`res/xml/network_security_config.xml`).
- **Status bar and splash:** no `StatusBar` or `SplashScreen` plugin. Default system bar colour. `viewport-fit` not set (G8).
- **Notifications:** no push plugin. Notifications are a 30-second poll (`MobileLayout.tsx:90`) and realtime while the app is open. Drivers have no push for new offers; the driver guide says to keep the app open.

Per role:

| Role | Shell | Native-only concerns | Status |
|---|---|---|---|
| Customer (`user`) | `MobileLayout` | Back button (shared). Google sign-in in Custom Tab. Invoice table overflow on phone (G7). Notification poll only. | Works in code; invoice table needs a fix |
| Admin | `MobileLayout` admin items | Same as customer. Dense admin tables (billing ops, 5 tables) rely on `overflow` wrappers. | Likely fine; not device-tested |
| Driver | `DriverLayout` | Location: `DriverTripPage.tsx:285` calls the Capacitor Geolocation path (`lib/deviceLocation.ts:169`), native permission prompt. Foreground only: no `ACCESS_BACKGROUND_LOCATION`, and sharing is torn down on `pagehide` (`lib/useTripLocationSharing.ts:189-193`). Sharing may stop when the app is backgrounded; needs device test. Photos: `capture="environment"` (`DriverTripPage.tsx:874`); KYC accepts jpeg/png/webp/pdf (`DriverKycPage.tsx:99`). Bottom nav safe-area missing (G8). No push for offers. | Foreground-only location is the main risk for trip tracking |
| Agency owner | `AgencyLayout` | Bottom nav and More sheet focus trap (lines 105-124). Bottom nav safe-area missing (G8). Invite links not App Links (see deep links). Device-local tiles (G1) show local data inside the native app too. | Partly works; G1 is the big one |
| Agency staff | `AgencyLayout` | Same as owner; read-only note and denied pages per scope. Invite via `/invite/:token` opens in Chrome (not App Link). | Same |
| Any role on public pages | `AuthLayout`, `LandingPage` | `/local-start` runs offline device-local setup (no test). Google sign-in in Custom Tab. | Device-local setup is untested |

---

## 6. Fix tasks (at most 15, each sized for one worker)

Order is priority. Each is small and can be verified with a page or unit test plus a 390px check.

1. **G1:** Decide and implement one source for agency trucks and cartons: for agency routes, use the cloud fleet (`agencyPortalApi`) or hide the Home tiles. Add `CartonsPage.test.ts`. Files: `pages/TrucksPage.tsx`, `pages/CartonsPage.tsx`, `pages/AgencyDashboardPage.tsx:195-215`.
2. **G2:** In `stores/authStore.ts:154-157`, on lookup error keep the user on an error/retry state instead of returning `role: 'user'`. Add a test with a failing mock.
3. **G3:** Filter `layouts/MobileLayout.tsx` `navItems` and the Management/Settings entries by role, or send driver and agency users to their own shell from `/profile`, `/management/*` and `/settings/company`. Test with a driver user on `/profile`.
4. **G4:** Hide the e-way bill save step (or label it "not yet connected") in `pages/NewShipmentPage.tsx:156-163`, and add `NewShipmentPage.test.ts` covering the booking happy path.
5. **G5:** Add `pages/PaymentCallbackPage.test.ts` for success, failure, and missing reference states.
6. **G7:** Wrap the table in `pages/InvoicePage.tsx:350` in `overflow-x-auto` and check the 390px view. Confirm the hosted 406 is an expected deny.
7. **G8:** Define `.safe-area-bottom` (or use `safe-area-inset-bottom`) and fix `layouts/DriverLayout.tsx:114` and `layouts/AgencyLayout.tsx:377`. Consider `viewport-fit=cover` in `index.html:6` only after testing on a device.
8. **G6 (auth):** Add tests for `pages/auth/OTPPage.tsx`, `ForgotPasswordPage.tsx`, `ResetPasswordPage.tsx` for loading, error and success.
9. **G6 (customer):** Add tests for `pages/CustomersPage.tsx` (empty, error, create) and `pages/InvoicePage.tsx` (not found, success).
10. **G9:** Delete `pages/AgencyRatesPage.tsx` and its test, and change the two links at `AgencyDashboardPage.tsx:390` and `AgencyProfilePage.tsx:211` to `/agency/clients`. Keep the redirect in App.tsx.
11. **Shell parity:** Add Help & Support and Subscription entries to `layouts/DriverLayout.tsx:8-13` (driver), matching the customer shell.
12. **Android deep links:** Add an `https` App Link intent filter for the invite path in `AndroidManifest.xml` and an `assetlinks.json` on the web host. Owner-gated (domain and signing key). Keep the existing `in.truckopti.app://auth/callback`.
13. **Hosted sweep:** Re-run `role-route-sweep` for staff `/agency/rates`, staff `/agency/drivers` (403, check the viewer scope), and customer `/invoice/<id>` (406). Mark each as expected deny or bug in `evidence/staging/role-route-sweep.md`.
14. **G10:** Extract one self-contained section from `pages/AgencyJobsPage.tsx` (1259 lines), e.g. the truck-suggestion panel, into its own component with its existing tests kept green.
15. **Doc drift:** Fix `frontend/src/App.routes.test.ts:18`, which points at a non-existent "BUG:" block, so the header matches the assertions.

---

## 7. Top 10 gaps (summary)

1. Agency and customer trucks/cartons screens use a device-only store, not the agency fleet (`pages/TrucksPage.tsx:7`, `pages/CartonsPage.tsx:5`, `pages/AgencyDashboardPage.tsx:201, 208`).
2. Role lookup failure falls back to customer role silently (`stores/authStore.ts:154-157`).
3. Customer shell menu is not role-aware; driver and agency users see bouncing links (`layouts/MobileLayout.tsx:40-47, 522, 673`).
4. E-way bill is stored with "NIC API integration coming soon" and no test (`pages/NewShipmentPage.tsx:163`).
5. Payment return page has no test (`pages/PaymentCallbackPage.tsx`).
6. Invite and notification links are not App Links, so driver and agency invites open in Chrome (`android/app/src/main/AndroidManifest.xml:30-35`).
7. Driver and agency bottom navs use undefined safe-area classes (`layouts/DriverLayout.tsx:114`, `layouts/AgencyLayout.tsx:377`).
8. Invoice table overflows on phones (`pages/InvoicePage.tsx:350`).
9. Customer and auth recovery pages have no tests (`CustomersPage`, `InvoicePage`, `CartonsPage`, `NewShipmentPage`, `OTPPage`, `ForgotPasswordPage`, `ResetPasswordPage`).
10. Orphaned `AgencyRatesPage` with live links to its redirect (`pages/AgencyRatesPage.tsx`, `pages/AgencyDashboardPage.tsx:390`, `pages/AgencyProfilePage.tsx:211`).

Not verified: rendering on devices, live data, hosted behaviour beyond the 2026-11-30 sweep, and the exact state behaviour of each page (judged from code signals).
