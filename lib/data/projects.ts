import "server-only";
import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import type { Member } from "@/types/domain";
import type { Enums } from "@/types/database";

export const listProjects = cache(async () => {
  const supabase = await createClient();
  const [projects, managed, engineer] = await Promise.all([
    supabase.from("projects").select("*, department:departments(name), pm:profiles!projects_pm_id_fkey(full_name)")
      .eq("archived", false).order("code"),
    supabase.from("v_pm_projects").select("project_id, completion_pct, planned_pct, at_risk, red_tasks, overdue_tasks"),
    supabase.from("v_engineer_project_progress").select("project_id, project_completion_pct"),
  ]);
  if (projects.error) throw projects.error;
  const completion = new Map<string, { completion: number | null; planned?: number | null; atRisk?: boolean | null; red?: number | null; managed?: boolean }>();
  (engineer.data ?? []).forEach((r) => r.project_id && completion.set(r.project_id, { completion: r.project_completion_pct }));
  (managed.data ?? []).forEach((r) => r.project_id && completion.set(r.project_id, {
    completion: r.completion_pct, planned: r.planned_pct, atRisk: r.at_risk, red: r.red_tasks, managed: true,
  }));
  return (projects.data ?? []).map((p) => ({ ...p, metrics: completion.get(p.id) ?? null }));
});

export type ProjectCategoryRow = { id: string; name: string; active: boolean; sort_order: number };

/** Every project category (active and inactive), in display order (migration 39). */
export const getProjectCategories = cache(async (): Promise<ProjectCategoryRow[]> => {
  const supabase = await createClient();
  const { data, error } = await supabase.from("project_categories").select("id, name, active, sort_order").order("sort_order").order("name");
  if (error) throw error;
  return data ?? [];
});

/** Departments (Software, Embedded, Mechanical, Optical) and category ids of the given projects (migration 39; RLS as projects). */
export async function getProjectClassification(projectIds: string[]): Promise<Record<string, { departments: Enums<"project_category">[]; categoryIds: string[] }>> {
  const out: Record<string, { departments: Enums<"project_category">[]; categoryIds: string[] }> = {};
  if (!projectIds.length) return out;
  const supabase = await createClient();
  const [deps, cats] = await Promise.all([
    supabase.from("project_departments").select("project_id, department").in("project_id", projectIds),
    supabase.from("project_category_links").select("project_id, category_id").in("project_id", projectIds),
  ]);
  if (deps.error) throw deps.error;
  if (cats.error) throw cats.error;
  for (const id of projectIds) out[id] = { departments: [], categoryIds: [] };
  for (const d of deps.data ?? []) out[d.project_id]?.departments.push(d.department);
  for (const c of cats.data ?? []) out[c.project_id]?.categoryIds.push(c.category_id);
  return out;
}

export type StatusHistoryRow = {
  id: number; project_id: string; kind: string; from_status: Enums<"project_status"> | null; to_status: Enums<"project_status">;
  changed_at: string; changed_by_name: string | null; reason: string | null;
};

/** Status history of the given projects, newest first (RLS: projects the viewer can see). */
export async function getStatusHistory(projectIds: string[]): Promise<Record<string, StatusHistoryRow[]>> {
  if (!projectIds.length) return {};
  const supabase = await createClient();
  const { data, error } = await supabase.from("project_status_history")
    .select("id, project_id, kind, from_status, to_status, changed_at, changed_by_name, reason")
    .in("project_id", projectIds).order("changed_at", { ascending: false }).order("id", { ascending: false });
  if (error) throw error;
  const out: Record<string, StatusHistoryRow[]> = {};
  for (const r of data ?? []) (out[r.project_id] ??= []).push(r);
  return out;
}

export const getProject = cache(async (id: string) => {
  const supabase = await createClient();
  const { data } = await supabase.from("projects")
    .select("*, department:departments(id, name), pm:profiles!projects_pm_id_fkey(id, full_name)")
    .eq("id", id).maybeSingle();
  return data;
});

export const getProjectProgress = cache(async (id: string) => {
  const supabase = await createClient();
  const { data } = await supabase.rpc("project_progress", { p_project: id });
  return (data ?? null) as null | { completion_pct: number; planned_pct: number | null; members: number; tasks_total: number; completed_tasks: number; open_tasks: number };
});

export const getMembers = cache(async (projectId: string, includeRemoved = false): Promise<Member[]> => {
  const supabase = await createClient();
  let q = supabase.from("project_members")
    .select("user_id, member_role, removed_at, profile:profiles!project_members_user_id_fkey(full_name, role)")
    .eq("project_id", projectId);
  if (!includeRemoved) q = q.is("removed_at", null);
  const { data } = await q;
  return (data ?? []).map((m) => ({
    user_id: m.user_id, member_role: m.member_role, removed_at: m.removed_at,
    full_name: m.profile?.full_name ?? "—", role: m.profile?.role ?? "engineer",
  })).sort((a, b) => (a.member_role === b.member_role ? a.full_name.localeCompare(b.full_name) : a.member_role === "pm" ? -1 : 1));
});

export async function getProjectEngineers(projectId: string) {
  const supabase = await createClient();
  const { data } = await supabase.rpc("project_engineers", { p_project: projectId });
  return data ?? [];
}

export async function getDepartments() {
  const supabase = await createClient();
  const { data } = await supabase.from("departments").select("*").order("sort_order").order("name");
  return data ?? [];
}

export async function getAssignableUsers(projectId: string) {
  const supabase = await createClient();
  const { data } = await supabase.rpc("assignable_users", { p_project: projectId });
  return data ?? [];
}

/** People who can be a project PM (role pm, dept_head or admin), for project forms. */
export async function getPmCandidates() {
  const supabase = await createClient();
  const { data } = await supabase.from("profiles").select("id, full_name, role").eq("active", true)
    .in("role", ["pm", "dept_head", "admin"]).order("full_name");
  return data ?? [];
}
