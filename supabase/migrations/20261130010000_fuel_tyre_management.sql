-- TO-150: agency fuel logs and tyre management (fleet care).
--
-- Tables: agency_fuel_logs (one row per fuel fill, odometer strictly increasing per truck),
-- agency_tyres (one row per tyre; the current fit (truck_id, position) lives on the row),
-- agency_tyre_events (append-only history: fit, rotate, remove, puncture, retread).
-- Money columns are INR rupees numeric(12,2); the expenses tables keep paise (bigint) because
-- their columns were pinned that way. Fuel price per litre needs fractional paise, hence rupees.
--
-- Writes happen ONLY through SECURITY DEFINER commands that take no agency id (the agency comes
-- from auth.uid() via resolve_caller_agency_for_scopes). Write scopes: owner, fleet_manager and
-- finance (the expenses pattern). Read scopes: dispatcher, fleet_manager, finance, viewer. Drivers
-- read nothing. Every write command is guarded by agency_subscription_assert(..., 'record_add', 0)
-- after scope resolution (enforcement is off by default, so behaviour is unchanged until enabled).
--
-- Enforced by the database, not just by the commands:
--   * agency_fuel_logs and agency_tyre_events are append-only for every role (service_role included).
--     Only FK cascades (pg_trigger_depth() > 1) may remove rows, and only created_by may be nulled.
--   * agency_tyres changes only through the commands (never by service_role directly).
--   * Odometer per truck strictly increases for fuel logs (BEFORE INSERT backstop, commands pre-check).
--   * Odometer per tyre never decreases across its events (BEFORE INSERT backstop).
--   * A tyre is fitted on at most one truck at a time (one truck_id column per tyre) and one tyre
--     occupies a given position on a truck (partial unique index on fitted tyres).
--   * A retired tyre cannot be fitted; a fitted tyre cannot be fitted again (BEFORE INSERT state
--     guard on agency_tyre_events, under the tyre row lock).

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.agency_fuel_logs (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  agency_id UUID NOT NULL REFERENCES public.transport_agencies (id) ON DELETE CASCADE,
  truck_id UUID NOT NULL,
  filled_on DATE NOT NULL,
  litres NUMERIC(8, 2) NOT NULL CHECK (litres > 0 AND litres <= 1000),
  price_per_litre NUMERIC(10, 2) NOT NULL CHECK (price_per_litre >= 0 AND price_per_litre <= 10000),
  total_amount NUMERIC(12, 2) NOT NULL CHECK (total_amount >= 0 AND total_amount <= 10000000),
  odometer_km NUMERIC NOT NULL CHECK (odometer_km >= 0 AND odometer_km < 10000000),
  station TEXT CHECK (station IS NULL OR char_length(station) <= 120),
  payment_mode TEXT CHECK (payment_mode IS NULL OR payment_mode IN ('cash', 'card', 'upi', 'fleet_card', 'bank_transfer', 'credit', 'other')),
  receipt_ref TEXT CHECK (receipt_ref IS NULL OR char_length(receipt_ref) <= 60),
  idempotency_key TEXT NOT NULL CHECK (btrim(idempotency_key) <> ''),
  created_by UUID REFERENCES auth.users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT agency_fuel_logs_idem_key UNIQUE (agency_id, idempotency_key),
  CONSTRAINT agency_fuel_logs_id_agency_key UNIQUE (id, agency_id),
  CONSTRAINT agency_fuel_logs_truck_agency_fkey FOREIGN KEY (truck_id, agency_id)
    REFERENCES public.agency_trucks (id, agency_id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS public.agency_tyres (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  agency_id UUID NOT NULL REFERENCES public.transport_agencies (id) ON DELETE CASCADE,
  serial_no TEXT NOT NULL CHECK (btrim(serial_no) <> '' AND char_length(serial_no) <= 50),
  brand TEXT NOT NULL CHECK (btrim(brand) <> '' AND char_length(brand) <= 60),
  size TEXT NOT NULL CHECK (btrim(size) <> '' AND char_length(size) <= 30),
  purchase_date DATE NOT NULL,
  cost NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (cost >= 0 AND cost <= 10000000),
  status TEXT NOT NULL DEFAULT 'stock' CHECK (status IN ('stock', 'fitted', 'retired')),
  truck_id UUID,
  position TEXT CHECK (position IS NULL OR (btrim(position) <> '' AND char_length(position) <= 20)),
  idempotency_key TEXT NOT NULL CHECK (btrim(idempotency_key) <> ''),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by UUID REFERENCES auth.users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT agency_tyres_serial_key UNIQUE (agency_id, serial_no),
  CONSTRAINT agency_tyres_idem_key UNIQUE (agency_id, idempotency_key),
  CONSTRAINT agency_tyres_id_agency_key UNIQUE (id, agency_id),
  CONSTRAINT agency_tyres_truck_agency_fkey FOREIGN KEY (truck_id, agency_id)
    REFERENCES public.agency_trucks (id, agency_id) ON DELETE RESTRICT,
  CONSTRAINT agency_tyres_state_check CHECK (
    (status = 'fitted' AND truck_id IS NOT NULL AND position IS NOT NULL)
    OR (status IN ('stock', 'retired') AND truck_id IS NULL AND position IS NULL)
  )
);

-- One tyre per (truck, position) while fitted.
CREATE UNIQUE INDEX IF NOT EXISTS agency_tyres_fitted_position_key ON public.agency_tyres (truck_id, position) WHERE status = 'fitted';

CREATE TABLE IF NOT EXISTS public.agency_tyre_events (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  agency_id UUID NOT NULL REFERENCES public.transport_agencies (id) ON DELETE CASCADE,
  tyre_id UUID NOT NULL,
  truck_id UUID,
  event TEXT NOT NULL CHECK (event IN ('fit', 'rotate', 'remove', 'puncture', 'retread')),
  position TEXT CHECK (position IS NULL OR (btrim(position) <> '' AND char_length(position) <= 20)),
  odometer_km NUMERIC CHECK (odometer_km IS NULL OR (odometer_km >= 0 AND odometer_km < 10000000)),
  event_on DATE NOT NULL,
  notes TEXT CHECK (notes IS NULL OR char_length(notes) <= 300),
  idempotency_key TEXT NOT NULL CHECK (btrim(idempotency_key) <> ''),
  created_by UUID REFERENCES auth.users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT agency_tyre_events_idem_key UNIQUE (agency_id, idempotency_key),
  CONSTRAINT agency_tyre_events_tyre_agency_fkey FOREIGN KEY (tyre_id, agency_id)
    REFERENCES public.agency_tyres (id, agency_id) ON DELETE CASCADE,
  CONSTRAINT agency_tyre_events_truck_agency_fkey FOREIGN KEY (truck_id, agency_id)
    REFERENCES public.agency_trucks (id, agency_id) ON DELETE RESTRICT,
  CONSTRAINT agency_tyre_events_truck_rule CHECK (
    (event = 'retread' AND truck_id IS NULL) OR (event <> 'retread' AND truck_id IS NOT NULL)
  ),
  CONSTRAINT agency_tyre_events_odometer_rule CHECK (event = 'retread' OR odometer_km IS NOT NULL),
  CONSTRAINT agency_tyre_events_position_rule CHECK (event NOT IN ('fit', 'rotate') OR position IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS agency_fuel_logs_by_truck ON public.agency_fuel_logs (truck_id, odometer_km);
CREATE INDEX IF NOT EXISTS agency_fuel_logs_by_date ON public.agency_fuel_logs (agency_id, filled_on);
CREATE INDEX IF NOT EXISTS agency_tyres_by_status ON public.agency_tyres (agency_id, status);
CREATE INDEX IF NOT EXISTS agency_tyre_events_by_tyre ON public.agency_tyre_events (tyre_id, event_on);
CREATE INDEX IF NOT EXISTS agency_tyre_events_by_truck ON public.agency_tyre_events (truck_id) WHERE truck_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Row level security: read for every active staff scope, nothing for anon or other agencies.
-- ---------------------------------------------------------------------------
ALTER TABLE public.agency_fuel_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agency_tyres ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agency_tyre_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS agency_fuel_logs_select ON public.agency_fuel_logs;
CREATE POLICY agency_fuel_logs_select ON public.agency_fuel_logs
  FOR SELECT TO authenticated
  USING (agency_id IN (SELECT public.agency_caller_agencies(ARRAY['dispatcher', 'fleet_manager', 'finance', 'viewer']::text[])));

DROP POLICY IF EXISTS agency_tyres_select ON public.agency_tyres;
CREATE POLICY agency_tyres_select ON public.agency_tyres
  FOR SELECT TO authenticated
  USING (agency_id IN (SELECT public.agency_caller_agencies(ARRAY['dispatcher', 'fleet_manager', 'finance', 'viewer']::text[])));

DROP POLICY IF EXISTS agency_tyre_events_select ON public.agency_tyre_events;
CREATE POLICY agency_tyre_events_select ON public.agency_tyre_events
  FOR SELECT TO authenticated
  USING (agency_id IN (SELECT public.agency_caller_agencies(ARRAY['dispatcher', 'fleet_manager', 'finance', 'viewer']::text[])));

-- Least privilege: no PUBLIC, anon or direct authenticated writes. Commands run as the owner.
REVOKE ALL ON public.agency_fuel_logs, public.agency_tyres, public.agency_tyre_events FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.agency_fuel_logs, public.agency_tyres, public.agency_tyre_events TO authenticated;
GRANT ALL ON public.agency_fuel_logs, public.agency_tyres, public.agency_tyre_events TO service_role;

-- ---------------------------------------------------------------------------
-- Mutation guards
-- ---------------------------------------------------------------------------
-- Append-only (fuel logs, tyre events). Not role based, so service_role cannot bypass. A row can
-- leave or change only as the side effect of a foreign-key cascade (pg_trigger_depth() > 1), and
-- ON DELETE SET NULL on created_by is the only column change that is allowed that way.
CREATE OR REPLACE FUNCTION public.agency_fleet_append_only_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'agency_fleet_append_only: % is append-only', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
  END IF;
  IF pg_trigger_depth() > 1 THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    IF (to_jsonb(NEW) - 'created_by') = (to_jsonb(OLD) - 'created_by') THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'agency_fleet_append_only: % is append-only', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END;
$$;

-- Tyres change only through the commands (API roles, service_role included, are refused).
CREATE OR REPLACE FUNCTION public.agency_tyre_command_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'agency_tyres_command_only: tyres change only through commands' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1 THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'agency_tyres_command_only: tyres cannot be deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF current_user IN ('anon', 'authenticated', 'service_role', 'authenticator') THEN
    RAISE EXCEPTION 'agency_tyres_command_only: tyres change only through commands' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

-- Backstop for the odometer rule: strictly increasing per truck, at most 5,000 km per step.
CREATE OR REPLACE FUNCTION public.agency_fuel_log_odometer_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_previous numeric;
BEGIN
  SELECT max(f.odometer_km) INTO v_previous
  FROM public.agency_fuel_logs f
  WHERE f.truck_id = NEW.truck_id AND f.agency_id = NEW.agency_id;

  IF v_previous IS NOT NULL AND NEW.odometer_km <= v_previous THEN
    RAISE EXCEPTION 'agency_fuel_logs_odometer_not_increasing: odometer must increase per truck' USING ERRCODE = 'check_violation';
  END IF;
  IF v_previous IS NOT NULL AND NEW.odometer_km - v_previous > 5000 THEN
    RAISE EXCEPTION 'agency_fuel_logs_odometer_jump_too_large: odometer step above 5000 km' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

-- Backstop for the tyre rules, checked under the tyre row lock: a fit needs a tyre in stock,
-- rotate/remove/puncture need the tyre fitted on that truck, retread needs a tyre in stock,
-- and a tyre's odometer never goes back across its events.
CREATE OR REPLACE FUNCTION public.agency_tyre_event_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_tyre public.agency_tyres%ROWTYPE;
  v_last numeric;
BEGIN
  SELECT * INTO v_tyre
  FROM public.agency_tyres t
  WHERE t.id = NEW.tyre_id AND t.agency_id = NEW.agency_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'agency_tyre_events_tyre_not_found: tyre is not in this agency' USING ERRCODE = 'foreign_key_violation';
  END IF;

  IF NEW.event = 'fit' THEN
    IF v_tyre.status = 'retired' THEN
      RAISE EXCEPTION 'agency_tyre_events_tyre_retired: a retired tyre cannot be fitted' USING ERRCODE = 'check_violation';
    END IF;
    IF v_tyre.status <> 'stock' THEN
      RAISE EXCEPTION 'agency_tyre_events_tyre_already_fitted: tyre is already fitted' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.event IN ('rotate', 'remove', 'puncture') THEN
    IF v_tyre.status <> 'fitted' OR v_tyre.truck_id IS DISTINCT FROM NEW.truck_id THEN
      RAISE EXCEPTION 'agency_tyre_events_tyre_not_on_truck: tyre is not fitted on this truck' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.event = 'retread' THEN
    IF v_tyre.status <> 'stock' THEN
      RAISE EXCEPTION 'agency_tyre_events_tyre_not_in_stock: only a tyre in stock can be retreaded' USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  IF NEW.odometer_km IS NOT NULL THEN
    SELECT max(e.odometer_km) INTO v_last FROM public.agency_tyre_events e WHERE e.tyre_id = NEW.tyre_id;
    IF v_last IS NOT NULL AND NEW.odometer_km < v_last THEN
      RAISE EXCEPTION 'agency_tyre_events_odometer_before_last_event: odometer is below the last event' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.agency_fleet_append_only_guard() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.agency_tyre_command_guard() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.agency_fuel_log_odometer_guard() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.agency_tyre_event_guard() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS agency_fuel_logs_append_only ON public.agency_fuel_logs;
CREATE TRIGGER agency_fuel_logs_append_only BEFORE UPDATE OR DELETE ON public.agency_fuel_logs
  FOR EACH ROW EXECUTE FUNCTION public.agency_fleet_append_only_guard();
DROP TRIGGER IF EXISTS agency_fuel_logs_no_truncate ON public.agency_fuel_logs;
CREATE TRIGGER agency_fuel_logs_no_truncate BEFORE TRUNCATE ON public.agency_fuel_logs
  FOR EACH STATEMENT EXECUTE FUNCTION public.agency_fleet_append_only_guard();
DROP TRIGGER IF EXISTS agency_fuel_logs_odometer ON public.agency_fuel_logs;
CREATE TRIGGER agency_fuel_logs_odometer BEFORE INSERT ON public.agency_fuel_logs
  FOR EACH ROW EXECUTE FUNCTION public.agency_fuel_log_odometer_guard();

DROP TRIGGER IF EXISTS agency_tyre_events_append_only ON public.agency_tyre_events;
CREATE TRIGGER agency_tyre_events_append_only BEFORE UPDATE OR DELETE ON public.agency_tyre_events
  FOR EACH ROW EXECUTE FUNCTION public.agency_fleet_append_only_guard();
DROP TRIGGER IF EXISTS agency_tyre_events_no_truncate ON public.agency_tyre_events;
CREATE TRIGGER agency_tyre_events_no_truncate BEFORE TRUNCATE ON public.agency_tyre_events
  FOR EACH STATEMENT EXECUTE FUNCTION public.agency_fleet_append_only_guard();
DROP TRIGGER IF EXISTS agency_tyre_events_state ON public.agency_tyre_events;
CREATE TRIGGER agency_tyre_events_state BEFORE INSERT ON public.agency_tyre_events
  FOR EACH ROW EXECUTE FUNCTION public.agency_tyre_event_guard();

DROP TRIGGER IF EXISTS agency_tyres_command_only ON public.agency_tyres;
CREATE TRIGGER agency_tyres_command_only BEFORE UPDATE OR DELETE ON public.agency_tyres
  FOR EACH ROW EXECUTE FUNCTION public.agency_tyre_command_guard();
DROP TRIGGER IF EXISTS agency_tyres_no_truncate ON public.agency_tyres;
CREATE TRIGGER agency_tyres_no_truncate BEFORE TRUNCATE ON public.agency_tyres
  FOR EACH STATEMENT EXECUTE FUNCTION public.agency_tyre_command_guard();

-- ---------------------------------------------------------------------------
-- agency_fuel_log_record
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_fuel_log_record(
  p_truck_id uuid,
  p_filled_on date,
  p_litres numeric,
  p_price_per_litre numeric,
  p_total_amount numeric,
  p_odometer_km numeric,
  p_station text,
  p_payment_mode text,
  p_receipt_ref text,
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
  v_station text;
  v_receipt text;
  v_litres numeric;
  v_price numeric;
  v_total numeric;
  v_existing public.agency_fuel_logs%ROWTYPE;
  v_previous numeric;
  v_id uuid;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['dispatcher', 'fleet_manager', 'finance', 'viewer']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  IF v_agency_id NOT IN (SELECT public.agency_caller_agencies(ARRAY['fleet_manager', 'finance']::text[])) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'forbidden_scope');
  END IF;

  -- Subscription write guard (rulings B 1): after scope resolution, before any other check or write.
  PERFORM public.agency_subscription_assert(v_agency_id, 'record_add', 0);

  v_key := btrim(coalesce(p_idempotency_key, ''));
  IF v_key = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'idempotency_key_required');
  END IF;

  v_station := nullif(btrim(coalesce(p_station, '')), '');
  v_receipt := nullif(btrim(coalesce(p_receipt_ref, '')), '');
  v_litres := round(p_litres, 2);
  v_price := round(p_price_per_litre, 2);
  v_total := round(p_total_amount, 2);

  PERFORM pg_advisory_xact_lock(hashtextextended(v_agency_id::text || ':fuel:' || v_key, 0));

  SELECT * INTO v_existing
  FROM public.agency_fuel_logs
  WHERE agency_id = v_agency_id AND idempotency_key = v_key;

  IF FOUND THEN
    IF v_existing.truck_id IS NOT DISTINCT FROM p_truck_id
       AND v_existing.filled_on = p_filled_on
       AND v_existing.litres = v_litres
       AND v_existing.price_per_litre = v_price
       AND v_existing.total_amount = v_total
       AND v_existing.odometer_km = p_odometer_km
       AND v_existing.station IS NOT DISTINCT FROM v_station
       AND v_existing.payment_mode IS NOT DISTINCT FROM nullif(btrim(coalesce(p_payment_mode, '')), '')
       AND v_existing.receipt_ref IS NOT DISTINCT FROM v_receipt THEN
      RETURN jsonb_build_object('ok', true, 'log_id', v_existing.id, 'replay', true);
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'idempotency_key_reused');
  END IF;

  IF p_truck_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'truck_not_found');
  END IF;
  IF p_litres IS NULL OR p_litres = 'NaN' OR p_litres < 1 OR p_litres > 1000 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_litres');
  END IF;
  IF p_price_per_litre IS NULL OR p_price_per_litre = 'NaN' OR p_price_per_litre < 0 OR p_price_per_litre > 10000 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_price');
  END IF;
  IF p_total_amount IS NULL OR p_total_amount = 'NaN' OR p_total_amount < 0 OR p_total_amount > 10000000 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_amount');
  END IF;
  IF p_filled_on IS NULL OR p_filled_on > (now() AT TIME ZONE 'Asia/Kolkata')::date THEN
    RETURN jsonb_build_object('ok', false, 'error', 'future_date');
  END IF;
  IF p_filled_on < ((now() AT TIME ZONE 'Asia/Kolkata')::date - INTERVAL '5 years')::date THEN
    RETURN jsonb_build_object('ok', false, 'error', 'date_too_old');
  END IF;
  IF p_odometer_km IS NULL OR p_odometer_km = 'NaN' OR p_odometer_km < 0 OR p_odometer_km >= 10000000 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_odometer');
  END IF;
  IF v_station IS NOT NULL AND char_length(v_station) > 120 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'station_too_long');
  END IF;
  IF v_receipt IS NOT NULL AND char_length(v_receipt) > 60 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'receipt_too_long');
  END IF;
  IF nullif(btrim(coalesce(p_payment_mode, '')), '') IS NOT NULL
     AND nullif(btrim(p_payment_mode), '') NOT IN ('cash', 'card', 'upi', 'fleet_card', 'bank_transfer', 'credit', 'other') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_payment_mode');
  END IF;

  -- Lock the truck row so concurrent fuel logs cannot both pass the odometer check.
  PERFORM 1 FROM public.agency_trucks t
  WHERE t.id = p_truck_id AND t.agency_id = v_agency_id
  FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'truck_not_found');
  END IF;

  SELECT max(f.odometer_km) INTO v_previous
  FROM public.agency_fuel_logs f
  WHERE f.truck_id = p_truck_id AND f.agency_id = v_agency_id;

  IF v_previous IS NOT NULL AND p_odometer_km <= v_previous THEN
    RETURN jsonb_build_object('ok', false, 'error', 'odometer_not_increasing', 'previous_km', v_previous);
  END IF;
  IF v_previous IS NOT NULL AND p_odometer_km - v_previous > 5000 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'odometer_jump_too_large', 'previous_km', v_previous);
  END IF;

  INSERT INTO public.agency_fuel_logs (agency_id, truck_id, filled_on, litres, price_per_litre, total_amount, odometer_km, station, payment_mode, receipt_ref, idempotency_key, created_by)
  VALUES (v_agency_id, p_truck_id, p_filled_on, v_litres, v_price, v_total, p_odometer_km, v_station, nullif(btrim(coalesce(p_payment_mode, '')), ''), v_receipt, v_key, auth.uid())
  RETURNING id INTO v_id;

  RETURN jsonb_build_object('ok', true, 'log_id', v_id, 'replay', false);
END;
$$;

-- ---------------------------------------------------------------------------
-- agency_tyre_add
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_tyre_add(
  p_serial_no text,
  p_brand text,
  p_size text,
  p_purchase_date date,
  p_cost numeric,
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
  v_serial text;
  v_brand text;
  v_size text;
  v_existing public.agency_tyres%ROWTYPE;
  v_id uuid;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['dispatcher', 'fleet_manager', 'finance', 'viewer']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  IF v_agency_id NOT IN (SELECT public.agency_caller_agencies(ARRAY['fleet_manager', 'finance']::text[])) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'forbidden_scope');
  END IF;

  -- Subscription write guard (rulings B 1): after scope resolution, before any other check or write.
  PERFORM public.agency_subscription_assert(v_agency_id, 'record_add', 0);

  v_key := btrim(coalesce(p_idempotency_key, ''));
  IF v_key = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'idempotency_key_required');
  END IF;

  v_serial := btrim(coalesce(p_serial_no, ''));
  v_brand := btrim(coalesce(p_brand, ''));
  v_size := btrim(coalesce(p_size, ''));

  PERFORM pg_advisory_xact_lock(hashtextextended(v_agency_id::text || ':tyre:' || v_key, 0));

  SELECT * INTO v_existing
  FROM public.agency_tyres
  WHERE agency_id = v_agency_id AND idempotency_key = v_key;

  IF FOUND THEN
    IF v_existing.serial_no = v_serial
       AND v_existing.brand = v_brand
       AND v_existing.size = v_size
       AND v_existing.purchase_date = p_purchase_date
       AND v_existing.cost = round(p_cost, 2) THEN
      RETURN jsonb_build_object('ok', true, 'tyre_id', v_existing.id, 'replay', true);
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'idempotency_key_reused');
  END IF;

  IF v_serial = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'serial_required');
  END IF;
  IF char_length(v_serial) > 50 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'serial_too_long');
  END IF;
  IF v_brand = '' OR char_length(v_brand) > 60 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'brand_required');
  END IF;
  IF v_size = '' OR char_length(v_size) > 30 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'size_required');
  END IF;
  IF p_cost IS NULL OR p_cost = 'NaN' OR p_cost < 0 OR p_cost > 10000000 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_amount');
  END IF;
  IF p_purchase_date IS NULL OR p_purchase_date > (now() AT TIME ZONE 'Asia/Kolkata')::date THEN
    RETURN jsonb_build_object('ok', false, 'error', 'future_date');
  END IF;
  IF p_purchase_date < ((now() AT TIME ZONE 'Asia/Kolkata')::date - INTERVAL '5 years')::date THEN
    RETURN jsonb_build_object('ok', false, 'error', 'date_too_old');
  END IF;
  IF EXISTS (SELECT 1 FROM public.agency_tyres t WHERE t.agency_id = v_agency_id AND t.serial_no = v_serial) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'serial_exists');
  END IF;

  INSERT INTO public.agency_tyres (agency_id, serial_no, brand, size, purchase_date, cost, status, idempotency_key, created_by)
  VALUES (v_agency_id, v_serial, v_brand, v_size, p_purchase_date, round(p_cost, 2), 'stock', v_key, auth.uid())
  RETURNING id INTO v_id;

  RETURN jsonb_build_object('ok', true, 'tyre_id', v_id, 'replay', false);
END;
$$;

-- ---------------------------------------------------------------------------
-- agency_tyre_event_record (fit, rotate, remove, puncture, retread)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_tyre_event_record(
  p_tyre_id uuid,
  p_event text,
  p_truck_id uuid,
  p_position text,
  p_odometer_km numeric,
  p_event_on date,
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
  v_pos text;
  v_notes text;
  v_truck uuid;
  v_tyre public.agency_tyres%ROWTYPE;
  v_existing public.agency_tyre_events%ROWTYPE;
  v_last numeric;
  v_status text;
  v_event_pos text;
  v_id uuid;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['dispatcher', 'fleet_manager', 'finance', 'viewer']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  IF v_agency_id NOT IN (SELECT public.agency_caller_agencies(ARRAY['fleet_manager', 'finance']::text[])) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'forbidden_scope');
  END IF;

  -- Subscription write guard (rulings B 1): after scope resolution, before any other check or write.
  PERFORM public.agency_subscription_assert(v_agency_id, 'record_add', 0);

  v_key := btrim(coalesce(p_idempotency_key, ''));
  IF v_key = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'idempotency_key_required');
  END IF;

  v_pos := nullif(btrim(coalesce(p_position, '')), '');
  v_notes := nullif(btrim(coalesce(p_notes, '')), '');

  PERFORM pg_advisory_xact_lock(hashtextextended(v_agency_id::text || ':tyreevt:' || v_key, 0));

  SELECT * INTO v_existing
  FROM public.agency_tyre_events
  WHERE agency_id = v_agency_id AND idempotency_key = v_key;

  IF FOUND THEN
    SELECT t.status INTO v_status FROM public.agency_tyres t WHERE t.id = v_existing.tyre_id;
    IF v_existing.tyre_id = p_tyre_id
       AND v_existing.event = p_event
       AND v_existing.truck_id IS NOT DISTINCT FROM (CASE WHEN p_event = 'retread' THEN NULL ELSE p_truck_id END)
       AND v_existing.position IS NOT DISTINCT FROM (CASE WHEN p_event IN ('fit', 'rotate') THEN v_pos ELSE v_existing.position END)
       AND v_existing.odometer_km IS NOT DISTINCT FROM p_odometer_km
       AND v_existing.event_on = p_event_on
       AND v_existing.notes IS NOT DISTINCT FROM v_notes THEN
      RETURN jsonb_build_object('ok', true, 'event_id', v_existing.id, 'replay', true, 'status', v_status);
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'idempotency_key_reused');
  END IF;

  IF p_event IS NULL OR p_event NOT IN ('fit', 'rotate', 'remove', 'puncture', 'retread') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_event');
  END IF;
  IF p_event_on IS NULL OR p_event_on > (now() AT TIME ZONE 'Asia/Kolkata')::date THEN
    RETURN jsonb_build_object('ok', false, 'error', 'future_date');
  END IF;
  IF p_event_on < ((now() AT TIME ZONE 'Asia/Kolkata')::date - INTERVAL '5 years')::date THEN
    RETURN jsonb_build_object('ok', false, 'error', 'date_too_old');
  END IF;
  IF v_notes IS NOT NULL AND char_length(v_notes) > 300 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'notes_too_long');
  END IF;
  IF v_pos IS NOT NULL AND char_length(v_pos) > 20 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'position_too_long');
  END IF;
  IF p_event IN ('fit', 'rotate') AND v_pos IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'position_required');
  END IF;
  IF p_odometer_km IS NOT NULL AND (p_odometer_km = 'NaN' OR p_odometer_km < 0 OR p_odometer_km >= 10000000) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_odometer');
  END IF;
  IF p_event <> 'retread' AND (p_odometer_km IS NULL) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_odometer');
  END IF;

  SELECT * INTO v_tyre
  FROM public.agency_tyres t
  WHERE t.id = p_tyre_id AND t.agency_id = v_agency_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'tyre_not_found');
  END IF;

  IF p_event = 'retread' THEN
    v_truck := NULL;
  ELSE
    IF p_truck_id IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'error', 'truck_required');
    END IF;
    PERFORM 1 FROM public.agency_trucks t
    WHERE t.id = p_truck_id AND t.agency_id = v_agency_id
    FOR NO KEY UPDATE;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'error', 'truck_not_found');
    END IF;
    v_truck := p_truck_id;
  END IF;

  -- State rules, checked before any write (the BEFORE INSERT trigger repeats them as a backstop).
  IF p_event = 'fit' THEN
    IF v_tyre.status = 'retired' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'tyre_retired');
    END IF;
    IF v_tyre.status <> 'stock' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'tyre_already_fitted');
    END IF;
  ELSIF p_event IN ('rotate', 'remove', 'puncture') THEN
    IF v_tyre.status <> 'fitted' OR v_tyre.truck_id IS DISTINCT FROM v_truck THEN
      RETURN jsonb_build_object('ok', false, 'error', 'tyre_not_on_truck');
    END IF;
  ELSIF p_event = 'retread' THEN
    IF v_tyre.status = 'retired' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'tyre_retired');
    END IF;
    IF v_tyre.status <> 'stock' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'tyre_not_in_stock');
    END IF;
  END IF;

  IF p_event IN ('fit', 'rotate') THEN
    IF EXISTS (
      SELECT 1 FROM public.agency_tyres t
      WHERE t.agency_id = v_agency_id AND t.truck_id = v_truck AND t.position = v_pos AND t.status = 'fitted' AND t.id <> v_tyre.id
    ) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'position_occupied');
    END IF;
  END IF;

  IF p_odometer_km IS NOT NULL THEN
    SELECT max(e.odometer_km) INTO v_last FROM public.agency_tyre_events e WHERE e.tyre_id = v_tyre.id;
    IF v_last IS NOT NULL AND p_odometer_km < v_last THEN
      RETURN jsonb_build_object('ok', false, 'error', 'odometer_before_last_event', 'last_km', v_last);
    END IF;
  END IF;

  v_event_pos := CASE
    WHEN p_event IN ('fit', 'rotate') THEN v_pos
    WHEN p_event = 'retread' THEN NULL
    ELSE v_tyre.position
  END;

  INSERT INTO public.agency_tyre_events (agency_id, tyre_id, truck_id, event, position, odometer_km, event_on, notes, idempotency_key, created_by)
  VALUES (v_agency_id, v_tyre.id, v_truck, p_event, v_event_pos, p_odometer_km, p_event_on, v_notes, v_key, auth.uid())
  RETURNING id INTO v_id;

  IF p_event = 'fit' THEN
    UPDATE public.agency_tyres
    SET status = 'fitted', truck_id = v_truck, position = v_pos, version = version + 1, updated_at = now()
    WHERE id = v_tyre.id;
    v_status := 'fitted';
  ELSIF p_event = 'rotate' THEN
    UPDATE public.agency_tyres
    SET position = v_pos, version = version + 1, updated_at = now()
    WHERE id = v_tyre.id;
    v_status := 'fitted';
  ELSIF p_event = 'remove' THEN
    UPDATE public.agency_tyres
    SET status = 'stock', truck_id = NULL, position = NULL, version = version + 1, updated_at = now()
    WHERE id = v_tyre.id;
    v_status := 'stock';
  ELSE
    v_status := v_tyre.status;
  END IF;

  RETURN jsonb_build_object('ok', true, 'event_id', v_id, 'replay', false, 'status', v_status);
END;
$$;

-- ---------------------------------------------------------------------------
-- agency_tyre_retire (only a tyre in stock can be retired; repeating it is a no-op)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_tyre_retire(
  p_tyre_id uuid,
  p_expected_version integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agency_id uuid;
  v_tyre public.agency_tyres%ROWTYPE;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['dispatcher', 'fleet_manager', 'finance', 'viewer']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  IF v_agency_id NOT IN (SELECT public.agency_caller_agencies(ARRAY['fleet_manager', 'finance']::text[])) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'forbidden_scope');
  END IF;

  -- Subscription write guard (rulings B 1): after scope resolution, before any other check or write.
  PERFORM public.agency_subscription_assert(v_agency_id, 'record_add', 0);

  SELECT * INTO v_tyre
  FROM public.agency_tyres t
  WHERE t.id = p_tyre_id AND t.agency_id = v_agency_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'tyre_not_found');
  END IF;

  IF v_tyre.status = 'retired' THEN
    RETURN jsonb_build_object('ok', true, 'replay', true, 'version', v_tyre.version);
  END IF;
  IF v_tyre.status = 'fitted' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'tyre_fitted');
  END IF;
  IF p_expected_version IS NULL OR v_tyre.version <> p_expected_version THEN
    RETURN jsonb_build_object('ok', false, 'error', 'version_conflict', 'current_version', v_tyre.version);
  END IF;

  UPDATE public.agency_tyres
  SET status = 'retired', version = version + 1, updated_at = now()
  WHERE id = v_tyre.id;

  RETURN jsonb_build_object('ok', true, 'replay', false, 'version', v_tyre.version + 1);
END;
$$;

REVOKE ALL ON FUNCTION public.agency_fuel_log_record(uuid, date, numeric, numeric, numeric, numeric, text, text, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.agency_tyre_add(text, text, text, date, numeric, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.agency_tyre_event_record(uuid, text, uuid, text, numeric, date, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.agency_tyre_retire(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_fuel_log_record(uuid, date, numeric, numeric, numeric, numeric, text, text, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.agency_tyre_add(text, text, text, date, numeric, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.agency_tyre_event_record(uuid, text, uuid, text, numeric, date, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.agency_tyre_retire(uuid, integer) TO authenticated, service_role;
