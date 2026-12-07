-- Gap audit BOOK-23 (P2): a booking's driver offers went to every approved driver of the truck type in India, so a
-- Mumbai load notified drivers in Delhi. Offers now go to drivers near the pickup first and reach further on each
-- "Find drivers again" round.
--
-- Change (additive; no existing row is rewritten, no earlier migration is edited):
--   a. dispatch_city_point(place): places a free-text place on the city table the route planner uses
--      (frontend/src/lib/routeOptimizer/distance.ts CITY_COORDINATES, plus a few common alternative names such as
--      Bengaluru and Bombay), with the state it is in. Same rule as the frontend: the city name must appear as whole
--      words, and a place that names no city or two cities ("Mumbai to Pune") is not placed.
--   b. dispatch_driver_bands(shipment, truck type, pickup): the drivers dispatch_job_to_drivers may offer the load
--      to (approved, same truck type, no live or refused offer on this shipment, as before), each with a band:
--        1 = within 50 km of the pickup, 2 = within 150 km, 3 = in the pickup's state, 4 = anywhere.
--      Distance is straight-line km between city points. A driver is placed by drivers.home_city, the city they
--      gave at registration. A driver with no known city, or any driver when the pickup is not a known city, is
--      band 4. Positions shared during an earlier trip (driver_locations) are NOT used: that consent covers the one
--      trip only.
--   c. dispatch_job_to_drivers (same signature, caller check, wait, round cap and grants as 20261211024000):
--      round N (1 = the booking, then one per accepted call) starts at band min(N, 4). If no eligible driver is in
--      that band, the band widens until one is, so a booking is never left with nobody asked while drivers exist.
--      shipment_dispatch_attempts gains a nullable reach column ('50km', '150km', 'state', 'all') recording it.
--   d. redispatch_shipment (same signature, checks and grants as 20261211024000) also returns reach.
-- Both helpers are internal: clients cannot execute them.

ALTER TABLE public.shipment_dispatch_attempts
  ADD COLUMN IF NOT EXISTS reach text;

CREATE OR REPLACE FUNCTION public.dispatch_city_point(p_place text)
RETURNS TABLE (city text, lat double precision, lng double precision, state_code text)
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  WITH cities (city, alias, lat, lng, state_code) AS (
    VALUES
      ('mumbai', 'mumbai', 19.076::double precision, 72.8777::double precision, 'MH'),
      ('mumbai', 'bombay', 19.076::double precision, 72.8777::double precision, 'MH'),
      ('delhi', 'delhi', 28.6139::double precision, 77.209::double precision, 'DL'),
      ('bangalore', 'bangalore', 12.9716::double precision, 77.5946::double precision, 'KA'),
      ('bangalore', 'bengaluru', 12.9716::double precision, 77.5946::double precision, 'KA'),
      ('hyderabad', 'hyderabad', 17.385::double precision, 78.4867::double precision, 'TG'),
      ('chennai', 'chennai', 13.0827::double precision, 80.2707::double precision, 'TN'),
      ('chennai', 'madras', 13.0827::double precision, 80.2707::double precision, 'TN'),
      ('kolkata', 'kolkata', 22.5726::double precision, 88.3639::double precision, 'WB'),
      ('kolkata', 'calcutta', 22.5726::double precision, 88.3639::double precision, 'WB'),
      ('pune', 'pune', 18.5204::double precision, 73.8567::double precision, 'MH'),
      ('ahmedabad', 'ahmedabad', 23.0225::double precision, 72.5714::double precision, 'GJ'),
      ('jaipur', 'jaipur', 26.9124::double precision, 75.7873::double precision, 'RJ'),
      ('lucknow', 'lucknow', 26.8467::double precision, 80.9462::double precision, 'UP'),
      ('kanpur', 'kanpur', 26.4499::double precision, 80.3319::double precision, 'UP'),
      ('nagpur', 'nagpur', 21.1458::double precision, 79.0882::double precision, 'MH'),
      ('indore', 'indore', 22.7196::double precision, 75.8577::double precision, 'MP'),
      ('thane', 'thane', 19.2183::double precision, 72.9781::double precision, 'MH'),
      ('bhopal', 'bhopal', 23.2599::double precision, 77.4126::double precision, 'MP'),
      ('visakhapatnam', 'visakhapatnam', 17.6868::double precision, 83.2185::double precision, 'AP'),
      ('visakhapatnam', 'vizag', 17.6868::double precision, 83.2185::double precision, 'AP'),
      ('vadodara', 'vadodara', 22.3072::double precision, 73.1812::double precision, 'GJ'),
      ('vadodara', 'baroda', 22.3072::double precision, 73.1812::double precision, 'GJ'),
      ('firozabad', 'firozabad', 27.1592::double precision, 78.3952::double precision, 'UP'),
      ('ludhiana', 'ludhiana', 30.901::double precision, 75.8573::double precision, 'PB'),
      ('rajkot', 'rajkot', 22.3039::double precision, 70.8022::double precision, 'GJ'),
      ('agra', 'agra', 27.1767::double precision, 78.0081::double precision, 'UP'),
      ('siliguri', 'siliguri', 26.7271::double precision, 88.3953::double precision, 'WB'),
      ('durgapur', 'durgapur', 23.5204::double precision, 87.3119::double precision, 'WB'),
      ('chandigarh', 'chandigarh', 30.7333::double precision, 76.7794::double precision, 'CH'),
      ('coimbatore', 'coimbatore', 11.0168::double precision, 76.9558::double precision, 'TN'),
      ('madurai', 'madurai', 9.9252::double precision, 78.1198::double precision, 'TN'),
      ('mysore', 'mysore', 12.2958::double precision, 76.6394::double precision, 'KA'),
      ('mysore', 'mysuru', 12.2958::double precision, 76.6394::double precision, 'KA'),
      ('guwahati', 'guwahati', 26.1445::double precision, 91.7362::double precision, 'AS'),
      ('bhubaneswar', 'bhubaneswar', 20.2961::double precision, 85.8245::double precision, 'OD'),
      ('patna', 'patna', 25.5941::double precision, 85.1376::double precision, 'BR')
  ),
  place AS (
    SELECT ' ' || trim(regexp_replace(lower(p_place), '[^a-z0-9]+', ' ', 'g')) || ' ' AS padded
  ),
  hits AS (
    SELECT DISTINCT c.city, c.lat, c.lng, c.state_code
    FROM cities c
    CROSS JOIN place p
    WHERE position(' ' || c.alias || ' ' IN p.padded) > 0
  )
  SELECT h.city, h.lat, h.lng, h.state_code
  FROM hits h
  WHERE (SELECT count(*) FROM hits) = 1;
$$;

REVOKE ALL ON FUNCTION public.dispatch_city_point(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dispatch_city_point(text) TO service_role;

CREATE OR REPLACE FUNCTION public.dispatch_driver_bands(
  p_shipment_id uuid,
  p_vehicle_type text,
  p_pickup text
)
RETURNS TABLE (driver_id uuid, band integer)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  WITH pickup AS (
    SELECT p.lat, p.lng, p.state_code FROM public.dispatch_city_point(p_pickup) p
  ),
  eligible AS (
    SELECT d.id, d.home_city
    FROM public.drivers d
    WHERE d.status = 'approved'
      AND d.vehicle_type = p_vehicle_type
      -- A driver is asked again only when every earlier offer of theirs on this shipment expired.
      AND NOT EXISTS (
        SELECT 1
        FROM public.job_offers jo
        WHERE jo.shipment_id = p_shipment_id
          AND jo.driver_id = d.id
          AND jo.status <> 'expired'
      )
  ),
  placed AS (
    SELECT e.id,
           h.state_code AS driver_state,
           CASE WHEN h.lat IS NULL OR pk.lat IS NULL THEN NULL
                ELSE 6371.0 * 2 * asin(sqrt(
                       power(sin(radians(h.lat - pk.lat) / 2), 2)
                       + cos(radians(pk.lat)) * cos(radians(h.lat)) * power(sin(radians(h.lng - pk.lng) / 2), 2)
                     ))
           END AS km,
           pk.state_code AS pickup_state
    FROM eligible e
    LEFT JOIN pickup pk ON true
    LEFT JOIN LATERAL public.dispatch_city_point(e.home_city) h ON true
  )
  SELECT p.id,
         CASE
           WHEN p.km IS NOT NULL AND p.km <= 50 THEN 1
           WHEN p.km IS NOT NULL AND p.km <= 150 THEN 2
           WHEN p.km IS NOT NULL AND p.driver_state = p.pickup_state THEN 3
           ELSE 4
         END
  FROM placed p;
$$;

REVOKE ALL ON FUNCTION public.dispatch_driver_bands(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dispatch_driver_bands(uuid, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.dispatch_job_to_drivers(
  p_shipment_id uuid,
  p_vehicle_type text
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  c_wait CONSTANT interval := interval '10 minutes';
  c_max_rounds CONSTANT integer := 5;
  v_notified integer := 0;
  v_is_owner boolean;
  v_status text;
  v_vehicle_type text;
  v_is_redispatch boolean;
  v_rounds integer;
  v_last timestamptz;
  v_origin text;
  v_round integer;
  v_band integer;
  v_reach text;
BEGIN
  SELECT EXISTS (
    SELECT 1
    FROM public.shipments s
    LEFT JOIN public.customers c ON c.id = s.customer_id
    WHERE s.id = p_shipment_id
      AND (
        s.customer_id = auth.uid()
        OR s.created_by = auth.uid()
        OR c.created_by = auth.uid()
      )
  ) INTO v_is_owner;

  IF NOT v_is_owner THEN
    RAISE EXCEPTION 'Shipment not found or access denied';
  END IF;

  -- Serialise against respond_to_job_offer, cancel_shipment and redispatch_shipment on the same shipment.
  SELECT s.status, NULLIF(trim(s.vehicle_type), ''), s.origin
    INTO v_status, v_vehicle_type, v_origin
  FROM public.shipments s
  WHERE s.id = p_shipment_id
  FOR UPDATE;

  IF v_status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'Shipment is not open for dispatch.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.job_offers jo
    WHERE jo.shipment_id = p_shipment_id
      AND jo.status IN ('accepted', 'pickup_arrived', 'in_transit', 'delivery_arrived', 'delivered')
  ) THEN
    RAISE EXCEPTION 'Shipment already has a driver.';
  END IF;

  v_is_redispatch := EXISTS (
      SELECT 1 FROM public.job_offers jo
      WHERE jo.shipment_id = p_shipment_id AND jo.agency_job_id IS NULL
    )
    OR EXISTS (
      SELECT 1 FROM public.shipment_dispatch_attempts a WHERE a.shipment_id = p_shipment_id
    );

  IF v_is_redispatch THEN
    SELECT count(*)::integer INTO v_rounds
    FROM public.shipment_dispatch_attempts a
    WHERE a.shipment_id = p_shipment_id
      AND a.is_redispatch;

    IF v_rounds >= c_max_rounds THEN
      RAISE EXCEPTION 'We searched for drivers 5 times for this shipment. Cancel it and book again if you still need a truck.';
    END IF;

    SELECT GREATEST(
             (SELECT max(a.created_at) FROM public.shipment_dispatch_attempts a WHERE a.shipment_id = p_shipment_id),
             (SELECT max(jo.offered_at) FROM public.job_offers jo
              WHERE jo.shipment_id = p_shipment_id AND jo.agency_job_id IS NULL)
           )
      INTO v_last;

    IF v_last IS NOT NULL AND v_last > now() - c_wait THEN
      RAISE EXCEPTION 'Drivers were just contacted. Try again in a few minutes.';
    END IF;
  END IF;

  IF v_vehicle_type IS NOT NULL THEN
    -- BOOK-23: the round decides how far to look; if nobody new is in reach, look one band wider until someone is.
    v_round := 1 + (SELECT count(*)::integer FROM public.shipment_dispatch_attempts a WHERE a.shipment_id = p_shipment_id);

    SELECT GREATEST(LEAST(v_round, 4), min(c.band))
      INTO v_band
    FROM public.dispatch_driver_bands(p_shipment_id, v_vehicle_type, v_origin) c;

    -- Nobody eligible anywhere: the search still covered every driver of the type.
    v_band := COALESCE(v_band, 4);

    WITH inserted AS (
      INSERT INTO public.job_offers (shipment_id, driver_id, offered_at, expires_at, status)
      SELECT p_shipment_id, c.driver_id, NOW(), NOW() + INTERVAL '1 hour', 'pending'
      FROM public.dispatch_driver_bands(p_shipment_id, v_vehicle_type, v_origin) c
      WHERE c.band <= v_band
      RETURNING 1
    )
    SELECT count(*)::integer INTO v_notified FROM inserted;

    v_reach := CASE v_band WHEN 1 THEN '50km' WHEN 2 THEN '150km' WHEN 3 THEN 'state' ELSE 'all' END;
  END IF;

  INSERT INTO public.shipment_dispatch_attempts (shipment_id, requested_by, notified, is_redispatch, reach)
  VALUES (p_shipment_id, auth.uid(), v_notified, v_is_redispatch, v_reach);

  RETURN v_notified;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.dispatch_job_to_drivers(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dispatch_job_to_drivers(uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.redispatch_shipment(p_shipment_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  c_wait CONSTANT interval := interval '10 minutes';
  c_max_rounds CONSTANT integer := 5;
  v_uid uuid := auth.uid();
  v_status text;
  v_vehicle_type text;
  v_last timestamptz;
  v_notified integer;
  v_reach text;
BEGIN
  IF v_uid IS NULL OR NOT EXISTS (
    SELECT 1
    FROM public.shipments s
    LEFT JOIN public.customers c ON c.id = s.customer_id
    WHERE s.id = p_shipment_id
      AND (
        s.customer_id = v_uid
        OR s.created_by = v_uid
        OR c.created_by = v_uid
      )
  ) THEN
    RAISE EXCEPTION 'Shipment not found or access denied';
  END IF;

  -- Same lock as dispatch_job_to_drivers, respond_to_job_offer and cancel_shipment.
  SELECT s.status, NULLIF(trim(s.vehicle_type), '')
    INTO v_status, v_vehicle_type
  FROM public.shipments s
  WHERE s.id = p_shipment_id
  FOR UPDATE;

  IF v_status IS DISTINCT FROM 'pending' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_open');
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.job_offers jo
    WHERE jo.shipment_id = p_shipment_id
      AND jo.status IN ('accepted', 'pickup_arrived', 'in_transit', 'delivery_arrived', 'delivered')
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'has_driver');
  END IF;

  IF (
    SELECT count(*)
    FROM public.shipment_dispatch_attempts a
    WHERE a.shipment_id = p_shipment_id
      AND a.is_redispatch
  ) >= c_max_rounds THEN
    RETURN jsonb_build_object('ok', false, 'error', 'too_many_rounds');
  END IF;

  SELECT GREATEST(
           (SELECT max(a.created_at) FROM public.shipment_dispatch_attempts a WHERE a.shipment_id = p_shipment_id),
           (SELECT max(jo.offered_at) FROM public.job_offers jo
            WHERE jo.shipment_id = p_shipment_id AND jo.agency_job_id IS NULL)
         )
    INTO v_last;

  IF v_last IS NOT NULL AND v_last > now() - c_wait THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'too_soon',
      'retry_after_seconds', GREATEST(1, ceil(extract(epoch FROM (v_last + c_wait - now())))::integer)
    );
  END IF;

  IF v_vehicle_type IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'no_vehicle_type');
  END IF;

  -- An expired offer can no longer be accepted (respond_to_job_offer refuses it); close it so its driver is
  -- eligible again. Declined and cancelled offers stay as they are, so those drivers are not asked again.
  UPDATE public.job_offers jo
  SET status = 'expired'
  WHERE jo.shipment_id = p_shipment_id
    AND jo.agency_job_id IS NULL
    AND jo.status = 'pending'
    AND jo.expires_at IS NOT NULL
    AND jo.expires_at <= now();

  -- dispatch_job_to_drivers writes the attempt row (20261211024000) and its reach (20261212090000).
  v_notified := public.dispatch_job_to_drivers(p_shipment_id, v_vehicle_type);

  SELECT a.reach INTO v_reach
  FROM public.shipment_dispatch_attempts a
  WHERE a.shipment_id = p_shipment_id
  ORDER BY a.created_at DESC, a.id DESC
  LIMIT 1;

  RETURN jsonb_build_object('ok', true, 'notified', COALESCE(v_notified, 0), 'reach', v_reach);
END;
$$;

REVOKE ALL ON FUNCTION public.redispatch_shipment(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.redispatch_shipment(uuid) TO authenticated, service_role;
