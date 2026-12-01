-- =============================================================================
-- Migration 38 · Daily report entries may name any assigned task or subtask of the report's project
--
-- app.daily_report_items_before_write refused an entry unless the report's person was the task's primary owner
-- (tasks.assigned_to). A task or subtask can also have extra assigned persons (public.task_assignees, migration
-- 27), and the Daily Report dropdowns now list every assigned task / subtask of the selected project, whoever
-- reports. So the task check becomes:
--   * the task is a live (not archived) task of the report's project           (unchanged)
--   * the task has at least one assigned person: its primary owner (tasks.assigned_to) or a row in
--     public.task_assignees                                                    (was: owner = report's person)
-- The reporter does not need to be one of the assigned persons.
--
-- app.daily_report_items_after_write applied every entry to its task (status, leaf progress, last_update). The
-- task rules (app.tasks_before_write, unchanged) let only the system, an Admin / the project's PM / Department
-- Head, or the task's primary owner change a task; any other engineer gets "You can only update tasks assigned
-- to you or created by you", which would now refuse the whole report. So an entry is applied to its task only
-- when the signed-in user (auth.uid(); for an Admin saving on behalf of someone: the Admin) may change that task
-- under those same rules; anyone else's entry is saved on the report and leaves the task's status, progress and
-- last update untouched. Who may change a task is therefore exactly as before.
--
-- Unchanged: who may write a report's entries (the report's own person on today's unlocked report, or an Admin;
-- r.user_id is the report owner, auth.uid() the signed-in user), report and task of an entry can't change, the
-- task_code / task_title / parent_task_id stamps, the "Daily update" activity entry, every RLS policy, every other
-- trigger and function (public.save_daily_report and app.tasks_before_write included), task ownership and
-- task_assignees. No table or data changes.
--
-- Rollback: supabase/rollback_20261001000038.sql (re-creates both functions exactly as migration 12 defined them).
-- =============================================================================

create or replace function app.daily_report_items_before_write() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_admin boolean := auth.uid() is null or app.is_admin();
  r public.daily_reports;
  t public.tasks;
begin
  select * into r from public.daily_reports where id = coalesce(new.report_id, old.report_id);
  if not v_admin and (r.locked or r.report_date < app.dhaka_today() or r.user_id <> auth.uid()) then
    raise exception 'This report is locked or is not yours' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  if tg_op = 'UPDATE' and (new.report_id <> old.report_id or new.task_id <> old.task_id) then
    raise exception 'Report and task of an item cannot change' using errcode = '42501';
  end if;
  select * into t from public.tasks where id = new.task_id;
  if not found or t.project_id <> r.project_id or t.archived then
    raise exception 'The task must be an active task of the report''s project' using errcode = '23514';
  end if;
  -- migration 38: any task or subtask with at least one assigned person (owner or extra assignee)
  if t.assigned_to is null and not exists (select 1 from public.task_assignees a where a.task_id = t.id) then
    raise exception 'Only tasks and subtasks with an assigned person can be listed in a daily report' using errcode = '23514';
  end if;
  new.task_code := t.code; new.task_title := t.title; new.parent_task_id := t.parent_id;
  return new;
end $$;

create or replace function app.daily_report_items_after_write() returns trigger
language plpgsql security definer set search_path = '' as $$
declare r public.daily_reports;
begin
  select * into r from public.daily_reports where id = new.report_id;
  -- migration 38: the entry moves its task only for someone the task rules already let change it
  if auth.uid() is null or app.manages_project(r.project_id)
     or exists (select 1 from public.tasks t where t.id = new.task_id and t.assigned_to = auth.uid()) then
    perform set_config('app.report_item', new.id::text, true);
    update public.tasks t
       set progress_pct = case when new.progress_after is not null
                                and not exists (select 1 from public.tasks c where c.parent_id = t.id and not c.archived)
                               then new.progress_after else t.progress_pct end,
           status       = coalesce(new.status_after, t.status),
           last_update  = greatest(coalesce(t.last_update, r.report_date), r.report_date)
     where t.id = new.task_id;
    perform set_config('app.report_item', '', true);
  end if;
  if not exists (select 1 from public.activity_log l where l.action = 'Daily update'
                    and l.task_id = new.task_id and l.log_date = r.report_date) then
    perform app.log_event('Daily update', r.project_id, new.task_id, r.user_id,
      'Daily report ' || to_char(r.report_date, 'DD-Mon'));
  end if;
  return null;
end $$;
