-- Migration: 20261202000000_security_self_write_guards.sql
-- Launch security audit (evidence/launch/security-audit.md, P0-1 and P1-1/P1-3).
--
-- Problem 1: the policy "Drivers: own record" (20260418003000) is FOR ALL with no column
-- restriction, so a signed-in driver could PATCH their own public.drivers row and set status,
-- approved_by, rating or total_trips through the REST API.
-- Problem 2: users can write their own public.users row with no column restriction. The login_id
-- column feeds resolve_login_identifier (an anon lookup), so a self-set login_id is a takeover path.
-- Problem 3: anon and authenticated hold TRUNCATE, REFERENCES and TRIGGER on every public table
-- (RLS does not gate these), and anon holds INSERT/UPDATE/DELETE on PII tables with no policy
-- that lets anon write them. Only contact_inquiries keeps an anon write policy (public form).
--
-- "Direct caller" = a session whose current_user is anon or authenticated (PostgREST per-request
-- role). service_role, postgres-owned SECURITY DEFINER functions, edge functions (service role)
-- and migrations run as other roles and pass the guards unchanged. Admins
-- (public.is_admin_user(auth.uid())) pass as well.

-- ---------------------------------------------------------------------------
-- (A) drivers: protected approval / rating / ownership columns
-- ---------------------------------------------------------------------------
-- Writes that reach the table from the browser:
--   * DriverRegisterPage: INSERT with user_id = auth.uid(), status 'pending', no approval fields.
--   * DriverDashboardPage / customerSupabaseApi: UPDATE is_online only.
--   * persist_driver_job_offer_progress and atomic_job_offer_response (SECURITY DEFINER, postgres
--     owner): UPDATE total_trips / active_job_id. Owner is not a direct caller, so they pass.
--   * Admin approve, reject, suspend: supabase/functions/admin-portal-drivers (service role). Passes.
--   * driver-kyc (service role) and portal-auth: do not write the protected columns.
-- No client path moves a driver from rejected back to pending, so no resubmit exception is granted.
CREATE OR REPLACE FUNCTION public.guard_driver_protected_columns()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF current_user NOT IN ('anon', 'authenticated') THEN
    RETURN NEW;
  END IF;
  IF public.is_admin_user(auth.uid()) THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF (NEW.status IS NOT NULL AND NEW.status <> 'pending')
       OR NEW.approved_by IS NOT NULL
       OR NEW.approved_at IS NOT NULL
       OR NEW.rejection_reason IS NOT NULL
       OR COALESCE(NEW.rating, 0) <> 0
       OR COALESCE(NEW.total_trips, 0) <> 0 THEN
      RAISE EXCEPTION 'Only admins can set driver approval, rating or trip totals'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status
     OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.approved_by IS DISTINCT FROM OLD.approved_by
     OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
     OR NEW.rejection_reason IS DISTINCT FROM OLD.rejection_reason
     OR NEW.rating IS DISTINCT FROM OLD.rating
     OR NEW.total_trips IS DISTINCT FROM OLD.total_trips THEN
    RAISE EXCEPTION 'Only admins can set driver approval, rating or trip totals'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_driver_protected_columns() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guard_driver_protected_columns ON public.drivers;
CREATE TRIGGER trg_guard_driver_protected_columns
  BEFORE INSERT OR UPDATE ON public.drivers
  FOR EACH ROW EXECUTE FUNCTION public.guard_driver_protected_columns();

-- ---------------------------------------------------------------------------
-- (B) users: self-writes that no client path needs
-- ---------------------------------------------------------------------------
-- role is already guarded by guard_user_role_mutations (20260418000000): not duplicated here.
-- phone_verified is NOT guarded: syncUserProfile (frontend/src/stores/authStore.ts) upserts
--   phone_verified = !!authUser.phone_confirmed_at from the client session on every sign-in.
-- email is NOT guarded: the same upsert writes email from the auth user, and a blanket trigger
--   would break that sync.
-- login_id IS guarded: no client path writes it (the upsert payload omits it; the app only reads
--   it). It is a lookup key for the anon resolve_login_identifier RPC.
CREATE OR REPLACE FUNCTION public.guard_user_self_writes()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF current_user NOT IN ('anon', 'authenticated') THEN
    RETURN NEW;
  END IF;
  IF public.is_admin_user(auth.uid()) THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.login_id IS NOT NULL THEN
      RAISE EXCEPTION 'Only admins can set a login ID' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.login_id IS DISTINCT FROM OLD.login_id THEN
    RAISE EXCEPTION 'Only admins can change a login ID' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_user_self_writes() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guard_user_self_writes ON public.users;
CREATE TRIGGER trg_guard_user_self_writes
  BEFORE INSERT OR UPDATE ON public.users
  FOR EACH ROW EXECUTE FUNCTION public.guard_user_self_writes();

-- ---------------------------------------------------------------------------
-- (C) table privileges for the API roles
-- ---------------------------------------------------------------------------
-- TRUNCATE, REFERENCES and TRIGGER are not gated by RLS. No API role needs them.
REVOKE TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE TRUNCATE, REFERENCES, TRIGGER ON TABLES FROM anon, authenticated;

-- anon may not write any public table except contact_inquiries (its only anon write policy:
-- "public can submit inquiry", INSERT WITH CHECK true). Every other anon write policy in the
-- schema is keyed on auth.uid() or is_admin_user(), which is never true for anon.
-- contact_inquiries keeps its existing anon grants, as the audit required; RLS has no anon
-- UPDATE/DELETE policy on it.
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT c.relname
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p', 'v')
      AND c.relname <> 'contact_inquiries'
  LOOP
    EXECUTE format('REVOKE INSERT, UPDATE, DELETE ON public.%I FROM anon', r.relname);
  END LOOP;
END;
$$;
