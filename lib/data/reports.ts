import "server-only";
import { createClient } from "@/lib/supabase/server";
import { BUCKET } from "@/lib/storage";
import { dhakaToday, fmt } from "@/lib/time";
import { dateRange, isOffDay, projectDayNumber, taskLabel, type DailyRow, type DayRemark, type ReportOrder, type TaskFile } from "@/lib/sheet";
import { totalHours } from "@/lib/hours";
import { reportView } from "@/lib/report-entries";

/** Short-lived signed links (10 min) for stored files, keyed by path, read with the caller's own access. */
async function signedUrls(supabase: Awaited<ReturnType<typeof createClient>>, paths: string[]): Promise<Record<string, string>> {
  if (!paths.length) return {};
  const { data } = await supabase.storage.from(BUCKET).createSignedUrls(paths, 600);
  return Object.fromEntries((data ?? []).filter((s) => s.signedUrl).map((s) => [s.path ?? "", s.signedUrl as string]));
}

/**
 * A task's screenshots and photos from the daily updates that list it (task-row attachments, migration 25),
 * by report id, read with the viewer's own access (only reports they can see) and signed for 10 minutes.
 */
export async function taskRowFiles(taskId: string): Promise<Record<string, TaskFile[]>> {
  const supabase = await createClient();
  const { data } = await supabase.from("daily_report_attachments").select("id, report_id, file_name, mime_type, storage_path, uploaded_at")
    .eq("task_id", taskId).order("uploaded_at");
  const urls = await signedUrls(supabase, (data ?? []).map((a) => a.storage_path));
  const out: Record<string, TaskFile[]> = {};
  for (const a of data ?? []) (out[a.report_id] ??= []).push({ id: a.id, name: a.file_name, mime: a.mime_type, url: urls[a.storage_path] ?? null });
  return out;
}

/** My saved reports, in the viewer's order (lib/auth/capabilities reportOrder). */
export async function listMyReports(userId: string, order: ReportOrder = "desc", page = 0) {
  const supabase = await createClient();
  const { data } = await supabase.from("daily_reports")
    .select("id, report_date, day_name, update_text, locked, submitted_at, project:projects(code, name, start_date, created_at)")
    .eq("user_id", userId).order("report_date", { ascending: order === "asc" }).order("submitted_at", { ascending: order === "asc" })
    .range(page * 200, page * 200 + 199);
  return data ?? [];
}

export async function projectReportFeed(projectId: string, filters: { user?: string; date?: string } = {}, page = 0) {
  const supabase = await createClient();
  let q = supabase.from("daily_reports")
    .select("id, report_date, day_name, update_text, issues, next_task_text, remarks, submitted_at, locked, user_id, author:profiles!daily_reports_user_id_fkey(full_name), daily_report_items(count), daily_report_attachments(count)")
    .eq("project_id", projectId).order("report_date", { ascending: false }).order("submitted_at", { ascending: false })
    .range(page * 50, page * 50 + 49);
  if (filters.user) q = q.eq("user_id", filters.user);
  if (filters.date) q = q.eq("report_date", filters.date);
  const { data } = await q;
  return data ?? [];
}

/** A report with its items and files; files get 10-minute signed URLs (only if the Storage read policy passes). */
export async function getReport(id: string) {
  const supabase = await createClient();
  const { data: report } = await supabase.from("daily_reports")
    .select("*, author:profiles!daily_reports_user_id_fkey(full_name), project:projects(id, code, name, department_id, start_date, created_at), next_task:tasks!daily_reports_next_task_id_fkey(code, title)")
    .eq("id", id).maybeSingle();
  if (!report) return null;
  const [items, files] = await Promise.all([
    supabase.from("daily_report_items").select("*, parent:tasks!daily_report_items_parent_task_id_fkey(code, title)").eq("report_id", id).order("created_at"),
    supabase.from("daily_report_attachments").select("*").eq("report_id", id).order("uploaded_at"),
  ]);
  const attachments = files.data ?? [];
  let urls: Record<string, string> = {};
  if (attachments.length) {
    const { data: signed } = await supabase.storage.from(BUCKET).createSignedUrls(attachments.map((a) => a.storage_path), 600);
    urls = Object.fromEntries((signed ?? []).filter((s) => s.signedUrl).map((s) => [s.path ?? "", s.signedUrl as string]));
  }
  return { report, items: items.data ?? [], attachments: attachments.map((a) => ({ ...a, url: urls[a.storage_path] ?? null })) };
}

/** A task with at least one assigned person: its primary owner (tasks.assigned_to) or an extra one (task_assignees). */
function hasAssignee(t: { assigned_to: string | null; task_assignees: { user_id: string }[] | null }) {
  return Boolean(t.assigned_to) || (t.task_assignees?.length ?? 0) > 0;
}

/**
 * What the daily update form needs: member projects, the project's start (for "Day N"), the open tasks and
 * subtasks of the chosen project that have at least one assigned person (owner or extra assignee; whoever reports,
 * migration 38), each with its parent for the Main Task label, and today's update if any.
 * A task today's update already lists is included even once it is Completed, so its entry stays in the form.
 */
export async function getReportFormData(userId: string, projectId?: string, opts: { date?: string; allProjects?: boolean; viewerId?: string } = {}) {
  const supabase = await createClient();
  // the projects offered: my memberships; an Admin (allProjects) every project RLS shows them
  const projectCols = "id, code, name, archived, status, department_id, start_date, created_at";
  const list = opts.allProjects
    ? ((await supabase.from("projects").select(projectCols)).data ?? [])
    : ((await supabase.from("project_members").select(`project:projects(${projectCols})`).eq("user_id", opts.viewerId ?? userId).is("removed_at", null)).data ?? []).map((m) => m.project);
  // only running projects (status Active) are offered for a daily update
  const projects = list.filter((p): p is NonNullable<typeof p> => Boolean(p && !p.archived && p.status === "Active"))
    .sort((a, b) => a.code.localeCompare(b.code));
  const project = projects.find((p) => p.id === projectId) ?? projects[0];
  if (!project) return { projects, project: null, tasks: [], mainTasks: [], existing: null };
  const [tasks, existing, leafRows, mains] = await Promise.all([
    // every task and subtask of this project (one row each, however many people are assigned); filtered below to
    // those with an assigned person
    supabase.from("tasks").select("id, project_id, code, title, parent_id, status, progress_pct, assigned_to, created_by, contribution_locked, task_assignees(user_id)")
      .eq("project_id", project.id).eq("archived", false).order("code"),
    supabase.from("daily_reports").select("*, daily_report_items(*, parent:tasks!daily_report_items_parent_task_id_fkey(code, title)), daily_report_attachments(*)")
      .eq("user_id", userId).eq("project_id", project.id).eq("report_date", opts.date ?? dhakaToday()).maybeSingle(),
    supabase.from("task_rollup").select("task_id, is_leaf, calculated_progress").eq("project_id", project.id),
    // every open main task of the project (the same records as Responsibilities and the Tasklist): a new subtask can
    // be typed under any of them (migration 37)
    supabase.from("tasks").select("id, code, title, status, assigned_to, task_assignees(user_id)").eq("project_id", project.id).is("parent_id", null).eq("archived", false)
      .neq("status", "Completed").order("code"),
  ]);
  const leaf = new Map((leafRows.data ?? []).map((r) => [r.task_id, r.is_leaf]));
  // a task's progress as Responsibilities shows it: its own for a leaf, the weighted roll-up of its subtasks otherwise
  const calc = new Map((leafRows.data ?? []).map((r) => [r.task_id, r.calculated_progress]));
  const listed = new Set((existing.data?.daily_report_items ?? []).map((i) => i.task_id));
  const mine = (tasks.data ?? []).filter((t) => hasAssignee(t) && (t.status !== "Completed" || listed.has(t.id)))
    .map(({ task_assignees: _a, ...t }) => t);
  const parentIds = [...new Set(mine.map((t) => t.parent_id).filter((x): x is string => Boolean(x)))];
  const { data: parents } = parentIds.length
    ? await supabase.from("tasks").select("id, code, title").in("id", parentIds)
    : { data: [] as { id: string; code: string; title: string }[] };
  const parent = new Map((parents ?? []).map((p) => [p.id, p]));
  return {
    projects, project,
    tasks: mine.map((t) => {
      const p = t.parent_id ? parent.get(t.parent_id) ?? null : null;
      return {
        ...t, is_leaf: leaf.get(t.id) ?? true, calculated_progress: calc.get(t.id) ?? t.progress_pct,
        parent: p ? { ...p, calculated_progress: calc.get(p.id) ?? null } : null,
      };
    }),
    mainTasks: (mains.data ?? []).filter(hasAssignee)
      .map((m) => ({ id: m.id, code: m.code, title: m.title, status: m.status, calculated_progress: calc.get(m.id) ?? null })),
    existing: existing.data ?? null,
  };
}

/**
 * The Admin's remarks on a project's days (migration 27), oldest first. RLS decides what the viewer reads: an Admin
 * and the project's managers every remark, anyone else only the remarks addressed to them.
 */
export async function projectRemarks(projectId: string, from: string, to: string): Promise<DayRemark[]> {
  const supabase = await createClient();
  const { data } = await supabase.from("daily_report_remarks")
    .select("id, report_date, recipient_id, author_id, author_name, recipient_name, body, edit_count, created_at, updated_at, recipient:profiles!daily_report_remarks_recipient_id_fkey(full_name), author:profiles!daily_report_remarks_author_id_fkey(full_name)")
    .eq("project_id", projectId).gte("report_date", from).lte("report_date", to).order("created_at");
  return (data ?? []).map((m) => ({
    id: m.id, date: m.report_date, recipientId: m.recipient_id, recipient: m.recipient_name || m.recipient?.full_name || "",
    authorId: m.author_id, author: m.author_name || m.author?.full_name || "Admin", body: m.body,
    createdAt: m.created_at, updatedAt: m.updated_at, edited: m.edit_count > 0,
  }));
}

/**
 * Every file of one report, signed for 10 minutes with the viewer's own access (RLS and the Storage read policy
 * decide), each with the task row it belongs to. Used by the Attachment column's gallery.
 */
export async function reportFiles(reportId: string) {
  const supabase = await createClient();
  const [{ data: files }, { data: items }] = await Promise.all([
    supabase.from("daily_report_attachments").select("id, file_name, mime_type, size_bytes, storage_path, task_id, uploaded_at").eq("report_id", reportId).order("uploaded_at"),
    supabase.from("daily_report_items").select("task_id, task_code, task_title").eq("report_id", reportId),
  ]);
  const urls = await signedUrls(supabase, (files ?? []).map((f) => f.storage_path));
  const task = new Map((items ?? []).map((i) => [i.task_id, taskLabel(i.task_code, i.task_title)]));
  return (files ?? []).map((f) => ({
    id: f.id, file_name: f.file_name, mime_type: f.mime_type, size_bytes: f.size_bytes, url: urls[f.storage_path] ?? null,
    task: f.task_id ? task.get(f.task_id) ?? null : null,
  }));
}

/** Day 1 of a project's Daily Follow Up: its start date, or the Dhaka date it was created. */
export function projectStart(p: { start_date: string | null; created_at: string }): string {
  return p.start_date ?? fmt(p.created_at, "yyyy-MM-dd");
}

/**
 * The project's Daily Follow Up for a date range: one row per person and date, plus an empty row for a date
 * nobody (or not the chosen person) reported on. RLS decides which reports the viewer reads. `order`: oldest
 * date first (default) or newest first.
 */
export async function projectDailyLog(
  project: { id: string; start_date: string | null; created_at: string },
  opts: { from: string; to: string; user?: { id: string; name: string } | null; workdays?: number[]; order?: ReportOrder },
): Promise<DailyRow[]> {
  const start = projectStart(project);
  const from = opts.from < start ? start : opts.from;           // the sheet starts at Day 1
  if (from > opts.to) return [];
  const supabase = await createClient();
  let q = supabase.from("daily_reports")
    .select("id, user_id, report_date, update_text, issues, next_task_text, remarks, locked, work_hours, author:profiles!daily_reports_user_id_fkey(full_name), next_task:tasks!daily_reports_next_task_id_fkey(code, title), daily_report_items(task_id, task_code, task_title, status_after, progress_after, work_hours, work_text, issues, next_task_text, created_at, parent:tasks!daily_report_items_parent_task_id_fkey(code, title)), daily_report_attachments!daily_report_attachments_report_id_fkey(id, task_id, file_name, mime_type, storage_path, uploaded_at)")
    .eq("project_id", project.id).gte("report_date", from).lte("report_date", opts.to).order("submitted_at");
  if (opts.user) q = q.eq("user_id", opts.user.id);
  const { data } = await q;
  // task-row files get a signed link for their thumbnail (read with the viewer's own access, like the gallery)
  const taskFiles = (data ?? []).flatMap((r) => (r.daily_report_attachments ?? []).filter((a) => a.task_id));
  const urls = await signedUrls(supabase, taskFiles.map((a) => a.storage_path));
  const filesOf = (r: NonNullable<typeof data>[number], taskId: string): TaskFile[] => (r.daily_report_attachments ?? [])
    .filter((a) => a.task_id === taskId).sort((a, b) => a.uploaded_at.localeCompare(b.uploaded_at))
    .map((a) => ({ id: a.id, name: a.file_name, mime: a.mime_type, url: urls[a.storage_path] ?? null }));
  const byDate = new Map<string, NonNullable<typeof data>>();
  (data ?? []).forEach((r) => byDate.set(r.report_date, [...(byDate.get(r.report_date) ?? []), r]));
  const dates = dateRange(from, opts.to);
  if (opts.order === "desc") dates.reverse();
  return dates.flatMap((date): DailyRow[] => {
    const base = { date, dayNo: projectDayNumber(start, date), offDay: isOffDay(date, opts.workdays) };
    const reports = byDate.get(date) ?? [];
    if (!reports.length) {
      return [{ ...base, key: date, reportId: null, userId: null, locked: false, edit: null, mainTask: [], dailySubTask: "", assignedTo: opts.user?.name ?? "", issues: "", nextTask: "", remarks: "" }];
    }
    return reports.map((r) => {
      const items = [...(r.daily_report_items ?? [])].sort((a, b) => a.created_at.localeCompare(b.created_at));
      // entries with their own text (migration 35), or the report's one text for an older report
      const view = reportView(r, items, r.next_task ? taskLabel(r.next_task.code, r.next_task.title) : null);
      return {
      ...base, key: r.id, reportId: r.id, userId: r.user_id, locked: r.locked,
      edit: {
        taskId: items[0]?.task_id ?? null, status: items[0]?.status_after ?? null, progress: items[0]?.progress_after ?? null, nextTask: r.next_task_text ?? "",
        taskHours: items[0]?.work_hours ?? null, reportHours: r.work_hours ?? null,
      },
      hours: totalHours([r.work_hours, ...items.map((i) => i.work_hours)]),
      entries: view.multi,
      mainTask: view.entries.map((e) => ({ ...e, files: filesOf(r, e.taskId) })),
      fileCount: (r.daily_report_attachments ?? []).length,
      dailySubTask: view.text,
      assignedTo: r.author?.full_name ?? "",
      issues: view.issues,
      nextTask: view.nextTask,
      remarks: r.remarks ?? "",
      };
    });
  });
}
