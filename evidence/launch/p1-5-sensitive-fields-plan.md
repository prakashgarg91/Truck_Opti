# P1-5: Sensitive identity and bank fields, inventory and pilot protection plan

Date: 2026-12-02
Repo: D:/Github/Truck_Opti, branch main, HEAD f4ac10fa
Scope: plan only. No code, migrations, or database access were used. Sources are
supabase/migrations (88 files), supabase/functions, and frontend/src. Findings are
from the migration history. Live grants and policies are NOT verified (no database
access); see section 7.
Follows up: evidence/launch/security-audit.md, finding P1-5.

## 1. Inventory of sensitive columns

Masked = masked at the database. "UI only" means the frontend masks the display.

| # | table.column | Origin | Written by (frontend) | Displayed or edited (frontend) | Masked today |
|---|---|---|---|---|---|
| 1 | drivers.bank_account | 20260305000000_phase1_drivers.sql:28 | DriverRegisterPage.tsx:142 | DriverDetailPage.tsx:798 (plaintext to admin); DriverProfilePage.tsx:389 (maskBankAccount, UI only) | No (UI only on driver profile) |
| 2 | drivers.ifsc_code | phase1:29 | DriverRegisterPage.tsx:143 | DriverDetailPage.tsx:799 (plaintext) | No |
| 3 | drivers.upi_id | phase1:30 | DriverRegisterPage.tsx:144 | DriverDetailPage.tsx:800 (plaintext); DriverProfilePage.tsx:328, 388 (maskUpi, UI only) | No (UI only on driver profile) |
| 4 | drivers.pan_number | added by 20260418004000_enforce_pan_contracts.sql:4-7 | DriverRegisterPage.tsx:137 | DriverDetailPage.tsx:742 (plaintext); AdminDriversPage.tsx:336 (plaintext in list); CSV export excludes PAN (AdminDriversPage.tsx:201) | No. Format validated by trigger only |
| 5 | drivers.aadhaar_last4 | phase1:15 | DriverRegisterPage.tsx:136 (placeholder "XXXX") | DriverDetailPage.tsx:741 shows "****" + last4 | Last 4 stored in plaintext. Display is masked (UI only) |
| 6 | drivers.license_number | phase1:20 | DriverRegisterPage.tsx:141 | DriverDetailPage.tsx:757 (plaintext); AdminDriversPage.tsx:209 (in CSV export) | No |
| 7 | transport_agencies.bank_account | phase1:68 | AgencyRegisterPage.tsx:132 via agencyPortalApi.ts:1090 insert | No agency-side display found; admin edge returns full row (see section 3) | No |
| 8 | transport_agencies.ifsc_code | phase1:69 | AgencyRegisterPage.tsx:133 | Same as 7 | No |
| 9 | transport_agencies.pan_number | phase1:59 (trigger from 20260418004000) | AgencyRegisterPage.tsx:122; CompanyProfilePage.tsx:169 (also into auth metadata, see item 10) | CompanyProfilePage.tsx:396 (plaintext to owner); AdminAgenciesPage.tsx:347-350 (plaintext to admin) | No |
| 10 | auth.users.raw_user_meta_data.company.pan (copy, not a table column) | written by supabase.auth.updateUser | CompanyProfilePage.tsx:164-170; ProfilePage.tsx:174-180 | Read back by authStore.ts:53-54 type | No. Second plaintext copy |
| 11 | customers.pan_number | 20260418004000_enforce_pan_contracts.sql:4 (ALTER) | CustomersPage.tsx:180 via customersSupabaseApi update | CustomersPage.tsx:313 (list, plaintext), :434 (form) | No |
| 12 | agency_driver_employment.licence_number | 20261130030000 and earlier employment migrations | not traced in this pass | AgencyDriversPage.tsx:579, 603 (plaintext); readable by all four agency scopes per security-audit.md section 6 | No |
| 13 | driver_kyc_documents (kind = aadhaar) | 20261003000000_private_kyc_documents.sql:73 | driverKycDocuments.ts:87, 349-352 (image upload) | DriverDetailPage.tsx:498 (file name and size only) | Not a number. Image is in the private driver-docs bucket. Retention not reviewed here |

Not in scope (considered and excluded): GSTIN (transport_agencies.gstin, customers gst, subscription_invoices) is a public business identifier printed on invoices. rc_number (agency_trucks, drivers) is a vehicle registration. UPI "payment_mode" and method enums are not identifiers. AgencyInvoicesPage.tsx:1041 takes a payee UPI ID as a form input; no migration persists it as a column (verify).

Note: no column in the repo holds a full Aadhaar number. Only last 4 is stored (phase1:15). Keep it that way.

## 2. Who can read today (database layer)

Policies and grants, as written in migrations:

- drivers: one policy "Drivers: own record", FOR ALL, USING and WITH CHECK `auth.uid() = user_id OR public.is_admin_user()` (20260418003000_harden_role_claims_and_add_login_ids.sql:128-137). No column-level SELECT restriction exists for any sensitive column. Result: the owner of the row and every admin can read all columns, and PostgREST `select=*` returns them.
- transport_agencies: "Agencies: own record", FOR ALL, owner or admin (20260418003000:139-150). Agency staff who hold agency_memberships rows cannot read this row, so they cannot read PAN, bank, or IFSC. The agency's own UI column lists avoid them: agencySupabaseApi.ts:87 and agencyIdentityApi.ts:67 (COLUMNS).
- customers: creator-only policies customers_select_own, _insert_own, _update_own, _delete_own (20260307000000_fix_rls_ownership.sql:31-50). No admin read policy. The old "authenticated can read all customers" policies were dropped.
- Writes to drivers are column-guarded for protected columns (status, approval, rating, trips), not for PII (20261202020000_security_self_write_guards.sql:71-110). PII columns stay self-writable by the owner. This is intended, since the owner registers them.
- Functions that return a subset (safe pattern already in use):
  - agency_driver_directory() (20261032000000): name and phone last 4 only. Its comment states PAN, licence, address, full phone, bank, and UPI are excluded.
  - agency_employed_drivers() (20261130030000): returns full phone (documented as personal data, scope-gated), not PAN, bank, IFSC, UPI, or Aadhaar.
- Views: no view exposes these columns. production_setup_status was revoked (20261006140000).
- Anon: 20261202020000 revokes TRUNCATE, REFERENCES, TRIGGER from anon and authenticated on all public tables (line 124-125) and INSERT, UPDATE, DELETE from anon on each table (line 144). There is no anon SELECT policy for drivers or transport_agencies, so RLS denies reads. This must be confirmed live (section 7).
- Column-level GRANTs: none restrict SELECT on the sensitive columns. The only column-level GRANT SELECT lists are on agency-scope tables (for example 20261011000000 lines 410-415, 20261026000000 line 367).
- Edge functions run as service role and bypass RLS: admin-portal-drivers/index.ts (select('*') at lines 110, 130, 152, 175, 194) and admin-portal-agencies/index.ts (select('*') at lines 153, 181) return full rows, including PAN and bank, to the admin browser. Admin only, but not masked.

Summary: the only protection is row-level. Anyone with a valid session for the owner row, or any admin, gets plaintext. No column masking, no encryption, and no read audit exists for these columns in the migrations.

## 3. Current masking status

- Masked in UI only: Aadhaar (last 4 with asterisks, DriverDetailPage.tsx:741), UPI and bank on the driver's own profile (lib/maskPayout.ts, DriverProfilePage.tsx:328, 388-389).
- Plaintext in UI: PAN (driver, agency, customer, admin), bank and IFSC (admin), licence (admin, agency).
- Log redaction exists: frontend/src/utils/monitoring.ts lists aadhaar, pan, upi, ifsc, and bank keys (lines 83-109). Keep it. Add licence if it is not already covered.
- Validation exists: PAN format trigger (20260418004000), GSTIN checks. These are correctness controls, not protection.

## 4. Option comparison for the pilot

A. Mask-on-read views or RPCs (last 4 digits to non-owners)
- Pros: no key management; small; reversible; matches the UI already in place.
- Cons: admins need a reveal path for real support or payout work; the reveal path must be audited. Views over tables under RLS need security_invoker set correctly.
- Fit: good for PAN, licence, bank, UPI in list and detail views.

B. Column-level REVOKE SELECT from authenticated (and anon), plus a SECURITY DEFINER getter
- Pros: enforced by Postgres for every client path, including PostgREST `select=*`. Closes the gap that RLS leaves.
- Cons: any `select('*')` or `.select()` after write that touches a revoked column returns permission denied. Affected: supabaseApi.ts:457-546 (drivers `select('*')`), agencyPortalApi.ts:1090 (insert), DriverRegisterPage and driverSupabaseApi.register (check whether it uses `.select()` on return). Owner-side reads must move to explicit column lists or a masked RPC.
- Fit: best hard control. Needs the frontend change (M0) before the migration (M2).

C. pgsodium or Supabase Vault encryption at rest (application key or DB key)
- Pros: protects backups, dumps, logs, and replicas.
- Cons: the key lives in the same project, so it does not stop a DB owner or an admin with a getter. PAN and bank lose plain equality lookup and duplicate checks. Migration of existing rows is needed. Key rotation runbook needed. Vault availability on the project must be confirmed.
- Fit: post-pilot. Do not start for the pilot.

D. Data minimisation: store PAN last 4 only; keep full bank only if payouts need it
- Pros: smallest surface. The PAN format trigger can be kept for validation only, then the value discarded or hashed.
- Cons: PAN may be needed for TDS and invoice compliance. Confirm with the owner and tax advisor before dropping it. Bank account numbers are needed to pay drivers if payouts go through this table. No code path in supabase/functions reads bank_account or pan_number to pay out (checked by grep), so the pilot may not need plaintext bank in the DB at all.

## 5. Recommended pilot protection (smallest safe set)

Recommendation: A + B now, C after the pilot, D decided by the owner.

Concrete steps, in migration order:

M0. Frontend and edge, no DB change (deploy first)
1. Remove PAN from auth metadata. Delete the pan mirror at CompanyProfilePage.tsx:169 and the normalizedPan mirror at ProfilePage.tsx:174-180. Check authStore.ts:53-54 readers first, and change them to read the PAN from the agency row instead. Existing metadata copies must be cleared by an admin-run script (owner decision).
2. Replace `select('*')` on drivers in frontend/src/services/supabaseApi.ts (lines 458, 472, 513, 531, 546) with explicit non-sensitive columns. Keep sensitive columns only for the owner profile where the mask is applied in the UI.
3. In supabase/functions/admin-portal-drivers/index.ts and admin-portal-agencies/index.ts, return masked values by default (PAN last 4, bank last 4, UPI masked, licence last 4). Add a `reveal` action that requires an admin and writes an audit row. (Admin plaintext is the open decision in section 8.)
4. Add maskPan and maskLicence helpers beside frontend/src/lib/maskPayout.ts. Add unit tests.
5. Mask display at: AdminDriversPage.tsx:336; DriverDetailPage.tsx:742, 757, 798-800; AdminAgenciesPage.tsx:347-350; CompanyProfilePage.tsx:396; ProfilePage.tsx:528; CustomersPage.tsx:313. Keep edit inputs unmasked.

M1. Migration: audit table and reveal path (additive)
- New table public.sensitive_field_access_log (id, actor uid, table, column, row id, at). RLS on, no client policy. Insert only from the definer function.
- New SECURITY DEFINER function admin_reveal_sensitive(p_table text, p_id uuid, p_field text) with pinned search_path, is_admin_user() guard, allow-list of table and column pairs, and an audit insert. REVOKE from PUBLIC, anon; GRANT to authenticated (the guard does the admin check).
- Owner read: a function driver_own_sensitive_masked() returns masked values for auth.uid()'s driver row.

M2. Migration: column-level REVOKE (after M0 is live in production)
- REVOKE SELECT (bank_account, ifsc_code, upi_id, pan_number, aadhaar_last4, license_number) ON public.drivers FROM anon, authenticated;
- REVOKE SELECT (bank_account, ifsc_code, pan_number) ON public.transport_agencies FROM anon, authenticated;
- REVOKE SELECT (pan_number) ON public.customers FROM anon, authenticated;
- REVOKE SELECT (licence_number) ON public.agency_driver_employment FROM anon, authenticated (confirm the table name and grants first).
- Keep service_role and the SECURITY DEFINER owner (postgres) unchanged. Edge functions use service role and keep working.
- Confirm UPDATE and INSERT still work (they do not need SELECT). Confirm that no `.insert().select()` or `.update().select()` touches these columns.

M3. Post-pilot (separate decision): encryption with Vault or pgsodium for pan_number and bank_account, with backfill and a key rotation runbook.

Migration rules: forward-only, idempotent, no data loss, applied after the frontend is live. Use the normal path (migrations run through the repo's usual deploy). Do not run against production from this plan.

## 6. Exact frontend and edge files to change

Frontend:
- frontend/src/services/supabaseApi.ts (driver types 180-193; drivers queries 457-546)
- frontend/src/services/adminSupabaseApi.ts (AdminDriverProfile type 158-171)
- frontend/src/services/agencyPortalApi.ts (agency registration insert ~1090; confirm no `.select()` on sensitive columns)
- frontend/src/pages/AdminDriversPage.tsx (interface 17-25; CSV 201-209; PAN display 335-336)
- frontend/src/pages/DriverDetailPage.tsx (InfoRows 741-800)
- frontend/src/pages/DriverProfilePage.tsx (229-231, 328, 388-389; already masked, confirm profile query columns)
- frontend/src/pages/DriverRegisterPage.tsx (136-144 writes; confirm register returns no row)
- frontend/src/pages/AgencyRegisterPage.tsx (122, 132-133 writes; 241, 310, 314 inputs, keep)
- frontend/src/pages/AdminAgenciesPage.tsx (347-350)
- frontend/src/pages/CompanyProfilePage.tsx (164-170 metadata mirror; 396 display)
- frontend/src/pages/ProfilePage.tsx (174-180 metadata mirror; 528 display)
- frontend/src/stores/authStore.ts (53-54 company.pan type)
- frontend/src/pages/CustomersPage.tsx (130, 180, 313, 434)
- frontend/src/lib/maskPayout.ts (add maskPan, maskLicence)
- frontend/src/utils/monitoring.ts (keep redaction; add licence key if missing)

Edge and migrations:
- supabase/functions/admin-portal-drivers/index.ts (select('*') at 110-194)
- supabase/functions/admin-portal-agencies/index.ts (select('*') at 153, 181)
- supabase/migrations/<new>_sensitive_field_masking_audit.sql (M1)
- supabase/migrations/<new>_sensitive_field_column_revoke.sql (M2)

## 7. Test plan

Database (run against a disposable Supabase or PGlite copy, never production):
- As an authenticated owner: `select bank_account from drivers` fails with permission denied (42501). `select id, full_name from drivers` succeeds for the owner's own row only.
- As a second authenticated user: drivers and transport_agencies return 0 rows for another user's sensitive columns.
- As an agency staff user: transport_agencies returns 0 rows; agency_employed_drivers and agency_driver_directory return no PAN, bank, IFSC, UPI, or licence keys.
- As a non-admin: admin_reveal_sensitive raises an error and writes no audit row.
- As an admin: admin_reveal_sensitive returns the value and writes exactly one audit row. The log table is not readable by authenticated.
- PostgREST check: GET /rest/v1/drivers?select=* as a signed-in owner returns a permission error after M2 (not a body with pan_number).
- Writes still work after M2: driver register insert, agency register insert, customer insert and update, owner is_online update.
- Run Supabase advisors (get_advisors) after M2 and record the output in evidence/launch.
- Rollback rehearsal: GRANT SELECT (cols) back to authenticated and confirm the old UI path works.

Frontend (unit and component):
- maskPan, maskLicence, maskBankAccount, maskUpi: empty, short, long, lowercase, and whitespace inputs.
- Regression test that no supabase `from('drivers')` or `from('transport_agencies')` select string contains `*` after M0.
- Redaction test in monitoring.test.ts covers new keys.
- Register flows still submit the same payload (existing *.test.ts files for DriverRegisterPage and AgencyRegisterPage).

Browser (required by the global quality gate):
- Desktop and mobile widths (1366 and 390) for AdminDriversPage, DriverDetailPage, DriverProfilePage, AdminAgenciesPage, CustomersPage.
- States to check: empty (no bank linked), loading, error, success after reveal, and permission denied.
- Keyboard: reveal control reachable and labelled; focus order intact.
- Contrast and copy: masked text readable (slate-600 on light); reveal button copy says it is logged.

Evidence to persist: the commands, outputs, and screenshots under evidence/launch/p1-5/ (new folder, created at execution time).

## 8. Decisions needed from Prakash

1. Admin plaintext: may admins see full PAN, bank, and IFSC by default, or should every view be masked with an audited reveal? Recommendation: masked by default with an audited reveal, for the pilot.
2. Bank account in the database: does any payout run need a plaintext bank account in Postgres? Recommendation: confirm with the operator. If not, drop bank_account after the pilot (option D).
3. Legal: is PAN and Aadhaar last 4 storage acceptable for the pilot under the applicable data protection rules? Recommendation: get written sign-off before pilot users enter real data. This is a legal decision, not a technical one.
4. Metadata copies of PAN in auth users: approve the admin-run clean-up script (M0 step 1).
5. Timing: approve M0 for the next frontend release and M2 for the following database release, with rollback as in section 5.

## 9. Open points and unverified items

- Live grants, RLS, and column privileges are inferred from migrations. Confirm with pg_policies, information_schema.column_privileges, and information_schema.role_table_grants on the live project. No database access was used.
- The migrations under supabase/migrations were not all replayed. Later migrations may have changed policies not seen here (the grep covered all files, and the drivers and agencies policies were last set in 20261202020000).
- agency_driver_employment.licence_number exposure is taken from security-audit.md section 6, not re-traced in SQL.
- Edge function logs may hold PII. Not checked.
- No backup or retention policy was reviewed.

## 10. Verification of this document

This file is the only change in this task. Nothing was committed, no branch was created, and no database was touched. The workspace status before the task showed one pre-existing modification (docs/USER-REQUIREMENTS.md) and one untracked folder (generated-videos/); both are left as they were.
