"use server";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { type ActionResult, fail } from "@/lib/errors";
import { firstIssue, projectInput, projectStatusInput, projectUpdateInput, type ProjectInput } from "@/lib/validation";
import { z } from "zod";
import { projectStatusLabel, sortDepartments } from "@/lib/project-status";
import type { Enums, TablesInsert, TablesUpdate } from "@/types/database";

const refresh = () => revalidatePath("/", "layout");

const classification = z.object({
  departments: z.array(z.enum(["Software", "Embedded", "Optical", "Mechanical"])).min(1, "Choose at least one department"),
  categories: z.array(z.string().uuid()).max(50),
});
export type ProjectClassification = z.input<typeof classification>;

/**
 * A new project with its departments and categories (migration 39). The first department also goes into
 * projects.category (the insert trigger records it as the first department); the full sets are then saved by
 * public.set_project_classification, which applies the same rule as before: Admin or the department's head.
 */
export async function createProject(input: ProjectInput, cls?: ProjectClassification): Promise<ActionResult<{ id: string }>> {
  const p = projectInput.safeParse(input);
  if (!p.success) return { ok: false, message: firstIssue(p.error) };
  const c = cls ? classification.safeParse(cls) : null;
  if (c && !c.success) return { ok: false, message: firstIssue(c.error) };
  const depts = c?.success ? sortDepartments(c.data.departments) : [];
  const supabase = await createClient();
  // The id is made here and the row is not read back: the read-back is checked against the projects read policy,
  // which can't see the new row inside the same statement for a Department Head, and refused the whole insert.
  const id = crypto.randomUUID();
  const { error } = await supabase.from("projects").insert({ ...p.data, ...(depts.length ? { category: depts[0] } : {}), id } as TablesInsert<"projects">);
  if (error) return fail(error);
  if (c?.success) {
    const r = await supabase.rpc("set_project_classification", { p_project: id, p_departments: depts, p_categories: c.data.categories });
    if (r.error) {
      refresh();
      return { ok: false, message: `Project ${p.data.code} was created, but its departments and categories were not saved: ${fail(r.error).message} Open Edit project to set them.` };
    }
  }
  refresh();
  return { ok: true, message: `Project ${p.data.code} created`, data: { id } };
}

/** Replaces a project's departments and categories (migration 39; Admin or the head of its department). */
export async function setProjectClassification(projectId: string, cls: ProjectClassification): Promise<ActionResult> {
  const c = classification.safeParse(cls);
  if (!c.success) return { ok: false, message: firstIssue(c.error) };
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_project_classification", {
    p_project: projectId, p_departments: sortDepartments(c.data.departments), p_categories: c.data.categories,
  });
  if (error) return fail(error);
  refresh();
  return { ok: true, message: "Departments and categories saved" };
}

const categoryName = z.string().trim().min(1, "Type the category name").max(80, "80 characters at most");

/** Admin: a new project category (RLS: admins only; names unique ignoring case). */
export async function createProjectCategory(name: string): Promise<ActionResult> {
  const n = categoryName.safeParse(name);
  if (!n.success) return { ok: false, message: firstIssue(n.error) };
  const supabase = await createClient();
  const { error } = await supabase.from("project_categories").insert({ name: n.data });
  if (error) return error.code === "23505" ? { ok: false, message: "A category with that name already exists." } : fail(error);
  refresh();
  return { ok: true, message: `Category "${n.data}" created` };
}

/** Admin: rename a category or switch it on / off. Assignments are kept either way (no delete). */
export async function updateProjectCategory(id: string, patch: { name?: string; active?: boolean }): Promise<ActionResult> {
  const upd: { name?: string; active?: boolean } = {};
  if (patch.name !== undefined) {
    const n = categoryName.safeParse(patch.name);
    if (!n.success) return { ok: false, message: firstIssue(n.error) };
    upd.name = n.data;
  }
  if (patch.active !== undefined) upd.active = patch.active;
  const supabase = await createClient();
  const { error, count } = await supabase.from("project_categories").update(upd, { count: "exact" }).eq("id", id);
  if (error) return error.code === "23505" ? { ok: false, message: "A category with that name already exists." } : fail(error);
  if (!count) return { ok: false, message: "You don't have permission to do that." };
  refresh();
  return { ok: true, message: patch.active === undefined ? "Category renamed" : patch.active ? "Category activated" : "Category deactivated" };
}

/** PMs may change details only; code, department, lead PM and archive need a Department Head or Admin (trigger). */
export async function updateProject(projectId: string, input: Partial<ProjectInput>): Promise<ActionResult> {
  const p = projectUpdateInput.safeParse(input);
  if (!p.success) return { ok: false, message: firstIssue(p.error) };
  const patch = Object.fromEntries(Object.entries(p.data).filter(([, v]) => v !== undefined)) as TablesUpdate<"projects">;
  const supabase = await createClient();
  const { error } = await supabase.from("projects").update(patch).eq("id", projectId);
  if (error) return fail(error);
  refresh();
  return { ok: true, message: "Project saved" };
}

/**
 * Lifecycle change with an optional reason (migration 24). The RPC runs as the user: the projects policy and
 * triggers decide who may change it and which moves are allowed; a trigger records the history.
 */
export async function changeProjectStatus(projectId: string, status: Enums<"project_status">, reason?: string): Promise<ActionResult> {
  const p = projectStatusInput.safeParse({ projectId, status, reason });
  if (!p.success) return { ok: false, message: firstIssue(p.error) };
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_project_status", { p_project: p.data.projectId, p_status: p.data.status, p_reason: p.data.reason || null });
  if (error) return fail(error);
  refresh();
  return { ok: true, message: `Project set to ${projectStatusLabel(p.data.status)}` };
}

export async function setProjectArchived(projectId: string, archived: boolean): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase.from("projects").update({ archived }).eq("id", projectId);
  if (error) return fail(error);
  refresh();
  return { ok: true, message: archived ? "Project archived" : "Project restored" };
}

/** Admin only; refused with 23503 while the project has daily reports (archive instead). */
export async function deleteProject(projectId: string): Promise<ActionResult> {
  const supabase = await createClient();
  const { error, count } = await supabase.from("projects").delete({ count: "exact" }).eq("id", projectId);
  if (error) return fail(error);
  if (!count) return { ok: false, message: "You don't have permission to do that." };
  refresh();
  return { ok: true, message: "Project deleted" };
}

export async function addMember(projectId: string, userId: string, role: Enums<"project_member_role">): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase.from("project_members")
    .upsert({ project_id: projectId, user_id: userId, member_role: role, removed_at: null }, { onConflict: "project_id,user_id" });
  if (error) return fail(error);
  refresh();
  return { ok: true, message: "Member added" };
}

export async function removeMember(projectId: string, userId: string): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase.from("project_members").update({ removed_at: new Date().toISOString() })
    .eq("project_id", projectId).eq("user_id", userId);
  if (error) return fail(error);
  refresh();
  return { ok: true, message: "Member removed" };
}

/** Admin only (enforced by public.admin_set_project_pm): replace the project's PM, or remove it with `pmId = null`. */
export async function setProjectPm(projectId: string, pmId: string | null): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("admin_set_project_pm", { p_project: projectId, p_pm: pmId });
  if (error) return fail(error);
  refresh();
  return { ok: true, message: pmId ? "Project PM changed" : "Project PM removed" };
}

export async function changeMemberRole(projectId: string, userId: string, role: Enums<"project_member_role">): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase.from("project_members").update({ member_role: role }).eq("project_id", projectId).eq("user_id", userId);
  if (error) return fail(error);
  refresh();
  return { ok: true, message: "Project role changed" };
}
