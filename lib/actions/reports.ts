"use server";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { type ActionResult, fail } from "@/lib/errors";
import { BUCKET } from "@/lib/storage";
import { checkUploadClaim, checkUploadContent, deleteRowThenFiles } from "@/lib/uploads";
import { dailyRowInput, firstIssue, remarkInput, reportInput, type DailyRowInput, type RemarkInput, type ReportInput } from "@/lib/validation";
import { dhakaToday } from "@/lib/time";
import { getSession } from "@/lib/auth/session";
import { projectStart, reportFiles } from "@/lib/data/reports";
import type { Json } from "@/types/database";

const refresh = () => revalidatePath("/", "layout");

/** A saved entry's task, so a page can match an entry typed by name to the task the database found or created. */
export type SavedEntryTask = { task_id: string; title: string; parent_id: string | null };

/**
 * One report per user, project and day; items update the listed tasks as the author (save_daily_report).
 * An item may name its task or subtask by text instead (migration 37): the database uses the live task with that
 * name at that level of the project, or creates it for the report's person, so a name never becomes a duplicate.
 * Task entries the report already has stay unless they are named in remove_task_ids. The project is checked
 * here against the caller's live memberships, and again by RLS and the report trigger.
 */
export async function saveReport(input: ReportInput): Promise<ActionResult<{ id: string; tasks?: SavedEntryTask[] }>> {
  const p = reportInput.safeParse(input);
  if (!p.success) return { ok: false, message: firstIssue(p.error) };
  const v = p.data;
  const s = await getSession();
  if (!s || !s.profile.active) return { ok: false, message: "Sign in again to save." };
  if (!s.isAdmin && !s.memberProjectIds.includes(v.project_id)) return { ok: false, message: "You can only report on projects where you are a member." };
  // another person's report, or an earlier day: Admin only (checked again by save_daily_report and the report triggers)
  const forOther = Boolean(v.user_id && v.user_id !== s.userId);
  const today = dhakaToday();
  if (forOther && !s.isAdmin) return { ok: false, message: "Only an Admin can save a daily report for another person." };
  if (v.report_date && v.report_date > today) return { ok: false, message: "A daily report can't be dated after today." };
  if (v.report_date && v.report_date !== today && !s.isAdmin) return { ok: false, message: "Daily reports can be submitted for today only." };
  const supabase = await createClient();
  if (v.report_date && v.report_date !== today) {
    const { data: project } = await supabase.from("projects").select("start_date, created_at").eq("id", v.project_id).maybeSingle();
    if (!project) return { ok: false, message: "Not found, or you no longer have access to it." };
    if (v.report_date < projectStart(project)) return { ok: false, message: "That date is before the project's Day 1." };
  }
  const payload = {
    ...(forOther ? { user_id: v.user_id } : {}),
    ...(v.report_date ? { report_date: v.report_date } : {}),
    project_id: v.project_id, update_text: v.update_text, issues: v.issues || null,
    next_task_id: v.next_task_id || null, next_task_text: v.next_task_text || null,
    // the free-text remark is the Admin's now (migration 27): sent only by an Admin who set it; otherwise it stays
    ...(s.isAdmin && v.remarks != null ? { remarks: v.remarks || null } : {}),
    // hours not tied to a task; absent = keep the saved value
    ...(v.work_hours !== undefined ? { work_hours: v.work_hours } : {}),
    items: v.items.map((i) => ({
      ...(i.task_id ? { task_id: i.task_id } : { new: i.new }), progress_after: i.progress_after ?? null, status_after: i.status_after ?? null, note: i.note || null, work_hours: i.work_hours ?? null,
      // an entry of the multi-entry form (migration 35); without work_text the entry keeps the texts it has
      ...(i.work_text ? { work_text: i.work_text, issues: i.issues || null, next_task_text: i.next_task_text || null } : {}),
    })),
    remove_task_ids: v.remove_task_ids,
  };
  const { data, error } = await supabase.rpc("save_daily_report", { p: payload as unknown as Json });
  if (error) return fail(error);
  // the tasks of the saved entries (a typed entry's task was found or created just now)
  const typed = v.items.some((i) => i.new);
  const tasks = typed
    ? ((await supabase.from("daily_report_items").select("task_id, task_title, parent_task_id").eq("report_id", data)).data ?? [])
      .map((i) => ({ task_id: i.task_id, title: i.task_title, parent_id: i.parent_task_id }))
    : undefined;
  refresh();
  return { ok: true, message: "Report saved", data: { id: data, tasks } };
}

/**
 * Adds or edits one row of the Daily Reports sheet from the Daily reports tab (one row per person, project and day).
 * Your own row for today goes through save_daily_report, exactly like the update form. A row for another person
 * or an earlier date (an overdue report) is for an Admin only: checked here, and again by RLS and the report
 * triggers, so every other user stays limited to their own row for today. A new row is inserted, never upserted:
 * if that person already has a report for that project and date it is left as it is. The Admin row is written by
 * save_daily_row in one transaction, so a refused task entry leaves nothing half-saved; existing task entries
 * stay unless named in remove_task_ids.
 */
export async function saveDailyRow(input: DailyRowInput): Promise<ActionResult<{ id: string }>> {
  const p = dailyRowInput.safeParse(input);
  if (!p.success) return { ok: false, message: firstIssue(p.error) };
  const v = p.data;
  const s = await getSession();
  if (!s || !s.profile.active) return { ok: false, message: "Sign in again to save." };
  const today = dhakaToday();
  // hours go on the row's Main Task when one is chosen, otherwise on the report itself
  const hours = v.work_hours ?? null;
  const item = v.task_id ? { task_id: v.task_id, status_after: v.status, progress_after: v.progress, note: null, work_hours: hours } : null;

  if (v.report_date > today) return { ok: false, message: "A daily report can't be dated after today." };
  const supabase = await createClient();
  // a saved row keeps going through the Admin path when it belongs to someone else (an Admin may give it to another member)
  const owner = v.report_id
    ? (await supabase.from("daily_reports").select("user_id").eq("id", v.report_id).maybeSingle()).data?.user_id ?? null
    : null;
  if (v.user_id === s.userId && v.report_date === today && (!v.report_id || owner === s.userId)) {
    return saveReport({
      project_id: v.project_id, update_text: v.update_text, issues: v.issues, next_task_id: null,
      next_task_text: v.next_task_text, work_hours: item ? null : hours, items: item ? [item] : [], remove_task_ids: v.remove_task_ids,
    });
  }
  if (!s.isAdmin) return { ok: false, message: "Only an Admin can add or change a daily report for an earlier date or for another person." };

  if (v.report_id && owner && owner !== v.user_id) {
    const { data: member } = await supabase.from("project_members").select("user_id").eq("project_id", v.project_id).eq("user_id", v.user_id).is("removed_at", null).maybeSingle();
    if (!member) return { ok: false, message: "Choose a current member of this project." };
  }
  if (!v.report_id) {
    const [{ data: project }, { data: member }] = await Promise.all([
      supabase.from("projects").select("id, start_date, created_at").eq("id", v.project_id).maybeSingle(),
      supabase.from("project_members").select("user_id").eq("project_id", v.project_id).eq("user_id", v.user_id).is("removed_at", null).maybeSingle(),
    ]);
    if (!project) return { ok: false, message: "Not found, or you no longer have access to it." };
    if (!member) return { ok: false, message: "Choose a current member of this project." };
    if (v.report_date < projectStart(project)) return { ok: false, message: "That date is before the project's Day 1." };
  }
  const payload = {
    report_id: v.report_id ?? null, user_id: v.user_id, project_id: v.project_id, report_date: v.report_date,
    update_text: v.update_text, issues: v.issues || null, next_task_text: v.next_task_text || null,
    work_hours: item ? null : hours,
    item: item ? { task_id: item.task_id, status_after: item.status_after, progress_after: item.progress_after, work_hours: hours } : null,
    remove_task_ids: v.remove_task_ids,
  };
  const { data: id, error } = await supabase.rpc("save_daily_row", { p: payload as unknown as Json });
  if (error) {
    return error.code === "23505"
      ? { ok: false, message: owner && owner !== v.user_id
        ? "That person already has a daily report for this project and date, so this one can't be given to them. Nothing was changed."
        : "A daily report is already saved for this person, project and date. It was not changed; open that row to edit it." }
      : fail(error);
  }
  const report = { id };
  refresh();
  return { ok: true, message: owner && owner !== v.user_id ? "Daily update saved and reassigned" : "Daily update saved", data: { id: report.id } };
}

/**
 * Admin: give a remark on a project day to one member, or edit one (migration 27). Checked here for a clear
 * message, and again by RLS (Admin only), the remark trigger (current member, not after today; only text and
 * recipient change) and the column grants (the author is always the signed-in Admin). Every version is kept and
 * the recipient is notified by the database.
 */
export async function saveRemark(input: RemarkInput): Promise<ActionResult<{ id: string }>> {
  const p = remarkInput.safeParse(input);
  if (!p.success) return { ok: false, message: firstIssue(p.error) };
  const v = p.data;
  const s = await getSession();
  if (!s || !s.profile.active) return { ok: false, message: "Sign in again to save." };
  if (!s.isAdmin) return { ok: false, message: "Only an Admin can write remarks." };
  if (v.report_date > dhakaToday()) return { ok: false, message: "A remark can't be dated after today." };
  const supabase = await createClient();
  const { data: member } = await supabase.from("project_members").select("user_id").eq("project_id", v.project_id).eq("user_id", v.recipient_id).is("removed_at", null).maybeSingle();
  if (!member) return { ok: false, message: "Choose a current member of this project." };
  const q = v.id
    ? supabase.from("daily_report_remarks").update({ body: v.body, recipient_id: v.recipient_id }).eq("id", v.id).select("id").maybeSingle()
    : supabase.from("daily_report_remarks").insert({ project_id: v.project_id, report_date: v.report_date, recipient_id: v.recipient_id, body: v.body }).select("id").single();
  const { data, error } = await q;
  if (error) return fail(error);
  // an edit that changed nothing returns no row (the trigger skips it): report it as saved
  refresh();
  return { ok: true, message: v.id ? "Remark updated" : "Remark sent", data: { id: data?.id ?? v.id ?? "" } };
}

/** The files of one report for the Attachment column's gallery, read with the viewer's own access. */
export async function loadReportFiles(reportId: string): Promise<ActionResult<Awaited<ReturnType<typeof reportFiles>>>> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(reportId)) return { ok: false, message: "Not found" };
  const s = await getSession();
  if (!s || !s.profile.active) return { ok: false, message: "Sign in again." };
  return { ok: true, data: await reportFiles(reportId) };
}

/**
 * Records a file already uploaded to Storage as an attachment of a report. Checked here: type list, size, name,
 * that the path is this report's folder, and that the stored bytes really are the declared kind of file
 * (lib/uploads.ts). A file that fails is removed from Storage again. The database then takes size and type from
 * the stored object, and RLS plus the attachment trigger decide whose report may get files.
 * `task_id` links the file to one task row of the report; the database accepts only a task the report lists
 * (foreign key to daily_report_items, migration 25), and the report's own rules decide who may list which task.
 */
export async function recordAttachment(input: { report_id: string; storage_path: string; file_name: string; mime_type: string; size_bytes: number; task_id?: string | null }): Promise<ActionResult> {
  const claim = checkUploadClaim(input);
  if (!claim.ok) return claim;
  const taskId = input.task_id ?? null;
  if (taskId !== null && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(taskId)) return { ok: false, message: "That task can't be used" };
  const s = await getSession();
  if (!s || !s.profile.active) return { ok: false, message: "Sign in again to save." };
  const supabase = await createClient();
  const content = checkUploadContent(input, await readHead(supabase, input.storage_path));
  if (!content.ok) {
    await supabase.storage.from(BUCKET).remove([input.storage_path]);
    return content;
  }
  const { error } = await supabase.from("daily_report_attachments").insert({
    report_id: input.report_id, storage_path: input.storage_path, file_name: input.file_name,
    mime_type: input.mime_type, size_bytes: input.size_bytes, uploaded_by: s.userId, task_id: taskId,
  });
  if (error) {
    // the caller removes the stored object again on any failure
    if (error.code === "23503" && taskId) return { ok: false, message: "That task is not part of this daily update, so the file can't be attached to it. Choose the task in the update first." };
    return fail(error);
  }
  refresh();
  return { ok: true };
}

/** The first bytes of a stored file, read with the caller's own access (a short-lived signed URL); null if unreadable. */
async function readHead(supabase: Awaited<ReturnType<typeof createClient>>, path: string): Promise<Uint8Array | null> {
  const { data } = await supabase.storage.from(BUCKET).createSignedUrl(path, 60);
  if (!data?.signedUrl) return null;
  try {
    // bounded: a slow Storage answer ends in "couldn't be read back, try again" instead of an action that never returns
    const res = await fetch(data.signedUrl, { headers: { Range: "bytes=0-4095" }, cache: "no-store", signal: AbortSignal.timeout(15_000) });
    if (!res.ok || !res.body) return null;
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = []; let size = 0;
    while (size < 4096) {                       // stop early if the server ignored the Range header
      const { done, value } = await reader.read();
      if (done || !value) break;
      chunks.push(value); size += value.length;
    }
    await reader.cancel().catch(() => {});
    const head = new Uint8Array(Math.min(size, 4096));
    let at = 0;
    for (const c of chunks) { const part = c.subarray(0, head.length - at); head.set(part, at); at += part.length; if (at >= head.length) break; }
    return head;
  } catch { return null; }
}

/** Removes stored files with the caller's own access; resolves to how many Storage actually removed. */
async function removeStored(supabase: Awaited<ReturnType<typeof createClient>>, paths: string[]): Promise<number> {
  const { data, error } = await supabase.storage.from(BUCKET).remove(paths);
  return error ? 0 : (data ?? []).length;
}

/**
 * Author while the report is open; PM, Department Head or Admin of the project at any time. Row first, then the
 * stored file (lib/uploads.ts deleteRowThenFiles): a refused delete touches nothing, and a file is never removed
 * while its row stays. If the stored copy cannot be removed afterwards, the caller is told so.
 */
export async function deleteAttachment(attachmentId: string): Promise<ActionResult> {
  const supabase = await createClient();
  const { data: row } = await supabase.from("daily_report_attachments").select("storage_path").eq("id", attachmentId).maybeSingle();
  if (!row) return { ok: false, message: "Not found, or you no longer have access to it." };
  const out = await deleteRowThenFiles({
    deleteRow: async () => supabase.from("daily_report_attachments").delete({ count: "exact" }).eq("id", attachmentId),
    paths: [row.storage_path],
    removeFiles: (paths) => removeStored(supabase, paths),
  });
  if (out.result === "failed") return fail(out.error as Parameters<typeof fail>[0]);
  if (out.result === "refused") return { ok: false, message: "You don't have permission to do that." };
  refresh();
  return out.result === "done" ? { ok: true, message: "File removed" }
    : { ok: true, message: "File removed from the report. Its stored copy could not be deleted; tell your admin so it can be cleaned up." };
}

/** Admin: lock or unlock a report. */
export async function setReportLock(reportId: string, locked: boolean): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase.from("daily_reports").update({ locked }).eq("id", reportId);
  if (error) return fail(error);
  refresh();
  return { ok: true, message: locked ? "Report locked" : "Report unlocked" };
}

/**
 * Admin: delete a report, its items, attachment rows and stored files. The report is deleted first, under RLS
 * (lib/uploads.ts deleteRowThenFiles); the stored files are removed only once that has succeeded, so a refused
 * delete leaves every file in place.
 */
export async function deleteReport(reportId: string): Promise<ActionResult> {
  const supabase = await createClient();
  const { data: files } = await supabase.from("daily_report_attachments").select("storage_path").eq("report_id", reportId);
  const out = await deleteRowThenFiles({
    deleteRow: async () => supabase.from("daily_reports").delete({ count: "exact" }).eq("id", reportId),
    paths: (files ?? []).map((f) => f.storage_path),
    removeFiles: (paths) => removeStored(supabase, paths),
  });
  if (out.result === "failed") return fail(out.error as Parameters<typeof fail>[0]);
  if (out.result === "refused") return { ok: false, message: "You don't have permission to do that." };
  refresh();
  return out.result === "done" ? { ok: true, message: "Report deleted" }
    : { ok: true, message: `Report deleted. ${out.left} stored file(s) could not be deleted and need cleaning up in Storage.` };
}
