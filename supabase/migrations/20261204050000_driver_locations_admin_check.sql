-- Security fix for 20261204030000_driver_location_trip_consent.sql.
--
-- That migration re-created the two driver_locations policies from 20260418003000 and carried over an admin
-- test on auth.jwt() -> 'user_metadata' ->> 'role'. user_metadata is client-controlled (supabase.auth.updateUser),
-- so any signed-in user could set it to 'admin' and satisfy the policy (admin_rls_proof A3 caught it).
-- Admin authority must come from the users table through is_admin_user(auth.uid()), like every other policy.
--
-- Same shape as before: the consent gate stays on every write and every read.

DROP POLICY IF EXISTS "Driver locations: driver manages own" ON public.driver_locations;
CREATE POLICY "Driver locations: driver manages own" ON public.driver_locations
  FOR ALL USING (
    EXISTS (SELECT 1 FROM public.drivers d WHERE d.id = driver_id AND d.user_id = auth.uid())
    OR public.is_admin_user(auth.uid())
  )
  WITH CHECK (
    public.driver_trip_location_consent_active(driver_locations.consent_job_id, driver_locations.driver_id)
    AND (
      EXISTS (SELECT 1 FROM public.drivers d WHERE d.id = driver_locations.driver_id AND d.user_id = auth.uid())
      OR public.is_admin_user(auth.uid())
    )
  );

DROP POLICY IF EXISTS "Driver locations: shipment stakeholders read" ON public.driver_locations;
CREATE POLICY "Driver locations: shipment stakeholders read" ON public.driver_locations
  FOR SELECT USING (
    public.driver_trip_location_consent_active(driver_locations.consent_job_id, driver_locations.driver_id)
    AND EXISTS (
      SELECT 1
      FROM public.job_offers jo
      JOIN public.shipments s ON s.id = jo.shipment_id
      LEFT JOIN public.agency_jobs aj ON aj.shipment_id = jo.shipment_id
      LEFT JOIN public.transport_agencies ta ON ta.id = aj.agency_id
      WHERE jo.id = driver_locations.consent_job_id
        AND jo.driver_id = driver_locations.driver_id
        AND (
          s.customer_id = auth.uid()
          OR ta.user_id = auth.uid()
          OR public.is_admin_user(auth.uid())
        )
    )
  );
