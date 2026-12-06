-- BOOK-13: carton types are saved to the cloud per user.
--
-- Until now public.cartons held only the built-in reference cartons (read-only since
-- 20260307000000_fix_rls_ownership.sql), so the Carton Types page kept a user's own cartons in
-- the browser only. This migration lets a signed-in user keep their own carton types here:
--   * created_by: the owner; NULL marks a built-in reference carton. Existing rows stay NULL.
--   * read: everyone reads the reference cartons; a signed-in user also reads their own.
--   * write: a signed-in user inserts, updates and deletes only their own rows, and cannot
--     create a reference row, hand a row to someone else, or touch a reference row.
--   * sizes and weight above zero, name not blank (NOT VALID: older hosted rows are not rechecked).
-- Additive only: no data is rewritten or deleted.

ALTER TABLE public.cartons
  ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES auth.users (id) ON DELETE CASCADE DEFAULT auth.uid();

CREATE INDEX IF NOT EXISTS cartons_created_by_idx ON public.cartons (created_by);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'cartons_positive_size_check') THEN
    ALTER TABLE public.cartons ADD CONSTRAINT cartons_positive_size_check
      CHECK (length > 0 AND width > 0 AND height > 0 AND weight > 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'cartons_name_check') THEN
    ALTER TABLE public.cartons ADD CONSTRAINT cartons_name_check
      CHECK (length(btrim(name)) BETWEEN 1 AND 120) NOT VALID;
  END IF;
END $$;

ALTER TABLE public.cartons ENABLE ROW LEVEL SECURITY;

-- Replace the read-everything policy with: reference rows for everyone, own rows for the owner.
DROP POLICY IF EXISTS "Anyone can read cartons" ON public.cartons;
DROP POLICY IF EXISTS "cartons_read_reference_or_own" ON public.cartons;
CREATE POLICY "cartons_read_reference_or_own" ON public.cartons
  FOR SELECT TO anon, authenticated
  USING (created_by IS NULL OR created_by = auth.uid());

DROP POLICY IF EXISTS "cartons_insert_own" ON public.cartons;
CREATE POLICY "cartons_insert_own" ON public.cartons
  FOR INSERT TO authenticated
  WITH CHECK (created_by IS NOT NULL AND created_by = auth.uid());

DROP POLICY IF EXISTS "cartons_update_own" ON public.cartons;
CREATE POLICY "cartons_update_own" ON public.cartons
  FOR UPDATE TO authenticated
  USING (created_by IS NOT NULL AND created_by = auth.uid())
  WITH CHECK (created_by IS NOT NULL AND created_by = auth.uid());

DROP POLICY IF EXISTS "cartons_delete_own" ON public.cartons;
CREATE POLICY "cartons_delete_own" ON public.cartons
  FOR DELETE TO authenticated
  USING (created_by IS NOT NULL AND created_by = auth.uid());

-- anon only ever reads the reference cartons.
REVOKE INSERT, UPDATE, DELETE ON public.cartons FROM anon;
GRANT SELECT ON public.cartons TO anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.cartons TO authenticated;
