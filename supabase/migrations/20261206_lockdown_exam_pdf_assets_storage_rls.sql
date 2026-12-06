-- Migration: Lock down Supabase Storage RLS for `exam-pdf-assets` and `private-fonts`
-- Date: 2026-12-06
-- Purpose: Drops the overly permissive `anon, authenticated` INSERT/UPDATE policies on
--          `storage.objects` for `exam-pdf-assets` (created in 20261121_add_exam_pdf_config_and_private_fonts.sql)
--          so unauthenticated callers holding the public SUPABASE_ANON_KEY cannot upload,
--          overwrite, or delete files in `exam-pdf-assets` or `private-fonts`.
--
-- Safe & Idempotent: Review and execute manually in Supabase Dashboard -> SQL Editor.
-- Note: Existing signed-URL reads (`SELECT`) remain intact for portal rendering; Admin asset
--       writes should be performed via `service_role` (or an Admin-verified Edge Function)
--       or a Supabase Auth Admin JWT (`auth.jwt() ->> 'role' = 'service_role'`).

BEGIN;

-- 1. Drop permissive write policies (and any prior service_role policies for idempotency)
DROP POLICY IF EXISTS pb_exam_pdf_assets_insert ON storage.objects;
DROP POLICY IF EXISTS pb_exam_pdf_assets_update ON storage.objects;
DROP POLICY IF EXISTS pb_exam_pdf_assets_delete ON storage.objects;
DROP POLICY IF EXISTS pb_private_fonts_insert ON storage.objects;
DROP POLICY IF EXISTS pb_private_fonts_update ON storage.objects;
DROP POLICY IF EXISTS pb_private_fonts_delete ON storage.objects;
DROP POLICY IF EXISTS pb_exam_pdf_assets_admin_insert ON storage.objects;
DROP POLICY IF EXISTS pb_exam_pdf_assets_admin_update ON storage.objects;
DROP POLICY IF EXISTS pb_exam_pdf_assets_admin_delete ON storage.objects;
DROP POLICY IF EXISTS pb_private_fonts_admin_insert ON storage.objects;
DROP POLICY IF EXISTS pb_private_fonts_admin_update ON storage.objects;
DROP POLICY IF EXISTS pb_private_fonts_admin_delete ON storage.objects;

-- 2. Recreate strict write policies restricted exclusively to `service_role`
--    (Admin Edge Functions / verified backend uploads only; blocks anon & student writes).
CREATE POLICY pb_exam_pdf_assets_admin_insert
  ON storage.objects FOR INSERT
  TO service_role
  WITH CHECK (bucket_id = 'exam-pdf-assets');

CREATE POLICY pb_exam_pdf_assets_admin_update
  ON storage.objects FOR UPDATE
  TO service_role
  USING (bucket_id = 'exam-pdf-assets')
  WITH CHECK (bucket_id = 'exam-pdf-assets');

CREATE POLICY pb_exam_pdf_assets_admin_delete
  ON storage.objects FOR DELETE
  TO service_role
  USING (bucket_id = 'exam-pdf-assets');

CREATE POLICY pb_private_fonts_admin_insert
  ON storage.objects FOR INSERT
  TO service_role
  WITH CHECK (bucket_id = 'private-fonts');

CREATE POLICY pb_private_fonts_admin_update
  ON storage.objects FOR UPDATE
  TO service_role
  USING (bucket_id = 'private-fonts')
  WITH CHECK (bucket_id = 'private-fonts');

CREATE POLICY pb_private_fonts_admin_delete
  ON storage.objects FOR DELETE
  TO service_role
  USING (bucket_id = 'private-fonts');

-- 3. Preserve non-destructive signed-URL read policies (idempotent)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'pb_private_fonts_select'
  ) THEN
    CREATE POLICY pb_private_fonts_select
      ON storage.objects FOR SELECT
      TO anon, authenticated
      USING (bucket_id = 'private-fonts');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'pb_exam_pdf_assets_select'
  ) THEN
    CREATE POLICY pb_exam_pdf_assets_select
      ON storage.objects FOR SELECT
      TO anon, authenticated
      USING (bucket_id = 'exam-pdf-assets');
  END IF;
END $$;

COMMIT;
