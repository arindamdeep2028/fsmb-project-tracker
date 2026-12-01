-- Rollback of 20261001000038_report_any_assigned_task.sql: app.daily_report_items_before_write and
-- app.daily_report_items_after_write exactly as migration 12 defined them.
-- Then: supabase migration repair --status reverted 20261001000038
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
  if t.assigned_to <> r.user_id then
    raise exception 'Only your own tasks and subtasks can be listed in your daily report' using errcode = '42501';
  end if;
  new.task_code := t.code; new.task_title := t.title; new.parent_task_id := t.parent_id;
  return new;
end $$;

create or replace function app.daily_report_items_after_write() returns trigger
language plpgsql security definer set search_path = '' as $$
declare r public.daily_reports;
begin
  select * into r from public.daily_reports where id = new.report_id;
  perform set_config('app.report_item', new.id::text, true);
  update public.tasks t
     set progress_pct = case when new.progress_after is not null
                              and not exists (select 1 from public.tasks c where c.parent_id = t.id and not c.archived)
                             then new.progress_after else t.progress_pct end,
         status       = coalesce(new.status_after, t.status),
         last_update  = greatest(coalesce(t.last_update, r.report_date), r.report_date)
   where t.id = new.task_id;
  perform set_config('app.report_item', '', true);
  if not exists (select 1 from public.activity_log l where l.action = 'Daily update'
                    and l.task_id = new.task_id and l.log_date = r.report_date) then
    perform app.log_event('Daily update', r.project_id, new.task_id, r.user_id,
      'Daily report ' || to_char(r.report_date, 'DD-Mon'));
  end if;
  return null;
end $$;
