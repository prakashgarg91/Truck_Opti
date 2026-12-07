-- OPS-6 with BOOK-11: the Authorized Shipments list shows only authorisations the agency can still turn into a job.
-- Same signature, grants and caller check as 20261211023000; two filters added:
--   * the agency's own load-plan loads (granted_via 'agency_own_load') get their job at approval, so they never list;
--   * a shipment that already has this agency's job is not listed again.
CREATE OR REPLACE FUNCTION public.agency_consented_shipments()
RETURNS TABLE (
  shipment_id uuid,
  reference text,
  origin text,
  destination text,
  total_weight numeric,
  vehicle_type text,
  pickup_date date,
  status text,
  granted_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT s.id,
         s.shipment_id::text,
         s.origin::text,
         s.destination::text,
         s.total_weight::numeric,
         s.vehicle_type::text,
         s.pickup_date::date,
         s.status::text,
         sac.created_at
  FROM public.shipment_agency_consents sac
  JOIN public.shipments s ON s.id = sac.shipment_id
  WHERE sac.revoked_at IS NULL
    AND sac.granted_via IS DISTINCT FROM 'agency_own_load'
    AND sac.agency_id IN (
      SELECT public.agency_caller_agencies(ARRAY['dispatcher', 'fleet_manager', 'finance', 'viewer']::text[])
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.agency_jobs j
      WHERE j.shipment_id = sac.shipment_id AND j.agency_id = sac.agency_id
    )
  ORDER BY sac.created_at DESC;
$$;
REVOKE ALL ON FUNCTION public.agency_consented_shipments() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_consented_shipments() TO authenticated, service_role;
