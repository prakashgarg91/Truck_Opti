-- Gap audit BOOK-28 (P2): route costs were fixed constants (Rs 12/km fuel + Rs 1.5/km toll, RoutesPage.tsx) and a
-- saved route could not be booked.
--
-- The Routes page now prices a route from the truck rate card, the per-km rate of the chosen truck type in the one
-- truck catalog (public.trucks.cost_per_km, the same rate the Packing page booking estimate uses), and "Book this
-- route" opens the booking form with the route's pickup, drop and truck type. This migration stores what that needs.
--
-- Contents:
--   1. routes.vehicle_type: nullable catalog truck code, FK to public.trucks(code) like agency_trucks.vehicle_type.
--      routes.cost_rate_per_km: nullable rupees per km the saved total_cost was worked out from (>= 0). Kept on the
--      route so a later rate-card change does not silently re-price a saved plan. Routes saved before this have
--      both NULL and keep their old figures.
--   2. shipments.route_id: nullable FK to public.routes(id) ON DELETE SET NULL (deleting a route keeps the
--      shipment and clears the link). Indexed.
--   2b. shipments.via_stops: text[] NOT NULL DEFAULT '{}', the route's stops between pickup and drop, in route
--      order, copied onto the shipment when it is booked from a route. The assigned driver cannot read the
--      customer's routes (RLS), so the stops have to live on the shipment for the driver's trip page to show them.
--      A CHECK forbids NULL entries. Existing rows read the default ('{}'), no backfill.
--   3. shipments_guard_route_owner(): BEFORE INSERT / UPDATE OF route_id, created_by trigger. A shipment may only
--      link to a route its own created_by saved. The FK alone is checked with owner rights and would let a user
--      attach a shipment to another user's route by id. Clearing the link is always allowed. Same pattern as
--      shipments_guard_sale_order_owner (20261210010000).
--
-- Not changed: shipments.estimated_cost stays as the booking form sets it (NULL, "Price on confirmation", BOOK-2).
-- The route figure is shown as an estimate only; whether it should become the quoted fare is an owner decision.
--
-- RLS and grants: unchanged. routes_*_own and shipments_*_own (20260307000000) already scope writes to
-- auth.uid() = created_by, and authenticated holds table-level privileges, so the new columns need no grant.
--
-- Additive only: three nullable columns with no default, one NOT NULL column with a constant default (no table
-- rewrite on PostgreSQL 11+), two FKs, two CHECKs, one index, one trigger function and one trigger. Nothing is
-- dropped, updated or rewritten.

-- ---------------------------------------------------------------------------
-- 1. Route cost basis
-- ---------------------------------------------------------------------------
ALTER TABLE public.routes
  ADD COLUMN IF NOT EXISTS vehicle_type TEXT,
  ADD COLUMN IF NOT EXISTS cost_rate_per_km NUMERIC(10,2);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.routes'::regclass AND conname = 'routes_vehicle_type_fkey'
  ) THEN
    ALTER TABLE public.routes
      ADD CONSTRAINT routes_vehicle_type_fkey
      FOREIGN KEY (vehicle_type) REFERENCES public.trucks (code);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.routes'::regclass AND conname = 'routes_cost_rate_per_km_check'
  ) THEN
    ALTER TABLE public.routes
      ADD CONSTRAINT routes_cost_rate_per_km_check CHECK (cost_rate_per_km IS NULL OR cost_rate_per_km >= 0);
  END IF;
END;
$$;

COMMENT ON COLUMN public.routes.vehicle_type IS
  'Catalog truck code (trucks.code) the route was priced for. NULL for routes saved before BOOK-28.';
COMMENT ON COLUMN public.routes.cost_rate_per_km IS
  'Rate-card rupees per km (trucks.cost_per_km at save time) that total_cost used. NULL when not priced from the rate card.';

-- ---------------------------------------------------------------------------
-- 2. Shipment to route link
-- ---------------------------------------------------------------------------
ALTER TABLE public.shipments
  ADD COLUMN IF NOT EXISTS route_id UUID;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.shipments'::regclass AND conname = 'shipments_route_id_fkey'
  ) THEN
    ALTER TABLE public.shipments
      ADD CONSTRAINT shipments_route_id_fkey
      FOREIGN KEY (route_id) REFERENCES public.routes (id) ON DELETE SET NULL;
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS idx_shipments_route_id ON public.shipments (route_id);

COMMENT ON COLUMN public.shipments.route_id IS
  'Planned route this shipment was booked from (Routes page, Book this route). Must belong to created_by. NULL when none.';

-- ---------------------------------------------------------------------------
-- 2b. Stops on the way, readable by the assigned driver
-- ---------------------------------------------------------------------------
ALTER TABLE public.shipments
  ADD COLUMN IF NOT EXISTS via_stops TEXT[] NOT NULL DEFAULT '{}';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.shipments'::regclass AND conname = 'shipments_via_stops_no_nulls_check'
  ) THEN
    ALTER TABLE public.shipments
      ADD CONSTRAINT shipments_via_stops_no_nulls_check CHECK (array_position(via_stops, NULL) IS NULL);
  END IF;
END;
$$;

COMMENT ON COLUMN public.shipments.via_stops IS
  'Stops between origin and destination, in order, from the route the shipment was booked from. Empty when none.';

-- ---------------------------------------------------------------------------
-- 3. Ownership guard
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.shipments_guard_route_owner()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.route_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.route_id IS NOT DISTINCT FROM OLD.route_id
     AND NEW.created_by IS NOT DISTINCT FROM OLD.created_by THEN
    RETURN NEW;
  END IF;

  IF NEW.created_by IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.routes r
    WHERE r.id = NEW.route_id AND r.created_by = NEW.created_by
  ) THEN
    -- An unknown id is left to the FK so its error stays the usual foreign-key violation.
    IF NOT EXISTS (SELECT 1 FROM public.routes r WHERE r.id = NEW.route_id) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'route_not_owned: the route does not belong to this shipment''s owner'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.shipments_guard_route_owner() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_shipments_guard_route_owner ON public.shipments;
CREATE TRIGGER trg_shipments_guard_route_owner
  BEFORE INSERT OR UPDATE OF route_id, created_by ON public.shipments
  FOR EACH ROW
  EXECUTE FUNCTION public.shipments_guard_route_owner();
