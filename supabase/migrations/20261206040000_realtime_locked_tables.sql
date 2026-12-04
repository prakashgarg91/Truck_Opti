-- Realtime leak fix for the column-locked tables (follow-up to 20261205020000 and 20261204040000).
--
-- Supabase Realtime (postgres_changes) broadcasts the full row of a table that is in the
-- supabase_realtime publication, subject to RLS. It does not apply column-level GRANTs. A subscriber
-- could therefore receive a locked column (licence_number, bank_account, pan_number, ...) through a
-- change event even though a direct SELECT is refused.
--
-- Audit (2026-12-04, migrations and frontend/src):
--   - agency_driver_employment is published (20261008000000_agency_fleet_foundation.sql). Its
--     licence_number is locked by 20261205020000. No frontend channel subscribes to it.
--   - drivers, transport_agencies and customers are not published by any migration. Their sensitive
--     columns are locked by 20261204040000. No frontend channel subscribes to them.
--   - The frontend channels that remain (shipments, trucks, notifications, job_offers, driver_locations,
--     agency_jobs) have no locked columns, so they are untouched.
--
-- This migration removes the four locked-column tables from the publication. Each DROP is guarded, so
-- the migration does nothing when the publication or the table is absent, and it is safe to re-run.
-- A publication defined FOR ALL TABLES is left alone: a table cannot be dropped from it, and the
-- operator must review that case by hand (it is reported with a NOTICE).
--
-- No app screen depends on these subscriptions, so no frontend change is needed. Forward-only.

DO $$
DECLARE
  v_tbl text;
  v_all_tables boolean;
BEGIN
  SELECT p.puballtables
    INTO v_all_tables
    FROM pg_publication p
   WHERE p.pubname = 'supabase_realtime';

  IF NOT FOUND THEN
    RAISE NOTICE 'realtime locked tables: publication supabase_realtime not present, nothing to do';
    RETURN;
  END IF;

  IF v_all_tables THEN
    RAISE NOTICE 'realtime locked tables: supabase_realtime is FOR ALL TABLES, review manually; no change made';
    RETURN;
  END IF;

  FOREACH v_tbl IN ARRAY ARRAY['agency_driver_employment', 'drivers', 'transport_agencies', 'customers']
  LOOP
    IF EXISTS (
      SELECT 1
        FROM pg_publication_tables pt
       WHERE pt.pubname = 'supabase_realtime'
         AND pt.schemaname = 'public'
         AND pt.tablename = v_tbl
    ) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime DROP TABLE public.%I', v_tbl);
      RAISE NOTICE 'realtime locked tables: removed public.% from supabase_realtime', v_tbl;
    END IF;
  END LOOP;
END;
$$;
