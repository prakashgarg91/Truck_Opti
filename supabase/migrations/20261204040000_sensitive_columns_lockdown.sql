-- P1-5 M2: column-level lockdown of sensitive identity and payout columns.
-- Plan: evidence/launch/p1-5-sensitive-fields-plan.md (section 5, M2). Prior steps: M0 (frontend
-- explicit column lists, PAN out of login metadata) and the admin reveal path (20261204020000).
--
-- Columns locked (no SELECT for anon or authenticated):
--   drivers:             bank_account, ifsc_code, upi_id, pan_number, license_number, aadhaar_last4
--   transport_agencies:  bank_account, ifsc_code, pan_number
--   customers:           pan_number
--
-- Why table-level REVOKE then column GRANT: a column-level REVOKE SELECT does nothing while the role
-- still holds a table-level SELECT (Postgres ORs the two). So the table-level SELECT is revoked and
-- SELECT is re-granted on every NON-sensitive column, computed from information_schema at migration
-- time. Same pattern as 20260730110000 (job_offers). Writes are untouched: INSERT, UPDATE and DELETE
-- privileges and the RLS policies are not changed.
--
-- ---------------------------------------------------------------------------
-- FINDINGS (step 1 of the plan). Every read of the locked columns or of the three tables, traced
-- through frontend/src, supabase/functions and supabase/migrations on 2026-12-04.
-- ---------------------------------------------------------------------------
-- Owner reads through the user JWT (these break after this migration unless changed):
--   F1  frontend/src/services/supabaseApi.ts driverSupabaseApi.getOwnProfileByUserId
--       selects DRIVER_OWNER_PROFILE_SELECT (license_number, bank_account, ifsc_code, upi_id).
--       Used by DriverProfilePage. CHANGED: non-sensitive select + driver_own_sensitive_profile().
--   F2  frontend/src/services/agencyIdentityApi.ts load() selects COLUMNS including pan_number.
--       Used by CompanyProfilePage and ProfilePage. CHANGED: non-sensitive select +
--       agency_own_sensitive_identity() for PAN.
--   F3  frontend/src/services/supabaseApi.ts customersSupabaseApi getAll, getById, search use
--       select('*'); create and update use .insert()/.update() .select() (RETURNING *). Used by
--       CustomersPage and PackingPage (getAll). CHANGED: explicit non-sensitive column list
--       everywhere; the PAN of one customer comes from customer_own_sensitive_pan(id) when the
--       edit form opens. CustomersPage no longer prints PAN in the list.
--   F4  frontend/src/services/agencyPortalApi.ts savePan (ProfilePage, CompanyProfilePage via
--       agencyIdentityApi.savePan): .update({pan_number}).select('updated_at'). Keeps working:
--       RETURNING reads only updated_at. No change.
-- Writes (keep working, no SELECT on the column needed unless RETURNING names it):
--   W1  DriverRegisterPage / driverSupabaseApi.register: insert without .select(). OK.
--   W2  AgencyRegisterPage / agencyRegistrationApi.register: insert without .select(). OK.
--   W3  driverSupabaseApi.approve/reject/suspend: update().select(DRIVER_PUBLIC_SELECT), which has
--       no sensitive column. OK.
--   W4  customersSupabaseApi.create/update: RETURNING changed to the non-sensitive list (F3). OK.
-- Already safe, no change needed:
--   S1  driverSupabaseApi.getById / getByUserId use DRIVER_PUBLIC_SELECT (no sensitive column).
--   S2  agencyDashboardApi, AgencyLayout, agencyOwnerApi, authStore, customerSupabaseApi
--       (drivers rating, id, is_online): explicit non-sensitive columns.
--   S3  Admin screens (AdminDriversPage, DriverDetailPage, AdminAgenciesPage, CustomersPage
--       through the admin functions): edge functions admin-portal-drivers, admin-portal-agencies,
--       admin-portal-dashboard use the SERVICE ROLE (BYPASSRLS, not affected). Their output is
--       masked (_shared/sensitive-mask.ts). The full value comes only from admin_reveal_sensitive_field()
--       (SECURITY DEFINER, owner postgres, not affected).
--   S4  Edge functions that use the user JWT (authClient in _shared/portal-auth.ts, driver-kyc,
--       _shared/activation.ts): they read only id, status, company_name, gstin, user_id. OK.
--   S5  SQL: no function, view or policy selects a locked column except the SECURITY DEFINER reveal
--       and the RLS helper functions. Functions that read drivers / transport_agencies / customers
--       (for example 20260730110000 to_jsonb(d) on drivers.full_name, agency_employed_drivers
--       20261130030000) are SECURITY DEFINER and read non-sensitive columns. The UPDATE ... RETURNING
--       statements name only total_trips, active_job_id, updated_at and similar non-sensitive
--       columns. OK.
--   S6  Anon: no anon SELECT policy exists on these tables (20261202020000), so anon already saw
--       zero rows. After this migration anon gets permission denied instead (loud, no data).
-- Not in this migration (kept as is, flagged in the report):
--   N1  agency_driver_employment.licence_number is readable by agency scopes through
--       agencyPortalApi.listEmployments (select('*')) and AgencyDriversPage. Plan M2 names it, but
--       it needs a scope-aware reader first (a new RPC or a masked list). Not locked here.
--   N2  The CustomersPage PAN display in the list is removed by the frontend change. The customer
--       owner can still read PAN for the edit form through customer_own_sensitive_pan().
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- 1. Owner self-read RPCs (SECURITY DEFINER, auth.uid() only, pinned search_path)
-- ---------------------------------------------------------------------------

-- The signed-in driver's own sensitive fields. No argument: the row is always auth.uid()'s.
CREATE OR REPLACE FUNCTION public.driver_own_sensitive_profile()
RETURNS TABLE (
  driver_id      uuid,
  aadhaar_last4  text,
  pan_number     text,
  license_number text,
  bank_account   text,
  ifsc_code      text,
  upi_id         text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT d.id, d.aadhaar_last4, d.pan_number, d.license_number, d.bank_account, d.ifsc_code, d.upi_id
  FROM public.drivers d
  WHERE d.user_id = auth.uid()
$$;

-- The agency owner's own identity row: PAN, bank account and IFSC. Owner only (user_id), not staff.
CREATE OR REPLACE FUNCTION public.agency_own_sensitive_identity()
RETURNS TABLE (
  agency_id    uuid,
  pan_number   text,
  bank_account text,
  ifsc_code    text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT ta.id, ta.pan_number, ta.bank_account, ta.ifsc_code
  FROM public.transport_agencies ta
  WHERE ta.user_id = auth.uid()
$$;

-- PAN of one customer, for the customer who created it (created_by = auth.uid()). Returns NULL for
-- any other customer id, so an id guess reveals nothing.
CREATE OR REPLACE FUNCTION public.customer_own_sensitive_pan(p_customer_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT c.pan_number
  FROM public.customers c
  WHERE c.id = p_customer_id
    AND c.created_by = auth.uid()
$$;

REVOKE ALL ON FUNCTION public.driver_own_sensitive_profile() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.driver_own_sensitive_profile() TO authenticated;

REVOKE ALL ON FUNCTION public.agency_own_sensitive_identity() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.agency_own_sensitive_identity() TO authenticated;

REVOKE ALL ON FUNCTION public.customer_own_sensitive_pan(uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.customer_own_sensitive_pan(uuid) TO authenticated;

-- ---------------------------------------------------------------------------
-- 2. Column lockdown: SELECT on every non-sensitive column only, for anon and authenticated
-- ---------------------------------------------------------------------------
-- service_role, postgres (owner of the SECURITY DEFINER functions) and the admin reveal path keep
-- their access. Each sensitive column must exist, otherwise the statement fails loudly rather than
-- protecting nothing.
DO $$
DECLARE
  r record;
  v_public_cols text;
  v_found integer;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('drivers',            ARRAY['bank_account', 'ifsc_code', 'upi_id', 'pan_number', 'license_number', 'aadhaar_last4']::text[]),
      ('transport_agencies', ARRAY['bank_account', 'ifsc_code', 'pan_number']::text[]),
      ('customers',          ARRAY['pan_number']::text[])
    ) AS v(table_name, sensitive_cols)
  LOOP
    SELECT count(*)
      INTO v_found
      FROM information_schema.columns c
     WHERE c.table_schema = 'public'
       AND c.table_name = r.table_name
       AND c.column_name = ANY (r.sensitive_cols);

    IF v_found <> cardinality(r.sensitive_cols) THEN
      RAISE EXCEPTION 'sensitive column lockdown: public.% has % of % expected sensitive columns',
        r.table_name, v_found, cardinality(r.sensitive_cols);
    END IF;

    SELECT string_agg(quote_ident(c.column_name), ', ' ORDER BY c.ordinal_position)
      INTO v_public_cols
      FROM information_schema.columns c
     WHERE c.table_schema = 'public'
       AND c.table_name = r.table_name
       AND NOT (c.column_name = ANY (r.sensitive_cols));

    -- Drop any table-level SELECT (it would override the column list), then grant the safe columns.
    EXECUTE format('REVOKE SELECT ON public.%I FROM anon, authenticated', r.table_name);
    EXECUTE format('GRANT SELECT (%s) ON public.%I TO authenticated', v_public_cols, r.table_name);
  END LOOP;
END;
$$;

-- Done by the loop above. Recorded here for review:
--   drivers:             authenticated SELECT on all columns except the six sensitive ones.
--   transport_agencies:  authenticated SELECT on all columns except bank_account, ifsc_code, pan_number.
--   customers:           authenticated SELECT on all columns except pan_number.
--   anon:                no SELECT on any of the three tables.
