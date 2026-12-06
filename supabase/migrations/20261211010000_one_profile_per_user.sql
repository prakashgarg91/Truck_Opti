-- =========================================================
-- AUTH-3 (gap audit, auth.md): one agency profile and one driver profile per account.
--
-- transport_agencies.user_id and drivers.user_id have no UNIQUE constraint
-- (20260305000000_phase1_drivers.sql:48,84; 20261008000000_agency_fleet_foundation.sql
-- section 7). A double tap or a retry after a timed-out registration inserted a
-- second row for the same account, and the role lookup and every agency RPC then
-- failed on "multiple rows".
--
-- This migration is ADDITIVE and never touches existing rows:
--   1. A BEFORE INSERT OR UPDATE OF user_id trigger on each table refuses a row
--      whose user_id already owns a row (SQLSTATE 23505, message
--      agency_profile_exists / driver_profile_exists). A transaction-scoped
--      advisory lock per user_id serialises two concurrent first inserts.
--      Updates that keep user_id unchanged are never checked, so accounts that
--      already hold duplicates can still edit them.
--   2. A partial UNIQUE index on user_id (WHERE user_id IS NOT NULL) is created
--      only when the table holds no duplicates today. Where hosted data already
--      has duplicates the index is skipped (PG has no NOT VALID unique) and the
--      trigger alone is the guarantee; nothing is deleted or rewritten.
--   Rows with a NULL user_id (unlinked drivers) are not restricted.
--
-- Trigger names sort after the existing row guards (trg_guard_driver_protected_columns,
-- trg_transport_agencies_row_guard / _status_writes / _pan_number), so a forbidden column
-- write is still refused with 42501 before the duplicate check answers 23505.
--
-- The trigger functions are SECURITY INVOKER so current_user is the real caller: the
-- caller check below skips only a direct API write (current_user anon or authenticated)
-- for another account, which RLS then refuses. A SECURITY DEFINER caller (current_user
-- is the function owner, RLS bypassed) is always checked, as guard_driver_protected_columns
-- does. A direct API write reaches the check only for the caller's own account or as an
-- admin, and "Agencies/Drivers: own record" lets both see every such row (any status).
-- They read only rows of NEW.user_id, return nothing but an error, are not callable
-- through the API (trigger return type; EXECUTE revoked) and pin search_path.
-- =========================================================

CREATE OR REPLACE FUNCTION public.guard_one_agency_per_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.user_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.user_id IS NOT DISTINCT FROM OLD.user_id THEN
    RETURN NEW;
  END IF;
  -- Caller check: a direct API write by a non-admin for another account is refused by RLS
  -- (WITH CHECK runs after BEFORE triggers). Do not answer first, so this trigger never tells
  -- one user whether another account has a profile. SECURITY DEFINER callers bypass RLS, so
  -- they are never skipped.
  IF current_user IN ('anon', 'authenticated')
     AND NEW.user_id IS DISTINCT FROM auth.uid()
     AND NOT public.is_admin_user() THEN
    RETURN NEW;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('transport_agencies.user_id:' || NEW.user_id::text, 0));

  IF EXISTS (
    SELECT 1 FROM public.transport_agencies ta
     WHERE ta.user_id = NEW.user_id
       AND ta.id IS DISTINCT FROM NEW.id
  ) THEN
    RAISE EXCEPTION 'agency_profile_exists'
      USING ERRCODE = '23505',
            DETAIL = 'This account already has an agency profile.';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_one_agency_per_user() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_transport_agencies_unique_owner ON public.transport_agencies;
CREATE TRIGGER trg_transport_agencies_unique_owner
  BEFORE INSERT OR UPDATE OF user_id ON public.transport_agencies
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_one_agency_per_user();

CREATE OR REPLACE FUNCTION public.guard_one_driver_per_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.user_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.user_id IS NOT DISTINCT FROM OLD.user_id THEN
    RETURN NEW;
  END IF;
  -- Caller check: a direct API write by a non-admin for another account is refused by RLS
  -- (WITH CHECK runs after BEFORE triggers). Do not answer first, so this trigger never tells
  -- one user whether another account has a profile. SECURITY DEFINER callers bypass RLS, so
  -- they are never skipped.
  IF current_user IN ('anon', 'authenticated')
     AND NEW.user_id IS DISTINCT FROM auth.uid()
     AND NOT public.is_admin_user() THEN
    RETURN NEW;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('drivers.user_id:' || NEW.user_id::text, 0));

  IF EXISTS (
    SELECT 1 FROM public.drivers d
     WHERE d.user_id = NEW.user_id
       AND d.id IS DISTINCT FROM NEW.id
  ) THEN
    RAISE EXCEPTION 'driver_profile_exists'
      USING ERRCODE = '23505',
            DETAIL = 'This account already has a driver profile.';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_one_driver_per_user() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_one_driver_per_user ON public.drivers;
CREATE TRIGGER trg_one_driver_per_user
  BEFORE INSERT OR UPDATE OF user_id ON public.drivers
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_one_driver_per_user();

-- Partial unique indexes, only where no duplicates exist today.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.transport_agencies
     WHERE user_id IS NOT NULL
     GROUP BY user_id HAVING count(*) > 1
  ) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS transport_agencies_one_per_user
      ON public.transport_agencies (user_id) WHERE user_id IS NOT NULL;
  ELSE
    RAISE NOTICE 'transport_agencies has duplicate user_id rows: unique index skipped, trigger guard only';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.drivers
     WHERE user_id IS NOT NULL
     GROUP BY user_id HAVING count(*) > 1
  ) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS drivers_one_per_user
      ON public.drivers (user_id) WHERE user_id IS NOT NULL;
  ELSE
    RAISE NOTICE 'drivers has duplicate user_id rows: unique index skipped, trigger guard only';
  END IF;
END;
$$;
