-- BOOK-1 (gap audit, booking.md): link a shipment to the sale order it was packed from.
--
-- PackingPage.handleBookTruckSubmit sends shipments.sale_order_id (and TrackingPage reads it to move the sale order
-- on delivery), but no migration defined the column, so PostgREST refused every booking made from the Packing page
-- with "column does not exist". The column was also confirmed missing on the staging database.
--
-- Contents:
--   1. shipments.sale_order_id: nullable UUID, FK to public.sale_orders(id) ON DELETE SET NULL (deleting a sale
--      order keeps the shipment and clears the link). Indexed for the FK and for lookups by sale order.
--   2. shipments_guard_sale_order_owner(): BEFORE INSERT / UPDATE OF sale_order_id trigger. A shipment may only
--      link to a sale order whose user_id is the shipment's created_by. The FK alone is checked with owner rights
--      and would let any signed-in user attach their shipment to another tenant's sale order by its id. Clearing
--      the link (NULL, including the FK's own ON DELETE SET NULL) is always allowed.
--
-- RLS and grants: unchanged. shipments_insert_own / shipments_update_own (20260307000000) already scope writes to
-- auth.uid() = created_by, and authenticated holds table-level privileges on shipments (no column-level grants),
-- so the new column is insertable and readable by the owner with no further grant.
--
-- Additive only: one nullable column with no default (no table rewrite, no UPDATE fired on existing rows), one FK,
-- one index, one trigger function and one trigger. Nothing is dropped, updated or rewritten.

-- ---------------------------------------------------------------------------
-- 1. Column, FK, index
-- ---------------------------------------------------------------------------
ALTER TABLE public.shipments
  ADD COLUMN IF NOT EXISTS sale_order_id UUID;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.shipments'::regclass AND conname = 'shipments_sale_order_id_fkey'
  ) THEN
    ALTER TABLE public.shipments
      ADD CONSTRAINT shipments_sale_order_id_fkey
      FOREIGN KEY (sale_order_id) REFERENCES public.sale_orders (id) ON DELETE SET NULL;
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS idx_shipments_sale_order_id ON public.shipments (sale_order_id);

COMMENT ON COLUMN public.shipments.sale_order_id IS
  'Sale order this shipment was packed from (Packing page booking). Must belong to created_by. NULL when none.';

-- ---------------------------------------------------------------------------
-- 2. Ownership guard
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.shipments_guard_sale_order_owner()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.sale_order_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.sale_order_id IS NOT DISTINCT FROM OLD.sale_order_id
     AND NEW.created_by IS NOT DISTINCT FROM OLD.created_by THEN
    RETURN NEW;
  END IF;

  IF NEW.created_by IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.sale_orders so
    WHERE so.id = NEW.sale_order_id AND so.user_id = NEW.created_by
  ) THEN
    -- An unknown id is left to the FK so its error stays the usual foreign-key violation.
    IF NOT EXISTS (SELECT 1 FROM public.sale_orders so WHERE so.id = NEW.sale_order_id) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'sale_order_not_owned: the sale order does not belong to this shipment''s owner'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.shipments_guard_sale_order_owner() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_shipments_guard_sale_order_owner ON public.shipments;
CREATE TRIGGER trg_shipments_guard_sale_order_owner
  BEFORE INSERT OR UPDATE OF sale_order_id, created_by ON public.shipments
  FOR EACH ROW
  EXECUTE FUNCTION public.shipments_guard_sale_order_owner();
