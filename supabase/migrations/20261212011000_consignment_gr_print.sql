-- OPS-11: printable GR/LR (bilty) for a consignment.
--
-- agency_consignment_gr_print(id): one consistent read of everything the GR PDF prints, so dispatch can
-- hand the driver a lorry receipt with the goods. It prints only stored data:
--   * transporter (company name, GSTIN, city), GR number, GR date and status;
--   * consignor: the client and the client order reference, and the pickup sites;
--   * consignee: the stored consignee name (never the phone) and the drop sites;
--   * goods: the goods invoices and the carton lines;
--   * freight terms and COD amount;
--   * vehicles: for each agency job linked to the consignment's order through the load plan
--     (agency_order_lines -> agency_load_plan_lines -> agency_load_plan_jobs -> agency_jobs, the same link
--     agency_driver_consignment_for_job uses), the vehicle number (the job's truck, else the load's truck),
--     the vehicle type and the driver's name. Cancelled jobs are left out.
-- Callers: the owner, dispatcher and fleet manager of the consignment's agency (the people who dispatch);
-- finance and viewer get forbidden_scope, another agency not_found. It never returns qr_token,
-- tracking_token, delivery_code, the consignee phone or the driver phone. The QR image on the PDF is built
-- in the browser from agency_consignment_qr, which keeps its own dispatcher-only rule.
--
-- Additive only: one STABLE SECURITY DEFINER function. No table, column, grant or policy is changed.

CREATE OR REPLACE FUNCTION public.agency_consignment_gr_print(p_consignment_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agency_id uuid;
  v_c public.agency_consignments%ROWTYPE;
  v_agency jsonb;
  v_consignor jsonb;
  v_pickups jsonb;
  v_drops jsonb;
  v_invoices jsonb;
  v_cartons jsonb;
  v_vehicles jsonb;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(
    ARRAY['dispatcher', 'fleet_manager', 'finance', 'viewer']::text[]
  );

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  IF NOT (v_agency_id IN (SELECT public.agency_caller_agencies(ARRAY['dispatcher', 'fleet_manager']::text[]))) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'forbidden_scope');
  END IF;

  SELECT * INTO v_c
  FROM public.agency_consignments
  WHERE id = p_consignment_id AND agency_id = v_agency_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  SELECT jsonb_build_object('company_name', ta.company_name, 'gstin', ta.gstin, 'city', ta.city)
  INTO v_agency
  FROM public.transport_agencies ta
  WHERE ta.id = v_agency_id;

  SELECT jsonb_build_object('client_name', a.client_name, 'client_order_ref', o.client_order_ref)
  INTO v_consignor
  FROM public.agency_orders o
  LEFT JOIN public.agency_client_agreements a ON a.id = o.agreement_id AND a.agency_id = o.agency_id
  WHERE o.id = v_c.order_id AND o.agency_id = v_agency_id;

  SELECT coalesce(jsonb_agg(site ORDER BY site ->> 'label'), '[]'::jsonb)
  INTO v_pickups
  FROM (
    SELECT DISTINCT jsonb_build_object('label', s.label, 'address', s.address_line, 'city', s.city,
                                       'state', s.state, 'pincode', s.pincode) AS site
    FROM public.agency_order_lines l
    JOIN public.agency_client_sites s ON s.id = l.pickup_site_id AND s.agency_id = l.agency_id
    WHERE l.order_id = v_c.order_id AND l.agency_id = v_agency_id
  ) p;

  SELECT coalesce(jsonb_agg(site ORDER BY site ->> 'label'), '[]'::jsonb)
  INTO v_drops
  FROM (
    SELECT DISTINCT jsonb_build_object('label', s.label, 'address', s.address_line, 'city', s.city,
                                       'state', s.state, 'pincode', s.pincode) AS site
    FROM public.agency_order_lines l
    JOIN public.agency_client_sites s ON s.id = l.drop_site_id AND s.agency_id = l.agency_id
    WHERE l.order_id = v_c.order_id AND l.agency_id = v_agency_id
  ) d;

  SELECT coalesce(
           jsonb_agg(jsonb_build_object(
             'invoice_number', g.invoice_number, 'invoice_date', g.invoice_date, 'invoice_value', g.invoice_value,
             'eway_bill_number', g.eway_bill_number, 'packages', g.packages) ORDER BY g.position),
           '[]'::jsonb)
  INTO v_invoices
  FROM public.agency_consignment_goods_invoices g
  WHERE g.consignment_id = v_c.id AND g.agency_id = v_agency_id;

  SELECT coalesce(
           jsonb_agg(jsonb_build_object(
             'description', k.description, 'carton_count', k.carton_count, 'weight_kg', k.weight_kg) ORDER BY k.position),
           '[]'::jsonb)
  INTO v_cartons
  FROM public.agency_consignment_cartons k
  WHERE k.consignment_id = v_c.id AND k.agency_id = v_agency_id;

  SELECT coalesce(
           jsonb_agg(jsonb_build_object(
             'vehicle_number', v.rc_number, 'vehicle_type', v.vehicle_type, 'driver_name', v.full_name)
             ORDER BY v.rc_number NULLS LAST, v.full_name NULLS LAST),
           '[]'::jsonb)
  INTO v_vehicles
  FROM (
    SELECT DISTINCT t.rc_number, t.vehicle_type, dr.full_name
    FROM public.agency_order_lines ol
    JOIN public.agency_load_plan_lines li ON li.order_line_id = ol.id AND li.agency_id = ol.agency_id
    JOIN public.agency_load_plan_jobs pj ON pj.load_id = li.load_id AND pj.agency_id = li.agency_id
    JOIN public.agency_load_plan_loads ld ON ld.id = pj.load_id AND ld.agency_id = pj.agency_id
    JOIN public.agency_jobs aj ON aj.id = pj.agency_job_id AND aj.agency_id = pj.agency_id
    LEFT JOIN public.agency_trucks t ON t.id = coalesce(aj.truck_id, ld.truck_id) AND t.agency_id = aj.agency_id
    LEFT JOIN public.drivers dr ON dr.id = aj.driver_id
    WHERE ol.order_id = v_c.order_id
      AND ol.agency_id = v_agency_id
      AND aj.status <> 'cancelled'
  ) v;

  RETURN jsonb_build_object(
    'ok', true,
    'gr_number', v_c.gr_number,
    'status', v_c.status,
    'created_at', v_c.created_at,
    'agency', v_agency,
    'consignor', v_consignor,
    'consignee_name', v_c.consignee_name,
    'pickups', v_pickups,
    'drops', v_drops,
    'invoices', v_invoices,
    'cartons', v_cartons,
    'freight_terms', v_c.freight_terms,
    'cod_amount_paise', v_c.cod_amount_paise,
    'vehicles', v_vehicles
  );
END;
$$;

REVOKE ALL ON FUNCTION public.agency_consignment_gr_print(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_consignment_gr_print(uuid) TO authenticated, service_role;
