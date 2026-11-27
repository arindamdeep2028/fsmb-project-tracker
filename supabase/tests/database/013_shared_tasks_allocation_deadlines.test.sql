-- =============================================================================
-- FSMB · Shared tasks, allocations, deadlines and typed report entries (migration 37).
-- pgTAP; run with `supabase test db` (needs seed.sql personas). One transaction, rolled back: nothing is kept.
-- =============================================================================
begin;
create extension if not exists pgtap with schema extensions;
select plan(41);

create or replace function pg_temp.act_as(p_uid uuid) returns void language plpgsql as $$
begin
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_uid::text, true);
  perform set_config('role', 'authenticated', true);
end $$;
create or replace function pg_temp.sys() returns void language plpgsql as $$
begin
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
end $$;
grant execute on function pg_temp.act_as(uuid), pg_temp.sys() to authenticated, anon;

-- personas: admin rashidul …0001 | Dept Head of P01 morsalin …0002 | PM P02 abrar …0003 | imam …0012 (P01, P02)
--           araf …0015 (P02 only) | masrur …0013 (P01)
-- P02: T01 …0201 araf 30% | T02 …0202 arif 40% | T03 …0203 imam 30%
-- P01: T02 …0102 imam (subtasks a …0105 imam 50%, b …0106 shorif 50%) | T03 …0103 masrur | T04 …0104 deep
select pg_temp.sys();
create temp table fp_before as
  select (select md5(string_agg(to_jsonb(i)::text, '|' order by i.id)) from public.daily_report_items i
            join public.daily_reports r on r.id = i.report_id where r.report_date < app.dhaka_today()) as items,
         (select md5(string_agg(to_jsonb(r)::text, '|' order by id)) from public.daily_reports r where r.report_date < app.dhaka_today()) as reports;
grant select on fp_before to authenticated;

-- ===================================================================== A. allocation
select pg_temp.act_as('11111111-0000-0000-0000-000000000012');   -- imam, engineer member of P02
select lives_ok($$select public.set_task_allocation('bbbbbbbb-0000-0000-0000-000000000201', 20)$$,
          'an engineer member sets the allocation of a colleague''s main task');
select pg_temp.sys();
select is((select contribution_pct from public.tasks where id = 'bbbbbbbb-0000-0000-0000-000000000201'), 20.00::numeric(5,2), '…stored');
select is((select sibling_share from public.task_rollup where task_id = 'bbbbbbbb-0000-0000-0000-000000000201'), round(20 / 90.0, 6),
          '…and weighted by the unchanged Share logic, relative to the project''s other main tasks (20 of 90)');
select ok(exists (select 1 from public.activity_log where task_id = 'bbbbbbbb-0000-0000-0000-000000000201' and ts >= now()), '…and logged');
select pg_temp.act_as('11111111-0000-0000-0000-000000000012');
select throws_ok($$select public.set_task_allocation('bbbbbbbb-0000-0000-0000-000000000201', 50)$$, '23514', null,
          'main-task allocations may not add up to more than 100%');
select lives_ok($$select public.set_task_allocation('bbbbbbbb-0000-0000-0000-000000000202', 10)$$, 'lowering an allocation is always accepted');
select lives_ok($$select public.set_task_allocation('bbbbbbbb-0000-0000-0000-000000000202', null)$$, 'empty = automatic');
select throws_ok($$select public.set_task_allocation('bbbbbbbb-0000-0000-0000-000000000202', 100.5)$$, '22023', null, 'more than 100% is refused');
update public.tasks set contribution_pct = 5 where id = 'bbbbbbbb-0000-0000-0000-000000000201';   -- RLS: no row for an engineer
select pg_temp.sys();
select is((select contribution_pct from public.tasks where id = 'bbbbbbbb-0000-0000-0000-000000000201'), 20.00::numeric(5,2),
          'a direct table update of a colleague''s task still changes nothing (only set_task_allocation does)');
-- subtasks: relative to the other subtasks of their task
select pg_temp.act_as('11111111-0000-0000-0000-000000000012');
select throws_ok($$select public.set_task_allocation('bbbbbbbb-0000-0000-0000-000000000105', 60)$$, '23514', null,
          'subtask allocations under one task may not add up to more than 100%');
select lives_ok($$select public.set_task_allocation('bbbbbbbb-0000-0000-0000-000000000106', 40)$$, 'an engineer sets a colleague''s subtask allocation');
select pg_temp.sys();
select is((select sibling_share from public.task_rollup where task_id = 'bbbbbbbb-0000-0000-0000-000000000106'), round(40 / 90.0, 6),
          '…weighted among its task''s subtasks only (40 of 90)');
-- locked
update public.tasks set contribution_locked = true where id = 'bbbbbbbb-0000-0000-0000-000000000203';
select pg_temp.act_as('11111111-0000-0000-0000-000000000012');
select throws_ok($$select public.set_task_allocation('bbbbbbbb-0000-0000-0000-000000000203', 25)$$, '42501', null, 'a locked allocation is refused for an engineer');
select pg_temp.act_as('11111111-0000-0000-0000-000000000003');   -- abrar, PM of P02
select lives_ok($$select public.set_task_allocation('bbbbbbbb-0000-0000-0000-000000000203', 25)$$, '…and changed by the PM');
select pg_temp.act_as('11111111-0000-0000-0000-000000000015');   -- araf: not a member of P01
select throws_ok($$select public.set_task_allocation('bbbbbbbb-0000-0000-0000-000000000103', 10)$$, 'P0002', null, 'someone outside the project cannot');

-- ===================================================================== B. deadlines
select pg_temp.act_as('11111111-0000-0000-0000-000000000012');   -- imam
select throws_ok($$select public.tasklist_set_deadline('bbbbbbbb-0000-0000-0000-000000000201', date '2026-12-23')$$, '42501', null,
          'an engineer cannot set a deadline from the Tasklist');
select throws_ok($$select public.set_task_end_date('bbbbbbbb-0000-0000-0000-000000000203', date '2026-12-23')$$, '42501', null,
          '…nor the End Date, even on their own task');
select throws_ok($$update public.tasks set planned_due_at = now() + interval '3 days' where id = 'bbbbbbbb-0000-0000-0000-000000000203'$$, '42501', null,
          '…nor by a direct update of their own task');
select throws_ok($$select public.grant_extension('bbbbbbbb-0000-0000-0000-000000000203', now() + interval '5 days', 'x')$$, '42501', null,
          '…nor an extension');
select lives_ok($$select public.member_update_task('bbbbbbbb-0000-0000-0000-000000000203', '{"title":"Own task, still editable"}')$$,
          'the engineer still edits the other details of their own task');
select pg_temp.act_as('11111111-0000-0000-0000-000000000003');   -- abrar, PM of P02
select lives_ok($$select public.tasklist_set_deadline('bbbbbbbb-0000-0000-0000-000000000202', date '2026-12-26')$$, 'a PM sets a deadline');
select pg_temp.act_as('11111111-0000-0000-0000-000000000002');   -- morsalin, Department Head of P01
select lives_ok($$select public.set_task_end_date('bbbbbbbb-0000-0000-0000-000000000104', date '2026-12-28')$$, 'a Department Head sets a deadline');
select pg_temp.act_as('11111111-0000-0000-0000-000000000001');   -- Admin
select lives_ok($$select public.tasklist_set_deadline('bbbbbbbb-0000-0000-0000-000000000201', date '2026-12-29')$$, 'an Admin sets a deadline');
select pg_temp.sys();
select is((select (effective_due_at at time zone 'Asia/Dhaka')::date from public.tasks where id = 'bbbbbbbb-0000-0000-0000-000000000201'),
          date '2026-12-29', '…stored as the task''s one deadline');

-- ===================================================================== C. no duplicate names at one level
select pg_temp.act_as('11111111-0000-0000-0000-000000000012');   -- imam, member of P01
select throws_ok($$insert into public.tasks (project_id, title, assigned_to, assigned_by, created_by, code)
                   select project_id, title, '11111111-0000-0000-0000-000000000012', '11111111-0000-0000-0000-000000000012', '11111111-0000-0000-0000-000000000012', null
                     from public.tasks where id = 'bbbbbbbb-0000-0000-0000-000000000103'$$, '23514', null,
          'a second main task with the same name is refused');
select throws_ok($$insert into public.tasks (project_id, title, assigned_to, assigned_by, created_by, code)
                   select project_id, '  ' || upper(title) || '  ', '11111111-0000-0000-0000-000000000012', '11111111-0000-0000-0000-000000000012', '11111111-0000-0000-0000-000000000012', null
                     from public.tasks where id = 'bbbbbbbb-0000-0000-0000-000000000103'$$, '23514', null,
          '…whatever its case or spacing');
select lives_ok($$insert into public.tasks (project_id, parent_id, title, assigned_to, assigned_by, created_by, code)
                  select t.project_id, 'bbbbbbbb-0000-0000-0000-000000000104', s.title, '11111111-0000-0000-0000-000000000012', '11111111-0000-0000-0000-000000000012', '11111111-0000-0000-0000-000000000012', null
                    from public.tasks t, public.tasks s where t.id = 'bbbbbbbb-0000-0000-0000-000000000104' and s.id = 'bbbbbbbb-0000-0000-0000-000000000105'$$,
          'the same name under another task is a different subtask (allowed)');

-- ===================================================================== D. daily report entries typed by name
select lives_ok($$select public.save_daily_report(jsonb_build_object('project_id', (select project_id from public.tasks where id = 'bbbbbbbb-0000-0000-0000-000000000102'),
                    'update_text', 'pgTAP typed entries', 'items', jsonb_build_array(
                      jsonb_build_object('new', jsonb_build_object('parent_title', 'pgTAP field   test'), 'status_after', 'In progress', 'progress_after', 40, 'work_text', 'Planned the test'),
                      jsonb_build_object('new', jsonb_build_object('parent_id', 'bbbbbbbb-0000-0000-0000-000000000103', 'subtask_title', 'pgTAP notes'), 'status_after', 'In progress', 'progress_after', 10, 'work_text', 'Notes'))))$$,
          'an engineer reports on a new main task and a new subtask (under a colleague''s task) typed by name');
select pg_temp.sys();
select is((select count(*)::int from public.tasks where app.task_name_key(title) = 'pgtap field test' and parent_id is null and not archived), 1, '…the main task now exists once');
select ok((select assigned_to = '11111111-0000-0000-0000-000000000012' and progress_pct = 40 and status = 'In progress'
             from public.tasks where app.task_name_key(title) = 'pgtap field test'), '…assigned to the reporter, with the entry''s status and progress applied');
select ok(exists (select 1 from public.tasks where parent_id = 'bbbbbbbb-0000-0000-0000-000000000103' and title = 'pgTAP notes'
                    and assigned_to = '11111111-0000-0000-0000-000000000012'), '…the subtask exists under that task, assigned to the reporter');
select is((select count(*)::int from public.daily_report_items i join public.daily_reports r on r.id = i.report_id
            where r.user_id = '11111111-0000-0000-0000-000000000012' and r.report_date = app.dhaka_today()
              and i.task_title in ('pgTAP field   test', 'pgTAP field test', 'pgTAP notes')), 2, '…and both entries are in the report');
select pg_temp.act_as('11111111-0000-0000-0000-000000000012');
select lives_ok($$select public.save_daily_report(jsonb_build_object('project_id', (select project_id from public.tasks where id = 'bbbbbbbb-0000-0000-0000-000000000102'),
                    'update_text', 'pgTAP typed entries again', 'items', jsonb_build_array(
                      jsonb_build_object('new', jsonb_build_object('parent_title', 'PGTAP Field Test'), 'status_after', 'In progress', 'progress_after', 55, 'work_text', 'More'),
                      jsonb_build_object('new', jsonb_build_object('parent_id', 'bbbbbbbb-0000-0000-0000-000000000102', 'subtask_title', ' insert  CALIBRATION figures '), 'status_after', 'In progress', 'progress_after', 90, 'work_text', 'Figures'))))$$,
          'the same names again (other case and spacing), and the name of an existing subtask of mine');
select pg_temp.sys();
select is((select count(*)::int from public.tasks where app.task_name_key(title) = 'pgtap field test' and not archived), 1, '…no duplicate task was made');
select is((select progress_pct from public.tasks where app.task_name_key(title) = 'pgtap field test'), 55.00::numeric(5,2), '…the same record was updated');
select is((select count(*)::int from public.tasks where parent_id = 'bbbbbbbb-0000-0000-0000-000000000102' and not archived), 2, '…the existing subtask was used, not copied');
select is((select progress_pct from public.tasks where id = 'bbbbbbbb-0000-0000-0000-000000000105'), 90.00::numeric(5,2), '…and its progress updated');
select pg_temp.act_as('11111111-0000-0000-0000-000000000012');
select throws_ok($$select public.save_daily_report(jsonb_build_object('project_id', (select project_id from public.tasks where id = 'bbbbbbbb-0000-0000-0000-000000000102'),
                    'update_text', 'x', 'items', jsonb_build_array(jsonb_build_object('new', jsonb_build_object('parent_title', (select title from public.tasks where id = 'bbbbbbbb-0000-0000-0000-000000000103')),
                      'status_after', 'In progress', 'progress_after', 5, 'work_text', 'x'))))$$, '23514', null,
          'a typed name that is a colleague''s task is refused, not duplicated');
select throws_ok($$select public.save_daily_report(jsonb_build_object('project_id', (select project_id from public.tasks where id = 'bbbbbbbb-0000-0000-0000-000000000102'),
                    'update_text', 'x', 'items', jsonb_build_array(
                      jsonb_build_object('new', jsonb_build_object('parent_title', 'pgTAP twice'), 'status_after', 'In progress', 'progress_after', 5, 'work_text', 'x'),
                      jsonb_build_object('new', jsonb_build_object('parent_title', 'PGTAP  TWICE'), 'status_after', 'In progress', 'progress_after', 5, 'work_text', 'x'))))$$, '23514', null,
          'two entries naming the same task are refused (nothing saved)');
select pg_temp.sys();
select is((select count(*)::int from public.tasks where app.task_name_key(title) = 'pgtap twice'), 0, '…and the refused report created no task');
select ok((select items is not distinct from (select md5(string_agg(to_jsonb(i)::text, '|' order by i.id)) from public.daily_report_items i
                    join public.daily_reports r on r.id = i.report_id where r.report_date < app.dhaka_today())
              and reports is not distinct from (select md5(string_agg(to_jsonb(r)::text, '|' order by id)) from public.daily_reports r where r.report_date < app.dhaka_today())
             from fp_before), 'earlier report history (reports and their entries) is untouched');

select * from finish();
rollback;
