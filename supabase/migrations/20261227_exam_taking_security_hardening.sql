-- =============================================================================
-- Migration: 20261227_exam_taking_security_hardening.sql
-- Purpose: Close all 12 exam-taking security findings & D4 drift on ppb-web:
--   1. High #1: Enforce grace_deadline_utc timer in DB response/item guards,
--      save RPCs, and pb_student_finalize_and_grade_attempt.
--   2. High #2: Prevent extra/duplicate attempt_items via unique index
--      (attempt_id, question_version_id), server-side start RPC, and locking
--      attempt_items INSERT/UPDATE to ADMIN/trusted RPC only.
--   3. High #3: Enforce video prerequisites (prerequisite_card_ids/mode/min_pct
--      against student_video_progress + cards) in DB helper, trigger & start RPC.
--   4. High #4: Enforce copy-policy suspension_until_utc on response/flag writes.
--   5. Medium #5: Enforce active_lease_token in DB save RPCs with row lock.
--   6. Medium #6: Fix NULL <> 'ADMIN' three-valued logic bug in all 6 helper RPCs.
--   7. Medium #7: Lock pb_exam_load_questions_secure & QUESTION_IMAGE file access
--      for students strictly to question_version_ids in their own attempt_items.
--   8. Medium #8: Enforce copy-policy acknowledgment in DB start RPC & trigger.
--   9. Medium #9: Expire overdue attempts on flag saves too.
--  10. Low #11/#12: Server-authoritative attempt_number + unique constraint
--      (student_user_id, exam_set_id, attempt_number) + idempotency normalization.
--  11. D4: Align default max_integrity_invalidations_before_lock fallback to 3.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Unique Integrity Indexes (verified 0 existing duplicates before creation)
-- ---------------------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS uq_attempt_items_attempt_qv
  ON public.attempt_items (attempt_id, question_version_id);

CREATE UNIQUE INDEX IF NOT EXISTS uq_exam_attempts_student_exam_num
  ON public.exam_attempts (student_user_id, exam_set_id, attempt_number);

-- ---------------------------------------------------------------------------
-- 2. Fix Medium #6: NULL <> 'ADMIN' three-valued logic in all helper RPCs
--    (coalesce(pb_rls_role(), '') <> 'ADMIN' + explicit STUDENT & uid match)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.pb_student_can_access_exam(
  p_user_id text,
  p_exam_set_id text
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_uid text := trim(coalesce(p_user_id, ''));
  v_eid text := trim(coalesce(p_exam_set_id, ''));
  v_caller_role text;
  v_caller_uid text;
  v_ex public.exam_sets%ROWTYPE;
  v_stu_status text;
  v_crs_revoked boolean := false;
  v_enrolled boolean := false;
BEGIN
  IF current_setting('role', true) IN ('anon', 'authenticated')
     AND coalesce(current_setting('app.pb_trusted_rpc', true), '') <> '1' THEN
    v_caller_role := coalesce(public.pb_rls_role(), '');
    v_caller_uid := coalesce(public.pb_rls_user_id(), '');
    IF v_caller_role <> 'ADMIN' THEN
      IF v_caller_role <> 'STUDENT' OR v_caller_uid = '' OR v_uid <> v_caller_uid THEN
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
$function$;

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
AS $function$
DECLARE
  v_uid text := trim(coalesce(p_user_id, ''));
  v_eid text := trim(coalesce(p_exam_set_id, ''));
  v_vid text := trim(coalesce(p_exam_version_id, ''));
  v_caller_role text;
  v_caller_uid text;
  v_ex public.exam_sets%ROWTYPE;
BEGIN
  IF current_setting('role', true) IN ('anon', 'authenticated')
     AND coalesce(current_setting('app.pb_trusted_rpc', true), '') <> '1' THEN
    v_caller_role := coalesce(public.pb_rls_role(), '');
    v_caller_uid := coalesce(public.pb_rls_user_id(), '');
    IF v_caller_role <> 'ADMIN' THEN
      IF v_caller_role <> 'STUDENT' OR v_caller_uid = '' OR v_uid <> v_caller_uid THEN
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
$function$;

CREATE OR REPLACE FUNCTION public.pb_are_attempt_explanations_released(
  p_attempt_id text,
  p_user_id text
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_uid text := trim(coalesce(p_user_id, ''));
  v_caller_role text;
  v_caller_uid text;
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
    v_caller_role := coalesce(public.pb_rls_role(), '');
    v_caller_uid := coalesce(public.pb_rls_user_id(), '');
    IF v_caller_role <> 'ADMIN' THEN
      IF v_caller_role <> 'STUDENT' OR v_caller_uid = '' OR v_uid <> v_caller_uid THEN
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
$function$;

CREATE OR REPLACE FUNCTION public.pb_student_can_access_exam_solution_pdf(
  p_user_id text,
  p_exam_set_id text
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_uid text := trim(coalesce(p_user_id, ''));
  v_caller_role text;
  v_caller_uid text;
  v_ex public.exam_sets%ROWTYPE;
  v_pol jsonb;
  v_att_id text;
BEGIN
  IF current_setting('role', true) IN ('anon', 'authenticated')
     AND coalesce(current_setting('app.pb_trusted_rpc', true), '') <> '1' THEN
    v_caller_role := coalesce(public.pb_rls_role(), '');
    v_caller_uid := coalesce(public.pb_rls_user_id(), '');
    IF v_caller_role <> 'ADMIN' THEN
      IF v_caller_role <> 'STUDENT' OR v_caller_uid = '' OR v_uid <> v_caller_uid THEN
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
$function$;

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
AS $function$
DECLARE
  v_uid text := trim(coalesce(p_user_id, ''));
  v_fid text := trim(coalesce(p_file_id, ''));
  v_did text := trim(coalesce(p_drive_file_id, ''));
  v_purp text := upper(trim(coalesce(p_purpose, '')));
  v_cid text := trim(coalesce(p_course_id, ''));
  v_owner text := trim(coalesce(p_owner_user_id, ''));
  v_caller_role text;
  v_caller_uid text;
  v_ex public.exam_sets%ROWTYPE;
  v_matched_exam boolean := false;
BEGIN
  IF v_purp IN ('SCHOOL_LOGO', 'INSTRUCTOR_PORTRAIT', 'HERO_SHUFFLE_CARD') THEN
    RETURN true;
  END IF;

  IF current_setting('role', true) IN ('anon', 'authenticated')
     AND coalesce(current_setting('app.pb_trusted_rpc', true), '') <> '1' THEN
    v_caller_role := coalesce(public.pb_rls_role(), '');
    v_caller_uid := coalesce(public.pb_rls_user_id(), '');
    IF v_caller_role <> 'ADMIN' THEN
      IF v_caller_role <> 'STUDENT' OR v_caller_uid = '' OR v_uid <> v_caller_uid THEN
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

  -- Medium #7: Question diagrams/PDFs are only readable once the student has an attempt containing that question
  -- (or if explicitly bound to an enrolled course_id).
  IF v_purp IN ('QUESTION_IMAGE', 'QUESTION_PDF') THEN
    IF v_cid <> '' AND EXISTS (
      SELECT 1 FROM public.enrollments e
      WHERE e.user_id = v_uid AND e.course_id = v_cid AND upper(coalesce(e.status, '')) = 'ACTIVE'
    ) THEN
      RETURN true;
    END IF;

    RETURN EXISTS (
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
$function$;

-- ---------------------------------------------------------------------------
-- 3. High #3: Video prerequisite verification helper (DB-authoritative)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.pb_student_meets_exam_prerequisites(
  p_user_id text,
  p_exam_set_id text
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_uid text := trim(coalesce(p_user_id, ''));
  v_eid text := trim(coalesce(p_exam_set_id, ''));
  v_caller_role text;
  v_caller_uid text;
  v_ex public.exam_sets%ROWTYPE;
  v_mode text;
  v_min_pct integer;
  v_cid text;
  v_rec_url text;
  v_yt_id text;
  v_vkey text;
  v_has_override boolean;
  v_has_manual boolean;
  v_best_completed boolean;
  v_best_pct numeric;
  v_item_ok boolean;
BEGIN
  IF current_setting('role', true) IN ('anon', 'authenticated')
     AND coalesce(current_setting('app.pb_trusted_rpc', true), '') <> '1' THEN
    v_caller_role := coalesce(public.pb_rls_role(), '');
    v_caller_uid := coalesce(public.pb_rls_user_id(), '');
    IF v_caller_role <> 'ADMIN' THEN
      IF v_caller_role <> 'STUDENT' OR v_caller_uid = '' OR v_uid <> v_caller_uid THEN
        RETURN false;
      END IF;
    END IF;
  END IF;

  IF v_uid = '' OR v_eid = '' THEN
    RETURN false;
  END IF;

  SELECT * INTO v_ex FROM public.exam_sets WHERE exam_set_id = v_eid LIMIT 1;
  IF v_ex.exam_set_id IS NULL THEN
    RETURN false;
  END IF;

  IF v_ex.prerequisite_card_ids IS NULL OR coalesce(array_length(v_ex.prerequisite_card_ids, 1), 0) = 0 THEN
    RETURN true;
  END IF;

  v_mode := CASE
    WHEN upper(trim(coalesce(v_ex.prerequisite_mode, 'STRICT_WATCH'))) = 'CHECKLIST' THEN 'CHECKLIST'
    ELSE 'STRICT_WATCH'
  END;
  v_min_pct := GREATEST(1, LEAST(100, coalesce(v_ex.prerequisite_min_pct, 100)));

  FOREACH v_cid IN ARRAY v_ex.prerequisite_card_ids LOOP
    v_cid := trim(coalesce(v_cid, ''));
    IF v_cid = '' THEN
      CONTINUE;
    END IF;

    SELECT coalesce(trim(c.recording_url), '') INTO v_rec_url
    FROM public.cards c
    WHERE c.card_id = v_cid
    LIMIT 1;

    v_yt_id := substring(
      coalesce(v_rec_url, '')
      FROM '(?:youtube\.com/(?:watch\?(?:[^#]*&)?v=|embed/|shorts/|live/)|youtu\.be/)([A-Za-z0-9_-]{11})'
    );
    v_vkey := CASE WHEN coalesce(v_yt_id, '') <> '' THEN 'yt:' || v_yt_id ELSE '' END;

    SELECT
      coalesce(bool_or(upper(coalesce(svp.completion_mode, '')) = 'ADMIN_OVERRIDE' AND coalesce(svp.is_completed, false)), false),
      coalesce(bool_or(svp.manual_checked_at IS NOT NULL), false)
    INTO v_has_override, v_has_manual
    FROM public.student_video_progress svp
    WHERE svp.user_id = v_uid
      AND svp.card_id = v_cid;

    IF v_has_override THEN
      v_item_ok := true;
    ELSIF v_mode = 'CHECKLIST' OR v_vkey = '' THEN
      v_item_ok := coalesce(v_has_manual, false);
    ELSE
      SELECT coalesce(svp.is_completed, false), coalesce(svp.covered_pct, 0)
      INTO v_best_completed, v_best_pct
      FROM public.student_video_progress svp
      WHERE svp.user_id = v_uid
        AND svp.card_id = v_cid
      ORDER BY (coalesce(svp.video_key, '') = v_vkey) DESC, coalesce(svp.covered_pct, 0) DESC
      LIMIT 1;

      IF v_min_pct >= 100 THEN
        v_item_ok := coalesce(v_best_completed, false) OR coalesce(v_best_pct, 0) >= 98.5;
      ELSE
        v_item_ok := coalesce(v_best_completed, false) OR coalesce(v_best_pct, 0) >= v_min_pct;
      END IF;
    END IF;

    IF NOT coalesce(v_item_ok, false) THEN
      RETURN false;
    END IF;
  END LOOP;

  RETURN true;
END;
$function$;

-- ---------------------------------------------------------------------------
-- 4. Medium #7: Lock pb_exam_load_questions_secure for students strictly to
--    questions already present on their own attempt_items (never unstarted exams)
-- ---------------------------------------------------------------------------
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
AS $function$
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
    IF coalesce(trim(p_attempt_id), '') <> '' THEN
      SELECT * INTO v_att FROM public.exam_attempts WHERE attempt_id = trim(p_attempt_id) LIMIT 1;
      IF v_att.attempt_id IS NOT NULL AND v_att.student_user_id = v_uid THEN
        SELECT * INTO v_ex FROM public.exam_sets WHERE exam_set_id = v_att.exam_set_id LIMIT 1;
        IF coalesce(p_include_private, false) THEN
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
    END IF;

    -- Medium #7: Strictly restrict students to questions already drawn onto their own attempt_items
    IF v_att.attempt_id IS NOT NULL AND v_att.student_user_id = v_uid THEN
      SELECT coalesce(array_agg(DISTINCT ai.question_version_id), ARRAY[]::text[])
      INTO v_allowed_qv_ids
      FROM public.attempt_items ai
      WHERE ai.attempt_id = v_att.attempt_id
        AND ai.question_version_id IS NOT NULL;
    ELSE
      SELECT coalesce(array_agg(DISTINCT ai.question_version_id), ARRAY[]::text[])
      INTO v_allowed_qv_ids
      FROM public.attempt_items ai
      JOIN public.exam_attempts ea ON ea.attempt_id = ai.attempt_id
      WHERE ea.student_user_id = v_uid
        AND ai.question_version_id IS NOT NULL;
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
$function$;

-- ---------------------------------------------------------------------------
-- 5. Harden pb_student_finalize_and_grade_attempt: respect grace_deadline_utc
--    when transitioning IN_PROGRESS -> SUBMITTED vs EXPIRED_SUBMITTED
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.pb_student_finalize_and_grade_attempt(
  p_session_token text,
  p_attempt_id text,
  p_trigger_type text DEFAULT 'INITIAL_AUTO_GRADE'::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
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
  v_eff_sub_ts timestamptz;
  v_next_att_status text;
  v_opt_id_for_key text;
BEGIN
  v_auth := public.pb_validate_session(p_session_token, ARRAY['STUDENT', 'ADMIN']);
  IF coalesce((v_auth->>'ok')::boolean, false) = false THEN RETURN v_auth; END IF;
  v_uid := coalesce(v_auth->'data'->>'userId', '');
  v_role := upper(coalesce(v_auth->'data'->>'role', 'STUDENT'));
  PERFORM set_config('app.pb_trusted_rpc', '1', true);

  SELECT * INTO v_att FROM public.exam_attempts WHERE attempt_id = trim(coalesce(p_attempt_id, '')) FOR UPDATE;
  IF v_att.attempt_id IS NULL THEN RETURN public.pb_err('ERR_NOT_FOUND', 'Attempt not found.'); END IF;
  IF v_role <> 'ADMIN' AND v_att.student_user_id <> v_uid THEN RETURN public.pb_err('ERR_FORBIDDEN_RESOURCE', 'Access denied.'); END IF;
  IF v_att.attempt_status NOT IN ('IN_PROGRESS', 'SUBMITTED', 'EXPIRED_SUBMITTED') THEN
    RETURN public.pb_err('ERR_CONFLICT_VERSION', 'Attempt cannot be graded in its current status.');
  END IF;

  SELECT * INTO v_ex FROM public.exam_sets WHERE exam_set_id = v_att.exam_set_id LIMIT 1;
  IF v_ex.exam_set_id IS NULL THEN RETURN public.pb_err('ERR_NOT_FOUND', 'Exam set not found.'); END IF;

  IF v_att.attempt_status = 'IN_PROGRESS' THEN
    IF v_att.grace_deadline_utc IS NOT NULL AND v_now > v_att.grace_deadline_utc THEN
      v_next_att_status := 'EXPIRED_SUBMITTED';
      v_eff_sub_ts := LEAST(coalesce(v_att.submitted_at_utc, v_now), v_att.grace_deadline_utc);
    ELSE
      v_next_att_status := 'SUBMITTED';
      v_eff_sub_ts := coalesce(v_att.submitted_at_utc, v_now);
    END IF;
    UPDATE public.exam_attempts
    SET attempt_status = v_next_att_status,
        submitted_at_utc = v_eff_sub_ts,
        time_used_seconds = CASE
          WHEN coalesce(time_used_seconds, 0) > 0 THEN time_used_seconds
          ELSE GREATEST(0, round(extract(epoch FROM (v_eff_sub_ts - coalesce(started_at_utc, v_eff_sub_ts))))::integer)
        END,
        active_lease_token = '',
        updated_at_utc = v_now
    WHERE attempt_id = v_att.attempt_id
    RETURNING * INTO v_att;
  END IF;

  v_is_admin_regrade := (v_role = 'ADMIN' AND upper(coalesce(p_trigger_type, '')) = 'ADMIN_REGRADE');

  FOR v_rec IN
    SELECT
      ai.attempt_item_id, ai.question_version_id, ai.points_bp AS item_points_bp, ai.negative_points_bp AS item_neg_points_bp, ai.is_flagged,
      qv.question_type, qv.default_points_bp, qv.negative_points_bp AS qv_neg_points_bp, qv.grading_mode, qv.grading_spec_private_json,
      ar.response_id, ar.response_payload_json, ar.is_answered AS existing_is_answered, ar.grading_source AS existing_grading_source, ar.awarded_points_bp AS existing_awarded_bp
    FROM public.attempt_items ai
    LEFT JOIN public.question_versions qv ON qv.question_version_id = ai.question_version_id
    LEFT JOIN public.attempt_responses ar ON ar.attempt_item_id = ai.attempt_item_id AND ar.attempt_id = v_att.attempt_id
    WHERE ai.attempt_id = v_att.attempt_id
    ORDER BY ai.display_number ASC, ai.attempt_item_id ASC
  LOOP
    IF coalesce(v_rec.is_flagged, false) THEN v_flag_cnt := v_flag_cnt + 1; END IF;
    v_spec := CASE WHEN v_rec.grading_spec_private_json IS NOT NULL AND jsonb_typeof(v_rec.grading_spec_private_json) = 'object' THEN v_rec.grading_spec_private_json ELSE '{}'::jsonb END;
    v_qtype := upper(coalesce(v_rec.question_type, 'SINGLE_CHOICE'));
    v_gmode := upper(coalesce(v_rec.grading_mode, 'AUTO'));
    v_raw_pts_bp := coalesce(v_rec.item_points_bp, v_rec.default_points_bp, 100);
    v_is_free := (v_raw_pts_bp = 0 OR coalesce((v_spec->>'isFreeQuestion')::boolean, false));
    v_item_max_bp := CASE WHEN v_is_free THEN 0 ELSE GREATEST(0, v_raw_pts_bp) END;
    v_item_neg_bp := CASE WHEN v_is_free THEN 0 ELSE GREATEST(0, coalesce(v_rec.item_neg_points_bp, v_rec.qv_neg_points_bp, 0)) END;
    v_max_bp := v_max_bp + v_item_max_bp;
    v_rp := CASE WHEN v_rec.response_payload_json IS NOT NULL AND jsonb_typeof(v_rec.response_payload_json) = 'object' THEN v_rec.response_payload_json ELSE '{}'::jsonb END;

    IF v_rec.response_id IS NOT NULL AND upper(coalesce(v_rec.existing_grading_source, '')) = 'MANUAL_INSTRUCTOR' AND NOT v_is_admin_regrade THEN
      IF coalesce(v_rec.existing_is_answered, false) THEN v_ans_cnt := v_ans_cnt + 1; END IF;
      v_manual_bp := v_manual_bp + coalesce(v_rec.existing_awarded_bp, 0);
      CONTINUE;
    END IF;

    v_is_answered := false; v_corr_state := 'UNANSWERED'; v_awarded_bp := 0; v_g_source := 'AUTO_ENGINE'; v_needs_manual := false;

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
        SELECT qo.option_id INTO v_opt_id_for_key FROM public.question_options qo
        WHERE qo.question_version_id = v_rec.question_version_id AND upper(trim(coalesce(qo.option_key, ''))) = upper(trim(v_rp->>'selectedOptionKey')) LIMIT 1;
        IF v_opt_id_for_key IS NOT NULL THEN v_sel_id := v_opt_id_for_key; END IF;
      END IF;
      IF v_sel_id <> '' THEN
        v_is_answered := true;
        SELECT EXISTS (SELECT 1 FROM public.question_options qo WHERE qo.question_version_id = v_rec.question_version_id AND qo.option_id = v_sel_id AND coalesce(qo.is_correct_private, false) = true) INTO v_hit;
        IF NOT v_hit AND jsonb_typeof(v_spec->'correctOptionIds') = 'array' THEN
          v_hit := EXISTS (SELECT 1 FROM jsonb_array_elements_text(v_spec->'correctOptionIds') c(val) WHERE trim(c.val) = v_sel_id);
        END IF;
        IF v_hit THEN v_corr_state := 'CORRECT'; v_awarded_bp := v_item_max_bp;
        ELSE v_corr_state := 'INCORRECT'; v_awarded_bp := CASE WHEN v_item_neg_bp > 0 THEN -v_item_neg_bp ELSE 0 END; END IF;
      END IF;

    ELSIF v_qtype = 'COMPLEX_MULTIPLE_CHOICE' THEN
      v_dec_map := CASE WHEN jsonb_typeof(v_rp->'statementDecisions') = 'object' THEN v_rp->'statementDecisions' ELSE '{}'::jsonb END;
      v_truth_map := CASE WHEN jsonb_typeof(v_spec->'statementTruthMap') = 'object' THEN v_spec->'statementTruthMap' ELSE '{}'::jsonb END;
      v_stmt_tot := 0; v_stmt_ans := 0; v_stmt_match := 0;
      FOR v_opt IN SELECT qo.option_id, qo.option_key, coalesce(qo.is_correct_private, false) AS is_corr FROM public.question_options qo WHERE qo.question_version_id = v_rec.question_version_id ORDER BY qo.sort_order ASC, qo.option_key ASC LOOP
        v_stmt_tot := v_stmt_tot + 1;
        v_stmt_expected := CASE WHEN v_truth_map ? v_opt.option_id THEN coalesce((v_truth_map->>v_opt.option_id)::boolean, false) ELSE v_opt.is_corr END;
        v_stmt_guess := upper(trim(coalesce(v_dec_map->>v_opt.option_id, v_dec_map->>v_opt.option_key, v_dec_map->>lower(coalesce(v_opt.option_key, '')), '')));
        IF v_stmt_guess IN ('YES', 'TRUE', '1') THEN v_stmt_ans := v_stmt_ans + 1; IF v_stmt_expected THEN v_stmt_match := v_stmt_match + 1; END IF;
        ELSIF v_stmt_guess IN ('NO', 'FALSE', '2') THEN v_stmt_ans := v_stmt_ans + 1; IF NOT v_stmt_expected THEN v_stmt_match := v_stmt_match + 1; END IF; END IF;
      END LOOP;
      IF v_stmt_tot = 0 AND v_truth_map <> '{}'::jsonb THEN
        FOR v_uid_item IN SELECT jsonb_object_keys(v_truth_map) LOOP
          v_stmt_tot := v_stmt_tot + 1;
          v_stmt_expected := coalesce((v_truth_map->>v_uid_item)::boolean, false);
          v_stmt_guess := upper(trim(coalesce(v_dec_map->>v_uid_item, '')));
          IF v_stmt_guess IN ('YES', 'TRUE', '1') THEN v_stmt_ans := v_stmt_ans + 1; IF v_stmt_expected THEN v_stmt_match := v_stmt_match + 1; END IF;
          ELSIF v_stmt_guess IN ('NO', 'FALSE', '2') THEN v_stmt_ans := v_stmt_ans + 1; IF NOT v_stmt_expected THEN v_stmt_match := v_stmt_match + 1; END IF; END IF;
        END LOOP;
      END IF;
      IF v_stmt_ans > 0 THEN
        v_is_answered := true;
        v_cmc_rule := upper(trim(coalesce(v_spec->>'scoringRule', 'TCAS_COMPLEX_3_TIER')));
        IF v_cmc_rule = 'MIN_CORRECT_THRESHOLD' AND v_stmt_tot > 0 THEN
          v_cmc_min_pass := CASE WHEN (v_spec->>'minCorrectToPass') ~ '^\d+$' THEN GREATEST(1, LEAST(v_stmt_tot, (v_spec->>'minCorrectToPass')::integer)) ELSE v_stmt_tot END;
          v_cmc_min_partial := NULL;
          IF (v_spec->>'minCorrectForPartial') ~ '^\d+$' THEN
            v_cmc_min_partial := (v_spec->>'minCorrectForPartial')::integer;
            IF v_cmc_min_partial < 1 OR v_cmc_min_partial >= v_cmc_min_pass THEN v_cmc_min_partial := NULL; END IF;
          END IF;
          IF v_stmt_match >= v_cmc_min_pass THEN v_corr_state := 'CORRECT'; v_awarded_bp := v_item_max_bp;
          ELSIF v_cmc_min_partial IS NOT NULL AND v_stmt_match >= v_cmc_min_partial THEN v_corr_state := 'PARTIAL'; v_awarded_bp := round(v_item_max_bp / 2.0)::integer;
          ELSE v_corr_state := 'INCORRECT'; v_awarded_bp := CASE WHEN v_item_neg_bp > 0 THEN -v_item_neg_bp ELSE 0 END; END IF;
        ELSE
          IF v_stmt_tot > 0 AND v_stmt_match = v_stmt_tot THEN v_corr_state := 'CORRECT'; v_awarded_bp := v_item_max_bp;
          ELSIF v_stmt_tot >= 3 AND v_stmt_match = (v_stmt_tot - 1) THEN v_corr_state := 'PARTIAL'; v_awarded_bp := round(v_item_max_bp / 2.0)::integer;
          ELSE v_corr_state := 'INCORRECT'; v_awarded_bp := CASE WHEN v_item_neg_bp > 0 THEN -v_item_neg_bp ELSE 0 END; END IF;
        END IF;
      END IF;

    ELSIF v_qtype = 'MULTIPLE_SELECT' THEN
      v_sel_arr := CASE WHEN jsonb_typeof(v_rp->'selectedOptionIds') = 'array' THEN v_rp->'selectedOptionIds' ELSE '[]'::jsonb END;
      SELECT coalesce(array_agg(DISTINCT trim(val)), ARRAY[]::text[]) INTO v_uniq_ids FROM jsonb_array_elements_text(v_sel_arr) t(val) WHERE trim(val) <> '';
      IF coalesce(array_length(v_uniq_ids, 1), 0) > 0 THEN
        v_is_answered := true;
        SELECT coalesce(array_agg(DISTINCT qo.option_id), ARRAY[]::text[]) INTO v_corr_ids FROM public.question_options qo WHERE qo.question_version_id = v_rec.question_version_id AND coalesce(qo.is_correct_private, false) = true;
        IF coalesce(array_length(v_corr_ids, 1), 0) = 0 AND jsonb_typeof(v_spec->'correctOptionIds') = 'array' THEN
          SELECT coalesce(array_agg(DISTINCT trim(val)), ARRAY[]::text[]) INTO v_corr_ids FROM jsonb_array_elements_text(v_spec->'correctOptionIds') t(val) WHERE trim(val) <> '';
        END IF;
        v_c_ok := 0; v_c_bad := 0;
        FOREACH v_uid_item IN ARRAY v_uniq_ids LOOP
          IF v_uid_item = ANY(v_corr_ids) THEN v_c_ok := v_c_ok + 1; ELSE v_c_bad := v_c_bad + 1; END IF;
        END LOOP;
        IF v_c_bad = 0 AND coalesce(array_length(v_corr_ids, 1), 0) > 0 AND v_c_ok = array_length(v_corr_ids, 1) THEN v_corr_state := 'CORRECT'; v_awarded_bp := v_item_max_bp;
        ELSIF upper(coalesce(v_spec->>'scoringRule', '')) = 'PARTIAL_WITHOUT_OVERSELECT' AND v_c_bad = 0 AND v_c_ok > 0 AND coalesce(array_length(v_corr_ids, 1), 0) > 0 THEN
          v_corr_state := 'PARTIAL'; v_awarded_bp := LEAST(v_item_max_bp, round((v_item_max_bp::numeric * v_c_ok::numeric) / array_length(v_corr_ids, 1)::numeric)::integer);
        ELSE v_corr_state := 'INCORRECT'; v_awarded_bp := CASE WHEN v_item_neg_bp > 0 THEN -v_item_neg_bp ELSE 0 END; END IF;
      END IF;

    ELSIF v_qtype = 'NUMERIC_RESPONSE' THEN
      v_raw_num := trim(coalesce(v_rp->>'numericText', ''));
      IF v_raw_num <> '' THEN
        v_is_answered := true; v_num_ok := false;
        BEGIN
          v_num_val := v_raw_num::numeric;
          IF nullif(trim(coalesce(v_spec->>'roundingDecimals', '')), '') IS NOT NULL THEN
            v_round_dec := GREATEST(0, LEAST(10, (v_spec->>'roundingDecimals')::integer));
            v_num_val := round(v_num_val, v_round_dec);
          END IF;
          IF upper(coalesce(v_spec->>'matchMode', '')) = 'ACCEPTABLE_RANGE' THEN
            v_rmin := (v_spec->>'rangeMin')::numeric; v_rmax := (v_spec->>'rangeMax')::numeric;
            v_num_ok := (v_num_val >= (v_rmin - 0.000000001) AND v_num_val <= (v_rmax + 0.000000001));
          ELSE
            v_targ := (v_spec->>'targetValue')::numeric; v_tol_type := upper(coalesce(v_spec->>'toleranceType', 'NONE')); v_tol_val := coalesce((v_spec->>'toleranceValue')::numeric, 0);
            v_delta := CASE WHEN v_tol_type = 'ABSOLUTE' THEN abs(v_tol_val) WHEN v_tol_type = 'RELATIVE_PERCENT' THEN abs(v_targ) * (abs(v_tol_val) / 100.0) ELSE 0 END;
            v_num_ok := (abs(v_num_val - v_targ) <= (v_delta + 0.000000001));
          END IF;
        EXCEPTION WHEN OTHERS THEN v_num_ok := false; END;
        IF v_num_ok THEN v_corr_state := 'CORRECT'; v_awarded_bp := v_item_max_bp;
        ELSE v_corr_state := 'INCORRECT'; v_awarded_bp := CASE WHEN v_item_neg_bp > 0 THEN -v_item_neg_bp ELSE 0 END; END IF;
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
            FOR v_acc_elem IN SELECT jsonb_array_elements_text(v_spec->'acceptedAnswers') LOOP
              IF public.pb_normalize_short_answer(v_acc_elem, v_case_sens, v_collapse_ws, v_trim_punct) = v_sa_norm THEN v_hit := true; EXIT; END IF;
            END LOOP;
          END IF;
          IF v_hit THEN v_corr_state := 'CORRECT'; v_awarded_bp := v_item_max_bp;
          ELSIF v_gmode = 'AUTO' THEN v_corr_state := 'INCORRECT'; v_awarded_bp := 0;
          ELSE v_g_source := 'UNGRADED'; v_corr_state := 'MANUAL_REVIEW_PENDING'; v_needs_manual := true; END IF;
        ELSE v_g_source := 'UNGRADED'; v_corr_state := 'MANUAL_REVIEW_PENDING'; v_needs_manual := true; END IF;
      ELSE v_g_source := CASE WHEN v_gmode = 'MANUAL' THEN 'UNGRADED' ELSE 'AUTO_ENGINE' END; END IF;

    ELSE
      v_wr_txt := trim(coalesce(v_rp->>'textResponse', ''));
      v_g_source := 'UNGRADED';
      IF v_wr_txt <> '' THEN v_is_answered := true; v_corr_state := 'MANUAL_REVIEW_PENDING'; v_needs_manual := true; END IF;
    END IF;

    IF v_is_answered THEN v_ans_cnt := v_ans_cnt + 1; END IF;
    IF v_needs_manual THEN v_pending_manual := true; ELSE v_auto_bp := v_auto_bp + v_awarded_bp; END IF;

    IF v_rec.response_id IS NOT NULL THEN
      UPDATE public.attempt_responses SET
        grading_source = CASE WHEN v_is_admin_regrade AND NOT v_needs_manual THEN 'REGRADE_ENGINE' ELSE v_g_source END,
        awarded_points_bp = v_awarded_bp, max_points_bp = v_item_max_bp, correctness_state = v_corr_state,
        graded_by_user_id = CASE WHEN v_is_admin_regrade THEN v_uid ELSE 'SYSTEM' END, graded_at_utc = v_now, updated_at_utc = v_now
      WHERE response_id = v_rec.response_id AND attempt_id = v_att.attempt_id;
    ELSE
      INSERT INTO public.attempt_responses (
        response_id, attempt_id, attempt_item_id, question_version_id, student_user_id,
        response_payload_json, is_answered, grading_source, awarded_points_bp, max_points_bp,
        correctness_state, graded_by_user_id, graded_at_utc, created_at_utc, updated_at_utc, version
      ) VALUES (
        public.pb_gen_id('atr_'), v_att.attempt_id, v_rec.attempt_item_id, v_rec.question_version_id, v_att.student_user_id,
        '{}'::jsonb, false, 'AUTO_ENGINE', 0, v_item_max_bp,
        'UNANSWERED', CASE WHEN v_is_admin_regrade THEN v_uid ELSE 'SYSTEM' END, v_now, v_now, v_now, 1
      ) ON CONFLICT DO NOTHING;
    END IF;
  END LOOP;

  v_tot_bp := GREATEST(0, v_auto_bp + v_manual_bp);
  v_pct_bp := CASE WHEN v_max_bp > 0 THEN round((v_tot_bp::numeric / v_max_bp::numeric) * 10000)::integer ELSE 0 END;
  v_passed := ((v_pct_bp::numeric / 100.0) >= coalesce(v_ex.pass_threshold_pct, 60));
  v_grad_status := CASE WHEN v_pending_manual THEN 'AUTO_GRADED_PENDING_MANUAL' WHEN v_is_admin_regrade THEN 'REGRADED' ELSE 'GRADED' END;
  v_pub_status := coalesce(v_att.publication_status, 'UNPUBLISHED');
  v_exp_status := coalesce(v_att.explanation_status, 'WITHHELD');

  IF v_grad_status IN ('GRADED', 'REGRADED') AND v_pub_status = 'UNPUBLISHED' THEN
    IF v_ex.score_release_policy = 'IMMEDIATE_AUTO' THEN v_pub_status := 'PUBLISHED';
    ELSIF v_ex.score_release_policy = 'SCHEDULED' THEN
      v_pub_status := CASE WHEN v_ex.score_release_at_utc IS NOT NULL AND v_ex.score_release_at_utc <= v_now THEN 'PUBLISHED' ELSE 'SCHEDULED' END;
    ELSIF v_ex.score_release_policy = 'AFTER_CLOSE' THEN
      v_pub_status := CASE WHEN v_ex.close_at_utc IS NOT NULL AND v_ex.close_at_utc <= v_now THEN 'PUBLISHED' ELSE 'UNPUBLISHED' END;
    END IF;
  END IF;
  IF v_pub_status = 'PUBLISHED' AND v_ex.explanation_release_policy = 'WITH_SCORE' THEN v_exp_status := 'RELEASED'; END IF;

  SELECT coalesce(max(revision_no), 0) + 1 INTO v_next_rev_no FROM public.result_revisions WHERE attempt_id = v_att.attempt_id;
  v_rev_id := public.pb_gen_id('rrv_');

  INSERT INTO public.result_revisions (
    result_revision_id, attempt_id, exam_set_id, exam_version_id, student_user_id,
    revision_no, revision_type, auto_score_bp, manual_score_bp, total_score_bp,
    max_score_bp, percentage_bp, passed_flag, grading_status, publication_status,
    explanation_status, reason, actor_user_id, created_at_utc
  ) VALUES (
    v_rev_id, v_att.attempt_id, v_att.exam_set_id, v_att.exam_version_id, v_att.student_user_id,
    v_next_rev_no, CASE WHEN v_is_admin_regrade THEN 'ADMIN_REGRADE' ELSE 'INITIAL_AUTO_GRADE' END,
    v_auto_bp, v_manual_bp, v_tot_bp, v_max_bp, v_pct_bp, v_passed, v_grad_status, v_pub_status, v_exp_status,
    CASE WHEN v_is_admin_regrade THEN 'Authoritative server regrade against answer keys' ELSE 'Authoritative server auto-grading on submission' END,
    CASE WHEN v_is_admin_regrade THEN v_uid ELSE 'SYSTEM' END, v_now
  );

  UPDATE public.exam_attempts SET
    grading_status = v_grad_status, publication_status = v_pub_status, explanation_status = v_exp_status,
    answered_count = v_ans_cnt, flagged_count = v_flag_cnt, auto_score_bp = v_auto_bp, manual_score_bp = v_manual_bp,
    total_score_bp = v_tot_bp, max_score_bp = v_max_bp, percentage_bp = v_pct_bp, passed_flag = v_passed,
    current_result_revision_id = v_rev_id, updated_at_utc = v_now
  WHERE attempt_id = v_att.attempt_id
  RETURNING * INTO v_updated_att;

  IF v_pub_status = 'PUBLISHED' AND v_grad_status IN ('GRADED', 'REGRADED') AND nullif(trim(coalesce(v_ex.assessment_id, '')), '') IS NOT NULL THEN
    IF v_ex.aggregation_rule = 'LATEST_PUBLISHED' THEN
      SELECT * INTO v_best_att FROM public.exam_attempts
      WHERE exam_set_id = v_ex.exam_set_id AND student_user_id = v_att.student_user_id
        AND attempt_status IN ('SUBMITTED', 'EXPIRED_SUBMITTED') AND grading_status IN ('GRADED', 'REGRADED') AND publication_status = 'PUBLISHED'
      ORDER BY attempt_number DESC LIMIT 1;
    ELSIF v_ex.aggregation_rule = 'FIRST_PUBLISHED' THEN
      SELECT * INTO v_best_att FROM public.exam_attempts
      WHERE exam_set_id = v_ex.exam_set_id AND student_user_id = v_att.student_user_id
        AND attempt_status IN ('SUBMITTED', 'EXPIRED_SUBMITTED') AND grading_status IN ('GRADED', 'REGRADED') AND publication_status = 'PUBLISHED'
      ORDER BY attempt_number ASC LIMIT 1;
    ELSE
      SELECT * INTO v_best_att FROM public.exam_attempts
      WHERE exam_set_id = v_ex.exam_set_id AND student_user_id = v_att.student_user_id
        AND attempt_status IN ('SUBMITTED', 'EXPIRED_SUBMITTED') AND grading_status IN ('GRADED', 'REGRADED') AND publication_status = 'PUBLISHED'
      ORDER BY total_score_bp DESC, attempt_number ASC LIMIT 1;
    END IF;
    IF v_best_att.attempt_id IS NOT NULL THEN
      v_score_pts := round(coalesce(v_best_att.total_score_bp, 0)::numeric / 100.0, 2);
      v_max_pts := GREATEST(1, round(coalesce(v_best_att.max_score_bp, 100)::numeric / 100.0, 2));
      SELECT * INTO v_ex_score FROM public.assessment_scores WHERE assessment_id = v_ex.assessment_id AND student_user_id = v_att.student_user_id LIMIT 1;
      IF v_ex_score.score_id IS NOT NULL THEN
        UPDATE public.assessment_scores SET
          course_id = coalesce(v_ex.course_id, course_id), score_points = v_score_pts, max_points = v_max_pts, status = 'PUBLISHED',
          feedback_text = 'Auto-synced from Native Exam (' || v_ex.exam_code || ', Attempt #' || coalesce(v_best_att.attempt_number, 1) || ')',
          updated_by_user_id = CASE WHEN v_is_admin_regrade THEN v_uid ELSE 'SYSTEM' END, published_at_utc = v_now, updated_at_utc = v_now, version = coalesce(version, 1) + 1
        WHERE score_id = v_ex_score.score_id;
      ELSE
        INSERT INTO public.assessment_scores (
          score_id, assessment_id, course_id, student_user_id, score_points, max_points, status, feedback_text, updated_by_user_id, published_at_utc, created_at_utc, updated_at_utc, version
        ) VALUES (
          public.pb_gen_id('scr_'), v_ex.assessment_id, coalesce(v_ex.course_id, ''), v_att.student_user_id, v_score_pts, v_max_pts, 'PUBLISHED',
          'Auto-synced from Native Exam (' || v_ex.exam_code || ', Attempt #' || coalesce(v_best_att.attempt_number, 1) || ')',
          CASE WHEN v_is_admin_regrade THEN v_uid ELSE 'SYSTEM' END, v_now, v_now, v_now, 1
        );
      END IF;
    END IF;
  END IF;

  IF v_role <> 'ADMIN' AND NOT public.pb_is_attempt_published_for_rls(v_updated_att.exam_set_id, v_updated_att.grading_status, v_updated_att.publication_status) THEN
    v_return_att := to_jsonb(v_updated_att) || jsonb_build_object(
      'auto_score_bp', 0, 'manual_score_bp', 0, 'total_score_bp', 0, 'percentage_bp', 0, 'passed_flag', false, 'current_result_revision_id', ''
    );
  ELSE
    v_return_att := to_jsonb(v_updated_att);
  END IF;

  RETURN public.pb_ok(jsonb_build_object('attempt', v_return_att));
END;
$function$;

-- ---------------------------------------------------------------------------
-- 6. Authoritative Server-Side Exam Start RPC (High #2, #3, Medium #8, Low #11/#12, D4)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.pb_student_start_exam_attempt(
  p_session_token text,
  p_exam_set_id text,
  p_idempotency_key text DEFAULT '',
  p_policy_acknowledged boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_auth jsonb;
  v_uid text;
  v_role text;
  v_eid text := trim(coalesce(p_exam_set_id, ''));
  v_idem text := left(trim(coalesce(p_idempotency_key, '')), 64);
  v_now timestamptz := now();
  v_ex public.exam_sets%ROWTYPE;
  v_ver public.exam_versions%ROWTYPE;
  v_asg public.exam_assignments%ROWTYPE;
  v_att public.exam_attempts%ROWTYPE;
  v_eff_open timestamptz;
  v_eff_close timestamptz;
  v_eff_dur integer;
  v_eff_max integer;
  v_used_cnt integer;
  v_next_num integer;
  v_eff_dead timestamptz;
  v_grace_dead timestamptz;
  v_ac_mode text;
  v_copy_enabled boolean;
  v_max_copy_warn integer;
  v_new_lease text;
  v_new_att_id text;
  v_sec record;
  v_it record;
  v_disp_no integer := 1;
  v_opt_ids text[];
  v_movable_ids text[];
  v_final_opts text[];
  v_opt record;
  v_mi integer;
  v_qv_stim text;
  v_qv_lock_opt boolean;
  v_should_rand_opt boolean;
  v_item_pool_ids text[];
  v_item_unlocked_ids text[];
  v_item_ordered_ids text[];
  v_ui integer;
  v_item_id_cur text;
BEGIN
  v_auth := public.pb_validate_session(p_session_token, ARRAY['STUDENT', 'ADMIN']);
  IF coalesce((v_auth->>'ok')::boolean, false) = false THEN RETURN v_auth; END IF;
  v_uid := coalesce(v_auth->'data'->>'userId', '');
  v_role := upper(coalesce(v_auth->'data'->>'role', 'STUDENT'));
  PERFORM set_config('app.pb_trusted_rpc', '1', true);

  IF v_eid = '' THEN
    RETURN public.pb_err('ERR_VALIDATION_FAILED', 'Examination ID is required.');
  END IF;

  SELECT * INTO v_ex FROM public.exam_sets WHERE exam_set_id = v_eid LIMIT 1;
  IF v_ex.exam_set_id IS NULL THEN
    RETURN public.pb_err('ERR_NOT_FOUND', 'Examination not found.');
  END IF;

  IF v_role <> 'ADMIN' AND NOT public.pb_student_can_access_exam(v_uid, v_eid) THEN
    RETURN public.pb_err('ERR_FORBIDDEN_RESOURCE', 'Access denied to start this examination.');
  END IF;

  SELECT * INTO v_ver FROM public.exam_versions WHERE exam_version_id = v_ex.active_exam_version_id LIMIT 1;
  IF v_ver.exam_version_id IS NULL THEN
    RETURN public.pb_err('ERR_NOT_FOUND', 'No active examination version available.');
  END IF;

  -- Serialize concurrent start requests for same student + exam
  PERFORM pg_advisory_xact_lock(hashtext('pb_start_exam:' || v_uid || ':' || v_eid));

  -- Check existing IN_PROGRESS attempt (resume or auto-finalize if overdue)
  SELECT * INTO v_att
  FROM public.exam_attempts
  WHERE exam_set_id = v_eid AND student_user_id = v_uid AND attempt_status = 'IN_PROGRESS'
  ORDER BY attempt_number DESC
  LIMIT 1;

  IF v_att.attempt_id IS NOT NULL THEN
    IF v_att.grace_deadline_utc IS NOT NULL AND v_now > v_att.grace_deadline_utc THEN
      PERFORM public.pb_student_finalize_and_grade_attempt(p_session_token, v_att.attempt_id, 'INITIAL_AUTO_GRADE');
      v_att := NULL;
    ELSE
      v_new_lease := public.pb_gen_id('lse_');
      UPDATE public.exam_attempts
      SET active_lease_token = v_new_lease,
          updated_at_utc = v_now
      WHERE attempt_id = v_att.attempt_id
      RETURNING * INTO v_att;
      RETURN public.pb_ok(jsonb_build_object('resumed', true, 'attempt', to_jsonb(v_att)));
    END IF;
  END IF;

  -- Enforce video prerequisites (High #3)
  IF v_role <> 'ADMIN' AND NOT public.pb_student_meets_exam_prerequisites(v_uid, v_eid) THEN
    RETURN public.pb_err('ERR_PREREQUISITE_INCOMPLETE', 'Please complete all required video lessons before starting this examination.');
  END IF;

  IF upper(coalesce(v_ex.status, '')) <> 'PUBLISHED' THEN
    RETURN public.pb_err('ERR_EXAM_CLOSED', 'This examination window has closed and no new attempts can be started.');
  END IF;

  SELECT * INTO v_asg
  FROM public.exam_assignments
  WHERE exam_set_id = v_eid
    AND upper(coalesce(target_type, '')) = 'STUDENT'
    AND student_user_id = v_uid
    AND upper(coalesce(assignment_status, '')) = 'ASSIGNED'
  ORDER BY updated_at_utc DESC NULLS LAST
  LIMIT 1;

  v_eff_open := coalesce(v_asg.open_at_override_utc, v_ex.open_at_utc);
  v_eff_close := coalesce(v_asg.override_deadline_utc, v_ex.close_at_utc);
  IF v_eff_open IS NOT NULL AND v_eff_open > v_now THEN
    RETURN public.pb_err('ERR_EXAM_NOT_OPEN', 'This examination has not opened yet.');
  END IF;
  IF v_eff_close IS NOT NULL AND v_eff_close <= v_now THEN
    RETURN public.pb_err('ERR_EXAM_CLOSED', 'This examination window has closed and no new attempts can be started.');
  END IF;

  v_eff_max := CASE
    WHEN coalesce(v_ex.max_attempts, 0) = 0 THEN 0
    ELSE coalesce(v_ex.max_attempts, 0) + coalesce(v_asg.extra_attempts_granted, 0)
  END;
  IF v_eff_max > 0 THEN
    SELECT count(*)::integer INTO v_used_cnt
    FROM public.exam_attempts
    WHERE exam_set_id = v_eid
      AND student_user_id = v_uid
      AND attempt_status <> 'INVALIDATED'
      AND NOT coalesce(invalidation_overturned, false);
    IF v_used_cnt >= v_eff_max THEN
      RETURN public.pb_err('ERR_ATTEMPTS_EXHAUSTED', 'You have used all allowed attempts for this examination.');
    END IF;
  END IF;

  v_ac_mode := upper(trim(coalesce(v_asg.copy_policy_accommodation_mode, '')));
  v_copy_enabled := coalesce(v_ex.copy_policy_enabled, false)
    AND upper(coalesce(v_ex.exam_mode, '')) <> 'PRACTICE'
    AND v_ac_mode <> 'COPY_POLICY_EXEMPT';
  v_max_copy_warn := CASE
    WHEN v_ac_mode = 'CUSTOM_THRESHOLD' AND coalesce(v_asg.custom_max_copy_warnings, 0) > 0
      THEN v_asg.custom_max_copy_warnings
    ELSE GREATEST(1, coalesce(v_ex.max_copy_warnings, 3))
  END;

  IF v_copy_enabled AND NOT coalesce(p_policy_acknowledged, false) THEN
    RETURN public.pb_err('ERR_VALIDATION_FAILED', 'Please review and acknowledge the examination anti-copy policy before starting.');
  END IF;

  v_eff_dur := CASE
    WHEN coalesce(v_ex.duration_minutes, 0) > 0
      THEN v_ex.duration_minutes + coalesce(v_asg.extra_time_minutes, 0)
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

  SELECT coalesce(max(attempt_number), 0) + 1 INTO v_next_num
  FROM public.exam_attempts
  WHERE student_user_id = v_uid AND exam_set_id = v_eid;

  v_new_att_id := public.pb_gen_id('att_');
  v_new_lease := public.pb_gen_id('lse_');

  INSERT INTO public.exam_attempts (
    attempt_id, exam_set_id, exam_version_id, course_id, student_user_id,
    attempt_number, idempotency_key, attempt_status, grading_status,
    publication_status, explanation_status, started_at_utc,
    effective_deadline_utc, grace_deadline_utc, last_saved_at_utc,
    active_lease_token, latest_revision_no, answered_count, flagged_count,
    auto_score_bp, manual_score_bp, total_score_bp, max_score_bp,
    percentage_bp, passed_flag, current_result_revision_id,
    created_at_utc, updated_at_utc, version,
    copy_policy_enabled_snapshot, copy_policy_version_snapshot,
    max_copy_warnings_snapshot, copy_suspension_seconds_snapshot,
    max_invalidations_lock_snapshot, policy_acknowledged_at_utc,
    copy_warning_count, off_screen_warning_count, suspension_until_utc,
    invalidation_reason_code, invalidated_at_utc, invalidation_overturned,
    invalidation_overturned_at_utc, invalidation_overturned_by_user_id,
    invalidation_review_reason
  ) VALUES (
    v_new_att_id, v_eid, v_ver.exam_version_id, coalesce(v_ex.course_id, ''), v_uid,
    v_next_num, v_idem, 'IN_PROGRESS', 'NOT_GRADED',
    'UNPUBLISHED', 'WITHHELD', v_now,
    v_eff_dead, v_grace_dead, v_now,
    v_new_lease, 0, 0, 0,
    0, 0, 0, coalesce(v_ver.max_points_bp, 0),
    0, false, '',
    v_now, v_now, 1,
    v_copy_enabled, coalesce(v_ex.copy_policy_version, '1.0'),
    v_max_copy_warn, GREATEST(1, coalesce(v_ex.copy_suspension_seconds, 5)),
    GREATEST(1, coalesce(v_ex.max_integrity_invalidations_before_lock, 3)),
    CASE WHEN v_copy_enabled THEN v_now ELSE NULL END,
    0, 0, NULL,
    '', NULL, false,
    NULL, '',
    ''
  ) RETURNING * INTO v_att;

  -- Authoritatively populate attempt_items server-side (High #2)
  FOR v_sec IN
    SELECT *
    FROM public.exam_sections
    WHERE exam_version_id = v_ver.exam_version_id
    ORDER BY coalesce(sort_order, 0) ASC, exam_section_id ASC
  LOOP
    v_item_ordered_ids := ARRAY[]::text[];

    IF upper(coalesce(v_sec.selection_mode, 'FIXED_ITEMS')) = 'QUESTION_POOL' THEN
      SELECT coalesce(array_agg(sub.exam_item_id), ARRAY[]::text[]) INTO v_item_ordered_ids
      FROM (
        SELECT ei.exam_item_id
        FROM public.exam_items ei
        WHERE ei.exam_version_id = v_ver.exam_version_id
          AND ei.exam_section_id = v_sec.exam_section_id
        ORDER BY random()
        LIMIT GREATEST(1, coalesce(v_sec.pool_draw_count, 1000))
      ) sub;
    ELSIF coalesce(v_ver.randomize_questions, false) OR coalesce(v_sec.randomize_items_within_section, false) THEN
      SELECT coalesce(array_agg(ei.exam_item_id ORDER BY random()), ARRAY[]::text[]) INTO v_item_unlocked_ids
      FROM public.exam_items ei
      WHERE ei.exam_version_id = v_ver.exam_version_id
        AND ei.exam_section_id = v_sec.exam_section_id
        AND NOT coalesce(ei.lock_item_position, false);

      v_ui := 1;
      FOR v_it IN
        SELECT ei.exam_item_id, coalesce(ei.lock_item_position, false) AS is_locked
        FROM public.exam_items ei
        WHERE ei.exam_version_id = v_ver.exam_version_id
          AND ei.exam_section_id = v_sec.exam_section_id
        ORDER BY coalesce(ei.sort_order, 0) ASC, ei.exam_item_id ASC
      LOOP
        IF v_it.is_locked THEN
          v_item_ordered_ids := array_append(v_item_ordered_ids, v_it.exam_item_id);
        ELSE
          IF v_ui <= coalesce(array_length(v_item_unlocked_ids, 1), 0) THEN
            v_item_ordered_ids := array_append(v_item_ordered_ids, v_item_unlocked_ids[v_ui]);
            v_ui := v_ui + 1;
          END IF;
        END IF;
      END LOOP;
    ELSE
      SELECT coalesce(array_agg(ei.exam_item_id ORDER BY coalesce(ei.sort_order, 0) ASC, ei.exam_item_id ASC), ARRAY[]::text[])
      INTO v_item_ordered_ids
      FROM public.exam_items ei
      WHERE ei.exam_version_id = v_ver.exam_version_id
        AND ei.exam_section_id = v_sec.exam_section_id;
    END IF;

    FOREACH v_item_id_cur IN ARRAY coalesce(v_item_ordered_ids, ARRAY[]::text[]) LOOP
      SELECT * INTO v_it FROM public.exam_items WHERE exam_item_id = v_item_id_cur LIMIT 1;
      IF v_it.exam_item_id IS NULL THEN CONTINUE; END IF;

      SELECT coalesce(qv.stimulus_id, ''), coalesce(qv.lock_option_order, false)
      INTO v_qv_stim, v_qv_lock_opt
      FROM public.question_versions qv
      WHERE qv.question_version_id = v_it.question_version_id
      LIMIT 1;

      v_should_rand_opt := coalesce(v_ver.randomize_options, false)
        AND NOT (coalesce(v_it.lock_option_order, false) OR coalesce(v_qv_lock_opt, false));

      v_final_opts := ARRAY[]::text[];
      IF v_should_rand_opt THEN
        SELECT coalesce(array_agg(qo.option_id ORDER BY random()), ARRAY[]::text[]) INTO v_movable_ids
        FROM public.question_options qo
        WHERE qo.question_version_id = v_it.question_version_id
          AND upper(coalesce(qo.pin_position, 'NONE')) = 'NONE';
        v_mi := 1;
        FOR v_opt IN
          SELECT qo.option_id, upper(coalesce(qo.pin_position, 'NONE')) AS pin_pos
          FROM public.question_options qo
          WHERE qo.question_version_id = v_it.question_version_id
          ORDER BY coalesce(qo.sort_order, 0) ASC, qo.option_id ASC
        LOOP
          IF v_opt.pin_pos = 'NONE' AND v_mi <= coalesce(array_length(v_movable_ids, 1), 0) THEN
            v_final_opts := array_append(v_final_opts, v_movable_ids[v_mi]);
            v_mi := v_mi + 1;
          ELSE
            v_final_opts := array_append(v_final_opts, v_opt.option_id);
          END IF;
        END LOOP;
      ELSE
        SELECT coalesce(array_agg(qo.option_id ORDER BY coalesce(qo.sort_order, 0) ASC, qo.option_id ASC), ARRAY[]::text[])
        INTO v_final_opts
        FROM public.question_options qo
        WHERE qo.question_version_id = v_it.question_version_id;
      END IF;

      INSERT INTO public.attempt_items (
        attempt_item_id, attempt_id, exam_set_id, exam_version_id,
        exam_section_id, display_number, question_id, question_version_id,
        stimulus_id, option_order_json, points_bp, negative_points_bp,
        is_flagged, created_at_utc
      ) VALUES (
        public.pb_gen_id('ati_'), v_new_att_id, v_eid, v_ver.exam_version_id,
        v_sec.exam_section_id, v_disp_no, v_it.question_id, v_it.question_version_id,
        coalesce(v_qv_stim, ''), to_jsonb(coalesce(v_final_opts, ARRAY[]::text[])),
        coalesce(v_it.points_bp, 100), coalesce(v_it.negative_points_bp, 0),
        false, v_now
      );
      v_disp_no := v_disp_no + 1;
    END LOOP;
  END LOOP;

  RETURN public.pb_ok(jsonb_build_object('resumed', false, 'attempt', to_jsonb(v_att)));
END;
$function$;

GRANT EXECUTE ON FUNCTION public.pb_student_start_exam_attempt(text, text, text, boolean) TO anon, authenticated;

-- ---------------------------------------------------------------------------
-- 7. Authoritative Server-Side Answer Save RPC (High #1, High #4, Medium #5)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.pb_student_save_attempt_responses(
  p_session_token text,
  p_attempt_id text,
  p_lease_token text DEFAULT '',
  p_force_takeover boolean DEFAULT false,
  p_items_json jsonb DEFAULT '[]'::jsonb,
  p_client_revision_no integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_auth jsonb;
  v_uid text;
  v_role text;
  v_aid text := trim(coalesce(p_attempt_id, ''));
  v_req_lease text := trim(coalesce(p_lease_token, ''));
  v_now timestamptz := now();
  v_att public.exam_attempts%ROWTYPE;
  v_active_lease text;
  v_next_rev integer;
  v_elem jsonb;
  v_ati_id text;
  v_ati public.attempt_items%ROWTYPE;
  v_qtype text;
  v_rpay jsonb;
  v_is_ans boolean;
  v_cli_rev integer;
  v_cur public.attempt_responses%ROWTYPE;
  v_allow_overwrite boolean;
  v_ans_cnt integer;
  v_statuses jsonb := '[]'::jsonb;
  v_final_is_ans boolean;
BEGIN
  v_auth := public.pb_validate_session(p_session_token, ARRAY['STUDENT', 'ADMIN']);
  IF coalesce((v_auth->>'ok')::boolean, false) = false THEN RETURN v_auth; END IF;
  v_uid := coalesce(v_auth->'data'->>'userId', '');
  v_role := upper(coalesce(v_auth->'data'->>'role', 'STUDENT'));
  PERFORM set_config('app.pb_trusted_rpc', '1', true);

  SELECT * INTO v_att FROM public.exam_attempts WHERE attempt_id = v_aid FOR UPDATE;
  IF v_att.attempt_id IS NULL THEN
    RETURN public.pb_err('ERR_NOT_FOUND', 'Examination attempt not found.');
  END IF;
  IF v_att.student_user_id <> v_uid THEN
    RETURN public.pb_err('ERR_FORBIDDEN_RESOURCE', 'Access denied: This attempt belongs to another user.');
  END IF;
  IF v_att.attempt_status <> 'IN_PROGRESS' THEN
    RETURN public.pb_err('ERR_CONFLICT_VERSION', 'Attempt is no longer IN_PROGRESS (' || coalesce(v_att.attempt_status, '') || ').');
  END IF;

  -- High #1: Server-side grace deadline enforcement
  IF v_att.grace_deadline_utc IS NOT NULL AND v_now > v_att.grace_deadline_utc THEN
    PERFORM public.pb_student_finalize_and_grade_attempt(p_session_token, v_att.attempt_id, 'INITIAL_AUTO_GRADE');
    RETURN public.pb_err('ERR_EXAM_DEADLINE_EXPIRED', 'Examination time has expired. Your saved answers have been submitted.');
  END IF;

  -- High #4: Server-side copy-policy suspension enforcement
  IF coalesce(v_att.copy_policy_enabled_snapshot, false)
     AND v_att.suspension_until_utc IS NOT NULL
     AND v_now < v_att.suspension_until_utc THEN
    RETURN public.pb_err('ERR_FORBIDDEN_RESOURCE', 'Interaction temporarily suspended under copy-restriction policy.');
  END IF;

  -- Medium #5: Server-side active exam lease enforcement (rejects missing or mismatched lease)
  v_active_lease := trim(coalesce(v_att.active_lease_token, ''));
  IF v_active_lease <> '' AND (v_req_lease = '' OR v_req_lease <> v_active_lease) THEN
    IF coalesce(p_force_takeover, false) THEN
      v_active_lease := public.pb_gen_id('lse_');
      UPDATE public.exam_attempts
      SET active_lease_token = v_active_lease, updated_at_utc = v_now
      WHERE attempt_id = v_att.attempt_id;
    ELSE
      RETURN public.pb_err(
        'ERR_EXAM_LEASE_CONFLICT',
        'This examination attempt is active in another tab or device. Take over this session or return to the active tab.'
      );
    END IF;
  END IF;

  v_next_rev := coalesce(v_att.latest_revision_no, 0) + 1;

  IF p_items_json IS NOT NULL AND jsonb_typeof(p_items_json) = 'array' THEN
    FOR v_elem IN SELECT value FROM jsonb_array_elements(p_items_json) LOOP
      v_ati_id := trim(coalesce(v_elem->>'attemptItemId', ''));
      IF v_ati_id = '' THEN CONTINUE; END IF;

      SELECT * INTO v_ati
      FROM public.attempt_items
      WHERE attempt_item_id = v_ati_id AND attempt_id = v_att.attempt_id
      LIMIT 1;
      IF v_ati.attempt_item_id IS NULL THEN CONTINUE; END IF;

      SELECT upper(coalesce(qv.question_type, 'SINGLE_CHOICE')) INTO v_qtype
      FROM public.question_versions qv
      WHERE qv.question_version_id = v_ati.question_version_id
      LIMIT 1;

      v_rpay := CASE
        WHEN v_elem->'responsePayload' IS NOT NULL AND jsonb_typeof(v_elem->'responsePayload') = 'object'
          THEN v_elem->'responsePayload'
        ELSE '{}'::jsonb
      END;

      v_is_ans := false;
      IF v_qtype IN ('SINGLE_CHOICE', 'TRUE_FALSE') THEN
        v_is_ans := trim(coalesce(v_rpay->>'selectedOptionId', '')) <> ''
          OR trim(coalesce(v_rpay->>'selectedOptionKey', '')) <> '';
      ELSIF v_qtype = 'MULTIPLE_SELECT' THEN
        v_is_ans := jsonb_typeof(v_rpay->'selectedOptionIds') = 'array'
          AND jsonb_array_length(v_rpay->'selectedOptionIds') > 0;
      ELSIF v_qtype = 'COMPLEX_MULTIPLE_CHOICE' THEN
        v_is_ans := jsonb_typeof(v_rpay->'statementDecisions') = 'object'
          AND EXISTS (
            SELECT 1 FROM jsonb_each_text(v_rpay->'statementDecisions') kv
            WHERE upper(trim(coalesce(kv.value, ''))) IN ('YES', 'NO', 'TRUE', 'FALSE', '1', '2')
          );
      ELSIF v_qtype = 'NUMERIC_RESPONSE' THEN
        v_is_ans := trim(coalesce(v_rpay->>'numericText', '')) <> '';
      ELSE
        v_is_ans := trim(coalesce(v_rpay->>'textResponse', '')) <> '';
      END IF;

      v_cli_rev := CASE
        WHEN (v_elem->>'clientRevisionNo') ~ '^\d+$' THEN (v_elem->>'clientRevisionNo')::integer
        WHEN p_client_revision_no IS NOT NULL THEN p_client_revision_no
        ELSE v_next_rev
      END;

      SELECT * INTO v_cur
      FROM public.attempt_responses
      WHERE attempt_id = v_att.attempt_id AND attempt_item_id = v_ati_id
      LIMIT 1;

      IF v_cur.response_id IS NOT NULL THEN
        IF upper(coalesce(v_cur.grading_source, 'UNGRADED')) <> 'UNGRADED' THEN
          RETURN public.pb_err('ERR_FORBIDDEN_RESOURCE', 'Graded responses cannot be modified.');
        END IF;
        v_allow_overwrite := v_cli_rev > coalesce(v_cur.client_revision_no, 0)
          OR (v_cli_rev = coalesce(v_cur.client_revision_no, 0) AND (v_is_ans OR NOT coalesce(v_cur.is_answered, false)));
        IF v_allow_overwrite THEN
          UPDATE public.attempt_responses SET
            response_payload_json = v_rpay,
            is_answered = v_is_ans,
            client_revision_no = v_cli_rev,
            server_revision_no = v_next_rev,
            grading_source = 'UNGRADED',
            awarded_points_bp = 0,
            correctness_state = 'UNGRADED',
            saved_at_utc = v_now,
            updated_at_utc = v_now,
            version = coalesce(version, 1) + 1
          WHERE response_id = v_cur.response_id;
          v_final_is_ans := v_is_ans;
        ELSE
          v_final_is_ans := coalesce(v_cur.is_answered, false);
        END IF;
      ELSE
        INSERT INTO public.attempt_responses (
          response_id, attempt_id, attempt_item_id, question_version_id, student_user_id,
          response_payload_json, is_answered, client_revision_no, server_revision_no,
          saved_at_utc, grading_source, awarded_points_bp, max_points_bp,
          correctness_state, created_at_utc, updated_at_utc, version
        ) VALUES (
          public.pb_gen_id('atr_'), v_att.attempt_id, v_ati_id, v_ati.question_version_id, v_uid,
          v_rpay, v_is_ans, v_cli_rev, v_next_rev,
          v_now, 'UNGRADED', 0, coalesce(v_ati.points_bp, 100),
          'UNGRADED', v_now, v_now, 1
        );
        v_final_is_ans := v_is_ans;
      END IF;

      v_statuses := v_statuses || jsonb_build_array(jsonb_build_object(
        'attemptItemId', v_ati_id,
        'clientRevisionNo', v_cli_rev,
        'serverRevisionNo', v_next_rev,
        'isAnswered', v_final_is_ans,
        'savedAtUtc', to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      ));
    END LOOP;
  END IF;

  SELECT count(*)::integer INTO v_ans_cnt
  FROM public.attempt_responses
  WHERE attempt_id = v_att.attempt_id AND coalesce(is_answered, false) = true;

  UPDATE public.exam_attempts
  SET latest_revision_no = v_next_rev,
      last_saved_at_utc = v_now,
      answered_count = v_ans_cnt,
      updated_at_utc = v_now
  WHERE attempt_id = v_att.attempt_id;

  RETURN public.pb_ok(jsonb_build_object(
    'saved', true,
    'attemptId', v_att.attempt_id,
    'leaseToken', v_active_lease,
    'serverRevisionNo', v_next_rev,
    'answeredCount', v_ans_cnt,
    'serverNowUtc', to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'savedAtUtc', to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'itemSaveStatuses', v_statuses
  ));
END;
$function$;

GRANT EXECUTE ON FUNCTION public.pb_student_save_attempt_responses(text, text, text, boolean, jsonb, integer) TO anon, authenticated;

-- ---------------------------------------------------------------------------
-- 8. Authoritative Server-Side Flag Save RPC (High #1, #4, Medium #5, #9)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.pb_student_save_attempt_flags(
  p_session_token text,
  p_attempt_id text,
  p_lease_token text DEFAULT '',
  p_force_takeover boolean DEFAULT false,
  p_flags_json jsonb DEFAULT '[]'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_auth jsonb;
  v_uid text;
  v_aid text := trim(coalesce(p_attempt_id, ''));
  v_req_lease text := trim(coalesce(p_lease_token, ''));
  v_now timestamptz := now();
  v_att public.exam_attempts%ROWTYPE;
  v_active_lease text;
  v_elem jsonb;
  v_ati_id text;
  v_flag_cnt integer;
BEGIN
  v_auth := public.pb_validate_session(p_session_token, ARRAY['STUDENT', 'ADMIN']);
  IF coalesce((v_auth->>'ok')::boolean, false) = false THEN RETURN v_auth; END IF;
  v_uid := coalesce(v_auth->'data'->>'userId', '');
  PERFORM set_config('app.pb_trusted_rpc', '1', true);

  SELECT * INTO v_att FROM public.exam_attempts WHERE attempt_id = v_aid FOR UPDATE;
  IF v_att.attempt_id IS NULL THEN
    RETURN public.pb_err('ERR_NOT_FOUND', 'Examination attempt not found.');
  END IF;
  IF v_att.student_user_id <> v_uid THEN
    RETURN public.pb_err('ERR_FORBIDDEN_RESOURCE', 'Access denied.');
  END IF;
  IF v_att.attempt_status <> 'IN_PROGRESS' THEN
    RETURN public.pb_err('ERR_CONFLICT_VERSION', 'Attempt is no longer IN_PROGRESS.');
  END IF;

  -- Medium #9 & High #1: Expire timed-out attempts on flag saves too
  IF v_att.grace_deadline_utc IS NOT NULL AND v_now > v_att.grace_deadline_utc THEN
    PERFORM public.pb_student_finalize_and_grade_attempt(p_session_token, v_att.attempt_id, 'INITIAL_AUTO_GRADE');
    RETURN public.pb_err('ERR_EXAM_DEADLINE_EXPIRED', 'Examination time has expired. Your saved answers have been submitted.');
  END IF;

  -- High #4: Copy suspension check
  IF coalesce(v_att.copy_policy_enabled_snapshot, false)
     AND v_att.suspension_until_utc IS NOT NULL
     AND v_now < v_att.suspension_until_utc THEN
    RETURN public.pb_err('ERR_FORBIDDEN_RESOURCE', 'Interaction temporarily suspended under copy-restriction policy.');
  END IF;

  -- Medium #5: Active lease check
  v_active_lease := trim(coalesce(v_att.active_lease_token, ''));
  IF v_active_lease <> '' AND (v_req_lease = '' OR v_req_lease <> v_active_lease) THEN
    IF coalesce(p_force_takeover, false) THEN
      v_active_lease := public.pb_gen_id('lse_');
      UPDATE public.exam_attempts
      SET active_lease_token = v_active_lease, updated_at_utc = v_now
      WHERE attempt_id = v_att.attempt_id;
    ELSE
      RETURN public.pb_err('ERR_EXAM_LEASE_CONFLICT', 'This examination attempt is active in another tab or device.');
    END IF;
  END IF;

  IF p_flags_json IS NOT NULL AND jsonb_typeof(p_flags_json) = 'array' THEN
    FOR v_elem IN SELECT value FROM jsonb_array_elements(p_flags_json) LOOP
      v_ati_id := trim(coalesce(v_elem->>'attemptItemId', ''));
      IF v_ati_id = '' THEN CONTINUE; END IF;
      UPDATE public.attempt_items
      SET is_flagged = coalesce((v_elem->>'isFlagged')::boolean, false),
          flag_updated_at_utc = v_now
      WHERE attempt_item_id = v_ati_id
        AND attempt_id = v_att.attempt_id;
    END LOOP;
  END IF;

  SELECT count(*)::integer INTO v_flag_cnt
  FROM public.attempt_items
  WHERE attempt_id = v_att.attempt_id AND coalesce(is_flagged, false) = true;

  UPDATE public.exam_attempts
  SET flagged_count = v_flag_cnt, updated_at_utc = v_now
  WHERE attempt_id = v_att.attempt_id;

  RETURN public.pb_ok(jsonb_build_object(
    'saved', true,
    'flaggedCount', v_flag_cnt,
    'leaseToken', v_active_lease
  ));
END;
$function$;

GRANT EXECUTE ON FUNCTION public.pb_student_save_attempt_flags(text, text, text, boolean, jsonb) TO anon, authenticated;

-- ---------------------------------------------------------------------------
-- 9. Lock direct student table mutations to server RPCs (RLS) + harden triggers
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Allow frontend INSERT" ON public.exam_attempts;
CREATE POLICY "Allow frontend INSERT"
  ON public.exam_attempts
  FOR INSERT
  TO anon, authenticated
  WITH CHECK (((SELECT public.pb_rls_role()) = 'ADMIN'));

DROP POLICY IF EXISTS "Allow frontend INSERT" ON public.attempt_items;
CREATE POLICY "Allow frontend INSERT"
  ON public.attempt_items
  FOR INSERT
  TO anon, authenticated
  WITH CHECK (((SELECT public.pb_rls_role()) = 'ADMIN'));

DROP POLICY IF EXISTS "Allow frontend UPDATE" ON public.attempt_items;
CREATE POLICY "Allow frontend UPDATE"
  ON public.attempt_items
  FOR UPDATE
  TO anon, authenticated
  USING (((SELECT public.pb_rls_role()) = 'ADMIN'))
  WITH CHECK (((SELECT public.pb_rls_role()) = 'ADMIN'));

DROP POLICY IF EXISTS "Allow frontend INSERT" ON public.attempt_responses;
CREATE POLICY "Allow frontend INSERT"
  ON public.attempt_responses
  FOR INSERT
  TO anon, authenticated
  WITH CHECK (((SELECT public.pb_rls_role()) = 'ADMIN'));

DROP POLICY IF EXISTS "Allow frontend UPDATE" ON public.attempt_responses;
CREATE POLICY "Allow frontend UPDATE"
  ON public.attempt_responses
  FOR UPDATE
  TO anon, authenticated
  USING (((SELECT public.pb_rls_role()) = 'ADMIN'))
  WITH CHECK (((SELECT public.pb_rls_role()) = 'ADMIN'));

-- Defense-in-depth hardening of all 3 student triggers
CREATE OR REPLACE FUNCTION public.pb_guard_exam_attempts_student()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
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
  v_next_att_num integer;
  v_has_in_prog boolean;
  v_eff_dead timestamptz;
  v_grace_dead timestamptz;
  v_ac_mode text;
  v_copy_enabled boolean;
  v_max_copy_warn integer;
BEGIN
  IF current_setting('app.pb_trusted_rpc', true) = '1' THEN RETURN NEW; END IF;
  v_role := public.pb_rls_role();
  IF v_role IS NULL OR v_role = 'ADMIN' THEN RETURN NEW; END IF;
  v_uid := public.pb_rls_user_id();

  IF TG_OP = 'INSERT' THEN
    IF NEW.student_user_id <> v_uid THEN RAISE EXCEPTION 'Forbidden: student_user_id mismatch.'; END IF;
    SELECT * INTO v_ex FROM public.exam_sets WHERE exam_set_id = NEW.exam_set_id LIMIT 1;
    IF v_ex.exam_set_id IS NULL OR upper(coalesce(v_ex.status, '')) <> 'PUBLISHED' THEN RAISE EXCEPTION 'Examination is not open for new attempts.'; END IF;
    IF NOT public.pb_student_can_access_exam(v_uid, v_ex.exam_set_id) THEN RAISE EXCEPTION 'Access denied: examination not assigned to this student.'; END IF;
    IF NOT public.pb_student_meets_exam_prerequisites(v_uid, v_ex.exam_set_id) THEN RAISE EXCEPTION 'Required prerequisite video lessons have not been completed.'; END IF;
    IF coalesce(NEW.exam_version_id, '') <> coalesce(v_ex.active_exam_version_id, '') THEN RAISE EXCEPTION 'Invalid exam version for new attempt.'; END IF;
    SELECT * INTO v_ver FROM public.exam_versions WHERE exam_version_id = v_ex.active_exam_version_id LIMIT 1;
    SELECT * INTO v_asg FROM public.exam_assignments
    WHERE exam_set_id = v_ex.exam_set_id AND upper(coalesce(target_type, '')) = 'STUDENT' AND student_user_id = v_uid AND upper(coalesce(assignment_status, '')) = 'ASSIGNED'
    ORDER BY updated_at_utc DESC NULLS LAST LIMIT 1;

    v_eff_open := coalesce(v_asg.open_at_override_utc, v_ex.open_at_utc);
    v_eff_close := coalesce(v_asg.override_deadline_utc, v_ex.close_at_utc);
    IF v_eff_open IS NOT NULL AND v_eff_open > v_now THEN RAISE EXCEPTION 'Examination has not opened yet.'; END IF;
    IF v_eff_close IS NOT NULL AND v_eff_close <= v_now THEN RAISE EXCEPTION 'Examination window has closed.'; END IF;

    SELECT EXISTS (SELECT 1 FROM public.exam_attempts WHERE exam_set_id = v_ex.exam_set_id AND student_user_id = v_uid AND attempt_status = 'IN_PROGRESS') INTO v_has_in_prog;
    IF v_has_in_prog THEN RAISE EXCEPTION 'An active in-progress attempt already exists for this examination.'; END IF;

    v_eff_max := CASE WHEN coalesce(v_ex.max_attempts, 0) = 0 THEN 0 ELSE coalesce(v_ex.max_attempts, 0) + coalesce(v_asg.extra_attempts_granted, 0) END;
    IF v_eff_max > 0 THEN
      SELECT count(*)::integer INTO v_used_cnt FROM public.exam_attempts
      WHERE exam_set_id = v_ex.exam_set_id AND student_user_id = v_uid AND attempt_status <> 'INVALIDATED' AND NOT coalesce(invalidation_overturned, false);
      IF v_used_cnt >= v_eff_max THEN RAISE EXCEPTION 'Maximum allowed examination attempts reached.'; END IF;
    END IF;

    v_eff_dur := CASE WHEN coalesce(v_ex.duration_minutes, 0) > 0 THEN v_ex.duration_minutes + coalesce(v_asg.extra_time_minutes, 0) ELSE 0 END;
    v_eff_dead := CASE WHEN v_eff_dur > 0 THEN v_now + make_interval(mins => v_eff_dur) ELSE NULL END;
    IF v_eff_dead IS NOT NULL AND v_eff_close IS NOT NULL AND v_eff_close < v_eff_dead THEN v_eff_dead := v_eff_close; END IF;
    v_grace_dead := CASE WHEN v_eff_dead IS NOT NULL THEN v_eff_dead + make_interval(secs => GREATEST(0, coalesce(v_ex.grace_seconds, 15))) ELSE NULL END;

    v_ac_mode := upper(trim(coalesce(v_asg.copy_policy_accommodation_mode, '')));
    v_copy_enabled := coalesce(v_ex.copy_policy_enabled, false) AND upper(coalesce(v_ex.exam_mode, '')) <> 'PRACTICE' AND v_ac_mode <> 'COPY_POLICY_EXEMPT';
    v_max_copy_warn := CASE WHEN v_ac_mode = 'CUSTOM_THRESHOLD' AND coalesce(v_asg.custom_max_copy_warnings, 0) > 0 THEN v_asg.custom_max_copy_warnings ELSE GREATEST(1, coalesce(v_ex.max_copy_warnings, 3)) END;

    IF v_copy_enabled AND NEW.policy_acknowledged_at_utc IS NULL THEN
      RAISE EXCEPTION 'Copy-restriction policy acknowledgment is required before starting.';
    END IF;

    SELECT coalesce(max(attempt_number), 0) + 1 INTO v_next_att_num
    FROM public.exam_attempts
    WHERE student_user_id = v_uid AND exam_set_id = v_ex.exam_set_id;

    NEW.attempt_number := v_next_att_num;
    NEW.idempotency_key := left(trim(coalesce(NEW.idempotency_key, '')), 64);
    NEW.course_id := coalesce(v_ex.course_id, '');
    NEW.attempt_status := 'IN_PROGRESS'; NEW.grading_status := 'NOT_GRADED'; NEW.publication_status := 'UNPUBLISHED'; NEW.explanation_status := 'WITHHELD';
    NEW.started_at_utc := v_now; NEW.effective_deadline_utc := v_eff_dead; NEW.grace_deadline_utc := v_grace_dead;
    NEW.submitted_at_utc := NULL; NEW.time_used_seconds := 0;
    NEW.latest_revision_no := 0; NEW.answered_count := 0; NEW.flagged_count := 0;
    NEW.auto_score_bp := 0; NEW.manual_score_bp := 0; NEW.total_score_bp := 0; NEW.max_score_bp := coalesce(v_ver.max_points_bp, 0);
    NEW.percentage_bp := 0; NEW.passed_flag := false; NEW.current_result_revision_id := '';
    NEW.copy_policy_enabled_snapshot := v_copy_enabled; NEW.copy_policy_version_snapshot := coalesce(v_ex.copy_policy_version, '1.0');
    NEW.max_copy_warnings_snapshot := v_max_copy_warn; NEW.copy_suspension_seconds_snapshot := GREATEST(1, coalesce(v_ex.copy_suspension_seconds, 5));
    NEW.max_invalidations_lock_snapshot := GREATEST(1, coalesce(v_ex.max_integrity_invalidations_before_lock, 3));
    NEW.policy_acknowledged_at_utc := CASE WHEN v_copy_enabled THEN v_now ELSE NULL END;
    NEW.copy_warning_count := 0; NEW.off_screen_warning_count := 0; NEW.suspension_until_utc := NULL;
    NEW.invalidation_reason_code := ''; NEW.invalidated_at_utc := NULL; NEW.invalidation_overturned := false;
    NEW.invalidation_overturned_at_utc := NULL; NEW.invalidation_overturned_by_user_id := ''; NEW.invalidation_review_reason := '';
    RETURN NEW;
  END IF;

  IF OLD.attempt_status <> 'IN_PROGRESS' THEN RAISE EXCEPTION 'Forbidden: finalized examination attempts cannot be modified by students.'; END IF;
  IF NEW.attempt_status NOT IN ('IN_PROGRESS', 'SUBMITTED', 'EXPIRED_SUBMITTED', 'INVALIDATED_COPY_POLICY') THEN RAISE EXCEPTION 'Forbidden attempt status transition.'; END IF;

  IF OLD.grace_deadline_utc IS NOT NULL AND v_now > OLD.grace_deadline_utc THEN
    IF NEW.attempt_status = 'IN_PROGRESS' THEN
      RAISE EXCEPTION 'Examination grace deadline has expired.';
    END IF;
    IF NEW.attempt_status = 'SUBMITTED' THEN
      NEW.attempt_status := 'EXPIRED_SUBMITTED';
    END IF;
  END IF;

  IF NEW.student_user_id IS DISTINCT FROM OLD.student_user_id OR NEW.exam_set_id IS DISTINCT FROM OLD.exam_set_id
     OR NEW.exam_version_id IS DISTINCT FROM OLD.exam_version_id OR NEW.course_id IS DISTINCT FROM OLD.course_id
     OR NEW.attempt_number IS DISTINCT FROM OLD.attempt_number OR NEW.started_at_utc IS DISTINCT FROM OLD.started_at_utc
     OR NEW.effective_deadline_utc IS DISTINCT FROM OLD.effective_deadline_utc OR NEW.grace_deadline_utc IS DISTINCT FROM OLD.grace_deadline_utc
     OR NEW.grading_status IS DISTINCT FROM OLD.grading_status OR NEW.publication_status IS DISTINCT FROM OLD.publication_status
     OR NEW.explanation_status IS DISTINCT FROM OLD.explanation_status OR NEW.auto_score_bp IS DISTINCT FROM OLD.auto_score_bp
     OR NEW.manual_score_bp IS DISTINCT FROM OLD.manual_score_bp OR NEW.total_score_bp IS DISTINCT FROM OLD.total_score_bp
     OR NEW.max_score_bp IS DISTINCT FROM OLD.max_score_bp OR NEW.percentage_bp IS DISTINCT FROM OLD.percentage_bp
     OR NEW.passed_flag IS DISTINCT FROM OLD.passed_flag OR NEW.current_result_revision_id IS DISTINCT FROM OLD.current_result_revision_id
     OR NEW.copy_policy_enabled_snapshot IS DISTINCT FROM OLD.copy_policy_enabled_snapshot
     OR NEW.copy_policy_version_snapshot IS DISTINCT FROM OLD.copy_policy_version_snapshot
     OR NEW.max_copy_warnings_snapshot IS DISTINCT FROM OLD.max_copy_warnings_snapshot
     OR NEW.copy_suspension_seconds_snapshot IS DISTINCT FROM OLD.copy_suspension_seconds_snapshot
     OR NEW.max_invalidations_lock_snapshot IS DISTINCT FROM OLD.max_invalidations_lock_snapshot
     OR NEW.policy_acknowledged_at_utc IS DISTINCT FROM OLD.policy_acknowledged_at_utc
     OR NEW.invalidation_overturned IS DISTINCT FROM OLD.invalidation_overturned
     OR NEW.invalidation_overturned_at_utc IS DISTINCT FROM OLD.invalidation_overturned_at_utc
     OR NEW.invalidation_overturned_by_user_id IS DISTINCT FROM OLD.invalidation_overturned_by_user_id
     OR NEW.invalidation_review_reason IS DISTINCT FROM OLD.invalidation_review_reason THEN
    RAISE EXCEPTION 'Forbidden: immutable examination attempt fields cannot be altered by students.';
  END IF;

  IF coalesce(NEW.copy_warning_count, 0) < coalesce(OLD.copy_warning_count, 0) OR coalesce(NEW.off_screen_warning_count, 0) < coalesce(OLD.off_screen_warning_count, 0) THEN
    RAISE EXCEPTION 'Forbidden: integrity warning counters cannot be reduced.';
  END IF;
  IF NEW.attempt_status <> 'INVALIDATED_COPY_POLICY' AND OLD.suspension_until_utc IS NOT NULL AND (NEW.suspension_until_utc IS NULL OR NEW.suspension_until_utc < OLD.suspension_until_utc) THEN
    RAISE EXCEPTION 'Forbidden: active suspension window cannot be shortened.';
  END IF;

  IF NEW.attempt_status IN ('SUBMITTED', 'EXPIRED_SUBMITTED') THEN
    NEW.submitted_at_utc := CASE
      WHEN OLD.grace_deadline_utc IS NOT NULL THEN LEAST(coalesce(OLD.submitted_at_utc, v_now), OLD.grace_deadline_utc)
      ELSE coalesce(OLD.submitted_at_utc, v_now)
    END;
    NEW.time_used_seconds := GREATEST(0, round(extract(epoch FROM (NEW.submitted_at_utc - coalesce(OLD.started_at_utc, NEW.submitted_at_utc))))::integer);
    NEW.active_lease_token := '';
  ELSIF NEW.attempt_status = 'INVALIDATED_COPY_POLICY' THEN
    NEW.invalidated_at_utc := v_now;
    NEW.invalidation_reason_code := 'COPY_POLICY_LIMIT_EXCEEDED';
    NEW.active_lease_token := '';
  ELSE
    NEW.submitted_at_utc := OLD.submitted_at_utc; NEW.time_used_seconds := OLD.time_used_seconds;
    NEW.invalidation_reason_code := OLD.invalidation_reason_code; NEW.invalidated_at_utc := OLD.invalidated_at_utc;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.pb_guard_attempt_items_student()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_role text;
  v_att public.exam_attempts%ROWTYPE;
BEGIN
  IF current_setting('app.pb_trusted_rpc', true) = '1' THEN RETURN NEW; END IF;
  v_role := public.pb_rls_role();
  IF v_role IS NULL OR v_role = 'ADMIN' THEN RETURN NEW; END IF;
  SELECT * INTO v_att FROM public.exam_attempts WHERE attempt_id = NEW.attempt_id LIMIT 1;
  IF v_att.attempt_id IS NULL OR v_att.attempt_status <> 'IN_PROGRESS' THEN
    RAISE EXCEPTION 'Forbidden: attempt items can only be modified while attempt is IN_PROGRESS.';
  END IF;
  IF v_att.grace_deadline_utc IS NOT NULL AND now() > v_att.grace_deadline_utc THEN
    RAISE EXCEPTION 'Examination grace deadline has expired.';
  END IF;
  IF coalesce(v_att.copy_policy_enabled_snapshot, false) AND v_att.suspension_until_utc IS NOT NULL AND now() < v_att.suspension_until_utc THEN
    RAISE EXCEPTION 'Interaction temporarily suspended under copy-restriction policy.';
  END IF;
  IF TG_OP = 'INSERT' THEN
    RAISE EXCEPTION 'Forbidden: attempt items must be generated server-side.';
  END IF;
  IF NEW.attempt_item_id IS DISTINCT FROM OLD.attempt_item_id OR NEW.attempt_id IS DISTINCT FROM OLD.attempt_id
     OR NEW.exam_set_id IS DISTINCT FROM OLD.exam_set_id OR NEW.exam_version_id IS DISTINCT FROM OLD.exam_version_id
     OR NEW.exam_section_id IS DISTINCT FROM OLD.exam_section_id OR NEW.display_number IS DISTINCT FROM OLD.display_number
     OR NEW.question_id IS DISTINCT FROM OLD.question_id OR NEW.question_version_id IS DISTINCT FROM OLD.question_version_id
     OR NEW.stimulus_id IS DISTINCT FROM OLD.stimulus_id OR NEW.option_order_json IS DISTINCT FROM OLD.option_order_json
     OR NEW.points_bp IS DISTINCT FROM OLD.points_bp OR NEW.negative_points_bp IS DISTINCT FROM OLD.negative_points_bp THEN
    RAISE EXCEPTION 'Forbidden: only flag status may be updated on attempt items.';
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.pb_guard_attempt_responses_student()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_role text;
  v_att public.exam_attempts%ROWTYPE;
BEGIN
  IF current_setting('app.pb_trusted_rpc', true) = '1' THEN RETURN NEW; END IF;
  v_role := public.pb_rls_role();
  IF v_role IS NULL OR v_role = 'ADMIN' THEN RETURN NEW; END IF;
  SELECT * INTO v_att FROM public.exam_attempts WHERE attempt_id = NEW.attempt_id LIMIT 1;
  IF v_att.attempt_id IS NULL OR v_att.attempt_status <> 'IN_PROGRESS' THEN
    RAISE EXCEPTION 'Forbidden: responses can only be saved while attempt is IN_PROGRESS.';
  END IF;
  IF v_att.grace_deadline_utc IS NOT NULL AND now() > v_att.grace_deadline_utc THEN
    RAISE EXCEPTION 'Examination grace deadline has expired.';
  END IF;
  IF coalesce(v_att.copy_policy_enabled_snapshot, false) AND v_att.suspension_until_utc IS NOT NULL AND now() < v_att.suspension_until_utc THEN
    RAISE EXCEPTION 'Interaction temporarily suspended under copy-restriction policy.';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF upper(coalesce(OLD.grading_source, 'UNGRADED')) <> 'UNGRADED' THEN
      RAISE EXCEPTION 'Forbidden: graded responses cannot be modified by students.';
    END IF;
    IF NEW.attempt_id IS DISTINCT FROM OLD.attempt_id OR NEW.attempt_item_id IS DISTINCT FROM OLD.attempt_item_id
       OR NEW.question_version_id IS DISTINCT FROM OLD.question_version_id OR NEW.student_user_id IS DISTINCT FROM OLD.student_user_id
       OR NEW.max_points_bp IS DISTINCT FROM OLD.max_points_bp THEN
      RAISE EXCEPTION 'Forbidden: immutable response fields cannot be altered.';
    END IF;
  END IF;
  NEW.grading_source := 'UNGRADED'; NEW.awarded_points_bp := 0; NEW.correctness_state := 'UNGRADED';
  NEW.instructor_feedback := ''; NEW.graded_by_user_id := ''; NEW.graded_at_utc := NULL;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.pb_guard_exam_attempts_student() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pb_guard_attempt_items_student() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pb_guard_attempt_responses_student() FROM PUBLIC, anon, authenticated;

NOTIFY pgrst, 'reload schema';
