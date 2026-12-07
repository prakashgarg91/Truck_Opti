-- OPS-10: what a driver may withdraw, and a database cap on the driver's own withdrawal request.
--
-- Before: the driver app showed "available to withdraw" as the customer's freight quote of every delivered trip
-- minus payouts, worked out in the browser. A driver employed by an agency (paid through agency payroll) therefore
-- saw the whole trip freight as their balance, and the driver's own INSERT policy on driver_payouts
-- (20261017000000) had no amount limit, so any amount could be requested.
--
-- After (additive; no row is changed, no policy or grant is changed):
--   * public.driver_withdrawable(p_driver_id) jsonb -- the one server answer for the app and for the cap.
--       basis 'payroll': the driver has an ACTIVE agency employment. Earned is the sum of net_paise of the
--                        driver's payroll lines in CLOSED periods (what agency_payroll_my_lines shows). Trip freight
--                        is not counted for them.
--       basis 'trips':   any other driver (never employed, or the employment ended): earned is the delivered
--                        marketplace trips' estimated_cost (the earlier estimate) -- trips an agency assigned
--                        (job_offers.agency_job_id set) are paid through payroll and never count -- plus the closed
--                        payroll net of a former agency driver, so neither their marketplace earnings nor payroll
--                        still owed is lost.
--       committed = every payout row of the driver that is not rejected (withdrawal and agency_pay, any status).
--       available = max(0, earned - committed). Integer paise.
--     SECURITY DEFINER, fixed search_path. Caller check: that driver's own user or a platform admin; anyone else
--     gets {ok:false,error:'not_found'}. EXECUTE for authenticated and service_role only.
--   * BEFORE INSERT trigger driver_payouts_withdrawal_cap: a plain pending 'withdrawal' row (the shape the driver's
--     INSERT policy accepts) inserted by an API user (role authenticated) above available_paise is refused. A per-driver advisory lock serialises concurrent
--     requests of one driver, and driver_withdrawable is VOLATILE so it reads rows committed before the lock.
--     A row for another driver is left to the existing row-level security check. agency_pay rows (the agency
--     command, with its own limits) and service-role / owner fixtures are not capped here.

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

-- Invoker rights on purpose: current_user is the API role here, so only the app's own users are capped.
CREATE OR REPLACE FUNCTION public.driver_payouts_withdrawal_cap()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_snapshot jsonb;
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;
  -- Only the plain pending withdrawal that the driver's INSERT policy accepts is capped here. Any other shape is
  -- refused for a driver by that policy (its own error), and only a platform admin may write it.
  IF NEW.type IS DISTINCT FROM 'withdrawal' OR NEW.status IS DISTINCT FROM 'pending'
     OR NEW.agency_id IS NOT NULL OR NEW.idempotency_key IS NOT NULL OR NEW.requested_by IS NOT NULL
     OR NEW.processed_at IS NOT NULL OR NEW.rejection_note IS NOT NULL THEN
    RETURN NEW;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('driver_withdrawal:' || NEW.driver_id::text, 0));

  v_snapshot := public.driver_withdrawable(NEW.driver_id);
  IF coalesce((v_snapshot ->> 'ok')::boolean, false) IS NOT TRUE THEN
    -- Not the caller's own driver row: row-level security refuses the insert after this trigger.
    RETURN NEW;
  END IF;

  IF NEW.amount IS NOT NULL AND round(NEW.amount * 100) > (v_snapshot ->> 'available_paise')::bigint THEN
    RAISE EXCEPTION 'Withdrawal amount is more than the amount available to withdraw.'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.driver_payouts_withdrawal_cap() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS driver_payouts_withdrawal_cap ON public.driver_payouts;
CREATE TRIGGER driver_payouts_withdrawal_cap
  BEFORE INSERT ON public.driver_payouts
  FOR EACH ROW EXECUTE FUNCTION public.driver_payouts_withdrawal_cap();
