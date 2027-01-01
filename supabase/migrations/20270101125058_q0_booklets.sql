BEGIN;
ALTER TABLE public.exam_attempts ADD COLUMN IF NOT EXISTS assigned_set_code text DEFAULT '';

-- Keep the other layout private, including the exact random Set 1 option order.
CREATE TABLE ppb_private.q0_booklets (
  attempt_id text PRIMARY KEY REFERENCES public.exam_attempts(attempt_id) ON DELETE CASCADE,
  alternate jsonb NOT NULL,
  pdf_key jsonb,
  outcome jsonb
);
REVOKE ALL ON ppb_private.q0_booklets FROM PUBLIC, anon, authenticated;

CREATE FUNCTION ppb_private.q0_mode(cfg jsonb) RETURNS text LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, pg_temp
RETURN CASE WHEN cfg->>'enableSetCodeQ0' = 'true' THEN
 CASE trim(cfg->>'expectedSetCode') WHEN 'DUAL' THEN 'DUAL_ONET'
 WHEN '1' THEN 'SINGLE_STRICT' WHEN '2' THEN 'SINGLE_STRICT' ELSE 'RECORD_ONLY' END
 ELSE 'RECORD_ONLY' END;
REVOKE ALL ON FUNCTION ppb_private.q0_mode(jsonb) FROM PUBLIC;

-- Reserve these audit types for validated RPCs.
CREATE POLICY q0_server_events ON public.audit_events AS RESTRICTIVE FOR ALL TO anon, authenticated
USING (event_type NOT IN ('EXAM_ATTEMPT_SET_CODE_Q0_OVERRIDE','EXAM_ATTEMPT_Q0_OUTCOME'))
WITH CHECK (event_type NOT IN ('EXAM_ATTEMPT_SET_CODE_Q0','EXAM_ATTEMPT_SET_CODE_Q0_OVERRIDE','EXAM_ATTEMPT_Q0_OUTCOME'));
CREATE POLICY q0_immutable ON public.audit_events AS RESTRICTIVE FOR UPDATE TO anon, authenticated
USING (event_type IS DISTINCT FROM 'EXAM_ATTEMPT_SET_CODE_Q0');
CREATE POLICY q0_no_delete ON public.audit_events AS RESTRICTIVE FOR DELETE TO anon, authenticated
USING (event_type IS DISTINCT FROM 'EXAM_ATTEMPT_SET_CODE_Q0');

CREATE OR REPLACE FUNCTION ppb_private.pb_student_start_exam_attempt(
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
  assigned text;
  layout_code text;
  dual boolean;
  pdf boolean;
  alt jsonb := '{}';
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

  IF v_role IS DISTINCT FROM 'ADMIN' AND NOT public.pb_student_can_access_exam(v_uid, v_eid) THEN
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
  IF v_role IS DISTINCT FROM 'ADMIN' AND NOT public.pb_student_meets_exam_prerequisites(v_uid, v_eid) THEN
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

  dual := ppb_private.q0_mode(v_ex.pdf_config) = 'DUAL_ONET';
  pdf := dual AND coalesce(v_ex.pdf_config->>'paperSourceMode','') = 'pdf';
  assigned := CASE ppb_private.q0_mode(v_ex.pdf_config)
    WHEN 'DUAL_ONET' THEN CASE WHEN random() < 0.5 THEN '1' ELSE '2' END
    WHEN 'SINGLE_STRICT' THEN trim(v_ex.pdf_config->>'expectedSetCode') ELSE '' END;
  INSERT INTO public.exam_attempts (assigned_set_code,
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
    assigned, v_new_att_id, v_eid, v_ver.exam_version_id, coalesce(v_ex.course_id, ''), v_uid,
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
  FOREACH layout_code IN ARRAY (CASE WHEN dual AND NOT pdf THEN ARRAY['1','2'] ELSE ARRAY[assigned] END) LOOP
    v_disp_no := 1;
    FOR v_sec IN
      SELECT *
      FROM public.exam_sections
      WHERE exam_version_id = v_ver.exam_version_id
      ORDER BY coalesce(sort_order, 0) ASC, exam_section_id ASC
    LOOP
      v_item_ordered_ids := ARRAY[]::text[];

      IF NOT dual AND upper(coalesce(v_sec.selection_mode, 'FIXED_ITEMS')) = 'QUESTION_POOL' THEN
        SELECT coalesce(array_agg(sub.exam_item_id), ARRAY[]::text[]) INTO v_item_ordered_ids
        FROM (
          SELECT ei.exam_item_id
          FROM public.exam_items ei
          WHERE ei.exam_version_id = v_ver.exam_version_id
            AND ei.exam_section_id = v_sec.exam_section_id
          ORDER BY random()
          LIMIT GREATEST(1, coalesce(v_sec.pool_draw_count, 1000))
        ) sub;
      ELSIF (dual AND NOT pdf AND layout_code='2') OR (NOT dual AND (coalesce(v_ver.randomize_questions, false) OR coalesce(v_sec.randomize_items_within_section, false))) THEN
        SELECT coalesce(array_agg(ei.exam_item_id ORDER BY CASE WHEN dual THEN md5(v_ver.exam_version_id || ':SET2:' || ei.exam_item_id) ELSE random()::text END, ei.exam_item_id), ARRAY[]::text[]) INTO v_item_unlocked_ids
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

        v_should_rand_opt := NOT pdf AND ((dual AND layout_code='2') OR coalesce(v_ver.randomize_options, false))
          AND NOT (coalesce(v_it.lock_option_order, false) OR coalesce(v_qv_lock_opt, false));

        v_final_opts := ARRAY[]::text[];
        IF v_should_rand_opt THEN
          SELECT coalesce(array_agg(qo.option_id ORDER BY CASE WHEN dual AND layout_code='2' THEN md5(v_ver.exam_version_id || ':SET2:' || qo.option_id) ELSE random()::text END, qo.option_id), ARRAY[]::text[]) INTO v_movable_ids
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

        IF layout_code IS DISTINCT FROM assigned THEN
          alt := alt || jsonb_build_object(v_disp_no::text,jsonb_build_object(
            'id',v_it.question_version_id,'opts',v_final_opts,'pts',coalesce(v_it.points_bp,100),'neg',coalesce(v_it.negative_points_bp,0)));
        ELSE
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
        END IF;
        v_disp_no := v_disp_no + 1;
      END LOOP;
    END LOOP;

  END LOOP;
  IF assigned <> '' THEN
    IF pdf AND (coalesce(v_ex.pdf_config->>'paperPdfFileId','') = '' OR coalesce(v_ex.pdf_config#>>'{set2PdfAttachment,driveFileId}','') = ''
        OR jsonb_array_length(v_ex.pdf_config->'set2AnswerKey') IS DISTINCT FROM v_disp_no - 1) THEN
      RAISE EXCEPTION 'Incomplete Set 2 PDF or answer key';
    END IF;
    INSERT INTO ppb_private.q0_booklets(attempt_id,alternate,pdf_key)
    VALUES(v_new_att_id,alt,CASE WHEN pdf THEN v_ex.pdf_config->'set2AnswerKey' END);
  END IF;
  RETURN public.pb_ok(jsonb_build_object('resumed', false, 'attempt', to_jsonb(v_att)));
END;
$function$;

CREATE OR REPLACE FUNCTION ppb_private.pb_student_finalize_and_grade_attempt(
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
  booklet ppb_private.q0_booklets%ROWTYPE;
  assigned text;
  bubbled text;
  forgiven boolean;
  status_q0 text;
  raw_true integer;
  raw_max integer;
  result_q0 jsonb;
  pass_no integer;
  key_row jsonb;
  layout jsonb;
  target_opts jsonb;
  correct_ids text[];
  decisions jsonb;
  mapped text[];
  sel text;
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
  LIMIT 1 FOR UPDATE;
  IF v_att.attempt_id IS NULL THEN
    RETURN public.pb_err('ERR_NOT_FOUND', 'Attempt not found.');
  END IF;

  IF v_role IS DISTINCT FROM 'ADMIN' AND v_att.student_user_id IS DISTINCT FROM v_uid THEN
    RETURN public.pb_err('ERR_FORBIDDEN_RESOURCE', 'Access denied.');
  END IF;

  IF v_role IS DISTINCT FROM 'ADMIN' AND v_att.attempt_status IN ('SUBMITTED','EXPIRED_SUBMITTED')
      AND EXISTS (SELECT FROM ppb_private.q0_booklets WHERE attempt_id=v_att.attempt_id AND outcome IS NOT NULL) THEN
    RETURN public.pb_err('ERR_CONFLICT_VERSION','This booklet has already been graded.');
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

  SELECT * INTO booklet FROM ppb_private.q0_booklets WHERE attempt_id=v_att.attempt_id;
  assigned := nullif(trim(v_att.assigned_set_code),'');
  IF assigned IS NULL AND ppb_private.q0_mode(v_ex.pdf_config)='SINGLE_STRICT' THEN
    assigned := trim(v_ex.pdf_config->>'expectedSetCode');
  END IF;
  IF assigned IS NOT NULL THEN
    SELECT summary_json->>'setCodeQ0' INTO bubbled FROM public.audit_events
      WHERE target_entity_id=v_att.attempt_id AND target_entity_type='ExamAttempt' AND event_type='EXAM_ATTEMPT_SET_CODE_Q0'
      ORDER BY created_at_utc DESC,audit_id DESC LIMIT 1;
    SELECT (summary_json->>'forgive')::boolean INTO forgiven FROM public.audit_events
      WHERE target_entity_id=v_att.attempt_id AND target_entity_type='ExamAttempt' AND event_type='EXAM_ATTEMPT_SET_CODE_Q0_OVERRIDE'
      ORDER BY created_at_utc DESC,audit_id DESC LIMIT 1;
    forgiven := coalesce(forgiven,false);
    bubbled := CASE WHEN bubbled IN ('1','2') THEN bubbled ELSE '' END;
    status_q0 := CASE WHEN forgiven THEN 'FORGIVEN' WHEN bubbled='' THEN 'VOIDED_BLANK'
      WHEN bubbled=assigned THEN 'MATCHED'
      WHEN booklet.pdf_key IS NOT NULL OR booklet.alternate <> '{}'::jsonb THEN 'CROSS_GRADED_WRONG_SET'
      ELSE 'VOIDED_MISMATCH' END;
  END IF;

  -- Persist assigned-set item detail only. The second pass computes the alternate total.
  FOR pass_no IN 1..(CASE WHEN status_q0='CROSS_GRADED_WRONG_SET' THEN 2 ELSE 1 END) LOOP
    v_auto_bp := 0;
    v_manual_bp := 0;
    v_max_bp := 0;
    v_ans_cnt := 0;
    v_flag_cnt := 0;
    FOR v_rec IN
      SELECT
        ai.attempt_item_id,
        ai.display_number, ai.option_order_json, source_q.question_type AS source_type,
        qv.question_version_id,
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
      JOIN public.question_versions source_q ON source_q.question_version_id=ai.question_version_id
      JOIN public.question_versions qv ON qv.question_version_id = CASE
        WHEN pass_no=2 AND booklet.pdf_key IS NULL THEN booklet.alternate->(ai.display_number::text)->>'id'
        ELSE ai.question_version_id END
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
      layout := CASE WHEN pass_no=2 THEN booklet.alternate->(v_rec.display_number::text) END;
      target_opts := coalesce(layout->'opts',v_rec.option_order_json);
      key_row := CASE WHEN (CASE WHEN pass_no=1 THEN assigned ELSE bubbled END)='2'
        THEN booklet.pdf_key->(v_rec.display_number::int-1) END;
      IF layout IS NOT NULL THEN
        v_rec.item_points_bp := (layout->>'pts')::integer;
        v_rec.item_neg_points_bp := (layout->>'neg')::integer;
      END IF;
      IF key_row IS NOT NULL THEN
        v_qtype := key_row->>'questionType';
        v_spec := key_row || coalesce(key_row->'numericSpec','{}');
        v_rec.item_points_bp := (key_row->>'pointsBp')::integer;
        v_rec.item_neg_points_bp := (key_row->>'negativePointsBp')::integer;
        SELECT array_agg(opt), jsonb_object_agg(opt,truth) INTO correct_ids, decisions
        FROM (SELECT opt, key_row->'statementTruths'->(n::int-1) truth
          FROM jsonb_array_elements_text(target_opts) WITH ORDINALITY x(opt,n)
          WHERE v_qtype='COMPLEX_MULTIPLE_CHOICE' OR n-1=(key_row->>'correctOptionIndex')::int
            OR key_row->'correctOptionIndices' @> to_jsonb(n-1)) k;
        v_spec := v_spec || jsonb_build_object('statementTruthMap',coalesce(decisions,'{}'));
      END IF;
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

      IF layout IS NOT NULL THEN
        -- Translate IDs through their visible bubble positions, including statement decisions.
        SELECT max(dst) FILTER (WHERE opt=v_rp->>'selectedOptionId' OR
                 (coalesce(v_rp->>'selectedOptionId','')='' AND qo.option_key=v_rp->>'selectedOptionKey')),
               array_agg(dst) FILTER (WHERE v_rp->'selectedOptionIds' ? opt),
               jsonb_object_agg(dst,coalesce(v_rp->'statementDecisions'->opt,v_rp->'statementDecisions'->qo.option_key))
          INTO sel,mapped,decisions
          FROM jsonb_array_elements_text(v_rec.option_order_json) WITH ORDINALITY x(opt,n)
          LEFT JOIN public.question_options qo ON qo.option_id=opt
          CROSS JOIN LATERAL (SELECT coalesce(target_opts->>(n::int-1),'__missing__') dst) t;
        v_rp := (v_rp - 'selectedOptionKey') || jsonb_build_object('selectedOptionId',sel,
          'selectedOptionIds',coalesce(mapped,ARRAY[]::text[]),'statementDecisions',coalesce(decisions,'{}'));
      END IF;
      IF pass_no=1 AND v_rec.response_id IS NOT NULL
         AND upper(coalesce(v_rec.existing_grading_source, '')) = 'MANUAL_INSTRUCTOR'
         AND (NOT v_is_admin_regrade OR assigned IS NOT NULL) THEN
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

      IF v_qtype IS DISTINCT FROM v_rec.source_type THEN
        v_is_answered := coalesce(v_rec.existing_is_answered,false);
        v_corr_state := 'INCORRECT';
      ELSIF v_is_free THEN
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
          IF key_row IS NOT NULL THEN v_hit := v_sel_id=ANY(correct_ids); END IF;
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

          IF key_row IS NOT NULL THEN v_corr_ids := coalesce(correct_ids,ARRAY[]::text[]); END IF;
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

      IF pass_no=2 THEN CONTINUE; END IF;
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
    IF pass_no=1 THEN raw_true := v_tot_bp; raw_max := v_max_bp; END IF;
  END LOOP;
  v_pct_bp := CASE WHEN v_max_bp > 0 THEN round((v_tot_bp::numeric / v_max_bp::numeric) * 10000)::integer ELSE 0 END;
  v_passed := ((v_pct_bp::numeric / 100.0) >= coalesce(v_ex.pass_threshold_pct, 60));

  IF assigned IS NOT NULL THEN
    IF status_q0 IN ('VOIDED_BLANK','VOIDED_MISMATCH') THEN
      v_auto_bp := 0; v_manual_bp := 0; v_tot_bp := 0; v_pct_bp := 0; v_passed := false;
    END IF;
    result_q0 := jsonb_build_object('status',status_q0,'assignedSetCode',assigned,'bubbledSetCode',bubbled,
      'rawTrueTotalBp',raw_true,'finalTotalBp',v_tot_bp,'maxScoreBp',raw_max,'forgiven',forgiven);
    INSERT INTO ppb_private.q0_booklets(attempt_id,alternate,outcome) VALUES(v_att.attempt_id,'{}',result_q0)
      ON CONFLICT(attempt_id) DO UPDATE SET outcome=excluded.outcome;
    INSERT INTO public.audit_events(audit_id, actor_user_id, actor_role, event_type,target_entity_type,target_entity_id,summary_json,created_at_utc)
    VALUES(public.pb_gen_id('aud_'),v_uid,v_role,'EXAM_ATTEMPT_Q0_OUTCOME','ExamAttempt',v_att.attempt_id,result_q0,clock_timestamp());
  END IF;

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
    version = CASE WHEN assigned IS NOT NULL THEN coalesce(version,1)+1 ELSE version END,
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
  IF v_role IS DISTINCT FROM 'ADMIN' AND NOT public.pb_is_attempt_published_for_rls(v_updated_att.exam_set_id, v_updated_att.grading_status, v_updated_att.publication_status) THEN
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

CREATE OR REPLACE FUNCTION ppb_private.pb_student_list_accessible_exam_sets(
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
        v_cfg := (v_cfg || jsonb_build_object('q0Mode',ppb_private.q0_mode(v_cfg))) - 'set2AnswerKey' - 'expectedSetCode' - 'excludedAttemptIds' - 'excludedUserIds';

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

CREATE OR REPLACE FUNCTION ppb_private.pb_student_list_own_attempts(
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
      v_rows := v_rows || jsonb_build_array(to_jsonb(v_att) || jsonb_build_object('q0Outcome',
        (SELECT outcome FROM ppb_private.q0_booklets WHERE attempt_id=v_att.attempt_id)));
    ELSE
      v_pub := public.pb_is_attempt_published_for_rls(v_att.exam_set_id, v_att.grading_status, v_att.publication_status);
      IF v_pub THEN
        v_rows := v_rows || jsonb_build_array(to_jsonb(v_att) || jsonb_build_object('q0Outcome',
        (SELECT outcome FROM ppb_private.q0_booklets WHERE attempt_id=v_att.attempt_id)));
      ELSE
        v_rows := v_rows || jsonb_build_array(
          to_jsonb(v_att) || jsonb_build_object(
            'q0_selected', CASE WHEN v_att.attempt_status='IN_PROGRESS' THEN
              (SELECT summary_json->>'setCodeQ0' FROM public.audit_events WHERE event_type='EXAM_ATTEMPT_SET_CODE_Q0'
                AND target_entity_type='ExamAttempt' AND target_entity_id=v_att.attempt_id
                ORDER BY created_at_utc DESC,audit_id DESC LIMIT 1) END,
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

CREATE FUNCTION ppb_private.pb_student_record_q0(p_session_token text,p_attempt_id text,p_code text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  auth jsonb;
  v_att public.exam_attempts%ROWTYPE;
  v_uid text;
  v_role text;
  res jsonb;
BEGIN
  auth := public.pb_validate_session(p_session_token, ARRAY['STUDENT','ADMIN']);
  IF (auth->>'ok')::boolean IS DISTINCT FROM true THEN RETURN auth; END IF;
  v_uid := auth->'data'->>'userId';
  v_role := auth->'data'->>'role';
  PERFORM set_config('app.pb_trusted_rpc','1',true);
  SELECT * INTO v_att FROM public.exam_attempts WHERE attempt_id=p_attempt_id FOR UPDATE;
  IF NOT FOUND OR v_att.student_user_id IS DISTINCT FROM v_uid OR coalesce(p_code,'') NOT IN ('1','2')
     OR v_att.attempt_status IS DISTINCT FROM 'IN_PROGRESS' OR clock_timestamp()>v_att.grace_deadline_utc THEN
    RETURN public.pb_err('ERR_FORBIDDEN_RESOURCE','Cannot change Q0 for this attempt.');
  END IF;
  INSERT INTO public.audit_events(audit_id, actor_user_id, actor_role, event_type,target_entity_type,target_entity_id,summary_json,created_at_utc)
    VALUES(public.pb_gen_id('aud_'),v_uid,v_role,'EXAM_ATTEMPT_SET_CODE_Q0','ExamAttempt',v_att.attempt_id,jsonb_build_object('setCodeQ0',p_code),clock_timestamp());
  RETURN public.pb_ok('{}'::jsonb);
END;
$$;
CREATE FUNCTION public.pb_student_record_q0(p_session_token text,p_attempt_id text,p_code text) RETURNS jsonb LANGUAGE sql SECURITY INVOKER
SET search_path = pg_catalog, pg_temp RETURN ppb_private.pb_student_record_q0($1,$2,$3);
REVOKE ALL ON FUNCTION ppb_private.pb_student_record_q0(text,text,text), public.pb_student_record_q0(text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ppb_private.pb_student_record_q0(text,text,text), public.pb_student_record_q0(text,text,text) TO anon, authenticated, service_role;

CREATE FUNCTION ppb_private.pb_admin_forgive_q0_set_code(p_session_token text,p_attempt_id text,p_forgive boolean DEFAULT true) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  auth jsonb;
  v_att public.exam_attempts%ROWTYPE;
  v_uid text;
  v_role text;
  res jsonb;
BEGIN
  auth := public.pb_validate_session(p_session_token, ARRAY['ADMIN']);
  IF (auth->>'ok')::boolean IS DISTINCT FROM true THEN RETURN auth; END IF;
  v_uid := auth->'data'->>'userId';
  v_role := auth->'data'->>'role';
  PERFORM set_config('app.pb_trusted_rpc','1',true);
  SELECT * INTO v_att FROM public.exam_attempts WHERE attempt_id=p_attempt_id FOR UPDATE;
  IF NOT FOUND OR v_role IS DISTINCT FROM 'ADMIN' OR p_forgive IS NULL
     OR v_att.attempt_status NOT IN ('SUBMITTED','EXPIRED_SUBMITTED')
     OR NOT EXISTS(SELECT FROM ppb_private.q0_booklets WHERE attempt_id=p_attempt_id AND outcome IS NOT NULL) THEN
    RETURN public.pb_err('ERR_FORBIDDEN_RESOURCE','Cannot change Q0 for this attempt.');
  END IF;
  INSERT INTO public.audit_events(audit_id, actor_user_id, actor_role, event_type,target_entity_type,target_entity_id,summary_json,created_at_utc)
    VALUES(public.pb_gen_id('aud_'),v_uid,v_role,'EXAM_ATTEMPT_SET_CODE_Q0_OVERRIDE','ExamAttempt',v_att.attempt_id,jsonb_build_object('forgive',p_forgive,'actorUserId',v_uid),clock_timestamp());
  res := public.pb_student_finalize_and_grade_attempt(p_session_token,p_attempt_id,'ADMIN_REGRADE');
  IF (res->>'ok')::boolean IS DISTINCT FROM true THEN RAISE EXCEPTION 'Q0 regrade failed'; END IF;
  RETURN res;
END;
$$;
CREATE FUNCTION public.pb_admin_forgive_q0_set_code(p_session_token text,p_attempt_id text,p_forgive boolean DEFAULT true) RETURNS jsonb LANGUAGE sql SECURITY INVOKER
SET search_path = pg_catalog, pg_temp RETURN ppb_private.pb_admin_forgive_q0_set_code($1,$2,$3);
REVOKE ALL ON FUNCTION ppb_private.pb_admin_forgive_q0_set_code(text,text,boolean), public.pb_admin_forgive_q0_set_code(text,text,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ppb_private.pb_admin_forgive_q0_set_code(text,text,boolean), public.pb_admin_forgive_q0_set_code(text,text,boolean) TO anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION ppb_private.pb_admin_save_manual_grading_atomic(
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
  q0 jsonb;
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
  -- Instructor marks update the true booklet. Only forgiveness removes a penalty.
  SELECT outcome INTO q0 FROM ppb_private.q0_booklets WHERE attempt_id=p_attempt_id;
  IF q0 IS NOT NULL THEN
    q0 := q0 || jsonb_build_object('rawTrueTotalBp',v_tot_bp);
    IF q0->>'status' IN ('VOIDED_BLANK','VOIDED_MISMATCH','CROSS_GRADED_WRONG_SET') THEN
      v_auto_bp := v_att.auto_score_bp;
      v_manual_bp := v_att.manual_score_bp;
      v_tot_bp := v_att.total_score_bp;
      v_pct_bp := v_att.percentage_bp;
      v_passed := v_att.passed_flag;
    END IF;
    q0 := q0 || jsonb_build_object('finalTotalBp',v_tot_bp);
    UPDATE ppb_private.q0_booklets SET outcome=q0 WHERE attempt_id=p_attempt_id;
    INSERT INTO public.audit_events(audit_id, actor_user_id, actor_role, event_type,target_entity_type,target_entity_id,summary_json,created_at_utc)
      VALUES(public.pb_gen_id('aud_'),v_admin_id,'ADMIN','EXAM_ATTEMPT_Q0_OUTCOME','ExamAttempt',p_attempt_id,q0,clock_timestamp());
  END IF;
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

COMMIT;
