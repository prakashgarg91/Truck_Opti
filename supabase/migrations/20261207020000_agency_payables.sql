-- Issue #71: agency payables and driver advances (a simple agency ledger).
--
-- Tables:
--   agency_vendors                    truck owners / hired-vehicle owners: name, phone, notes. NO PAN, bank or
--                                     account numbers are stored here.
--   agency_vendor_bills               bills raised by a vendor (optionally for a job). status open | part_paid |
--                                     paid | cancelled. paid_paise is maintained only by the payment command.
--   agency_vendor_payments            append-only payments against a bill (cash | bank | upi).
--   agency_driver_advances            advances given to an employed driver. status open | recovered | cancelled.
--   agency_driver_advance_recoveries  append-only manual recoveries against an advance. This is NOT linked to
--                                     payroll: payroll (agency_payroll_*) is untouched by this migration.
--
-- Writes happen ONLY through SECURITY DEFINER commands that take no agency id (the agency comes from
-- auth.uid() via resolve_caller_agency_for_scopes). Write scope: finance (the owner always passes the resolver).
-- Every active scope may call the resolver, but only finance is allowed to write; other scopes get
-- {ok:false,error:'forbidden_scope'}. RLS read is finance only: the page is finance-scoped.
-- Mutable tables (vendors, bills, advances) change only through the commands: a guard refuses UPDATE/DELETE
-- from API roles, including service_role. Ledger tables (payments, recoveries) are append-only for every role.
-- Money is integer paise throughout.

CREATE TABLE IF NOT EXISTS public.agency_vendors (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  agency_id UUID NOT NULL REFERENCES public.transport_agencies (id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (btrim(name) <> '' AND char_length(name) <= 120),
  phone TEXT CHECK (phone IS NULL OR char_length(phone) <= 20),
  notes TEXT CHECK (notes IS NULL OR char_length(notes) <= 300),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by UUID REFERENCES auth.users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT agency_vendors_id_agency_key UNIQUE (id, agency_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS agency_vendors_name_ci ON public.agency_vendors (agency_id, lower(name));

CREATE TABLE IF NOT EXISTS public.agency_vendor_bills (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  agency_id UUID NOT NULL REFERENCES public.transport_agencies (id) ON DELETE CASCADE,
  vendor_id UUID NOT NULL,
  job_id UUID REFERENCES public.agency_jobs (id) ON DELETE RESTRICT,
  bill_no TEXT NOT NULL CHECK (btrim(bill_no) <> '' AND char_length(bill_no) <= 40),
  bill_date DATE NOT NULL,
  amount_paise BIGINT NOT NULL CHECK (amount_paise > 0),
  paid_paise BIGINT NOT NULL DEFAULT 0 CHECK (paid_paise >= 0 AND paid_paise <= amount_paise),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'part_paid', 'paid', 'cancelled')),
  notes TEXT CHECK (notes IS NULL OR char_length(notes) <= 300),
  idempotency_key TEXT NOT NULL CHECK (btrim(idempotency_key) <> ''),
  created_by UUID REFERENCES auth.users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT agency_vendor_bills_id_agency_key UNIQUE (id, agency_id),
  CONSTRAINT agency_vendor_bills_idem_key UNIQUE (agency_id, idempotency_key),
  CONSTRAINT agency_vendor_bills_vendor_fkey FOREIGN KEY (vendor_id, agency_id)
    REFERENCES public.agency_vendors (id, agency_id) ON DELETE RESTRICT,
  CONSTRAINT agency_vendor_bills_status_consistent CHECK (
    (status = 'open' AND paid_paise = 0)
    OR (status = 'part_paid' AND paid_paise > 0 AND paid_paise < amount_paise)
    OR (status = 'paid' AND paid_paise = amount_paise)
    OR (status = 'cancelled' AND paid_paise = 0)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS agency_vendor_bills_no_ci ON public.agency_vendor_bills (agency_id, vendor_id, lower(bill_no));
CREATE INDEX IF NOT EXISTS agency_vendor_bills_by_status ON public.agency_vendor_bills (agency_id, status);

CREATE TABLE IF NOT EXISTS public.agency_vendor_payments (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  agency_id UUID NOT NULL REFERENCES public.transport_agencies (id) ON DELETE CASCADE,
  bill_id UUID NOT NULL,
  amount_paise BIGINT NOT NULL CHECK (amount_paise > 0),
  paid_on DATE NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('cash', 'bank', 'upi')),
  reference TEXT CHECK (reference IS NULL OR char_length(reference) <= 100),
  idempotency_key TEXT NOT NULL CHECK (btrim(idempotency_key) <> ''),
  created_by UUID REFERENCES auth.users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT agency_vendor_payments_idem_key UNIQUE (agency_id, idempotency_key),
  CONSTRAINT agency_vendor_payments_bill_fkey FOREIGN KEY (bill_id, agency_id)
    REFERENCES public.agency_vendor_bills (id, agency_id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS agency_vendor_payments_by_bill ON public.agency_vendor_payments (bill_id);

CREATE TABLE IF NOT EXISTS public.agency_driver_advances (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  agency_id UUID NOT NULL REFERENCES public.transport_agencies (id) ON DELETE CASCADE,
  driver_id UUID NOT NULL REFERENCES public.drivers (id) ON DELETE RESTRICT,
  amount_paise BIGINT NOT NULL CHECK (amount_paise > 0),
  given_on DATE NOT NULL,
  reason TEXT CHECK (reason IS NULL OR char_length(reason) <= 300),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'recovered', 'cancelled')),
  recovered_paise BIGINT NOT NULL DEFAULT 0 CHECK (recovered_paise >= 0 AND recovered_paise <= amount_paise),
  idempotency_key TEXT NOT NULL CHECK (btrim(idempotency_key) <> ''),
  created_by UUID REFERENCES auth.users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT agency_driver_advances_id_agency_key UNIQUE (id, agency_id),
  CONSTRAINT agency_driver_advances_idem_key UNIQUE (agency_id, idempotency_key),
  CONSTRAINT agency_driver_advances_status_consistent CHECK (
    (status = 'open' AND recovered_paise < amount_paise)
    OR (status = 'recovered' AND recovered_paise = amount_paise)
    OR (status = 'cancelled' AND recovered_paise = 0)
  )
);

CREATE INDEX IF NOT EXISTS agency_driver_advances_by_status ON public.agency_driver_advances (agency_id, status);
CREATE INDEX IF NOT EXISTS agency_driver_advances_by_driver ON public.agency_driver_advances (driver_id);

CREATE TABLE IF NOT EXISTS public.agency_driver_advance_recoveries (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  agency_id UUID NOT NULL REFERENCES public.transport_agencies (id) ON DELETE CASCADE,
  advance_id UUID NOT NULL,
  amount_paise BIGINT NOT NULL CHECK (amount_paise > 0),
  recovered_on DATE NOT NULL,
  note TEXT CHECK (note IS NULL OR char_length(note) <= 300),
  idempotency_key TEXT NOT NULL CHECK (btrim(idempotency_key) <> ''),
  created_by UUID REFERENCES auth.users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT agency_driver_advance_recoveries_idem_key UNIQUE (agency_id, idempotency_key),
  CONSTRAINT agency_driver_advance_recoveries_advance_fkey FOREIGN KEY (advance_id, agency_id)
    REFERENCES public.agency_driver_advances (id, agency_id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS agency_driver_advance_recoveries_by_advance ON public.agency_driver_advance_recoveries (advance_id);

ALTER TABLE public.agency_vendors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agency_vendor_bills ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agency_vendor_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agency_driver_advances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agency_driver_advance_recoveries ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS agency_vendors_select ON public.agency_vendors;
CREATE POLICY agency_vendors_select ON public.agency_vendors
  FOR SELECT TO authenticated
  USING (agency_id IN (SELECT public.agency_caller_agencies(ARRAY['finance']::text[])));

DROP POLICY IF EXISTS agency_vendor_bills_select ON public.agency_vendor_bills;
CREATE POLICY agency_vendor_bills_select ON public.agency_vendor_bills
  FOR SELECT TO authenticated
  USING (agency_id IN (SELECT public.agency_caller_agencies(ARRAY['finance']::text[])));

DROP POLICY IF EXISTS agency_vendor_payments_select ON public.agency_vendor_payments;
CREATE POLICY agency_vendor_payments_select ON public.agency_vendor_payments
  FOR SELECT TO authenticated
  USING (agency_id IN (SELECT public.agency_caller_agencies(ARRAY['finance']::text[])));

DROP POLICY IF EXISTS agency_driver_advances_select ON public.agency_driver_advances;
CREATE POLICY agency_driver_advances_select ON public.agency_driver_advances
  FOR SELECT TO authenticated
  USING (agency_id IN (SELECT public.agency_caller_agencies(ARRAY['finance']::text[])));

DROP POLICY IF EXISTS agency_driver_advance_recoveries_select ON public.agency_driver_advance_recoveries;
CREATE POLICY agency_driver_advance_recoveries_select ON public.agency_driver_advance_recoveries
  FOR SELECT TO authenticated
  USING (agency_id IN (SELECT public.agency_caller_agencies(ARRAY['finance']::text[])));

REVOKE ALL ON public.agency_vendors, public.agency_vendor_bills, public.agency_vendor_payments,
  public.agency_driver_advances, public.agency_driver_advance_recoveries FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.agency_vendors, public.agency_vendor_bills, public.agency_vendor_payments,
  public.agency_driver_advances, public.agency_driver_advance_recoveries TO authenticated;
GRANT ALL ON public.agency_vendors, public.agency_vendor_bills, public.agency_vendor_payments,
  public.agency_driver_advances, public.agency_driver_advance_recoveries TO service_role;

-- ---------------------------------------------------------------------------
-- Mutation guards
-- ---------------------------------------------------------------------------
-- Mutable tables: UPDATE and DELETE only from the SECURITY DEFINER commands (which run as the function owner,
-- never as an API role). A row may leave only as the side effect of a foreign-key cascade (pg_trigger_depth() > 1).
CREATE OR REPLACE FUNCTION public.agency_payables_command_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'agency_payables_command_only: % changes only through commands', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1 THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'agency_payables_command_only: % rows cannot be deleted directly', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
  END IF;
  IF current_user IN ('anon', 'authenticated', 'service_role', 'authenticator') THEN
    RAISE EXCEPTION 'agency_payables_command_only: % changes only through commands', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

-- Ledger tables: append-only for every role, service_role included.
CREATE OR REPLACE FUNCTION public.agency_payables_ledger_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'agency_payables_append_only: % is append-only', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END;
$$;

REVOKE ALL ON FUNCTION public.agency_payables_command_guard() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.agency_payables_ledger_guard() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS agency_vendors_command_only ON public.agency_vendors;
CREATE TRIGGER agency_vendors_command_only BEFORE UPDATE OR DELETE ON public.agency_vendors
  FOR EACH ROW EXECUTE FUNCTION public.agency_payables_command_guard();
DROP TRIGGER IF EXISTS agency_vendors_no_truncate ON public.agency_vendors;
CREATE TRIGGER agency_vendors_no_truncate BEFORE TRUNCATE ON public.agency_vendors
  FOR EACH STATEMENT EXECUTE FUNCTION public.agency_payables_command_guard();

DROP TRIGGER IF EXISTS agency_vendor_bills_command_only ON public.agency_vendor_bills;
CREATE TRIGGER agency_vendor_bills_command_only BEFORE UPDATE OR DELETE ON public.agency_vendor_bills
  FOR EACH ROW EXECUTE FUNCTION public.agency_payables_command_guard();
DROP TRIGGER IF EXISTS agency_vendor_bills_no_truncate ON public.agency_vendor_bills;
CREATE TRIGGER agency_vendor_bills_no_truncate BEFORE TRUNCATE ON public.agency_vendor_bills
  FOR EACH STATEMENT EXECUTE FUNCTION public.agency_payables_command_guard();

DROP TRIGGER IF EXISTS agency_driver_advances_command_only ON public.agency_driver_advances;
CREATE TRIGGER agency_driver_advances_command_only BEFORE UPDATE OR DELETE ON public.agency_driver_advances
  FOR EACH ROW EXECUTE FUNCTION public.agency_payables_command_guard();
DROP TRIGGER IF EXISTS agency_driver_advances_no_truncate ON public.agency_driver_advances;
CREATE TRIGGER agency_driver_advances_no_truncate BEFORE TRUNCATE ON public.agency_driver_advances
  FOR EACH STATEMENT EXECUTE FUNCTION public.agency_payables_command_guard();

DROP TRIGGER IF EXISTS agency_vendor_payments_append_only ON public.agency_vendor_payments;
CREATE TRIGGER agency_vendor_payments_append_only BEFORE UPDATE OR DELETE ON public.agency_vendor_payments
  FOR EACH ROW EXECUTE FUNCTION public.agency_payables_ledger_guard();
DROP TRIGGER IF EXISTS agency_vendor_payments_no_truncate ON public.agency_vendor_payments;
CREATE TRIGGER agency_vendor_payments_no_truncate BEFORE TRUNCATE ON public.agency_vendor_payments
  FOR EACH STATEMENT EXECUTE FUNCTION public.agency_payables_ledger_guard();

DROP TRIGGER IF EXISTS agency_driver_advance_recoveries_append_only ON public.agency_driver_advance_recoveries;
CREATE TRIGGER agency_driver_advance_recoveries_append_only BEFORE UPDATE OR DELETE ON public.agency_driver_advance_recoveries
  FOR EACH ROW EXECUTE FUNCTION public.agency_payables_ledger_guard();
DROP TRIGGER IF EXISTS agency_driver_advance_recoveries_no_truncate ON public.agency_driver_advance_recoveries;
CREATE TRIGGER agency_driver_advance_recoveries_no_truncate BEFORE TRUNCATE ON public.agency_driver_advance_recoveries
  FOR EACH STATEMENT EXECUTE FUNCTION public.agency_payables_ledger_guard();

-- ---------------------------------------------------------------------------
-- agency_vendor_save: create (p_vendor_id NULL) or update with optimistic version.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_vendor_save(
  p_vendor_id uuid,
  p_name text,
  p_phone text,
  p_notes text,
  p_expected_version integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agency_id uuid;
  v_name text;
  v_phone text;
  v_notes text;
  v_vendor public.agency_vendors%ROWTYPE;
  v_id uuid;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['dispatcher', 'fleet_manager', 'finance', 'viewer']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  IF v_agency_id NOT IN (SELECT public.agency_caller_agencies(ARRAY['finance']::text[])) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'forbidden_scope');
  END IF;

  v_name := btrim(coalesce(p_name, ''));
  IF v_name = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'name_required');
  END IF;
  IF char_length(v_name) > 120 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'name_too_long');
  END IF;

  v_phone := nullif(btrim(coalesce(p_phone, '')), '');
  IF v_phone IS NOT NULL AND (char_length(v_phone) > 20 OR v_phone !~ '^[+]?[0-9][0-9 -]{6,18}$') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'phone_invalid');
  END IF;

  v_notes := nullif(btrim(coalesce(p_notes, '')), '');
  IF v_notes IS NOT NULL AND char_length(v_notes) > 300 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'notes_too_long');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(v_agency_id::text || ':ven:' || lower(v_name), 0));

  IF p_vendor_id IS NULL THEN
    IF EXISTS (SELECT 1 FROM public.agency_vendors WHERE agency_id = v_agency_id AND lower(name) = lower(v_name)) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'name_exists');
    END IF;
    INSERT INTO public.agency_vendors (agency_id, name, phone, notes, created_by)
    VALUES (v_agency_id, v_name, v_phone, v_notes, auth.uid())
    RETURNING id INTO v_id;
    RETURN jsonb_build_object('ok', true, 'vendor_id', v_id, 'version', 1);
  END IF;

  SELECT * INTO v_vendor
  FROM public.agency_vendors
  WHERE id = p_vendor_id AND agency_id = v_agency_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'vendor_not_found');
  END IF;
  IF p_expected_version IS NULL OR v_vendor.version <> p_expected_version THEN
    RETURN jsonb_build_object('ok', false, 'error', 'version_conflict', 'current_version', v_vendor.version);
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.agency_vendors
    WHERE agency_id = v_agency_id AND lower(name) = lower(v_name) AND id <> v_vendor.id
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'name_exists');
  END IF;

  UPDATE public.agency_vendors
  SET name = v_name,
      phone = v_phone,
      notes = v_notes,
      version = version + 1,
      updated_at = now()
  WHERE id = v_vendor.id;

  RETURN jsonb_build_object('ok', true, 'vendor_id', v_vendor.id, 'version', v_vendor.version + 1);
END;
$$;

-- ---------------------------------------------------------------------------
-- agency_vendor_bill_create: idempotent on (agency, key).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_vendor_bill_create(
  p_vendor_id uuid,
  p_job_id uuid,
  p_bill_no text,
  p_bill_date date,
  p_amount_paise bigint,
  p_notes text,
  p_idempotency_key text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agency_id uuid;
  v_key text;
  v_bill_no text;
  v_notes text;
  v_existing public.agency_vendor_bills%ROWTYPE;
  v_id uuid;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['dispatcher', 'fleet_manager', 'finance', 'viewer']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  IF v_agency_id NOT IN (SELECT public.agency_caller_agencies(ARRAY['finance']::text[])) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'forbidden_scope');
  END IF;

  v_key := btrim(coalesce(p_idempotency_key, ''));
  IF v_key = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'idempotency_key_required');
  END IF;

  v_bill_no := btrim(coalesce(p_bill_no, ''));
  v_notes := nullif(btrim(coalesce(p_notes, '')), '');

  PERFORM pg_advisory_xact_lock(hashtextextended(v_agency_id::text || ':vbill:' || v_key, 0));

  SELECT * INTO v_existing
  FROM public.agency_vendor_bills
  WHERE agency_id = v_agency_id AND idempotency_key = v_key;

  IF FOUND THEN
    IF v_existing.vendor_id = p_vendor_id
       AND v_existing.job_id IS NOT DISTINCT FROM p_job_id
       AND v_existing.bill_no = v_bill_no
       AND v_existing.bill_date = p_bill_date
       AND v_existing.amount_paise = p_amount_paise
       AND v_existing.notes IS NOT DISTINCT FROM v_notes THEN
      RETURN jsonb_build_object('ok', true, 'bill_id', v_existing.id, 'replay', true);
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'idempotency_key_reused');
  END IF;

  IF p_vendor_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.agency_vendors v WHERE v.id = p_vendor_id AND v.agency_id = v_agency_id
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'vendor_not_found');
  END IF;
  IF v_bill_no = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'bill_no_required');
  END IF;
  IF char_length(v_bill_no) > 40 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'bill_no_too_long');
  END IF;
  IF p_amount_paise IS NULL OR p_amount_paise <= 0 OR p_amount_paise > 10000000000 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_amount');
  END IF;
  IF p_bill_date IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_date');
  END IF;
  IF p_bill_date > (now() AT TIME ZONE 'Asia/Kolkata')::date THEN
    RETURN jsonb_build_object('ok', false, 'error', 'future_date');
  END IF;
  IF p_bill_date < ((now() AT TIME ZONE 'Asia/Kolkata')::date - INTERVAL '5 years')::date THEN
    RETURN jsonb_build_object('ok', false, 'error', 'date_too_old');
  END IF;
  IF v_notes IS NOT NULL AND char_length(v_notes) > 300 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'notes_too_long');
  END IF;
  IF p_job_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.agency_jobs j WHERE j.id = p_job_id AND j.agency_id = v_agency_id
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'job_not_found');
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.agency_vendor_bills b
    WHERE b.agency_id = v_agency_id AND b.vendor_id = p_vendor_id AND lower(b.bill_no) = lower(v_bill_no)
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'bill_no_exists');
  END IF;

  INSERT INTO public.agency_vendor_bills (agency_id, vendor_id, job_id, bill_no, bill_date, amount_paise, notes, idempotency_key, created_by)
  VALUES (v_agency_id, p_vendor_id, p_job_id, v_bill_no, p_bill_date, p_amount_paise, v_notes, v_key, auth.uid())
  RETURNING id INTO v_id;

  RETURN jsonb_build_object('ok', true, 'bill_id', v_id, 'replay', false);
END;
$$;

-- ---------------------------------------------------------------------------
-- agency_vendor_bill_cancel: only while the bill has no payments. Repeating it on a cancelled bill is ok.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_vendor_bill_cancel(p_bill_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agency_id uuid;
  v_bill public.agency_vendor_bills%ROWTYPE;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['dispatcher', 'fleet_manager', 'finance', 'viewer']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  IF v_agency_id NOT IN (SELECT public.agency_caller_agencies(ARRAY['finance']::text[])) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'forbidden_scope');
  END IF;

  SELECT * INTO v_bill
  FROM public.agency_vendor_bills
  WHERE id = p_bill_id AND agency_id = v_agency_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'bill_not_found');
  END IF;
  IF v_bill.status = 'cancelled' THEN
    RETURN jsonb_build_object('ok', true, 'bill_id', v_bill.id, 'status', 'cancelled', 'replay', true);
  END IF;
  IF v_bill.paid_paise > 0 OR EXISTS (SELECT 1 FROM public.agency_vendor_payments p WHERE p.bill_id = v_bill.id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'bill_has_payments');
  END IF;

  UPDATE public.agency_vendor_bills
  SET status = 'cancelled', updated_at = now()
  WHERE id = v_bill.id;

  RETURN jsonb_build_object('ok', true, 'bill_id', v_bill.id, 'status', 'cancelled', 'replay', false);
END;
$$;

-- ---------------------------------------------------------------------------
-- agency_vendor_payment_record: idempotent on (agency, key); refuses overpayment; updates the bill in one transaction.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_vendor_payment_record(
  p_bill_id uuid,
  p_amount_paise bigint,
  p_paid_on date,
  p_mode text,
  p_reference text,
  p_idempotency_key text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agency_id uuid;
  v_key text;
  v_reference text;
  v_existing public.agency_vendor_payments%ROWTYPE;
  v_bill public.agency_vendor_bills%ROWTYPE;
  v_outstanding bigint;
  v_new_paid bigint;
  v_new_status text;
  v_id uuid;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['dispatcher', 'fleet_manager', 'finance', 'viewer']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  IF v_agency_id NOT IN (SELECT public.agency_caller_agencies(ARRAY['finance']::text[])) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'forbidden_scope');
  END IF;

  v_key := btrim(coalesce(p_idempotency_key, ''));
  IF v_key = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'idempotency_key_required');
  END IF;

  v_reference := nullif(btrim(coalesce(p_reference, '')), '');

  PERFORM pg_advisory_xact_lock(hashtextextended(v_agency_id::text || ':vpay:' || v_key, 0));

  SELECT * INTO v_existing
  FROM public.agency_vendor_payments
  WHERE agency_id = v_agency_id AND idempotency_key = v_key;

  IF FOUND THEN
    IF v_existing.bill_id = p_bill_id
       AND v_existing.amount_paise = p_amount_paise
       AND v_existing.paid_on = p_paid_on
       AND v_existing.mode = p_mode
       AND v_existing.reference IS NOT DISTINCT FROM v_reference THEN
      SELECT * INTO v_bill FROM public.agency_vendor_bills WHERE id = v_existing.bill_id;
      RETURN jsonb_build_object(
        'ok', true, 'payment_id', v_existing.id, 'bill_id', v_bill.id, 'bill_status', v_bill.status,
        'balance_paise', v_bill.amount_paise - v_bill.paid_paise, 'replay', true
      );
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'idempotency_key_reused');
  END IF;

  SELECT * INTO v_bill
  FROM public.agency_vendor_bills
  WHERE id = p_bill_id AND agency_id = v_agency_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'bill_not_found');
  END IF;
  IF v_bill.status = 'cancelled' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'bill_cancelled');
  END IF;
  IF p_mode IS NULL OR p_mode NOT IN ('cash', 'bank', 'upi') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_mode');
  END IF;
  IF v_reference IS NOT NULL AND char_length(v_reference) > 100 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'reference_too_long');
  END IF;
  IF p_amount_paise IS NULL OR p_amount_paise <= 0 OR p_amount_paise > 10000000000 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_amount');
  END IF;
  IF p_paid_on IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_date');
  END IF;
  IF p_paid_on > (now() AT TIME ZONE 'Asia/Kolkata')::date THEN
    RETURN jsonb_build_object('ok', false, 'error', 'future_date');
  END IF;
  IF p_paid_on < ((now() AT TIME ZONE 'Asia/Kolkata')::date - INTERVAL '5 years')::date THEN
    RETURN jsonb_build_object('ok', false, 'error', 'date_too_old');
  END IF;

  v_outstanding := v_bill.amount_paise - v_bill.paid_paise;
  IF p_amount_paise > v_outstanding THEN
    RETURN jsonb_build_object('ok', false, 'error', 'overpayment', 'outstanding_paise', v_outstanding);
  END IF;

  INSERT INTO public.agency_vendor_payments (agency_id, bill_id, amount_paise, paid_on, mode, reference, idempotency_key, created_by)
  VALUES (v_agency_id, v_bill.id, p_amount_paise, p_paid_on, p_mode, v_reference, v_key, auth.uid())
  RETURNING id INTO v_id;

  v_new_paid := v_bill.paid_paise + p_amount_paise;
  v_new_status := CASE WHEN v_new_paid = v_bill.amount_paise THEN 'paid' ELSE 'part_paid' END;

  UPDATE public.agency_vendor_bills
  SET paid_paise = v_new_paid, status = v_new_status, updated_at = now()
  WHERE id = v_bill.id;

  RETURN jsonb_build_object(
    'ok', true, 'payment_id', v_id, 'bill_id', v_bill.id, 'bill_status', v_new_status,
    'balance_paise', v_bill.amount_paise - v_new_paid, 'replay', false
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- agency_driver_advance_give: the driver must hold an ACTIVE employment with this agency.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_driver_advance_give(
  p_driver_id uuid,
  p_amount_paise bigint,
  p_given_on date,
  p_reason text,
  p_idempotency_key text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agency_id uuid;
  v_key text;
  v_reason text;
  v_existing public.agency_driver_advances%ROWTYPE;
  v_id uuid;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['dispatcher', 'fleet_manager', 'finance', 'viewer']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  IF v_agency_id NOT IN (SELECT public.agency_caller_agencies(ARRAY['finance']::text[])) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'forbidden_scope');
  END IF;

  v_key := btrim(coalesce(p_idempotency_key, ''));
  IF v_key = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'idempotency_key_required');
  END IF;

  v_reason := nullif(btrim(coalesce(p_reason, '')), '');

  PERFORM pg_advisory_xact_lock(hashtextextended(v_agency_id::text || ':dadv:' || v_key, 0));

  SELECT * INTO v_existing
  FROM public.agency_driver_advances
  WHERE agency_id = v_agency_id AND idempotency_key = v_key;

  IF FOUND THEN
    IF v_existing.driver_id = p_driver_id
       AND v_existing.amount_paise = p_amount_paise
       AND v_existing.given_on = p_given_on
       AND v_existing.reason IS NOT DISTINCT FROM v_reason THEN
      RETURN jsonb_build_object('ok', true, 'advance_id', v_existing.id, 'replay', true);
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'idempotency_key_reused');
  END IF;

  IF p_driver_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.agency_driver_employment e
    WHERE e.agency_id = v_agency_id AND e.driver_id = p_driver_id AND e.status = 'active'
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'driver_not_employed');
  END IF;
  IF p_amount_paise IS NULL OR p_amount_paise <= 0 OR p_amount_paise > 10000000000 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_amount');
  END IF;
  IF p_given_on IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_date');
  END IF;
  IF p_given_on > (now() AT TIME ZONE 'Asia/Kolkata')::date THEN
    RETURN jsonb_build_object('ok', false, 'error', 'future_date');
  END IF;
  IF p_given_on < ((now() AT TIME ZONE 'Asia/Kolkata')::date - INTERVAL '5 years')::date THEN
    RETURN jsonb_build_object('ok', false, 'error', 'date_too_old');
  END IF;
  IF v_reason IS NOT NULL AND char_length(v_reason) > 300 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'reason_too_long');
  END IF;

  INSERT INTO public.agency_driver_advances (agency_id, driver_id, amount_paise, given_on, reason, idempotency_key, created_by)
  VALUES (v_agency_id, p_driver_id, p_amount_paise, p_given_on, v_reason, v_key, auth.uid())
  RETURNING id INTO v_id;

  RETURN jsonb_build_object('ok', true, 'advance_id', v_id, 'replay', false);
END;
$$;

-- ---------------------------------------------------------------------------
-- agency_driver_advance_recover: manual recovery only (not linked to payroll). Idempotent on (agency, key).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_driver_advance_recover(
  p_advance_id uuid,
  p_amount_paise bigint,
  p_recovered_on date,
  p_note text,
  p_idempotency_key text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agency_id uuid;
  v_key text;
  v_note text;
  v_existing public.agency_driver_advance_recoveries%ROWTYPE;
  v_advance public.agency_driver_advances%ROWTYPE;
  v_outstanding bigint;
  v_new_recovered bigint;
  v_id uuid;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['dispatcher', 'fleet_manager', 'finance', 'viewer']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  IF v_agency_id NOT IN (SELECT public.agency_caller_agencies(ARRAY['finance']::text[])) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'forbidden_scope');
  END IF;

  v_key := btrim(coalesce(p_idempotency_key, ''));
  IF v_key = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'idempotency_key_required');
  END IF;

  v_note := nullif(btrim(coalesce(p_note, '')), '');

  PERFORM pg_advisory_xact_lock(hashtextextended(v_agency_id::text || ':drec:' || v_key, 0));

  SELECT * INTO v_existing
  FROM public.agency_driver_advance_recoveries
  WHERE agency_id = v_agency_id AND idempotency_key = v_key;

  IF FOUND THEN
    IF v_existing.advance_id = p_advance_id
       AND v_existing.amount_paise = p_amount_paise
       AND v_existing.recovered_on = p_recovered_on
       AND v_existing.note IS NOT DISTINCT FROM v_note THEN
      SELECT * INTO v_advance FROM public.agency_driver_advances WHERE id = v_existing.advance_id;
      RETURN jsonb_build_object(
        'ok', true, 'recovery_id', v_existing.id, 'advance_id', v_advance.id, 'advance_status', v_advance.status,
        'outstanding_paise', v_advance.amount_paise - v_advance.recovered_paise, 'replay', true
      );
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'idempotency_key_reused');
  END IF;

  SELECT * INTO v_advance
  FROM public.agency_driver_advances
  WHERE id = p_advance_id AND agency_id = v_agency_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'advance_not_found');
  END IF;
  IF v_advance.status = 'cancelled' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'advance_cancelled');
  END IF;
  IF p_amount_paise IS NULL OR p_amount_paise <= 0 OR p_amount_paise > 10000000000 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_amount');
  END IF;
  IF p_recovered_on IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_date');
  END IF;
  IF p_recovered_on > (now() AT TIME ZONE 'Asia/Kolkata')::date THEN
    RETURN jsonb_build_object('ok', false, 'error', 'future_date');
  END IF;
  IF p_recovered_on < ((now() AT TIME ZONE 'Asia/Kolkata')::date - INTERVAL '5 years')::date THEN
    RETURN jsonb_build_object('ok', false, 'error', 'date_too_old');
  END IF;
  IF v_note IS NOT NULL AND char_length(v_note) > 300 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'note_too_long');
  END IF;

  v_outstanding := v_advance.amount_paise - v_advance.recovered_paise;
  IF p_amount_paise > v_outstanding THEN
    RETURN jsonb_build_object('ok', false, 'error', 'over_recovery', 'outstanding_paise', v_outstanding);
  END IF;

  INSERT INTO public.agency_driver_advance_recoveries (agency_id, advance_id, amount_paise, recovered_on, note, idempotency_key, created_by)
  VALUES (v_agency_id, v_advance.id, p_amount_paise, p_recovered_on, v_note, v_key, auth.uid())
  RETURNING id INTO v_id;

  v_new_recovered := v_advance.recovered_paise + p_amount_paise;

  UPDATE public.agency_driver_advances
  SET recovered_paise = v_new_recovered,
      status = CASE WHEN v_new_recovered = v_advance.amount_paise THEN 'recovered' ELSE 'open' END,
      updated_at = now()
  WHERE id = v_advance.id;

  RETURN jsonb_build_object(
    'ok', true, 'recovery_id', v_id, 'advance_id', v_advance.id,
    'advance_status', CASE WHEN v_new_recovered = v_advance.amount_paise THEN 'recovered' ELSE 'open' END,
    'outstanding_paise', v_advance.amount_paise - v_new_recovered, 'replay', false
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- agency_driver_advance_cancel: only while nothing has been recovered. Repeating it on a cancelled advance is ok.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_driver_advance_cancel(p_advance_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agency_id uuid;
  v_advance public.agency_driver_advances%ROWTYPE;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['dispatcher', 'fleet_manager', 'finance', 'viewer']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  IF v_agency_id NOT IN (SELECT public.agency_caller_agencies(ARRAY['finance']::text[])) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'forbidden_scope');
  END IF;

  SELECT * INTO v_advance
  FROM public.agency_driver_advances
  WHERE id = p_advance_id AND agency_id = v_agency_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'advance_not_found');
  END IF;
  IF v_advance.status = 'cancelled' THEN
    RETURN jsonb_build_object('ok', true, 'advance_id', v_advance.id, 'status', 'cancelled', 'replay', true);
  END IF;
  IF v_advance.recovered_paise > 0 OR EXISTS (
    SELECT 1 FROM public.agency_driver_advance_recoveries r WHERE r.advance_id = v_advance.id
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'advance_has_recoveries');
  END IF;

  UPDATE public.agency_driver_advances
  SET status = 'cancelled', updated_at = now()
  WHERE id = v_advance.id;

  RETURN jsonb_build_object('ok', true, 'advance_id', v_advance.id, 'status', 'cancelled', 'replay', false);
END;
$$;

REVOKE ALL ON FUNCTION public.agency_vendor_save(uuid, text, text, text, integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.agency_vendor_bill_create(uuid, uuid, text, date, bigint, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.agency_vendor_bill_cancel(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.agency_vendor_payment_record(uuid, bigint, date, text, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.agency_driver_advance_give(uuid, bigint, date, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.agency_driver_advance_recover(uuid, bigint, date, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.agency_driver_advance_cancel(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_vendor_save(uuid, text, text, text, integer) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.agency_vendor_bill_create(uuid, uuid, text, date, bigint, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.agency_vendor_bill_cancel(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.agency_vendor_payment_record(uuid, bigint, date, text, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.agency_driver_advance_give(uuid, bigint, date, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.agency_driver_advance_recover(uuid, bigint, date, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.agency_driver_advance_cancel(uuid) TO authenticated, service_role;
