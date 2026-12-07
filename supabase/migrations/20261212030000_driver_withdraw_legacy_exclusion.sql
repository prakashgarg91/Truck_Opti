-- PR #112 review follow-up: driver_withdrawable must not count a legacy goods-value-as-freight trip.
--
-- Before: driver_withdrawable (20261212020000) summed shipments.estimated_cost of every delivered marketplace trip.
-- A NewShipmentPage booking saved before PR #104 stored the declared goods value as the freight, so such a row
-- (truck_id NULL and estimated_cost = estimated_value) made the goods value withdrawable. The frontend reader
-- (frontend/src/lib/freight.ts shipmentFreight) already treats such a row as not priced.
--
-- After: the same function, signature, SECURITY DEFINER, search_path, caller check and grants; the trips sum now
-- skips the legacy row and any zero or negative estimate, the same rule as shipmentFreight. No row is changed.
-- The withdrawal cap trigger reads this function, so it applies the same rule.

CREATE OR REPLACE FUNCTION public.driver_withdrawable(p_driver_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_basis text;
  v_earned bigint;
  v_committed bigint;
BEGIN
  IF p_driver_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.drivers d
    WHERE d.id = p_driver_id
      AND ((auth.uid() IS NOT NULL AND d.user_id = auth.uid()) OR public.is_admin_user(auth.uid()))
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  -- Closed payroll net (zero for a driver who was never on an agency payroll).
  SELECT coalesce(sum(l.net_paise), 0)::bigint INTO v_earned
  FROM public.agency_payroll_lines l
  JOIN public.agency_payroll_periods p ON p.id = l.period_id AND p.status = 'closed'
  WHERE l.driver_id = p_driver_id;

  IF EXISTS (
    SELECT 1 FROM public.agency_driver_employment e
    WHERE e.driver_id = p_driver_id AND e.status = 'active'
  ) THEN
    v_basis := 'payroll';
  ELSE
    v_basis := 'trips';
    v_earned := v_earned + (
      SELECT coalesce(sum(round(coalesce(s.estimated_cost, 0) * 100)), 0)::bigint
      FROM public.job_offers o
      JOIN public.shipments s ON s.id = o.shipment_id
      WHERE o.driver_id = p_driver_id AND o.status = 'delivered' AND o.agency_job_id IS NULL
        AND s.estimated_cost > 0
        -- Legacy pre-#104 row: no truck and the goods value saved as freight. Not a freight quote.
        AND NOT (s.truck_id IS NULL AND s.estimated_value IS NOT NULL AND s.estimated_cost = s.estimated_value)
    );
  END IF;

  SELECT coalesce(sum(round(p.amount * 100)), 0)::bigint INTO v_committed
  FROM public.driver_payouts p
  WHERE p.driver_id = p_driver_id AND p.status <> 'rejected';

  RETURN jsonb_build_object(
    'ok', true,
    'basis', v_basis,
    'earned_paise', v_earned,
    'committed_paise', v_committed,
    'available_paise', greatest(0, v_earned - v_committed)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.driver_withdrawable(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.driver_withdrawable(uuid) TO authenticated, service_role;
