-- Migration: Video Lesson Prerequisite Lock & Student Video Progress Tracking
-- Date: 2026-12-24
-- Execute in Supabase Dashboard -> SQL Editor before live database testing.
-- Conventions: pb_validate_session, pb_ok / pb_err, SECURITY DEFINER,
--              SET search_path = public, extensions, RLS enabled, REVOKE ALL from anon/authenticated.

BEGIN;

-- ============================================================================
-- 1. Create public.student_video_progress table + RLS
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.student_video_progress (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  course_id text,
  card_id text NOT NULL,
  video_key text NOT NULL DEFAULT '',
  completion_mode text NOT NULL DEFAULT 'EMBED_SEGMENTS'
    CHECK (completion_mode IN ('EMBED_SEGMENTS', 'EXTERNAL_CLICK', 'MANUAL_CHECK', 'ADMIN_OVERRIDE')),
  duration_sec numeric NOT NULL DEFAULT 0,
  covered_segments jsonb NOT NULL DEFAULT '[]'::jsonb,
  covered_pct numeric NOT NULL DEFAULT 0,
  wall_watch_sec numeric NOT NULL DEFAULT 0,
  max_playback_rate numeric NOT NULL DEFAULT 1,
  ended_seen boolean NOT NULL DEFAULT false,
  last_sync_at timestamptz,
  is_completed boolean NOT NULL DEFAULT false,
  manual_checked_at timestamptz,
  completed_at timestamptz,
  override_by_user_id text,
  override_reason text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, card_id, video_key)
);

CREATE INDEX IF NOT EXISTS idx_student_video_progress_user_card
  ON public.student_video_progress (user_id, card_id);

ALTER TABLE public.student_video_progress ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.student_video_progress FROM anon, authenticated;

DROP POLICY IF EXISTS pb_student_video_progress_deny_client ON public.student_video_progress;
CREATE POLICY pb_student_video_progress_deny_client
  ON public.student_video_progress FOR SELECT
  TO anon, authenticated
  USING (false);

DROP POLICY IF EXISTS pb_student_video_progress_service_all ON public.student_video_progress;
CREATE POLICY pb_student_video_progress_service_all
  ON public.student_video_progress FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- ============================================================================
-- 2. Extend public.exam_sets with prerequisite configuration columns
-- ============================================================================
ALTER TABLE public.exam_sets
  ADD COLUMN IF NOT EXISTS prerequisite_card_ids text[] NOT NULL DEFAULT '{}'::text[];

ALTER TABLE public.exam_sets
  ADD COLUMN IF NOT EXISTS prerequisite_mode text NOT NULL DEFAULT 'STRICT_WATCH'
    CHECK (prerequisite_mode IN ('STRICT_WATCH', 'CHECKLIST'));

ALTER TABLE public.exam_sets
  ADD COLUMN IF NOT EXISTS prerequisite_min_pct integer NOT NULL DEFAULT 100
    CHECK (prerequisite_min_pct BETWEEN 1 AND 100);

-- ============================================================================
-- 3. Internal helper: normalize, clamp, merge intervals & compute total + max gap
-- ============================================================================
CREATE OR REPLACE FUNCTION public.pb_merge_video_segments(
  p_existing jsonb,
  p_incoming jsonb,
  p_duration_sec numeric
)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, extensions
AS $$
DECLARE
  v_dur numeric := GREATEST(0, COALESCE(p_duration_sec, 0));
  v_rec record;
  v_has_cur boolean := false;
  v_cur_s numeric := 0;
  v_cur_e numeric := 0;
  v_merged jsonb := '[]'::jsonb;
  v_total numeric := 0;
  v_max_gap numeric := 0;
BEGIN
  IF v_dur <= 0 THEN
    RETURN jsonb_build_object(
      'segments', '[]'::jsonb,
      'totalSec', 0,
      'maxInternalGap', 0
    );
  END IF;

  FOR v_rec IN
    WITH raw_items AS (
      SELECT elem
      FROM jsonb_array_elements(
        CASE WHEN p_existing IS NOT NULL AND jsonb_typeof(p_existing) = 'array' THEN p_existing ELSE '[]'::jsonb END
      ) AS elem
      UNION ALL
      SELECT elem
      FROM jsonb_array_elements(
        CASE WHEN p_incoming IS NOT NULL AND jsonb_typeof(p_incoming) = 'array' THEN p_incoming ELSE '[]'::jsonb END
      ) AS elem
    ),
    parsed AS (
      SELECT
        GREATEST(0, LEAST(v_dur, (elem->>0)::numeric)) AS s,
        GREATEST(0, LEAST(v_dur, (elem->>1)::numeric)) AS e
      FROM raw_items
      WHERE jsonb_typeof(elem) = 'array'
        AND jsonb_array_length(elem) >= 2
        AND (elem->>0) ~ '^-?[0-9]+(\.[0-9]+)?$'
        AND (elem->>1) ~ '^-?[0-9]+(\.[0-9]+)?$'
    )
    SELECT s, e
    FROM parsed
    WHERE e > s
    ORDER BY s ASC, e ASC
  LOOP
    IF NOT v_has_cur THEN
      v_has_cur := true;
      v_cur_s := v_rec.s;
      v_cur_e := v_rec.e;
    ELSIF v_rec.s <= v_cur_e + 0.05 THEN
      IF v_rec.e > v_cur_e THEN
        v_cur_e := v_rec.e;
      END IF;
    ELSE
      v_merged := v_merged || jsonb_build_array(
        jsonb_build_array(ROUND(v_cur_s, 2), ROUND(v_cur_e, 2))
      );
      v_total := v_total + (v_cur_e - v_cur_s);
      IF (v_rec.s - v_cur_e) > v_max_gap THEN
        v_max_gap := v_rec.s - v_cur_e;
      END IF;
      v_cur_s := v_rec.s;
      v_cur_e := v_rec.e;
    END IF;
  END LOOP;

  IF v_has_cur THEN
    v_merged := v_merged || jsonb_build_array(
      jsonb_build_array(ROUND(v_cur_s, 2), ROUND(v_cur_e, 2))
    );
    v_total := v_total + (v_cur_e - v_cur_s);
  END IF;

  RETURN jsonb_build_object(
    'segments', v_merged,
    'totalSec', ROUND(v_total, 3),
    'maxInternalGap', ROUND(v_max_gap, 3)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.pb_merge_video_segments(jsonb, jsonb, numeric) FROM PUBLIC;

-- ============================================================================
-- 4. RPC: pb_student_upsert_video_progress
-- ============================================================================
CREATE OR REPLACE FUNCTION public.pb_student_upsert_video_progress(
  p_session_token text,
  p_card_id text,
  p_course_id text,
  p_video_key text,
  p_completion_mode text,
  p_duration_sec numeric,
  p_new_segments jsonb,
  p_wall_delta_sec numeric,
  p_playback_rate numeric,
  p_ended boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_auth jsonb;
  v_uid text;
  v_card_id text := trim(coalesce(p_card_id, ''));
  v_course_id text := trim(coalesce(p_course_id, ''));
  v_video_key text := trim(coalesce(p_video_key, ''));
  v_mode text := upper(trim(coalesce(p_completion_mode, 'EMBED_SEGMENTS')));
  v_card_course_id text;
  v_row public.student_video_progress%ROWTYPE;
  v_now timestamptz := now();
  v_dur numeric;
  v_rate numeric;
  v_prev_merge jsonb;
  v_new_merge jsonb;
  v_prev_total numeric := 0;
  v_new_total numeric := 0;
  v_max_gap numeric := 0;
  v_added_unique numeric := 0;
  v_elapsed_sec numeric := 0;
  v_max_allowed numeric := 15.0;
  v_rejected_jump boolean := false;
  v_new_pct numeric := 0;
  v_new_wall numeric := 0;
  v_new_max_rate numeric := 1;
  v_new_ended boolean := false;
  v_new_completed boolean := false;
  v_new_completed_at timestamptz;
  v_effective_mode text;
  v_wall_delta numeric;
BEGIN
  v_auth := public.pb_validate_session(p_session_token, ARRAY['STUDENT', 'ADMIN']);
  IF coalesce((v_auth->>'ok')::boolean, false) = false THEN
    RETURN v_auth;
  END IF;
  v_uid := coalesce(v_auth->'data'->>'userId', '');
  IF v_uid = '' THEN
    RETURN public.pb_err('ERR_UNAUTHORIZED', 'Invalid session user.');
  END IF;

  IF v_card_id = '' THEN
    RETURN public.pb_err('ERR_VALIDATION_FAILED', 'card_id is required.');
  END IF;

  IF v_mode NOT IN ('EMBED_SEGMENTS', 'EXTERNAL_CLICK', 'MANUAL_CHECK') THEN
    RETURN public.pb_err('ERR_VALIDATION_FAILED', 'Invalid completion_mode.');
  END IF;

  SELECT c.course_id INTO v_card_course_id
  FROM public.cards c
  WHERE c.card_id = v_card_id
  LIMIT 1;

  IF v_card_course_id IS NULL THEN
    RETURN public.pb_err('ERR_NOT_FOUND', 'Lesson card not found.');
  END IF;

  IF v_course_id = '' THEN
    v_course_id := v_card_course_id;
  END IF;

  SELECT * INTO v_row
  FROM public.student_video_progress
  WHERE user_id = v_uid
    AND card_id = v_card_id
    AND video_key = v_video_key
  FOR UPDATE;

  -- Strictly separate EXTERNAL_CLICK / MANUAL_CHECK from watch segments & is_completed
  IF v_mode IN ('EXTERNAL_CLICK', 'MANUAL_CHECK') THEN
    IF v_row.id IS NULL THEN
      INSERT INTO public.student_video_progress (
        user_id, course_id, card_id, video_key, completion_mode,
        duration_sec, covered_segments, covered_pct, wall_watch_sec,
        max_playback_rate, ended_seen, last_sync_at, is_completed,
        manual_checked_at, completed_at, updated_at
      )
      VALUES (
        v_uid, v_course_id, v_card_id, v_video_key, v_mode,
        GREATEST(0, COALESCE(p_duration_sec, 0)), '[]'::jsonb, 0, 0,
        1, false, NULL, false,
        v_now, NULL, v_now
      )
      RETURNING * INTO v_row;
    ELSE
      UPDATE public.student_video_progress
      SET manual_checked_at = COALESCE(manual_checked_at, v_now),
          course_id = COALESCE(NULLIF(course_id, ''), v_course_id),
          updated_at = v_now
      WHERE id = v_row.id
      RETURNING * INTO v_row;
    END IF;

    RETURN public.pb_ok(jsonb_build_object(
      'cardId', v_row.card_id,
      'courseId', v_row.course_id,
      'videoKey', v_row.video_key,
      'coveredPct', v_row.covered_pct,
      'wallWatchSec', v_row.wall_watch_sec,
      'endedSeen', v_row.ended_seen,
      'isCompleted', v_row.is_completed,
      'manualCheckedAt', v_row.manual_checked_at,
      'completionMode', v_row.completion_mode,
      'completedAt', v_row.completed_at,
      'rejectedJump', false
    ));
  END IF;

  -- EMBED_SEGMENTS mode with server-side merge & anti-spoof validation
  v_dur := GREATEST(COALESCE(p_duration_sec, 0), COALESCE(v_row.duration_sec, 0));
  v_rate := LEAST(GREATEST(COALESCE(p_playback_rate, 1), 1.0), 2.0);

  IF v_row.id IS NULL THEN
    v_prev_merge := jsonb_build_object('segments', '[]'::jsonb, 'totalSec', 0, 'maxInternalGap', 0);
    v_new_merge := public.pb_merge_video_segments('[]'::jsonb, p_new_segments, v_dur);
    v_max_allowed := 15.0;
  ELSE
    v_prev_merge := public.pb_merge_video_segments(v_row.covered_segments, '[]'::jsonb, v_dur);
    v_new_merge := public.pb_merge_video_segments(v_row.covered_segments, p_new_segments, v_dur);
    IF v_row.last_sync_at IS NULL THEN
      v_max_allowed := 15.0;
    ELSE
      v_elapsed_sec := GREATEST(0, EXTRACT(EPOCH FROM (v_now - v_row.last_sync_at)));
      v_max_allowed := (v_elapsed_sec * v_rate) + 4.0;
    END IF;
  END IF;

  v_prev_total := COALESCE((v_prev_merge->>'totalSec')::numeric, 0);
  v_new_total := COALESCE((v_new_merge->>'totalSec')::numeric, 0);
  v_max_gap := COALESCE((v_new_merge->>'maxInternalGap')::numeric, 0);
  v_added_unique := GREATEST(0, v_new_total - v_prev_total);

  IF v_added_unique > v_max_allowed THEN
    v_rejected_jump := true;
    IF v_row.id IS NULL THEN
      RETURN public.pb_ok(jsonb_build_object(
        'cardId', v_card_id,
        'courseId', v_course_id,
        'videoKey', v_video_key,
        'coveredPct', 0,
        'wallWatchSec', 0,
        'endedSeen', false,
        'isCompleted', false,
        'manualCheckedAt', NULL,
        'completionMode', 'EMBED_SEGMENTS',
        'completedAt', NULL,
        'rejectedJump', true
      ));
    ELSE
      RETURN public.pb_ok(jsonb_build_object(
        'cardId', v_row.card_id,
        'courseId', v_row.course_id,
        'videoKey', v_row.video_key,
        'coveredPct', v_row.covered_pct,
        'wallWatchSec', v_row.wall_watch_sec,
        'endedSeen', v_row.ended_seen,
        'isCompleted', v_row.is_completed,
        'manualCheckedAt', v_row.manual_checked_at,
        'completionMode', v_row.completion_mode,
        'completedAt', v_row.completed_at,
        'rejectedJump', true
      ));
    END IF;
  END IF;

  IF v_dur > 0 THEN
    v_new_pct := LEAST(100.0, ROUND((v_new_total / v_dur) * 100.0, 2));
  ELSE
    v_new_pct := COALESCE(v_row.covered_pct, 0);
  END IF;

  v_wall_delta := LEAST(GREATEST(COALESCE(p_wall_delta_sec, 0), 0), GREATEST(15.0, v_max_allowed));
  v_new_wall := ROUND(COALESCE(v_row.wall_watch_sec, 0) + v_wall_delta, 2);
  v_new_max_rate := GREATEST(COALESCE(v_row.max_playback_rate, 1), v_rate);
  v_new_ended := COALESCE(v_row.ended_seen, false) OR COALESCE(p_ended, false);
  v_new_completed := COALESCE(v_row.is_completed, false)
    OR (v_new_pct >= 98.5)
    OR (v_new_pct >= 98.0 AND v_new_ended = true AND v_max_gap <= 3.0);
  v_new_completed_at := CASE
    WHEN v_new_completed THEN COALESCE(v_row.completed_at, v_now)
    ELSE v_row.completed_at
  END;
  v_effective_mode := CASE
    WHEN v_row.id IS NOT NULL AND v_row.completion_mode = 'ADMIN_OVERRIDE' THEN 'ADMIN_OVERRIDE'
    ELSE 'EMBED_SEGMENTS'
  END;

  IF v_row.id IS NULL THEN
    INSERT INTO public.student_video_progress (
      user_id, course_id, card_id, video_key, completion_mode,
      duration_sec, covered_segments, covered_pct, wall_watch_sec,
      max_playback_rate, ended_seen, last_sync_at, is_completed,
      manual_checked_at, completed_at, updated_at
    )
    VALUES (
      v_uid, v_course_id, v_card_id, v_video_key, v_effective_mode,
      v_dur, v_new_merge->'segments', v_new_pct, v_new_wall,
      v_new_max_rate, v_new_ended, v_now, v_new_completed,
      NULL, v_new_completed_at, v_now
    )
    RETURNING * INTO v_row;
  ELSE
    UPDATE public.student_video_progress
    SET course_id = COALESCE(NULLIF(course_id, ''), v_course_id),
        completion_mode = v_effective_mode,
        duration_sec = v_dur,
        covered_segments = v_new_merge->'segments',
        covered_pct = v_new_pct,
        wall_watch_sec = v_new_wall,
        max_playback_rate = v_new_max_rate,
        ended_seen = v_new_ended,
        last_sync_at = v_now,
        is_completed = v_new_completed,
        completed_at = v_new_completed_at,
        updated_at = v_now
    WHERE id = v_row.id
    RETURNING * INTO v_row;
  END IF;

  RETURN public.pb_ok(jsonb_build_object(
    'cardId', v_row.card_id,
    'courseId', v_row.course_id,
    'videoKey', v_row.video_key,
    'durationSec', v_row.duration_sec,
    'coveredSegments', v_row.covered_segments,
    'coveredPct', v_row.covered_pct,
    'wallWatchSec', v_row.wall_watch_sec,
    'endedSeen', v_row.ended_seen,
    'isCompleted', v_row.is_completed,
    'manualCheckedAt', v_row.manual_checked_at,
    'completionMode', v_row.completion_mode,
    'completedAt', v_row.completed_at,
    'rejectedJump', v_rejected_jump
  ));
END;
$$;

REVOKE ALL ON FUNCTION public.pb_student_upsert_video_progress(text, text, text, text, text, numeric, jsonb, numeric, numeric, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pb_student_upsert_video_progress(text, text, text, text, text, numeric, jsonb, numeric, numeric, boolean) TO anon, authenticated, service_role;

-- ============================================================================
-- 5. RPC: pb_student_get_video_progress
-- ============================================================================
CREATE OR REPLACE FUNCTION public.pb_student_get_video_progress(
  p_session_token text,
  p_card_ids text[] DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_auth jsonb;
  v_uid text;
  v_rows jsonb;
BEGIN
  v_auth := public.pb_validate_session(p_session_token, ARRAY['STUDENT', 'ADMIN']);
  IF coalesce((v_auth->>'ok')::boolean, false) = false THEN
    RETURN v_auth;
  END IF;
  v_uid := coalesce(v_auth->'data'->>'userId', '');

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'id', r.id,
      'userId', r.user_id,
      'courseId', r.course_id,
      'cardId', r.card_id,
      'videoKey', r.video_key,
      'completionMode', r.completion_mode,
      'durationSec', r.duration_sec,
      'coveredSegments', r.covered_segments,
      'coveredPct', r.covered_pct,
      'wallWatchSec', r.wall_watch_sec,
      'maxPlaybackRate', r.max_playback_rate,
      'endedSeen', r.ended_seen,
      'lastSyncAt', r.last_sync_at,
      'isCompleted', r.is_completed,
      'manualCheckedAt', r.manual_checked_at,
      'completedAt', r.completed_at,
      'overrideByUserId', r.override_by_user_id,
      'overrideReason', r.override_reason,
      'updatedAt', r.updated_at
    ) ORDER BY r.updated_at DESC
  ), '[]'::jsonb)
  INTO v_rows
  FROM public.student_video_progress r
  WHERE r.user_id = v_uid
    AND (p_card_ids IS NULL OR cardinality(p_card_ids) = 0 OR r.card_id = ANY(p_card_ids));

  RETURN public.pb_ok(jsonb_build_object('progress', v_rows));
END;
$$;

REVOKE ALL ON FUNCTION public.pb_student_get_video_progress(text, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pb_student_get_video_progress(text, text[]) TO anon, authenticated, service_role;

-- ============================================================================
-- 6. RPC: pb_admin_list_student_video_progress
-- ============================================================================
CREATE OR REPLACE FUNCTION public.pb_admin_list_student_video_progress(
  p_session_token text,
  p_target_user_id text,
  p_card_ids text[] DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_auth jsonb;
  v_target_uid text := trim(coalesce(p_target_user_id, ''));
  v_rows jsonb;
BEGIN
  v_auth := public.pb_validate_session(p_session_token, ARRAY['ADMIN']);
  IF coalesce((v_auth->>'ok')::boolean, false) = false THEN
    RETURN v_auth;
  END IF;

  IF v_target_uid = '' THEN
    RETURN public.pb_err('ERR_VALIDATION_FAILED', 'target_user_id is required.');
  END IF;

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'id', r.id,
      'userId', r.user_id,
      'courseId', r.course_id,
      'cardId', r.card_id,
      'videoKey', r.video_key,
      'completionMode', r.completion_mode,
      'durationSec', r.duration_sec,
      'coveredSegments', r.covered_segments,
      'coveredPct', r.covered_pct,
      'wallWatchSec', r.wall_watch_sec,
      'maxPlaybackRate', r.max_playback_rate,
      'endedSeen', r.ended_seen,
      'lastSyncAt', r.last_sync_at,
      'isCompleted', r.is_completed,
      'manualCheckedAt', r.manual_checked_at,
      'completedAt', r.completed_at,
      'overrideByUserId', r.override_by_user_id,
      'overrideReason', r.override_reason,
      'updatedAt', r.updated_at
    ) ORDER BY r.updated_at DESC
  ), '[]'::jsonb)
  INTO v_rows
  FROM public.student_video_progress r
  WHERE r.user_id = v_target_uid
    AND (p_card_ids IS NULL OR cardinality(p_card_ids) = 0 OR r.card_id = ANY(p_card_ids));

  RETURN public.pb_ok(jsonb_build_object('progress', v_rows));
END;
$$;

REVOKE ALL ON FUNCTION public.pb_admin_list_student_video_progress(text, text, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pb_admin_list_student_video_progress(text, text, text[]) TO anon, authenticated, service_role;

-- ============================================================================
-- 7. RPC: pb_admin_override_video_progress
-- ============================================================================
CREATE OR REPLACE FUNCTION public.pb_admin_override_video_progress(
  p_session_token text,
  p_target_user_id text,
  p_card_id text,
  p_course_id text,
  p_video_key text,
  p_is_completed boolean,
  p_reason text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_auth jsonb;
  v_admin_uid text;
  v_target_uid text := trim(coalesce(p_target_user_id, ''));
  v_card_id text := trim(coalesce(p_card_id, ''));
  v_course_id text := trim(coalesce(p_course_id, ''));
  v_video_key text := trim(coalesce(p_video_key, ''));
  v_reason text := left(trim(coalesce(p_reason, '')), 240);
  v_card_course_id text;
  v_now timestamptz := now();
  v_row public.student_video_progress%ROWTYPE;
BEGIN
  v_auth := public.pb_validate_session(p_session_token, ARRAY['ADMIN']);
  IF coalesce((v_auth->>'ok')::boolean, false) = false THEN
    RETURN v_auth;
  END IF;
  v_admin_uid := coalesce(v_auth->'data'->>'userId', '');

  IF v_target_uid = '' OR v_card_id = '' THEN
    RETURN public.pb_err('ERR_VALIDATION_FAILED', 'target_user_id and card_id are required.');
  END IF;

  SELECT c.course_id INTO v_card_course_id
  FROM public.cards c
  WHERE c.card_id = v_card_id
  LIMIT 1;
  IF v_card_course_id IS NULL THEN
    RETURN public.pb_err('ERR_NOT_FOUND', 'Lesson card not found.');
  END IF;
  IF v_course_id = '' THEN
    v_course_id := v_card_course_id;
  END IF;

  IF COALESCE(p_is_completed, false) = true THEN
    INSERT INTO public.student_video_progress (
      user_id, course_id, card_id, video_key, completion_mode,
      is_completed, manual_checked_at, completed_at,
      override_by_user_id, override_reason, updated_at
    )
    VALUES (
      v_target_uid, v_course_id, v_card_id, v_video_key, 'ADMIN_OVERRIDE',
      true, v_now, v_now,
      v_admin_uid, v_reason, v_now
    )
    ON CONFLICT (user_id, card_id, video_key) DO UPDATE
    SET completion_mode = 'ADMIN_OVERRIDE',
        course_id = COALESCE(NULLIF(student_video_progress.course_id, ''), v_course_id),
        is_completed = true,
        manual_checked_at = v_now,
        completed_at = v_now,
        override_by_user_id = v_admin_uid,
        override_reason = v_reason,
        updated_at = v_now
    RETURNING * INTO v_row;
  ELSE
    INSERT INTO public.student_video_progress (
      user_id, course_id, card_id, video_key, completion_mode,
      duration_sec, covered_segments, covered_pct, wall_watch_sec,
      max_playback_rate, ended_seen, last_sync_at, is_completed,
      manual_checked_at, completed_at, override_by_user_id, override_reason, updated_at
    )
    VALUES (
      v_target_uid, v_course_id, v_card_id, v_video_key, 'EMBED_SEGMENTS',
      0, '[]'::jsonb, 0, 0,
      1, false, NULL, false,
      NULL, NULL, v_admin_uid, v_reason, v_now
    )
    ON CONFLICT (user_id, card_id, video_key) DO UPDATE
    SET covered_segments = '[]'::jsonb,
        covered_pct = 0,
        wall_watch_sec = 0,
        ended_seen = false,
        last_sync_at = NULL,
        is_completed = false,
        manual_checked_at = NULL,
        completed_at = NULL,
        completion_mode = 'EMBED_SEGMENTS',
        override_by_user_id = v_admin_uid,
        override_reason = v_reason,
        updated_at = v_now
    RETURNING * INTO v_row;
  END IF;

  RETURN public.pb_ok(jsonb_build_object(
    'id', v_row.id,
    'userId', v_row.user_id,
    'courseId', v_row.course_id,
    'cardId', v_row.card_id,
    'videoKey', v_row.video_key,
    'completionMode', v_row.completion_mode,
    'coveredPct', v_row.covered_pct,
    'wallWatchSec', v_row.wall_watch_sec,
    'endedSeen', v_row.ended_seen,
    'isCompleted', v_row.is_completed,
    'manualCheckedAt', v_row.manual_checked_at,
    'completedAt', v_row.completed_at,
    'overrideByUserId', v_row.override_by_user_id,
    'overrideReason', v_row.override_reason,
    'updatedAt', v_row.updated_at
  ));
END;
$$;

REVOKE ALL ON FUNCTION public.pb_admin_override_video_progress(text, text, text, text, text, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pb_admin_override_video_progress(text, text, text, text, text, boolean, text) TO anon, authenticated, service_role;

COMMIT;
