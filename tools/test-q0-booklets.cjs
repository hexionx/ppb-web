// Offline integration test. Install @electric-sql/pglite outside the application bundle.
// Run from the repo root with node tools/test-q0-booklets.cjs.
// The fixture supplies a minimal schema and mocked session/access helpers.
// Production portal policies and bootstrap still require a staging smoke test.
const { PGlite } = require('@electric-sql/pglite'),
  fs = require('fs'),
  assert = require('assert');
(async () => {
  const db = new PGlite(),
    sql = fs.readFileSync('supabase/migrations/20270101125058_q0_booklets.sql', 'utf8');
  const query = async (s) => (await db.query(s)).rows[0];
  let schema =
    'create role anon; create role authenticated; create role service_role; create schema ppb_private; create schema extensions;';
  for (let m of sql
    .split('CREATE OR REPLACE FUNCTION ppb_private.pb_admin_save')[0]
    .matchAll(/INSERT INTO public\.(\w+)\s*\(([^)]+)\) VALUES/gi)) {
    let cols = m[2]
      .split(',')
      .map((x) => x.trim())
      .filter((x) => x !== 'assigned_set_code')
      .map(
        (x) =>
          x +
          ' ' +
          (x === 'display_number'
            ? 'int'
            : /_utc$/.test(x)
              ? 'timestamptz'
              : /json$/.test(x)
                ? 'jsonb'
                : /^(invalidation_overturned|is_answered|passed_flag|is_flagged|copy_policy_enabled_snapshot)$/.test(
                      x,
                    )
                  ? 'boolean'
                  : /(_bp|_points|_count|_number|_no|_warnings_snapshot|_seconds_snapshot|_lock_snapshot|version)$/.test(
                        x,
                      ) && x !== 'copy_policy_version'
                    ? 'numeric'
                    : 'text'),
      );
    if (m[1] === 'exam_attempts') cols.push('time_used_seconds int,submitted_at_utc timestamptz');
    schema +=
      'create table ' + m[1] + '(' + cols.join(',') + ', primary key(' + cols[0].split(' ')[0] + '));';
  }
  await db.exec(
    schema +
      `
alter table attempt_responses add instructor_feedback text;create table audit_events(audit_id text,actor_user_id text,actor_role text,event_type text,target_entity_type text,target_entity_id text,summary_json jsonb,created_at_utc timestamptz);create table exam_sets(exam_set_id text,active_exam_version_id text,course_id text,exam_code text,status text,pdf_config jsonb,exam_mode text,copy_policy_enabled boolean,copy_policy_version text,max_copy_warnings int,copy_suspension_seconds int,max_integrity_invalidations_before_lock int,duration_minutes int,grace_seconds int,open_at_utc timestamptz,close_at_utc timestamptz,max_attempts int,pass_threshold_pct numeric,score_release_policy text,score_release_at_utc timestamptz,explanation_release_policy text,assessment_id text,aggregation_rule text,created_at_utc timestamptz);
create table exam_versions(exam_version_id text,randomize_options boolean,randomize_questions boolean,max_points_bp int);
create table exam_assignments(exam_set_id text,target_type text,student_user_id text,assignment_status text,updated_at_utc timestamptz,open_at_override_utc timestamptz,override_deadline_utc timestamptz,extra_attempts_granted int,extra_time_minutes int,copy_policy_accommodation_mode text,custom_max_copy_warnings int);
create table exam_sections(exam_version_id text,exam_section_id text,sort_order int,selection_mode text,pool_draw_count int,randomize_items_within_section boolean);
create table exam_items(exam_version_id text,exam_section_id text,exam_item_id text,question_id text,question_version_id text,sort_order int,lock_item_position boolean,lock_option_order boolean,points_bp int,negative_points_bp int);
create table question_versions(question_version_id text,question_type text,grading_mode text,grading_spec_private_json jsonb,default_points_bp int,negative_points_bp int,stimulus_id text,lock_option_order boolean);
create table question_options(question_version_id text,option_id text,option_key text,is_correct_private boolean,pin_position text,sort_order int);
create function pb_gen_id(text) returns text language sql as $$ select $1||gen_random_uuid() $$;
create function pb_ok(jsonb) returns jsonb language sql as $$select jsonb_build_object('ok',true,'data',$1)$$;
create function pb_err(text,text) returns jsonb language sql as $$select jsonb_build_object('ok',false,'error',$2)$$;
create function pb_validate_session(text,text[]) returns jsonb language sql as $$select public.pb_ok(jsonb_build_object('userId',$1,'role',case when $1='admin' then 'ADMIN' else 'STUDENT' end))$$;
create function pb_public_get_bootstrap() returns jsonb language sql as $$select '{}'::jsonb$$;
create function pb_student_can_access_exam(text,text) returns boolean language sql as $$select true$$;
create function pb_student_can_access_exam_solution_pdf(text,text) returns boolean language sql as $$select false$$;
create function pb_student_meets_exam_prerequisites(text,text) returns boolean language sql as $$select true$$;
create function pb_is_attempt_published_for_rls(text,text,text) returns boolean language sql as $$select $3='PUBLISHED'$$;
insert into exam_sets(exam_set_id,active_exam_version_id,status,score_release_policy,assessment_id,aggregation_rule) values('e','v','PUBLISHED','IMMEDIATE_AUTO','asm','LATEST_PUBLISHED');
insert into exam_versions values('v',false,true,100);
insert into exam_sections values('v','s',1);
insert into exam_items values('v','s','i','q','q',1,false,false,100,0);
insert into question_versions values('q','SINGLE_CHOICE','AUTO','{}');
insert into question_options values('q','a','A',true,'NONE',1),('q','b','B',false,'NONE',2);
`,
  );
  await db.exec(sql);
  for (const [fn, args, params] of [
    ['start_exam_attempt', 'text,text', '$1,$2'],
    ['finalize_and_grade_attempt', 'text,text,text', '$1,$2,$3'],
    ['list_accessible_exam_sets', 'text', '$1'],
    ['list_own_attempts', 'text,text,text', '$1,$2,$3'],
  ]) {
    await db.exec(
      `create function public.pb_student_${fn}(${args}) returns jsonb language sql security invoker set search_path=pg_catalog,pg_temp return ppb_private.pb_student_${fn}(${params});`,
    );
  }
  await db.exec(fs.readFileSync('tools/check-portal-rpcs.sql', 'utf8'));
  console.log('migration & portal checks passed');
  async function rpc(s) {
    let r = (await db.exec('begin;set local role anon; select ' + s + ' res;commit;'))[2].rows[0].res;
    assert(r.ok, JSON.stringify(r));
    return r.data;
  }
  for (const [mode, pdf] of [
    ['', false],
    ['1', false],
    ['DUAL', false],
    ['DUAL', true],
  ]) {
    let cfg = {
      paperPdfFileId: 'first',
      enableSetCodeQ0: true,
      expectedSetCode: mode,
      paperSourceMode: pdf ? 'pdf' : 'questions',
      set2PdfAttachment: { driveFileId: 'f' },
      set2AnswerKey: [
        { questionType: 'SINGLE_CHOICE', correctOptionIndex: 1, pointsBp: 100, negativePointsBp: 0 },
      ],
    };
    await db.query('update exam_sets set pdf_config=$1', [cfg]);
    let safe = (await rpc("pb_student_list_accessible_exam_sets('u')")).examSets[0].pdf_config;
    assert(!('set2AnswerKey' in safe || 'expectedSetCode' in safe));
    for (let code of mode === 'DUAL'
      ? ['1', '2', '', 'wrong', 'correct', 'wrong', 'correct']
      : ['1', '2', '']) {
      let a = (await rpc("pb_student_start_exam_attempt('u','e')")).attempt,
        id = a.attempt_id;
      assert.equal(
        (await rpc("pb_student_start_exam_attempt('u','e')")).attempt.assigned_set_code,
        a.assigned_set_code,
      );
      await db.exec(
        `insert into attempt_responses(response_id,attempt_id,attempt_item_id,response_payload_json,is_answered) select attempt_id,attempt_id,attempt_item_id,jsonb_build_object('selectedOptionId','a'),true from attempt_items where attempt_id='${id}'`,
      );
      if (code === 'wrong') code = a.assigned_set_code === '2' ? '1' : '2';
      if (code === 'correct') code = a.assigned_set_code;
      if (code) await rpc(`pb_student_record_q0('u','${id}','${code}')`);
      let result = (await rpc(`pb_student_finalize_and_grade_attempt('u','${id}','INITIAL_AUTO_GRADE')`))
        .attempt;
      let out = (await rpc(`pb_student_list_own_attempts('u',null,'${id}')`)).attempts[0].q0Outcome;
      console.log(mode || 'record', pdf, a.assigned_set_code, code, out?.status, result.total_score_bp);
      let trueScore = pdf && a.assigned_set_code === '2' ? 0 : 100;
      let expected =
        mode === '' ? 100 : !code || (mode === '1' && code === '2') ? 0 : pdf && code === '2' ? 0 : 100;
      if (mode === 'DUAL' && !pdf && code && code !== a.assigned_set_code) {
        let x = await query(
          `select alternate->'1'->'opts'->>0 first,option_order_json->>0 actual from ppb_private.q0_booklets join attempt_items using(attempt_id) where attempt_id='${id}'`,
        );
        expected = x.first === x.actual ? 100 : 0;
      }
      assert.equal(result.total_score_bp, expected);
      if (mode) {
        assert.equal(out.rawTrueTotalBp, trueScore);
        for (let forgive of [true, false]) {
          await rpc(`pb_admin_forgive_q0_set_code('admin','${id}',${forgive})`);
          assert.equal(
            (await query('select score_points from assessment_scores')).score_points,
            (forgive ? trueScore : expected) / 100,
          );
        }
      }
    }
  }
  await db.exec(
    'create function pb_normalize_short_answer(text,boolean,boolean,boolean) returns text language sql as $$select lower($1)$$',
  );
  for (const [type, answer, spec, second] of [
    ['TRUE_FALSE', { selectedOptionId: 'a' }, {}, { correctOptionIndex: 1 }],
    ['MULTIPLE_SELECT', { selectedOptionIds: ['a'] }, {}, { correctOptionIndices: [1] }],
    ['NUMERIC_RESPONSE', { numericText: '10' }, { targetValue: 10 }, { numericSpec: { targetValue: 12 } }],
    ['SHORT_ANSWER', { textResponse: 'yes' }, { acceptedAnswers: ['yes'] }, { acceptedAnswers: ['no'] }],
    [
      'COMPLEX_MULTIPLE_CHOICE',
      { statementDecisions: { a: 'YES', b: 'NO' } },
      {},
      { statementTruths: [false, true] },
    ],
  ]) {
    await db.query('update question_versions set question_type=$1,grading_spec_private_json=$2', [
      type,
      spec,
    ]);
    await db.query(
      "update exam_sets set pdf_config=jsonb_set(pdf_config,'{set2AnswerKey}',jsonb_build_array($1::jsonb))",
      [{ questionType: type, ...second, pointsBp: 100, negativePointsBp: 0 }],
    );
    for (let code of ['1', '2']) {
      let a = (await rpc("pb_student_start_exam_attempt('u','e')")).attempt,
        id = a.attempt_id;
      await db.query(
        "insert into attempt_responses(response_id,attempt_id,attempt_item_id,response_payload_json,is_answered,question_version_id) select attempt_id,attempt_id,attempt_item_id,$2,true,'q' from attempt_items where attempt_id=$1",
        [id, answer],
      );
      await rpc(`pb_student_record_q0('u','${id}','${code}')`);
      let result = (await rpc(`pb_student_finalize_and_grade_attempt('u','${id}','INITIAL_AUTO_GRADE')`))
        .attempt;
      assert.equal(result.total_score_bp, code === '1' ? 100 : 0, type);
    }
    console.log(type, 'passed');
  }
  await db.exec(`
create function public.test_manual(text,text,integer,jsonb) returns jsonb language sql security invoker set search_path=pg_catalog,pg_temp return ppb_private.pb_admin_save_manual_grading_atomic($1,$2,$3,$4);
update exam_sets set pdf_config='{"enableSetCodeQ0":true,"expectedSetCode":"2"}';`);
  let id = (await rpc("pb_student_start_exam_attempt('u','e')")).attempt.attempt_id;
  let item = (await query("select attempt_item_id from attempt_items where attempt_id='" + id + "'"))
    .attempt_item_id;
  await rpc(`pb_student_finalize_and_grade_attempt('u','${id}','INITIAL_AUTO_GRADE')`);
  let ver = (await query("select version from exam_attempts where attempt_id='" + id + "'")).version;
  let man = await rpc(
    `test_manual('admin','${id}',${ver},'[{"attemptItemId":"${item}","awardedPointsBp":70}]')`,
  );
  assert.equal(man.totalScoreBp, 0);
  assert.equal((await rpc(`pb_admin_forgive_q0_set_code('admin','${id}')`)).attempt.total_score_bp, 70);
  console.log('manual mark after void, forgiveness passed');
  await db.exec(`
update exam_sets set pdf_config='{"enableSetCodeQ0":true,"expectedSetCode":"DUAL"}';
update question_versions set question_type='SINGLE_CHOICE';
insert into question_versions select 'q'||n,'SINGLE_CHOICE','AUTO','{}',100,0,'',false from generate_series(2,6)n;
insert into exam_items select 'v','s','i'||n,'q'||n,'q'||n,n,n=3,false,100,0 from generate_series(2,6)n;
insert into question_options select 'q'||n,'o'||n||k,k::text,k=1,case when k=2 then 'FIXED' else 'NONE' end,k from generate_series(2,6)n,generate_series(1,4)k;`);
  for (let k = 0; k < 3; k++) {
    let a = (await rpc("pb_student_start_exam_attempt('u','e')")).attempt;
    let book = await query(
      `select alternate, (select jsonb_object_agg(display_number,jsonb_build_object('id',question_version_id,'opts',option_order_json)) from attempt_items where attempt_id='${a.attempt_id}') actual from ppb_private.q0_booklets where attempt_id='${a.attempt_id}'`,
    );
    let [one, two] =
      a.assigned_set_code === '1' ? [book.actual, book.alternate] : [book.alternate, book.actual];
    assert.deepEqual(
      Object.values(one).map((x) => x.id),
      ['q', 'q2', 'q3', 'q4', 'q5', 'q6'],
    );
    let sorted = (
      await db.query(
        "select question_version_id id from exam_items where not lock_item_position order by md5('v:SET2:'||exam_item_id)",
      )
    ).rows.map((x) => x.id);
    sorted.splice(2, 0, 'q3');
    assert.deepEqual(
      Object.values(two).map((x) => x.id),
      sorted,
    );
    assert.equal(two[3].opts[1], 'o32');
    let denied = (
      await db.exec(
        `begin;set local role anon;select pb_student_record_q0('other','${a.attempt_id}','2') res;commit;`,
      )
    )[2].rows[0].res;
    assert.equal(denied.ok, false);
    await rpc(`pb_student_finalize_and_grade_attempt('u','${a.attempt_id}','INITIAL_AUTO_GRADE')`);
    let deniedAdmin = (
      await db.exec(
        `begin;set local role anon;select pb_admin_forgive_q0_set_code('u','${a.attempt_id}') res;commit;`,
      )
    )[2].rows[0].res;
    assert.equal(deniedAdmin.ok, false);
  }
  console.log('locked items, pinned options and access guards passed');
  await db.close();
})().catch((e) => {
  console.error(e.stack, e.where, e.detail, e.position, e.internalQuery);
  process.exit(1);
});
