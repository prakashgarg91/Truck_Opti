# 01. SQL functions inventory and PocketBase portability (read-only study)

Date: 2026-11-28. Scope: every `CREATE [OR REPLACE] FUNCTION` in `supabase/migrations/*.sql` (80 files).
Status: study only. No migration, code, or git state was changed.

## Method

- Found 266 `CREATE FUNCTION` / `CREATE OR REPLACE FUNCTION` statements across 55 migration files. They resolve to **179 distinct names**. Every name is `public.`-scoped except `update_updated_at_column`, `is_admin_user`-style names written without a schema, which are treated as `public`.
- "Latest definition" = the last `CREATE` in filename (timestamp) order. Three names were dropped and recreated (`persist_driver_job_offer_progress`, `agency_invoice_issue`, `platform_billing_settings_update`); the recreated version is the one listed. No function is removed for good.
- Schema: most statements use `public.`; the base schema defines `update_updated_at_column` unqualified. All names are treated as `public`.
- Body lines = from the `CREATE` line to the closing dollar-quote line, inclusive. Total: 10,628 lines across 179 bodies (about 10,175 PL/pgSQL, about 450 SQL-language). Detection is by regex, so treat the split as approximate.
- Grants come from the `GRANT EXECUTE ... TO` lines (grantee roles as written). Later `REVOKE` lines are not netted out, so a grant may be narrower in practice.
- **Every body was skimmed, not read line by line.** Per function I used the body's own comments, the tables written (`INSERT`/`UPDATE`/`DELETE`), lock and idempotency markers (`FOR UPDATE`, `pg_advisory_xact_lock`, `ON CONFLICT`, `SKIP LOCKED`, `hmac`, `sha256`), and the name. The purpose column is therefore a reading of the skim, not a verified spec. Reading 10.6k lines in full was out of scope for a spike.

### Class rules (applied in this order)

1. TRIGGER: declared `RETURNS trigger`.
2. SERVICE-ONLY: granted to `service_role` only (or used only by Edge/cron).
3. COMMAND: writes rows and is granted to `authenticated` (called through PostgREST RPC).
4. READ: no writes found, granted to `authenticated` or `anon`.
5. HELPER: predicate or lookup used by policies or other functions, or ungranted and not a trigger.

### Portability rules

- EASY: single-table CRUD, validation, normalisation, or a read with no money or locks.
- MEDIUM: multi-table write in one transaction, idempotency keys, optimistic version checks, row locks.
- HARD: advisory locks, append-only money or ledger guards, gap-free numbering, money maths and rounding, version chains, status machines over money.

PocketBase caveats used in the ratings: hooks run in a JS VM with `$app.runInTransaction`; there is no stored procedure layer, no advisory lock, no `SKIP LOCKED`, no row-level security (the Postgres side relies on 255 policies), and one writer at a time on SQLite.

## Inventory by domain

Lines are body lines. "Rating" is the PocketBase portability rating.

### Admin (read-only billing ops)

| Function | Class | Purpose (skimmed) | Lines | Rating | Reason |
|---|---|---|---|---|---|
| admin_agencies_without_subscription | READ | Admin list of agencies with no subscription row | 34 | EASY | Read join with an admin check |
| admin_subscription_coupons | READ | Admin view of coupons and redemptions | 29 | EASY | Read-only join |
| admin_webhook_attempts | READ | Admin view of Razorpay webhook attempts | 37 | EASY | Read-only, no payload exposure |
| admin_webhook_events | READ | Admin view of Razorpay webhook events | 39 | EASY | Read-only, no payload exposure |

### Agency identity, members, clients, tariffs

| Function | Class | Purpose (skimmed) | Lines | Rating | Reason |
|---|---|---|---|---|---|
| agency_caller_agencies | HELPER | Agencies the caller may act for within given scopes | 18 | MEDIUM | Scope resolution used by 50 policy references; re-express as filter and hook |
| agency_caller_email | HELPER | Caller's email from the JWT for invite matching | 9 | EASY | PocketBase auth record already holds it |
| agency_identity_update | COMMAND | Update agency identity (GSTIN, PAN, name) with version | 109 | MEDIUM | Single row, version check, GSTIN/PAN normalisation |
| agency_is_operational | HELPER | Predicate: agency approved and operational | 14 | EASY | Boolean lookup |
| agency_member_has_scope | HELPER | Predicate: active membership holds a scope | 22 | EASY | Single membership lookup |
| resolve_caller_agency_for_scopes | HELPER | Resolve one caller agency for given scopes, else raise | 44 | MEDIUM | Resolution ladder across memberships and owner state |
| resolve_caller_agency_id | HELPER | Resolve the caller's single agency | 33 | EASY | Count-checked single lookup |
| agency_random_token | HELPER | Random invite token | 8 | EASY | Crypto random in JS hook |
| agency_token_hash | HELPER | SHA-256 of an invite token | 8 | EASY | Hash in JS hook |
| agency_subscription_assert | HELPER | Subscription write guard: per-agency lock, entitlement check | 147 | HARD | Advisory lock held to transaction end across many tables |
| agency_subscription_lock | HELPER | Take the per-agency advisory xact lock | 12 | HARD | Advisory lock has no PocketBase equivalent |
| agency_member_invite | COMMAND | Create a staff invitation under the seat limit | 98 | MEDIUM | Seat count plus token hash in one transaction |
| agency_member_accept | COMMAND | Accept an invitation, create membership, subscription guard | 97 | MEDIUM | Two-row write with locks and seat check |
| agency_member_change_scope | COMMAND | Change a membership's scope with version | 54 | EASY | Single row, version check |
| agency_member_invitation_revoke | COMMAND | Revoke a pending invitation | 52 | EASY | Single row |
| agency_member_revoke | COMMAND | Revoke an active membership | 48 | EASY | Single row |
| agency_client_agreement_create | COMMAND | Create a client agreement | 62 | EASY | Single-table insert with validation |
| agency_client_agreement_update | COMMAND | Update a client agreement with version | 83 | EASY | Single row, version check |
| agency_client_site_create | COMMAND | Create a client site | 90 | EASY | Single-table insert with validation |
| agency_client_site_update | COMMAND | Update a client site with version | 98 | EASY | Single row, version check |
| agency_client_contact_create | COMMAND | Create a client contact | 86 | EASY | Single-table insert with validation |
| agency_client_contact_update | COMMAND | Update a client contact with version | 79 | EASY | Single row, version check |
| agency_tariff_version_publish | COMMAND | Publish a new tariff version, decimal policy | 144 | HARD | Money rounding policy, version chain, advisory lock |
| agency_tariff_rate_at | SERVICE-ONLY | Effective-dated rate lookup over tariff versions | 27 | HARD | Version-chain lookup that feeds money |
| prevent_agency_tariff_mutation | TRIGGER | Blocks edits to tariff versions | 9 | HARD | Immutable version chain of money rates |
| agency_driver_directory | READ | Driver directory for the agency with names | 58 | EASY | Read join, no writes |

### Drivers, fleet, assignments, reservations

| Function | Class | Purpose (skimmed) | Lines | Rating | Reason |
|---|---|---|---|---|---|
| agency_vehicle_create | COMMAND | Create truck under subscription guard, replay-safe | 91 | MEDIUM | ON CONFLICT replay plus subscription counting |
| agency_vehicle_update | COMMAND | Update truck, blocked while in approved load plan | 85 | MEDIUM | Advisory lock shared with load-plan approval |
| agency_vehicle_allocation_eligible | HELPER | Predicate: truck free in a time window | 24 | MEDIUM | Time-window overlap against reservations |
| agency_driver_allocation_eligible | HELPER | Predicate: driver free in a time window | 21 | MEDIUM | Time-window overlap against reservations |
| agency_driver_employment_create | COMMAND | Employ a driver, replay-safe, subscription guard | 70 | MEDIUM | ON CONFLICT replay and seat check |
| agency_driver_employment_update | COMMAND | Update employment with version | 60 | EASY | Single row, version check |
| agency_driver_employment_end | COMMAND | End employment, exactly-once, releases trucks | 92 | MEDIUM | FOR UPDATE, truck side effects, replay answer |
| agency_driver_invitation_create | COMMAND | Create a driver invitation | 79 | EASY | Single-table insert with validation |
| agency_driver_invitation_accept | COMMAND | Accept invitation, create employment | 108 | MEDIUM | Two-table write, locks, subscription guard |
| agency_driver_invitation_revoke | COMMAND | Revoke a driver invitation | 52 | EASY | Single row |
| agency_truck_assign_driver | COMMAND | Assign driver to truck | 63 | MEDIUM | Row lock plus one-truck-per-driver rule |
| agency_truck_unassign_driver | COMMAND | Unassign driver from truck | 42 | EASY | Single row, version check |
| agency_job_assign_driver | COMMAND | Assign driver to agency job | 68 | MEDIUM | Subscription lock then job row lock |
| agency_job_set_status | COMMAND | Move agency job through status machine | 51 | MEDIUM | State machine with row lock |
| agency_driver_payout_request | COMMAND | Driver requests a payout | 127 | MEDIUM | Idempotent replay and state change |
| bump_agency_truck_version | TRIGGER | Bump truck version on update | 11 | MEDIUM | Version counter must be emulated in hook |
| bump_agency_employment_version | TRIGGER | Bump employment version on update | 11 | MEDIUM | Version counter must be emulated in hook |
| bump_fleet_reservation_version | TRIGGER | Bump reservation version on update | 12 | MEDIUM | Version counter must be emulated in hook |
| guard_fleet_reservation_overlap | TRIGGER | Reject overlapping reservations per vehicle and driver | 46 | HARD | Overlap exclusion with ordered locks |
| release_fleet_reservations_on_job_cancel | TRIGGER | Release reservations when job cancels | 16 | MEDIUM | Cross-table side effect |
| release_fleet_reservations_on_offer_transition | TRIGGER | Release reservations on offer state change | 36 | MEDIUM | Cross-table side effect |
| reserve_fleet_assignment | COMMAND | Reserve truck and driver for a job, idempotent | 249 | HARD | Overlap exclusion, FOR UPDATE, idempotency key scoped to agency |
| release_fleet_assignment | COMMAND | Release a reservation exactly once | 80 | MEDIUM | Exactly-once replay with version |
| release_stale_fleet_reservations | SERVICE-ONLY | Expire stale reservations on pending offers | 34 | MEDIUM | Bulk sweep that cascades through triggers |
| enforce_agency_truck_driver_assignment | TRIGGER | One truck row per driver globally | 41 | MEDIUM | Global uniqueness check, can be a unique index plus hook |
| enforce_agency_job_driver_assignment | TRIGGER | Job driver must be employed by the agency | 30 | MEDIUM | Cross-table membership check |
| enforce_agency_driver_payout_insert | TRIGGER | Gate for agency-initiated payouts | 31 | MEDIUM | Cross-table gate, driver withdrawals excluded |
| enforce_transport_agency_status_writes | TRIGGER | Only service-role may change agency status | 24 | MEDIUM | Depends on JWT role; re-derive in hook |
| guard_transport_agency_rows | TRIGGER | Row-level guard on agency rows | 38 | MEDIUM | Multi-rule write guard |
| enforce_driver_kyc_version_chain | TRIGGER | Each KYC insert starts a new review, same driver | 52 | HARD | Version chain of identity documents |
| driver_is_approved_for_assignment | HELPER | Predicate: driver approved for assignment | 14 | EASY | Boolean lookup |
| driver_is_assigned_to_agency | HELPER | Predicate: driver assigned to an agency | 15 | EASY | Boolean lookup |
| driver_other_truck_agency_id | HELPER | Agency holding this driver on another truck | 21 | EASY | Lookup, deterministic ordering |
| driver_trip_agency_job | READ | Agency job of a shipment assigned to this driver | 58 | EASY | Read join |
| is_shipment_driver | HELPER | Predicate: caller is driver of shipment | 10 | EASY | Boolean lookup, used in policies |
| is_trip_photo_stakeholder | HELPER | Predicate: caller is stakeholder for trip photo | 34 | EASY | Boolean lookup |
| is_job_trip_photo_url | HELPER | Predicate: URL is a job trip-photo path | 20 | EASY | String check |
| shipment_accepts_agency_jobs | HELPER | Predicate: shipment still accepts agency jobs | 14 | EASY | Boolean lookup on status |
| authorize_agency_for_shipment | COMMAND | Upsert shipment-agency consent, owner only | 106 | EASY | Single upsert with ownership predicate |
| revoke_agency_for_shipment | COMMAND | Revoke consent, no-op if none active | 53 | EASY | Single row update |
| agency_consignment_qr | READ | Consignment QR payload | 33 | EASY | Read, no writes found (skimmed) |

### Consignments

| Function | Class | Purpose (skimmed) | Lines | Rating | Reason |
|---|---|---|---|---|---|
| agency_consignment_create | COMMAND | Create consignment with GR number sequence | 112 | HARD | Gap-free GR sequence plus advisory lock |
| agency_consignment_event | COMMAND | Append consignment event, replay-safe, versioned | 109 | MEDIUM | Idempotent event append with state rules and lock |
| agency_consignment_events_append_only | TRIGGER | Events cannot be updated or deleted | 12 | HARD | Append-only audit ledger |
| agency_consignments_freeze_identity | TRIGGER | Consignment identity fields frozen after create | 15 | MEDIUM | Field freeze, simple to hook |

### Orders

| Function | Class | Purpose (skimmed) | Lines | Rating | Reason |
|---|---|---|---|---|---|
| agency_order_import | COMMAND | Import order batch, duplicate detection, replay | 261 | HARD | Advisory lock for duplicate detection, batch plus lines |
| agency_order_cancel | COMMAND | Cancel order with lock | 58 | MEDIUM | Single state change with lock and version |

### Load plans

| Function | Class | Purpose (skimmed) | Lines | Rating | Reason |
|---|---|---|---|---|---|
| agency_load_plan_save | COMMAND | Save load plan, lines, loads, unmet, versioned | 355 | HARD | Advisory locks, many child tables, allocation rules |
| agency_load_plan_approve | COMMAND | Approve load plan, allocate trucks | 164 | HARD | Advisory lock pair, allocation clashes, subscription guard |
| agency_load_plan_cancel | COMMAND | Cancel approved or draft plan | 58 | MEDIUM | Lock plus state change, cascades to children |
| agency_load_plan_flatten | SERVICE-ONLY | Flatten plan loads to line rows | 11 | EASY | Pure SQL reshaping |
| agency_load_plan_weight | SERVICE-ONLY | Weight of a load line | 13 | EASY | Pure arithmetic |
| agency_load_plans_guard | TRIGGER | Freeze rules for plan rows, depth-aware cascade | 67 | HARD | Nested FK-action depth rules |
| agency_load_plan_children_guard | TRIGGER | Freeze rules for plan child rows | 42 | HARD | Cascade-aware freeze rules |
| agency_load_plan_order_status_sync | TRIGGER | Sync order status from plan state | 38 | MEDIUM | Cross-table side effect |

### Tracking and incidents

| Function | Class | Purpose (skimmed) | Lines | Rating | Reason |
|---|---|---|---|---|---|
| tracking_caller_driver_ids | HELPER | Driver ids the caller may track | 9 | EASY | Simple lookup, used in policies |
| tracking_ping_record | COMMAND | Record GPS ping, share-locks job, reassignment checks | 139 | HARD | Locking, reassignment race checks, idempotent inserts |
| tracking_pings_immutable | TRIGGER | Pings cannot be updated or deleted | 15 | MEDIUM | Immutable operational log, not money |
| agency_incident_open | COMMAND | Open incident with per-job limit and key replay | 75 | MEDIUM | Advisory lock per job, idempotent key |
| agency_incident_update | COMMAND | Update incident state with version | 64 | MEDIUM | State change with row lock |
| agency_incidents_guard | TRIGGER | Incident field and state guard | 28 | MEDIUM | Multi-rule write guard |
| agency_trip_live | READ | Live trip count, bounded at 100001 rows | 46 | EASY | Bounded read |

### Invoices

| Function | Class | Purpose (skimmed) | Lines | Rating | Reason |
|---|---|---|---|---|---|
| agency_invoice_issue | COMMAND | Issue invoice, lines, per-agency number sequence | 254 | HARD | Gap-free numbering, advisory lock, money |
| agency_invoice_record_payment | COMMAND | Record payment against an invoice | 127 | HARD | Money, FOR UPDATE, payment ledger |
| agency_invoice_cancel | COMMAND | Cancel invoice with version | 59 | MEDIUM | State change with row lock |
| agency_invoice_append_only | TRIGGER | Invoice rows append-only | 9 | HARD | Money ledger guard |
| agency_invoice_guard_frozen | TRIGGER | Frozen invoice cannot change | 24 | HARD | Money ledger guard |
| agency_invoice_check_ledger | TRIGGER | Ledger balance check on invoice and payment | 31 | HARD | Money maths check |

### Expenses and maintenance

| Function | Class | Purpose (skimmed) | Lines | Rating | Reason |
|---|---|---|---|---|---|
| agency_expense_record | COMMAND | Record expense, advisory lock, replay | 90 | MEDIUM | Idempotent write with lock |
| agency_fuel_fill_record | COMMAND | Record fuel fill, odometer check under truck lock | 116 | MEDIUM | Truck row lock and odometer rule |
| agency_maintenance_item_upsert | COMMAND | Upsert maintenance item with lock | 91 | MEDIUM | Upsert with advisory lock |
| agency_maintenance_service_done | COMMAND | Mark service done, writes expense | 103 | MEDIUM | Cross-table write with lock |
| agency_expense_summary | READ | Expense totals by period | 51 | MEDIUM | Money aggregation must match SQL rounding |
| agency_expense_append_only_guard | TRIGGER | Expenses append-only | 20 | HARD | Money ledger guard |
| agency_maintenance_item_guard | TRIGGER | Maintenance item field guard | 21 | MEDIUM | Multi-rule write guard |

### Payroll

| Function | Class | Purpose (skimmed) | Lines | Rating | Reason |
|---|---|---|---|---|---|
| agency_payroll_open_period | COMMAND | Open a payroll period under advisory lock | 88 | MEDIUM | Lock plus overlap check |
| agency_payroll_close_period | COMMAND | Close period, freeze lines and jobs | 246 | HARD | Money, advisory lock, FOR UPDATE on two tables |
| agency_payroll_adjust | COMMAND | Add payroll adjustment | 64 | HARD | Money adjustment with lock |
| agency_driver_rate_set | COMMAND | Set driver pay rate with lock | 67 | MEDIUM | Rate version with advisory lock |
| agency_payroll_my_lines | READ | Caller's own payroll lines | 30 | MEDIUM | Read with per-caller scoping |
| agency_payroll_caller_driver_ids | HELPER | Driver ids the caller may see in payroll | 9 | EASY | Simple lookup, used in policies |
| agency_jobs_set_completed_at | TRIGGER | Stamp completion time, freeze payroll inputs | 45 | MEDIUM | Freeze rule across payroll inputs |
| agency_payroll_guard_period | TRIGGER | Closed period cannot change | 21 | HARD | Money period freeze |
| agency_payroll_guard_lines | TRIGGER | Payroll lines frozen once closed | 18 | HARD | Money freeze |
| agency_payroll_guard_line_jobs | TRIGGER | Line-job links frozen once closed | 18 | HARD | Money freeze |
| agency_payroll_guard_adjustments | TRIGGER | Adjustments frozen once closed | 21 | HARD | Money freeze |

### ERP connector

| Function | Class | Purpose (skimmed) | Lines | Rating | Reason |
|---|---|---|---|---|---|
| agency_erp_connection_create | COMMAND | Create ERP connection, generate secret | 92 | MEDIUM | Secret generation and advisory lock |
| agency_erp_connection_rotate_secret | COMMAND | Rotate ERP secret | 50 | MEDIUM | Secret rotation with lock |
| agency_erp_connection_set_status | COMMAND | Enable or disable ERP connection | 49 | EASY | Single row |
| agency_erp_new_secret | SERVICE-ONLY | Generate random ERP secret | 8 | EASY | Crypto random in JS hook |
| agency_erp_hash | SERVICE-ONLY | Hash ERP secret | 8 | EASY | Hash in JS hook |
| erp_event_ingest | SERVICE-ONLY | Ingest ERP event: credentials, shape, idempotent | 139 | HARD | Advisory lock, credential check, idempotent ingestion |

### Subscriptions, GST, invoices, payments, webhooks

| Function | Class | Purpose (skimmed) | Lines | Rating | Reason |
|---|---|---|---|---|---|
| subscription_entitlement_snapshot | HELPER | Entitlement snapshot: memberships, invitations, IST-month orders | 84 | MEDIUM | Multi-table read that must match the guard |
| agency_subscription_entitlement | READ | Entitlement for the caller's agency | 23 | EASY | Wrapper over the snapshot |
| agency_subscription_state | SERVICE-ONLY | Subscription state for an agency | 14 | EASY | Single lookup |
| agency_subscription_invoices | READ | Subscription invoices for the agency | 71 | MEDIUM | Joins and tax fields |
| agency_subscription_start_trial | COMMAND | Start trial with GSTIN or phone anti-abuse claim | 106 | MEDIUM | Trial claim with normalisation and lock |
| subscription_append_only_guard | TRIGGER | Subscription rows append-only | 10 | HARD | Billing ledger guard |
| subscriptions_guard_update | TRIGGER | Subscription status machine, paid orders frozen | 37 | HARD | Billing status machine |
| subscription_usage_visible | HELPER | Predicate: usage visible to caller | 12 | EASY | Boolean lookup, used in policies |
| subscription_row_for_user | HELPER | Subscription row id for a user | 31 | EASY | Lookup |
| has_active_subscription | HELPER | Predicate: user has active subscription | 20 | EASY | Boolean lookup |
| get_user_plan | READ | Plan name for a user | 24 | EASY | Lookup |
| check_usage_limit | READ | Is the usage limit reached | 48 | EASY | Count comparison |
| increment_usage | COMMAND | Increment usage counter, plan rule | 36 | MEDIUM | Counter write with plan rule |
| create_usage_tracking | TRIGGER | Create usage row on subscription insert | 8 | EASY | Single insert |
| subscription_quote_order | SERVICE-ONLY | Quote an order: plan switch policy, GST | 173 | HARD | Money maths and plan-switch policy |
| subscription_create_order | SERVICE-ONLY | Create payment order, replay, coupon reservation | 85 | HARD | Money plus coupon reservation under advisory lock |
| subscription_activate_payment | SERVICE-ONLY | Activate paid subscription after capture | 300 | HARD | Money, FOR UPDATE on three tables, advisory lock |
| subscription_cancel_pending_order | SERVICE-ONLY | Cancel a pending order, never touches paid | 36 | MEDIUM | Lock plus state change |
| subscription_record_refund | SERVICE-ONLY | Record refund and credit note | 205 | HARD | Money refund and tax note |
| subscription_support_reopen | SERVICE-ONLY | Reopen support-assisted subscription | 37 | MEDIUM | Lock plus state change |
| subscription_webhook_process | SERVICE-ONLY | Process Razorpay webhook: idempotent, HMAC | 275 | HARD | HMAC, idempotency, money, four locks |
| subscription_verify_webhook_signature | SERVICE-ONLY | Constant-time HMAC compare | 31 | EASY | Pure HMAC compare in JS crypto |
| subscription_note_refusal | HELPER | Ledger note for a refused payment | 32 | MEDIUM | Ledger note, must stay append-only |
| subscription_note_refund_exception | HELPER | Refund exception register | 29 | MEDIUM | ON CONFLICT register |
| subscription_next_invoice_number | SERVICE-ONLY | Next FY invoice number, IST year | 40 | HARD | Gap-free numbering, financial-year rule |
| subscription_invoice_counters_guard | TRIGGER | Counter row cannot move backward | 15 | HARD | Gap-free numbering guard |
| subscription_ledger_append_only | TRIGGER | Ledger rows append-only | 10 | HARD | Money ledger guard |
| subscription_ledger_number_guard | TRIGGER | Ledger numbering rule | 27 | HARD | Gap-free numbering guard |
| subscription_credit_note_guard | TRIGGER | Credit note tax within 1 paisa of 18% | 72 | HARD | Money and tax maths |
| subscription_place_of_supply | SERVICE-ONLY | Place of supply, state and GST rule | 72 | EASY | Pure rule table |
| subscription_tax_checked | SERVICE-ONLY | Checked GST amount, bigint | 20 | MEDIUM | Paisa rounding must match SQL |
| subscription_tax_split | SERVICE-ONLY | CGST, SGST, IGST split | 18 | MEDIUM | Paisa split rounding must match SQL |
| payment_history_snapshot_guard | TRIGGER | Payment snapshot frozen | 26 | HARD | Money snapshot guard |
| platform_billing_settings_update | COMMAND | Update platform billing settings, GST rules | 62 | MEDIUM | Settings with validation |
| platform_billing_settings_no_delete | TRIGGER | Billing settings cannot be deleted | 9 | EASY | Single rule |
| platform_gst_registered | READ | Is the platform GST registered | 9 | EASY | Settings lookup |
| run_subscription_sweeps | SERVICE-ONLY | Subscription expiry and reminder sweeps, SKIP LOCKED | 178 | HARD | SKIP LOCKED, advisory lock, money-adjacent |
| run_expiry_sweeps | SERVICE-ONLY | Expire invitations on schedule | 49 | MEDIUM | Bulk update with sweep run record |
### Driver offers, shipments, documents, user roles

| Function | Class | Purpose (skimmed) | Lines | Rating | Reason |
|---|---|---|---|---|---|
| persist_driver_job_offer_progress | COMMAND | Persist offer progress, OTP guesses bounded | 353 | HARD | OTP attempt bounds, row locks, multi-table |
| respond_to_job_offer | COMMAND | Accept or reject offer, atomic | 147 | MEDIUM | Two row locks, state change |
| get_shipment_job_offer_tracking | READ | Offer tracking for a shipment | 62 | MEDIUM | OTP-verified visibility rules |
| dispatch_job_to_drivers | COMMAND | Fan out job offers to drivers | 62 | MEDIUM | Multi-row insert with rules |
| propagate_trip_delivery_status | TRIGGER | Propagate delivery status to agency job and shipment | 24 | MEDIUM | Cross-table side effect |
| job_offers_enforce_4digit_otp | TRIGGER | Enforce 4-digit OTP length | 14 | EASY | Format rule |
| generate_4digit_otp | HELPER | Random 4-digit OTP | 12 | EASY | Crypto random in JS hook |
| ensure_shipment_document_numbers | COMMAND | Assign invoice and LR numbers to shipment | 42 | HARD | Gap-free numbering on shipment writes |
| set_shipment_document_numbers | TRIGGER | Assign document numbers on insert | 14 | HARD | Gap-free numbering |
| generate_invoice_number | SERVICE-ONLY | Next invoice number | 6 | HARD | Gap-free numbering |
| generate_lr_number | SERVICE-ONLY | Next LR number | 6 | MEDIUM | Sequence-based numbering (skimmed) |
| guard_user_role_mutations | TRIGGER | Role changes only by admin | 31 | MEDIUM | Depends on JWT role claim, re-derive in hook |
| is_admin_user | HELPER | Predicate: caller is admin | 9 | EASY | Boolean lookup, used in policies |
| resolve_login_identifier | HELPER | Map login identifier to user | 7 | EASY | Lookup, anon grant |
| normalize_user_login_id | TRIGGER | Normalise login id | 26 | EASY | String normalisation |
| normalize_and_validate_pan_number | TRIGGER | PAN validation and normalisation | 26 | EASY | Format validation |
| update_updated_at_column | TRIGGER | Touch updated_at | 7 | EASY | PocketBase auto-updated field |
| set_updated_at | TRIGGER | Touch updated_at | 7 | EASY | PocketBase auto-updated field |
| set_notification_read_at | TRIGGER | Stamp read time | 9 | EASY | Single field |

## Summary

Counts below were computed from the inventory rows (179 rows, one per distinct name).

| Class | Functions | Body lines | EASY | MEDIUM | HARD |
|---|---|---|---|---|---|
| TRIGGER | 48 | 1,174 | 8 | 18 | 22 |
| COMMAND | 61 | 6,275 | 16 | 32 | 13 |
| SERVICE-ONLY | 24 | 1,785 | 7 | 7 | 10 |
| READ | 16 | 652 | 12 | 4 | 0 |
| HELPER | 30 | 742 | 21 | 7 | 2 |
| **Total** | **179** | **10,628** | **64** | **68** | **47** |

- Total PL/pgSQL body lines: about 10,175 (the SQL-language helpers account for about 450; the split is by regex and approximate).
- Most HARD rows are COMMAND or SERVICE-ONLY money paths using advisory locks, `FOR UPDATE`, or `SKIP LOCKED`. Trigger guards carry most of the append-only and freeze rules.
- Policy references (255 `CREATE POLICY` statements in 42 files): the most used helpers are `agency_caller_agencies` (50 mentions), `is_admin_user` (38), then `agency_is_operational`, `subscription_usage_visible`, `tracking_caller_driver_ids`, `is_shipment_driver`, `has_active_subscription`, `driver_is_approved_for_assignment`, `agency_payroll_caller_driver_ids`.

### The 15 hardest functions (HARD, largest bodies)

1. agency_load_plan_save (355 lines): advisory locks, many child tables, allocation rules.
2. persist_driver_job_offer_progress (353): OTP attempt bounds, row locks, multi-table.
3. subscription_activate_payment (300): money, FOR UPDATE on three tables, advisory lock.
4. subscription_webhook_process (275): HMAC, idempotency, money, four locks.
5. agency_order_import (261): advisory lock for duplicate detection, batch plus lines.
6. agency_invoice_issue (254): gap-free numbering, advisory lock, money.
7. reserve_fleet_assignment (249): overlap exclusion, FOR UPDATE, scoped idempotency.
8. agency_payroll_close_period (246): money, advisory lock, FOR UPDATE on two tables.
9. subscription_record_refund (205): money refund and tax note.
10. run_subscription_sweeps (178): SKIP LOCKED, advisory lock.
11. subscription_quote_order (173): money maths and plan-switch policy.
12. agency_load_plan_approve (164): advisory lock pair, allocation clashes.
13. agency_subscription_assert (147): advisory lock held to transaction end across many tables.
14. agency_tariff_version_publish (144): money rounding policy, version chain, advisory lock.
15. erp_event_ingest (139): advisory lock, credential check, idempotent ingestion.

Ordered by body lines. Ratings for all 15 are HARD. Several of these bodies were only skimmed, so the reasons are the skim's reading.

## Honest note: what the existing proof can and cannot reuse

- The `scripts/*.db.test.mjs` suites (46 files, run by `scripts/run_db_tests.mjs`) do not call Supabase. They boot PGlite (WASM Postgres), replay the `supabase/migrations` chain, and call the SQL directly through `db.query` / `db.exec`, impersonating roles the way PostgREST does per request.
- Reusable for PocketBase: the scenario intent, the expected refusal messages, and the money and state assertions. Those can become PocketBase hook tests.
- Not reusable: the SQL harness itself, role impersonation, the `auth.uid()` and JWT-claim paths, `SECURITY DEFINER` boundaries, advisory-lock and `SKIP LOCKED` concurrency tests, and the 255 RLS policy checks. PocketBase has no stored procedures, no RLS, and one writer at a time, so those tests prove different things there and need to be rewritten, not ported.
- Concurrency tests that prove "two writers do not both pass" on Postgres become single-writer tests on SQLite. They still matter for the Edge/webhook path, which needs a transaction boundary and idempotency key, not locks.
- The ratings above are a skim-level estimate. Before any go or no-go, read the HARD rows in full (at least the 15 listed) and re-check the classes against actual call sites.
