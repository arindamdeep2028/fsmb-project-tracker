-- =============================================================================
-- FSMB · Projects-module departments and categories (migration 39).
-- pgTAP; run with `supabase test db` (needs seed.sql personas). One transaction, rolled back: nothing is kept.
-- =============================================================================
begin;
create extension if not exists pgtap with schema extensions;
select plan(26);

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
create or replace function pg_temp.cat(p_name text) returns uuid language sql security definer as $$
  select id from public.project_categories where name = p_name $$;
create or replace function pg_temp.depts(p uuid) returns text language sql security definer as $$
  select coalesce(string_agg(department::text, ',' order by department), '') from public.project_departments where project_id = p $$;
create or replace function pg_temp.cats(p uuid) returns text language sql security definer as $$
  select coalesce(string_agg(c.name, ',' order by c.name), '') from public.project_category_links l join public.project_categories c on c.id = l.category_id where l.project_id = p $$;
grant execute on function pg_temp.act_as(uuid), pg_temp.sys(), pg_temp.cat(text), pg_temp.depts(uuid), pg_temp.cats(uuid) to authenticated, anon;

-- personas: admin rashidul …0001 | Dept Head morsalin …0002 (heads P01's department) | PM abrar …0003 (P02)
--           imam …0012 (engineer in P01 and P02) | P01 …0001 | P02 …0002 | P03 …0003
select pg_temp.sys();

-------------------------------------------------------------------------- backfill and seed
select is((select count(*)::int from public.projects p where not exists (select 1 from public.project_departments d where d.project_id = p.id and d.department = p.category)),
          0, 'Every project has its current category as a department');
select is((select count(*)::int from public.project_categories where name in ('Production', 'Customer Service', 'Sample Measurement and Application Report', 'Sales', 'R&D', 'Open Project') and active),
          6, 'The six initial categories exist and are active');

-------------------------------------------------------------------------- Admin
select pg_temp.act_as('11111111-0000-0000-0000-000000000001');
select lives_ok($$select public.set_project_classification('aaaaaaaa-0000-0000-0000-000000000001', array['Software', 'Embedded']::public.project_category[],
                    array[pg_temp.cat('Production'), pg_temp.cat('R&D')])$$, 'Admin sets two departments and two categories');
select is(pg_temp.depts('aaaaaaaa-0000-0000-0000-000000000001'), 'Software,Embedded', '…both departments are stored');
select is(pg_temp.cats('aaaaaaaa-0000-0000-0000-000000000001'), 'Production,R&D', '…both categories are stored');
select is((select count(*)::int from public.projects where id = 'aaaaaaaa-0000-0000-0000-000000000001'), 1, '…on the same single project record');
select lives_ok($$select public.set_project_classification('aaaaaaaa-0000-0000-0000-000000000001', array['Mechanical']::public.project_category[],
                    array[pg_temp.cat('R&D'), pg_temp.cat('Open Project')])$$, 'Admin changes them: one removed, one added');
select is(pg_temp.depts('aaaaaaaa-0000-0000-0000-000000000001'), 'Mechanical', '…the removed department is gone');
select is(pg_temp.cats('aaaaaaaa-0000-0000-0000-000000000001'), 'Open Project,R&D', '…Production removed, Open Project added');
select is((select category::text from public.projects where id = 'aaaaaaaa-0000-0000-0000-000000000001'), 'Mechanical', 'projects.category follows the first department');
select throws_ok($$select public.set_project_classification('aaaaaaaa-0000-0000-0000-000000000001', '{}'::public.project_category[], '{}')$$,
                 '22023', null, 'At least one department is required');
select lives_ok($$insert into public.project_categories (name) values ('  Field   Trials ')$$, 'Admin creates a category');
select is((select name from public.project_categories where lower(name) = 'field trials'), 'Field Trials', '…its name is tidied');
select throws_ok($$insert into public.project_categories (name) values ('field trials')$$, '23505', null, 'Names are unique ignoring case');
select lives_ok($$update public.project_categories set active = false where name = 'Open Project'$$, 'Admin deactivates a category');
select is(pg_temp.cats('aaaaaaaa-0000-0000-0000-000000000001'), 'Open Project,R&D', '…projects keep it');
select lives_ok($$select public.set_project_classification('aaaaaaaa-0000-0000-0000-000000000001', array['Mechanical']::public.project_category[],
                    array[pg_temp.cat('R&D'), pg_temp.cat('Open Project')])$$, '…and may keep it when saved again');
select throws_ok($$select public.set_project_classification('aaaaaaaa-0000-0000-0000-000000000002', array['Mechanical']::public.project_category[],
                    array[pg_temp.cat('Open Project')])$$, '23514', null, '…but it cannot be added to another project');

-------------------------------------------------------------------------- Department Head of P01's department
select pg_temp.act_as('11111111-0000-0000-0000-000000000002');
select lives_ok($$select public.set_project_classification('aaaaaaaa-0000-0000-0000-000000000001', array['Software', 'Optical']::public.project_category[],
                    array[pg_temp.cat('Sales')])$$, 'The head of the project''s department may change them');
select throws_ok($$select public.set_project_classification('aaaaaaaa-0000-0000-0000-000000000002', array['Software']::public.project_category[], '{}')$$,
                 '42501', null, 'A Department Head of another department may not');
select throws_ok($$insert into public.project_categories (name) values ('DH category')$$, '42501', null, 'Only an Admin creates categories');
select is_empty($$update public.project_categories set name = 'hijack' where name = 'Sales' returning 1$$, 'Only an Admin renames categories');

-------------------------------------------------------------------------- PM and engineer
select pg_temp.act_as('11111111-0000-0000-0000-000000000003');
select throws_ok($$select public.set_project_classification('aaaaaaaa-0000-0000-0000-000000000002', array['Software']::public.project_category[], '{}')$$,
                 '42501', null, 'The project PM may not change departments or categories (as before for the category)');
select pg_temp.act_as('11111111-0000-0000-0000-000000000012');
select throws_ok($$insert into public.project_departments (project_id, department) values ('aaaaaaaa-0000-0000-0000-000000000001', 'Embedded')$$,
                 '42501', null, 'No direct writes to project departments');
select is((select count(*)::int from public.project_departments where project_id = 'aaaaaaaa-0000-0000-0000-000000000003'), 0,
          'An engineer does not read the departments of a project they cannot see');

select pg_temp.sys();
select is((select count(*)::int from (select code from public.projects group by code having count(*) > 1) d), 0, 'No project record was duplicated');

select * from finish();
rollback;
