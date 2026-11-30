-- Employed drivers read for the agency Drivers page (including drivers with no truck yet).
--
-- Context: agency-portal-drivers lists only drivers already linked to a truck
-- (agency_trucks.driver_id is not null). An employed driver (active row in
-- agency_driver_employment, created by the invitation accept flow) who has no truck
-- was therefore invisible and could not be given one. This read lists every ACTIVE
-- employment of the caller's agency; the truck columns are NULL when the driver has no
-- truck. Ended employments are never listed.
--
-- Security model (same as public.agency_assignable_trucks, 20261130020000):
--   - SECURITY DEFINER with pinned search_path (public, pg_temp)
--   - agency from the caller via resolve_caller_agency_for_scopes, never from a client id
--   - scopes dispatcher, fleet_manager, finance (PORTAL_READ_SCOPES.drivers). The owner
--     passes through the resolver. viewer is refused by the resolver.
--   - agency must be operational
--   - the driver phone is personal data: it is returned only through this scope-gated read
--   - PUBLIC and anon revoked, authenticated and service_role granted

CREATE OR REPLACE FUNCTION public.agency_employed_drivers()
RETURNS TABLE (
  driver_id uuid,
  full_name text,
  phone text,
  home_city text,
  vehicle_type text,
  rating numeric,
  total_trips integer,
  truck_id uuid,
  truck_rc_number text,
  employed_since timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agency_id uuid;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['dispatcher', 'fleet_manager', 'finance']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  RETURN QUERY
  SELECT
    d.id,
    d.full_name,
    d.phone,
    d.home_city,
    d.vehicle_type,
    d.rating::numeric,
    d.total_trips,
    tr.id,
    tr.rc_number,
    e.created_at
  FROM public.agency_driver_employment e
  JOIN public.drivers d ON d.id = e.driver_id
  LEFT JOIN LATERAL (
    SELECT t.id, t.rc_number
    FROM public.agency_trucks t
    WHERE t.driver_id = e.driver_id
      AND t.agency_id = v_agency_id
    ORDER BY t.created_at DESC NULLS LAST, t.id
    LIMIT 1
  ) tr ON true
  WHERE e.agency_id = v_agency_id
    AND e.status = 'active'
  ORDER BY d.full_name, d.id;
END;
$$;

REVOKE ALL ON FUNCTION public.agency_employed_drivers() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_employed_drivers() TO authenticated, service_role;
