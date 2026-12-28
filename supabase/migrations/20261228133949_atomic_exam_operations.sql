-- Validate the existing portal session for every write. A failed statement rolls back the full draft.
create or replace function public.pb_save_exam_draft_atomic(
  p_session_token text, p_set_id text, p_expected_version integer, p_header jsonb,
  p_version_id text, p_version jsonb, p_sections jsonb, p_items jsonb
) returns boolean language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  auth_result jsonb;
  h public.exam_sets;
  v public.exam_versions;
  old_draft text;
begin
  auth_result := public.pb_validate_session(p_session_token, array['ADMIN']);
  if (auth_result->>'ok') is distinct from 'true' or (auth_result#>>'{data,role}') is distinct from 'ADMIN' then
    raise exception 'Administrator session required' using errcode='42501';
  end if;
  if jsonb_typeof(p_sections) is distinct from 'array' or jsonb_typeof(p_items) is distinct from 'array'
    or p_set_id is null or nullif(p_version_id,'') is null then raise exception 'Invalid draft'; end if;
  select * into h from public.exam_sets where exam_set_id=p_set_id for update;
  if found then
    if h.version is distinct from p_expected_version or p_expected_version is null then
      raise exception 'Exam changed. Refresh before saving.';
    end if;
    old_draft := h.draft_exam_version_id;
    h := jsonb_populate_record(h, p_header);
    if h.draft_exam_version_id is distinct from p_version_id then raise exception 'Invalid draft reference'; end if;
    update public.exam_sets set
      course_id = h.course_id,
      exam_code = h.exam_code,
      title = h.title,
      description_richtext_json = h.description_richtext_json,
      instructions_richtext_json = h.instructions_richtext_json,
      cover_image_file_id = h.cover_image_file_id,
      exam_mode = h.exam_mode,
      draft_exam_version_id = h.draft_exam_version_id,
      latest_version_no = h.latest_version_no,
      assignment_scope = h.assignment_scope,
      open_at_utc = h.open_at_utc,
      close_at_utc = h.close_at_utc,
      duration_minutes = h.duration_minutes,
      grace_seconds = h.grace_seconds,
      max_attempts = h.max_attempts,
      retake_cooldown_minutes = h.retake_cooldown_minutes,
      navigation_mode = h.navigation_mode,
      aggregation_rule = h.aggregation_rule,
      score_release_policy = h.score_release_policy,
      score_release_at_utc = h.score_release_at_utc,
      explanation_release_policy = h.explanation_release_policy,
      explanation_release_at_utc = h.explanation_release_at_utc,
      pass_threshold_pct = h.pass_threshold_pct,
      randomize_questions = h.randomize_questions,
      randomize_options = h.randomize_options,
      allow_per_question_practice_feedback = h.allow_per_question_practice_feedback,
      copy_policy_enabled = h.copy_policy_enabled,
      copy_policy_version = h.copy_policy_version,
      max_copy_warnings = h.max_copy_warnings,
      copy_suspension_seconds = h.copy_suspension_seconds,
      max_integrity_invalidations_before_lock = h.max_integrity_invalidations_before_lock,
      pdf_config = h.pdf_config,
      prerequisite_card_ids = h.prerequisite_card_ids,
      prerequisite_mode = h.prerequisite_mode,
      prerequisite_min_pct = h.prerequisite_min_pct,
      version=p_expected_version+1, updated_at_utc=now()
    where exam_set_id=p_set_id;
  else
    if p_expected_version is not null then raise exception 'Exam no longer exists'; end if;
    h := jsonb_populate_record(null::public.exam_sets,
      '{"prerequisite_mode":"STRICT_WATCH","prerequisite_min_pct":100,"prerequisite_card_ids":[]}'::jsonb || p_header);
    h.exam_set_id := p_set_id;
    h.status := 'DRAFT';
    h.assessment_id := '';
    h.active_exam_version_id := '';
    h.draft_exam_version_id := p_version_id;
    h.created_by_user_id := auth_result#>>'{data,userId}';
    h.version := 1;
    h.created_at_utc := now();
    h.updated_at_utc := now();
    insert into public.exam_sets select h.*;
  end if;

  select * into v from public.exam_versions where exam_version_id=p_version_id for update;
  if found then
    if v.exam_set_id is distinct from p_set_id or v.version_state is distinct from 'DRAFT'
       or old_draft is distinct from p_version_id or exists (select 1 from public.exam_attempts where exam_version_id=p_version_id)
    then raise exception 'Only the current unused draft can be replaced'; end if;
    v := jsonb_populate_record(v,p_version);
    delete from public.exam_items where exam_version_id=p_version_id;
    delete from public.exam_sections where exam_version_id=p_version_id;
    update public.exam_versions set
      exam_mode = v.exam_mode,
      title = v.title,
      instructions_richtext_json = v.instructions_richtext_json,
      duration_minutes = v.duration_minutes,
      grace_seconds = v.grace_seconds,
      total_questions_count = v.total_questions_count,
      max_points_bp = v.max_points_bp,
      negative_marking_enabled = v.negative_marking_enabled,
      unanswered_points_bp = v.unanswered_points_bp,
      navigation_mode = v.navigation_mode,
      randomize_questions = v.randomize_questions,
      randomize_options = v.randomize_options,
      allow_per_question_practice_feedback = v.allow_per_question_practice_feedback,
      policy_snapshot_json = v.policy_snapshot_json
    where exam_version_id=p_version_id;
  else
    v := jsonb_populate_record(null::public.exam_versions,p_version);
    v.exam_version_id := p_version_id;
    v.exam_set_id := p_set_id;
    v.version_state := 'DRAFT';
    v.published_by_user_id := '';
    v.published_at_utc := null;
    v.created_at_utc := now();
    insert into public.exam_versions select v.*;
  end if;

  if exists (select 1 from jsonb_to_recordset(p_sections) s(exam_set_id text,exam_version_id text)
     where s.exam_set_id is distinct from p_set_id or s.exam_version_id is distinct from p_version_id)
  then raise exception 'Section belongs to another draft'; end if;
  insert into public.exam_sections select * from jsonb_populate_recordset(null::public.exam_sections,p_sections);
  if exists (select 1 from jsonb_populate_recordset(null::public.exam_items,p_items) i
      left join public.exam_sections s on s.exam_section_id=i.exam_section_id
      left join public.question_bank b on b.question_id=i.question_id
      left join public.question_versions q on q.question_version_id=i.question_version_id and q.question_id=i.question_id
      where i.exam_set_id is distinct from p_set_id or i.exam_version_id is distinct from p_version_id
        or s.exam_version_id is distinct from p_version_id or b.question_id is null or q.question_id is null)
  then raise exception 'Missing or mismatched question. Refresh the question bank and try again.'; end if;
  insert into public.exam_items select * from jsonb_populate_recordset(null::public.exam_items,p_items);
  if exists (select 1 from public.exam_sections s left join public.exam_items i using(exam_section_id)
     where s.exam_version_id=p_version_id group by s.exam_section_id
     having s.section_questions_count is distinct from
       case when s.selection_mode='QUESTION_POOL' then least(s.pool_draw_count,count(i.exam_item_id)) else count(i.exam_item_id) end)
    or (select coalesce(sum(section_questions_count),0) from public.exam_sections where exam_version_id=p_version_id)
      is distinct from v.total_questions_count
  then raise exception 'Draft question count mismatch'; end if;
  return true;
end $$;

-- Deletion does not remove shared questions, scores, or completed work.
create or replace function public.pb_remove_unused_exam_resource(p_session_token text,p_kind text,p_id text)
returns boolean language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare auth_result jsonb; linked text;
begin
  auth_result := public.pb_validate_session(p_session_token, array['ADMIN']);
  if (auth_result->>'ok') is distinct from 'true' or (auth_result#>>'{data,role}') is distinct from 'ADMIN' then
    raise exception 'Administrator session required' using errcode='42501';
  end if;
  if p_kind='QUESTION' then
    perform 1 from public.question_bank where question_id=p_id for update;
    if not found then raise exception 'Question not found'; end if;
    if exists(select 1 from public.exam_items where question_id=p_id)
      or exists(select 1 from public.attempt_items where question_id=p_id)
    then raise exception 'This question is in use. Archive it instead.'; end if;
    delete from public.question_bank where question_id=p_id;
  elsif p_kind='SET' then
    select assessment_id into linked from public.exam_sets where exam_set_id=p_id for update;
    if not found then raise exception 'Exam not found'; end if;
    if exists(select 1 from public.exam_attempts where exam_set_id=p_id)
      or (nullif(linked,'') is not null and exists(select 1 from public.assessment_scores where assessment_id=linked))
    then raise exception 'This set has attempts or scores. Archive it instead.'; end if;
    delete from public.exam_sets where exam_set_id=p_id;
    if nullif(linked,'') is not null and not exists(select 1 from public.exam_sets where assessment_id=linked) then
      update public.cards set assessment_id='' where assessment_id=linked;
      delete from public.assessments where assessment_id=linked;
    end if;
  else raise exception 'Unknown resource'; end if;
  return true;
end $$;

-- Lock and verify eligibility immediately before invoking the normal server grader.
create or replace function public.pb_finalize_expired_exams(p_session_token text,p_set_id text)
returns integer language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare auth_result jsonb; target text; counter integer := 0; result jsonb;
begin
  auth_result := public.pb_validate_session(p_session_token, array['ADMIN']);
  if (auth_result->>'ok') is distinct from 'true' or (auth_result#>>'{data,role}') is distinct from 'ADMIN' then
    raise exception 'Administrator session required' using errcode='42501';
  end if;
  for target in select attempt_id from public.exam_attempts
    where attempt_status='IN_PROGRESS' and grace_deadline_utc < now()
      and (p_set_id='ALL' or exam_set_id=p_set_id)
    order by attempt_id for update skip locked
  loop
    result := public.pb_student_finalize_and_grade_attempt(p_session_token,target,'INITIAL_AUTO_GRADE');
    if result->>'ok' is distinct from 'true' then raise exception 'Could not finalize expired attempt'; end if;
    counter := counter + 1;
  end loop;
  return counter;
end $$;

create or replace function public.pb_admin_attempt_change(p_session_token text,p_id text,p_patch jsonb,p_remove boolean)
returns boolean language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare auth_result jsonb; a public.exam_attempts;
begin
  auth_result := public.pb_validate_session(p_session_token, array['ADMIN']);
  if (auth_result->>'ok') is distinct from 'true' or (auth_result#>>'{data,role}') is distinct from 'ADMIN' then
    raise exception 'Administrator session required' using errcode='42501';
  end if;
  select * into strict a from public.exam_attempts where attempt_id=p_id for update;
  if p_remove then
    delete from public.attempt_responses where attempt_id=p_id;
    delete from public.result_revisions where attempt_id=p_id;
    delete from public.exam_proctoring_events where attempt_id=p_id;
    delete from public.exam_integrity_reviews where attempt_id=p_id;
    delete from public.exam_integrity_events where attempt_id=p_id;
    delete from public.attempt_items where attempt_id=p_id;
    delete from public.exam_attempts where attempt_id=p_id;
  else
    if jsonb_typeof(p_patch) is distinct from 'object' then raise exception 'Invalid change'; end if;
    a := jsonb_populate_record(a,p_patch);
    update public.exam_attempts set
      attempt_status=a.attempt_status,
      grading_status=a.grading_status,
      publication_status=a.publication_status,
      explanation_status=a.explanation_status,
      auto_score_bp=a.auto_score_bp,
      manual_score_bp=a.manual_score_bp,
      total_score_bp=a.total_score_bp,
      percentage_bp=a.percentage_bp,
      passed_flag=a.passed_flag,
      current_result_revision_id=a.current_result_revision_id,
      effective_deadline_utc=a.effective_deadline_utc,
      grace_deadline_utc=a.grace_deadline_utc,
      active_lease_token=a.active_lease_token,
      invalidation_overturned=a.invalidation_overturned,
      invalidation_overturned_at_utc=a.invalidation_overturned_at_utc,
      invalidation_overturned_by_user_id=a.invalidation_overturned_by_user_id,
      invalidation_review_reason=a.invalidation_review_reason,
      updated_at_utc=now()
    where attempt_id=p_id;
  end if;
  return true;
end $$;

-- Only server-computed increments may be applied by the owner.
create or replace function public.pb_record_attempt_warning(p_session_token text,p_id text,p_kind text,p_previous integer)
returns boolean language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare auth_result jsonb; a public.exam_attempts; n integer;
begin
  auth_result := public.pb_validate_session(p_session_token,array['STUDENT','ADMIN']);
  if auth_result->>'ok' is distinct from 'true' then raise exception 'Session required' using errcode='42501'; end if;
  select * into strict a from public.exam_attempts where attempt_id=p_id
    and student_user_id=auth_result#>>'{data,userId}' and attempt_status='IN_PROGRESS' for update;
  perform set_config('app.pb_trusted_rpc','1',true);
  if p_kind='BLUR' and p_previous=coalesce(a.off_screen_warning_count,0) then
    update public.exam_attempts set off_screen_warning_count=p_previous+1, updated_at_utc=now() where attempt_id=p_id;
  elsif p_kind='COPY' and a.copy_policy_enabled_snapshot and p_previous=coalesce(a.copy_warning_count,0) then
    n := p_previous+1;
    if n>coalesce(nullif(a.max_copy_warnings_snapshot,0),3) then
      update public.exam_attempts set copy_warning_count=n, attempt_status='INVALIDATED_COPY_POLICY',
        invalidation_reason_code='COPY_POLICY_LIMIT_EXCEEDED',invalidated_at_utc=now(),
        active_lease_token='',updated_at_utc=now() where attempt_id=p_id;
    else
      update public.exam_attempts set copy_warning_count=n, updated_at_utc=now(),
        suspension_until_utc=now()+make_interval(secs=>coalesce(nullif(a.copy_suspension_seconds_snapshot,0),5))
        where attempt_id=p_id;
    end if;
  else raise exception 'Warning could not be recorded. Reload the attempt.'; end if;
  return true;
end $$;

revoke all on function public.pb_admin_attempt_change(text,text,jsonb,boolean) from public;
grant execute on function public.pb_admin_attempt_change(text,text,jsonb,boolean) to anon, authenticated;
revoke all on function public.pb_record_attempt_warning(text,text,text,integer) from public;
grant execute on function public.pb_record_attempt_warning(text,text,text,integer) to anon, authenticated;
revoke all on function public.pb_remove_unused_exam_resource(text,text,text) from public;
grant execute on function public.pb_remove_unused_exam_resource(text,text,text) to anon, authenticated;
revoke all on function public.pb_save_exam_draft_atomic(text,text,integer,jsonb,text,jsonb,jsonb,jsonb) from public;
grant execute on function public.pb_save_exam_draft_atomic(text,text,integer,jsonb,text,jsonb,jsonb,jsonb) to anon, authenticated;
revoke all on function public.pb_finalize_expired_exams(text,text) from public;
grant execute on function public.pb_finalize_expired_exams(text,text) to anon, authenticated;

create index if not exists idx_exam_proctoring_events_attempt on public.exam_proctoring_events(attempt_id);

-- Existing SELECT policies already include admins. Limit write policies to their operations.
do $$
declare t text;
begin
  foreach t in array array['billing_settings','tuition_invoices','tuition_invoice_items'] loop
    execute format('drop policy if exists %I on public.%I','Allow ADMIN write '||t,t);
    execute format('create policy billing_admin_insert on public.%I for insert to anon, authenticated with check ((select public.pb_rls_role()) = ''ADMIN'')',t);
    execute format('create policy billing_admin_update on public.%I for update to anon, authenticated using ((select public.pb_rls_role()) = ''ADMIN'') with check ((select public.pb_rls_role()) = ''ADMIN'')',t);
    execute format('create policy billing_admin_delete on public.%I for delete to anon, authenticated using ((select public.pb_rls_role()) = ''ADMIN'')',t);
  end loop;
end $$;
notify pgrst,'reload schema';
