-- Rollback of 20261001000037_shared_tasks_allocation_deadlines.sql
-- Run as the database owner, then: supabase migration repair --status reverted 20261001000037
-- Puts back app.tasks_before_write and public.tasklist_set_deadline exactly as migration 32 defined them and
-- public.save_daily_report as migration 35 defined it; removes set_task_allocation and the two name helpers.
-- No data to undo (the migration changed none; tasks created and allocations set through it stay, like any edit).
begin;
drop function if exists public.set_task_allocation(uuid, numeric);
create or replace function public.tasklist_set_deadline(p_task uuid, p_day date) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare t public.tasks; s public.workspace_settings;
begin
  select * into t from public.tasks where id = p_task;
  if not found or not app.can_see_project(t.project_id) then raise exception 'Not found' using errcode = 'P0002'; end if;
  if t.archived or not app.can_edit_tasklist(t.project_id) then
    raise exception 'Only members of this project can edit its Tasklist' using errcode = '42501';
  end if;
  if p_day is null then raise exception 'Choose a date' using errcode = '22023'; end if;
  if p_day < date '2000-01-01' or p_day > date '2100-12-31' then
    raise exception 'Choose a date between 2000 and 2100' using errcode = '22023';
  end if;
  select * into s from public.workspace_settings where id = 1;
  perform set_config('app.tasklist_edit', 'on', true);
  update public.tasks set planned_due_at = app.local_at(p_day, coalesce(s.office_end, 18)), extended_deadline = null
   where id = p_task;
  perform set_config('app.tasklist_edit', '', true);
end $$;
revoke execute on function public.tasklist_set_deadline(uuid, date) from public, anon;
grant execute on function public.tasklist_set_deadline(uuid, date) to authenticated, service_role;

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
      if not v_system and not app.can_see_task(new.parent_id) then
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

    if not v_manager and coalesce(current_setting('app.member_edit', true), '') = 'on' then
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
      ---------------- Tasklist edit (migrations 28, 32): any current member; name, status, priority and Deadline ----------------
      if not app.is_project_member(new.project_id) then
        raise exception 'Only members of this project can edit its Tasklist' using errcode = '42501';
      end if;
      if not (v_changed <@ array['title', 'status', 'priority', 'planned_due_at', 'extended_deadline', 'updated_at']) then
        raise exception 'The Tasklist cannot change: %',
          array_to_string(array(select unnest(v_changed) except select unnest(array['title', 'status', 'priority', 'planned_due_at', 'extended_deadline', 'updated_at'])), ', ')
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
drop function if exists app.lock_task_name(uuid, uuid, text);
drop function if exists app.task_name_key(text);
commit;
