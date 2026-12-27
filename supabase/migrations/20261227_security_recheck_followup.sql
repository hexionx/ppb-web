-- Migration: Security Recheck Follow-up (Submit RETURNING RLS, Helper Anti-Probe Guards & Student Billing Settings Scope)
-- Date: 2026-12-27

-- ============================================================================
-- 1. Anti-Probe Caller Guards on RLS Helper Functions
-- ============================================================================
-- Blocks unauthenticated anon or cross-user direct calls to /rest/v1/rpc/pb_student_can_access_*
-- while allowing RLS policy evaluation (p_user_id = pb_rls_user_id()), service_role Edge Functions,
-- ADMIN callers, and session-validated SECURITY DEFINER RPCs (app.pb_trusted_rpc = '1').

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
  IF current_setting('role', true) IN ('anon', 'authenticated')
     AND coalesce(current_setting('app.pb_trusted_rpc', true), '') <> '1' THEN
    IF public.pb_rls_role() <> 'ADMIN' THEN
      IF coalesce(public.pb_rls_user_id(), '') = '' OR v_uid <> public.pb_rls_user_id() THEN
        RETURN false;
      END IF;
    END IF;
  END IF;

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
  IF current_setting('role', true) IN ('anon', 'authenticated')
     AND coalesce(current_setting('app.pb_trusted_rpc', true), '') <> '1' THEN
    IF public.pb_rls_role() <> 'ADMIN' THEN
      IF coalesce(public.pb_rls_user_id(), '') = '' OR v_uid <> public.pb_rls_user_id() THEN
        RETURN false;
      END IF;
    END IF;
  END IF;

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
  v_eid text := trim(coalesce(p_exam_set_id, ''));
  v_caller_role text;
  v_caller_uid text;
  v_ex public.exam_sets%ROWTYPE;
BEGIN
  IF current_setting('role', true) IN ('anon', 'authenticated')
     AND coalesce(current_setting('app.pb_trusted_rpc', true), '') <> '1' THEN
    v_caller_role := coalesce(public.pb_rls_role(), '');
    v_caller_uid := coalesce(public.pb_rls_user_id(), '');
    IF v_caller_role NOT IN ('ADMIN', 'STUDENT') THEN
      RETURN false;
    END IF;
    IF v_caller_role = 'STUDENT' THEN
      IF v_caller_uid = '' OR (
        NOT public.pb_student_can_access_exam(v_caller_uid, v_eid)
        AND NOT EXISTS (
          SELECT 1 FROM public.exam_attempts ea
          WHERE ea.student_user_id = v_caller_uid AND ea.exam_set_id = v_eid
        )
      ) THEN
        RETURN false;
      END IF;
    END IF;
  END IF;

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
  WHERE exam_set_id = v_eid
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
  v_uid text := trim(coalesce(p_user_id, ''));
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
  IF current_setting('role', true) IN ('anon', 'authenticated')
     AND coalesce(current_setting('app.pb_trusted_rpc', true), '') <> '1' THEN
    IF public.pb_rls_role() <> 'ADMIN' THEN
      IF coalesce(public.pb_rls_user_id(), '') = '' OR v_uid <> public.pb_rls_user_id() THEN
        RETURN false;
      END IF;
    END IF;
  END IF;

  SELECT * INTO v_att
  FROM public.exam_attempts
  WHERE attempt_id = trim(coalesce(p_attempt_id, ''))
  LIMIT 1;

  IF v_att.attempt_id IS NULL OR v_att.student_user_id <> v_uid THEN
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
  v_uid text := trim(coalesce(p_user_id, ''));
  v_ex public.exam_sets%ROWTYPE;
  v_pol jsonb;
  v_att_id text;
BEGIN
  IF current_setting('role', true) IN ('anon', 'authenticated')
     AND coalesce(current_setting('app.pb_trusted_rpc', true), '') <> '1' THEN
    IF public.pb_rls_role() <> 'ADMIN' THEN
      IF coalesce(public.pb_rls_user_id(), '') = '' OR v_uid <> public.pb_rls_user_id() THEN
        RETURN false;
      END IF;
    END IF;
  END IF;

  IF NOT public.pb_student_can_access_exam(v_uid, p_exam_set_id) THEN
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
      AND a.student_user_id = v_uid
      AND a.attempt_status IN ('SUBMITTED', 'EXPIRED_SUBMITTED')
  LOOP
    IF public.pb_are_attempt_explanations_released(v_att_id, v_uid) THEN
      RETURN true;
    END IF;
  END LOOP;

  RETURN false;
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

  IF current_setting('role', true) IN ('anon', 'authenticated')
     AND coalesce(current_setting('app.pb_trusted_rpc', true), '') <> '1' THEN
    IF public.pb_rls_role() <> 'ADMIN' THEN
      IF coalesce(public.pb_rls_user_id(), '') = '' OR v_uid <> public.pb_rls_user_id() THEN
        RETURN false;
      END IF;
    END IF;
  END IF;

  IF v_uid = '' THEN
    RETURN false;
  END IF;

  IF v_purp = 'PROMPTPAY_QR_IMAGE' THEN
    RETURN EXISTS (
      SELECT 1 FROM public.invoices inv WHERE inv.user_id = v_uid
    ) OR EXISTS (
      SELECT 1 FROM public.payments pay WHERE pay.user_id = v_uid AND upper(coalesce(pay.status, '')) NOT IN ('CANCELLED', 'EXPIRED')
    );
  END IF;

  IF v_purp = 'PAYMENT_RECEIPT' THEN
    RETURN v_owner <> '' AND v_owner = v_uid;
  END IF;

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

  IF v_cid <> '' THEN
    RETURN EXISTS (
      SELECT 1
      FROM public.enrollments e
      WHERE e.user_id = v_uid
        AND e.course_id = v_cid
        AND upper(coalesce(e.status, '')) = 'ACTIVE'
    );
  END IF;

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

  RETURN false;
END;
$$;

-- ============================================================================
-- 2. Mark Session-Validated Student RPCs With app.pb_trusted_rpc = '1'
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
  PERFORM set_config('app.pb_trusted_rpc', '1', true);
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
  PERFORM set_config('app.pb_trusted_rpc', '1', true);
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
  PERFORM set_config('app.pb_trusted_rpc', '1', true);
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
  PERFORM set_config('app.pb_trusted_rpc', '1', true);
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
  PERFORM set_config('app.pb_trusted_rpc', '1', true);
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

-- ============================================================================
-- 3. Fix Critical Student Submit / Expiry / Copy-Invalidation RETURNING RLS
-- ============================================================================
-- Ungraded (grading_status = 'NOT_GRADED') and copy-invalidated rows have all score columns
-- forced to 0/false by trg_pb_guard_exam_attempts_student, so allowing student SELECT on those
-- ungraded transitions permits clean UPDATE ... RETURNING without exposing any graded scores.

DROP POLICY IF EXISTS "Allow frontend SELECT" ON public.exam_attempts;
CREATE POLICY "Allow frontend SELECT" ON public.exam_attempts
  FOR SELECT
  USING (
    (SELECT public.pb_rls_role()) = 'ADMIN'
    OR (
      (SELECT public.pb_rls_role()) = 'STUDENT'
      AND student_user_id = (SELECT public.pb_rls_user_id())
      AND (
        attempt_status IN ('IN_PROGRESS', 'INVALIDATED_COPY_POLICY')
        OR grading_status = 'NOT_GRADED'
        OR public.pb_is_attempt_published_for_rls(exam_set_id, grading_status, publication_status)
      )
    )
  );

-- ============================================================================
-- 4. Restrict Bank & PromptPay Settings to Billed Students & Admins (Supabase #33)
-- ============================================================================

DROP POLICY IF EXISTS "Allow frontend SELECT" ON public.settings;
CREATE POLICY "Allow frontend SELECT" ON public.settings
  FOR SELECT
  USING (
    (SELECT public.pb_rls_role()) = 'ADMIN'
    OR setting_key = ANY (ARRAY[
      'SCHOOL_NAME',
      'CURRENT_PRIVACY_NOTICE_VERSION',
      'LOGO_FILE_ID',
      'INSTRUCTOR_PORTRAIT_FILE_ID',
      'HERO_CARD_1_FILE_ID',
      'HERO_CARD_2_FILE_ID',
      'HERO_CARD_3_FILE_ID'
    ])
    OR (
      (SELECT public.pb_rls_role()) = 'STUDENT'
      AND setting_key = ANY (ARRAY[
        'PROMPTPAY_ID_DISPLAY',
        'PROMPTPAY_QR_FILE_ID',
        'BANK_ACCOUNT_NAME',
        'BANK_NAME',
        'BANK_ACCOUNT_NUMBER'
      ])
      AND (
        EXISTS (SELECT 1 FROM public.invoices inv WHERE inv.user_id = (SELECT public.pb_rls_user_id()))
        OR EXISTS (
          SELECT 1 FROM public.payments pay
          WHERE pay.user_id = (SELECT public.pb_rls_user_id())
            AND upper(coalesce(pay.status, '')) NOT IN ('CANCELLED', 'EXPIRED')
        )
      )
    )
  );

DROP POLICY IF EXISTS "Allow authenticated SELECT billing_settings" ON public.billing_settings;
CREATE POLICY "Allow authenticated SELECT billing_settings" ON public.billing_settings
  FOR SELECT
  USING (
    (SELECT public.pb_rls_role()) = 'ADMIN'
    OR (
      (SELECT public.pb_rls_role()) = 'STUDENT'
      AND (
        EXISTS (SELECT 1 FROM public.invoices inv WHERE inv.user_id = (SELECT public.pb_rls_user_id()))
        OR EXISTS (
          SELECT 1 FROM public.payments pay
          WHERE pay.user_id = (SELECT public.pb_rls_user_id())
            AND upper(coalesce(pay.status, '')) NOT IN ('CANCELLED', 'EXPIRED')
        )
      )
    )
  );

-- Attempt tightening default privileges for supabase_admin if role privileges allow
DO $$
BEGIN
  EXECUTE 'ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated';
EXCEPTION WHEN insufficient_privilege OR undefined_object THEN
  NULL;
END $$;

NOTIFY pgrst, 'reload schema';
