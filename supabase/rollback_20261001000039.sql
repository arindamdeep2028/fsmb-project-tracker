-- Rollback of 20261001000039_project_departments_categories.sql. Drops only what it added; projects.category (the
-- first department of each project) is left as it is. The extra departments and all category assignments are lost.
-- Then: supabase migration repair --status reverted 20261001000039
drop function if exists public.set_project_classification(uuid, public.project_category[], uuid[]);
drop trigger if exists projects_after_insert_department on public.projects;
drop function if exists app.projects_after_insert_department();
drop table if exists public.project_category_links;
drop table if exists public.project_categories;
drop function if exists app.project_categories_before_write();
drop table if exists public.project_departments;
