# 03 - Edge functions, frontend backend surface, seams, Serdroid limits, phased plan

Date: 2026-11-28. Study only. Repo: `D:\Github\Truck_Opti` (branch main). No source, config, or git state was changed.
Paths below are repo-relative to `D:\Github\Truck_Opti` unless marked absolute.

## 0. What was read and how

- `supabase/functions/*/index.ts` (23 functions, `_shared` excluded): headers, env reads, auth calls, RPC/table touchpoints, and full reads of `razorpay-webhook/index.ts`, `erp-ingest/index.ts`, `verify-payment/index.ts`. Other functions were read by grep and their header comments, not line by line (about 5,000 lines in total, excluding `_shared`).
- `supabase/functions/_shared/*.ts`: `invoice-delivery.ts` (SES and PDF, grepped), `razorpay.ts` (HMAC helpers), `portal-auth.ts` (auth helpers, `requireAdminContext`, `requireUserContext`).
- `frontend/src` (non-test files only; tests excluded by filename and `__tests__`): grep counts per file, plus a table-to-owner mapping. The 9 `agency*Api.ts` files use generic helpers (`callRpc`, `readOrdered`), so their names were extracted separately.
- `supabase/migrations/*.sql` (80 files, about 27k lines) and `supabase/schema.sql`: counts only (policies, functions, tables), plus a name cross-check of frontend RPC and table names against the SQL.
- `docs/ENV-CHECKLIST.md`, `docs/audit-2026-11-18/admin.md` (line about G13), `docs/DEPLOYMENT-RUNBOOK.md` (line about functions).
- Serdroid (`D:\Github\Serdroid`), read-only: `README.md` (full), `docs/BACKEND-OPTIONS.md` (full), `docs/ARCHITECTURE.md` (sections 4, 5, and the storage and WAL parts, by grep and targeted `sed`), `docs/RUNBOOK.md` (targeted sections). `AGENTS.md` and `CLAUDE.md` were not read.

Not verified in this study: PocketBase's JS hook API (raw request body, `$security` HMAC helpers, `cronAdd`, protected file tokens). No PocketBase docs were fetched. Every PocketBase capability claim below is marked **UNVERIFIED** and must be proven in Phase 0.

## 1. Edge functions (23)

Caller auth: `user` = Supabase JWT checked via `auth.getUser` (`requireUserContext`); `admin` = JWT plus `users.role` check (`requireAdminContext`, `_shared/portal-auth.ts:104`); `agency` / `driver` = JWT plus membership scope; `none` = no JWT (`--no-verify-jwt`), authenticated by a provider or connection secret.

Size = `index.ts` bytes (total for multi-file dirs, which include helpers under the same folder).

| # | Function | Size | Purpose | External services | Secrets read (names only) | Caller auth | Port rating | Notes |
|---|---|---|---|---|---|---|---|---|
| 1 | admin-backfill-invoice-delivery | 8.3 KB / 269 l | Admin backfill: render paid-invoice PDF and email it | AWS SES v2, pdf-lib via esm.sh | SUPABASE_*, AWS_*, BILLING_* | admin | Node sidecar (High) | Only caller of `finalizePaidInvoiceDelivery` in this tree. Long-running (PDF + SES per invoice). |
| 2 | admin-portal-agencies | 7.8 KB | List, approve, reject, suspend agencies | none | SUPABASE_* | admin | Hook (Medium) | Status transitions owned by SQL state machine; must be re-implemented. |
| 3 | admin-portal-contact | 3.5 KB | List contact inquiries | none | SUPABASE_* | admin | Hook (Low) | PB collection + rule may suffice. |
| 4 | admin-portal-dashboard | 9.8 KB | Aggregates over 5 tables, paged to a 1000-row cap | none | SUPABASE_* | admin | Hook (Medium) | Pagination exists only to dodge PostgREST `max_rows=1000` (`supabase/config.toml:18`). Easier as SQL. |
| 5 | admin-portal-drivers | 6.2 KB | List and manage drivers | none | SUPABASE_* | admin | Hook (Low-Med) | |
| 6 | admin-portal-payouts | 4.2 KB | List `driver_payouts` and update payout status (3 update sites) | none | SUPABASE_* | admin | Hook (Medium) | Money-status writes: needs idempotency and an audit trail. |
| 7 | admin-portal-subscriptions | 17.1 KB (2 files) | Subscription admin, `subscription_support_reopen` RPC, refund exceptions | none | SUPABASE_* | admin | Hook or keep-in-SQL (High) | Status machine lives in SQL (`_shared/logic.ts` in this dir). |
| 8 | admin-portal-users | 10.4 KB | `auth.admin` list, update, delete users | none | SUPABASE_* (service role) | admin | Hook (High) | Depends on the auth model change (Supabase Auth to PB `users` / `_superusers`). |
| 9 | agency-portal-billing | 3.6 KB | Agency billing read model (GST stays 0 by design) | none | SUPABASE_* | agency | Hook (Low) | |
| 10 | agency-portal-dashboard | 2.9 KB | Agency dashboard read model | none | SUPABASE_* | agency | Hook (Low) | |
| 11 | agency-portal-drivers | 2.8 KB | Reads `agency_trucks` (name is misleading) | none | SUPABASE_* | agency | Hook (Low) | |
| 12 | agency-portal-fleet | 3.3 KB (2 files) | Read-only trucks; writes go through RPC | none | SUPABASE_* | agency | Hook (Low) | |
| 13 | agency-portal-jobs | 2.1 KB | Read-only `agency_jobs`; writes are RPC | none | SUPABASE_* | agency | Hook (Low) | |
| 14 | agency-portal-rates | 6.7 KB | `agency_rate_cards` reads and writes | none | SUPABASE_* | agency | Hook (Medium) | Writes need validation and idempotency. |
| 15 | create-razorpay-order | 7.5 KB | Thin shell: quote, state, create order RPCs, then Razorpay orders API | Razorpay `POST /v1/orders` (Basic auth) | RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, SUPABASE_* | user | Hook (Medium) | Needs `$http.send` to Razorpay (**UNVERIFIED** outbound details). Pricing stays in SQL RPC. |
| 16 | driver-kyc | 43 KB (2 files + tests) | KYC upload, review state, signed document access | Supabase Storage (`driver-docs`) | SUPABASE_* | driver (and admin for review) | Hook with PB file fields (High) | MIME sniffing, 5 MiB cap, versioned review. Private file access must be re-proven on PB (**UNVERIFIED** file tokens). |
| 17 | erp-ingest | 3.0 KB | Thin shell over `erp_event_ingest` RPC | none | SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY | none (connection id + secret in body/headers) | Hook (Low-Med) | Secret checked inside the SQL RPC. Port the check, compare in constant time, never log. |
| 18 | invoice-view | 4.0 KB | Ownership check, then 300 s signed invoice PDF URL | Supabase Storage | SUPABASE_* | user | Hook or sidecar (Medium) | Signed-URL semantics differ on PB; documented in-file that expiring URLs cannot be revoked. |
| 19 | phonepe-checkout | 9.1 KB | Creates PhonePe `/pg/v1/pay`, writes `payment_history`, origin allow-list | PhonePe (`PHONEPE_API_URL`; code falls back to the api-preprod pg-sandbox host when unset) | PHONEPE_MERCHANT_ID, PHONEPE_SALT_KEY, PHONEPE_SALT_INDEX, PHONEPE_API_URL, PHONEPE_CALLBACK_ORIGIN, PHONEPE_ALLOWED_CALLBACK_ORIGINS, SUPABASE_* | user | Hook (Medium) | Checksum is SHA-256 with salt key and index (`X-VERIFY`). Uses `crypto.subtle` (**UNVERIFIED** availability in JSVM). |
| 20 | phonepe-status | 8.6 KB | PhonePe status call and `payment_history` update | PhonePe status API | same PhonePe set, SUPABASE_* | user | Hook (Medium) | Same checksum pattern. |
| 21 | razorpay-webhook | 3.8 KB | Verifies webhook signature, then one RPC `subscription_webhook_process` | Razorpay (inbound) | RAZORPAY_WEBHOOK_SECRET, SUPABASE_* | none (signature) | **Node sidecar (High)** | **Raw-body HMAC-SHA256** of the exact bytes (`x-razorpay-signature`), constant-time compare, 200/400/500 mapping, UTF-8 strict, event-id idempotency. |
| 22 | verify-payment | 1.3 KB | 410 stub ("moved") | none | none | none | Delete | Still called by the frontend (`services/phonepePayment.ts:215`): a dead call path. |
| 23 | verify-razorpay-payment | 6.5 KB | Checkout HMAC over `order_id|payment_id`, then Razorpay payments fetch, then RPC `subscription_activate_payment` | Razorpay `GET /v1/payments/{id}` (Basic auth) | RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, SUPABASE_* | user | Hook or sidecar (Medium-High) | Money path. Activation logic is in SQL. |

Summary:
- **Need raw-body HMAC:** only `razorpay-webhook` (#21). The checkout check (#23) is HMAC over a built string, not raw bytes. `erp-ingest` uses a shared secret, not HMAC. PhonePe uses a SHA-256 checksum over the base64 payload string.
- **Long-running work:** #1 (PDF plus SES per invoice, loops) and the `_shared/invoice-delivery.ts` path it calls (871 lines). Driver-KYC uploads (5 MiB) are also heavy. No retry queue or outbox exists; sends are synchronous. Recommendation: a Node sidecar with a job table and retries (PocketBase `cronAdd` for retries is **UNVERIFIED**).
- **Invoice email after payment:** no automatic caller found. `finalizePaidInvoiceDelivery` is called only from #1. No SQL trigger or `net.http_post` exists in the migrations. `docs/audit-2026-11-18/admin.md` (G13) says the same thing: ops-only backfill with no UI. The owner should confirm whether paid customers currently receive an invoice email automatically.
- **Secrets (names only, values never read):** RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET; PHONEPE_MERCHANT_ID, PHONEPE_SALT_KEY, PHONEPE_SALT_INDEX, PHONEPE_API_URL, PHONEPE_CALLBACK_ORIGIN, PHONEPE_ALLOWED_CALLBACK_ORIGINS; AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_SESSION_TOKEN, AWS_SES_REGION / AWS_REGION / AWS_DEFAULT_REGION, AWS_SES_CONFIGURATION_SET; BILLING_EMAIL_FROM, BILLING_SUPPORT_EMAIL, BILLING_GST_ENABLED, BILLING_GST_RATE_PERCENT; SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY (platform-injected). The ERP connection secret is stored per connection in the database.
- **Frontend-invoked functions:** 20 of 23. The three not invoked by the frontend are #1 (admin-backfill-invoice-delivery), #17 (erp-ingest), and #21 (razorpay-webhook). Literal `functions.invoke` or helper sites: about 64.
- **Rate limiting:** none found in the functions (one grep hit, not a limiter).

Porting cost per function, rough: 10 Low/Medium hooks at about 0.5 to 1 agent-day each plus review; 4 High items (#1, #7, #8, #16) at 3 to 5 agent-days each; webhook #21 and payments #15/#19/#20/#23 need their SQL state machines rebuilt first, which is the real cost (see section 6).

## 2. Frontend backend surface (`frontend/src`, tests excluded)

Totals (non-test):
- 47 files touch the backend. 42 import `lib/supabase` directly. 84 import the service modules.
- DB tables: **43** distinct, all present in SQL (`create table` cross-check). 29 are literal `.from('x')`; 14 more are reached through the generic `readOrdered` helper in the agency services.
- RPCs: **66** distinct frontend RPC names that exist as SQL functions (cross-check against 179 SQL function names). 22 are literal `.rpc('x')`; the rest sit behind `callRpc` and similar helpers.
- Auth: **13** distinct methods (`getUser`, `getSession`, `setSession`, `onAuthStateChange`, `signInWithPassword`, `signInWithOtp`, `verifyOtp`, `signInWithOAuth`, `exchangeCodeForSession`, `signUp`, `resetPasswordForEmail`, `updateUser`, `signOut`). About 50 call lines.
- Storage: 3 buckets: `avatars` (public), `trip-photos` (private, signed), `driver-docs` (private, via `driver-kyc`).
- Realtime: 6 channels (`postgres_changes`): `agency-new-jobs` on `agency_jobs` (layouts/AgencyLayout.tsx), `shipments` and `trucks` (services/supabaseApi.ts), `shipments-tracking` (pages/TrackingPage.tsx), `job_offers_<driverId>` (pages/DriverDashboardPage.tsx), `notifications:<userId>` (services/supabaseApi.ts).
- Edge Functions: about 64 invoke sites across 20 functions (see section 1).
- PostgREST features: about 42 `.order(`, 61 `.single`/`.maybeSingle`, 10 `.in(`, 12 `count: 'exact'`, 1 `.or(`, 1 `.range(`, about 20 inserts, 21 updates, 10 deletes. About 14 `select()` strings use nested syntax (embeds or functions) and need a manual check.

Owner map (file to backend surface). Services are the owners; pages reach them through services except where noted.

| Frontend file | Tables (literal) | RPCs | Auth | Storage / realtime / functions |
|---|---|---|---|---|
| services/supabaseApi.ts (1,421 l, 96 matches) | shipments, trucks, routes, drivers, customers, cartons, packing_*, sale_orders, sale_order_items, notifications, analytics_events, payment_history, driver_locations | ensure_shipment_document_numbers, resolve_login_identifier | full auth surface | channels: notifications, shipments, trucks |
| services/customerSupabaseApi.ts (862 l) | shipments, drivers, trucks, job_offers, routes, cartons, packing_jobs, driver_locations, driver_payouts, customers | authorize_agency_for_shipment, get_shipment_job_offer_tracking, respond_to_job_offer | none | channel: job_offers (driver) via DriverDashboardPage |
| services/adminSupabaseApi.ts (677 l) | platform_billing_settings, subscription_sweep_runs | platform_billing_settings_update | none | invokes admin-portal-agencies, -contact, -dashboard, -drivers, -payouts, -subscriptions, -users (about 24 sites) |
| services/subscriptionApi.ts (628 l) | invoices, subscription_plans, transport_agencies | agency_subscription_entitlement, agency_subscription_invoices, agency_subscription_start_trial, check_usage_limit, has_active_subscription, increment_usage | getUser | invokes invoice-view |
| services/agencySupabaseApi.ts (376 l) | agency_jobs, shipment_agency_consents, transport_agencies | none | getUser | none |
| services/agencyPortalApi.ts | agency_driver_employment, agency_trucks, transport_agencies | agency_driver_employment_end, agency_driver_payout_request, agency_vehicle_create, agency_vehicle_update | none | invokes agency-portal-billing, -dashboard, -drivers, -fleet, -jobs, -rates (about 33 sites) |
| services/agencyOrdersApi.ts, agencyConsignmentsApi.ts, agencyErpApi.ts, agencyExpensesApi.ts, agencyInvoicesApi.ts, agencyLoadPlansApi.ts, agencyOrganizationApi.ts, agencyPayrollApi.ts, agencyTrackingApi.ts | via readOrdered: agency_orders, agency_order_lines, agency_order_batches, agency_consignments, agency_erp_connections, agency_invoices, agency_client_agreements, agency_client_sites, agency_client_contacts, agency_driver_invitations, agency_driver_rates, agency_invitations, agency_payroll_periods, agency_tariff_versions | about 60 RPC names in SQL (e.g. agency_order_import, agency_invoice_issue, agency_payroll_close_period, agency_tracking_pings) | none | none |
| services/driverTrackingApi.ts, driverTripProgress.ts, driverPayrollApi.ts | none (literal) | driver_trip_agency_job, persist_driver_job_offer_progress, agency_payroll_my_lines | none | channel: shipments-tracking is in pages/TrackingPage.tsx, not here |
| services/agencyIdentityApi.ts | transport_agencies | agency_identity_update | none | none |
| services/agencyInvitesApi.ts | (generic helpers) | (generic) | none | none |
| services/driverKycApi.ts | none | none | getUser | storage driver-docs; invokes driver-kyc (about 8 sites through one helper) |
| services/tripPhotoUrl.ts, pages/DriverTripPage.tsx | none | none | none | storage trip-photos (upload and signed URL) |
| services/razorpayPayment.ts | none | none | none | invokes create-razorpay-order, verify-razorpay-payment |
| services/phonepePayment.ts | none | none | none | invokes phonepe-checkout, phonepe-status, verify-payment (dead, 410) |
| services/contactInquiry.ts | contact_inquiries | none | none | none |
| stores/authStore.ts | agency_memberships, drivers, transport_agencies, users | none | getSession, onAuthStateChange, signOut | storage keys cleared by name (`sb-*-auth-token`) |
| hooks/useSellerGstRegistered.ts | none | platform_gst_registered | none | none |
| pages/NewShipmentPage.tsx | none | dispatch_job_to_drivers | none | none |
| layouts/AgencyLayout.tsx | agency_memberships, transport_agencies, agency_jobs (realtime) | none | signOut | channel: agency-new-jobs on agency_jobs |
| pages/auth/AuthCallbackPage.tsx, ResetPasswordPage.tsx, TestPaymentPage.tsx | none | none | exchangeCodeForSession, setSession, getSession, signInWithPassword, signUp | none |
| pages/ProfilePage.tsx, CompanyProfilePage.tsx | avatars (storage) | none | updateUser, getUser | storage avatars |

Effort reading: the adapter must cover about 43 tables, 66 RPCs (each a business rule that is now in SQL), 13 auth methods, 3 buckets, 6 realtime channels, and 20 functions. Pages do not import the adapter; 42 files import `lib/supabase` directly, so each of those needs a change, not just the services.

## 3. Existing seams

Partial seams exist, but none is a general backend adapter.

1. **`frontend/src/lib/supabase.ts`** (41 lines). Single `createClient`, config resolution, `isSupabaseConfigured`, `isSupabaseReachable`. It resolves to a local-first placeholder when config is missing, via `lib/authCapabilities.ts` (`resolveSupabaseConfig`, `probeSupabaseReachable`). This is the natural injection point for auth and config, but it exports a concrete `SupabaseClient`, and 42 files use it directly.
2. **`frontend/src/services/*Api.ts`** (27 files). The service layer already wraps every backend call (`supabaseApi.ts`, `customerSupabaseApi.ts`, `adminSupabaseApi.ts`, `agencySupabaseApi.ts`, `subscriptionApi.ts`, and the agency and driver API files). This is the best place for an adapter. Blocker: 84 modules are imported by pages, and the generic helpers (`callRpc`, `readOrdered`) take raw table and RPC names.
3. **`frontend/src/services/localApi.ts`** (246 lines) with **`frontend/src/lib/localDb.ts`** (119 lines, PGlite in-browser Postgres). A local-first mirror for the packing slice with "identical method signatures so pages switch import source". Pages choose the source by import (`AgencyDashboardPage`, `CartonsPage`, `LocalSetupPage`, `TrucksPage`). This is a precedent for swapping implementations, but per page, not at runtime.
4. **`frontend/src/lib/syncClient.ts`** (45 lines). Hot-table sync client, dormant until `VITE_SYNC_URL` is set. Protocol comment points at `D:/Github/localfirst-spike/syncsrv/` (not inspected here). It is a second backend seam with `_version` rows, but it is not a PocketBase adapter and its scope is unknown.
5. **`frontend/src/stores/authStore.ts`** (420 lines) and `lib/authCapabilities.ts` (296 lines): the auth boundary. Session handling is spread across `authStore`, `AuthCallbackPage`, `ResetPasswordPage`, and `ProfilePage`.
6. **`lib/subscriptionGuard.ts`, `lib/billingState.ts`**: pure logic, no direct backend access found in this pass.

Assessment: an adapter is feasible as a new `frontend/src/services/backend/` layer (interface: `from`, `rpc`, `auth`, `storage`, `channel`, `invoke`) with a Supabase implementation and a PocketBase implementation. The first step is to move `lib/supabase` imports behind that interface in the 42 files. Without that step, the adapter is bypassed.

## 4. Serdroid: hard limits for a payments system

Sources read: `D:\Github\Serdroid\README.md` (full); `docs/BACKEND-OPTIONS.md` (full); `docs/ARCHITECTURE.md` (sections 4, 5, storage and WAL parts); `docs/RUNBOOK.md` (targeted sections: weekly backup, post-reboot, stable URL).

- **Stated fit:** (README, "What you don't get" and "When to Use Serdroid") "Suitable for: Personal / hobby / portfolio / small audiences only. NOT suitable for: Real production traffic, mission-critical applications." README "Not Suitable For" lists "E-commerce with payment processing", "Multi-user SaaS platforms", "Applications with complex authentication needs", and "Mission-critical business systems".
- **Owner's own decision record:** `docs/BACKEND-OPTIONS.md` says "Do not treat it as a drop-in Supabase migration or as a hosting target for TruckOpti", and "TruckOpti's payments, multi-role data, and commercial uptime requirements need managed cloud or a proper VPS".
- **Uptime and keep-alive:** 24/7 uptime is "Conditional": foreground service, Termux:Boot, wake lock. "No production SLA." "Single point of failure." "No monitoring/alerting; no automatic recovery" (README). Doze and battery optimisation can kill background processes; the foreground service is the mitigation.
- **Backups:** `pb_data/` is backed up by a tar script to cloud storage (rclone). Recipes include daily and weekly schedules and retention rules (7 daily, 4 weekly, 12 monthly). Restore is manual. Integrity is checked with `PRAGMA integrity_check`. The README says the app's Backup button exists; scheduled automatic backups are on the roadmap (Phase 2), so they are not yet built. Encryption is a manual gpg step. There is no point-in-time recovery.
- **Cloudflare Tunnel dependence:** quick tunnels (`*.trycloudflare.com`) "change every restart" (RUNBOOK). A named tunnel needs a domain on Cloudflare and a tunnel token. Quick-tunnel URLs "are not guaranteed to stay stable" (README). Every payment webhook from Razorpay and PhonePe would depend on this path.
- **SQLite write concurrency:** no measured figure in the Serdroid docs. The docs claim WAL gives "better concurrency" (ARCHITECTURE, Strategy 3). SQLite allows one writer at a time (general SQLite fact, not from these docs). Payment and invoice writes, and the gap-free invoice counter, would serialise on that single writer. Must be measured in Phase 0.
- **Performance and thermal:** "The phone **will** degrade as a 24/7 server." Thermal throttling "will cause latency spikes and reduce lifespan". The docs recommend bypass charging (device-specific) and keeping the phone out of drawers. Single device; no load balancing; no failover ("Manual backup/restore to secondary phone").
- **Storage, 10 GB:** README: "PocketBase storage limited to ~10GB practical", and "external cloud storage for large files". Internal storage can be cleared by the OS; Termux storage "is not guaranteed persistent across OS updates". Phone failure or battery swelling equals data loss.
- **Public routing:** no custom-domain routing without a domain and a named tunnel. CGNAT is bypassed by cloudflared (egress-only).
- **Deployment and runtime:** no Docker, no Edge Functions runtime, PocketBase JS hooks only, no private repo or CI deploy. Deploys are file swaps plus restart.
- **What the owner must do to run it:** buy a domain (about $10/yr) and set up a named Cloudflare Tunnel; install Termux (F-Droid) and Termux:Boot, and the Serdroid APK; disable battery optimisation; turn on bypass charging if supported; set up an off-device encrypted backup and test restore monthly; monitor manually or with UptimeRobot (external); keep the phone plugged in and cool; accept single-device downtime. The docs' own proof plan (BACKEND-OPTIONS "Next proof on a spare phone") has five steps: public URL from another network, user and record and file and realtime, reboot recovery, and encrypted off-device restore. None of these is recorded as passed in the files read.

Conclusion from Serdroid: a phone is acceptable only as a dev or staging host for PocketBase. It is not an acceptable production host for Razorpay and PhonePe webhooks and money state. Phase 0 is specified on desktop PocketBase for this reason.

## 5. Phased migration outline (go/no-go per phase)

Effort is in agent-days. "Workers" = cheap workers (GLM 4.7 / Haiku-class) doing bounded tasks. "Supervision" = Sonnet/Opus-tier review plus Codex independent review. These are estimates from this study, not measured. Confidence: low.

**Phase 0 - one-slice spike on desktop PocketBase (no phone, no production data).** Workers 5-7 days; supervision 2 days.
- Google sign-in through PocketBase's OAuth2 provider, with a session that survives refresh.
- One agency-scoped collection with API rules (a user from agency A cannot list, read, or write agency B's rows). Automated authorization matrix.
- Gap-free invoice number issued inside a transaction in a hook. Concurrency test: at least 200 parallel issues, expect contiguous numbers, no duplicates, rollback leaves no gap. Record SQLite write throughput.
- Signed webhook: Razorpay test vector, raw-body HMAC, constant-time compare, duplicate event-id idempotent, bad signature 400.
- **Gate (go):** all four pass with evidence in files. **Gate (no-go or change):** if the JSVM cannot read the raw body, or the number-generation test fails, the webhook moves to a Node sidecar and the invoice counter is rethought. Also no-go if Google sign-in needs a manual step that cannot be automated.

**Phase 1 - read-only agency slice behind the adapter.** Workers 12-15 days; supervision 4 days.
- Build `frontend/src/services/backend/` interface; Supabase implementation unchanged; move the 42 `lib/supabase` importers to the interface for this slice only.
- Port agency dashboard, jobs, fleet reads (#9-#13) and `agency_*` tables used by them.
- **Gate:** same pages pass the existing frontend tests against both backends; desktop and mobile visual review; empty, loading, error, success, keyboard, and contrast checks per CLAUDE.md quality gates.

**Phase 2 - payments on staging (money path).** Workers 10-15 days; supervision 5 days.
- Port create-order, verify, webhook (#15, #21, #23) with the SQL state machine rebuilt in hooks, plus PhonePe (#19, #20) and the dead `verify-payment` removed.
- Reconciliation job comparing Razorpay settlements with `payment_history`; refund exception path.
- **Gate:** Razorpay test mode end to end (order, payment, webhook, refund); a two-week reconciliation run with zero unexplained differences on test data; owner sign-off on the money rules (Opus advisor review, Codex review). No live money until this gate passes.

**Phase 3 - admin, files, invoices.** Workers 15-20 days; supervision 5 days.
- Admin portal (#2-#8), driver-KYC files (#16), `trip-photos` and `avatars` buckets, invoice PDF and SES sidecar (#1) with a job table and retry.
- **Gate:** backup and restore drill from an off-host copy with row-count and checksum parity; a PII-access review of the files store; the invoice email question from section 1 answered by the owner.

**Phase 4 - realtime and data migration.** Workers 8-10 days; supervision 3 days.
- Replace six `postgres_changes` channels with PocketBase realtime subscriptions and rules; migrate data from a Supabase export with row-count and checksum parity per table.
- **Gate:** rehearsal migration on a copy, with counts and checksums matching for all 43 tables; realtime latency measured under expected load.

**Phase 5 - hosting decision and cutover.** Supervision 3 days; owner decision required.
- Hosting: the docs point to a managed host or a VPS for payments. A phone is at most dev or staging.
- **Gate:** deployment smoke test, rollback instructions, durable session handoff (CLAUDE.md release gate), and a tested rollback to Supabase.

Totals (rough): workers about 50-70 agent-days; supervision about 20-25 days; plus owner decisions. Excludes the SQL-to-hook rewrite inside each phase beyond what is listed, which is the largest unknown.

## 6. Blunt uncertainty

- The biggest cost is not the adapter. It is re-implementing the logic inside 255 RLS policies, about 266 SQL functions, 239 `security definer` uses, about 1,571 jsonb mentions, and 134 `for update` locks (grep counts from migrations, approximate). PocketBase API rules cannot express most of this. Those rules move into JS hooks, and hooks run in a runtime that is not Postgres.
- Whether PocketBase's JS runtime can do raw-body HMAC, `crypto.subtle` or `$security` HMAC, outbound HTTPS signing for SES SigV4 and Razorpay, and PDF generation: **UNVERIFIED**. PDF generation (pdf-lib) will not run in the JSVM and needs a sidecar.
- Counts come from grep, not from running the app. Dynamic table or RPC names in other files could add to them.
- Edge functions were sampled, not fully read (only three were read line by line).
- Phone-hosted availability is poor for a payments system, by the owner's own docs. Phase 0 should not be read as a case for a phone production host.
- Supabase is still the production backend today. Nothing here changes it.

## 7. Done vs pending

| Item | Status |
|---|---|
| 23 Edge functions listed, rated, secrets named | Done (sampled for 20 of 23) |
| Frontend surface counted and mapped to owners | Done (grep-based) |
| Seams identified with paths | Done |
| Serdroid limits from README and docs | Done (targeted reads) |
| PocketBase JS capabilities | Pending (Phase 0 proof) |
| Live-app test of any function | Not done (read-only) |
| Owner confirmation: automatic invoice email, phone-host decision | Pending owner |
