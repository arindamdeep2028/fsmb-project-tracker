-- =============================================================================
-- FSMB · Tasklist: change the primary assignee (migration 40, public.tasklist_set_owner).
-- pgTAP; run with `supabase test db` (needs seed.sql personas). One transaction, rolled back: nothing is kept.
-- =============================================================================
begin;
create extension if not exists pgtap with schema extensions;
select plan(38);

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
-- a task's extra assigned people, as a sorted list of ids
create or replace function pg_temp.extras(p_task uuid) returns text language sql as $$
  select coalesce(string_agg(user_id::text, ',' order by user_id), '') from public.task_assignees where task_id = p_task;
$$;
-- everything of a task but its primary assignee and the edit stamps
create or replace function pg_temp.rest(p_task uuid) returns text language sql as $$
  select md5((to_jsonb(t) - 'assigned_to' - 'updated_at' - 'last_update' - 'last_update_at' - 'last_update_by')::text)
    from public.tasks t where id = p_task;
$$;
grant execute on function pg_temp.act_as(uuid), pg_temp.sys(), pg_temp.extras(uuid), pg_temp.rest(uuid) to authenticated, anon;

-- personas: admin rashidul …0001 | Department Head of P01 morsalin …0002 (also P01's PM) | PM of P02 abrar …0003
--   engineers: shorif …0011 (P01) | imam …0012 (P01, P02) | masrur …0013 (P01) | deep …0014 (P01; removed from P02)
--              araf …0015 (P02) | arif …0016 (P02)
-- P01: T01 …0101 shorif (Completed) | T02 …0102 imam (a …0105 imam, extra deep) | T03 …0103 masrur | T04 …0104 deep
-- P02: T02 …0202 arif | T03 …0203 imam (extras arif, araf)
select pg_temp.sys();
create temp table fp_before as
  select (select md5(string_agg(to_jsonb(i)::text, '|' order by i.id)) from public.daily_report_items i) as items,
         (select md5(string_agg(to_jsonb(r)::text, '|' order by id)) from public.daily_reports r) as reports,
         pg_temp.rest('bbbbbbbb-0000-0000-0000-000000000103') as t03,
         pg_temp.rest('bbbbbbbb-0000-0000-0000-000000000203') as p2t03;
grant select on fp_before to authenticated;

-- ===================================================================== A. engineer, main task of a colleague
select pg_temp.act_as('11111111-0000-0000-0000-000000000012');   -- imam, engineer member of P01
select is(public.tasklist_set_owner('bbbbbbbb-0000-0000-0000-000000000103', '11111111-0000-0000-0000-000000000011'),
          '{"changed": true, "kept_previous": false}'::jsonb,
          'an engineer member changes the primary assignee of a colleague''s main task');
select pg_temp.sys();
select is((select assigned_to from public.tasks where id = 'bbbbbbbb-0000-0000-0000-000000000103'), '11111111-0000-0000-0000-000000000011'::uuid, '…stored');
select is(pg_temp.rest('bbbbbbbb-0000-0000-0000-000000000103'), (select t03 from fp_before),
          '…status, progress, deadlines, allocation, dates and everything else of the task unchanged');
select ok(exists (select 1 from public.activity_log where task_id = 'bbbbbbbb-0000-0000-0000-000000000103' and action = 'Assigned' and ts >= now()
                    and actor_user_id = '11111111-0000-0000-0000-000000000012' and subject_user_id = '11111111-0000-0000-0000-000000000011'),
          '…written to the task history (Assigned, by whom, to whom)');
select ok(exists (select 1 from public.notifications where user_id = '11111111-0000-0000-0000-000000000011' and type = 'task_assigned' and created_at >= now()),
          '…and the new primary assignee is notified');
select is(pg_temp.extras('bbbbbbbb-0000-0000-0000-000000000103'), '', '…the previous one is not kept unless asked');

-- ===================================================================== B. subtask, duplicates, keep previous
-- P01-T02a: imam, extra deep. Deep becomes primary: listed once (his extra row goes); imam kept as an extra.
select pg_temp.act_as('11111111-0000-0000-0000-000000000013');   -- masrur, engineer member of P01
select is(public.tasklist_set_owner('bbbbbbbb-0000-0000-0000-000000000105', '11111111-0000-0000-0000-000000000014', true),
          '{"changed": true, "kept_previous": true}'::jsonb, 'an engineer changes a subtask''s primary assignee, keeping the previous one');
select pg_temp.sys();
select is((select assigned_to from public.tasks where id = 'bbbbbbbb-0000-0000-0000-000000000105'), '11111111-0000-0000-0000-000000000014'::uuid,
          '…the subtask''s new primary assignee');
select is(pg_temp.extras('bbbbbbbb-0000-0000-0000-000000000105'), '11111111-0000-0000-0000-000000000012',
          '…was an extra assigned person: no longer listed twice; the previous primary assignee is now an extra');
-- P02-T03: imam, extras arif + araf. Arif becomes primary without keeping imam: araf stays, arif leaves the extras.
select pg_temp.act_as('11111111-0000-0000-0000-000000000015');   -- araf, engineer member of P02
select lives_ok($$select public.tasklist_set_owner('bbbbbbbb-0000-0000-0000-000000000203', '11111111-0000-0000-0000-000000000016', false)$$,
          'an engineer makes an extra assigned person the primary one');
select pg_temp.sys();
select is(pg_temp.extras('bbbbbbbb-0000-0000-0000-000000000203'), '11111111-0000-0000-0000-000000000015',
          '…the other extra assigned people stay; the new primary one is listed once; the previous one is gone');
select is(pg_temp.rest('bbbbbbbb-0000-0000-0000-000000000203'), (select p2t03 from fp_before), '…nothing else of the task changed');
-- the same person again: nothing happens
select pg_temp.act_as('11111111-0000-0000-0000-000000000015');
select is(public.tasklist_set_owner('bbbbbbbb-0000-0000-0000-000000000203', '11111111-0000-0000-0000-000000000016', true),
          '{"changed": false, "kept_previous": false}'::jsonb, 'choosing the current primary assignee changes nothing');
select pg_temp.sys();
select is(pg_temp.extras('bbbbbbbb-0000-0000-0000-000000000203'), '11111111-0000-0000-0000-000000000015', '…not even the extras');

-- ===================================================================== C. every designation, any current member
select pg_temp.act_as('11111111-0000-0000-0000-000000000012');   -- imam (engineer) → morsalin (the project's PM)
select lives_ok($$select public.tasklist_set_owner('bbbbbbbb-0000-0000-0000-000000000104', '11111111-0000-0000-0000-000000000002')$$,
          'an engineer may choose any current member, a PM too');
select pg_temp.act_as('11111111-0000-0000-0000-000000000003');   -- abrar, PM of P02
select lives_ok($$select public.tasklist_set_owner('bbbbbbbb-0000-0000-0000-000000000202', '11111111-0000-0000-0000-000000000015')$$, 'the PM');
select pg_temp.act_as('11111111-0000-0000-0000-000000000002');   -- morsalin, Department Head of P01
select lives_ok($$select public.tasklist_set_owner('bbbbbbbb-0000-0000-0000-000000000101', '11111111-0000-0000-0000-000000000014')$$,
          'the Department Head (a completed task too)');
select pg_temp.act_as('11111111-0000-0000-0000-000000000001');   -- rashidul, Admin
select lives_ok($$select public.tasklist_set_owner('bbbbbbbb-0000-0000-0000-000000000202', '11111111-0000-0000-0000-000000000012')$$, 'the Admin');
select pg_temp.sys();
select is((select assigned_to from public.tasks where id = 'bbbbbbbb-0000-0000-0000-000000000202'), '11111111-0000-0000-0000-000000000012'::uuid, '…stored');
select is((select status::text from public.tasks where id = 'bbbbbbbb-0000-0000-0000-000000000101'), 'Completed', '…a completed task stays completed');

-- ===================================================================== D. refused
select pg_temp.act_as('11111111-0000-0000-0000-000000000003');
select throws_ok($$select public.tasklist_set_owner('bbbbbbbb-0000-0000-0000-000000000202', '11111111-0000-0000-0000-000000000013')$$, '23514', null,
          'the new primary assignee must be a current member of the project');
select throws_ok($$select public.tasklist_set_owner('bbbbbbbb-0000-0000-0000-000000000202', '11111111-0000-0000-0000-000000000014')$$, '23514', null,
          '…a removed member is not');
select throws_ok($$select public.tasklist_set_owner('bbbbbbbb-0000-0000-0000-000000000202', null)$$, '23502', null,
          'a task can never be left without a primary assignee');
select pg_temp.act_as('11111111-0000-0000-0000-000000000015');   -- araf: not a member of P01
select throws_ok($$select public.tasklist_set_owner('bbbbbbbb-0000-0000-0000-000000000103', '11111111-0000-0000-0000-000000000015')$$, 'P0002', null,
          'someone outside the project cannot');
select pg_temp.act_as('11111111-0000-0000-0000-000000000014');   -- deep: removed from P02
select throws_ok($$select public.tasklist_set_owner('bbbbbbbb-0000-0000-0000-000000000202', '11111111-0000-0000-0000-000000000016')$$, null, null,
          'a removed member cannot');
select pg_temp.act_as('11111111-0000-0000-0000-000000000003');   -- abrar: PM of P02 only
select throws_ok($$select public.tasklist_set_owner('bbbbbbbb-0000-0000-0000-000000000103', '11111111-0000-0000-0000-000000000011')$$, null, null,
          'a PM cannot on another project');
select pg_temp.sys();
update public.tasks set archived = true where id = 'bbbbbbbb-0000-0000-0000-000000000203';
select pg_temp.act_as('11111111-0000-0000-0000-000000000003');
select throws_ok($$select public.tasklist_set_owner('bbbbbbbb-0000-0000-0000-000000000203', '11111111-0000-0000-0000-000000000012')$$, '42501', null,
          'an archived task cannot be changed');
select pg_temp.sys();
update public.projects set archived = true where id = 'aaaaaaaa-0000-0000-0000-000000000002';
select pg_temp.act_as('11111111-0000-0000-0000-000000000003');
select throws_ok($$select public.tasklist_set_owner('bbbbbbbb-0000-0000-0000-000000000202', '11111111-0000-0000-0000-000000000016')$$, null, null,
          'nor a task of an archived project');
select pg_temp.sys();
update public.projects set archived = false where id = 'aaaaaaaa-0000-0000-0000-000000000002';
select ok(not has_function_privilege('anon', 'public.tasklist_set_owner(uuid, uuid, boolean)', 'execute'), 'anon cannot call it');

-- ===================================================================== E. nothing else opened up
-- the owner-change branch allows the primary assignee and nothing else
select pg_temp.act_as('11111111-0000-0000-0000-000000000012');   -- imam owns P01-T02
select set_config('app.owner_edit', 'on', true);
select throws_ok($$update public.tasks set assigned_to = '11111111-0000-0000-0000-000000000013', title = title || ' x'
                   where id = 'bbbbbbbb-0000-0000-0000-000000000102'$$, '42501', 'Only the assigned person can be changed here',
          'the owner-change path changes the primary assignee only (no other column)');
select throws_ok($$update public.tasks set assigned_to = '11111111-0000-0000-0000-000000000015'
                   where id = 'bbbbbbbb-0000-0000-0000-000000000102'$$, '23514', null, '…and only to a current member');
select set_config('app.owner_edit', '', true);
-- Responsibilities keeps its rules: an engineer reassigns only their own tasks there
select throws_ok($$select public.member_update_task('bbbbbbbb-0000-0000-0000-000000000103', '{"assigned_to": "11111111-0000-0000-0000-000000000013"}')$$,
          '42501', null, 'Responsibilities unchanged: an engineer still cannot reassign a colleague''s task there');
select throws_ok($$select public.tasklist_update_task('bbbbbbbb-0000-0000-0000-000000000103', '{"assigned_to": "11111111-0000-0000-0000-000000000013"}')$$,
          '22023', null, 'the Tasklist cell update still refuses assigned_to (only tasklist_set_owner changes it)');
-- a direct table update of a colleague's task still changes nothing
update public.tasks set assigned_to = '11111111-0000-0000-0000-000000000012' where id = 'bbbbbbbb-0000-0000-0000-000000000103';
select pg_temp.sys();
select is((select assigned_to from public.tasks where id = 'bbbbbbbb-0000-0000-0000-000000000103'), '11111111-0000-0000-0000-000000000011'::uuid,
          'a direct update by an engineer still changes nothing');
-- an engineer adding a person directly still follows the extra-assignee rules
select pg_temp.act_as('11111111-0000-0000-0000-000000000012');
select throws_ok($$insert into public.task_assignees (task_id, user_id) values ('bbbbbbbb-0000-0000-0000-000000000103', '11111111-0000-0000-0000-000000000011')$$,
          '23505', null, 'the primary assignee still cannot be added as an extra person too');
select pg_temp.sys();

select is((select count(*) from public.tasks where assigned_to is null), 0::bigint, 'no task without a primary assignee');
select is((select items from fp_before), (select md5(string_agg(to_jsonb(i)::text, '|' order by i.id)) from public.daily_report_items i),
          'daily report entries untouched');
select is((select reports from fp_before), (select md5(string_agg(to_jsonb(r)::text, '|' order by id)) from public.daily_reports r),
          'daily reports untouched');

select * from finish();
rollback;
