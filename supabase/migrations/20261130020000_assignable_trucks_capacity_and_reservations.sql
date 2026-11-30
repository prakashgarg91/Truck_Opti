-- Assignable trucks read for the agency Assign modal (suggested-trucks ranking inputs).
--
-- Context: the Assign modal used to call agency-portal-jobs { action: 'assignable-drivers' },
-- which that function has refused with 410 since the database-command migration
-- (61a949a8). No database read fed the list, so this migration adds one. It returns the
-- fields the truck-suggestion scorer needs and that already exist on the table:
--   - payload_kg (agency_trucks.payload_kg, 20261008000000)
--   - availability and maintenance (agency_trucks.is_available, maintenance_blocked,
--     maintenance_blocked_until). There is NO status column on agency_trucks, so the
--     client derives a status from these; nothing is invented here.
--   - document expiry dates (insurance, fitness, permit, PUC), all existing columns
--   - active fleet reservations as a window list (fleet_assignment_reservations, 20261010000000),
--     limited to windows that have not ended yet
--
-- Security model (same as agency_expense_summary / agency_vehicle_allocation_eligible):
--   - SECURITY DEFINER with pinned search_path (public, pg_temp)
--   - agency scoping from the caller via resolve_caller_agency_for_scopes (dispatcher or
--     fleet_manager); never from a client-supplied id
--   - agency must be operational
--   - PUBLIC and anon revoked, authenticated and service_role granted
--
-- Not returned, because no column records it: truck current location (deadhead distance)
-- and home base. The scorer reports those as unknown.

CREATE OR REPLACE FUNCTION public.agency_assignable_trucks()
RETURNS TABLE (
  truck_id uuid,
  vehicle_type text,
  rc_number text,
  payload_kg numeric,
  is_available boolean,
  maintenance_blocked boolean,
  maintenance_blocked_until timestamptz,
  insurance_expiry date,
  fitness_expiry date,
  permit_expiry date,
  puc_expiry date,
  driver_id uuid,
  driver_full_name text,
  driver_phone text,
  driver_rating numeric,
  reserved_windows jsonb
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agency_id uuid;
  v_now timestamptz := now();
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['dispatcher', 'fleet_manager']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  RETURN QUERY
  SELECT
    t.id,
    t.vehicle_type,
    t.rc_number,
    t.payload_kg::numeric,
    COALESCE(t.is_available, false),
    (t.maintenance_blocked AND (t.maintenance_blocked_until IS NULL OR t.maintenance_blocked_until > v_now)),
    t.maintenance_blocked_until,
    t.insurance_expiry,
    t.fitness_expiry,
    t.permit_expiry,
    t.puc_expiry,
    d.id,
    d.full_name,
    d.phone,
    d.rating::numeric,
    COALESCE(
      (
        SELECT jsonb_agg(
          jsonb_build_object('start', r.window_start, 'end', r.window_end)
          ORDER BY r.window_start
        )
        FROM public.fleet_assignment_reservations r
        WHERE r.vehicle_id = t.id
          AND r.status = 'active'
          AND r.window_end > v_now
      ),
      '[]'::jsonb
    )
  FROM public.agency_trucks t
  LEFT JOIN public.drivers d ON d.id = t.driver_id
  WHERE t.agency_id = v_agency_id
    AND t.driver_id IS NOT NULL
  ORDER BY t.created_at DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.agency_assignable_trucks() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_assignable_trucks() TO authenticated, service_role;
