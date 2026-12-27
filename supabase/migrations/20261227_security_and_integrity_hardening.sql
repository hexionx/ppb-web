-- Migration: Comprehensive Security, Exam Integrity, Payment & Storage Hardening
-- Date: 2026-12-27
-- Addresses all Critical, High, and DB-layer Medium/Low findings from the 2026-12-27 audit:
--   - Critical #1/#2 & High #17: Prevent unpublished exam scores/marks leaks via RLS, grading RPC, and safe read RPCs
--   - Critical #3: Enforce release policies & question membership scoping in pb_exam_load_questions_secure
--   - Critical #4, High #6/#14/#16: Harden exam_attempts, attempt_items, and attempt_responses RLS + BEFORE triggers
--   - Critical #5, Medium #19/#26: Recompute payment totals server-side & freeze immutable billing columns / status transitions
--   - High #7/#8: Lock down public.files SELECT & unify download access authorization RPC
--   - High #9: Hide draft exams/items and server-sanitize exam_sets.pdf_config via RPC
--   - High #13, Medium #24: Restrict student_integrity_profiles writes & exam_integrity_reviews reads to ADMIN + safe RPC
--   - Medium #20: Lock down private-fonts storage bucket SELECT to service_role only (served via authenticated Edge Function)
--   - Medium #23: Require password or authorized session in pb_get_integrity_lock_status
--   - Medium #25: Require status = 'PUBLISHED' on student assessment_scores SELECT
--   - Medium #27, Low #31/#32: Default table privileges, trigger EXECUTE revokes, explicit login_challenges policies

-- ============================================================================
-- 1. Core Authorization & Release Policy Helpers (SECURITY DEFINER)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.pb_student_can_access_exam(
  p_user_id text,
  p_exam_set_id text
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_uid text := trim(coalesce(p_user_id, ''));
  v_eid text := trim(coalesce(p_exam_set_id, ''));
  v_ex public.exam_sets%ROWTYPE;
  v_stu_status text;
  v_crs_revoked boolean := false;
  v_enrolled boolean := false;
BEGIN
  IF v_uid = '' OR v_eid = '' THEN
    RETURN false;
  END IF;

  SELECT * INTO v_ex
  FROM public.exam_sets
  WHERE exam_set_id = v_eid
  LIMIT 1;

  IF v_ex.exam_set_id IS NULL OR upper(coalesce(v_ex.status, '')) NOT IN ('PUBLISHED', 'CLOSED') THEN
    RETURN false;
  END IF;

  SELECT upper(coalesce(a.assignment_status, '')) INTO v_stu_status
  FROM public.exam_assignments a
  WHERE a.exam_set_id = v_eid
    AND upper(coalesce(a.target_type, '')) = 'STUDENT'
    AND a.student_user_id = v_uid
  ORDER BY a.updated_at_utc DESC NULLS LAST
  LIMIT 1;

  IF v_stu_status = 'REVOKED' THEN
    RETURN false;
  END IF;
  IF v_stu_status = 'ASSIGNED' THEN
    RETURN true;
  END IF;

  IF upper(coalesce(v_ex.assignment_scope, 'COURSE_ENROLLED')) = 'SELECTED_STUDENTS' THEN
    RETURN false;
  END IF;

  IF coalesce(trim(v_ex.course_id), '') = '' THEN
    RETURN false;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.exam_assignments a
    WHERE a.exam_set_id = v_eid
      AND upper(coalesce(a.target_type, '')) = 'COURSE'
      AND a.course_id = v_ex.course_id
      AND upper(coalesce(a.assignment_status, '')) = 'REVOKED'
  ) INTO v_crs_revoked;

  IF v_crs_revoked THEN
    RETURN false;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.enrollments e
    WHERE e.user_id = v_uid
      AND e.course_id = v_ex.course_id
      AND upper(coalesce(e.status, '')) = 'ACTIVE'
  ) INTO v_enrolled;

  RETURN v_enrolled;
END;
$$;

CREATE OR REPLACE FUNCTION public.pb_student_can_access_exam_version(
  p_user_id text,
  p_exam_set_id text,
  p_exam_version_id text
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_uid text := trim(coalesce(p_user_id, ''));
  v_eid text := trim(coalesce(p_exam_set_id, ''));
  v_vid text := trim(coalesce(p_exam_version_id, ''));
  v_ex public.exam_sets%ROWTYPE;
BEGIN
  IF v_uid = '' OR v_vid = '' THEN
    RETURN false;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.exam_attempts a
    WHERE a.student_user_id = v_uid
      AND a.exam_version_id = v_vid
  ) THEN
    RETURN true;
  END IF;

  IF v_eid = '' THEN
    SELECT ev.exam_set_id INTO v_eid
    FROM public.exam_versions ev
    WHERE ev.exam_version_id = v_vid
    LIMIT 1;
  END IF;

  IF coalesce(v_eid, '') = '' THEN
    RETURN false;
  END IF;

  IF NOT public.pb_student_can_access_exam(v_uid, v_eid) THEN
    RETURN false;
  END IF;

  SELECT * INTO v_ex
  FROM public.exam_sets
  WHERE exam_set_id = v_eid
  LIMIT 1;

  RETURN v_ex.exam_set_id IS NOT NULL
    AND coalesce(v_ex.active_exam_version_id, '') = v_vid;
END;
$$;

CREATE OR REPLACE FUNCTION public.pb_is_attempt_published_for_rls(
  p_exam_set_id text,
  p_grading_status text,
  p_publication_status text
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_pub text := upper(coalesce(p_publication_status, 'UNPUBLISHED'));
  v_grad text := upper(coalesce(p_grading_status, 'NOT_GRADED'));
  v_ex public.exam_sets%ROWTYPE;
BEGIN
  IF v_pub = 'PUBLISHED' THEN
    RETURN true;
  END IF;
  IF v_pub = 'WITHHELD' THEN
    RETURN false;
  END IF;
  IF v_grad NOT IN ('GRADED', 'REGRADED') THEN
    RETURN false;
  END IF;

  SELECT * INTO v_ex
  FROM public.exam_sets
  WHERE exam_set_id = trim(coalesce(p_exam_set_id, ''))
  LIMIT 1;

  IF v_ex.exam_set_id IS NULL THEN
    RETURN false;
  END IF;

  IF upper(coalesce(v_ex.score_release_policy, '')) = 'IMMEDIATE_AUTO' THEN
    RETURN true;
  END IF;
  IF upper(coalesce(v_ex.score_release_policy, '')) = 'SCHEDULED'
     AND v_ex.score_release_at_utc IS NOT NULL
     AND v_ex.score_release_at_utc <= now() THEN
    RETURN true;
  END IF;
  IF upper(coalesce(v_ex.score_release_policy, '')) = 'AFTER_CLOSE'
     AND v_ex.close_at_utc IS NOT NULL
     AND v_ex.close_at_utc <= now() THEN
    RETURN true;
  END IF;

  RETURN false;
END;
$$;

CREATE OR REPLACE FUNCTION public.pb_are_attempt_explanations_released(
  p_attempt_id text,
  p_user_id text
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_att public.exam_attempts%ROWTYPE;
  v_ex public.exam_sets%ROWTYPE;
  v_asg public.exam_assignments%ROWTYPE;
  v_pol jsonb;
  v_enable boolean := true;
  v_rule text;
  v_used integer := 0;
  v_max_att integer := 0;
  v_best_pct numeric := 0;
  v_req_pct numeric := 60;
  v_eff_close timestamptz;
  v_sched_raw text;
  v_sched_ts timestamptz;
BEGIN
  SELECT * INTO v_att
  FROM public.exam_attempts
  WHERE attempt_id = trim(coalesce(p_attempt_id, ''))
  LIMIT 1;

  IF v_att.attempt_id IS NULL OR v_att.student_user_id <> trim(coalesce(p_user_id, '')) THEN
    RETURN false;
  END IF;

  IF upper(coalesce(v_att.attempt_status, '')) NOT IN ('SUBMITTED', 'EXPIRED_SUBMITTED') THEN
    RETURN false;
  END IF;

  SELECT * INTO v_ex
  FROM public.exam_sets
  WHERE exam_set_id = v_att.exam_set_id
  LIMIT 1;

  IF v_ex.exam_set_id IS NULL THEN
    RETURN false;
  END IF;

  IF NOT public.pb_is_attempt_published_for_rls(v_att.exam_set_id, v_att.grading_status, v_att.publication_status) THEN
    RETURN false;
  END IF;

  v_pol := CASE
    WHEN v_ex.pdf_config IS NOT NULL
         AND jsonb_typeof(v_ex.pdf_config->'solutionAccessPolicy') = 'object'
      THEN v_ex.pdf_config->'solutionAccessPolicy'
    ELSE NULL
  END;

  IF v_pol IS NOT NULL AND v_pol ? 'enableSolutions' THEN
    v_enable := coalesce((v_pol->>'enableSolutions')::boolean, true);
  ELSIF upper(coalesce(v_ex.explanation_release_policy, '')) = 'NEVER' THEN
    v_enable := false;
  END IF;

  IF NOT v_enable THEN
    RETURN false;
  END IF;

  IF upper(coalesce(v_att.explanation_status, '')) = 'RELEASED' THEN
    RETURN true;
  END IF;

  v_rule := upper(trim(coalesce(
    v_pol->>'unlockRule',
    CASE upper(coalesce(v_ex.explanation_release_policy, 'WITH_SCORE'))
      WHEN 'WITH_SCORE' THEN 'IMMEDIATE_WITH_SCORE'
      WHEN 'SCHEDULED' THEN 'SCHEDULED_AT'
      WHEN 'AFTER_CLOSE' THEN 'AFTER_EXAM_CLOSE'
      WHEN 'MANUAL_ADMIN' THEN 'MANUAL_ADMIN'
      WHEN 'NEVER' THEN 'NEVER'
      ELSE 'MANUAL_ADMIN'
    END
  )));

  IF v_rule = 'IMMEDIATE_WITH_SCORE' THEN
    RETURN true;
  END IF;

  SELECT * INTO v_asg
  FROM public.exam_assignments
  WHERE exam_set_id = v_ex.exam_set_id
    AND upper(coalesce(target_type, '')) = 'STUDENT'
    AND student_user_id = v_att.student_user_id
    AND upper(coalesce(assignment_status, '')) = 'ASSIGNED'
  ORDER BY updated_at_utc DESC NULLS LAST
  LIMIT 1;

  IF v_rule = 'AFTER_ALL_ATTEMPTS' THEN
    SELECT count(*)::integer INTO v_used
    FROM public.exam_attempts a
    WHERE a.exam_set_id = v_ex.exam_set_id
      AND a.student_user_id = v_att.student_user_id
      AND a.attempt_status <> 'INVALIDATED'
      AND NOT coalesce(a.invalidation_overturned, false);

    v_max_att := CASE
      WHEN coalesce(v_ex.max_attempts, 0) = 0 THEN 0
      ELSE coalesce(v_ex.max_attempts, 0) + coalesce(v_asg.extra_attempts_granted, 0)
    END;

    IF v_max_att > 0 THEN
      RETURN v_used >= v_max_att;
    ELSE
      RETURN v_used >= 1 OR upper(coalesce(v_att.grading_status, '')) IN ('GRADED', 'REGRADED');
    END IF;
  END IF;

  IF v_rule = 'MIN_SCORE_THRESHOLD' THEN
    IF v_pol IS NOT NULL AND nullif(trim(coalesce(v_pol->>'minScorePct', '')), '') IS NOT NULL THEN
      BEGIN
        v_req_pct := (v_pol->>'minScorePct')::numeric;
      EXCEPTION WHEN OTHERS THEN
        v_req_pct := coalesce(v_ex.pass_threshold_pct, 60)::numeric;
      END;
    ELSE
      v_req_pct := coalesce(v_ex.pass_threshold_pct, 60)::numeric;
    END IF;

    SELECT coalesce(max(round(coalesce(a.percentage_bp, 0)::numeric / 10.0) / 10.0), 0)
    INTO v_best_pct
    FROM public.exam_attempts a
    WHERE a.exam_set_id = v_ex.exam_set_id
      AND a.student_user_id = v_att.student_user_id
      AND a.attempt_status IN ('SUBMITTED', 'EXPIRED_SUBMITTED')
      AND public.pb_is_attempt_published_for_rls(a.exam_set_id, a.grading_status, a.publication_status);

    RETURN v_best_pct >= v_req_pct;
  END IF;

  IF v_rule = 'AFTER_EXAM_CLOSE' THEN
    v_eff_close := coalesce(v_asg.override_deadline_utc, v_ex.close_at_utc);
    RETURN v_eff_close IS NOT NULL AND v_eff_close <= now();
  END IF;

  IF v_rule = 'SCHEDULED_AT' THEN
    v_sched_raw := nullif(trim(coalesce(v_pol->>'scheduledAtUtc', '')), '');
    IF v_sched_raw IS NOT NULL THEN
      BEGIN
        v_sched_ts := v_sched_raw::timestamptz;
      EXCEPTION WHEN OTHERS THEN
        v_sched_ts := v_ex.explanation_release_at_utc;
      END;
    ELSE
      v_sched_ts := v_ex.explanation_release_at_utc;
    END IF;
    RETURN v_sched_ts IS NOT NULL AND v_sched_ts <= now();
  END IF;

  RETURN false;
END;
$$;

CREATE OR REPLACE FUNCTION public.pb_student_can_access_exam_solution_pdf(
  p_user_id text,
  p_exam_set_id text
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_ex public.exam_sets%ROWTYPE;
  v_pol jsonb;
  v_att_id text;
BEGIN
  IF NOT public.pb_student_can_access_exam(p_user_id, p_exam_set_id) THEN
    RETURN false;
  END IF;

  SELECT * INTO v_ex
  FROM public.exam_sets
  WHERE exam_set_id = trim(coalesce(p_exam_set_id, ''))
  LIMIT 1;
  IF v_ex.exam_set_id IS NULL THEN
    RETURN false;
  END IF;

  v_pol := CASE
    WHEN v_ex.pdf_config IS NOT NULL AND jsonb_typeof(v_ex.pdf_config->'solutionAccessPolicy') = 'object'
      THEN v_ex.pdf_config->'solutionAccessPolicy'
    ELSE NULL
  END;

  IF v_pol IS NOT NULL THEN
    IF coalesce((v_pol->>'enableSolutions')::boolean, true) = false THEN
      RETURN false;
    END IF;
    IF coalesce((v_pol->>'allowSolutionPdfDownload')::boolean, true) = false THEN
      RETURN false;
    END IF;
  END IF;

  FOR v_att_id IN
    SELECT a.attempt_id
    FROM public.exam_attempts a
    WHERE a.exam_set_id = v_ex.exam_set_id
      AND a.student_user_id = trim(coalesce(p_user_id, ''))
      AND a.attempt_status IN ('SUBMITTED', 'EXPIRED_SUBMITTED')
  LOOP
    IF public.pb_are_attempt_explanations_released(v_att_id, p_user_id) THEN
      RETURN true;
    END IF;
  END LOOP;

  RETURN false;
END;
$$;

CREATE OR REPLACE FUNCTION public.pb_is_only_solution_pdf_ref(
  p_ex public.exam_sets,
  p_file_id text,
  p_drive_file_id text
)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_fid text := trim(coalesce(p_file_id, ''));
  v_did text := trim(coalesce(p_drive_file_id, ''));
  v_cfg jsonb := coalesce(p_ex.pdf_config, '{}'::jsonb);
  v_sol_matched boolean := false;
  v_rest text;
BEGIN
  IF coalesce(trim(p_ex.cover_image_file_id), '') IN (v_fid, v_did) AND coalesce(trim(p_ex.cover_image_file_id), '') <> '' THEN
    RETURN false;
  END IF;
  IF jsonb_typeof(v_cfg) <> 'object' THEN
    RETURN false;
  END IF;

  IF (v_fid <> '' AND (
      trim(coalesce(v_cfg->>'solutionPdfFileId', '')) = v_fid OR
      trim(coalesce(v_cfg->>'answerKeyPdfFileId', '')) = v_fid OR
      trim(coalesce(v_cfg->>'solutionFileId', '')) = v_fid OR
      trim(coalesce(v_cfg->>'solution_pdf_file_id', '')) = v_fid
    )) OR (v_did <> '' AND (
      trim(coalesce(v_cfg->>'solutionPdfFileId', '')) = v_did OR
      trim(coalesce(v_cfg->>'answerKeyPdfFileId', '')) = v_did OR
      trim(coalesce(v_cfg->>'solutionFileId', '')) = v_did OR
      trim(coalesce(v_cfg->>'solution_pdf_file_id', '')) = v_did
    )) THEN
    v_sol_matched := true;
  END IF;

  IF NOT v_sol_matched THEN
    RETURN false;
  END IF;

  v_rest := (v_cfg - 'solutionPdfFileId' - 'answerKeyPdfFileId' - 'solutionFileId' - 'solution_pdf_file_id')::text;
  IF (v_fid <> '' AND position(v_fid IN v_rest) > 0) OR (v_did <> '' AND position(v_did IN v_rest) > 0) THEN
    RETURN false;
  END IF;

  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.pb_student_can_access_file(
  p_user_id text,
  p_file_id text,
  p_drive_file_id text,
  p_purpose text,
  p_course_id text,
  p_owner_user_id text
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_uid text := trim(coalesce(p_user_id, ''));
  v_fid text := trim(coalesce(p_file_id, ''));
  v_did text := trim(coalesce(p_drive_file_id, ''));
  v_purp text := upper(trim(coalesce(p_purpose, '')));
  v_cid text := trim(coalesce(p_course_id, ''));
  v_owner text := trim(coalesce(p_owner_user_id, ''));
  v_ex public.exam_sets%ROWTYPE;
  v_matched_exam boolean := false;
BEGIN
  IF v_purp IN ('SCHOOL_LOGO', 'INSTRUCTOR_PORTRAIT', 'HERO_SHUFFLE_CARD') THEN
    RETURN true;
  END IF;

  IF v_uid = '' THEN
    RETURN false;
  END IF;

  IF v_purp = 'PROMPTPAY_QR_IMAGE' THEN
    RETURN true;
  END IF;

  IF v_purp = 'PAYMENT_RECEIPT' THEN
    RETURN v_owner <> '' AND v_owner = v_uid;
  END IF;

  -- Explanation attachments: ONLY if referenced in a question on an attempt whose explanations are released
  IF v_purp = 'EXPLANATION_ATTACHMENT' THEN
    RETURN EXISTS (
      SELECT 1
      FROM public.exam_attempts a
      JOIN public.attempt_items ai ON ai.attempt_id = a.attempt_id
      JOIN public.question_versions qv ON qv.question_version_id = ai.question_version_id
      WHERE a.student_user_id = v_uid
        AND a.attempt_status IN ('SUBMITTED', 'EXPIRED_SUBMITTED')
        AND (
          (v_fid <> '' AND position(v_fid IN coalesce(qv.explanation_richtext_json::text, '')) > 0)
          OR (v_did <> '' AND position(v_did IN coalesce(qv.explanation_richtext_json::text, '')) > 0)
        )
        AND public.pb_are_attempt_explanations_released(a.attempt_id, v_uid)
    );
  END IF;

  -- Question diagrams / PDFs: ONLY if referenced in an accessible exam's active version, own attempt items, or enrolled course
  IF v_purp IN ('QUESTION_IMAGE', 'QUESTION_PDF') THEN
    IF v_cid <> '' AND EXISTS (
      SELECT 1 FROM public.enrollments e
      WHERE e.user_id = v_uid AND e.course_id = v_cid AND upper(coalesce(e.status, '')) = 'ACTIVE'
    ) THEN
      RETURN true;
    END IF;

    IF EXISTS (
      SELECT 1
      FROM public.attempt_items ai
      JOIN public.exam_attempts a ON a.attempt_id = ai.attempt_id
      JOIN public.question_versions qv ON qv.question_version_id = ai.question_version_id
      LEFT JOIN public.shared_stimuli st ON st.stimulus_id = qv.stimulus_id
      WHERE a.student_user_id = v_uid
        AND (
          (v_fid <> '' AND (
            coalesce(qv.image_file_id, '') = v_fid
            OR coalesce(st.image_file_id, '') = v_fid
            OR position(v_fid IN coalesce(qv.stem_richtext_json::text, '')) > 0
            OR position(v_fid IN coalesce(st.content_richtext_json::text, '')) > 0
            OR EXISTS (
              SELECT 1 FROM public.question_options qo
              WHERE qo.question_version_id = qv.question_version_id
                AND (
                  coalesce(qo.image_file_id, '') = v_fid
                  OR position(v_fid IN coalesce(qo.content_richtext_json::text, '')) > 0
                )
            )
          ))
          OR (v_did <> '' AND (
            coalesce(qv.image_file_id, '') = v_did
            OR coalesce(st.image_file_id, '') = v_did
            OR position(v_did IN coalesce(qv.stem_richtext_json::text, '')) > 0
            OR position(v_did IN coalesce(st.content_richtext_json::text, '')) > 0
            OR EXISTS (
              SELECT 1 FROM public.question_options qo
              WHERE qo.question_version_id = qv.question_version_id
                AND (
                  coalesce(qo.image_file_id, '') = v_did
                  OR position(v_did IN coalesce(qo.content_richtext_json::text, '')) > 0
                )
            )
          ))
        )
    ) THEN
      RETURN true;
    END IF;

    RETURN EXISTS (
      SELECT 1
      FROM public.exam_sets es
      JOIN public.exam_items ei ON ei.exam_version_id = es.active_exam_version_id
      JOIN public.question_versions qv ON qv.question_version_id = ei.question_version_id
      LEFT JOIN public.shared_stimuli st ON st.stimulus_id = qv.stimulus_id
      WHERE es.status IN ('PUBLISHED', 'CLOSED')
        AND public.pb_student_can_access_exam(v_uid, es.exam_set_id)
        AND (
          (v_fid <> '' AND (
            coalesce(qv.image_file_id, '') = v_fid
            OR coalesce(st.image_file_id, '') = v_fid
            OR position(v_fid IN coalesce(qv.stem_richtext_json::text, '')) > 0
            OR position(v_fid IN coalesce(st.content_richtext_json::text, '')) > 0
            OR EXISTS (
              SELECT 1 FROM public.question_options qo
              WHERE qo.question_version_id = qv.question_version_id
                AND (
                  coalesce(qo.image_file_id, '') = v_fid
                  OR position(v_fid IN coalesce(qo.content_richtext_json::text, '')) > 0
                )
            )
          ))
          OR (v_did <> '' AND (
            coalesce(qv.image_file_id, '') = v_did
            OR coalesce(st.image_file_id, '') = v_did
            OR position(v_did IN coalesce(qv.stem_richtext_json::text, '')) > 0
            OR position(v_did IN coalesce(st.content_richtext_json::text, '')) > 0
            OR EXISTS (
              SELECT 1 FROM public.question_options qo
              WHERE qo.question_version_id = qv.question_version_id
                AND (
                  coalesce(qo.image_file_id, '') = v_did
                  OR position(v_did IN coalesce(qo.content_richtext_json::text, '')) > 0
                )
            )
          ))
        )
    );
  END IF;

  -- Check if bound to any exam_set (cover or pdf_config, including solution PDF policy)
  FOR v_ex IN
    SELECT *
    FROM public.exam_sets es
    WHERE (v_fid <> '' AND (
            coalesce(es.cover_image_file_id, '') = v_fid
            OR position(v_fid IN coalesce(es.pdf_config::text, '')) > 0
          ))
       OR (v_did <> '' AND (
            coalesce(es.cover_image_file_id, '') = v_did
            OR position(v_did IN coalesce(es.pdf_config::text, '')) > 0
          ))
  LOOP
    v_matched_exam := true;
    IF upper(coalesce(v_ex.status, '')) NOT IN ('PUBLISHED', 'CLOSED') THEN
      CONTINUE;
    END IF;
    IF NOT public.pb_student_can_access_exam(v_uid, v_ex.exam_set_id) THEN
      CONTINUE;
    END IF;
    IF public.pb_is_only_solution_pdf_ref(v_ex, v_fid, v_did) THEN
      IF public.pb_student_can_access_exam_solution_pdf(v_uid, v_ex.exam_set_id) THEN
        RETURN true;
      END IF;
    ELSE
      RETURN true;
    END IF;
  END LOOP;

  IF v_matched_exam THEN
    RETURN false;
  END IF;

  -- Direct course-bound file check
  IF v_cid <> '' THEN
    RETURN EXISTS (
      SELECT 1
      FROM public.enrollments e
      WHERE e.user_id = v_uid
        AND e.course_id = v_cid
        AND upper(coalesce(e.status, '')) = 'ACTIVE'
    );
  END IF;

  -- Unbound course_id fallback: allow ONLY if referenced by a published card, linked assessment, or course cover in an enrolled course
  IF v_fid <> '' AND (
    EXISTS (
      SELECT 1
      FROM public.courses c
      JOIN public.enrollments e ON e.course_id = c.course_id AND e.user_id = v_uid AND upper(coalesce(e.status, '')) = 'ACTIVE'
      WHERE c.cover_file_id = v_fid
    )
    OR EXISTS (
      SELECT 1
      FROM public.cards crd
      JOIN public.enrollments e ON e.course_id = crd.course_id AND e.user_id = v_uid AND upper(coalesce(e.status, '')) = 'ACTIVE'
      WHERE upper(coalesce(crd.status, '')) = 'PUBLISHED'
        AND (
          crd.image_file_id = v_fid
          OR position(v_fid IN coalesce(crd.content_richtext_json::text, '')) > 0
        )
    )
    OR EXISTS (
      SELECT 1
      FROM public.assessments asm
      JOIN public.cards crd ON crd.assessment_id = asm.assessment_id AND upper(coalesce(crd.status, '')) = 'PUBLISHED'
      JOIN public.enrollments e ON e.course_id = crd.course_id AND e.user_id = v_uid AND upper(coalesce(e.status, '')) = 'ACTIVE'
      WHERE upper(coalesce(asm.status, '')) = 'ACTIVE'
        AND asm.pdf_file_id = v_fid
    )
    OR EXISTS (
      SELECT 1
      FROM public.assessments asm
      JOIN public.exam_sets es ON es.assessment_id = asm.assessment_id
      WHERE upper(coalesce(asm.status, '')) = 'ACTIVE'
        AND asm.pdf_file_id = v_fid
        AND public.pb_student_can_access_exam(v_uid, es.exam_set_id)
    )
  ) THEN
    RETURN true;
  END IF;

  -- Closed by default for any other unassociated / admin-only files
  RETURN false;
END;
$$;

-- ============================================================================
-- 2. Safe Server-Sanitized Student RPCs
-- ============================================================================

CREATE OR REPLACE FUNCTION public.pb_check_file_download_access(
  p_session_token text,
  p_file_id text DEFAULT NULL,
  p_drive_file_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_auth jsonb;
  v_uid text;
  v_role text;
  v_fid text := nullif(trim(coalesce(p_file_id, '')), '');
  v_did text := nullif(trim(coalesce(p_drive_file_id, '')), '');
  v_file public.files%ROWTYPE;
  v_allowed boolean := false;
BEGIN
  v_auth := public.pb_validate_session(p_session_token, ARRAY['STUDENT', 'ADMIN']);
  IF coalesce((v_auth->>'ok')::boolean, false) = false THEN
    RETURN v_auth;
  END IF;
  v_uid := coalesce(v_auth->'data'->>'userId', '');
  v_role := upper(coalesce(v_auth->'data'->>'role', 'STUDENT'));

  IF v_fid IS NOT NULL THEN
    SELECT * INTO v_file FROM public.files WHERE file_id = v_fid AND status = 'ACTIVE' LIMIT 1;
  ELSIF v_did IS NOT NULL THEN
    SELECT * INTO v_file FROM public.files WHERE drive_file_id = v_did AND status = 'ACTIVE' LIMIT 1;
  END IF;

  IF v_role = 'ADMIN' THEN
    RETURN public.pb_ok(jsonb_build_object(
      'allowed', true,
      'file', CASE WHEN v_file.file_id IS NOT NULL THEN to_jsonb(v_file) ELSE NULL END
    ));
  END IF;

  IF v_file.file_id IS NULL THEN
    RETURN public.pb_ok(jsonb_build_object('allowed', false, 'reason', 'NOT_FOUND'));
  END IF;

  v_allowed := public.pb_student_can_access_file(
    v_uid,
    v_file.file_id,
    v_file.drive_file_id,
    v_file.purpose,
    v_file.course_id,
    v_file.owner_user_id
  );

  RETURN public.pb_ok(jsonb_build_object(
    'allowed', v_allowed,
    'file', CASE WHEN v_allowed THEN to_jsonb(v_file) ELSE NULL END
  ));
END;
$$;

CREATE OR REPLACE FUNCTION public.pb_student_list_accessible_exam_sets(
  p_session_token text,
  p_exam_set_id text DEFAULT NULL,
  p_course_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_auth jsonb;
  v_uid text;
  v_role text;
  v_eid text := nullif(trim(coalesce(p_exam_set_id, '')), '');
  v_cid text := nullif(trim(coalesce(p_course_id, '')), '');
  v_rows jsonb := '[]'::jsonb;
  v_ex public.exam_sets%ROWTYPE;
  v_cfg jsonb;
  v_has_pub boolean;
  v_can_sol_pdf boolean;
BEGIN
  v_auth := public.pb_validate_session(p_session_token, ARRAY['STUDENT', 'ADMIN']);
  IF coalesce((v_auth->>'ok')::boolean, false) = false THEN
    RETURN v_auth;
  END IF;
  v_uid := coalesce(v_auth->'data'->>'userId', '');
  v_role := upper(coalesce(v_auth->'data'->>'role', 'STUDENT'));

  FOR v_ex IN
    SELECT *
    FROM public.exam_sets es
    WHERE es.status IN ('PUBLISHED', 'CLOSED')
      AND (v_eid IS NULL OR es.exam_set_id = v_eid)
      AND (v_cid IS NULL OR es.course_id = v_cid)
    ORDER BY es.created_at_utc ASC
  LOOP
    IF v_role = 'ADMIN' THEN
      v_rows := v_rows || jsonb_build_array(to_jsonb(v_ex));
    ELSIF public.pb_student_can_access_exam(v_uid, v_ex.exam_set_id) THEN
      v_cfg := coalesce(v_ex.pdf_config, '{}'::jsonb);
      IF jsonb_typeof(v_cfg) = 'object' THEN
        v_cfg := v_cfg - 'expectedSetCode' - 'excludedAttemptIds' - 'excludedUserIds';

        SELECT EXISTS (
          SELECT 1
          FROM public.exam_attempts a
          WHERE a.exam_set_id = v_ex.exam_set_id
            AND a.student_user_id = v_uid
            AND a.attempt_status IN ('SUBMITTED', 'EXPIRED_SUBMITTED')
            AND public.pb_is_attempt_published_for_rls(a.exam_set_id, a.grading_status, a.publication_status)
        ) INTO v_has_pub;

        IF NOT v_has_pub THEN
          v_cfg := v_cfg - 'classStatsSnapshot';
        END IF;

        v_can_sol_pdf := public.pb_student_can_access_exam_solution_pdf(v_uid, v_ex.exam_set_id);
        IF NOT v_can_sol_pdf THEN
          v_cfg := v_cfg - 'solutionPdfFileId' - 'answerKeyPdfFileId' - 'solutionFileId' - 'solution_pdf_file_id';
        END IF;
      END IF;

      v_rows := v_rows || jsonb_build_array(
        to_jsonb(v_ex) || jsonb_build_object('pdf_config', v_cfg, 'draft_exam_version_id', '')
      );
    END IF;
  END LOOP;

  RETURN public.pb_ok(jsonb_build_object('examSets', v_rows));
END;
$$;

CREATE OR REPLACE FUNCTION public.pb_student_list_own_attempts(
  p_session_token text,
  p_exam_set_id text DEFAULT NULL,
  p_attempt_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_auth jsonb;
  v_uid text;
  v_role text;
  v_eid text := nullif(trim(coalesce(p_exam_set_id, '')), '');
  v_aid text := nullif(trim(coalesce(p_attempt_id, '')), '');
  v_rows jsonb := '[]'::jsonb;
  v_att public.exam_attempts%ROWTYPE;
  v_pub boolean;
BEGIN
  v_auth := public.pb_validate_session(p_session_token, ARRAY['STUDENT', 'ADMIN']);
  IF coalesce((v_auth->>'ok')::boolean, false) = false THEN
    RETURN v_auth;
  END IF;
  v_uid := coalesce(v_auth->'data'->>'userId', '');
  v_role := upper(coalesce(v_auth->'data'->>'role', 'STUDENT'));

  FOR v_att IN
    SELECT *
    FROM public.exam_attempts a
    WHERE (
      (v_role = 'ADMIN' AND v_aid IS NOT NULL AND a.attempt_id = v_aid)
      OR (a.student_user_id = v_uid
          AND (v_eid IS NULL OR a.exam_set_id = v_eid)
          AND (v_aid IS NULL OR a.attempt_id = v_aid))
    )
    ORDER BY a.attempt_number ASC, a.created_at_utc ASC
  LOOP
    IF v_role = 'ADMIN' THEN
      v_rows := v_rows || jsonb_build_array(to_jsonb(v_att));
    ELSE
      v_pub := public.pb_is_attempt_published_for_rls(v_att.exam_set_id, v_att.grading_status, v_att.publication_status);
      IF v_pub THEN
        v_rows := v_rows || jsonb_build_array(to_jsonb(v_att));
      ELSE
        v_rows := v_rows || jsonb_build_array(
          to_jsonb(v_att) || jsonb_build_object(
            'auto_score_bp', 0,
            'manual_score_bp', 0,
            'total_score_bp', 0,
            'percentage_bp', 0,
            'passed_flag', false,
            'current_result_revision_id', ''
          )
        );
      END IF;
    END IF;
  END LOOP;

  RETURN public.pb_ok(jsonb_build_object('attempts', v_rows));
END;
$$;

CREATE OR REPLACE FUNCTION public.pb_student_get_attempt_responses(
  p_session_token text,
  p_attempt_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_auth jsonb;
  v_uid text;
  v_role text;
  v_aid text := trim(coalesce(p_attempt_id, ''));
  v_att public.exam_attempts%ROWTYPE;
  v_pub boolean := false;
  v_rows jsonb := '[]'::jsonb;
BEGIN
  v_auth := public.pb_validate_session(p_session_token, ARRAY['STUDENT', 'ADMIN']);
  IF coalesce((v_auth->>'ok')::boolean, false) = false THEN
    RETURN v_auth;
  END IF;
  v_uid := coalesce(v_auth->'data'->>'userId', '');
  v_role := upper(coalesce(v_auth->'data'->>'role', 'STUDENT'));

  SELECT * INTO v_att
  FROM public.exam_attempts
  WHERE attempt_id = v_aid
  LIMIT 1;

  IF v_att.attempt_id IS NULL THEN
    RETURN public.pb_err('ERR_NOT_FOUND', 'Attempt not found.');
  END IF;

  IF v_role <> 'ADMIN' AND v_att.student_user_id <> v_uid THEN
    RETURN public.pb_err('ERR_FORBIDDEN_RESOURCE', 'Access denied.');
  END IF;

  v_pub := (v_role = 'ADMIN') OR public.pb_is_attempt_published_for_rls(v_att.exam_set_id, v_att.grading_status, v_att.publication_status);

  SELECT coalesce(jsonb_agg(
    CASE
      WHEN v_pub THEN to_jsonb(ar)
      ELSE to_jsonb(ar) || jsonb_build_object(
        'grading_source', 'UNGRADED',
        'awarded_points_bp', 0,
        'correctness_state', CASE WHEN coalesce(ar.is_answered, false) THEN 'RECORDED' ELSE 'UNANSWERED' END,
        'instructor_feedback', '',
        'graded_by_user_id', '',
        'graded_at_utc', NULL
      )
    END
  ), '[]'::jsonb)
  INTO v_rows
  FROM public.attempt_responses ar
  WHERE ar.attempt_id = v_att.attempt_id;

  RETURN public.pb_ok(jsonb_build_object('responses', v_rows, 'scoresPublished', v_pub));
END;
$$;

CREATE OR REPLACE FUNCTION public.pb_student_recompute_own_integrity_profile(
  p_session_token text,
  p_trigger_attempt_id text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_auth jsonb;
  v_uid text;
  v_role text;
  v_trig text := trim(coalesce(p_trigger_attempt_id, ''));
  v_att public.exam_attempts%ROWTYPE;
  v_sip public.student_integrity_profiles%ROWTYPE;
  v_non_over integer := 0;
  v_over integer := 0;
  v_base integer := 0;
  v_max_lock integer := 2;
  v_strikes integer := 0;
  v_should_lock boolean := false;
  v_next_status text := 'CLEAR';
  v_now timestamptz := now();
BEGIN
  v_auth := public.pb_validate_session(p_session_token, ARRAY['STUDENT', 'ADMIN']);
  IF coalesce((v_auth->>'ok')::boolean, false) = false THEN
    RETURN v_auth;
  END IF;
  v_uid := coalesce(v_auth->'data'->>'userId', '');
  v_role := upper(coalesce(v_auth->'data'->>'role', 'STUDENT'));

  PERFORM set_config('app.pb_trusted_rpc', '1', true);

  IF v_trig <> '' THEN
    SELECT * INTO v_att FROM public.exam_attempts WHERE attempt_id = v_trig AND student_user_id = v_uid LIMIT 1;
    IF v_att.attempt_id IS NOT NULL AND coalesce(v_att.max_invalidations_lock_snapshot, 0) > 0 THEN
      v_max_lock := GREATEST(1, v_att.max_invalidations_lock_snapshot);
    END IF;
  END IF;

  SELECT
    count(*) FILTER (WHERE NOT coalesce(a.invalidation_overturned, false))::integer,
    count(*) FILTER (WHERE coalesce(a.invalidation_overturned, false))::integer
  INTO v_non_over, v_over
  FROM public.exam_attempts a
  WHERE a.student_user_id = v_uid
    AND (
      a.attempt_status = 'INVALIDATED_COPY_POLICY'
      OR (a.attempt_status = 'INVALIDATED' AND a.invalidation_reason_code = 'COPY_POLICY_LIMIT_EXCEEDED')
    );

  SELECT * INTO v_sip
  FROM public.student_integrity_profiles
  WHERE student_user_id = v_uid
  LIMIT 1;

  v_base := GREATEST(0, coalesce(v_sip.effective_strike_baseline, 0));
  v_strikes := GREATEST(0, v_non_over - v_base);
  v_should_lock := (v_strikes > v_max_lock) OR (v_sip.integrity_status = 'INTEGRITY_LOCKED');
  v_next_status := CASE
    WHEN v_should_lock THEN 'INTEGRITY_LOCKED'
    WHEN v_base > 0 THEN 'UNLOCKED_ON_PROBATION'
    WHEN v_non_over > 0 THEN 'WARNED'
    ELSE 'CLEAR'
  END;

  IF v_sip.profile_id IS NOT NULL THEN
    UPDATE public.student_integrity_profiles SET
      integrity_status = v_next_status,
      distinct_copy_invalidations_total = GREATEST(coalesce(distinct_copy_invalidations_total, 0), v_non_over),
      overturned_invalidations_total = v_over,
      effective_active_strikes = GREATEST(coalesce(effective_active_strikes, 0), v_strikes),
      locked_at_utc = CASE WHEN v_should_lock THEN coalesce(locked_at_utc, v_now) ELSE locked_at_utc END,
      lock_trigger_attempt_id = CASE WHEN v_should_lock AND coalesce(lock_trigger_attempt_id, '') = '' THEN v_trig ELSE lock_trigger_attempt_id END,
      lock_reason_code = CASE WHEN v_should_lock THEN coalesce(nullif(lock_reason_code, ''), 'REPEATED_EXAM_COPY_INVALIDATIONS') ELSE lock_reason_code END,
      updated_at_utc = v_now,
      version = coalesce(version, 1) + 1
    WHERE profile_id = v_sip.profile_id
    RETURNING * INTO v_sip;
  ELSE
    INSERT INTO public.student_integrity_profiles (
      profile_id, student_user_id, integrity_status,
      distinct_copy_invalidations_total, overturned_invalidations_total,
      effective_strike_baseline, effective_active_strikes,
      locked_at_utc, lock_trigger_attempt_id, lock_reason_code,
      updated_at_utc, version
    ) VALUES (
      public.pb_gen_id('sip_'), v_uid, v_next_status,
      v_non_over, v_over,
      0, v_strikes,
      CASE WHEN v_should_lock THEN v_now ELSE NULL END,
      CASE WHEN v_should_lock THEN v_trig ELSE '' END,
      CASE WHEN v_should_lock THEN 'REPEATED_EXAM_COPY_INVALIDATIONS' ELSE '' END,
      v_now, 1
    )
    RETURNING * INTO v_sip;
  END IF;

  IF v_should_lock AND v_role <> 'ADMIN' THEN
    UPDATE public.users
    SET status = 'INTEGRITY_LOCKED', updated_at_utc = v_now, version = coalesce(version, 1) + 1
    WHERE user_id = v_uid AND status = 'ACTIVE';

    UPDATE public.sessions
    SET status = 'REVOKED', revoked_at_utc = v_now, revoke_reason = 'INTEGRITY_LOCKED'
    WHERE user_id = v_uid AND status = 'ACTIVE';
  END IF;

  RETURN public.pb_ok(jsonb_build_object(
    'profile', to_jsonb(v_sip),
    'accountLocked', v_should_lock,
    'lockEval', jsonb_build_object(
      'distinctNonOverturnedCopyInvalidations', v_non_over,
      'effectiveStrikeBaseline', v_base,
      'effectiveActiveStrikes', v_strikes,
      'maxIntegrityInvalidationsBeforeLock', v_max_lock,
      'shouldLockAccount', v_should_lock,
      'nextIntegrityProfileStatus', v_next_status
    )
  ));
END;
$$;

-- ============================================================================
-- 3. Harden Existing RPCs (Critical #2, Critical #3, Medium #23)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.pb_exam_load_questions_secure(
  p_session_token text,
  p_question_version_ids text[] DEFAULT NULL::text[],
  p_attempt_id text DEFAULT NULL::text,
  p_include_private boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_auth jsonb;
  v_uid text;
  v_role text;
  v_allow_private boolean := false;
  v_att public.exam_attempts%ROWTYPE;
  v_ex public.exam_sets%ROWTYPE;
  v_allowed_qv_ids text[] := ARRAY[]::text[];
  v_target_qv_ids text[] := ARRAY[]::text[];
  v_qv_json jsonb;
  v_qo_json jsonb;
  v_qb_json jsonb;
  v_st_json jsonb;
BEGIN
  v_auth := public.pb_validate_session(p_session_token, ARRAY['STUDENT', 'ADMIN']);
  IF coalesce((v_auth->>'ok')::boolean, false) = false THEN
    RETURN v_auth;
  END IF;
  v_uid := coalesce(v_auth->'data'->>'userId', '');
  v_role := upper(coalesce(v_auth->'data'->>'role', 'STUDENT'));

  IF v_role = 'ADMIN' THEN
    v_allow_private := coalesce(p_include_private, true);
    IF p_question_version_ids IS NOT NULL THEN
      v_target_qv_ids := p_question_version_ids;
    ELSE
      SELECT coalesce(array_agg(DISTINCT qv_id), ARRAY[]::text[]) INTO v_target_qv_ids
      FROM (
        SELECT qb.active_version_id AS qv_id FROM public.question_bank qb WHERE qb.active_version_id IS NOT NULL
        UNION
        SELECT ei.question_version_id AS qv_id FROM public.exam_items ei WHERE ei.question_version_id IS NOT NULL
        UNION
        SELECT ai.question_version_id AS qv_id FROM public.attempt_items ai WHERE ai.question_version_id IS NOT NULL
      ) sub;
    END IF;
  ELSE
    -- Strictly authorize private keys/explanations against release policy or enabled Practice feedback
    IF coalesce(p_include_private, false) AND coalesce(trim(p_attempt_id), '') <> '' THEN
      SELECT * INTO v_att FROM public.exam_attempts WHERE attempt_id = trim(p_attempt_id) LIMIT 1;
      IF v_att.attempt_id IS NOT NULL AND v_att.student_user_id = v_uid THEN
        SELECT * INTO v_ex FROM public.exam_sets WHERE exam_set_id = v_att.exam_set_id LIMIT 1;
        IF v_att.attempt_status = 'IN_PROGRESS'
           AND v_ex.exam_set_id IS NOT NULL
           AND upper(coalesce(v_ex.exam_mode, '')) = 'PRACTICE'
           AND coalesce(v_ex.allow_per_question_practice_feedback, false) = true THEN
          v_allow_private := true;
        ELSIF v_att.attempt_status IN ('SUBMITTED', 'EXPIRED_SUBMITTED') THEN
          v_allow_private := public.pb_are_attempt_explanations_released(v_att.attempt_id, v_uid);
        END IF;
      END IF;
    END IF;

    -- Strictly scope allowed question_version_ids for students (never trust arbitrary p_question_version_ids!)
    IF v_allow_private AND v_att.attempt_id IS NOT NULL THEN
      SELECT coalesce(array_agg(DISTINCT ai.question_version_id), ARRAY[]::text[])
      INTO v_allowed_qv_ids
      FROM public.attempt_items ai
      WHERE ai.attempt_id = v_att.attempt_id
        AND ai.question_version_id IS NOT NULL;
    ELSE
      SELECT coalesce(array_agg(DISTINCT qv_id), ARRAY[]::text[])
      INTO v_allowed_qv_ids
      FROM (
        SELECT ei.question_version_id AS qv_id
        FROM public.exam_items ei
        JOIN public.exam_sets es ON es.exam_set_id = ei.exam_set_id
          AND es.active_exam_version_id = ei.exam_version_id
        WHERE es.status IN ('PUBLISHED', 'CLOSED')
          AND public.pb_student_can_access_exam(v_uid, es.exam_set_id)
        UNION
        SELECT ai.question_version_id AS qv_id
        FROM public.attempt_items ai
        JOIN public.exam_attempts ea ON ea.attempt_id = ai.attempt_id
        WHERE ea.student_user_id = v_uid
      ) sub
      WHERE qv_id IS NOT NULL;
    END IF;

    IF p_question_version_ids IS NOT NULL THEN
      SELECT coalesce(array_agg(DISTINCT req_id), ARRAY[]::text[])
      INTO v_target_qv_ids
      FROM unnest(p_question_version_ids) req_id
      WHERE req_id = ANY(v_allowed_qv_ids);
    ELSE
      v_target_qv_ids := v_allowed_qv_ids;
    END IF;
  END IF;

  SELECT coalesce(jsonb_agg(
    CASE WHEN v_allow_private THEN to_jsonb(qv)
    ELSE (to_jsonb(qv) - 'grading_spec_private_json' - 'explanation_richtext_json' - 'reference_text' - 'admin_notes_private')
         || jsonb_build_object(
              'grading_spec_private_json', '{}'::jsonb,
              'explanation_richtext_json', '{}'::jsonb,
              'reference_text', '',
              'admin_notes_private', ''
            )
    END
  ), '[]'::jsonb)
  INTO v_qv_json
  FROM public.question_versions qv
  WHERE qv.question_version_id = ANY(v_target_qv_ids);

  SELECT coalesce(jsonb_agg(
    CASE WHEN v_allow_private THEN to_jsonb(qo)
    ELSE (to_jsonb(qo) - 'is_correct_private') || jsonb_build_object('is_correct_private', false)
    END
  ), '[]'::jsonb)
  INTO v_qo_json
  FROM public.question_options qo
  WHERE qo.question_version_id = ANY(v_target_qv_ids);

  IF p_question_version_ids IS NULL AND v_role = 'ADMIN' THEN
    SELECT coalesce(jsonb_agg(to_jsonb(qb)), '[]'::jsonb) INTO v_qb_json FROM public.question_bank qb;
  ELSE
    SELECT coalesce(jsonb_agg(to_jsonb(qb)), '[]'::jsonb)
    INTO v_qb_json
    FROM public.question_bank qb
    WHERE qb.question_id IN (
      SELECT DISTINCT qv2.question_id FROM public.question_versions qv2 WHERE qv2.question_version_id = ANY(v_target_qv_ids)
    );
  END IF;

  SELECT coalesce(jsonb_agg(to_jsonb(st)), '[]'::jsonb)
  INTO v_st_json
  FROM public.shared_stimuli st
  WHERE st.stimulus_id IN (
    SELECT DISTINCT qv3.stimulus_id FROM public.question_versions qv3 WHERE qv3.question_version_id = ANY(v_target_qv_ids) AND coalesce(qv3.stimulus_id, '') <> ''
  );

  RETURN public.pb_ok(jsonb_build_object(
    'qbRows', v_qb_json,
    'qvRows', v_qv_json,
    'qoRows', v_qo_json,
    'stRows', v_st_json
  ));
END;
$$;

CREATE OR REPLACE FUNCTION public.pb_student_finalize_and_grade_attempt(
  p_session_token text,
  p_attempt_id text,
  p_trigger_type text DEFAULT 'INITIAL_AUTO_GRADE'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_auth jsonb;
  v_uid text;
  v_role text;
  v_att public.exam_attempts%ROWTYPE;
  v_ex public.exam_sets%ROWTYPE;
  v_updated_att public.exam_attempts%ROWTYPE;
  v_return_att jsonb;
  v_is_admin_regrade boolean;
  v_rec record;
  v_spec jsonb;
  v_qtype text;
  v_gmode text;
  v_raw_pts_bp integer;
  v_is_free boolean;
  v_item_max_bp integer;
  v_item_neg_bp integer;
  v_rp jsonb;
  v_is_answered boolean;
  v_corr_state text;
  v_awarded_bp integer;
  v_g_source text;
  v_needs_manual boolean;
  v_auto_bp integer := 0;
  v_manual_bp integer := 0;
  v_max_bp integer := 0;
  v_ans_cnt integer := 0;
  v_flag_cnt integer := 0;
  v_pending_manual boolean := false;
  v_tot_bp integer := 0;
  v_pct_bp integer := 0;
  v_passed boolean := false;
  v_grad_status text;
  v_pub_status text;
  v_exp_status text;
  v_next_rev_no integer;
  v_rev_id text;
  v_sel_id text;
  v_hit boolean;
  v_dec_map jsonb;
  v_truth_map jsonb;
  v_opt record;
  v_stmt_tot integer;
  v_stmt_ans integer;
  v_stmt_match integer;
  v_stmt_guess text;
  v_stmt_expected boolean;
  v_cmc_rule text;
  v_cmc_min_pass integer;
  v_cmc_min_partial integer;
  v_sel_arr jsonb;
  v_uniq_ids text[];
  v_corr_ids text[];
  v_c_ok integer;
  v_c_bad integer;
  v_uid_item text;
  v_raw_num text;
  v_num_val numeric;
  v_num_ok boolean;
  v_targ numeric;
  v_tol_type text;
  v_tol_val numeric;
  v_delta numeric;
  v_rmin numeric;
  v_rmax numeric;
  v_round_dec integer;
  v_sa_txt text;
  v_sa_norm text;
  v_acc_elem text;
  v_case_sens boolean;
  v_collapse_ws boolean;
  v_trim_punct boolean;
  v_wr_txt text;
  v_best_att public.exam_attempts%ROWTYPE;
  v_ex_score public.assessment_scores%ROWTYPE;
  v_score_pts numeric;
  v_max_pts numeric;
  v_now timestamptz := now();
  v_opt_id_for_key text;
BEGIN
  v_auth := public.pb_validate_session(p_session_token, ARRAY['STUDENT', 'ADMIN']);
  IF coalesce((v_auth->>'ok')::boolean, false) = false THEN
    RETURN v_auth;
  END IF;
  v_uid := coalesce(v_auth->'data'->>'userId', '');
  v_role := upper(coalesce(v_auth->'data'->>'role', 'STUDENT'));

  PERFORM set_config('app.pb_trusted_rpc', '1', true);

  SELECT * INTO v_att
  FROM public.exam_attempts
  WHERE attempt_id = trim(coalesce(p_attempt_id, ''))
  LIMIT 1;
  IF v_att.attempt_id IS NULL THEN
    RETURN public.pb_err('ERR_NOT_FOUND', 'Attempt not found.');
  END IF;

  IF v_role <> 'ADMIN' AND v_att.student_user_id <> v_uid THEN
    RETURN public.pb_err('ERR_FORBIDDEN_RESOURCE', 'Access denied.');
  END IF;

  IF v_att.attempt_status NOT IN ('IN_PROGRESS', 'SUBMITTED', 'EXPIRED_SUBMITTED') THEN
    RETURN public.pb_err('ERR_CONFLICT_VERSION', 'Attempt cannot be graded in its current status.');
  END IF;

  SELECT * INTO v_ex
  FROM public.exam_sets
  WHERE exam_set_id = v_att.exam_set_id
  LIMIT 1;
  IF v_ex.exam_set_id IS NULL THEN
    RETURN public.pb_err('ERR_NOT_FOUND', 'Exam set not found.');
  END IF;

  IF v_att.attempt_status = 'IN_PROGRESS' THEN
    UPDATE public.exam_attempts
    SET attempt_status = 'SUBMITTED',
        submitted_at_utc = coalesce(submitted_at_utc, v_now),
        time_used_seconds = CASE
          WHEN coalesce(time_used_seconds, 0) > 0 THEN time_used_seconds
          ELSE GREATEST(0, round(extract(epoch FROM (v_now - coalesce(started_at_utc, v_now))))::integer)
        END,
        active_lease_token = '',
        updated_at_utc = v_now
    WHERE attempt_id = v_att.attempt_id
    RETURNING * INTO v_att;
  END IF;

  v_is_admin_regrade := (v_role = 'ADMIN' AND upper(coalesce(p_trigger_type, '')) = 'ADMIN_REGRADE');

  FOR v_rec IN
    SELECT
      ai.attempt_item_id,
      ai.question_version_id,
      ai.points_bp AS item_points_bp,
      ai.negative_points_bp AS item_neg_points_bp,
      ai.is_flagged,
      qv.question_type,
      qv.default_points_bp,
      qv.negative_points_bp AS qv_neg_points_bp,
      qv.grading_mode,
      qv.grading_spec_private_json,
      ar.response_id,
      ar.response_payload_json,
      ar.is_answered AS existing_is_answered,
      ar.grading_source AS existing_grading_source,
      ar.awarded_points_bp AS existing_awarded_bp
    FROM public.attempt_items ai
    LEFT JOIN public.question_versions qv ON qv.question_version_id = ai.question_version_id
    LEFT JOIN public.attempt_responses ar ON ar.attempt_item_id = ai.attempt_item_id AND ar.attempt_id = v_att.attempt_id
    WHERE ai.attempt_id = v_att.attempt_id
    ORDER BY ai.display_number ASC, ai.attempt_item_id ASC
  LOOP
    IF coalesce(v_rec.is_flagged, false) THEN
      v_flag_cnt := v_flag_cnt + 1;
    END IF;

    v_spec := CASE
      WHEN v_rec.grading_spec_private_json IS NOT NULL AND jsonb_typeof(v_rec.grading_spec_private_json) = 'object'
        THEN v_rec.grading_spec_private_json
      ELSE '{}'::jsonb
    END;
    v_qtype := upper(coalesce(v_rec.question_type, 'SINGLE_CHOICE'));
    v_gmode := upper(coalesce(v_rec.grading_mode, 'AUTO'));
    v_raw_pts_bp := coalesce(v_rec.item_points_bp, v_rec.default_points_bp, 100);
    v_is_free := (v_raw_pts_bp = 0 OR coalesce((v_spec->>'isFreeQuestion')::boolean, false));
    v_item_max_bp := CASE WHEN v_is_free THEN 0 ELSE GREATEST(0, v_raw_pts_bp) END;
    v_item_neg_bp := CASE WHEN v_is_free THEN 0 ELSE GREATEST(0, coalesce(v_rec.item_neg_points_bp, v_rec.qv_neg_points_bp, 0)) END;

    v_max_bp := v_max_bp + v_item_max_bp;

    v_rp := CASE
      WHEN v_rec.response_payload_json IS NOT NULL AND jsonb_typeof(v_rec.response_payload_json) = 'object'
        THEN v_rec.response_payload_json
      ELSE '{}'::jsonb
    END;

    IF v_rec.response_id IS NOT NULL
       AND upper(coalesce(v_rec.existing_grading_source, '')) = 'MANUAL_INSTRUCTOR'
       AND NOT v_is_admin_regrade THEN
      IF coalesce(v_rec.existing_is_answered, false) THEN
        v_ans_cnt := v_ans_cnt + 1;
      END IF;
      v_manual_bp := v_manual_bp + coalesce(v_rec.existing_awarded_bp, 0);
      CONTINUE;
    END IF;

    v_is_answered := false;
    v_corr_state := 'UNANSWERED';
    v_awarded_bp := 0;
    v_g_source := 'AUTO_ENGINE';
    v_needs_manual := false;

    IF v_is_free THEN
      v_is_answered := coalesce(v_rec.existing_is_answered, false)
        OR (trim(coalesce(v_rp->>'selectedOptionId', '')) <> '')
        OR (trim(coalesce(v_rp->>'numericText', '')) <> '')
        OR (trim(coalesce(v_rp->>'textResponse', '')) <> '')
        OR (jsonb_typeof(v_rp->'selectedOptionIds') = 'array' AND jsonb_array_length(v_rp->'selectedOptionIds') > 0)
        OR (jsonb_typeof(v_rp->'statementDecisions') = 'object' AND v_rp->'statementDecisions' <> '{}'::jsonb);
      v_corr_state := CASE WHEN v_is_answered THEN 'CORRECT' ELSE 'UNANSWERED' END;
      v_awarded_bp := 0;

    ELSIF v_qtype IN ('SINGLE_CHOICE', 'TRUE_FALSE') THEN
      v_sel_id := trim(coalesce(v_rp->>'selectedOptionId', ''));
      IF v_sel_id = '' AND trim(coalesce(v_rp->>'selectedOptionKey', '')) <> '' THEN
        SELECT qo.option_id INTO v_opt_id_for_key
        FROM public.question_options qo
        WHERE qo.question_version_id = v_rec.question_version_id
          AND upper(trim(coalesce(qo.option_key, ''))) = upper(trim(v_rp->>'selectedOptionKey'))
        LIMIT 1;
        IF v_opt_id_for_key IS NOT NULL THEN
          v_sel_id := v_opt_id_for_key;
        END IF;
      END IF;
      IF v_sel_id <> '' THEN
        v_is_answered := true;
        SELECT EXISTS (
          SELECT 1
          FROM public.question_options qo
          WHERE qo.question_version_id = v_rec.question_version_id
            AND qo.option_id = v_sel_id
            AND coalesce(qo.is_correct_private, false) = true
        ) INTO v_hit;
        IF NOT v_hit AND jsonb_typeof(v_spec->'correctOptionIds') = 'array' THEN
          v_hit := EXISTS (
            SELECT 1 FROM jsonb_array_elements_text(v_spec->'correctOptionIds') c(val)
            WHERE trim(c.val) = v_sel_id
          );
        END IF;
        IF v_hit THEN
          v_corr_state := 'CORRECT';
          v_awarded_bp := v_item_max_bp;
        ELSE
          v_corr_state := 'INCORRECT';
          v_awarded_bp := CASE WHEN v_item_neg_bp > 0 THEN -v_item_neg_bp ELSE 0 END;
        END IF;
      END IF;

    ELSIF v_qtype = 'COMPLEX_MULTIPLE_CHOICE' THEN
      v_dec_map := CASE WHEN jsonb_typeof(v_rp->'statementDecisions') = 'object' THEN v_rp->'statementDecisions' ELSE '{}'::jsonb END;
      v_truth_map := CASE WHEN jsonb_typeof(v_spec->'statementTruthMap') = 'object' THEN v_spec->'statementTruthMap' ELSE '{}'::jsonb END;
      v_stmt_tot := 0;
      v_stmt_ans := 0;
      v_stmt_match := 0;
      FOR v_opt IN
        SELECT qo.option_id, qo.option_key, coalesce(qo.is_correct_private, false) AS is_corr
        FROM public.question_options qo
        WHERE qo.question_version_id = v_rec.question_version_id
        ORDER BY qo.sort_order ASC, qo.option_key ASC
      LOOP
        v_stmt_tot := v_stmt_tot + 1;
        IF v_truth_map ? v_opt.option_id THEN
          v_stmt_expected := coalesce((v_truth_map->>v_opt.option_id)::boolean, false);
        ELSE
          v_stmt_expected := v_opt.is_corr;
        END IF;
        v_stmt_guess := upper(trim(coalesce(
          v_dec_map->>v_opt.option_id,
          v_dec_map->>v_opt.option_key,
          v_dec_map->>lower(coalesce(v_opt.option_key, '')),
          ''
        )));
        IF v_stmt_guess IN ('YES', 'TRUE', '1') THEN
          v_stmt_ans := v_stmt_ans + 1;
          IF v_stmt_expected THEN v_stmt_match := v_stmt_match + 1; END IF;
        ELSIF v_stmt_guess IN ('NO', 'FALSE', '2') THEN
          v_stmt_ans := v_stmt_ans + 1;
          IF NOT v_stmt_expected THEN v_stmt_match := v_stmt_match + 1; END IF;
        END IF;
      END LOOP;

      IF v_stmt_tot = 0 AND v_truth_map <> '{}'::jsonb THEN
        FOR v_uid_item IN SELECT jsonb_object_keys(v_truth_map)
        LOOP
          v_stmt_tot := v_stmt_tot + 1;
          v_stmt_expected := coalesce((v_truth_map->>v_uid_item)::boolean, false);
          v_stmt_guess := upper(trim(coalesce(v_dec_map->>v_uid_item, '')));
          IF v_stmt_guess IN ('YES', 'TRUE', '1') THEN
            v_stmt_ans := v_stmt_ans + 1;
            IF v_stmt_expected THEN v_stmt_match := v_stmt_match + 1; END IF;
          ELSIF v_stmt_guess IN ('NO', 'FALSE', '2') THEN
            v_stmt_ans := v_stmt_ans + 1;
            IF NOT v_stmt_expected THEN v_stmt_match := v_stmt_match + 1; END IF;
          END IF;
        END LOOP;
      END IF;

      IF v_stmt_ans > 0 THEN
        v_is_answered := true;
        v_cmc_rule := upper(trim(coalesce(v_spec->>'scoringRule', 'TCAS_COMPLEX_3_TIER')));
        IF v_cmc_rule = 'MIN_CORRECT_THRESHOLD' AND v_stmt_tot > 0 THEN
          v_cmc_min_pass := NULL;
          IF (v_spec->>'minCorrectToPass') ~ '^\d+$' THEN
            v_cmc_min_pass := GREATEST(1, LEAST(v_stmt_tot, (v_spec->>'minCorrectToPass')::integer));
          ELSE
            v_cmc_min_pass := v_stmt_tot;
          END IF;

          v_cmc_min_partial := NULL;
          IF (v_spec->>'minCorrectForPartial') ~ '^\d+$' THEN
            v_cmc_min_partial := (v_spec->>'minCorrectForPartial')::integer;
            IF v_cmc_min_partial < 1 OR v_cmc_min_partial >= v_cmc_min_pass THEN
              v_cmc_min_partial := NULL;
            END IF;
          END IF;

          IF v_stmt_match >= v_cmc_min_pass THEN
            v_corr_state := 'CORRECT';
            v_awarded_bp := v_item_max_bp;
          ELSIF v_cmc_min_partial IS NOT NULL AND v_stmt_match >= v_cmc_min_partial THEN
            v_corr_state := 'PARTIAL';
            v_awarded_bp := round(v_item_max_bp / 2.0)::integer;
          ELSE
            v_corr_state := 'INCORRECT';
            v_awarded_bp := CASE WHEN v_item_neg_bp > 0 THEN -v_item_neg_bp ELSE 0 END;
          END IF;
        ELSE
          IF v_stmt_tot > 0 AND v_stmt_match = v_stmt_tot THEN
            v_corr_state := 'CORRECT';
            v_awarded_bp := v_item_max_bp;
          ELSIF v_stmt_tot >= 3 AND v_stmt_match = (v_stmt_tot - 1) THEN
            v_corr_state := 'PARTIAL';
            v_awarded_bp := round(v_item_max_bp / 2.0)::integer;
          ELSE
            v_corr_state := 'INCORRECT';
            v_awarded_bp := CASE WHEN v_item_neg_bp > 0 THEN -v_item_neg_bp ELSE 0 END;
          END IF;
        END IF;
      END IF;

    ELSIF v_qtype = 'MULTIPLE_SELECT' THEN
      v_sel_arr := CASE WHEN jsonb_typeof(v_rp->'selectedOptionIds') = 'array' THEN v_rp->'selectedOptionIds' ELSE '[]'::jsonb END;
      SELECT coalesce(array_agg(DISTINCT trim(val)), ARRAY[]::text[])
      INTO v_uniq_ids
      FROM jsonb_array_elements_text(v_sel_arr) t(val)
      WHERE trim(val) <> '';

      IF coalesce(array_length(v_uniq_ids, 1), 0) > 0 THEN
        v_is_answered := true;
        SELECT coalesce(array_agg(DISTINCT qo.option_id), ARRAY[]::text[])
        INTO v_corr_ids
        FROM public.question_options qo
        WHERE qo.question_version_id = v_rec.question_version_id
          AND coalesce(qo.is_correct_private, false) = true;

        IF coalesce(array_length(v_corr_ids, 1), 0) = 0 AND jsonb_typeof(v_spec->'correctOptionIds') = 'array' THEN
          SELECT coalesce(array_agg(DISTINCT trim(val)), ARRAY[]::text[])
          INTO v_corr_ids
          FROM jsonb_array_elements_text(v_spec->'correctOptionIds') t(val)
          WHERE trim(val) <> '';
        END IF;

        v_c_ok := 0;
        v_c_bad := 0;
        FOREACH v_uid_item IN ARRAY v_uniq_ids
        LOOP
          IF v_uid_item = ANY(v_corr_ids) THEN
            v_c_ok := v_c_ok + 1;
          ELSE
            v_c_bad := v_c_bad + 1;
          END IF;
        END LOOP;

        IF v_c_bad = 0 AND coalesce(array_length(v_corr_ids, 1), 0) > 0 AND v_c_ok = array_length(v_corr_ids, 1) THEN
          v_corr_state := 'CORRECT';
          v_awarded_bp := v_item_max_bp;
        ELSIF upper(coalesce(v_spec->>'scoringRule', '')) = 'PARTIAL_WITHOUT_OVERSELECT'
              AND v_c_bad = 0 AND v_c_ok > 0 AND coalesce(array_length(v_corr_ids, 1), 0) > 0 THEN
          v_corr_state := 'PARTIAL';
          v_awarded_bp := LEAST(v_item_max_bp, round((v_item_max_bp::numeric * v_c_ok::numeric) / array_length(v_corr_ids, 1)::numeric)::integer);
        ELSE
          v_corr_state := 'INCORRECT';
          v_awarded_bp := CASE WHEN v_item_neg_bp > 0 THEN -v_item_neg_bp ELSE 0 END;
        END IF;
      END IF;

    ELSIF v_qtype = 'NUMERIC_RESPONSE' THEN
      v_raw_num := trim(coalesce(v_rp->>'numericText', ''));
      IF v_raw_num <> '' THEN
        v_is_answered := true;
        v_num_ok := false;
        BEGIN
          v_num_val := v_raw_num::numeric;
          IF nullif(trim(coalesce(v_spec->>'roundingDecimals', '')), '') IS NOT NULL THEN
            v_round_dec := GREATEST(0, LEAST(10, (v_spec->>'roundingDecimals')::integer));
            v_num_val := round(v_num_val, v_round_dec);
          END IF;
          IF upper(coalesce(v_spec->>'matchMode', '')) = 'ACCEPTABLE_RANGE' THEN
            v_rmin := (v_spec->>'rangeMin')::numeric;
            v_rmax := (v_spec->>'rangeMax')::numeric;
            v_num_ok := (v_num_val >= (v_rmin - 0.000000001) AND v_num_val <= (v_rmax + 0.000000001));
          ELSE
            v_targ := (v_spec->>'targetValue')::numeric;
            v_tol_type := upper(coalesce(v_spec->>'toleranceType', 'NONE'));
            v_tol_val := coalesce((v_spec->>'toleranceValue')::numeric, 0);
            v_delta := CASE
              WHEN v_tol_type = 'ABSOLUTE' THEN abs(v_tol_val)
              WHEN v_tol_type = 'RELATIVE_PERCENT' THEN abs(v_targ) * (abs(v_tol_val) / 100.0)
              ELSE 0
            END;
            v_num_ok := (abs(v_num_val - v_targ) <= (v_delta + 0.000000001));
          END IF;
        EXCEPTION WHEN OTHERS THEN
          v_num_ok := false;
        END;
        IF v_num_ok THEN
          v_corr_state := 'CORRECT';
          v_awarded_bp := v_item_max_bp;
        ELSE
          v_corr_state := 'INCORRECT';
          v_awarded_bp := CASE WHEN v_item_neg_bp > 0 THEN -v_item_neg_bp ELSE 0 END;
        END IF;
      END IF;

    ELSIF v_qtype = 'SHORT_ANSWER' THEN
      v_sa_txt := trim(coalesce(v_rp->>'textResponse', ''));
      IF v_sa_txt <> '' THEN
        v_is_answered := true;
        IF v_gmode IN ('AUTO', 'AUTO_WITH_MANUAL_REVIEW') THEN
          v_case_sens := coalesce((v_spec->>'caseSensitive')::boolean, false);
          v_collapse_ws := coalesce((v_spec->>'collapseWhitespace')::boolean, true);
          v_trim_punct := coalesce((v_spec->>'trimPunctuation')::boolean, true);
          v_sa_norm := public.pb_normalize_short_answer(v_sa_txt, v_case_sens, v_collapse_ws, v_trim_punct);
          v_hit := false;
          IF jsonb_typeof(v_spec->'acceptedAnswers') = 'array' THEN
            FOR v_acc_elem IN SELECT jsonb_array_elements_text(v_spec->'acceptedAnswers')
            LOOP
              IF public.pb_normalize_short_answer(v_acc_elem, v_case_sens, v_collapse_ws, v_trim_punct) = v_sa_norm THEN
                v_hit := true;
                EXIT;
              END IF;
            END LOOP;
          END IF;
          IF v_hit THEN
            v_corr_state := 'CORRECT';
            v_awarded_bp := v_item_max_bp;
          ELSIF v_gmode = 'AUTO' THEN
            v_corr_state := 'INCORRECT';
            v_awarded_bp := 0;
          ELSE
            v_g_source := 'UNGRADED';
            v_corr_state := 'MANUAL_REVIEW_PENDING';
            v_needs_manual := true;
          END IF;
        ELSE
          v_g_source := 'UNGRADED';
          v_corr_state := 'MANUAL_REVIEW_PENDING';
          v_needs_manual := true;
        END IF;
      ELSE
        v_g_source := CASE WHEN v_gmode = 'MANUAL' THEN 'UNGRADED' ELSE 'AUTO_ENGINE' END;
      END IF;

    ELSE
      v_wr_txt := trim(coalesce(v_rp->>'textResponse', ''));
      v_g_source := 'UNGRADED';
      IF v_wr_txt <> '' THEN
        v_is_answered := true;
        v_corr_state := 'MANUAL_REVIEW_PENDING';
        v_needs_manual := true;
      END IF;
    END IF;

    IF v_is_answered THEN
      v_ans_cnt := v_ans_cnt + 1;
    END IF;
    IF v_needs_manual THEN
      v_pending_manual := true;
    ELSE
      v_auto_bp := v_auto_bp + v_awarded_bp;
    END IF;

    IF v_rec.response_id IS NOT NULL THEN
      UPDATE public.attempt_responses SET
        grading_source = CASE WHEN v_is_admin_regrade AND NOT v_needs_manual THEN 'REGRADE_ENGINE' ELSE v_g_source END,
        awarded_points_bp = v_awarded_bp,
        max_points_bp = v_item_max_bp,
        correctness_state = v_corr_state,
        graded_by_user_id = CASE WHEN v_is_admin_regrade THEN v_uid ELSE 'SYSTEM' END,
        graded_at_utc = v_now,
        updated_at_utc = v_now
      WHERE response_id = v_rec.response_id
        AND attempt_id = v_att.attempt_id;
    ELSE
      INSERT INTO public.attempt_responses (
        response_id, attempt_id, attempt_item_id, question_version_id, student_user_id,
        response_payload_json, is_answered, grading_source, awarded_points_bp, max_points_bp,
        correctness_state, graded_by_user_id, graded_at_utc, created_at_utc, updated_at_utc, version
      ) VALUES (
        public.pb_gen_id('atr_'), v_att.attempt_id, v_rec.attempt_item_id, v_rec.question_version_id, v_att.student_user_id,
        '{}'::jsonb, false, 'AUTO_ENGINE', 0, v_item_max_bp,
        'UNANSWERED', CASE WHEN v_is_admin_regrade THEN v_uid ELSE 'SYSTEM' END, v_now, v_now, v_now, 1
      )
      ON CONFLICT DO NOTHING;
    END IF;
  END LOOP;

  v_tot_bp := GREATEST(0, v_auto_bp + v_manual_bp);
  v_pct_bp := CASE WHEN v_max_bp > 0 THEN round((v_tot_bp::numeric / v_max_bp::numeric) * 10000)::integer ELSE 0 END;
  v_passed := ((v_pct_bp::numeric / 100.0) >= coalesce(v_ex.pass_threshold_pct, 60));

  v_grad_status := CASE
    WHEN v_pending_manual THEN 'AUTO_GRADED_PENDING_MANUAL'
    WHEN v_is_admin_regrade THEN 'REGRADED'
    ELSE 'GRADED'
  END;

  v_pub_status := coalesce(v_att.publication_status, 'UNPUBLISHED');
  v_exp_status := coalesce(v_att.explanation_status, 'WITHHELD');

  IF v_grad_status IN ('GRADED', 'REGRADED') AND v_pub_status = 'UNPUBLISHED' THEN
    IF v_ex.score_release_policy = 'IMMEDIATE_AUTO' THEN
      v_pub_status := 'PUBLISHED';
    ELSIF v_ex.score_release_policy = 'SCHEDULED' THEN
      v_pub_status := CASE WHEN v_ex.score_release_at_utc IS NOT NULL AND v_ex.score_release_at_utc <= v_now THEN 'PUBLISHED' ELSE 'SCHEDULED' END;
    ELSIF v_ex.score_release_policy = 'AFTER_CLOSE' THEN
      v_pub_status := CASE WHEN v_ex.close_at_utc IS NOT NULL AND v_ex.close_at_utc <= v_now THEN 'PUBLISHED' ELSE 'UNPUBLISHED' END;
    END IF;
  END IF;
  IF v_pub_status = 'PUBLISHED' AND v_ex.explanation_release_policy = 'WITH_SCORE' THEN
    v_exp_status := 'RELEASED';
  END IF;

  SELECT coalesce(max(revision_no), 0) + 1 INTO v_next_rev_no
  FROM public.result_revisions
  WHERE attempt_id = v_att.attempt_id;
  v_rev_id := public.pb_gen_id('rrv_');

  INSERT INTO public.result_revisions (
    result_revision_id, attempt_id, exam_set_id, exam_version_id, student_user_id,
    revision_no, revision_type, auto_score_bp, manual_score_bp, total_score_bp,
    max_score_bp, percentage_bp, passed_flag, grading_status, publication_status,
    explanation_status, reason, actor_user_id, created_at_utc
  ) VALUES (
    v_rev_id, v_att.attempt_id, v_att.exam_set_id, v_att.exam_version_id, v_att.student_user_id,
    v_next_rev_no, CASE WHEN v_is_admin_regrade THEN 'ADMIN_REGRADE' ELSE 'INITIAL_AUTO_GRADE' END,
    v_auto_bp, v_manual_bp, v_tot_bp, v_max_bp, v_pct_bp, v_passed,
    v_grad_status, v_pub_status, v_exp_status,
    CASE WHEN v_is_admin_regrade THEN 'Authoritative server regrade against answer keys' ELSE 'Authoritative server auto-grading on submission' END,
    CASE WHEN v_is_admin_regrade THEN v_uid ELSE 'SYSTEM' END,
    v_now
  );

  UPDATE public.exam_attempts SET
    grading_status = v_grad_status,
    publication_status = v_pub_status,
    explanation_status = v_exp_status,
    answered_count = v_ans_cnt,
    flagged_count = v_flag_cnt,
    auto_score_bp = v_auto_bp,
    manual_score_bp = v_manual_bp,
    total_score_bp = v_tot_bp,
    max_score_bp = v_max_bp,
    percentage_bp = v_pct_bp,
    passed_flag = v_passed,
    current_result_revision_id = v_rev_id,
    updated_at_utc = v_now
  WHERE attempt_id = v_att.attempt_id
  RETURNING * INTO v_updated_att;

  IF v_pub_status = 'PUBLISHED' AND v_grad_status IN ('GRADED', 'REGRADED') AND nullif(trim(coalesce(v_ex.assessment_id, '')), '') IS NOT NULL THEN
    IF v_ex.aggregation_rule = 'LATEST_PUBLISHED' THEN
      SELECT * INTO v_best_att
      FROM public.exam_attempts
      WHERE exam_set_id = v_ex.exam_set_id
        AND student_user_id = v_att.student_user_id
        AND attempt_status IN ('SUBMITTED', 'EXPIRED_SUBMITTED')
        AND grading_status IN ('GRADED', 'REGRADED')
        AND publication_status = 'PUBLISHED'
      ORDER BY attempt_number DESC
      LIMIT 1;
    ELSIF v_ex.aggregation_rule = 'FIRST_PUBLISHED' THEN
      SELECT * INTO v_best_att
      FROM public.exam_attempts
      WHERE exam_set_id = v_ex.exam_set_id
        AND student_user_id = v_att.student_user_id
        AND attempt_status IN ('SUBMITTED', 'EXPIRED_SUBMITTED')
        AND grading_status IN ('GRADED', 'REGRADED')
        AND publication_status = 'PUBLISHED'
      ORDER BY attempt_number ASC
      LIMIT 1;
    ELSE
      SELECT * INTO v_best_att
      FROM public.exam_attempts
      WHERE exam_set_id = v_ex.exam_set_id
        AND student_user_id = v_att.student_user_id
        AND attempt_status IN ('SUBMITTED', 'EXPIRED_SUBMITTED')
        AND grading_status IN ('GRADED', 'REGRADED')
        AND publication_status = 'PUBLISHED'
      ORDER BY total_score_bp DESC, attempt_number ASC
      LIMIT 1;
    END IF;

    IF v_best_att.attempt_id IS NOT NULL THEN
      v_score_pts := round(coalesce(v_best_att.total_score_bp, 0)::numeric / 100.0, 2);
      v_max_pts := GREATEST(1, round(coalesce(v_best_att.max_score_bp, 100)::numeric / 100.0, 2));
      SELECT * INTO v_ex_score
      FROM public.assessment_scores
      WHERE assessment_id = v_ex.assessment_id
        AND student_user_id = v_att.student_user_id
      LIMIT 1;

      IF v_ex_score.score_id IS NOT NULL THEN
        UPDATE public.assessment_scores SET
          course_id = coalesce(v_ex.course_id, course_id),
          score_points = v_score_pts,
          max_points = v_max_pts,
          status = 'PUBLISHED',
          feedback_text = 'Auto-synced from Native Exam (' || v_ex.exam_code || ', Attempt #' || coalesce(v_best_att.attempt_number, 1) || ')',
          updated_by_user_id = CASE WHEN v_is_admin_regrade THEN v_uid ELSE 'SYSTEM' END,
          published_at_utc = v_now,
          updated_at_utc = v_now,
          version = coalesce(version, 1) + 1
        WHERE score_id = v_ex_score.score_id;
      ELSE
        INSERT INTO public.assessment_scores (
          score_id, assessment_id, course_id, student_user_id, score_points, max_points,
          status, feedback_text, updated_by_user_id, published_at_utc, created_at_utc, updated_at_utc, version
        ) VALUES (
          public.pb_gen_id('scr_'), v_ex.assessment_id, coalesce(v_ex.course_id, ''),
          v_att.student_user_id, v_score_pts, v_max_pts, 'PUBLISHED',
          'Auto-synced from Native Exam (' || v_ex.exam_code || ', Attempt #' || coalesce(v_best_att.attempt_number, 1) || ')',
          CASE WHEN v_is_admin_regrade THEN v_uid ELSE 'SYSTEM' END,
          v_now, v_now, v_now, 1
        );
      END IF;
    END IF;
  END IF;

  -- Critical #2 fix: Redact numeric score fields when returning to a student before scores are published
  IF v_role <> 'ADMIN' AND NOT public.pb_is_attempt_published_for_rls(v_updated_att.exam_set_id, v_updated_att.grading_status, v_updated_att.publication_status) THEN
    v_return_att := to_jsonb(v_updated_att) || jsonb_build_object(
      'auto_score_bp', 0,
      'manual_score_bp', 0,
      'total_score_bp', 0,
      'percentage_bp', 0,
      'passed_flag', false,
      'current_result_revision_id', ''
    );
  ELSE
    v_return_att := to_jsonb(v_updated_att);
  END IF;

  RETURN public.pb_ok(jsonb_build_object('attempt', v_return_att));
END;
$$;

-- Medium #23: Require password verification or authorized session in pb_get_integrity_lock_status
DROP FUNCTION IF EXISTS public.pb_get_integrity_lock_status(text);
CREATE OR REPLACE FUNCTION public.pb_get_integrity_lock_status(
  p_username text,
  p_password text DEFAULT NULL,
  p_session_token text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_uname text := lower(trim(coalesce(p_username, '')));
  v_user public.users%ROWTYPE;
  v_sip public.student_integrity_profiles%ROWTYPE;
  v_auth jsonb;
  v_authorized boolean := false;
BEGIN
  IF v_uname = '' THEN
    RETURN public.pb_ok(jsonb_build_object('isLocked', false));
  END IF;

  SELECT * INTO v_user FROM public.users WHERE username_lower = v_uname LIMIT 1;
  IF v_user.user_id IS NULL THEN
    RETURN public.pb_ok(jsonb_build_object('isLocked', false));
  END IF;

  IF coalesce(trim(p_session_token), '') <> '' THEN
    v_auth := public.pb_validate_session(p_session_token, ARRAY['ADMIN', 'STUDENT']);
    IF coalesce((v_auth->>'ok')::boolean, false) THEN
      IF upper(coalesce(v_auth->'data'->>'role', '')) = 'ADMIN'
         OR coalesce(v_auth->'data'->>'userId', '') = v_user.user_id THEN
        v_authorized := true;
      END IF;
    END IF;
  END IF;

  IF NOT v_authorized AND coalesce(p_password, '') <> '' THEN
    v_authorized := public.pb_verify_password(p_password, v_user.password_hash);
  END IF;

  IF NOT v_authorized THEN
    RETURN public.pb_ok(jsonb_build_object('isLocked', false));
  END IF;

  SELECT * INTO v_sip FROM public.student_integrity_profiles WHERE student_user_id = v_user.user_id LIMIT 1;
  IF v_user.status = 'INTEGRITY_LOCKED' OR (v_sip.profile_id IS NOT NULL AND v_sip.integrity_status = 'INTEGRITY_LOCKED') THEN
    RETURN public.pb_ok(jsonb_build_object(
      'isLocked', true,
      'status', 'INTEGRITY_LOCKED',
      'reasonCode', coalesce(nullif(v_sip.lock_reason_code, ''), 'REPEATED_COPY_POLICY_VIOLATION'),
      'message', 'Account is temporarily locked due to repeated exam copy-policy violations. Contact an administrator.'
    ));
  END IF;

  RETURN public.pb_ok(jsonb_build_object('isLocked', false));
END;
$$;

-- ============================================================================
-- 4. Anti-Tamper BEFORE Triggers (Critical #4, #5, High #6, #14, #16, Med #19, #26)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.pb_guard_exam_attempts_student()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_role text;
  v_uid text;
  v_ex public.exam_sets%ROWTYPE;
  v_ver public.exam_versions%ROWTYPE;
  v_asg public.exam_assignments%ROWTYPE;
  v_now timestamptz := now();
  v_eff_open timestamptz;
  v_eff_close timestamptz;
  v_eff_dur integer;
  v_eff_max integer;
  v_used_cnt integer;
  v_has_in_prog boolean;
  v_eff_dead timestamptz;
  v_grace_dead timestamptz;
  v_ac_mode text;
  v_copy_enabled boolean;
  v_max_copy_warn integer;
BEGIN
  IF current_setting('app.pb_trusted_rpc', true) = '1' THEN
    RETURN NEW;
  END IF;
  v_role := public.pb_rls_role();
  IF v_role IS NULL OR v_role = 'ADMIN' THEN
    RETURN NEW;
  END IF;
  v_uid := public.pb_rls_user_id();

  IF TG_OP = 'INSERT' THEN
    IF NEW.student_user_id <> v_uid THEN
      RAISE EXCEPTION 'Forbidden: student_user_id mismatch.';
    END IF;

    SELECT * INTO v_ex FROM public.exam_sets WHERE exam_set_id = NEW.exam_set_id LIMIT 1;
    IF v_ex.exam_set_id IS NULL OR upper(coalesce(v_ex.status, '')) <> 'PUBLISHED' THEN
      RAISE EXCEPTION 'Examination is not open for new attempts.';
    END IF;

    IF NOT public.pb_student_can_access_exam(v_uid, v_ex.exam_set_id) THEN
      RAISE EXCEPTION 'Access denied: examination not assigned to this student.';
    END IF;

    IF coalesce(NEW.exam_version_id, '') <> coalesce(v_ex.active_exam_version_id, '') THEN
      RAISE EXCEPTION 'Invalid exam version for new attempt.';
    END IF;

    SELECT * INTO v_ver FROM public.exam_versions WHERE exam_version_id = v_ex.active_exam_version_id LIMIT 1;

    SELECT * INTO v_asg
    FROM public.exam_assignments
    WHERE exam_set_id = v_ex.exam_set_id
      AND upper(coalesce(target_type, '')) = 'STUDENT'
      AND student_user_id = v_uid
      AND upper(coalesce(assignment_status, '')) = 'ASSIGNED'
    ORDER BY updated_at_utc DESC NULLS LAST
    LIMIT 1;

    v_eff_open := coalesce(v_asg.open_at_override_utc, v_ex.open_at_utc);
    v_eff_close := coalesce(v_asg.override_deadline_utc, v_ex.close_at_utc);
    IF v_eff_open IS NOT NULL AND v_eff_open > v_now THEN
      RAISE EXCEPTION 'Examination has not opened yet.';
    END IF;
    IF v_eff_close IS NOT NULL AND v_eff_close <= v_now THEN
      RAISE EXCEPTION 'Examination window has closed.';
    END IF;

    SELECT EXISTS (
      SELECT 1 FROM public.exam_attempts
      WHERE exam_set_id = v_ex.exam_set_id
        AND student_user_id = v_uid
        AND attempt_status = 'IN_PROGRESS'
    ) INTO v_has_in_prog;
    IF v_has_in_prog THEN
      RAISE EXCEPTION 'An active in-progress attempt already exists for this examination.';
    END IF;

    v_eff_max := CASE
      WHEN coalesce(v_ex.max_attempts, 0) = 0 THEN 0
      ELSE coalesce(v_ex.max_attempts, 0) + coalesce(v_asg.extra_attempts_granted, 0)
    END;
    IF v_eff_max > 0 THEN
      SELECT count(*)::integer INTO v_used_cnt
      FROM public.exam_attempts
      WHERE exam_set_id = v_ex.exam_set_id
        AND student_user_id = v_uid
        AND attempt_status <> 'INVALIDATED'
        AND NOT coalesce(invalidation_overturned, false);
      IF v_used_cnt >= v_eff_max THEN
        RAISE EXCEPTION 'Maximum allowed examination attempts reached.';
      END IF;
    END IF;

    -- Server-authoritative initial snapshot fields
    v_eff_dur := CASE
      WHEN coalesce(v_ex.duration_minutes, 0) > 0 THEN v_ex.duration_minutes + coalesce(v_asg.extra_time_minutes, 0)
      ELSE 0
    END;
    v_eff_dead := CASE WHEN v_eff_dur > 0 THEN v_now + make_interval(mins => v_eff_dur) ELSE NULL END;
    IF v_eff_dead IS NOT NULL AND v_eff_close IS NOT NULL AND v_eff_close < v_eff_dead THEN
      v_eff_dead := v_eff_close;
    END IF;
    v_grace_dead := CASE
      WHEN v_eff_dead IS NOT NULL THEN v_eff_dead + make_interval(secs => GREATEST(0, coalesce(v_ex.grace_seconds, 15)))
      ELSE NULL
    END;

    v_ac_mode := upper(trim(coalesce(v_asg.copy_policy_accommodation_mode, '')));
    v_copy_enabled := coalesce(v_ex.copy_policy_enabled, false)
      AND upper(coalesce(v_ex.exam_mode, '')) <> 'PRACTICE'
      AND v_ac_mode <> 'COPY_POLICY_EXEMPT';
    v_max_copy_warn := CASE
      WHEN v_ac_mode = 'CUSTOM_THRESHOLD' AND coalesce(v_asg.custom_max_copy_warnings, 0) > 0
        THEN v_asg.custom_max_copy_warnings
      ELSE GREATEST(1, coalesce(v_ex.max_copy_warnings, 3))
    END;

    NEW.course_id := coalesce(v_ex.course_id, '');
    NEW.attempt_status := 'IN_PROGRESS';
    NEW.grading_status := 'NOT_GRADED';
    NEW.publication_status := 'UNPUBLISHED';
    NEW.explanation_status := 'WITHHELD';
    NEW.started_at_utc := v_now;
    NEW.effective_deadline_utc := v_eff_dead;
    NEW.grace_deadline_utc := v_grace_dead;
    NEW.submitted_at_utc := NULL;
    NEW.time_used_seconds := 0;
    NEW.auto_score_bp := 0;
    NEW.manual_score_bp := 0;
    NEW.total_score_bp := 0;
    NEW.max_score_bp := coalesce(v_ver.max_points_bp, 0);
    NEW.percentage_bp := 0;
    NEW.passed_flag := false;
    NEW.current_result_revision_id := '';
    NEW.copy_policy_enabled_snapshot := v_copy_enabled;
    NEW.copy_policy_version_snapshot := coalesce(v_ex.copy_policy_version, '1.0');
    NEW.max_copy_warnings_snapshot := v_max_copy_warn;
    NEW.copy_suspension_seconds_snapshot := GREATEST(1, coalesce(v_ex.copy_suspension_seconds, 5));
    NEW.max_invalidations_lock_snapshot := GREATEST(1, coalesce(v_ex.max_integrity_invalidations_before_lock, 2));
    NEW.copy_warning_count := 0;
    NEW.off_screen_warning_count := 0;
    NEW.suspension_until_utc := NULL;
    NEW.invalidation_reason_code := '';
    NEW.invalidated_at_utc := NULL;
    NEW.invalidation_overturned := false;
    NEW.invalidation_overturned_at_utc := NULL;
    NEW.invalidation_overturned_by_user_id := '';
    NEW.invalidation_review_reason := '';
    RETURN NEW;
  END IF;

  -- UPDATE path for STUDENT
  IF OLD.attempt_status <> 'IN_PROGRESS' THEN
    RAISE EXCEPTION 'Forbidden: finalized examination attempts cannot be modified by students.';
  END IF;

  IF NEW.attempt_status NOT IN ('IN_PROGRESS', 'SUBMITTED', 'EXPIRED_SUBMITTED', 'INVALIDATED_COPY_POLICY') THEN
    RAISE EXCEPTION 'Forbidden attempt status transition.';
  END IF;

  IF NEW.student_user_id IS DISTINCT FROM OLD.student_user_id
     OR NEW.exam_set_id IS DISTINCT FROM OLD.exam_set_id
     OR NEW.exam_version_id IS DISTINCT FROM OLD.exam_version_id
     OR NEW.course_id IS DISTINCT FROM OLD.course_id
     OR NEW.attempt_number IS DISTINCT FROM OLD.attempt_number
     OR NEW.started_at_utc IS DISTINCT FROM OLD.started_at_utc
     OR NEW.effective_deadline_utc IS DISTINCT FROM OLD.effective_deadline_utc
     OR NEW.grace_deadline_utc IS DISTINCT FROM OLD.grace_deadline_utc
     OR NEW.grading_status IS DISTINCT FROM OLD.grading_status
     OR NEW.publication_status IS DISTINCT FROM OLD.publication_status
     OR NEW.explanation_status IS DISTINCT FROM OLD.explanation_status
     OR NEW.auto_score_bp IS DISTINCT FROM OLD.auto_score_bp
     OR NEW.manual_score_bp IS DISTINCT FROM OLD.manual_score_bp
     OR NEW.total_score_bp IS DISTINCT FROM OLD.total_score_bp
     OR NEW.max_score_bp IS DISTINCT FROM OLD.max_score_bp
     OR NEW.percentage_bp IS DISTINCT FROM OLD.percentage_bp
     OR NEW.passed_flag IS DISTINCT FROM OLD.passed_flag
     OR NEW.current_result_revision_id IS DISTINCT FROM OLD.current_result_revision_id
     OR NEW.copy_policy_enabled_snapshot IS DISTINCT FROM OLD.copy_policy_enabled_snapshot
     OR NEW.copy_policy_version_snapshot IS DISTINCT FROM OLD.copy_policy_version_snapshot
     OR NEW.max_copy_warnings_snapshot IS DISTINCT FROM OLD.max_copy_warnings_snapshot
     OR NEW.copy_suspension_seconds_snapshot IS DISTINCT FROM OLD.copy_suspension_seconds_snapshot
     OR NEW.max_invalidations_lock_snapshot IS DISTINCT FROM OLD.max_invalidations_lock_snapshot
     OR NEW.invalidation_overturned IS DISTINCT FROM OLD.invalidation_overturned
     OR NEW.invalidation_overturned_at_utc IS DISTINCT FROM OLD.invalidation_overturned_at_utc
     OR NEW.invalidation_overturned_by_user_id IS DISTINCT FROM OLD.invalidation_overturned_by_user_id
     OR NEW.invalidation_review_reason IS DISTINCT FROM OLD.invalidation_review_reason THEN
    RAISE EXCEPTION 'Forbidden: immutable examination attempt fields cannot be altered by students.';
  END IF;

  IF coalesce(NEW.copy_warning_count, 0) < coalesce(OLD.copy_warning_count, 0)
     OR coalesce(NEW.off_screen_warning_count, 0) < coalesce(OLD.off_screen_warning_count, 0) THEN
    RAISE EXCEPTION 'Forbidden: integrity warning counters cannot be reduced.';
  END IF;

  IF NEW.attempt_status <> 'INVALIDATED_COPY_POLICY'
     AND OLD.suspension_until_utc IS NOT NULL
     AND (NEW.suspension_until_utc IS NULL OR NEW.suspension_until_utc < OLD.suspension_until_utc) THEN
    RAISE EXCEPTION 'Forbidden: active suspension window cannot be shortened.';
  END IF;

  IF NEW.attempt_status IN ('SUBMITTED', 'EXPIRED_SUBMITTED') THEN
    NEW.submitted_at_utc := coalesce(OLD.submitted_at_utc, v_now);
    NEW.time_used_seconds := GREATEST(0, round(extract(epoch FROM (v_now - coalesce(OLD.started_at_utc, v_now))))::integer);
    NEW.active_lease_token := '';
  ELSIF NEW.attempt_status = 'INVALIDATED_COPY_POLICY' THEN
    NEW.invalidated_at_utc := v_now;
    NEW.invalidation_reason_code := 'COPY_POLICY_LIMIT_EXCEEDED';
    NEW.active_lease_token := '';
  ELSE
    NEW.submitted_at_utc := OLD.submitted_at_utc;
    NEW.time_used_seconds := OLD.time_used_seconds;
    NEW.invalidation_reason_code := OLD.invalidation_reason_code;
    NEW.invalidated_at_utc := OLD.invalidated_at_utc;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_pb_guard_exam_attempts_student ON public.exam_attempts;
CREATE TRIGGER trg_pb_guard_exam_attempts_student
  BEFORE INSERT OR UPDATE ON public.exam_attempts
  FOR EACH ROW
  EXECUTE FUNCTION public.pb_guard_exam_attempts_student();

CREATE OR REPLACE FUNCTION public.pb_guard_attempt_items_student()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_role text;
  v_att public.exam_attempts%ROWTYPE;
  v_src public.exam_items%ROWTYPE;
BEGIN
  IF current_setting('app.pb_trusted_rpc', true) = '1' THEN
    RETURN NEW;
  END IF;
  v_role := public.pb_rls_role();
  IF v_role IS NULL OR v_role = 'ADMIN' THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_att FROM public.exam_attempts WHERE attempt_id = NEW.attempt_id LIMIT 1;
  IF v_att.attempt_id IS NULL OR v_att.attempt_status <> 'IN_PROGRESS' THEN
    RAISE EXCEPTION 'Forbidden: attempt items can only be modified while attempt is IN_PROGRESS.';
  END IF;

  IF TG_OP = 'INSERT' THEN
    SELECT * INTO v_src
    FROM public.exam_items
    WHERE exam_version_id = v_att.exam_version_id
      AND question_version_id = NEW.question_version_id
    LIMIT 1;
    IF v_src.exam_item_id IS NULL THEN
      RAISE EXCEPTION 'Forbidden: question_version_id does not belong to this exam version.';
    END IF;
    NEW.exam_set_id := v_att.exam_set_id;
    NEW.exam_version_id := v_att.exam_version_id;
    NEW.exam_section_id := v_src.exam_section_id;
    NEW.question_id := v_src.question_id;
    NEW.points_bp := v_src.points_bp;
    NEW.negative_points_bp := coalesce(v_src.negative_points_bp, 0);
    RETURN NEW;
  END IF;

  -- UPDATE: students may ONLY toggle is_flagged and flag_updated_at_utc
  IF NEW.attempt_item_id IS DISTINCT FROM OLD.attempt_item_id
     OR NEW.attempt_id IS DISTINCT FROM OLD.attempt_id
     OR NEW.exam_set_id IS DISTINCT FROM OLD.exam_set_id
     OR NEW.exam_version_id IS DISTINCT FROM OLD.exam_version_id
     OR NEW.exam_section_id IS DISTINCT FROM OLD.exam_section_id
     OR NEW.display_number IS DISTINCT FROM OLD.display_number
     OR NEW.question_id IS DISTINCT FROM OLD.question_id
     OR NEW.question_version_id IS DISTINCT FROM OLD.question_version_id
     OR NEW.stimulus_id IS DISTINCT FROM OLD.stimulus_id
     OR NEW.option_order_json IS DISTINCT FROM OLD.option_order_json
     OR NEW.points_bp IS DISTINCT FROM OLD.points_bp
     OR NEW.negative_points_bp IS DISTINCT FROM OLD.negative_points_bp THEN
    RAISE EXCEPTION 'Forbidden: only flag status may be updated on attempt items.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_pb_guard_attempt_items_student ON public.attempt_items;
CREATE TRIGGER trg_pb_guard_attempt_items_student
  BEFORE INSERT OR UPDATE ON public.attempt_items
  FOR EACH ROW
  EXECUTE FUNCTION public.pb_guard_attempt_items_student();

CREATE OR REPLACE FUNCTION public.pb_guard_attempt_responses_student()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_role text;
  v_att public.exam_attempts%ROWTYPE;
BEGIN
  IF current_setting('app.pb_trusted_rpc', true) = '1' THEN
    RETURN NEW;
  END IF;
  v_role := public.pb_rls_role();
  IF v_role IS NULL OR v_role = 'ADMIN' THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_att FROM public.exam_attempts WHERE attempt_id = NEW.attempt_id LIMIT 1;
  IF v_att.attempt_id IS NULL OR v_att.attempt_status <> 'IN_PROGRESS' THEN
    RAISE EXCEPTION 'Forbidden: responses can only be saved while attempt is IN_PROGRESS.';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF upper(coalesce(OLD.grading_source, 'UNGRADED')) <> 'UNGRADED' THEN
      RAISE EXCEPTION 'Forbidden: graded responses cannot be modified by students.';
    END IF;
    IF NEW.attempt_id IS DISTINCT FROM OLD.attempt_id
       OR NEW.attempt_item_id IS DISTINCT FROM OLD.attempt_item_id
       OR NEW.question_version_id IS DISTINCT FROM OLD.question_version_id
       OR NEW.student_user_id IS DISTINCT FROM OLD.student_user_id
       OR NEW.max_points_bp IS DISTINCT FROM OLD.max_points_bp THEN
      RAISE EXCEPTION 'Forbidden: immutable response fields cannot be altered.';
    END IF;
  END IF;

  NEW.grading_source := 'UNGRADED';
  NEW.awarded_points_bp := 0;
  NEW.correctness_state := 'UNGRADED';
  NEW.instructor_feedback := '';
  NEW.graded_by_user_id := '';
  NEW.graded_at_utc := NULL;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_pb_guard_attempt_responses_student ON public.attempt_responses;
CREATE TRIGGER trg_pb_guard_attempt_responses_student
  BEFORE INSERT OR UPDATE ON public.attempt_responses
  FOR EACH ROW
  EXECUTE FUNCTION public.pb_guard_attempt_responses_student();

-- Critical #5 & Medium #19/#26: Authoritative Payment & Invoice Guards
CREATE OR REPLACE FUNCTION public.pb_guard_payments_student()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_role text;
  v_uid text;
  v_inv_ids text[];
  v_inv_cnt integer := 0;
  v_sum_satang bigint := 0;
  v_old_st text;
  v_new_st text;
BEGIN
  IF current_setting('app.pb_trusted_rpc', true) = '1' THEN
    RETURN NEW;
  END IF;
  v_role := public.pb_rls_role();
  IF v_role IS NULL OR v_role = 'ADMIN' THEN
    RETURN NEW;
  END IF;
  v_uid := public.pb_rls_user_id();

  IF TG_OP = 'INSERT' THEN
    IF NEW.user_id <> v_uid THEN
      RAISE EXCEPTION 'Forbidden: payment user_id mismatch.';
    END IF;
    IF jsonb_typeof(coalesce(NEW.invoice_ids_json, '[]'::jsonb)) <> 'array' THEN
      RAISE EXCEPTION 'invoice_ids_json must be a non-empty array.';
    END IF;

    SELECT coalesce(array_agg(DISTINCT trim(val)), ARRAY[]::text[])
    INTO v_inv_ids
    FROM jsonb_array_elements_text(NEW.invoice_ids_json) t(val)
    WHERE trim(val) <> '';

    IF coalesce(array_length(v_inv_ids, 1), 0) = 0 THEN
      RAISE EXCEPTION 'At least one unpaid invoice must be selected.';
    END IF;

    SELECT count(*)::integer, coalesce(sum(amount_satang), 0)::bigint
    INTO v_inv_cnt, v_sum_satang
    FROM public.invoices
    WHERE invoice_id = ANY(v_inv_ids)
      AND user_id = v_uid
      AND upper(coalesce(status, '')) IN ('UNPAID', 'REJECTED');

    IF v_inv_cnt <> array_length(v_inv_ids, 1) OR v_sum_satang <= 0 THEN
      RAISE EXCEPTION 'Selected invoices are invalid or not eligible for payment.';
    END IF;

    -- Authoritatively set billing total & server-controlled fields
    NEW.invoice_ids_json := to_jsonb(v_inv_ids);
    NEW.total_amount_satang := v_sum_satang;
    NEW.status := 'PENDING_TRANSFER';
    NEW.paid_amount_thb := 0;
    NEW.overpaid_amount_thb := 0;
    NEW.verified_slips_json := '[]'::jsonb;
    NEW.rdcw_last_status := NULL;
    NEW.rdcw_last_reason := NULL;
    NEW.reviewed_by_user_id := '';
    NEW.reviewed_at_utc := NULL;
    NEW.rejection_reason := '';
    NEW.submitted_at_utc := NULL;
    NEW.receipt_file_id := '';
    RETURN NEW;
  END IF;

  -- UPDATE path for STUDENT
  v_old_st := upper(coalesce(OLD.status, ''));
  v_new_st := upper(coalesce(NEW.status, ''));

  IF v_old_st IN ('APPROVED', 'PAID', 'CANCELLED', 'EXPIRED', 'REJECTED') THEN
    RAISE EXCEPTION 'Forbidden: finalized payment (%) cannot be modified.', v_old_st;
  END IF;

  IF NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.invoice_ids_json IS DISTINCT FROM OLD.invoice_ids_json
     OR NEW.total_amount_satang IS DISTINCT FROM OLD.total_amount_satang
     OR NEW.method IS DISTINCT FROM OLD.method
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.expires_at_utc IS DISTINCT FROM OLD.expires_at_utc
     OR NEW.verified_slips_json IS DISTINCT FROM OLD.verified_slips_json
     OR NEW.paid_amount_thb IS DISTINCT FROM OLD.paid_amount_thb
     OR NEW.overpaid_amount_thb IS DISTINCT FROM OLD.overpaid_amount_thb
     OR NEW.rdcw_last_status IS DISTINCT FROM OLD.rdcw_last_status
     OR NEW.rdcw_last_reason IS DISTINCT FROM OLD.rdcw_last_reason
     OR NEW.reviewed_by_user_id IS DISTINCT FROM OLD.reviewed_by_user_id
     OR NEW.reviewed_at_utc IS DISTINCT FROM OLD.reviewed_at_utc
     OR NEW.rejection_reason IS DISTINCT FROM OLD.rejection_reason THEN
    RAISE EXCEPTION 'Forbidden: immutable payment billing fields cannot be modified by students.';
  END IF;

  IF v_old_st = 'PENDING_TRANSFER' AND v_new_st NOT IN ('PENDING_TRANSFER', 'RECEIPT_UPLOADED', 'CANCELLED') THEN
    RAISE EXCEPTION 'Invalid payment status transition from % to %.', v_old_st, v_new_st;
  ELSIF v_old_st = 'RECEIPT_UPLOADED' THEN
    IF v_new_st = 'CANCELLED' AND coalesce(OLD.paid_amount_thb, 0) > 0 THEN
      RAISE EXCEPTION 'Cannot cancel a payment with verified partial slips.';
    END IF;
    IF v_new_st NOT IN ('RECEIPT_UPLOADED', 'AWAITING_VERIFICATION', 'CANCELLED') THEN
      RAISE EXCEPTION 'Invalid payment status transition from % to %.', v_old_st, v_new_st;
    END IF;
  ELSIF v_old_st = 'PARTIAL_VERIFIED' AND v_new_st NOT IN ('PARTIAL_VERIFIED', 'RECEIPT_UPLOADED', 'AWAITING_VERIFICATION') THEN
    RAISE EXCEPTION 'Invalid payment status transition from % to %.', v_old_st, v_new_st;
  ELSIF v_old_st = 'AWAITING_VERIFICATION' AND v_new_st <> 'AWAITING_VERIFICATION' THEN
    RAISE EXCEPTION 'Cannot rewind a submitted payment from AWAITING_VERIFICATION.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_pb_guard_payments_student ON public.payments;
CREATE TRIGGER trg_pb_guard_payments_student
  BEFORE INSERT OR UPDATE ON public.payments
  FOR EACH ROW
  EXECUTE FUNCTION public.pb_guard_payments_student();

CREATE OR REPLACE FUNCTION public.pb_guard_invoices_student()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_role text;
  v_uid text;
  v_old_st text;
  v_new_st text;
  v_pay_ok boolean := false;
BEGIN
  IF current_setting('app.pb_trusted_rpc', true) = '1' THEN
    RETURN NEW;
  END IF;
  v_role := public.pb_rls_role();
  IF v_role IS NULL OR v_role = 'ADMIN' THEN
    RETURN NEW;
  END IF;
  v_uid := public.pb_rls_user_id();

  v_old_st := upper(coalesce(OLD.status, ''));
  v_new_st := upper(coalesce(NEW.status, ''));

  IF v_old_st IN ('PAID', 'APPROVED', 'CANCELLED') THEN
    RAISE EXCEPTION 'Forbidden: finalized invoice (%) cannot be modified by students.', v_old_st;
  END IF;

  IF NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.course_id IS DISTINCT FROM OLD.course_id
     OR NEW.installment_label IS DISTINCT FROM OLD.installment_label
     OR NEW.amount_satang IS DISTINCT FROM OLD.amount_satang
     OR NEW.due_date_bkk IS DISTINCT FROM OLD.due_date_bkk
     OR NEW.invoice_no IS DISTINCT FROM OLD.invoice_no
     OR NEW.invoice_year IS DISTINCT FROM OLD.invoice_year
     OR NEW.student_display_name IS DISTINCT FROM OLD.student_display_name
     OR NEW.course_name IS DISTINCT FROM OLD.course_name
     OR NEW.paid_at_utc IS DISTINCT FROM OLD.paid_at_utc
     OR NEW.last_rejection_reason IS DISTINCT FROM OLD.last_rejection_reason THEN
    RAISE EXCEPTION 'Forbidden: immutable invoice billing fields cannot be modified by students.';
  END IF;

  IF v_old_st IN ('UNPAID', 'REJECTED') AND v_new_st NOT IN ('UNPAID', 'RESERVED') THEN
    RAISE EXCEPTION 'Invalid invoice status transition from % to %.', v_old_st, v_new_st;
  ELSIF v_old_st = 'RESERVED' AND v_new_st NOT IN ('RESERVED', 'UNPAID', 'AWAITING_VERIFICATION') THEN
    RAISE EXCEPTION 'Invalid invoice status transition from % to %.', v_old_st, v_new_st;
  ELSIF v_old_st = 'PARTIAL_PAID' AND v_new_st NOT IN ('PARTIAL_PAID', 'AWAITING_VERIFICATION') THEN
    RAISE EXCEPTION 'Invalid invoice status transition from % to %.', v_old_st, v_new_st;
  ELSIF v_old_st = 'AWAITING_VERIFICATION' AND v_new_st <> 'AWAITING_VERIFICATION' THEN
    RAISE EXCEPTION 'Cannot rewind an invoice already awaiting verification.';
  END IF;

  -- Bind slip metadata writes strictly to invoices linked to the student's own active payment
  IF NEW.slip_drive_file_id IS DISTINCT FROM OLD.slip_drive_file_id
     OR NEW.slip_drive_url IS DISTINCT FROM OLD.slip_drive_url
     OR NEW.slip_folder_name IS DISTINCT FROM OLD.slip_folder_name THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.payments p
      WHERE p.payment_id = coalesce(NULLIF(trim(NEW.active_payment_id), ''), trim(coalesce(OLD.active_payment_id, '')))
        AND p.user_id = v_uid
        AND upper(coalesce(p.status, '')) IN ('PENDING_TRANSFER', 'RECEIPT_UPLOADED', 'PARTIAL_VERIFIED', 'AWAITING_VERIFICATION')
        AND p.invoice_ids_json ? OLD.invoice_id
    ) INTO v_pay_ok;
    IF NOT v_pay_ok THEN
      RAISE EXCEPTION 'Forbidden: slip metadata may only be updated on invoices bound to an active payment.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_pb_guard_invoices_student ON public.invoices;
CREATE TRIGGER trg_pb_guard_invoices_student
  BEFORE UPDATE ON public.invoices
  FOR EACH ROW
  EXECUTE FUNCTION public.pb_guard_invoices_student();

-- ============================================================================
-- 5. Tighten Table RLS Policies
-- ============================================================================

-- 5a. exam_attempts (hide unpublished submitted scores from direct student SELECT; restrict UPDATE to IN_PROGRESS)
DROP POLICY IF EXISTS "Allow frontend SELECT" ON public.exam_attempts;
CREATE POLICY "Allow frontend SELECT"
  ON public.exam_attempts FOR SELECT
  TO anon, authenticated
  USING (
    (SELECT public.pb_rls_role()) = 'ADMIN'
    OR (
      (SELECT public.pb_rls_role()) = 'STUDENT'
      AND student_user_id = (SELECT public.pb_rls_user_id())
      AND (
        attempt_status = 'IN_PROGRESS'
        OR public.pb_is_attempt_published_for_rls(exam_set_id, grading_status, publication_status)
      )
    )
  );

DROP POLICY IF EXISTS "Allow frontend UPDATE" ON public.exam_attempts;
CREATE POLICY "Allow frontend UPDATE"
  ON public.exam_attempts FOR UPDATE
  TO anon, authenticated
  USING (
    (SELECT public.pb_rls_role()) = 'ADMIN'
    OR (
      (SELECT public.pb_rls_role()) = 'STUDENT'
      AND student_user_id = (SELECT public.pb_rls_user_id())
      AND attempt_status = 'IN_PROGRESS'
    )
  )
  WITH CHECK (
    (SELECT public.pb_rls_role()) = 'ADMIN'
    OR (
      (SELECT public.pb_rls_role()) = 'STUDENT'
      AND student_user_id = (SELECT public.pb_rls_user_id())
      AND publication_status = 'UNPUBLISHED'
    )
  );

-- 5b. attempt_items (UPDATE only while parent attempt is IN_PROGRESS)
DROP POLICY IF EXISTS "Allow frontend UPDATE" ON public.attempt_items;
CREATE POLICY "Allow frontend UPDATE"
  ON public.attempt_items FOR UPDATE
  TO anon, authenticated
  USING (
    (SELECT public.pb_rls_role()) = 'ADMIN'
    OR (
      (SELECT public.pb_rls_role()) = 'STUDENT'
      AND EXISTS (
        SELECT 1 FROM public.exam_attempts a
        WHERE a.attempt_id = attempt_items.attempt_id
          AND a.student_user_id = (SELECT public.pb_rls_user_id())
          AND a.attempt_status = 'IN_PROGRESS'
      )
    )
  )
  WITH CHECK (
    (SELECT public.pb_rls_role()) = 'ADMIN'
    OR (
      (SELECT public.pb_rls_role()) = 'STUDENT'
      AND EXISTS (
        SELECT 1 FROM public.exam_attempts a
        WHERE a.attempt_id = attempt_items.attempt_id
          AND a.student_user_id = (SELECT public.pb_rls_user_id())
          AND a.attempt_status = 'IN_PROGRESS'
      )
    )
  );

-- 5c. attempt_responses (hide unpublished marks on SELECT; INSERT/UPDATE only while IN_PROGRESS & UNGRADED)
DROP POLICY IF EXISTS "Allow frontend SELECT" ON public.attempt_responses;
CREATE POLICY "Allow frontend SELECT"
  ON public.attempt_responses FOR SELECT
  TO anon, authenticated
  USING (
    (SELECT public.pb_rls_role()) = 'ADMIN'
    OR (
      (SELECT public.pb_rls_role()) = 'STUDENT'
      AND student_user_id = (SELECT public.pb_rls_user_id())
      AND EXISTS (
        SELECT 1 FROM public.exam_attempts a
        WHERE a.attempt_id = attempt_responses.attempt_id
          AND a.student_user_id = (SELECT public.pb_rls_user_id())
          AND (
            a.attempt_status = 'IN_PROGRESS'
            OR public.pb_is_attempt_published_for_rls(a.exam_set_id, a.grading_status, a.publication_status)
          )
      )
    )
  );

DROP POLICY IF EXISTS "Allow frontend INSERT" ON public.attempt_responses;
CREATE POLICY "Allow frontend INSERT"
  ON public.attempt_responses FOR INSERT
  TO anon, authenticated
  WITH CHECK (
    (SELECT public.pb_rls_role()) = 'ADMIN'
    OR (
      (SELECT public.pb_rls_role()) = 'STUDENT'
      AND student_user_id = (SELECT public.pb_rls_user_id())
      AND grading_source = 'UNGRADED'
      AND coalesce(awarded_points_bp, 0) = 0
      AND EXISTS (
        SELECT 1 FROM public.exam_attempts a
        WHERE a.attempt_id = attempt_responses.attempt_id
          AND a.student_user_id = (SELECT public.pb_rls_user_id())
          AND a.attempt_status = 'IN_PROGRESS'
      )
    )
  );

DROP POLICY IF EXISTS "Allow frontend UPDATE" ON public.attempt_responses;
CREATE POLICY "Allow frontend UPDATE"
  ON public.attempt_responses FOR UPDATE
  TO anon, authenticated
  USING (
    (SELECT public.pb_rls_role()) = 'ADMIN'
    OR (
      (SELECT public.pb_rls_role()) = 'STUDENT'
      AND student_user_id = (SELECT public.pb_rls_user_id())
      AND grading_source = 'UNGRADED'
      AND EXISTS (
        SELECT 1 FROM public.exam_attempts a
        WHERE a.attempt_id = attempt_responses.attempt_id
          AND a.student_user_id = (SELECT public.pb_rls_user_id())
          AND a.attempt_status = 'IN_PROGRESS'
      )
    )
  )
  WITH CHECK (
    (SELECT public.pb_rls_role()) = 'ADMIN'
    OR (
      (SELECT public.pb_rls_role()) = 'STUDENT'
      AND student_user_id = (SELECT public.pb_rls_user_id())
      AND grading_source = 'UNGRADED'
      AND coalesce(awarded_points_bp, 0) = 0
      AND EXISTS (
        SELECT 1 FROM public.exam_attempts a
        WHERE a.attempt_id = attempt_responses.attempt_id
          AND a.student_user_id = (SELECT public.pb_rls_user_id())
          AND a.attempt_status = 'IN_PROGRESS'
      )
    )
  );

-- 5d. result_revisions & assessment_scores (published only for students)
DROP POLICY IF EXISTS "Allow frontend SELECT" ON public.result_revisions;
CREATE POLICY "Allow frontend SELECT"
  ON public.result_revisions FOR SELECT
  TO anon, authenticated
  USING (
    (SELECT public.pb_rls_role()) = 'ADMIN'
    OR (
      (SELECT public.pb_rls_role()) = 'STUDENT'
      AND student_user_id = (SELECT public.pb_rls_user_id())
      AND publication_status = 'PUBLISHED'
    )
  );

DROP POLICY IF EXISTS "Allow frontend SELECT" ON public.assessment_scores;
CREATE POLICY "Allow frontend SELECT"
  ON public.assessment_scores FOR SELECT
  TO anon, authenticated
  USING (
    (SELECT public.pb_rls_role()) = 'ADMIN'
    OR (
      (SELECT public.pb_rls_role()) = 'STUDENT'
      AND student_user_id = (SELECT public.pb_rls_user_id())
      AND status = 'PUBLISHED'
    )
  );

-- 5e. exam_sets (ADMIN-only direct SELECT; students use sanitized pb_student_list_accessible_exam_sets RPC)
DROP POLICY IF EXISTS "Allow frontend SELECT" ON public.exam_sets;
CREATE POLICY "Allow frontend SELECT"
  ON public.exam_sets FOR SELECT
  TO anon, authenticated
  USING ((SELECT public.pb_rls_role()) = 'ADMIN');

-- 5f. exam_versions, exam_sections, exam_items (hide DRAFT exams/versions from students)
DROP POLICY IF EXISTS "Allow frontend SELECT" ON public.exam_versions;
CREATE POLICY "Allow frontend SELECT"
  ON public.exam_versions FOR SELECT
  TO anon, authenticated
  USING (
    (SELECT public.pb_rls_role()) = 'ADMIN'
    OR (
      (SELECT public.pb_rls_role()) = 'STUDENT'
      AND public.pb_student_can_access_exam_version((SELECT public.pb_rls_user_id()), exam_set_id, exam_version_id)
    )
  );

DROP POLICY IF EXISTS "Allow frontend SELECT" ON public.exam_sections;
CREATE POLICY "Allow frontend SELECT"
  ON public.exam_sections FOR SELECT
  TO anon, authenticated
  USING (
    (SELECT public.pb_rls_role()) = 'ADMIN'
    OR (
      (SELECT public.pb_rls_role()) = 'STUDENT'
      AND public.pb_student_can_access_exam_version((SELECT public.pb_rls_user_id()), exam_set_id, exam_version_id)
    )
  );

DROP POLICY IF EXISTS "Allow frontend SELECT" ON public.exam_items;
CREATE POLICY "Allow frontend SELECT"
  ON public.exam_items FOR SELECT
  TO anon, authenticated
  USING (
    (SELECT public.pb_rls_role()) = 'ADMIN'
    OR (
      (SELECT public.pb_rls_role()) = 'STUDENT'
      AND public.pb_student_can_access_exam_version((SELECT public.pb_rls_user_id()), exam_set_id, exam_version_id)
    )
  );

-- 5g. files (closed-by-default student SELECT authorization)
DROP POLICY IF EXISTS "Allow frontend SELECT" ON public.files;
CREATE POLICY "Allow frontend SELECT"
  ON public.files FOR SELECT
  TO anon, authenticated
  USING (
    (SELECT public.pb_rls_role()) = 'ADMIN'
    OR (
      status = 'ACTIVE'
      AND public.pb_student_can_access_file(
        (SELECT public.pb_rls_user_id()),
        file_id,
        drive_file_id,
        purpose,
        course_id,
        owner_user_id
      )
    )
  );

-- 5h. student_integrity_profiles (ADMIN-only direct writes) & exam_integrity_reviews (ADMIN-only reads)
DROP POLICY IF EXISTS "Allow frontend INSERT" ON public.student_integrity_profiles;
CREATE POLICY "Allow frontend INSERT"
  ON public.student_integrity_profiles FOR INSERT
  TO anon, authenticated
  WITH CHECK ((SELECT public.pb_rls_role()) = 'ADMIN');

DROP POLICY IF EXISTS "Allow frontend UPDATE" ON public.student_integrity_profiles;
CREATE POLICY "Allow frontend UPDATE"
  ON public.student_integrity_profiles FOR UPDATE
  TO anon, authenticated
  USING ((SELECT public.pb_rls_role()) = 'ADMIN')
  WITH CHECK ((SELECT public.pb_rls_role()) = 'ADMIN');

DROP POLICY IF EXISTS "Allow frontend SELECT" ON public.exam_integrity_reviews;
CREATE POLICY "Allow frontend SELECT"
  ON public.exam_integrity_reviews FOR SELECT
  TO anon, authenticated
  USING ((SELECT public.pb_rls_role()) = 'ADMIN');

-- 5i. payments & invoices UPDATE USING guard (block finalized rows from student UPDATE at RLS layer too)
DROP POLICY IF EXISTS "Allow frontend UPDATE" ON public.payments;
CREATE POLICY "Allow frontend UPDATE"
  ON public.payments FOR UPDATE
  TO anon, authenticated
  USING (
    (SELECT public.pb_rls_role()) = 'ADMIN'
    OR (
      (SELECT public.pb_rls_role()) = 'STUDENT'
      AND user_id = (SELECT public.pb_rls_user_id())
      AND status IN ('PENDING_TRANSFER', 'RECEIPT_UPLOADED', 'PARTIAL_VERIFIED', 'AWAITING_VERIFICATION')
    )
  )
  WITH CHECK (
    (SELECT public.pb_rls_role()) = 'ADMIN'
    OR (
      (SELECT public.pb_rls_role()) = 'STUDENT'
      AND user_id = (SELECT public.pb_rls_user_id())
      AND status IN ('PENDING_TRANSFER', 'RECEIPT_UPLOADED', 'PARTIAL_VERIFIED', 'AWAITING_VERIFICATION', 'CANCELLED')
    )
  );

DROP POLICY IF EXISTS "Allow frontend UPDATE" ON public.invoices;
CREATE POLICY "Allow frontend UPDATE"
  ON public.invoices FOR UPDATE
  TO anon, authenticated
  USING (
    (SELECT public.pb_rls_role()) = 'ADMIN'
    OR (
      (SELECT public.pb_rls_role()) = 'STUDENT'
      AND user_id = (SELECT public.pb_rls_user_id())
      AND status IN ('UNPAID', 'REJECTED', 'RESERVED', 'PARTIAL_PAID', 'AWAITING_VERIFICATION')
    )
  )
  WITH CHECK (
    (SELECT public.pb_rls_role()) = 'ADMIN'
    OR (
      (SELECT public.pb_rls_role()) = 'STUDENT'
      AND user_id = (SELECT public.pb_rls_user_id())
      AND status IN ('UNPAID', 'RESERVED', 'PARTIAL_PAID', 'AWAITING_VERIFICATION')
    )
  );

-- 5j. login_challenges explicit deny-all client policy (Low #32)
ALTER TABLE public.login_challenges ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS pb_login_challenges_deny_client ON public.login_challenges;
CREATE POLICY pb_login_challenges_deny_client
  ON public.login_challenges FOR ALL
  TO anon, authenticated
  USING (false)
  WITH CHECK (false);

DROP POLICY IF EXISTS pb_login_challenges_service_all ON public.login_challenges;
CREATE POLICY pb_login_challenges_service_all
  ON public.login_challenges FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- ============================================================================
-- 6. Storage Lockdown (Medium #20: private-fonts SELECT -> service_role only)
-- ============================================================================
DROP POLICY IF EXISTS pb_private_fonts_select ON storage.objects;
DROP POLICY IF EXISTS pb_private_fonts_admin_select ON storage.objects;
CREATE POLICY pb_private_fonts_admin_select
  ON storage.objects FOR SELECT
  TO service_role
  USING (bucket_id = 'private-fonts');

-- ============================================================================
-- 7. Grants, Trigger Revokes & Default Privileges (Medium #27, Low #31)
-- ============================================================================
REVOKE ALL ON FUNCTION public.pb_student_can_access_exam(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pb_student_can_access_exam(text, text) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.pb_student_can_access_exam_version(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pb_student_can_access_exam_version(text, text, text) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.pb_is_attempt_published_for_rls(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pb_is_attempt_published_for_rls(text, text, text) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.pb_are_attempt_explanations_released(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pb_are_attempt_explanations_released(text, text) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.pb_student_can_access_exam_solution_pdf(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pb_student_can_access_exam_solution_pdf(text, text) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.pb_is_only_solution_pdf_ref(public.exam_sets, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pb_is_only_solution_pdf_ref(public.exam_sets, text, text) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.pb_student_can_access_file(text, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pb_student_can_access_file(text, text, text, text, text, text) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.pb_check_file_download_access(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pb_check_file_download_access(text, text, text) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.pb_student_list_accessible_exam_sets(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pb_student_list_accessible_exam_sets(text, text, text) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.pb_student_list_own_attempts(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pb_student_list_own_attempts(text, text, text) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.pb_student_get_attempt_responses(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pb_student_get_attempt_responses(text, text) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.pb_student_recompute_own_integrity_profile(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pb_student_recompute_own_integrity_profile(text, text) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.pb_exam_load_questions_secure(text, text[], text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pb_exam_load_questions_secure(text, text[], text, boolean) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.pb_student_finalize_and_grade_attempt(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pb_student_finalize_and_grade_attempt(text, text, text) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.pb_get_integrity_lock_status(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pb_get_integrity_lock_status(text, text, text) TO anon, authenticated, service_role;

-- Revoke direct RPC execute from trigger/event-trigger functions (Low #31)
REVOKE ALL ON FUNCTION public.pb_sync_invoice_to_tuition_invoices() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pb_sync_settings_to_billing_settings() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pb_guard_exam_attempts_student() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pb_guard_attempt_items_student() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pb_guard_attempt_responses_student() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pb_guard_payments_student() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pb_guard_invoices_student() FROM PUBLIC, anon, authenticated;

-- Prevent future public tables from getting open anon/authenticated grants by default (Medium #27)
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;

NOTIFY pgrst, 'reload schema';
