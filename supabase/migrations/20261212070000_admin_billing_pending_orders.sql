-- MONEY-17: warn the admin before a billing settings change refuses already-paid pending orders.
--
-- Before: subscription_activate_payment (20261043000000) refuses an order as billing_settings_changed when the
-- platform state code or GST registration moved after the order was priced, even after the buyer paid. The admin
-- billing settings page saved such a change with no warning, so a buyer mid-checkout was charged, refused
-- activation and needed a manual refund.
--
-- After (additive: one new read-only function, no table, column, row or existing function is changed):
--   public.admin_billing_pending_orders(p_state_code text DEFAULT NULL, p_gst_registered boolean DEFAULT NULL)
--   -> {ok:true, pending:n, affected:m|null}
--     pending  = agency subscription orders still 'pending' that were created in the last 24 hours (the window the
--                coupon reservation already treats as a live checkout).
--     affected = of those, the orders activation would refuse as billing_settings_changed if the settings held
--                p_state_code and p_gst_registered. The predicate is copied from subscription_activate_payment:
--                no pos_state_code, a different supplier_state_code, or a different gst_registered marker (an
--                order without the marker counts as registered). NULL when either argument is NULL.
--   Admin only (public.is_admin_user() inside); anyone else, including a missing sign-in claim, gets
--   {ok:false,error:'forbidden'}. SECURITY DEFINER with a pinned search_path; EXECUTE for authenticated and
--   service_role only. payment_history stays closed to admin sessions: only these two counts leave the function.

CREATE OR REPLACE FUNCTION public.admin_billing_pending_orders(
  p_state_code text DEFAULT NULL,
  p_gst_registered boolean DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_pending integer;
  v_affected integer;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_admin_user() THEN
    RETURN jsonb_build_object('ok', FALSE, 'error', 'forbidden');
  END IF;

  SELECT count(*)::int,
         count(*) FILTER (
           WHERE h.metadata ->> 'pos_state_code' IS NULL
              OR (h.metadata ->> 'supplier_state_code') IS DISTINCT FROM p_state_code
              OR coalesce((h.metadata ->> 'gst_registered')::boolean, TRUE) IS DISTINCT FROM p_gst_registered
         )::int
    INTO v_pending, v_affected
    FROM public.payment_history h
   WHERE h.agency_id IS NOT NULL
     AND h.status = 'pending'
     AND h.created_at > now() - interval '24 hours';

  RETURN jsonb_build_object(
    'ok', TRUE,
    'pending', v_pending,
    'affected', CASE WHEN p_state_code IS NULL OR p_gst_registered IS NULL THEN NULL ELSE v_affected END
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_billing_pending_orders(text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_billing_pending_orders(text, boolean) TO authenticated, service_role;

COMMENT ON FUNCTION public.admin_billing_pending_orders(text, boolean) IS
  'MONEY-17: admin-only count of pending subscription orders (last 24 hours) and of those a billing settings change to (state, registered) would refuse at activation.';
