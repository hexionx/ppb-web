-- ============================================================================
-- Atomic Manual Grading, Optimistic Version Locking & Safe Batch Publication
-- Project: hexionx/ppb-web
-- Migration: 20261229_atomic_grading_and_publish.sql
--
-- Fixes:
--   1. Interrupted manual grading can no longer leave contradictory published
--      scores: response updates, result revision insert, and exam_attempts
--      totals/release updates run inside a single atomic transaction.
--   2. Stale manual grades can no longer overwrite newer ones: exam_attempts
--      is locked FOR UPDATE, expected version is checked under the lock, and
--      exam_attempts.version is incremented on every grading/attempt change.
--   3. Batch score/explanation publication atomically skips attempts still
--      pending manual review (grading_status not GRADED/REGRADED or any
--      response in MANUAL_REVIEW_PENDING), increments revision_no properly,
--      and reports skippedPendingCount + skippedAttemptIds.
-- ============================================================================

-- 1. Atomic manual grading with row-locked optimistic concurrency check
CREATE OR REPLACE FUNCTION public.pb_admin_save_manual_grading_atomic(
  p_session_token text,
  p_attempt_id text,
  p_expected_version integer,
  p_grades jsonb,
  p_publish_now boolean DEFAULT false,
  p_release_explanations_now boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_auth jsonb;
  v_admin_id text;
  v_att public.exam_attempts%ROWTYPE;
  v_ex public.exam_sets%ROWTYPE;
  v_now timestamptz := now();
  v_elem jsonb;
  v_item_id text;
  v_raw_bp text;
  v_aw_bp integer;
  v_fb text;
  v_seen_ids text[] := ARRAY[]::text[];
  v_ati public.attempt_items%ROWTYPE;
  v_old_resp public.attempt_responses%ROWTYPE;
  v_item_max_bp integer;
  v_changes jsonb := '[]'::jsonb;
  v_chg jsonb;
  v_corr_state text;
  v_pending boolean := false;
  v_manual_bp integer := 0;
  v_auto_bp integer := 0;
  v_tot_bp integer := 0;
  v_max_bp integer := 100;
  v_pct_bp integer := 0;
  v_passed boolean := false;
  v_grad_status text;
  v_pub_status text;
  v_exp_status text;
  v_next_rev_no integer := 1;
  v_rev_id text;
  v_next_version integer;
BEGIN
  v_auth := public.pb_validate_session(p_session_token, ARRAY['ADMIN']);
  IF (v_auth->>'ok') IS DISTINCT FROM 'true'
     OR (v_auth#>>'{data,role}') IS DISTINCT FROM 'ADMIN' THEN
    RETURN public.pb_err('ERR_FORBIDDEN_ROLE', 'Administrator session required.');
  END IF;
  v_admin_id := coalesce(NULLIF(trim(v_auth#>>'{data,userId}'), ''), 'ADMIN');

  IF nullif(trim(coalesce(p_attempt_id, '')), '') IS NULL
     OR p_grades IS NULL
     OR jsonb_typeof(p_grades) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_grades) = 0 THEN
    RETURN public.pb_err('ERR_VALIDATION_FAILED', 'Enter at least one grade.');
  END IF;

  -- Lock the attempt row first so concurrent saves serialize and see committed version
  SELECT * INTO v_att
  FROM public.exam_attempts
  WHERE attempt_id = p_attempt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN public.pb_err('ERR_NOT_FOUND', 'Examination attempt not found.');
  END IF;

  IF v_att.attempt_status NOT IN ('SUBMITTED', 'EXPIRED_SUBMITTED') THEN
    RETURN public.pb_err('ERR_VALIDATION_FAILED', 'Only submitted attempts can be graded.');
  END IF;

  IF p_expected_version IS NOT NULL
     AND coalesce(v_att.version, 1) IS DISTINCT FROM p_expected_version THEN
    RETURN public.pb_err(
      'ERR_CONFLICT_VERSION',
      'The attempt changed while you were grading. Reopen it before saving.'
    );
  END IF;

  SELECT * INTO v_ex
  FROM public.exam_sets
  WHERE exam_set_id = v_att.exam_set_id;

  IF NOT FOUND THEN
    RETURN public.pb_err('ERR_NOT_FOUND', 'Examination set not found.');
  END IF;

  -- Phase A: Validate EVERY grade entry before performing any write
  FOR v_elem IN SELECT value FROM jsonb_array_elements(p_grades)
  LOOP
    IF jsonb_typeof(v_elem) IS DISTINCT FROM 'object' THEN
      RETURN public.pb_err('ERR_VALIDATION_FAILED', 'Invalid grade entry.');
    END IF;

    v_item_id := left(trim(coalesce(v_elem->>'attemptItemId', '')), 64);
    IF v_item_id = '' OR v_item_id = ANY(v_seen_ids) THEN
      RETURN public.pb_err('ERR_VALIDATION_FAILED', 'Unknown or duplicate question.');
    END IF;
    v_seen_ids := array_append(v_seen_ids, v_item_id);

    SELECT * INTO v_ati
    FROM public.attempt_items
    WHERE attempt_id = p_attempt_id
      AND attempt_item_id = v_item_id
    LIMIT 1;
    IF NOT FOUND THEN
      RETURN public.pb_err('ERR_VALIDATION_FAILED', 'Unknown or duplicate question.');
    END IF;

    v_raw_bp := trim(coalesce(v_elem->>'awardedPointsBp', ''));
    IF v_raw_bp = '' OR v_raw_bp !~ '^-?\d+$' THEN
      RETURN public.pb_err('ERR_VALIDATION_FAILED', 'Enter a grade with at most two decimal places.');
    END IF;
    v_aw_bp := v_raw_bp::integer;
    v_fb := left(
      trim(regexp_replace(coalesce(v_elem->>'instructorFeedback', ''), E'[\r\n\t]+', ' ', 'g')),
      2000
    );
    v_item_max_bp := CASE
      WHEN v_ati.points_bp IS NULL THEN 100
      ELSE GREATEST(0, v_ati.points_bp)
    END;

    SELECT * INTO v_old_resp
    FROM public.attempt_responses
    WHERE attempt_id = p_attempt_id
      AND attempt_item_id = v_item_id
    LIMIT 1;

    -- Skip untouched already-graded items (preserves automatic negative marks & source)
    IF FOUND
       AND v_old_resp.correctness_state IS DISTINCT FROM 'MANUAL_REVIEW_PENDING'
       AND coalesce(v_old_resp.awarded_points_bp, 0) = v_aw_bp
       AND coalesce(v_old_resp.instructor_feedback, '') = v_fb THEN
      CONTINUE;
    END IF;

    IF v_aw_bp < 0 OR v_aw_bp > v_item_max_bp THEN
      RETURN public.pb_err('ERR_VALIDATION_FAILED', 'Grade is outside the allowed range.');
    END IF;

    v_changes := v_changes || jsonb_build_array(jsonb_build_object(
      'attemptItemId', v_item_id,
      'questionVersionId', v_ati.question_version_id,
      'awardedPointsBp', v_aw_bp,
      'maxPointsBp', v_item_max_bp,
      'instructorFeedback', v_fb
    ));
  END LOOP;

  -- Refuse release if any other manual-review response remains ungraded
  IF (coalesce(p_publish_now, false) OR coalesce(p_release_explanations_now, false))
     AND EXISTS (
       SELECT 1
       FROM public.attempt_responses r
       WHERE r.attempt_id = p_attempt_id
         AND r.correctness_state = 'MANUAL_REVIEW_PENDING'
         AND NOT (r.attempt_item_id = ANY(v_seen_ids))
     ) THEN
    RETURN public.pb_err('ERR_VALIDATION_FAILED', 'Finish all manual grades before releasing results.');
  END IF;

  -- Phase B: Perform all response, revision, and attempt writes atomically
  PERFORM set_config('app.pb_trusted_rpc', '1', true);

  FOR v_chg IN SELECT value FROM jsonb_array_elements(v_changes)
  LOOP
    v_item_id := v_chg->>'attemptItemId';
    v_aw_bp := (v_chg->>'awardedPointsBp')::integer;
    v_item_max_bp := (v_chg->>'maxPointsBp')::integer;
    v_fb := coalesce(v_chg->>'instructorFeedback', '');

    SELECT * INTO v_old_resp
    FROM public.attempt_responses
    WHERE attempt_id = p_attempt_id
      AND attempt_item_id = v_item_id
    FOR UPDATE;

    IF FOUND THEN
      v_corr_state := CASE
        WHEN v_item_max_bp = 0 THEN CASE WHEN coalesce(v_old_resp.is_answered, false) THEN 'CORRECT' ELSE 'UNANSWERED' END
        WHEN v_aw_bp >= v_item_max_bp THEN 'CORRECT'
        WHEN v_aw_bp > 0 THEN 'PARTIAL'
        ELSE 'INCORRECT'
      END;

      UPDATE public.attempt_responses
      SET grading_source = 'MANUAL_INSTRUCTOR',
          awarded_points_bp = v_aw_bp,
          correctness_state = v_corr_state,
          instructor_feedback = v_fb,
          graded_by_user_id = v_admin_id,
          graded_at_utc = v_now,
          updated_at_utc = v_now,
          version = coalesce(version, 1) + 1
      WHERE response_id = v_old_resp.response_id;
    ELSE
      v_corr_state := CASE
        WHEN v_item_max_bp = 0 THEN 'UNANSWERED'
        WHEN v_aw_bp >= v_item_max_bp THEN 'CORRECT'
        WHEN v_aw_bp > 0 THEN 'PARTIAL'
        ELSE 'INCORRECT'
      END;

      INSERT INTO public.attempt_responses (
        response_id,
        attempt_id,
        attempt_item_id,
        question_version_id,
        student_user_id,
        response_payload_json,
        is_answered,
        client_revision_no,
        server_revision_no,
        saved_at_utc,
        grading_source,
        awarded_points_bp,
        max_points_bp,
        correctness_state,
        instructor_feedback,
        graded_by_user_id,
        graded_at_utc,
        created_at_utc,
        updated_at_utc,
        version
      ) VALUES (
        public.pb_gen_id('atr_'),
        p_attempt_id,
        v_item_id,
        v_chg->>'questionVersionId',
        v_att.student_user_id,
        '{}'::jsonb,
        false,
        0,
        0,
        v_now,
        'MANUAL_INSTRUCTOR',
        v_aw_bp,
        v_item_max_bp,
        v_corr_state,
        v_fb,
        v_admin_id,
        v_now,
        v_now,
        v_now,
        1
      );
    END IF;
  END LOOP;

  -- Recompute attempt totals from all committed/in-tx responses
  SELECT
    coalesce(bool_or(r.correctness_state = 'MANUAL_REVIEW_PENDING'), false),
    coalesce(sum(CASE
      WHEN r.grading_source = 'MANUAL_INSTRUCTOR' OR qv.grading_mode = 'MANUAL'
        THEN coalesce(r.awarded_points_bp, 0)
      ELSE 0
    END), 0)::integer,
    coalesce(sum(CASE
      WHEN NOT (r.grading_source = 'MANUAL_INSTRUCTOR' OR qv.grading_mode = 'MANUAL')
        THEN coalesce(r.awarded_points_bp, 0)
      ELSE 0
    END), 0)::integer
  INTO v_pending, v_manual_bp, v_auto_bp
  FROM public.attempt_responses r
  LEFT JOIN public.question_versions qv
    ON qv.question_version_id = r.question_version_id
  WHERE r.attempt_id = p_attempt_id;

  v_tot_bp := GREATEST(0, v_auto_bp + v_manual_bp);
  v_max_bp := coalesce(v_att.max_score_bp, 100);
  v_pct_bp := CASE
    WHEN v_max_bp > 0 THEN round((v_tot_bp::numeric / v_max_bp::numeric) * 10000)::integer
    ELSE 0
  END;
  v_passed := (v_pct_bp::numeric / 100.0) >= coalesce(v_ex.pass_threshold_pct, 60);
  v_grad_status := CASE WHEN v_pending THEN 'AUTO_GRADED_PENDING_MANUAL' ELSE 'GRADED' END;
  v_pub_status := CASE
    WHEN NOT v_pending AND coalesce(p_publish_now, false) THEN 'PUBLISHED'
    ELSE v_att.publication_status
  END;
  v_exp_status := CASE
    WHEN NOT v_pending AND coalesce(p_release_explanations_now, false) THEN 'RELEASED'
    ELSE v_att.explanation_status
  END;

  SELECT coalesce(max(revision_no), 0) + 1
  INTO v_next_rev_no
  FROM public.result_revisions
  WHERE attempt_id = p_attempt_id;

  v_rev_id := public.pb_gen_id('rrv_');

  INSERT INTO public.result_revisions (
    result_revision_id,
    attempt_id,
    exam_set_id,
    exam_version_id,
    student_user_id,
    revision_no,
    revision_type,
    auto_score_bp,
    manual_score_bp,
    total_score_bp,
    max_score_bp,
    percentage_bp,
    passed_flag,
    grading_status,
    publication_status,
    explanation_status,
    reason,
    actor_user_id,
    created_at_utc
  ) VALUES (
    v_rev_id,
    p_attempt_id,
    v_att.exam_set_id,
    v_att.exam_version_id,
    v_att.student_user_id,
    v_next_rev_no,
    'MANUAL_GRADING_COMPLETED',
    v_auto_bp,
    v_manual_bp,
    v_tot_bp,
    v_max_bp,
    v_pct_bp,
    v_passed,
    v_grad_status,
    v_pub_status,
    v_exp_status,
    'Instructor manual grading saved',
    v_admin_id,
    v_now
  );

  v_next_version := coalesce(v_att.version, 1) + 1;

  UPDATE public.exam_attempts
  SET grading_status = v_grad_status,
      auto_score_bp = v_auto_bp,
      manual_score_bp = v_manual_bp,
      total_score_bp = v_tot_bp,
      percentage_bp = v_pct_bp,
      passed_flag = v_passed,
      publication_status = v_pub_status,
      explanation_status = v_exp_status,
      current_result_revision_id = v_rev_id,
      version = v_next_version,
      updated_at_utc = v_now
  WHERE attempt_id = p_attempt_id;

  RETURN public.pb_ok(jsonb_build_object(
    'attemptId', p_attempt_id,
    'version', v_next_version,
    'resultRevisionId', v_rev_id,
    'revisionNo', v_next_rev_no,
    'gradingStatus', v_grad_status,
    'publicationStatus', v_pub_status,
    'explanationStatus', v_exp_status,
    'autoScoreBp', v_auto_bp,
    'manualScoreBp', v_manual_bp,
    'totalScoreBp', v_tot_bp,
    'maxScoreBp', v_max_bp,
    'percentageBp', v_pct_bp,
    'passedFlag', v_passed
  ));
END;
$$;

-- 2. Atomic batch/single result publication skipping incomplete manual reviews
CREATE OR REPLACE FUNCTION public.pb_admin_publish_results_atomic(
  p_session_token text,
  p_exam_set_id text DEFAULT '',
  p_attempt_id text DEFAULT '',
  p_publication_action text DEFAULT 'NO_CHANGE',
  p_explanation_action text DEFAULT 'NO_CHANGE',
  p_reason text DEFAULT 'Result publication update'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_auth jsonb;
  v_admin_id text;
  v_pub_act text := upper(coalesce(NULLIF(trim(p_publication_action), ''), 'NO_CHANGE'));
  v_exp_act text := upper(coalesce(NULLIF(trim(p_explanation_action), ''), 'NO_CHANGE'));
  v_reason text := left(coalesce(NULLIF(trim(p_reason), ''), 'Result publication update'), 400);
  v_exam_id text := nullif(trim(coalesce(p_exam_set_id, '')), '');
  v_att_id text := nullif(trim(coalesce(p_attempt_id, '')), '');
  v_releasing boolean := (v_pub_act = 'PUBLISH_SCORES' OR v_exp_act = 'RELEASE_EXPLANATIONS');
  v_now timestamptz := now();
  v_att public.exam_attempts%ROWTYPE;
  v_is_incomplete boolean;
  v_next_pub text;
  v_next_exp text;
  v_next_rev_no integer;
  v_rev_id text;
  v_updated integer := 0;
  v_skipped_pending integer := 0;
  v_skipped_ids text[] := ARRAY[]::text[];
  v_affected jsonb := '[]'::jsonb;
BEGIN
  v_auth := public.pb_validate_session(p_session_token, ARRAY['ADMIN']);
  IF (v_auth->>'ok') IS DISTINCT FROM 'true'
     OR (v_auth#>>'{data,role}') IS DISTINCT FROM 'ADMIN' THEN
    RETURN public.pb_err('ERR_FORBIDDEN_ROLE', 'Administrator session required.');
  END IF;
  v_admin_id := coalesce(NULLIF(trim(v_auth#>>'{data,userId}'), ''), 'ADMIN');

  PERFORM set_config('app.pb_trusted_rpc', '1', true);

  FOR v_att IN
    SELECT *
    FROM public.exam_attempts
    WHERE attempt_status IN ('SUBMITTED', 'EXPIRED_SUBMITTED')
      AND (v_att_id IS NULL OR attempt_id = v_att_id)
      AND (v_att_id IS NOT NULL OR v_exam_id IS NULL OR exam_set_id = v_exam_id)
    ORDER BY attempt_id
    FOR UPDATE
  LOOP
    v_is_incomplete :=
      (coalesce(v_att.grading_status, '') NOT IN ('GRADED', 'REGRADED'))
      OR EXISTS (
        SELECT 1
        FROM public.attempt_responses r
        WHERE r.attempt_id = v_att.attempt_id
          AND r.correctness_state = 'MANUAL_REVIEW_PENDING'
      );

    IF v_is_incomplete AND v_releasing THEN
      v_skipped_pending := v_skipped_pending + 1;
      v_skipped_ids := array_append(v_skipped_ids, v_att.attempt_id);
      CONTINUE;
    END IF;

    v_next_pub := CASE
      WHEN v_pub_act = 'PUBLISH_SCORES' THEN 'PUBLISHED'
      WHEN v_pub_act = 'WITHHOLD_SCORES' THEN 'WITHHELD'
      ELSE v_att.publication_status
    END;
    v_next_exp := CASE
      WHEN v_exp_act = 'RELEASE_EXPLANATIONS' THEN 'RELEASED'
      WHEN v_exp_act = 'WITHHOLD_EXPLANATIONS' THEN 'WITHHELD'
      ELSE v_att.explanation_status
    END;

    SELECT coalesce(max(revision_no), 0) + 1
    INTO v_next_rev_no
    FROM public.result_revisions
    WHERE attempt_id = v_att.attempt_id;

    v_rev_id := public.pb_gen_id('rrv_');

    INSERT INTO public.result_revisions (
      result_revision_id,
      attempt_id,
      exam_set_id,
      exam_version_id,
      student_user_id,
      revision_no,
      revision_type,
      auto_score_bp,
      manual_score_bp,
      total_score_bp,
      max_score_bp,
      percentage_bp,
      passed_flag,
      grading_status,
      publication_status,
      explanation_status,
      reason,
      actor_user_id,
      created_at_utc
    ) VALUES (
      v_rev_id,
      v_att.attempt_id,
      v_att.exam_set_id,
      v_att.exam_version_id,
      v_att.student_user_id,
      v_next_rev_no,
      'PUBLICATION_CHANGE',
      coalesce(v_att.auto_score_bp, 0),
      coalesce(v_att.manual_score_bp, 0),
      coalesce(v_att.total_score_bp, 0),
      coalesce(v_att.max_score_bp, 0),
      coalesce(v_att.percentage_bp, 0),
      coalesce(v_att.passed_flag, false),
      v_att.grading_status,
      v_next_pub,
      v_next_exp,
      v_reason,
      v_admin_id,
      v_now
    );

    UPDATE public.exam_attempts
    SET publication_status = v_next_pub,
        explanation_status = v_next_exp,
        current_result_revision_id = v_rev_id,
        version = coalesce(version, 1) + 1,
        updated_at_utc = v_now
    WHERE attempt_id = v_att.attempt_id;

    v_updated := v_updated + 1;
    v_affected := v_affected || jsonb_build_array(jsonb_build_object(
      'examSetId', v_att.exam_set_id,
      'studentUserId', v_att.student_user_id
    ));
  END LOOP;

  RETURN public.pb_ok(jsonb_build_object(
    'updatedCount', v_updated,
    'skippedPendingCount', v_skipped_pending,
    'skippedAttemptIds', to_jsonb(v_skipped_ids),
    'affected', v_affected
  ));
END;
$$;

-- 3. Ensure pb_admin_attempt_change also increments exam_attempts.version on updates
CREATE OR REPLACE FUNCTION public.pb_admin_attempt_change(
  p_session_token text,
  p_id text,
  p_patch jsonb,
  p_remove boolean
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  auth_result jsonb;
  a public.exam_attempts;
BEGIN
  auth_result := public.pb_validate_session(p_session_token, ARRAY['ADMIN']);
  IF (auth_result->>'ok') IS DISTINCT FROM 'true'
     OR (auth_result#>>'{data,role}') IS DISTINCT FROM 'ADMIN' THEN
    RAISE EXCEPTION 'Administrator session required' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO STRICT a FROM public.exam_attempts WHERE attempt_id = p_id FOR UPDATE;
  IF p_remove THEN
    DELETE FROM public.attempt_responses WHERE attempt_id = p_id;
    DELETE FROM public.result_revisions WHERE attempt_id = p_id;
    DELETE FROM public.exam_proctoring_events WHERE attempt_id = p_id;
    DELETE FROM public.exam_integrity_reviews WHERE attempt_id = p_id;
    DELETE FROM public.exam_integrity_events WHERE attempt_id = p_id;
    DELETE FROM public.attempt_items WHERE attempt_id = p_id;
    DELETE FROM public.exam_attempts WHERE attempt_id = p_id;
  ELSE
    IF jsonb_typeof(p_patch) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'Invalid change';
    END IF;
    a := jsonb_populate_record(a, p_patch);
    UPDATE public.exam_attempts
    SET attempt_status = a.attempt_status,
        grading_status = a.grading_status,
        publication_status = a.publication_status,
        explanation_status = a.explanation_status,
        auto_score_bp = a.auto_score_bp,
        manual_score_bp = a.manual_score_bp,
        total_score_bp = a.total_score_bp,
        percentage_bp = a.percentage_bp,
        passed_flag = a.passed_flag,
        current_result_revision_id = a.current_result_revision_id,
        effective_deadline_utc = a.effective_deadline_utc,
        grace_deadline_utc = a.grace_deadline_utc,
        active_lease_token = a.active_lease_token,
        invalidation_overturned = a.invalidation_overturned,
        invalidation_overturned_at_utc = a.invalidation_overturned_at_utc,
        invalidation_overturned_by_user_id = a.invalidation_overturned_by_user_id,
        invalidation_review_reason = a.invalidation_review_reason,
        version = coalesce(version, 1) + 1,
        updated_at_utc = now()
    WHERE attempt_id = p_id;
  END IF;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.pb_admin_save_manual_grading_atomic(text, text, integer, jsonb, boolean, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pb_admin_save_manual_grading_atomic(text, text, integer, jsonb, boolean, boolean) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.pb_admin_publish_results_atomic(text, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pb_admin_publish_results_atomic(text, text, text, text, text, text) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.pb_admin_attempt_change(text, text, jsonb, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pb_admin_attempt_change(text, text, jsonb, boolean) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
