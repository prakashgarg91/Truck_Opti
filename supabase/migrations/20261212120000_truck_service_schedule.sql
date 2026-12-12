-- #137 Preventive maintenance: a service schedule per truck.
--
-- Each truck can carry a service interval in km and/or months, plus the date and odometer of its last
-- service. The app works out "service due soon / overdue" from these and the latest odometer reading in
-- agency_fuel_logs. Additive only: four nullable columns with range checks, and one narrow command RPC
-- (same shape as agency_vehicle_set_payload) for the owner, a dispatcher or a fleet manager.

ALTER TABLE public.agency_trucks
  ADD COLUMN IF NOT EXISTS service_interval_km integer,
  ADD COLUMN IF NOT EXISTS service_interval_months smallint,
  ADD COLUMN IF NOT EXISTS last_service_on date,
  ADD COLUMN IF NOT EXISTS last_service_km integer;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agency_trucks_service_interval_km_range') THEN
    ALTER TABLE public.agency_trucks ADD CONSTRAINT agency_trucks_service_interval_km_range
      CHECK (service_interval_km IS NULL OR service_interval_km BETWEEN 500 AND 200000);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agency_trucks_service_interval_months_range') THEN
    ALTER TABLE public.agency_trucks ADD CONSTRAINT agency_trucks_service_interval_months_range
      CHECK (service_interval_months IS NULL OR service_interval_months BETWEEN 1 AND 36);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agency_trucks_last_service_km_range') THEN
    ALTER TABLE public.agency_trucks ADD CONSTRAINT agency_trucks_last_service_km_range
      CHECK (last_service_km IS NULL OR last_service_km BETWEEN 0 AND 5000000);
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.agency_vehicle_set_service(
  p_vehicle_id uuid,
  p_expected_version integer,
  p_interval_km integer,
  p_interval_months integer,
  p_last_service_on date,
  p_last_service_km integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agency_id uuid;
  v_updated public.agency_trucks%ROWTYPE;
  v_current_version integer;
  v_today date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['dispatcher', 'fleet_manager']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.agency_trucks
    WHERE id = p_vehicle_id AND agency_id = v_agency_id
  ) THEN
    RAISE EXCEPTION 'Vehicle not found or access denied.';
  END IF;

  IF p_interval_km IS NOT NULL AND (p_interval_km < 500 OR p_interval_km > 200000) THEN
    RAISE EXCEPTION 'Service interval must be between 500 and 200000 km.';
  END IF;
  IF p_interval_months IS NOT NULL AND (p_interval_months < 1 OR p_interval_months > 36) THEN
    RAISE EXCEPTION 'Service interval must be between 1 and 36 months.';
  END IF;
  IF p_last_service_on IS NOT NULL AND (p_last_service_on > v_today OR p_last_service_on < DATE '2000-01-01') THEN
    RAISE EXCEPTION 'Last service date cannot be in the future.';
  END IF;
  IF p_last_service_km IS NOT NULL AND (p_last_service_km < 0 OR p_last_service_km > 5000000) THEN
    RAISE EXCEPTION 'Last service odometer must be between 0 and 5000000 km.';
  END IF;
  IF p_interval_km IS NOT NULL AND p_last_service_km IS NULL THEN
    RAISE EXCEPTION 'Enter the odometer at the last service to use a km interval.';
  END IF;
  IF p_interval_months IS NOT NULL AND p_last_service_on IS NULL THEN
    RAISE EXCEPTION 'Enter the last service date to use a months interval.';
  END IF;

  -- The version trigger bumps exactly once; the WHERE clause is the atomic expected-version check.
  UPDATE public.agency_trucks t
  SET service_interval_km = p_interval_km,
      service_interval_months = p_interval_months,
      last_service_on = p_last_service_on,
      last_service_km = p_last_service_km
  WHERE t.id = p_vehicle_id
    AND t.agency_id = v_agency_id
    AND t.version = p_expected_version
  RETURNING * INTO v_updated;

  IF v_updated.id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'ok', true,
      'state', 'updated',
      'vehicle', to_jsonb(v_updated),
      'version', v_updated.version
    );
  END IF;

  SELECT version INTO v_current_version
  FROM public.agency_trucks
  WHERE id = p_vehicle_id AND agency_id = v_agency_id;

  RETURN jsonb_build_object(
    'ok', false,
    'error', 'version_conflict',
    'current_version', v_current_version
  );
END;
$$;

REVOKE ALL ON FUNCTION public.agency_vehicle_set_service(uuid, integer, integer, integer, date, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_vehicle_set_service(uuid, integer, integer, integer, date, integer) TO authenticated, service_role;
