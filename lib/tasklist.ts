import { letterOf, slOf } from "@/lib/sheet";

/**
 * The project Tasklist (the team's Google Sheets layout), built from the project's real tasks: the same task and
 * subtask records as Responsibilities and the Daily Reports. Each main task is a parent row; its subtasks are the
 * rows under it (1a, 1b, …), then a "+ Add subtask" line. Code order. Rows added on the Tasklist before tasks were
 * shared (migration 28: sheet rows, not tasks) are kept as they are: under their main task, or at the end.
 */
export type TasklistTask = {
  id: string; code: string; title: string; parent_id: string | null; status: string; priority: string;
  assigned_to: string; assignee_name: string | null; created_by: string; contribution_locked: boolean;
  is_leaf: boolean; children: TasklistTask[];
  /** the task's start date (assigned_on: the same value as Responsibilities' Start Date) */
  start?: string | null;
  /** the task's deadline (effective_due_at: the same value as Responsibilities' Deadline) */
  due?: string | null;
  /** the allocation set on the task (contribution_pct; null = automatic) and its calculated share among its siblings (0–1) */
  contribution_pct?: number | null;
  share?: number | null;
};

/** A row added on the Tasklist itself before migration 37 (migration 28): a sheet row, not a task (no code, owner or deadline). */
export type SheetRow = {
  id: string; phaseId: string | null; position: number; title: string; status: string; priority: string; comment: string;
  category: Category;
};

/**
 * The Tasklist's four statuses, in this order: Pending, On-Going, Halted, Done. Display words only: the stored task
 * status is unchanged (Blocked is shown as Halted here; the rest of the app keeps its own words).
 */
export const TASKLIST_STATUSES = ["Not started", "In progress", "Blocked", "Completed"] as const;
const TASKLIST_STATUS_LABEL: Record<string, string> = {
  "Not started": "Pending", "In progress": "On-Going", Blocked: "Halted", Completed: "Done", "Plan submitted": "Plan submitted",
};
export const tasklistStatus = (s: string | null | undefined) => (s ? TASKLIST_STATUS_LABEL[s] ?? s : "");

/** A Tasklist line's category, separate from Priority; a line without one is a General Task. */
export const CATEGORIES = ["General", "Urgent"] as const;
export type Category = (typeof CATEGORIES)[number];
export const categoryLabel = (c: string) => `${c} Task`;
/** [background, text] */
export const CATEGORY_TONE: Record<string, [string, string]> = { General: ["#e7ece8", "#34483c"], Urgent: ["#b3261e", "#ffffff"] };

export type TasklistRow =
  /** a main task (level 0) or a subtask (level 1); `no`: 1, 2 … for main tasks, 1a, 1b … for subtasks */
  | { kind: "task"; key: string; no: string; level: 0 | 1; task: TasklistTask }
  /** the "+ Add subtask" line closing a main task's group */
  | { kind: "add-subtask"; key: string; parent: TasklistTask; no: string }
  /** heading over the earlier Tasklist rows that have no main task */
  | { kind: "heading"; key: string; label: string; count: number }
  /** an earlier Tasklist row (not a task) */
  | { kind: "row"; key: string; row: SheetRow };

export const EARLIER_ROWS = "Earlier Tasklist rows (not tasks)";

const byCode = (a: { code: string }, b: { code: string }) => a.code.localeCompare(b.code, undefined, { numeric: true });

/**
 * The Tasklist's lines: every main task, its subtasks, its "+ Add subtask" line (when `addSubtask` says so; a new
 * subtask appears right above it), then the earlier Tasklist rows of that main task; earlier rows without one (or whose main task is gone) at the end under
 * their own heading.
 */
export function tasklistRows(roots: TasklistTask[], sheet: SheetRow[] = [], addSubtask: (t: TasklistTask) => boolean = () => false): TasklistRow[] {
  const sorted = [...roots].sort(byCode);
  const ids = new Set(sorted.map((t) => t.id));
  const rows = [...sheet].sort((a, b) => a.position - b.position);
  const asRow = (r: SheetRow): TasklistRow => ({ kind: "row", key: `row-${r.id}`, row: r });
  const out: TasklistRow[] = [];
  for (const t of sorted) {
    const no = slOf(t.code);
    out.push({ kind: "task", key: t.id, no, level: 0, task: t });
    for (const c of [...t.children].sort(byCode)) out.push({ kind: "task", key: c.id, no: `${no}${letterOf(c.code)}`, level: 1, task: c });
    if (addSubtask(t)) out.push({ kind: "add-subtask", key: `add-${t.id}`, parent: t, no });
    out.push(...rows.filter((r) => r.phaseId === t.id).map(asRow));
  }
  const rest = rows.filter((r) => !r.phaseId || !ids.has(r.phaseId));
  if (rest.length) {
    out.push({ kind: "heading", key: "earlier-rows", label: EARLIER_ROWS, count: rest.length });
    out.push(...rest.map(asRow));
  }
  return out;
}

/** A stable colour per person for the Assigned Person chips (Forest Green family + accents): [background, text]. */
const CHIP_TONES: [string, string][] = [
  ["#2f6b47", "#ffffff"], ["#1f4e79", "#ffffff"], ["#e7ece8", "#26332b"], ["#7a5a12", "#ffffff"],
  ["#5b3f7a", "#ffffff"], ["#9c4a14", "#ffffff"], ["#d9efdf", "#1d6b40"], ["#dfe9f5", "#1f4e79"],
];
export function personTone(id: string): [string, string] {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return CHIP_TONES[h % CHIP_TONES.length];
}
