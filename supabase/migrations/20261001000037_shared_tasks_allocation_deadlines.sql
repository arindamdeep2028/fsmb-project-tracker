-- 20261001000037_shared_tasks_allocation_deadlines.sql
-- Responsibilities, Tasklist and Daily Reports work on the same task / subtask records (public.tasks).
--
-- A. Allocation      public.set_task_allocation(task, pct): the task's allocation (contribution_pct, the existing
--                    "share" of the Share-weighting). Every current member of the project sets it on any task or
--                    subtask of the project (engineers are responsible for allocations); the project's PM,
--                    Department Head and Admin keep their existing right. A locked allocation (contribution_locked)
--                    is changed by those managers only. Null = automatic (shares what the siblings leave). The
--                    allocations set under one parent (main tasks: the project) may add up to 100% at most; a
--                    change that lowers a value is always accepted (older data above 100% can be corrected).
--                    The weights themselves are calculated exactly as before (app.task_weights, unchanged):
--                    a main task relative to the project's other main tasks, a subtask relative to its siblings.
-- B. Deadlines       Admin, project PM and Department Head set and change deadlines; engineers cannot, on any
--                    path: public.tasklist_set_deadline now needs a manager (it was every member, migration 32), the
--                    Tasklist branch of app.tasks_before_write no longer accepts deadline columns, and a new guard in
--                    the same trigger refuses any deadline change by a non-manager. Deadline data is not touched.
--                    Subtasks: every member of the project adds them under any main task of it (was: only under a
--                    task the member could see through app.can_see_task, i.e. their own; the plan itself has been
--                    visible to every member since migration 21).
-- C. No duplicates   a new task (or subtask) may not repeat the name of a live task at the same level of the same
--                    project (same parent; case, surrounding and repeated spaces ignored). Checked in the trigger
--                    under an advisory lock, so two people adding the same name at once still get one task.
--                    System / import inserts (no signed-in user) are not checked. Existing tasks are not touched.
-- D. Daily reports   public.save_daily_report(p): an entry may name a task or subtask by text instead of choosing one
--                    ("new" = {"parent_id"?, "parent_title"?, "subtask_title"?}). The database finds the live task
--                    with that name at that level and uses it, or creates it (assigned to the report's person,
--                    through the normal task rules); then the entry is saved exactly as before (one entry per task,
--                    the report-item triggers update status / progress, history kept). A name that belongs to a
--                    task of someone else is refused with a clear message rather than duplicated.
--
-- No data changes. Rollback: supabase/rollback_20261001000037.sql

------------------------------------------------------------------------------------------------ helpers
-- The name key used for "same name": lower case, trimmed, inner runs of white space as one space.
create or replace function app.task_name_key(p_title text) returns text
language sql immutable set search_path = '' as $$
  select lower(regexp_replace(btrim(coalesce(p_title, '')), '\s+', ' ', 'g'));
$$;

-- The advisory lock that serialises "is there a task with this name here?" for one project / parent / name.
create or replace function app.lock_task_name(p_project uuid, p_parent uuid, p_title text) returns void
language sql volatile set search_path = '' as $$
  select pg_advisory_xact_lock(hashtextextended(
    'task-name:' || p_project::text || ':' || coalesce(p_parent::text, '-') || ':' || app.task_name_key(p_title), 0));
$$;
-- default privileges of schema app grant nothing (migration 16); save_daily_report runs as the caller
revoke execute on function app.task_name_key(text), app.lock_task_name(uuid, uuid, text) from public, anon;
grant execute on function app.task_name_key(text), app.lock_task_name(uuid, uuid, text) to authenticated, service_role;

------------------------------------------------------------------------------------------------ A. allocation
create or replace function public.set_task_allocation(p_task uuid, p_pct numeric) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare t public.tasks; v_manager boolean; v_others numeric;
begin
  select * into t from public.tasks where id = p_task;
  if not found or not app.can_see_project(t.project_id) then raise exception 'Not found' using errcode = 'P0002'; end if;
  if t.archived then raise exception 'An archived task cannot be changed' using errcode = '42501'; end if;
  if not app.can_edit_tasklist(t.project_id) then
    raise exception 'Only members of this project can set its allocations' using errcode = '42501';
  end if;
  v_manager := app.manages_project(t.project_id);
  if t.contribution_locked and not v_manager then
    raise exception 'This allocation is locked by the project manager' using errcode = '42501';
  end if;
  if p_pct is not null and (p_pct < 0 or p_pct > 100) then
    raise exception 'Allocation is 0 to 100%%' using errcode = '22023';
  end if;
  if p_pct is not null and round(p_pct, 2) <> p_pct then
    raise exception 'Allocation: two decimals at most' using errcode = '22023';
  end if;
  if p_pct is not distinct from t.contribution_pct then return; end if;
  -- the allocations set under the same parent (main tasks: the whole project) may add up to 100% at most
  select coalesce(sum(contribution_pct), 0) into v_others
    from public.tasks
   where project_id = t.project_id and parent_id is not distinct from t.parent_id and not archived and id <> t.id;
  if p_pct is not null and v_others + p_pct > 100 and p_pct > coalesce(t.contribution_pct, 0) then
    raise exception 'Allocations % would add up to %; at most % is left for this one',
      case when t.parent_id is null then 'of the main tasks' else 'of the subtasks under this task' end,
      trim_scale(v_others + p_pct)::text || '%', trim_scale(greatest(0, 100 - v_others))::text || '%'
      using errcode = '23514';
  end if;
  perform set_config('app.allocation_edit', 'on', true);
  update public.tasks set contribution_pct = p_pct where id = p_task;
  perform set_config('app.allocation_edit', '', true);
end $$;
revoke execute on function public.set_task_allocation(uuid, numeric) from public, anon;
grant execute on function public.set_task_allocation(uuid, numeric) to authenticated, service_role;

------------------------------------------------------------------------------------------------ B. deadlines
-- The Tasklist's deadline call: as in migration 32, but for the project's PM, Department Head and Admin only.
create or replace function public.tasklist_set_deadline(p_task uuid, p_day date) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare t public.tasks; s public.workspace_settings;
begin
  select * into t from public.tasks where id = p_task;
  if not found or not app.can_see_project(t.project_id) then raise exception 'Not found' using errcode = 'P0002'; end if;
  if t.archived or not app.can_edit_tasklist(t.project_id) then
    raise exception 'Only members of this project can edit its Tasklist' using errcode = '42501';
  end if;
  if not app.manages_project(t.project_id) then
    raise exception 'Only the project PM, the department head or an admin can set a task deadline' using errcode = '42501';
  end if;
  if p_day is null then raise exception 'Choose a date' using errcode = '22023'; end if;
  if p_day < date '2000-01-01' or p_day > date '2100-12-31' then
    raise exception 'Choose a date between 2000 and 2100' using errcode = '22023';
  end if;
  select * into s from public.workspace_settings where id = 1;
  update public.tasks set planned_due_at = app.local_at(p_day, coalesce(s.office_end, 18)), extended_deadline = null
   where id = p_task;
end $$;
revoke execute on function public.tasklist_set_deadline(uuid, date) from public, anon;
grant execute on function public.tasklist_set_deadline(uuid, date) to authenticated, service_role;

-- tasks_before_write: the migration 32 text with the changes of this migration, each marked "migration 37".
create or replace function app.tasks_before_write() returns trigger
language plpgsql security definer set search_path = '' as $function$
declare
  v_uid      uuid := auth.uid();
  v_system   boolean := auth.uid() is null;
  v_manager  boolean;
  v_admin    boolean;
  v_changed  text[] := '{}';
  v_allowed  text[];
  v_parent   public.tasks;
  v_dup      public.tasks;                                    -- migration 37
  d          record;
begin
  v_admin   := v_system or app.is_admin();
  v_manager := v_system or app.manages_project(coalesce(new.project_id, old.project_id));

  if tg_op = 'UPDATE' then
    v_changed := app.changed_columns(to_jsonb(old), to_jsonb(new));
    -- deadline sweep after a rules change (app.recompute_open_deadlines)
    if v_changed <@ array['updated_at'] and current_setting('app.recompute_deadlines', true) = 'on' then
      select * into d from app.compute_deadlines(new.assigned_on, new.extended_deadline, new.planned_due_at);
      new.clock_start_at := d.clock_start_at; new.plan_due_at := d.plan_due_at;
      new.exec_due_at := d.exec_due_at;       new.effective_due_at := d.effective_due_at;
      return new;
    end if;
    -- subtask-code counter bumps are internal
    if v_changed <@ array['subtask_seq', 'updated_at'] then return new; end if;
  end if;

  ------------------------------------------------------------------ INSERT
  if tg_op = 'INSERT' then
    if new.parent_id is not null then
      select * into v_parent from public.tasks where id = new.parent_id;
      if not found or v_parent.project_id <> new.project_id then
        raise exception 'A subtask must belong to a task in the same project' using errcode = '23514';
      end if;
      if v_parent.parent_id is not null then
        raise exception 'Subtasks cannot have subtasks (two levels only)' using errcode = '23514';
      end if;
      -- migration 37: every member of the project adds subtasks under every main task of it (the project plan they
      -- see since migration 21), not only under tasks of their own; was app.can_see_task(new.parent_id)
      if not v_system and not app.can_see_project(v_parent.project_id) then
        raise exception 'You cannot add a subtask to a task you cannot see' using errcode = '42501';
      end if;
      new.type := 'Subtask';
    else
      new.type := 'Task';
    end if;

    if not v_manager then
      -- Engineer creating a task (v2 final rule): any task in a project where they are a member,
      -- assigned to themselves or an engineer member; no deadlines, no approval step.
      if not app.is_project_member(new.project_id) then
        raise exception 'You are not a member of this project' using errcode = '42501';
      end if;
      new.created_by := v_uid;          new.assigned_by := v_uid;       new.assigned_on := now();
      new.status := 'Not started';      new.plan_submitted_at := null;  new.progress_pct := 0;
      new.completed_on := null;         new.planned_due_at := null;     new.extended_deadline := null;
      new.extended_by := null;          new.contribution_locked := false;
      new.archived := false;            new.archived_at := null;        new.archived_by := null;
      new.last_update := null;          new.last_update_at := null;     new.last_update_by := null;
      new.legacy_row := null;           new.code := null;
      new.assigned_to := coalesce(new.assigned_to, v_uid);
      if new.assigned_to <> v_uid and not app.is_engineer_member(new.project_id, new.assigned_to) then
        raise exception 'Engineers can assign tasks only to themselves or to an engineer member of this project'
          using errcode = '42501';
      end if;
    elsif not v_system then
      new.created_by  := v_uid;
      new.assigned_by := coalesce(new.assigned_by, v_uid);
      if not v_admin then new.code := null; end if;           -- only admins choose codes
    end if;
    new.created_by := coalesce(new.created_by, new.assigned_by);

    if not app.user_is_member(new.assigned_to, new.project_id) then
      raise exception 'The assignee must be a current member of the project' using errcode = '23514';
    end if;

    -- migration 37: no second live task with the same name at the same level (system / import inserts excepted)
    if not v_system then
      new.title := btrim(new.title);
      perform app.lock_task_name(new.project_id, new.parent_id, new.title);
      select * into v_dup from public.tasks
       where project_id = new.project_id and parent_id is not distinct from new.parent_id and not archived
         and app.task_name_key(title) = app.task_name_key(new.title)
       order by code limit 1;
      if found then
        raise exception '% named "%" already exists % (%). Use that one, or give this one another name.',
          case when new.parent_id is null then 'A task' else 'A subtask' end, v_dup.title,
          case when new.parent_id is null then 'in this project' else 'under this task' end, v_dup.code
          using errcode = '23514';
      end if;
    end if;

    new.subtask_seq := 0;
    if new.code is null then
      new.code := app.next_task_code(new.project_id, new.parent_id);
    elsif new.parent_id is null then                          -- imported / admin code: keep counter ahead
      update public.projects set task_seq = greatest(task_seq, coalesce(substring(new.code from '-T(\d+)$')::int, 0))
       where id = new.project_id;
    elsif right(new.code, 1) ~ '^[a-z]$' then
      update public.tasks set subtask_seq = greatest(subtask_seq, ascii(right(new.code, 1)) - 96)
       where id = new.parent_id;
    end if;

  ------------------------------------------------------------------ UPDATE
  else
    if not v_system then
      if v_changed && array['clock_start_at', 'plan_due_at', 'exec_due_at', 'effective_due_at',
                            'created_by', 'created_at', 'subtask_seq', 'legacy_row'] then
        raise exception 'Calculated and system columns cannot be written directly' using errcode = '42501';
      end if;
      if v_changed && array['code', 'project_id'] and not v_admin then
        raise exception 'Only an admin can change a task code or move a task to another project' using errcode = '42501';
      end if;
    end if;

    -- migration 37: deadlines are set and changed by the project's PM, Department Head and Admin only
    if not v_manager and v_changed && array['planned_due_at', 'extended_deadline', 'extended_by'] then
      raise exception 'Only the project PM, the department head or an admin can set or change a deadline' using errcode = '42501';
    end if;

    if not v_manager and coalesce(current_setting('app.allocation_edit', true), '') = 'on' then
      ---------------- Allocation (migration 37): any current member, on any task of the project; nothing else ----------------
      if not app.is_project_member(new.project_id) then
        raise exception 'Only members of this project can set its allocations' using errcode = '42501';
      end if;
      if old.contribution_locked then
        raise exception 'This allocation is locked by the project manager' using errcode = '42501';
      end if;
      if not (v_changed <@ array['contribution_pct', 'updated_at']) then
        raise exception 'Only the allocation can be changed here' using errcode = '42501';
      end if;
    elsif not v_manager and coalesce(current_setting('app.member_edit', true), '') = 'on' then
      ---------------- Responsibilities cell edit (migration 32): a member on their own task; every cell but End Date ----------------
      if not app.is_project_member(new.project_id) then
        raise exception 'Only members of this project can edit its Responsibilities' using errcode = '42501';
      end if;
      if old.assigned_to is distinct from v_uid and old.created_by is distinct from v_uid then
        raise exception 'Engineers can edit only their own tasks (assigned to them or created by them)' using errcode = '42501';
      end if;
      if not (v_changed <@ array['title', 'description', 'assigned_to', 'status', 'priority', 'progress_pct', 'updated_at']) then
        raise exception 'This cell cannot be changed here: %',
          array_to_string(array(select unnest(v_changed) except select unnest(array['title', 'description', 'assigned_to', 'status', 'priority', 'progress_pct', 'updated_at'])), ', ')
          using errcode = '42501';
      end if;
      if 'status' = any (v_changed) and new.status = 'Completed' and exists (select 1 from public.tasks c where c.parent_id = old.id
                                                                             and not c.archived and c.status <> 'Completed') then
        raise exception 'Only a manager can complete a task that still has open subtasks' using errcode = '42501';
      end if;
      if 'assigned_to' = any (v_changed) and new.assigned_to <> v_uid
         and not app.is_engineer_member(new.project_id, new.assigned_to) then
        raise exception 'Engineers can assign only to themselves or an engineer member of this project' using errcode = '42501';
      end if;
    elsif not v_manager and coalesce(current_setting('app.tasklist_edit', true), '') = 'on' then
      ---------------- Tasklist edit (migrations 28, 37): any current member; name, status and priority (no deadlines) ----------------
      if not app.is_project_member(new.project_id) then
        raise exception 'Only members of this project can edit its Tasklist' using errcode = '42501';
      end if;
      if not (v_changed <@ array['title', 'status', 'priority', 'updated_at']) then
        raise exception 'The Tasklist cannot change: %',
          array_to_string(array(select unnest(v_changed) except select unnest(array['title', 'status', 'priority', 'updated_at'])), ', ')
          using errcode = '42501';
      end if;
      if 'status' = any (v_changed) and new.status = 'Completed' and exists (select 1 from public.tasks c where c.parent_id = old.id
                                                                             and not c.archived and c.status <> 'Completed') then
        raise exception 'Only a manager can complete a task that still has open subtasks' using errcode = '42501';
      end if;
    elsif not v_manager then
      ---------------- Engineer field guard (v2 §11) ----------------
      if old.assigned_to = v_uid then
        v_allowed := array['status', 'progress_pct', 'priority', 'blocker_note', 'plan_submitted_at',
                           'completed_on', 'last_update', 'last_update_at', 'last_update_by', 'updated_at'];
        if not old.contribution_locked then v_allowed := v_allowed || 'contribution_pct'::text; end if;
        if old.created_by = v_uid and old.status = 'Not started' then
          v_allowed := v_allowed || array['title', 'description', 'assigned_to'];
        end if;
      elsif old.created_by = v_uid then
        -- v2: contribution % on created tasks at any status unless locked;
        --     title, description and assignee only while Not started
        v_allowed := array['updated_at'];
        if not old.contribution_locked then v_allowed := v_allowed || 'contribution_pct'::text; end if;
        if old.status = 'Not started' then v_allowed := v_allowed || array['title', 'description', 'assigned_to']; end if;
      else
        raise exception 'You can only update tasks assigned to you or created by you' using errcode = '42501';
      end if;

      if not (v_changed <@ v_allowed) then
        raise exception 'Engineers cannot change: %',
          array_to_string(array(select unnest(v_changed) except select unnest(v_allowed)), ', ')
          using errcode = '42501';
      end if;

      if 'status' = any (v_changed) then
        if not (new.status = any (case old.status
               when 'Not started'    then array['Plan submitted', 'In progress', 'Blocked', 'Completed']::public.task_status[]
               when 'Plan submitted' then array['In progress', 'Blocked', 'Completed']::public.task_status[]
               when 'In progress'    then array['Blocked', 'Completed']::public.task_status[]
               when 'Blocked'        then array['In progress', 'Completed']::public.task_status[]
               else '{}'::public.task_status[] end)) then
          raise exception 'Changing status from % to % needs a PM, department head or admin', old.status, new.status
            using errcode = '42501';
        end if;
        if new.status = 'Completed' and exists (select 1 from public.tasks c where c.parent_id = old.id
                                                   and not c.archived and c.status <> 'Completed') then
          raise exception 'Only a manager can complete a task that still has open subtasks' using errcode = '42501';
        end if;
      end if;
      if 'plan_submitted_at' = any (v_changed) and (old.plan_submitted_at is not null or new.plan_submitted_at is null) then
        raise exception 'The plan submission time cannot be changed' using errcode = '42501';
      end if;
      if 'completed_on' = any (v_changed) and not ('status' = any (v_changed)) then
        raise exception 'The completion time is set by the database' using errcode = '42501';
      end if;
      if 'assigned_to' = any (v_changed) and new.assigned_to <> v_uid
         and not app.is_engineer_member(new.project_id, new.assigned_to) then
        raise exception 'Engineers can reassign only to themselves or an engineer member of this project' using errcode = '42501';
      end if;
    elsif 'assigned_to' = any (v_changed) and not app.user_is_member(new.assigned_to, new.project_id) then
      raise exception 'The assignee must be a current member of the project' using errcode = '23514';
    end if;

    -- parent change (managers only reach here with it)
    if 'parent_id' = any (v_changed) then
      if new.parent_id is not null then
        select * into v_parent from public.tasks where id = new.parent_id;
        if not found or v_parent.project_id <> new.project_id or v_parent.parent_id is not null
           or exists (select 1 from public.tasks c where c.parent_id = old.id) then
          raise exception 'Invalid parent: it must be a top-level task in the same project, and this task must have no subtasks'
            using errcode = '23514';
        end if;
        new.type := 'Subtask';
      else
        new.type := 'Task';
      end if;
    end if;

    if 'progress_pct' = any (v_changed) and new.status <> 'Completed'
       and exists (select 1 from public.tasks c where c.parent_id = old.id and not c.archived) then
      raise exception 'Progress of a task with subtasks is calculated from its subtasks' using errcode = '23514';
    end if;
  end if;

  ------------------------------------------------------------------ common rules
  if new.status = 'Completed' then
    if tg_op = 'INSERT' or old.status <> 'Completed' then
      if not v_system or new.completed_on is null then new.completed_on := now(); end if;
    end if;
    new.progress_pct := 100;
  else
    new.completed_on := null;
  end if;

  if new.status = 'Plan submitted' and new.plan_submitted_at is null then new.plan_submitted_at := now(); end if;
  if not v_admin and new.plan_submitted_at is not null
     and (tg_op = 'INSERT' or old.plan_submitted_at is null) then
    new.plan_submitted_at := now();                               -- no back-dating except by admin/system
  end if;

  if tg_op = 'UPDATE' and new.extended_deadline is distinct from old.extended_deadline then
    new.extended_by := case when new.extended_deadline is null then null else coalesce(v_uid, new.extended_by) end;
  end if;

  if new.archived and (tg_op = 'INSERT' or not old.archived) then
    new.archived_at := coalesce(new.archived_at, now()); new.archived_by := coalesce(new.archived_by, v_uid);
  elsif not new.archived then
    new.archived_at := null; new.archived_by := null;
  end if;

  if tg_op = 'INSERT'
     or new.assigned_on       is distinct from old.assigned_on
     or new.extended_deadline is distinct from old.extended_deadline
     or new.planned_due_at    is distinct from old.planned_due_at then
    select * into d from app.compute_deadlines(new.assigned_on, new.extended_deadline, new.planned_due_at);
    new.clock_start_at := d.clock_start_at; new.plan_due_at := d.plan_due_at;
    new.exec_due_at := d.exec_due_at;       new.effective_due_at := d.effective_due_at;
  else
    new.clock_start_at := old.clock_start_at; new.plan_due_at := old.plan_due_at;
    new.exec_due_at := old.exec_due_at;       new.effective_due_at := old.effective_due_at;
  end if;

  -- daily-update stamp: any work update by the assignee counts
  if tg_op = 'UPDATE' and not v_system and v_uid = new.assigned_to
     and v_changed && array['status', 'progress_pct', 'priority', 'blocker_note', 'contribution_pct',
                            'plan_submitted_at', 'title', 'description', 'last_update'] then
    new.last_update := app.dhaka_today(); new.last_update_at := now(); new.last_update_by := v_uid;
  end if;
  return new;
end $function$;

------------------------------------------------------------------------------------------------ D. daily reports
-- p = as migration 35; an item may carry "new" instead of "task_id":
--   {"new": {"parent_title": "Main task name"}}                                  a main task by name
--   {"new": {"parent_title": "Main task name", "subtask_title": "Subtask name"}}  a subtask by name, under a main task by name
--   {"new": {"parent_id": uuid, "subtask_title": "Subtask name"}}                a subtask by name, under an existing main task
-- Each name is looked up among the live tasks at that level; a missing one is created for the report's person.
create or replace function public.save_daily_report(p jsonb) returns uuid
language plpgsql volatile security invoker set search_path = '' as $$
declare
  v_id      uuid;
  v_items   jsonb := case when jsonb_typeof(p -> 'items') = 'array' then p -> 'items' else '[]'::jsonb end;
  v_remove  uuid[] := array(select x::uuid from jsonb_array_elements_text(
                        case when jsonb_typeof(p -> 'remove_task_ids') = 'array' then p -> 'remove_task_ids' else '[]'::jsonb end) x);
  v_admin   boolean := app.is_admin();
  v_set_remarks boolean := p ? 'remarks' and v_admin;
  v_set_hours   boolean := p ? 'work_hours';
  v_project uuid := (p ->> 'project_id')::uuid;
  v_user    uuid := auth.uid();
  v_date    date := coalesce(nullif(p ->> 'report_date', '')::date, app.dhaka_today());
  -- migration 37: entries named by text
  v_resolved jsonb := '[]'::jsonb;
  v_item     jsonb;
  v_new      jsonb;
  v_parent   uuid;
  v_task     uuid;
  v_title    text;
  v_sub      text;
  v_found    public.tasks;
begin
  if nullif(p ->> 'user_id', '') is not null and (p ->> 'user_id')::uuid is distinct from auth.uid() then
    if not v_admin then
      raise exception 'Only an admin can save a daily report for another person' using errcode = '42501';
    end if;
    v_user := (p ->> 'user_id')::uuid;
    if not app.user_is_member(v_user, v_project) then
      raise exception 'The person must be a current member of the project' using errcode = '23514';
    end if;
  end if;
  if v_date > app.dhaka_today() then
    raise exception 'A daily report cannot be dated after today' using errcode = '22023';
  end if;

  ---------------- migration 37: find or create the tasks / subtasks named by text, then treat them as chosen
  for v_item in select e from jsonb_array_elements(v_items) e loop
    v_new := case when jsonb_typeof(v_item -> 'new') = 'object' then v_item -> 'new' end;
    if v_new is null then v_resolved := v_resolved || jsonb_build_array(v_item); continue; end if;
    v_parent := nullif(v_new ->> 'parent_id', '')::uuid;
    v_title  := nullif(regexp_replace(btrim(coalesce(v_new ->> 'parent_title', '')), '\s+', ' ', 'g'), '');
    v_sub    := nullif(regexp_replace(btrim(coalesce(v_new ->> 'subtask_title', '')), '\s+', ' ', 'g'), '');
    if (v_parent is null) = (v_title is null) then
      raise exception 'Choose the task, or type the name of a new one' using errcode = '22023';
    end if;
    if v_parent is not null and v_sub is null then
      raise exception 'Type the name of the new subtask' using errcode = '22023';
    end if;
    if length(coalesce(v_title, '')) > 300 or length(coalesce(v_sub, '')) > 300 then
      raise exception 'A task name can be 300 characters at most' using errcode = '22023';
    end if;

    if v_parent is not null then
      select * into v_found from public.tasks where id = v_parent;
      if not found or v_found.project_id <> v_project or v_found.archived or v_found.parent_id is not null then
        raise exception 'The task must be an active main task of the report''s project' using errcode = '23514';
      end if;
    else
      -- the main task by name
      perform app.lock_task_name(v_project, null, v_title);
      select * into v_found from public.tasks
       where project_id = v_project and parent_id is null and not archived and app.task_name_key(title) = app.task_name_key(v_title)
       order by code limit 1;
      if found then
        v_parent := v_found.id;
        if v_sub is null and v_found.assigned_to <> v_user then
          raise exception 'A task named "%" already exists in this project (%) and is assigned to someone else. Choose a task of your own, or use another name.',
            v_found.title, v_found.code using errcode = '23514';
        end if;
      else
        insert into public.tasks (project_id, parent_id, title, priority, assigned_to, assigned_by, created_by, code)
        values (v_project, null, v_title, 'Normal', v_user, auth.uid(), auth.uid(), null)
        returning id into v_parent;
      end if;
    end if;

    if v_sub is null then
      v_task := v_parent;
    else
      -- the subtask by name, under that main task
      perform app.lock_task_name(v_project, v_parent, v_sub);
      select * into v_found from public.tasks
       where project_id = v_project and parent_id = v_parent and not archived and app.task_name_key(title) = app.task_name_key(v_sub)
       order by code limit 1;
      if found then
        if v_found.assigned_to <> v_user then
          raise exception 'A subtask named "%" already exists under this task (%) and is assigned to someone else. Choose a subtask of your own, or use another name.',
            v_found.title, v_found.code using errcode = '23514';
        end if;
        v_task := v_found.id;
      else
        insert into public.tasks (project_id, parent_id, title, priority, assigned_to, assigned_by, created_by, code)
        values (v_project, v_parent, v_sub, 'Normal', v_user, auth.uid(), auth.uid(), null)
        returning id into v_task;
      end if;
    end if;
    v_resolved := v_resolved || jsonb_build_array((v_item - 'new') || jsonb_build_object('task_id', v_task));
  end loop;
  v_items := v_resolved;
  if exists (select 1 from jsonb_array_elements(v_items) e group by e ->> 'task_id' having count(*) > 1) then
    raise exception 'Two entries are for the same task or subtask; put that work in one entry' using errcode = '23514';
  end if;
  ---------------- from here on exactly as migration 35

  insert into public.daily_reports (user_id, project_id, report_date, update_text, issues, next_task_id, next_task_text, remarks, work_hours)
  values (v_user, v_project, v_date,
          p ->> 'update_text', p ->> 'issues', nullif(p ->> 'next_task_id', '')::uuid, p ->> 'next_task_text',
          case when v_set_remarks then nullif(p ->> 'remarks', '') end, nullif(p ->> 'work_hours', '')::numeric)
  on conflict (user_id, project_id, report_date) do update
     set update_text = excluded.update_text, issues = excluded.issues, next_task_id = excluded.next_task_id,
         next_task_text = excluded.next_task_text,
         remarks = case when v_set_remarks then excluded.remarks else public.daily_reports.remarks end,
         work_hours = case when v_set_hours then excluded.work_hours else public.daily_reports.work_hours end
  returning id into v_id;

  if cardinality(v_remove) > 0 then
    delete from public.daily_report_items i
     where i.report_id = v_id
       and i.task_id = any (v_remove)
       and i.task_id not in (select (x ->> 'task_id')::uuid from jsonb_array_elements(v_items) x);
  end if;

  -- created_at keeps the entries in the order they were sent (one statement shares now(): a microsecond apart);
  -- an entry already saved keeps its own place
  insert into public.daily_report_items (report_id, task_id, progress_after, status_after, note, work_hours,
                                         work_text, issues, next_task_text, created_at)
  select v_id, (x ->> 'task_id')::uuid, (x ->> 'progress_after')::numeric,
         nullif(x ->> 'status_after', '')::public.task_status, nullif(x ->> 'note', ''), nullif(x ->> 'work_hours', '')::numeric,
         nullif(btrim(x ->> 'work_text'), ''), nullif(btrim(x ->> 'issues'), ''), nullif(btrim(x ->> 'next_task_text'), ''),
         now() + make_interval(secs => n / 1000000.0)
    from jsonb_array_elements(v_items) with ordinality as e(x, n)
  on conflict (report_id, task_id) do update
     set progress_after = excluded.progress_after, status_after = excluded.status_after,
         note           = coalesce(excluded.note, public.daily_report_items.note),
         work_hours     = excluded.work_hours,
         -- an entry from the multi-entry form always has its work text: then all three texts are its own;
         -- an item without it (inline sheet row, older callers) leaves the entry's texts as they are
         work_text      = coalesce(excluded.work_text, public.daily_report_items.work_text),
         issues         = case when excluded.work_text is not null then excluded.issues else public.daily_report_items.issues end,
         next_task_text = case when excluded.work_text is not null then excluded.next_task_text else public.daily_report_items.next_task_text end;
  return v_id;
end $$;
revoke execute on function public.save_daily_report(jsonb) from public, anon;
grant execute on function public.save_daily_report(jsonb) to authenticated, service_role;
