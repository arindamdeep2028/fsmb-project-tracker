-- =============================================================================
-- Migration 39 · Projects module: several departments and several categories per project
--
-- Additive only. No existing table, column, policy, trigger or row is removed or rewritten; tasks, reports,
-- members, permissions and the organisational departments are untouched.
--
-- A. Project departments. The Projects module groups projects by four departments: Software, Embedded,
--    Mechanical, Optical: the values of the existing public.project_category enum (migration 24), which every
--    project already carries in projects.category. public.project_departments holds one or more of them per
--    project; every existing project gets its current projects.category as its first row (nothing is lost).
--    projects.category stays: it is kept equal to the project's first department (Software, Embedded, Optical,
--    Mechanical order) so anything that reads it keeps working. A project inserted any other way gets its
--    projects.category as its department automatically.
--    NOT the same as public.departments / projects.department_id (Electrical, HR, …): that organisational
--    department still decides Department Head access, unchanged.
--
-- B. Categories. public.project_categories: Admin-managed (create, rename, activate / deactivate; no delete, so
--    assignments and history stay). Seeded with Production, Customer Service, Sample Measurement and Application
--    Report, Sales, R&D, Open Project. Names are unique ignoring case and surrounding spaces.
--    public.project_category_links: any number of categories per project.
--
-- C. public.set_project_classification(project, departments[], categories[]) replaces a project's departments
--    and categories in one step. Allowed for exactly those who may already change a project's category
--    (app.projects_category_guard, migration 24): an Admin or the head of the project's (organisational)
--    department. At least one department; a category being added must be active (an inactive one the project
--    already has may stay).
--
-- Reading: a project's departments and categories are readable by anyone who can see the project
-- (app.can_see_project, the projects read policy); the category list by every signed-in user.
-- Rollback: supabase/rollback_20261001000039.sql
-- =============================================================================

-- ---------------------------------------------------------------- A. project departments
create table public.project_departments (
  project_id  uuid not null references public.projects (id) on delete cascade,
  department  public.project_category not null,
  added_at    timestamptz not null default now(),
  added_by    uuid default auth.uid() references public.profiles (id) on delete set null,
  primary key (project_id, department)
);
comment on table public.project_departments is
  'Projects-module departments of a project (Software, Embedded, Optical, Mechanical); one or more. Not public.departments.';
create index project_departments_dept_idx on public.project_departments (department);
alter table public.project_departments enable row level security;
create policy project_departments_read on public.project_departments for select to authenticated
  using (app.can_see_project(project_id));
grant select on public.project_departments to authenticated;

-- every existing project keeps its current category as its department
insert into public.project_departments (project_id, department, added_by)
select id, category, null from public.projects
on conflict do nothing;

-- a project created any way gets its projects.category as its first department
create or replace function app.projects_after_insert_department() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.project_departments (project_id, department) values (new.id, new.category) on conflict do nothing;
  return null;
end $$;
create trigger projects_after_insert_department after insert on public.projects
  for each row execute function app.projects_after_insert_department();

-- ---------------------------------------------------------------- B. categories
create table public.project_categories (
  id          uuid primary key default gen_random_uuid(),
  name        text not null constraint project_categories_name_length check (length(btrim(name)) between 1 and 80),
  active      boolean not null default true,
  sort_order  integer not null default 0,
  created_at  timestamptz not null default now(),
  created_by  uuid default auth.uid() references public.profiles (id) on delete set null,
  updated_at  timestamptz not null default now()
);
create unique index project_categories_name_key on public.project_categories (lower(btrim(name)));
alter table public.project_categories enable row level security;
create policy project_categories_read on public.project_categories for select to authenticated using (true);
create policy project_categories_admin_insert on public.project_categories for insert to authenticated
  with check ((select app.is_admin()));
create policy project_categories_admin_update on public.project_categories for update to authenticated
  using ((select app.is_admin())) with check ((select app.is_admin()));
grant select, insert, update (name, active, sort_order) on public.project_categories to authenticated;

create or replace function app.project_categories_before_write() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.name := regexp_replace(btrim(new.name), '\s+', ' ', 'g');
  new.updated_at := now();
  if tg_op = 'INSERT' then
    new.created_at := now(); new.created_by := coalesce(auth.uid(), new.created_by);
    if new.sort_order = 0 then
      new.sort_order := coalesce((select max(sort_order) from public.project_categories), 0) + 1;
    end if;
  else
    new.id := old.id; new.created_at := old.created_at; new.created_by := old.created_by;
  end if;
  return new;
end $$;
create trigger project_categories_before_write before insert or update on public.project_categories
  for each row execute function app.project_categories_before_write();

insert into public.project_categories (name, sort_order) values
  ('Production', 1), ('Customer Service', 2), ('Sample Measurement and Application Report', 3),
  ('Sales', 4), ('R&D', 5), ('Open Project', 6);

create table public.project_category_links (
  project_id   uuid not null references public.projects (id) on delete cascade,
  category_id  uuid not null references public.project_categories (id) on delete restrict,
  added_at     timestamptz not null default now(),
  added_by     uuid default auth.uid() references public.profiles (id) on delete set null,
  primary key (project_id, category_id)
);
create index project_category_links_category_idx on public.project_category_links (category_id);
alter table public.project_category_links enable row level security;
create policy project_category_links_read on public.project_category_links for select to authenticated
  using (app.can_see_project(project_id));
grant select on public.project_category_links to authenticated;

-- ---------------------------------------------------------------- C. one place that changes them
create or replace function public.set_project_classification(p_project uuid, p_departments public.project_category[], p_categories uuid[])
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_proj  public.projects;
  v_depts public.project_category[] := array(select distinct d from unnest(coalesce(p_departments, '{}')) d where d is not null order by d);
  v_cats  uuid[] := array(select distinct c from unnest(coalesce(p_categories, '{}')) c where c is not null);
  v_bad   text;
begin
  if auth.uid() is null or not app.session_ok() then
    raise exception 'Sign in again' using errcode = '42501';
  end if;
  select * into v_proj from public.projects where id = p_project;
  if not found then raise exception 'Not found' using errcode = 'P0002'; end if;
  if not (app.is_admin() or app.heads_department(v_proj.department_id)) then
    raise exception 'Only an admin or the head of this department can change a project''s departments and categories'
      using errcode = '42501';
  end if;
  if cardinality(v_depts) = 0 then
    raise exception 'Choose at least one department' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(v_cats) c where not exists (select 1 from public.project_categories pc where pc.id = c)) then
    raise exception 'Unknown category' using errcode = '23503';
  end if;
  select string_agg(pc.name, ', ') into v_bad from public.project_categories pc
   where pc.id = any (v_cats) and not pc.active
     and not exists (select 1 from public.project_category_links l where l.project_id = p_project and l.category_id = pc.id);
  if v_bad is not null then
    raise exception 'Inactive categories cannot be added: %', v_bad using errcode = '23514';
  end if;

  delete from public.project_departments where project_id = p_project and department <> all (v_depts);
  insert into public.project_departments (project_id, department) select p_project, d from unnest(v_depts) d on conflict do nothing;
  delete from public.project_category_links where project_id = p_project and category_id <> all (v_cats);
  insert into public.project_category_links (project_id, category_id) select p_project, c from unnest(v_cats) c on conflict do nothing;

  -- projects.category follows the first department (the guard trigger allows exactly the same people)
  if v_proj.category is distinct from v_depts[1] then
    update public.projects set category = v_depts[1] where id = p_project;
  end if;
end $$;
revoke execute on function public.set_project_classification(uuid, public.project_category[], uuid[]) from public, anon;
grant execute on function public.set_project_classification(uuid, public.project_category[], uuid[]) to authenticated, service_role;
