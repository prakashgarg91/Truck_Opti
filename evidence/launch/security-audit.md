# Launch security review: Supabase PILOT (ref ekyposovbburubgnlfrl)

Scope: read-only audit of the PILOT Supabase project. Only SELECT statements and
get_advisors (security and performance) were run. No DDL, DML, or migration was applied,
and no hosted project was modified. Fix SQL below is proposed text only and has NOT been
run. No personal data rows were read; only schema, policy, grant, and function-definition
metadata was inspected.

Date: 2026-12-02. Repo migration head: 20261130040000.

## Summary

| Severity | Count | Meaning |
|---|---|---|
| P0 launch blocker | 1 | Fix before launch |
| P1 fix this week | 7 | Fix before or in the first week after launch |
| P2 later | 12 | Hygiene, performance, or intentional-but-confirm items |

Migration drift: the 85 repo migration files and the 85 versions in the pilot's
supabase_migrations.schema_migrations match exactly. The pilot schema reflects the repo's
migration set.

## Evidence summary

1. RLS and policies (public schema, pg_class and pg_policies)
   - RLS is enabled on every public table (66 tables).
   - 10 RLS-enabled tables have zero policies, so only the service role can touch them:
     agency_invoice_sequences, agency_rate_cards, razorpay_webhook_attempts,
     razorpay_webhook_events, subscription_backfill_conflicts,
     subscription_coupon_redemptions, subscription_coupons,
     subscription_invoice_counters, subscription_refund_exceptions,
     subscription_trial_claims. This is the intended server-only pattern (advisor
     rls_enabled_no_policy, INFO).
   - Three policies use true: cartons (SELECT, anon and authenticated), trucks (SELECT),
     subscription_plans (SELECT). These are catalogue reads. The trucks and cartons
     column lists contain no personal-data columns.
   - contact_inquiries allows INSERT with WITH CHECK true for anon and authenticated (the
     public contact form). SELECT and UPDATE are admin-only.

2. SECURITY DEFINER functions (public schema, 109 functions with prosecdef = true)
   - Every SECURITY DEFINER function has a pinned search_path (none unpinned). Some are
     pinned to public without pg_temp (P2 hygiene).
   - Anon-executable SECURITY DEFINER (advisor, 4): is_admin_user(uuid),
     is_shipment_driver(uuid), platform_gst_registered(), resolve_login_identifier(text).
     resolve_login_identifier returns users.email for any login_id (see P1-2).
   - Authenticated-executable SECURITY DEFINER: 102 (advisor). Automated check: 9 of them
     do not bind to the caller (auth.uid()), an admin gate, or a caller helper. They take
     arbitrary ids: agency_driver_allocation_eligible, agency_is_operational,
     agency_vehicle_allocation_eligible, driver_is_approved_for_assignment,
     driver_is_assigned_to_agency, driver_other_truck_agency_id,
     shipment_accepts_agency_jobs, platform_gst_registered, resolve_login_identifier.
     Most are RLS helpers and must stay executable (P2).
   - Service-only functions are correctly closed: subscription sweeps, webhook processing,
     erp_event_ingest, run_expiry_sweeps, run_subscription_sweeps,
     release_stale_fleet_reservations, propagate_trip_delivery_status, and the
     subscription_* ledger helpers all show authenticated=false and anon=false.
   - Caller-bound functions verified by body: increment_usage, check_usage_limit,
     get_user_plan, and has_active_subscription raise 42501 unless p_user_id = auth.uid().
     dispatch_job_to_drivers and get_shipment_job_offer_tracking check shipment ownership
     or admin. The admin_* RPCs (admin_webhook_events, admin_webhook_attempts,
     admin_subscription_coupons, admin_agencies_without_subscription) gate on
     is_admin_user().
   - guard_user_role_mutations (trigger on users) blocks non-admins from changing role.

3. Tenant policies using true or auth.role()='authenticated' without ownership scoping:
   none found on tenant tables. The only unscoped reads are the catalogue tables in item 1.

4. Storage (storage.buckets and storage.objects policies)
   - avatars: PUBLIC bucket. Policy "Anyone can view avatars" grants SELECT on all objects,
     so anyone can list and enumerate avatar paths (P2). Upload and update are limited to
     the owner's folder.
   - driver-docs, billing-documents, trip-photos: private. Owner-folder policies apply
     (storage.foldername(name)[1] = auth.uid()). Admin manage-all policies exist.
     Trip-photo reads use is_trip_photo_stakeholder. No gaps found.

5. Auth settings (advisors): auth_leaked_password_protection is WARN, so leaked password
   protection is disabled. OTP expiry and email-confirmation settings are NOT visible
   through SQL or these advisors and are NOT verified.

6. Personal-data columns (information_schema, readers from policies)
   - drivers: phone, PAN, Aadhaar last 4, bank account, IFSC, UPI, date of birth, licence
     number. Readable only by the driver (own row) and admin. The agency_employed_drivers
     RPC returns phone to agency roles.
   - transport_agencies: PAN, bank account, GSTIN, IFSC, phone, email. Owner and admin.
   - customers: PAN, phone, email, address. Creator only.
   - users: email, phone, phone_verified. Owner and admin, plus the anon email oracle in
     P1-2.
   - agency_driver_employment.licence_number and agency_client_contacts phone/email are
     readable by all four agency scopes, including viewer.
   - contact_inquiries: admin-only SELECT.
   - Bank account and Aadhaar last 4 are stored in plaintext columns.

7. Performance advisor: unindexed_foreign_keys 114, auth_rls_initplan 61,
   unused_index 66, multiple_permissive_policies 22, duplicate_index 1 (agency_trucks),
   no_primary_key 1 (platform_billing_settings).

8. Grants (information_schema.role_table_grants)
   - anon holds INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, and TRIGGER on about 30
     public tables, including users, drivers, transport_agencies, customers,
     payment_history, and shipments. RLS blocks anon row access, but TRUNCATE and TRIGGER
     are not gated by RLS.
   - authenticated holds the same TRUNCATE, REFERENCES, and TRIGGER privileges on those
     tables.
   - production_setup_status is an owner-rights view (postgres, no security_invoker).
     SELECT was revoked from anon and authenticated, which matches migration
     20261006140000_revoke_setup_status_view_reads. Residual DML grants remain (P2).

## Findings

### P0 launch blocker

P0-1. A driver can self-approve their own status (write path).
- Evidence: policy "Drivers: own record" (migration 20260418003000) is FOR ALL with
  WITH CHECK (auth.uid() = user_id OR is_admin_user()). It places no column restriction on
  drivers. The triggers on drivers are only updated_at and PAN normalisation on
  pan_number, status. No guard blocks a non-admin from setting status.
  dispatch_job_to_drivers and driver_is_approved_for_assignment gate on status = 'approved'.
- Impact: a signed-in driver can set their own status to approved through the REST API,
  bypassing KYC approval and becoming eligible for dispatch.
- Status: static evidence from policy and trigger definitions. Not exploited, and nothing
  was written to the pilot. Confirm on a local or dev copy before fixing.
- Proposed fix (do NOT run):

```sql
create or replace function public.guard_driver_self_writes()
returns trigger language plpgsql
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is not null and not public.is_admin_user() then
    if new.status is distinct from old.status
       or new.user_id is distinct from old.user_id then
      raise exception 'Only admins can change driver status or ownership'
        using errcode = '42501';
    end if;
  end if;
  return new;
end $$;

create trigger trg_drivers_guard_self_writes
  before update of status, user_id on public.drivers
  for each row execute function public.guard_driver_self_writes();
```

- Repo location: new migration supabase/migrations/20261202100000_guard_driver_status_self_writes.sql.
  Also review other approval-style columns on drivers in the same change.

### P1 fix this week

P1-1. Users can set their own phone_verified, email, and login_id.
- Evidence: policy "Users can update own profile" (UPDATE, auth.uid() = id, no column list).
  The only trigger guard on users is guard_user_role_mutations, which covers role only.
- Proposed fix (do NOT run):

```sql
create or replace function public.guard_user_self_writes()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if auth.uid() is not null and not public.is_admin_user() then
    if new.phone_verified is distinct from old.phone_verified
       or new.email is distinct from old.email
       or new.login_id is distinct from old.login_id then
      raise exception 'Verified contact and login fields change only through the auth flow'
        using errcode = '42501';
    end if;
  end if;
  return new;
end $$;

create trigger trg_users_guard_self_writes
  before update on public.users
  for each row execute function public.guard_user_self_writes();
```

- Repo location: new migration supabase/migrations/20261202100100_guard_user_self_writes.sql.
  Confirm first that the app's email and login-id change flows run as admin, the service
  role, or the auth flow.

P1-2. Anonymous login-identifier to email oracle.
- Evidence: resolve_login_identifier(text) is SECURITY DEFINER and anon-executable. Its body
  returns users.email for any login_id.
- Impact: unauthenticated enumeration of login ids to email addresses (phishing and
  credential-stuffing aid).
- Fix options: (a) if login-by-identifier is required, move the lookup to an Edge Function
  with rate limiting that returns only a generic response; or (b) if it is not needed,
  revoke it.
- Proposed SQL (do NOT run): revoke execute on function public.resolve_login_identifier(text) from anon;
- Repo location: supabase/migrations/20261202100200_restrict_login_identifier_lookup.sql.

P1-3. Over-broad grants: TRUNCATE, REFERENCES, TRIGGER, and anon DML.
- Evidence: see Evidence item 8. RLS does not gate TRUNCATE, and anon holds DML on PII
  tables.
- Proposed fix (do NOT run; verify the app against each change):

```sql
revoke truncate, references, trigger on all tables in schema public from anon, authenticated;
revoke insert, update, delete on public.users, public.drivers, public.transport_agencies,
  public.customers, public.payment_history, public.shipments, public.sale_orders,
  public.sale_order_items, public.routes, public.packing_jobs, public.packing_items,
  public.packing_results, public.notifications, public.driver_locations,
  public.analytics_events, public.usage_tracking, public.invoices from anon;
revoke all on public.production_setup_status from anon, authenticated;
```

- Repo location: supabase/migrations/20261202100300_revoke_excess_table_grants.sql. Keep
  anon INSERT on contact_inquiries and anon SELECT on cartons, trucks, and
  subscription_plans.

P1-4. Leaked password protection is disabled.
- Evidence: advisor auth_leaked_password_protection (WARN).
- Fix: enable it in the dashboard (Authentication, Providers, Email, leaked password
  protection). This is not SQL. Also confirm OTP expiry and email confirmation, which were
  not verifiable here.

P1-5. Bank account, Aadhaar last 4, PAN, and UPI stored in plaintext.
- Evidence: drivers.bank_account, drivers.ifsc_code, drivers.upi_id, drivers.pan_number,
  drivers.aadhaar_last4, and transport_agencies.bank_account are plain text. Readable by
  owner and admin.
- Fix: design column-level encryption (for example pgsodium, or application-side
  encryption with the key held outside the database), plus a backup and access review.
  This is a design decision; no SQL is proposed here.

P1-6. Unindexed foreign keys on hot RLS join paths.
- Evidence: advisor unindexed_foreign_keys (114 total). agency_jobs.shipment_id,
  agency_jobs.driver_id, and agency_jobs.truck_id are used in the job_offers and
  driver_locations policy joins.
- Proposed fix (do NOT run; use CONCURRENTLY on a live database):

```sql
create index concurrently if not exists agency_jobs_shipment_id_idx on public.agency_jobs(shipment_id);
create index concurrently if not exists agency_jobs_driver_id_idx on public.agency_jobs(driver_id);
create index concurrently if not exists agency_jobs_truck_id_idx on public.agency_jobs(truck_id);
```

- Repo location: supabase/migrations/20261202100400_index_agency_jobs_fks.sql. Run it
  outside the migration transaction (CONCURRENTLY cannot run inside one).

P1-7. Verify that platform_billing_settings_update has an admin gate.
- Evidence: it is authenticated-executable and writes the GSTIN, legal name, and address
  used on invoices. The automated check showed it references auth.uid() or is_admin_user,
  but its full body was not read in this pass.
- Action: read the body in the repo migrations (20261044000000_hosted_hardening or
  20261043000000_unregistered_seller_mode) and confirm it is admin-only. Escalate to P0 if
  it is not admin-gated.

### P2 later

- P2-1. Ten RLS-enabled tables with no policies (server-only by design). Confirm
  service-role-only use. No action.
- P2-2. cartons, trucks, subscription_plans public SELECT. Intended catalogue reads.
  Confirm trucks holds no owner data.
- P2-3. contact_inquiries anon INSERT with WITH CHECK true. Add rate limiting, a captcha,
  and length validation.
- P2-4. avatars public bucket. The SELECT policy allows listing and enumeration. Replace
  with per-object reads if listing is not needed.
- P2-5. agency_driver_employment.licence_number and agency_client_contacts phone/email are
  readable by the viewer scope. Restrict to fleet_manager and dispatcher.
- P2-6. Anon-executable SECURITY DEFINER helpers is_admin_user(uuid) and
  is_shipment_driver(uuid). Revoke anon EXECUTE. platform_gst_registered() should stay
  anon-executable only if the public pricing page needs it; otherwise revoke.
- P2-7. Nine authenticated-executable helpers take arbitrary ids (listed in evidence item
  2). Keep them for RLS, but confirm they return no more than needed.
- P2-8. auth_rls_initplan (61 policies). Rewrite auth.uid() as (select auth.uid()) in
  policies.
- P2-9. multiple_permissive_policies (22 tables). Merge overlapping policies.
- P2-10. duplicate_index on agency_trucks, and no_primary_key on the singleton
  platform_billing_settings. Drop the duplicate and add a primary key.
- P2-11. unused_index (66). Do not drop until real traffic data is available.
- P2-12. production_setup_status view: drop it if unused (the repo's migration says no
  consumer exists), or keep the SELECT revoke and drop the residual DML grants (covered in
  P1-3). Also pin search_path to include pg_temp on SECURITY DEFINER functions that set
  only public.

## Not verified in this pass

- Auth settings beyond the leaked-password advisor: OTP expiry, email confirmation, and
  password policy are not reachable with SQL. Check the Auth settings page manually.
- Function bodies for roughly 90 authenticated RPCs were not read line by line. The
  automated checks cover caller binding only.
- Storage object contents and bucket-level file-size and MIME limits were not inspected
  beyond the bucket list.
- No write or negative test was run against the pilot (read-only mandate). P0-1 needs a
  local reproduction.

## Rollback notes for proposed fixes

- Each proposed fix is a separate migration file. Rollback is the inverse SQL for each file
  (drop trigger, re-grant, or drop index).
- Test each change on a local or dev Supabase copy, then staging, before the pilot.
  Re-run get_advisors after each change.

## Main-session confirmation (2026-12-02)
P0-1 was reproduced on STAGING with the throwaway driver account: PATCH /rest/v1/drivers?id=eq.<own id> with {"status":"pending"} returned 200 and changed the row; the status was restored to approved immediately. The same policy exists on the pilot. Fix: supabase/migrations/20261202000000_security_self_write_guards.sql (in progress, see TASKS.md).
