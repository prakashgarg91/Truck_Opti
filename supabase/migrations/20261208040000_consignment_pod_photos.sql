-- #70 proof-of-delivery photos: up to 3 photos per consignment, stored privately, INTERNAL only.
--
-- A delivery photo can show a third party's signature and name, so it is never public:
--
-- * Storage bucket 'consignment-pod': private (public = false), 5 MiB limit, JPEG, PNG and WebP only.
--   Object path: {agency_id}/{consignment_id}/{uuid}.{jpg|png|webp}.
-- * storage.objects policies (authenticated only, no anon policy): dispatcher, fleet_manager and finance may
--   INSERT (upload) and SELECT (signed URL minting) objects whose first path segment is one of their operational
--   agencies. An INSERT also needs a consignment of that agency with fewer than 3 registered photos. There is
--   deliberately NO UPDATE or DELETE policy: a photo cannot be removed or replaced from the client.
-- * public.agency_consignment_pod_photos: metadata only, append-only (UPDATE and DELETE refused except the
--   FK cascade from a consignment delete). storage_path is unique and must start with its own agency and
--   consignment ids (CHECK). A BEFORE INSERT trigger refuses a fourth photo as a backstop.
-- * agency_consignment_pod_photo_register(consignment, path, content type, size): dispatcher, fleet_manager or
--   finance. Scope-checked, subscription-asserted ('record_add', 0), path-checked against the caller's agency and
--   the consignment, object must exist in the bucket, at most 3 photos per consignment. Idempotent by path:
--   the same path for the same consignment answers replay.
-- * agency_consignment_pod_photo_list(consignment): the same staff. Returns metadata and the agency id; the
--   client mints a short-lived signed URL per photo (storage createSignedUrl). Viewers read nothing here.
-- * The public tracking function (public_track_consignment) does not read this table and is not changed.
-- * No removal is offered. Retention is a data-owner decision (see the privacy-policy note in the report).
--
-- Forward-only and additive. No existing data is read or rewritten.

-- ---------------------------------------------------------------------------
-- 1. Bucket: private, 5 MiB, image types only
-- ---------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'consignment-pod',
  'consignment-pod',
  false,
  5242880,
  ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO UPDATE
  SET public = false,
      file_size_limit = 5242880,
      allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp'];

-- ---------------------------------------------------------------------------
-- 2. Metadata table
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.agency_consignment_pod_photos (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  agency_id UUID NOT NULL REFERENCES public.transport_agencies (id) ON DELETE CASCADE,
  consignment_id UUID NOT NULL,
  storage_path TEXT NOT NULL UNIQUE,
  content_type TEXT NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp')),
  size_bytes BIGINT NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 5242880),
  uploaded_by UUID REFERENCES auth.users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT agency_consignment_pod_photos_consignment_fk
    FOREIGN KEY (consignment_id, agency_id)
    REFERENCES public.agency_consignments (id, agency_id) ON DELETE CASCADE,
  CONSTRAINT agency_consignment_pod_photos_path_scope
    CHECK (storage_path LIKE (agency_id::text || '/' || consignment_id::text || '/%'))
);

CREATE INDEX IF NOT EXISTS agency_consignment_pod_photos_by_consignment
  ON public.agency_consignment_pod_photos (consignment_id, created_at);

-- ---------------------------------------------------------------------------
-- 3. Append-only and photo-limit triggers
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_consignment_pod_photos_append_only()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  -- Cascades from a consignment delete (trigger depth > 1) pass; nothing else may change or delete a photo.
  IF pg_trigger_depth() > 1 AND TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'agency_consignment_pod_photos is append-only.' USING ERRCODE = 'integrity_constraint_violation';
END;
$$;

DROP TRIGGER IF EXISTS agency_consignment_pod_photos_append_only ON public.agency_consignment_pod_photos;
CREATE TRIGGER agency_consignment_pod_photos_append_only
  BEFORE UPDATE OR DELETE ON public.agency_consignment_pod_photos
  FOR EACH ROW EXECUTE FUNCTION public.agency_consignment_pod_photos_append_only();

CREATE OR REPLACE FUNCTION public.agency_consignment_pod_photos_limit()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF (SELECT count(*) FROM public.agency_consignment_pod_photos p WHERE p.consignment_id = NEW.consignment_id) >= 3 THEN
    RAISE EXCEPTION 'A consignment may carry at most 3 proof-of-delivery photos.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS agency_consignment_pod_photos_limit ON public.agency_consignment_pod_photos;
CREATE TRIGGER agency_consignment_pod_photos_limit
  BEFORE INSERT ON public.agency_consignment_pod_photos
  FOR EACH ROW EXECUTE FUNCTION public.agency_consignment_pod_photos_limit();

REVOKE ALL ON FUNCTION public.agency_consignment_pod_photos_append_only() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.agency_consignment_pod_photos_limit() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Row level security and grants on the table
-- ---------------------------------------------------------------------------
ALTER TABLE public.agency_consignment_pod_photos ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS agency_consignment_pod_photos_select ON public.agency_consignment_pod_photos;
CREATE POLICY agency_consignment_pod_photos_select ON public.agency_consignment_pod_photos
  FOR SELECT TO authenticated
  USING (agency_id IN (SELECT public.agency_caller_agencies(ARRAY['dispatcher', 'fleet_manager', 'finance']::text[])));

REVOKE ALL ON public.agency_consignment_pod_photos FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.agency_consignment_pod_photos TO authenticated;
GRANT ALL ON public.agency_consignment_pod_photos TO service_role;

-- ---------------------------------------------------------------------------
-- 5. storage.objects policies for the private bucket (no anon policy; no update or delete policy)
-- ---------------------------------------------------------------------------
-- The agency test runs over agency_caller_agencies (SECURITY DEFINER) with agency_is_operational, so it does not
-- depend on the caller being able to read transport_agencies directly (staff cannot read it under its RLS).
DROP POLICY IF EXISTS consignment_pod_objects_select ON storage.objects;
CREATE POLICY consignment_pod_objects_select ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'consignment-pod'
    AND split_part(name, '/', 1) IN (
      SELECT ca::text FROM public.agency_caller_agencies(ARRAY['dispatcher', 'fleet_manager', 'finance']::text[]) AS ca
      WHERE public.agency_is_operational(ca)
    )
  );

DROP POLICY IF EXISTS consignment_pod_objects_insert ON storage.objects;
CREATE POLICY consignment_pod_objects_insert ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'consignment-pod'
    AND name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$'
    AND split_part(name, '/', 1) IN (
      SELECT ca::text FROM public.agency_caller_agencies(ARRAY['dispatcher', 'fleet_manager', 'finance']::text[]) AS ca
      WHERE public.agency_is_operational(ca)
    )
    AND EXISTS (
      SELECT 1 FROM public.agency_consignments c
      WHERE c.id::text = split_part(name, '/', 2) AND c.agency_id::text = split_part(name, '/', 1)
    )
    AND (
      SELECT count(*) FROM public.agency_consignment_pod_photos p
      WHERE p.consignment_id::text = split_part(name, '/', 2)
    ) < 3
  );

-- ---------------------------------------------------------------------------
-- 6. agency_consignment_pod_photo_register: dispatcher, fleet manager or finance.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_consignment_pod_photo_register(
  p_consignment_id uuid,
  p_storage_path text,
  p_content_type text,
  p_size_bytes bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  c_max_photos CONSTANT integer := 3;
  c_max_bytes CONSTANT bigint := 5242880;
  v_agency_id uuid;
  v_c public.agency_consignments%ROWTYPE;
  v_existing public.agency_consignment_pod_photos%ROWTYPE;
  v_prefix text;
  v_leaf text;
  v_ext text;
  v_expected_type text;
  v_count integer;
  v_new public.agency_consignment_pod_photos%ROWTYPE;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(
    ARRAY['dispatcher', 'fleet_manager', 'finance', 'viewer']::text[]
  );

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  IF NOT (v_agency_id IN (SELECT public.agency_caller_agencies(ARRAY['dispatcher', 'fleet_manager', 'finance']::text[]))) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'forbidden_scope');
  END IF;

  PERFORM public.agency_subscription_assert(v_agency_id, 'record_add', 0);

  IF p_consignment_id IS NULL OR p_storage_path IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_path');
  END IF;

  -- Replay of the same upload, answered before any state rule. A path is unique and is bound to one consignment.
  SELECT * INTO v_existing
  FROM public.agency_consignment_pod_photos
  WHERE storage_path = p_storage_path;

  IF FOUND THEN
    IF v_existing.agency_id = v_agency_id AND v_existing.consignment_id = p_consignment_id THEN
      RETURN jsonb_build_object('ok', true, 'replay', true, 'photo_id', v_existing.id);
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'path_in_use');
  END IF;

  -- Path must be {caller agency}/{consignment}/{uuid}.{ext}.
  v_prefix := v_agency_id::text || '/' || p_consignment_id::text || '/';
  IF left(p_storage_path, length(v_prefix)) <> v_prefix THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_path');
  END IF;

  v_leaf := substring(p_storage_path FROM length(v_prefix) + 1);
  IF v_leaf !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_path');
  END IF;

  v_ext := substring(v_leaf FROM '\.([a-z]+)$');
  v_expected_type := CASE v_ext WHEN 'jpg' THEN 'image/jpeg' WHEN 'png' THEN 'image/png' ELSE 'image/webp' END;

  IF p_content_type IS NULL OR p_content_type <> v_expected_type THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_content_type');
  END IF;

  IF p_size_bytes IS NULL OR p_size_bytes <= 0 OR p_size_bytes > c_max_bytes THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_size');
  END IF;

  -- The consignment must belong to the caller's agency. Lock it so the photo count cannot race.
  SELECT * INTO v_c
  FROM public.agency_consignments
  WHERE id = p_consignment_id AND agency_id = v_agency_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  -- The object must already be uploaded to the private bucket at exactly this path.
  IF NOT EXISTS (
    SELECT 1 FROM storage.objects o
    WHERE o.bucket_id = 'consignment-pod' AND o.name = p_storage_path
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'object_not_found');
  END IF;

  SELECT count(*)::integer INTO v_count
  FROM public.agency_consignment_pod_photos
  WHERE consignment_id = v_c.id;

  IF v_count >= c_max_photos THEN
    RETURN jsonb_build_object('ok', false, 'error', 'too_many_photos', 'photo_count', v_count);
  END IF;

  INSERT INTO public.agency_consignment_pod_photos (
    agency_id, consignment_id, storage_path, content_type, size_bytes, uploaded_by
  )
  VALUES (v_agency_id, v_c.id, p_storage_path, p_content_type, p_size_bytes, auth.uid())
  RETURNING * INTO v_new;

  RETURN jsonb_build_object(
    'ok', true, 'photo_id', v_new.id, 'photo_count', v_count + 1, 'max_photos', c_max_photos
  );
END;
$$;

REVOKE ALL ON FUNCTION public.agency_consignment_pod_photo_register(uuid, text, text, bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_consignment_pod_photo_register(uuid, text, text, bigint) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 7. agency_consignment_pod_photo_list: the same staff. Metadata only; signed URLs are minted by the client.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_consignment_pod_photo_list(p_consignment_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agency_id uuid;
  v_rows jsonb;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(
    ARRAY['dispatcher', 'fleet_manager', 'finance', 'viewer']::text[]
  );

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  IF NOT (v_agency_id IN (SELECT public.agency_caller_agencies(ARRAY['dispatcher', 'fleet_manager', 'finance']::text[]))) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'forbidden_scope');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.agency_consignments c
    WHERE c.id = p_consignment_id AND c.agency_id = v_agency_id
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'id', p.id,
      'storage_path', p.storage_path,
      'content_type', p.content_type,
      'size_bytes', p.size_bytes,
      'created_at', p.created_at
    ) ORDER BY p.created_at, p.id
  ), '[]'::jsonb) INTO v_rows
  FROM public.agency_consignment_pod_photos p
  WHERE p.consignment_id = p_consignment_id AND p.agency_id = v_agency_id;

  RETURN jsonb_build_object(
    'ok', true, 'agency_id', v_agency_id, 'consignment_id', p_consignment_id,
    'max_photos', 3, 'photos', v_rows
  );
END;
$$;

REVOKE ALL ON FUNCTION public.agency_consignment_pod_photo_list(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_consignment_pod_photo_list(uuid) TO authenticated, service_role;
