-- Migration: Comprehensive Security Hardening & Student Coaching Notes
-- Date: 2026-12-19
-- Covers:
--   1. Critical #3: Lock down public.verified_payment_slips RLS + SECURITY DEFINER RPC
--   2. Critical #1: Authoritative server-side exam auto-grading in PostgreSQL
--                   (pb_student_finalize_and_grade_attempt + hardened pb_student_persist_auto_grade)
--   3. High #5:     Lock down storage.objects SELECT policy for private exam-pdf-assets bucket
--   4. Analytics:   Admin-only public.student_coaching_notes table, RLS, and RPCs

BEGIN;

-- ============================================================================
-- A1. Lock down public.verified_payment_slips RLS (Critical #3)
-- ============================================================================
ALTER TABLE public.verified_payment_slips ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS pb_verified_slips_read_anon ON public.verified_payment_slips;
DROP POLICY IF EXISTS pb_verified_slips_deny_client ON public.verified_payment_slips;
CREATE POLICY pb_verified_slips_deny_client
  ON public.verified_payment_slips FOR SELECT
  TO anon, authenticated
  USING (false);

DROP POLICY IF EXISTS pb_verified_slips_service_all ON public.verified_payment_slips;
CREATE POLICY pb_verified_slips_service_all
  ON public.verified_payment_slips FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

CREATE OR REPLACE FUNCTION public.pb_get_verified_payment_slips(
  p_session_token text,
  p_payment_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_auth jsonb;
  v_uid text;
  v_role text;
  v_pid text;
  v_slips jsonb;
BEGIN
  v_auth := public.pb_validate_session(p_session_token, ARRAY['STUDENT', 'ADMIN']);
  IF coalesce((v_auth->>'ok')::boolean, false) = false THEN
    RETURN v_auth;
  END IF;

  v_uid := coalesce(v_auth->'data'->>'userId', '');
  v_role := upper(coalesce(v_auth->'data'->>'role', 'STUDENT'));
  v_pid := nullif(trim(coalesce(p_payment_id, '')), '');

  IF v_role = 'ADMIN' THEN
    SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY s.verified_at_utc ASC), '[]'::jsonb)
    INTO v_slips
    FROM public.verified_payment_slips s
    WHERE (v_pid IS NULL OR s.payment_id = v_pid);
  ELSE
    SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY s.verified_at_utc ASC), '[]'::jsonb)
    INTO v_slips
    FROM public.verified_payment_slips s
    INNER JOIN public.payments p ON p.payment_id = s.payment_id
    WHERE p.user_id = v_uid
      AND (v_pid IS NULL OR s.payment_id = v_pid);
  END IF;

  RETURN public.pb_ok(jsonb_build_object('slips', v_slips));
END;
$$;

REVOKE ALL ON FUNCTION public.pb_get_verified_payment_slips(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pb_get_verified_payment_slips(text, text) TO anon, authenticated, service_role;


-- ============================================================================
-- A2. Authoritative Server-Side Exam Auto-Grading (Critical #1)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.pb_normalize_short_answer(
  p_text text,
  p_case_sensitive boolean DEFAULT false,
  p_collapse_ws boolean DEFAULT true,
  p_trim_punct boolean DEFAULT true
)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, extensions
AS $$
DECLARE
  v_out text;
BEGIN
  v_out := coalesce(p_text, '');
  IF coalesce(p_collapse_ws, true) THEN
    v_out := regexp_replace(trim(v_out), '\s+', ' ', 'g');
  ELSE
    v_out := trim(v_out);
  END IF;
  IF coalesce(p_trim_punct, true) THEN
    v_out := regexp_replace(v_out, '^[\s.,;:!?()\[\]{}"''`~@#$%^&*_+=/\\|<>-]+|[\s.,;:!?()\[\]{}"''`~@#$%^&*_+=/\\|<>-]+$', '', 'g');
  END IF;
  IF NOT coalesce(p_case_sensitive, false) THEN
    v_out := lower(v_out);
  END IF;
  RETURN v_out;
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
SET search_path = public, extensions
AS $$
DECLARE
  v_auth jsonb;
  v_uid text;
  v_role text;
  v_att public.exam_attempts%ROWTYPE;
  v_ex public.exam_sets%ROWTYPE;
  v_updated_att public.exam_attempts%ROWTYPE;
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

  -- If student calls finalize while IN_PROGRESS, transition atomically to SUBMITTED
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

    -- Preserve manual instructor grades unless explicitly running ADMIN_REGRADE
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
      -- WRITTEN_RESPONSE / ESSAY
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

  -- Sync published score to assessment_scores according to exam_sets.aggregation_rule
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

  RETURN public.pb_ok(jsonb_build_object('attempt', to_jsonb(v_updated_att)));
END;
$$;

REVOKE ALL ON FUNCTION public.pb_student_finalize_and_grade_attempt(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pb_student_finalize_and_grade_attempt(text, text, text) TO anon, authenticated, service_role;

-- Harden legacy RPC signature so any caller sending client-computed scores is ignored completely
CREATE OR REPLACE FUNCTION public.pb_student_persist_auto_grade(
  p_session_token text,
  p_attempt_id text,
  p_responses jsonb DEFAULT NULL,
  p_revision jsonb DEFAULT NULL,
  p_attempt_patch jsonb DEFAULT NULL,
  p_sync_score jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  RETURN public.pb_student_finalize_and_grade_attempt(
    p_session_token,
    p_attempt_id,
    CASE
      WHEN p_revision IS NOT NULL
           AND jsonb_typeof(p_revision) = 'object'
           AND upper(coalesce(p_revision->>'revision_type', '')) = 'ADMIN_REGRADE'
        THEN 'ADMIN_REGRADE'
      ELSE 'INITIAL_AUTO_GRADE'
    END
  );
END;
$$;

REVOKE ALL ON FUNCTION public.pb_student_persist_auto_grade(text, text, jsonb, jsonb, jsonb, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pb_student_persist_auto_grade(text, text, jsonb, jsonb, jsonb, jsonb) TO anon, authenticated, service_role;


-- ============================================================================
-- A3. Lock down exam-pdf-assets storage bucket SELECT policy (High #5)
-- ============================================================================
DROP POLICY IF EXISTS pb_exam_pdf_assets_select ON storage.objects;
DROP POLICY IF EXISTS pb_exam_pdf_assets_admin_select ON storage.objects;
CREATE POLICY pb_exam_pdf_assets_admin_select
  ON storage.objects FOR SELECT
  TO service_role
  USING (bucket_id = 'exam-pdf-assets');


-- ============================================================================
-- A4. Create Admin-Only public.student_coaching_notes Table & RPCs
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.student_coaching_notes (
  note_id text PRIMARY KEY,
  student_user_id text NOT NULL,
  course_id text,
  exam_set_id text,
  focus_topics_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  note_text text NOT NULL,
  next_goal text,
  created_by text NOT NULL,
  created_at_utc timestamptz NOT NULL DEFAULT now(),
  updated_at_utc timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_student_coaching_notes_student_created
  ON public.student_coaching_notes (student_user_id, created_at_utc DESC);

ALTER TABLE public.student_coaching_notes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS pb_coaching_notes_service_all ON public.student_coaching_notes;
CREATE POLICY pb_coaching_notes_service_all
  ON public.student_coaching_notes FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS pb_coaching_notes_admin_select ON public.student_coaching_notes;
CREATE POLICY pb_coaching_notes_admin_select
  ON public.student_coaching_notes FOR SELECT
  TO anon, authenticated
  USING ((SELECT public.pb_rls_role()) = 'ADMIN');

DROP POLICY IF EXISTS pb_coaching_notes_admin_insert ON public.student_coaching_notes;
CREATE POLICY pb_coaching_notes_admin_insert
  ON public.student_coaching_notes FOR INSERT
  TO anon, authenticated
  WITH CHECK ((SELECT public.pb_rls_role()) = 'ADMIN');

DROP POLICY IF EXISTS pb_coaching_notes_admin_update ON public.student_coaching_notes;
CREATE POLICY pb_coaching_notes_admin_update
  ON public.student_coaching_notes FOR UPDATE
  TO anon, authenticated
  USING ((SELECT public.pb_rls_role()) = 'ADMIN')
  WITH CHECK ((SELECT public.pb_rls_role()) = 'ADMIN');

DROP POLICY IF EXISTS pb_coaching_notes_admin_delete ON public.student_coaching_notes;
CREATE POLICY pb_coaching_notes_admin_delete
  ON public.student_coaching_notes FOR DELETE
  TO anon, authenticated
  USING ((SELECT public.pb_rls_role()) = 'ADMIN');

CREATE OR REPLACE FUNCTION public.pb_admin_list_student_coaching_notes(
  p_session_token text,
  p_student_user_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_auth jsonb;
  v_sid text;
  v_notes jsonb;
BEGIN
  v_auth := public.pb_validate_session(p_session_token, ARRAY['ADMIN']);
  IF coalesce((v_auth->>'ok')::boolean, false) = false THEN
    RETURN v_auth;
  END IF;
  v_sid := trim(coalesce(p_student_user_id, ''));
  IF v_sid = '' THEN
    RETURN public.pb_err('ERR_VALIDATION_FAILED', 'student_user_id is required.');
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'noteId', n.note_id,
    'studentUserId', n.student_user_id,
    'courseId', coalesce(n.course_id, ''),
    'examSetId', coalesce(n.exam_set_id, ''),
    'focusTopics', coalesce(n.focus_topics_json, '[]'::jsonb),
    'noteText', n.note_text,
    'nextGoal', coalesce(n.next_goal, ''),
    'createdBy', n.created_by,
    'createdAtUtc', to_char(n.created_at_utc AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'createdAtBangkok', public.pb_format_bkk_ts(n.created_at_utc),
    'updatedAtUtc', to_char(n.updated_at_utc AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  ) ORDER BY n.created_at_utc DESC), '[]'::jsonb)
  INTO v_notes
  FROM public.student_coaching_notes n
  WHERE n.student_user_id = v_sid;
  RETURN public.pb_ok(jsonb_build_object('notes', v_notes));
END;
$$;

REVOKE ALL ON FUNCTION public.pb_admin_list_student_coaching_notes(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pb_admin_list_student_coaching_notes(text, text) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.pb_admin_upsert_student_coaching_note(
  p_session_token text,
  p_note_id text DEFAULT NULL,
  p_student_user_id text DEFAULT '',
  p_course_id text DEFAULT NULL,
  p_exam_set_id text DEFAULT NULL,
  p_focus_topics jsonb DEFAULT '[]'::jsonb,
  p_note_text text DEFAULT '',
  p_next_goal text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_auth jsonb;
  v_admin_id text;
  v_sid text;
  v_text text;
  v_nid text;
  v_topics jsonb;
  v_row public.student_coaching_notes%ROWTYPE;
BEGIN
  v_auth := public.pb_validate_session(p_session_token, ARRAY['ADMIN']);
  IF coalesce((v_auth->>'ok')::boolean, false) = false THEN
    RETURN v_auth;
  END IF;
  v_admin_id := coalesce(v_auth->'data'->>'userId', 'ADMIN');
  v_sid := trim(coalesce(p_student_user_id, ''));
  v_text := trim(coalesce(p_note_text, ''));
  IF v_sid = '' THEN
    RETURN public.pb_err('ERR_VALIDATION_FAILED', 'studentUserId is required.');
  END IF;
  IF v_text = '' THEN
    RETURN public.pb_err('ERR_VALIDATION_FAILED', 'noteText is required.');
  END IF;
  v_topics := CASE WHEN p_focus_topics IS NOT NULL AND jsonb_typeof(p_focus_topics) = 'array' THEN p_focus_topics ELSE '[]'::jsonb END;
  v_nid := nullif(trim(coalesce(p_note_id, '')), '');

  IF v_nid IS NOT NULL THEN
    UPDATE public.student_coaching_notes SET
      course_id = nullif(trim(coalesce(p_course_id, '')), ''),
      exam_set_id = nullif(trim(coalesce(p_exam_set_id, '')), ''),
      focus_topics_json = v_topics,
      note_text = left(v_text, 4000),
      next_goal = nullif(left(trim(coalesce(p_next_goal, '')), 500), ''),
      updated_at_utc = now()
    WHERE note_id = v_nid
    RETURNING * INTO v_row;
  END IF;

  IF v_row.note_id IS NULL THEN
    v_nid := coalesce(v_nid, 'SCN-' || replace(gen_random_uuid()::text, '-', ''));
    INSERT INTO public.student_coaching_notes (
      note_id, student_user_id, course_id, exam_set_id,
      focus_topics_json, note_text, next_goal, created_by, created_at_utc, updated_at_utc
    ) VALUES (
      v_nid, v_sid, nullif(trim(coalesce(p_course_id, '')), ''),
      nullif(trim(coalesce(p_exam_set_id, '')), ''),
      v_topics, left(v_text, 4000), nullif(left(trim(coalesce(p_next_goal, '')), 500), ''),
      v_admin_id, now(), now()
    )
    RETURNING * INTO v_row;
  END IF;

  RETURN public.pb_ok(jsonb_build_object(
    'note', jsonb_build_object(
      'noteId', v_row.note_id,
      'studentUserId', v_row.student_user_id,
      'courseId', coalesce(v_row.course_id, ''),
      'examSetId', coalesce(v_row.exam_set_id, ''),
      'focusTopics', coalesce(v_row.focus_topics_json, '[]'::jsonb),
      'noteText', v_row.note_text,
      'nextGoal', coalesce(v_row.next_goal, ''),
      'createdBy', v_row.created_by,
      'createdAtUtc', to_char(v_row.created_at_utc AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'createdAtBangkok', public.pb_format_bkk_ts(v_row.created_at_utc),
      'updatedAtUtc', to_char(v_row.updated_at_utc AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    )
  ));
END;
$$;

REVOKE ALL ON FUNCTION public.pb_admin_upsert_student_coaching_note(text, text, text, text, text, jsonb, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pb_admin_upsert_student_coaching_note(text, text, text, text, text, jsonb, text, text) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.pb_admin_delete_student_coaching_note(
  p_session_token text,
  p_note_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_auth jsonb;
  v_nid text;
BEGIN
  v_auth := public.pb_validate_session(p_session_token, ARRAY['ADMIN']);
  IF coalesce((v_auth->>'ok')::boolean, false) = false THEN
    RETURN v_auth;
  END IF;
  v_nid := trim(coalesce(p_note_id, ''));
  IF v_nid = '' THEN
    RETURN public.pb_err('ERR_VALIDATION_FAILED', 'noteId is required.');
  END IF;
  DELETE FROM public.student_coaching_notes WHERE note_id = v_nid;
  RETURN public.pb_ok(jsonb_build_object('deleted', true, 'noteId', v_nid));
END;
$$;

REVOKE ALL ON FUNCTION public.pb_admin_delete_student_coaching_note(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pb_admin_delete_student_coaching_note(text, text) TO anon, authenticated, service_role;

COMMIT;
