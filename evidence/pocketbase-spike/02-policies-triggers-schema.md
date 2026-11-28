# 02 - Policies, triggers, constraints, jobs, storage, auth: Postgres surface for a PocketBase port

Status: read-only study, 2026-11-28. Source of truth: `supabase/migrations/*.sql` (80 files, about 27,000 lines), applied in filename order, latest definition wins. `supabase/schema.sql` was not used.

## Method and confidence

- Counts for tables, live policies, live triggers, live functions and live partial unique indexes come from a scripted replay (`/tmp/pbstudy/replay.py`, outside the repo). The replay strips `--` and `/* */` comments, then applies CREATE/DROP/ALTER statements in filename order. It is a regex parser, not a Postgres parser. Treat totals as approximate (about +/- 2 percent) until checked against a real database.
- Column counts are from the same parser. They are approximate and must be checked against a live `information_schema` dump.
- Raw `grep` counts (for example 255 CREATE POLICY) include comments, re-declared objects and dynamic SQL, so they are not live counts.
- Four files contain dynamic SQL (`EXECUTE` / `format`): `20260418003000_harden_role_claims_and_add_login_ids.sql`, `20261026000000_agency_subscriptions.sql`, `20261036000000_least_privilege_hardening.sql`, `20261043000000_unregistered_seller_mode.sql`. The replay reads literal text only, so any policy created dynamically there is not verified.
- Read in full: the `agency_caller_agencies`, `is_admin_user`, `guard_user_role_mutations` definitions, and the bodies of the sweep migration headers. Skimmed: trigger bodies (purposes below are taken from names and migration headers), the frontend auth files (`authStore.ts` via grep plus the `resolveAppAccess` section; `lib/authCapabilities.ts` and `lib/googleAuth.ts` via grep only).
- Not verified: no database was started, no migration was executed, no policy was tested against a role.

## 1. Tables

Live tables after replay: **80**. RLS is enabled on all 80 (replay of `ENABLE ROW LEVEL SECURITY`). Column counts in parentheses.

**Identity, tenancy, drivers, KYC (11)**
users (11), transport_agencies (24), drivers (28), driver_locations (7), driver_kyc_documents (15), contact_inquiries (9), agency_memberships (13), agency_invitations (15), agency_driver_invitations (16), agency_driver_employment (11), shipment_agency_consents (7).

Relations: `users.id` is the auth user id; `transport_agencies.user_id` is the owner; `agency_memberships(user_id, agency_id, scope, status)` holds staff scopes; `drivers.user_id` links a driver login.

**Shipments, jobs, fleet, core logistics (18)**
shipments (20), job_offers (11), agency_jobs (14), trucks (12), agency_trucks (21), fleet_assignment_reservations (15), customers (13), routes (13), cartons (10), packing_jobs (14), packing_items (17), packing_results (12), sale_orders (20), sale_order_items (16), notifications (12), analytics_events (8), expiry_sweep_runs (7), invoices (16, legacy table from production setup).

Relations: `job_offers.shipment_id -> shipments`, `job_offers.driver_id -> drivers`, `agency_jobs.shipment_id / agency_id`, `fleet_assignment_reservations` links truck, driver and job.

**Agency orders, consignments, tracking, load plans, clients, ERP (19)**
agency_orders (9), agency_order_batches (8), agency_order_lines (20), agency_consignments (10), agency_consignment_events (11), agency_gr_sequences (3), agency_tracking_pings (9), agency_incidents (12), agency_load_plans (13), agency_load_plan_lines (6), agency_load_plan_loads (6), agency_load_plan_unmet (5), agency_client_agreements (11), agency_client_contacts (12), agency_client_sites (14), agency_tariff_versions (19), agency_rate_cards (15), agency_erp_connections (13), agency_erp_events (9).

**Agency money: invoices, expenses, payroll, payouts (15)**
agency_invoices (25), agency_invoice_lines (7), agency_invoice_payments (10), agency_invoice_sequences (3), agency_expenses (10), agency_fuel_fills (9), agency_maintenance_items (11), agency_maintenance_services (10), agency_payroll_periods (11), agency_payroll_lines (15), agency_payroll_line_jobs (9), agency_payroll_adjustments (9), agency_driver_rates (7), driver_payouts (10), payment_history (14).

**Platform subscriptions and billing (17)**
subscriptions (16), subscription_plans (19), addon_purchases (10), usage_tracking (11), subscription_invoices (21), subscription_invoice_counters (3), subscription_credit_notes (11), subscription_coupons (7), subscription_coupon_redemptions (7), subscription_refund_exceptions (9), subscription_reminders (5), subscription_sweep_runs (11), subscription_trial_claims (7), subscription_backfill_conflicts (8), platform_billing_settings (9), razorpay_webhook_events (10), razorpay_webhook_attempts (4).

Two tables were dropped and re-created in later migrations (`subscription_sweeps`, `sweep_resilience_and_invoice_rule`). Those are the only DROP TABLE statements.

### Postgres-only features in use

| Feature | Evidence (raw grep, incl. comments) | SQLite / PocketBase equivalent |
|---|---|---|
| `jsonb` | about 1,571 mentions; `jsonb_build_object`, `->>`, `jsonb_array_elements` in RPC bodies | PocketBase `json` field (stored as TEXT in SQLite). No jsonb operators in filter syntax. Logic moves to hooks. |
| `uuid` with `gen_random_uuid()` and `uuid-ossp` / `pgcrypto` extensions | about 958 uuid mentions; 97 gen/uuid calls | PocketBase generates 15-char ids. Foreign keys become relation fields. External uuids need a text field. |
| `timestamptz` | about 349 mentions | PocketBase `date` field. Timezone semantics need checking. |
| Arrays `text[]` | about 176 mentions; `agency_caller_agencies(p_scopes text[])`, `ARRAY[...]` in policies, `text[]` for MIME types | No native array. Use JSON field or a child collection (relation). Array containment in rules is not expressible. |
| Enums (`CREATE TYPE`) | 0 `CREATE TYPE` statements | Not needed. Status values are TEXT plus CHECK, so they map to PocketBase `select` fields. |
| Generated columns | 0 `GENERATED ALWAYS` | Not needed. |
| Money as `BIGINT` paise (`*_paise`) | about 410 mentions (`total_paise`, `cgst_paise`, etc.) | Maps to INTEGER, which is fine (64-bit). |
| `numeric` (rates, quantities, percentages) | about 184 mentions | SQLite has no exact decimal. Mapped to REAL, this is lossy. Keep as integers in paise or as text decimals. |
| Partial unique indexes | 25 live (section 4) | SQLite supports partial indexes. PocketBase index creation must be done through a migration. Verify in the spike. |
| Row locks `FOR UPDATE`, advisory locks (`pg_advisory*`, `hashtextextended`) | about 134 and about 62 mentions | SQLite is single-writer. Serialization comes from transactions, not row locks. Advisory lock keys have no equivalent. |
| `SECURITY DEFINER` functions and RPCs | about 239 mentions; 179 live functions incl. trigger functions | No stored procedures in PocketBase. Each RPC becomes a JS or Go hook. |
| Column-level GRANT / REVOKE | about 201 GRANT/REVOKE statements touch functions; column lists on `job_offers`, `agency_invitations`, `agency_driver_invitations` | No column ACL in PocketBase. See section 2. |
| `supabase_realtime` publication | 14 `ALTER PUBLICATION ... ADD TABLE` | PocketBase realtime is per collection, with rule checks. Filters differ. |
| Views (`production_setup_status`) | owner-rights view, `security_invoker = false` | PocketBase view collections exist, but owner-rights semantics do not carry over. |

Postgres-only features with no direct SQLite equivalent: `SECURITY DEFINER`, advisory locks, row locks, column-level ACL, pgcrypto/uuid-ossp functions, `pg_cron`, `TRUNCATE` triggers, and `NOT VALID` constraints (13 mentions, for example `subscriptions_period_order_check`).

## 2. RLS policies

- `ENABLE ROW LEVEL SECURITY`: 80 tables (all).
- Raw grep: 255 `CREATE POLICY` and 206 `DROP POLICY` occurrences (including comments and re-declarations).
- Live after replay: **136 policies**, of which 16 are on `storage.objects` and 120 on public tables, spread across 71 tables including `storage.objects`.

Access-pattern classes below. Verdict key: **Rule** = expressible as a PocketBase collection API rule; **Hook** = needs an `onRecord*Request` or model hook; **Partial** = simple case is a rule, complex case is a hook.

### 2.1 Owner-only (row owner = `auth.uid()`)

Examples: `customers_select_own` (`USING (auth.uid() = created_by)`), `Drivers: own record` (`auth.uid() = user_id OR is_admin_user()`), `Users can view own profile`, `subscriptions` / `payment_history` / `usage_tracking` own reads.

- Verdict: **Rule**. Example 1: customers `listRule`/`viewRule`: `created_by = @request.auth.id`. Example 2: drivers `updateRule`: `user_id = @request.auth.id || @request.auth.role = "admin"`.
- Caveat: `users` rows must not let users change their own `role` (see 2.4 and section 3).

### 2.2 Agency-scoped through helper functions (`agency_caller_agencies(text[])`)

`agency_caller_agencies(p_scopes text[])` returns the set of agency ids the caller owns (`transport_agencies.user_id = auth.uid()`) plus agencies where the caller has an active membership whose scope is in the array and the agency status is `approved`. Used by about 42 policy/function references, with the scope list `['dispatcher','fleet_manager','finance','viewer']`. `agency_is_operational(uuid)` (134 references) adds subscription/status gating in writes.

Examples:
- `agency_orders_select`: `USING (agency_id IN (SELECT public.agency_caller_agencies(ARRAY['dispatcher','fleet_manager','finance','viewer']::text[])))`.
- `agency_job_owner_read` on `agency_jobs`: same pattern.

- Verdict: **Partial / Hook**. A PocketBase rule can express "owner or member with scope" only if ownership and membership are reachable by a single relation path (for example `agency.owner_user = @request.auth.id`, or `@collection.agency_memberships` joins). The UNION of owner and member, the status check, and the `scope = ANY(array)` need either a denormalised `agency_members_access` collection maintained by hooks, or a JS hook that computes the agency set once per request. Correlation semantics of `@collection` joins must be proven in the spike before any rule is trusted.

### 2.3 Role and scope-based staff access

Staff scopes live in `agency_memberships.scope` (`dispatcher`, `fleet_manager`, `finance`, `viewer`) and are enforced in about 15 policies (`agency_trucks_*`, `agency_driver_employment_*`, `fleet_reservations_select`, `agency_client_*`). `resolve_caller_agency_for_scopes(text[])` (64 references) resolves "the one acting agency" for command RPCs, so the agency is not passed by the client.

- Example 1: `fleet_reservations_select`: `agency_id IN (scoped set) OR is_admin_user()`.
- Example 2: `agency_trucks_update` (policy from `20261012000000_staff_scope_enforcement.sql`; body not re-read in full): scoped set on write.
- Verdict: **Hook**. Command RPCs (`resolve_caller_agency_for_scopes`) must become hooks that take no agency id from the client. Read rules can be partial.

### 2.4 Admin-only

`is_admin_user(p_user_id uuid DEFAULT auth.uid())` returns `users.role = 'admin'` (85 references). Example: `expiry_sweep_runs_admin_select`: `USING (public.is_admin_user())`.

- Verdict: **Rule**, if the PocketBase auth collection has a `role` field that only admins can change. Example: `listRule`/`viewRule` for `expiry_sweep_runs`: `@request.auth.role = "admin"`. Role mutation guarding (`guard_user_role_mutations`, section 3) must be a hook or an `updateRule` that rejects `@request.body.role:isset`.

### 2.5 Public read

Examples: `Anyone can read plans` on `subscription_plans` (`USING (true)`), `Anyone can read trucks` and `Anyone can read cartons`, `public can submit inquiry` (insert on `contact_inquiries`).

- Verdict: **Rule**. Example 1: `subscription_plans.listRule = ""` (public). Example 2: `contact_inquiries.createRule = ""` plus `listRule = null` (no public read).
- Caveat: `trucks` is public-read in full. Check whether any column there is sensitive before porting unchanged.

### 2.6 Column-level restrictions

Examples: `GRANT SELECT (id, shipment_id, driver_id, ...) ON public.job_offers TO authenticated`, which excludes the OTP columns (migration `20260730110000_enforce_job_offer_otp_verification.sql`). Same pattern for `agency_invitations` and `agency_driver_invitations`. `REVOKE UPDATE, DELETE ON public.driver_kyc_documents FROM anon, authenticated`.

- Verdict: **Hook**. PocketBase has no column ACL in rules. Options: (a) a view collection or a second collection with the non-secret columns, (b) an `onRecordViewRequest` / `onRecordEnrich` hook that strips fields, (c) split secret fields into a private collection. This is a security-critical item (OTP leakage) and must be tested.

### 2.7 Multi-hop joins

Example: `Driver locations: shipment stakeholders read` on `driver_locations`: an `EXISTS` over `job_offers`, `shipments`, `customers`, `agency_jobs`, `transport_agencies`.

- Verdict: **Hook**, or a denormalised `stakeholder_user_ids` field kept by hooks. One rule hop is about the limit of what the rule language should be trusted with.

### 2.8 Storage policies (`storage.objects`, 16 live)

Patterns: owner folder (`(storage.foldername(name))[1] = auth.uid()::text`, 13 references), admin manage (`is_admin_user`), and "trip photo stakeholders". Example: `Users can upload own avatar` (owner folder). Verdict: **Partial**. See section 6.

## 3. Triggers

Live triggers after replay: **100**. Breakdown (by name and header, bodies skimmed):
- 37 append-only, immutable, no-truncate or no-delete guards.
- 29 `updated_at`, `version` and timestamp stamps.
- 33 business guards, propagation, reservation release, overlap guards, PAN, role, document numbering, status sync, OTP checks, driver assignment.
- 1 other.

Portability rule of thumb: stamps and simple guards map to `onRecordBeforeUpdateRequest` / model-level hooks. Cross-table propagation maps to model-level hooks inside a transaction. TRUNCATE guards have no PocketBase equivalent. Model-level hooks (`onRecordCreate`, `onRecordUpdate`, `onRecordDelete`) are needed so that any Go/JS save path fires the same logic. Request-level hooks (`...Request`) only fire on the HTTP API and would miss service writes.

| # | Table | Trigger | Timing / event | Purpose (from name / header) | Portability |
|---|---|---|---|---|---|
| 1 | agency_client_agreements | agency_client_agreements_updated_at | BEFORE UPDATE | stamp updated_at | Easy: hook |
| 2 | agency_client_contacts | agency_client_contacts_updated_at | BEFORE UPDATE | stamp | Easy |
| 3 | agency_client_sites | agency_client_sites_updated_at | BEFORE UPDATE | stamp | Easy |
| 4 | agency_consignment_events | agency_consignment_events_append_only | BEFORE UPDATE OR DELETE | append-only | Hook, plus delete/update rules null |
| 5 | agency_consignments | agency_consignments_freeze_identity | BEFORE UPDATE | identity fields frozen | Hook |
| 6 | agency_driver_employment | agency_employment_updated_at | BEFORE UPDATE | stamp | Easy |
| 7 | agency_driver_employment | trg_agency_employment_version | BEFORE UPDATE | optimistic version | Hook |
| 8 | agency_driver_invitations | agency_driver_invitations_updated_at | BEFORE UPDATE | stamp | Easy |
| 9 | agency_expenses | agency_expenses_append_only | BEFORE UPDATE OR DELETE | append-only | Hook |
| 10 | agency_expenses | agency_expenses_no_truncate | BEFORE TRUNCATE | no truncate | No equivalent |
| 11 | agency_fuel_fills | agency_fuel_fills_append_only | BEFORE UPDATE OR DELETE | append-only | Hook |
| 12 | agency_fuel_fills | agency_fuel_fills_no_truncate | BEFORE TRUNCATE | no truncate | No equivalent |
| 13 | agency_incidents | agency_incidents_guard | BEFORE UPDATE OR DELETE | guard | Hook |
| 14 | agency_invitations | agency_invitations_updated_at | BEFORE UPDATE | stamp | Easy |
| 15 | agency_invoice_lines | agency_invoice_lines_append_only | BEFORE UPDATE OR DELETE | append-only | Hook |
| 16 | agency_invoice_payments | agency_invoice_payments_append_only | BEFORE UPDATE OR DELETE | append-only | Hook |
| 17 | agency_invoices | agency_invoices_guard_frozen | BEFORE UPDATE OR DELETE | frozen after issue | Hook |
| 18 | agency_jobs | agency_jobs_updated_at | BEFORE UPDATE | stamp | Easy |
| 19 | agency_jobs | trg_agency_jobs_driver_assignment | BEFORE INSERT OR UPDATE OF driver_id | driver assignment rule | Hook |
| 20 | agency_jobs | trg_agency_jobs_set_completed_at | BEFORE INSERT OR UPDATE | set completed_at | Hook |
| 21 | agency_jobs | trg_fleet_job_reservation_release | AFTER UPDATE OF status | release reservation on job status | Hook, transactional |
| 22 | agency_load_plan_lines | agency_load_plan_lines_guard | BEFORE I/U/D | guard | Hook |
| 23 | agency_load_plan_loads | agency_load_plan_loads_guard | BEFORE I/U/D | guard | Hook |
| 24 | agency_load_plan_unmet | agency_load_plan_unmet_guard | BEFORE I/U/D | guard | Hook |
| 25 | agency_load_plans | agency_load_plans_guard | BEFORE I/U/D | guard | Hook |
| 26 | agency_load_plans | agency_load_plans_order_status_sync | AFTER UPDATE OF status | sync order status | Hook, transactional |
| 27 | agency_maintenance_items | agency_maintenance_items_command_only | BEFORE UPDATE OR DELETE | only commands may write | Hook |
| 28 | agency_maintenance_items | agency_maintenance_items_no_truncate | BEFORE TRUNCATE | no truncate | No equivalent |
| 29 | agency_maintenance_services | agency_maintenance_services_append_only | BEFORE UPDATE OR DELETE | append-only | Hook |
| 30 | agency_maintenance_services | agency_maintenance_services_no_truncate | BEFORE TRUNCATE | no truncate | No equivalent |
| 31 | agency_memberships | agency_memberships_updated_at | BEFORE UPDATE | stamp | Easy |
| 32 | agency_payroll_adjustments | trg_agency_payroll_guard_adjustments | BEFORE I/U/D | payroll guard | Hook |
| 33 | agency_payroll_line_jobs | trg_agency_payroll_guard_line_jobs | BEFORE I/U/D | payroll guard | Hook |
| 34 | agency_payroll_lines | trg_agency_payroll_guard_lines | BEFORE I/U/D | payroll guard | Hook |
| 35 | agency_payroll_periods | trg_agency_payroll_guard_period | BEFORE I/U/D | period lock | Hook |
| 36 | agency_rate_cards | agency_rate_cards_updated_at | BEFORE UPDATE | stamp | Easy |
| 37 | agency_tariff_versions | trg_agency_tariff_versions_immutable | BEFORE UPDATE OR DELETE | versions immutable | Hook |
| 38 | agency_tracking_pings | agency_tracking_pings_immutable | BEFORE UPDATE OR DELETE | immutable | Hook |
| 39 | agency_trucks | agency_trucks_updated_at | BEFORE UPDATE | stamp | Easy |
| 40 | agency_trucks | trg_agency_trucks_driver_assignment | BEFORE I/U OF driver_id | one truck per driver | Hook (partial unique index also) |
| 41 | agency_trucks | trg_agency_trucks_version | BEFORE UPDATE | optimistic version | Hook |
| 42 | cartons | update_cartons_updated_at | BEFORE UPDATE | stamp | Easy |
| 43 | customers | trg_customers_pan_number | BEFORE I/U OF pan_number | PAN format and required | Hook (plus field pattern) |
| 44 | customers | update_customers_updated_at | BEFORE UPDATE | stamp | Easy |
| 45 | driver_kyc_documents | trg_driver_kyc_version_chain | BEFORE INSERT | version chain | Hook |
| 46 | driver_payouts | trg_driver_payouts_agency_insert | BEFORE INSERT | agency insert rule | Hook |
| 47 | drivers | drivers_updated_at | BEFORE UPDATE | stamp | Easy |
| 48 | drivers | trg_drivers_pan_number | BEFORE I/U OF pan_number, status | PAN required before approval | Hook |
| 49 | fleet_assignment_reservations | trg_fleet_reservations_overlap_guard | BEFORE INSERT OR UPDATE | no overlapping reservations | Hook, transactional |
| 50 | fleet_assignment_reservations | trg_fleet_reservations_updated_at | BEFORE UPDATE | stamp | Easy |
| 51 | fleet_assignment_reservations | trg_fleet_reservations_version | BEFORE UPDATE | version | Hook |
| 52 | job_offers | job_offers_4digit_otp_biud | BEFORE I/U OF pickup_otp, delivery_otp | OTP is 4 digits | Field validator plus hook |
| 53 | job_offers | trg_fleet_offer_reservation_release | AFTER UPDATE OF status | release reservation on offer status | Hook, transactional |
| 54 | job_offers | trg_job_offers_delivery_propagation | AFTER UPDATE OF status | propagate delivery to shipment/job | Hook, transactional |
| 55 | notifications | set_notification_read_timestamp | BEFORE UPDATE | set read_at | Hook |
| 56 | packing_jobs | update_packing_jobs_updated_at | BEFORE UPDATE | stamp | Easy |
| 57 | payment_history | payment_history_snapshot_guard | BEFORE UPDATE | snapshot immutable | Hook |
| 58 | platform_billing_settings | platform_billing_settings_no_delete | BEFORE DELETE | no delete | Rule plus hook |
| 59 | platform_billing_settings | platform_billing_settings_no_truncate | BEFORE TRUNCATE | no truncate | No equivalent |
| 60 | razorpay_webhook_attempts | razorpay_webhook_attempts_append_only | BEFORE UPDATE OR DELETE | append-only | Hook |
| 61 | razorpay_webhook_attempts | razorpay_webhook_attempts_no_truncate | BEFORE TRUNCATE | no truncate | No equivalent |
| 62 | razorpay_webhook_events | razorpay_webhook_events_append_only | BEFORE UPDATE OR DELETE | append-only | Hook |
| 63 | razorpay_webhook_events | razorpay_webhook_events_no_truncate | BEFORE TRUNCATE | no truncate | No equivalent |
| 64 | routes | update_routes_updated_at | BEFORE UPDATE | stamp | Easy |
| 65 | sale_orders | update_sale_orders_updated_at | BEFORE UPDATE | stamp | Easy |
| 66 | shipments | trg_set_shipment_document_numbers | BEFORE INSERT | LR and invoice numbers | Hook plus counter (section 4) |
| 67 | shipments | update_shipments_updated_at | BEFORE UPDATE | stamp | Easy |
| 68 | subscription_backfill_conflicts | subscription_backfill_conflicts_append_only | BEFORE UPDATE OR DELETE | append-only | Hook |
| 69 | subscription_backfill_conflicts | subscription_backfill_conflicts_no_truncate | BEFORE TRUNCATE | no truncate | No equivalent |
| 70 | subscription_coupon_redemptions | subscription_coupon_redemptions_append_only | BEFORE UPDATE OR DELETE | append-only | Hook |
| 71 | subscription_coupon_redemptions | subscription_coupon_redemptions_no_truncate | BEFORE TRUNCATE | no truncate | No equivalent |
| 72 | subscription_credit_notes | subscription_credit_notes_append_only | BEFORE UPDATE OR DELETE | append-only | Hook |
| 73 | subscription_credit_notes | subscription_credit_notes_guard | BEFORE INSERT | insert guard | Hook |
| 74 | subscription_credit_notes | subscription_credit_notes_no_truncate | BEFORE TRUNCATE | no truncate | No equivalent |
| 75 | subscription_credit_notes | subscription_credit_notes_number_guard | BEFORE INSERT | number issue | Hook plus counter |
| 76 | subscription_invoice_counters | subscription_invoice_counters_guard | BEFORE UPDATE OR DELETE | counter only moves forward | Hook |
| 77 | subscription_invoice_counters | subscription_invoice_counters_no_truncate | BEFORE TRUNCATE | no truncate | No equivalent |
| 78 | subscription_invoices | subscription_invoices_append_only | BEFORE UPDATE OR DELETE | append-only | Hook |
| 79 | subscription_invoices | subscription_invoices_no_truncate | BEFORE TRUNCATE | no truncate | No equivalent |
| 80 | subscription_invoices | subscription_invoices_number_guard | BEFORE INSERT | number issue | Hook plus counter |
| 81 | subscription_refund_exceptions | subscription_refund_exceptions_append_only | BEFORE UPDATE OR DELETE | append-only | Hook |
| 82 | subscription_refund_exceptions | subscription_refund_exceptions_no_truncate | BEFORE TRUNCATE | no truncate | No equivalent |
| 83 | subscription_reminders | subscription_reminders_append_only | BEFORE UPDATE OR DELETE | append-only | Hook |
| 84 | subscription_reminders | subscription_reminders_no_truncate | BEFORE TRUNCATE | no truncate | No equivalent |
| 85 | subscription_sweep_runs | subscription_sweep_runs_append_only | BEFORE UPDATE OR DELETE | append-only | Hook |
| 86 | subscription_sweep_runs | subscription_sweep_runs_no_truncate | BEFORE TRUNCATE | no truncate | No equivalent |
| 87 | subscription_trial_claims | subscription_trial_claims_append_only | BEFORE UPDATE OR DELETE | append-only | Hook |
| 88 | subscription_trial_claims | subscription_trial_claims_no_truncate | BEFORE TRUNCATE | no truncate | No equivalent |
| 89 | subscriptions | after_subscription_insert | AFTER INSERT | post-insert side effect | Hook |
| 90 | subscriptions | subscriptions_guard_update | BEFORE UPDATE | guards writes (status, period) | Hook (body not read) |
| 91 | subscriptions | update_subscriptions_updated_at | BEFORE UPDATE | stamp | Easy |
| 92 | transport_agencies | agencies_updated_at | BEFORE UPDATE | stamp | Easy |
| 93 | transport_agencies | trg_transport_agencies_pan_number | BEFORE I/U OF pan_number, status | PAN format and required | Hook |
| 94 | transport_agencies | trg_transport_agencies_row_guard | BEFORE I/U/D | row guard (ownership/status) | Hook |
| 95 | transport_agencies | trg_transport_agencies_status_writes | BEFORE I/U OF status | status writes only via command | Hook |
| 96 | trucks | update_trucks_updated_at | BEFORE UPDATE | stamp | Easy |
| 97 | usage_tracking | update_usage_tracking_updated_at | BEFORE UPDATE | stamp | Easy |
| 98 | users | trg_guard_user_role_mutations | BEFORE I/U | only admins change role | Hook (mandatory) |
| 99 | users | trg_normalize_user_login_id | BEFORE I/U OF email, login_id | normalise login id | Hook |
| 100 | users | update_users_updated_at | BEFORE UPDATE | stamp | Easy |

Notes:
- Rows 4, 9, 11, 15, 16, 29 and similar are "append-only" guards. In PocketBase the API-level part is `updateRule = null, deleteRule = null`. It does not protect against SQL or service writes, so a model-level hook is still needed.
- `TRUNCATE` guards (about 20 rows) have no PocketBase equivalent. The risk is an operator running a destructive command against the SQLite file. Mitigate with backups and file permissions.
- Triggers that call other RPCs (rows 21, 26, 49, 53, 54) need one transaction. PocketBase JS/Go hooks can use transactions in the app DB, but this must be proven in the spike.

## 4. Constraints that enforce business rules in the database

These disappear silently unless recreated in hooks or field options.

**CHECK constraints.** About 366 raw mentions (re-declared and comment-included). Examples: `subtotal_paise BIGINT NOT NULL CHECK (subtotal_paise >= 0)`, `round_off_paise BETWEEN -99 AND 99`, `users.role IN ('admin','manager','driver','user')`, status enums as `IN (...)`, `subscriptions_period_order_check` (NOT VALID, 13 raw mentions). PocketBase: field options (`required`, `min`, `max`, `select`, `pattern`) cover simple checks. Cross-field checks need a hook.

**Partial unique indexes (25 live, replayed).** Examples that protect business invariants:
- `subscriptions_one_live_per_agency` (status in trial/active/past_due/grace)
- `agency_driver_employment_one_active_per_driver`
- `fleet_reservations_one_active_per_job`
- `agency_invitations_one_pending_per_email`, `agency_driver_invitations_one_pending_per_phone`
- `agency_memberships_one_active_per_user`
- `agency_client_sites_one_active_bill_to`
- `agency_trucks_one_truck_per_driver`
- `driver_payouts_agency_idempotency_key`, `agency_consignment_events_idem` (idempotency)
- `payment_history_order_uidx`, `payment_history_payment_uidx`, `invoices_subscription_id_razorpay_payment_id_key` (payment replay protection)
- `agency_invoices_consignment_live_uidx` (one live invoice per consignment)
- `idx_shipments_invoice_number`, `idx_shipments_lr_number`, `trucks_code_key`, `idx_users_login_id_unique`

Loss if not recreated: duplicate active subscriptions, double payouts, double invoicing, double payment recording.

**Gap-free counters.** `agency_gr_sequences (agency_id, fy, last_seq)`, `agency_invoice_sequences (agency_id, fy, last_seq)`, `subscription_invoice_counters (series, fy, last_no)`, plus the document-number generators in `20261048000000_document_number_generators.sql` and `generate_lr_number`, `generate_invoice_number`, `set_shipment_document_numbers`. These are incremented with `INSERT ... ON CONFLICT ... DO UPDATE` and guarded by BEFORE triggers. In SQLite the single writer serialises them, but only if the increment runs in one transaction inside the hook. Loss: duplicate or skipped invoice numbers, a GST compliance problem.

**Append-only guards.** See section 3 (37 triggers). Loss: edits to issued invoices, payments, webhook events, tracking pings, payroll history.

**Business rule functions used as checks.** PAN regex `^[A-Z]{5}[0-9]{4}[A-Z]$` with PAN required before approval (`normalize_and_validate_pan_number`, triggers 43, 48, 93). Subscription GST rule: `gst_rate_pct = 0` exactly when `supplier_gstin` is NULL (`subscription_invoices`). Trial claims and coupon redemption rules. OTP 4-digit length (trigger 52). Loss: invalid PAN and GST data enter the system.

**Concurrency guards.** `pg_advisory` locks (62 mentions) in the subscription sweep; `FOR UPDATE` (134 mentions). These need a replacement (see section 5).

## 5. Scheduled jobs

Two jobs are scheduled by migration. Both are conditional on `pg_cron` being available, with an external fallback (`scripts/run-expiry-sweeps.mjs`, described as Heroku Scheduler in comments). Which mode runs in production cannot be determined from the repo.

1. **`run_expiry_sweeps(p_as_of timestamptz)`**, service-only, idempotent (`20261016000000_expiry_sweeps.sql`). `pg_cron` schedule `*/5 * * * *` (job `truckopti-expiry-sweeps`). Does: (a) expires pending `agency_invitations` past `expires_at`; (b) expires pending `agency_driver_invitations`; (c) expires pending job offers holding an active reservation (the offer trigger releases the reservation and the job projection); (d) logs to `expiry_sweep_runs`. Reserve-fleet paths also call it as a safety net.
   - PocketBase replacement: `cronAdd("expiry-sweeps", "*/5 * * * *", fn)` in a JS hook calling the same logic. The idempotency and run log carry over. The job has to run in the PocketBase process, so a single instance is required; otherwise use the external fallback.

2. **`run_subscription_sweeps()`**, hourly (`0 * * * *`, job `truckopti-subscription-sweeps`), defined and reworked in `20261031000000_subscription_sweeps.sql` and `20261046000000_sweep_resilience_and_invoice_rule.sql`. Behaviour: moves agency subscriptions through trial/active/past_due/grace/expired, sends reminders (`subscription_reminders`), records runs in `subscription_sweep_runs` (failed count and failures), uses an advisory lock, a 5,000-row batch, and per-row savepoints so one bad row does not stop the sweep.
   - PocketBase replacement: `cronAdd("subscription-sweeps", "0 * * * *", fn)`. Row-by-row `try/catch` replaces the savepoints. The advisory lock is not needed in a single process, but a second instance would double-run. Rule and reminder logic must be ported and tested with a fixed clock.

## 6. Storage buckets and policies

| Bucket | Created | Public (final) | Size limit | MIME | Policy shape |
|---|---|---|---|---|---|
| driver-docs | 20260306000000 | **false** (set in 20261003000000) | 5 MB | jpeg, png, webp, pdf | owner upload/read/update/delete; admin manage; no public reads |
| trip-photos | 20260418002000 | **false** (set in 20261006120000) | 5 MB | jpeg, png, webp | driver upload/update/delete own; stakeholders view; admin manage |
| billing-documents | 20260517010000 | **false** (set in 20261006120000) | 10 MB | pdf | invoice owner and admin read; service writer uploads |
| avatars | 20261045000000 | **true** (re-asserted in 20261047000000) | 2 MB | jpeg, png, webp, gif | public read; owner upload/update/delete |

- Storage policies: 16 live on `storage.objects`. Patterns use `bucket_id` and `storage.foldername(name)` to match the owner `auth.uid()`.
- Frontend uses `supabase.storage.from('avatars').upload` and `getPublicUrl` (`ProfilePage.tsx`, lines 105-107). Other storage use (4 mentions) was not read.
- PocketBase mapping: file fields on records, with `maxSize` and `mimeTypes` options. Private documents need PocketBase protected files (token-gated URLs). Public avatars map to a public file field. Owner folders are not a concept; the owner is the record. Verify the protected-file behaviour in the spike.

## 7. Auth

**Counts (raw, all migrations):**
- `auth.uid()`: 331 mentions. Used in policies, functions and triggers. Includes dropped and re-declared objects.
- `auth.jwt()`: 55 mentions. Used for `auth.jwt() ->> 'role' = 'admin'` and, in older files, `auth.jwt() -> 'user_metadata' ->> 'role'`.
- `auth.users`: 61 mentions in 25 files, mostly `REFERENCES auth.users(id)` foreign keys and `created_by` columns, plus a backfill that selects from `auth.users` (`20260418000000`).

**JWT role claims.** `user_metadata` is writable by the user. `20261005010000_restore_billing_documents_admin_authority.sql` records this as a security issue. Older policies (`20260416000000_sync_trip_offer_tracking.sql`, several in the `20260305`–`20260309` files) used `user_metadata.role`. The latest role guard (`20260418003000`) uses `is_admin_user()` (a `users` table lookup). I did not verify that every live policy has been moved off `user_metadata`. This needs a targeted check on the live database.

**App roles and scopes:**
- `public.users.role`: TEXT, `CHECK (role IN ('admin','manager','driver','user'))`, default `'user'`. Mutations guarded by `guard_user_role_mutations` (trigger 98): only admins may insert elevated roles or change role.
- Agency owner: `transport_agencies.user_id`.
- Agency staff: `agency_memberships(user_id, agency_id, scope, status)` with scope in `dispatcher`, `fleet_manager`, `finance`, `viewer`.
- Driver: `drivers.user_id`.
- `frontend/src/stores/authStore.ts` (skimmed; 420 lines, read via grep and the role resolver): reads `users.role`, `transport_agencies` (owner), `drivers`, and `agency_memberships.scope`. Roles returned: `admin`, `agency` (owner or staff with scopes), `driver`, `user`. The profile upsert deliberately excludes `role`.

**Supabase Auth features the frontend uses** (from grep of `frontend/src`):
- Password: `signInWithPassword` (`services/supabaseApi.ts:833`, `pages/TestPaymentPage.tsx:91`), `signUp` (`supabaseApi.ts:855`, `TestPaymentPage.tsx:102`).
- OTP: `signInWithOtp` x3 (`supabaseApi.ts:754`, `788`, `807`). Phone OTP over SMS or WhatsApp (`channel: 'sms' | 'whatsapp'`), and email OTP for login and signup. `verifyOtp` x2 (`supabaseApi.ts:924`, `943`).
- OAuth: `signInWithOAuth` (`supabaseApi.ts:974`, Google), `exchangeCodeForSession` (`pages/auth/AuthCallbackPage.tsx:58`).
- Password reset: `resetPasswordForEmail` (`supabaseApi.ts:886`, `pages/auth/ForgotPasswordPage.tsx:27`); `pages/auth/ResetPasswordPage.tsx` exists.
- Session: `getSession` (about 21 uses), `getUser` (19), `onAuthStateChange` (3 call sites), `setSession` (6), `signOut` (9), `updateUser` (7).
- Google identity: `frontend/src/lib/googleAuth.ts` (Google Identity Services script, `decodeIdToken`). Only grep-read; a test file exists. `GoogleSignInButton.tsx` exists.
- Password policy: minimum 8 characters, documented in `supabase/config.toml` (`minimum_password_length = 8`, per the comment in `lib/authCapabilities.ts`).
- Lib files: `lib/authCapabilities.ts` (296 lines, grep only) models provider capabilities and config resolution. `lib/authSurfaceMethods.ts` (21 lines) exposes which methods are available.

**PocketBase fit.** Built in: password auth, email verification and password reset, OAuth2 (Google), and OTP (email). Not built in: SMS or WhatsApp OTP (needs a custom hook and provider), phone-number auth, and the Supabase JWT / session model (PocketBase issues its own tokens). `auth.uid()` in policies becomes `@request.auth.id`. The `users` table becomes a PocketBase auth collection with `role`, and its role must be protected from self-update.

## Summary table

| Area | Count (live, approximate) | PocketBase fit | Port effort |
|---|---|---|---|
| Tables | 80 | Good for plain CRUD; JSON, arrays, exact decimals need work | Medium |
| RLS policies | 136 (71 tables incl. storage) | Owner and public read: rule. Agency scope, admin, column ACL, multi-hop: hook | High |
| Triggers | 100 | 37 append-only, 29 stamps (easy), 33 business (hooks, transactional) | High |
| Partial unique indexes | 25 | Possible via migration; verify | Medium |
| CHECK constraints | about 366 raw | Field options cover simple cases; the rest hooks | Medium |
| Gap-free counters | 3 tables + generators | Hook with one transaction | Medium |
| Scheduled jobs | 2 (pg_cron or external) | `cronAdd` in JS hook | Low-medium |
| Storage buckets | 4 | File fields, protected files | Medium |
| Auth | 331 `auth.uid()`, 55 `auth.jwt()`, 61 `auth.users` refs | Password, OAuth, email OTP built in; SMS OTP not | High |
| SECURITY DEFINER functions / RPCs | 179 live functions (many RPCs) | No stored procedures: all become hooks | High |
| Edge Functions | 23 directories + `_shared` | Not in PocketBase; port as `routerAdd` or separate service | Medium-high |

## Top 10 risks in a port

1. **Authorization regressions.** About 136 policies and dozens of RPCs enforce access. A wrong PocketBase rule silently exposes data. Mitigation: a per-role test matrix generated from policy names before cutover.
2. **Column leakage of OTPs and secrets.** `job_offers` OTP columns and invitation tokens are hidden only by column grants. PocketBase has no column ACL in rules, so a list or view rule can leak them.
3. **Trigger guarantees become code that only runs on the API.** Append-only, immutability and version guards must be model-level hooks. Any direct write (service key, admin SQL, a new Go path) bypasses them.
4. **Gap-free invoice, GR and subscription numbers.** Duplicate or skipped numbers under concurrent writes are a tax-compliance failure. The increment must share one transaction with the insert.
5. **Partial unique indexes silently dropped.** Duplicate active subscriptions, double payouts, double invoices and replayed Razorpay payments become possible.
6. **Money and decimals.** Paise as BIGINT is fine. `numeric` rates and percentages become REAL if mapped carelessly, causing rounding errors in invoices and payroll.
7. **Auth identity migration.** About 61 FK references point to `auth.users` (uuid). User ids, password hashes (if exportable), Google identity links and sessions must be migrated. Frontend uses password, phone OTP, email OTP, OAuth and reset in about 15 files; all of these need rewriting. SMS OTP has no PocketBase built-in.
8. **Realtime semantics.** 14 tables in `supabase_realtime` and about 14 channel subscriptions in the frontend (for example per-driver `job_offers` channels). PocketBase realtime applies rules per subscriber, with different filter behaviour. Missed or extra events in tracking screens.
9. **Scheduled sweeps and concurrency.** The sweeps depend on `pg_cron`, advisory locks and savepoints. In-process PocketBase cron runs once per instance; a second instance, a restart during a run, or the external fallback can double-run or skip. Production mode is not determinable from the repo.
10. **Migration fidelity and replay.** 80 migrations and about 27,000 lines, with many DROP/CREATE cycles and re-declared policies. A port built from a hand-read schema will miss objects. The final state must come from a live `pg_dump`, and the parser counts in this file must be confirmed against it. Also: 23 Edge Functions (Razorpay, PhonePe, invoice delivery, ERP ingest, admin portal) use the service role and must be relocated.

## Open items for the spike

- Dump the live schema (`pg_dump --schema-only`) and reconcile the replay counts (tables, policies, triggers, functions, indexes).
- Test `@collection` join correlation in PocketBase rules for the agency scope pattern (2.2).
- Confirm whether `user_metadata.role` is still referenced by any live policy.
- Confirm production sweep mode (`pg_cron` or external script).
- Verify protected file behaviour for `driver-docs` and `trip-photos`.
- Verify partial unique index creation in PocketBase migrations.
