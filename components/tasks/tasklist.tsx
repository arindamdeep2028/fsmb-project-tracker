"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertCircle, Check, ChevronDown, CornerDownRight, Download, ExternalLink, Loader2, Plus, Trash2, X } from "lucide-react";
import {
  addTaskAssignee, addTasklistRowAssignee, removeTaskAssignee, removeTasklistRow, removeTasklistRowAssignee,
  saveTasklistCategory, saveTasklistComment, setTasklistDeadline, setTasklistOwner, updateTasklistRow, updateTasklistTask,
} from "@/lib/actions/tasklist";
import { createTask, setAllocation } from "@/lib/actions/tasks";
import { STATUS_TONE, dhakaDateOf, sheetDay } from "@/lib/sheet";
import { caretToStart, cellKeyAction } from "@/lib/sheet-keys";
import { AllocationCell, DateCell, PriorityBadge, PrioritySelect, allocationText, onSheetKeyDownCapture } from "@/components/tasks/cells";
import {
  CATEGORIES, CATEGORY_TONE, TASKLIST_STATUSES, categoryLabel, personTone, tasklistStatus,
  type Category, type SheetRow, type TasklistRow, type TasklistTask,
} from "@/lib/tasklist";
import { downloadXlsx } from "@/lib/xlsx";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { useToast } from "@/components/toast";
import type { ActionResult } from "@/lib/errors";
import type { TasklistRowPatch, TasklistTaskPatch } from "@/lib/validation";

type Person = { id: string; name: string };
type Status = NonNullable<TasklistTaskPatch["status"]>;
/** Run a save; `show`: values to show at once, by key, until page data loaded after the save arrives. */
type Save = (fn: () => Promise<ActionResult>, show?: Record<string, unknown>) => Promise<boolean>;

/**
 * One layout for every project's Tasklist (the same columns, widths, row height, wrapping and alignment whatever
 * the project): Task | Assigned Person | Status | Start Date | Deadline | Allocation | Comments | Priority. Start Date
 * is the task's assigned-on day, shown as in Responsibilities (read-only there too). Deadline is the task's
 * one stored deadline (the same value as Responsibilities' Deadline column): everyone sees it; only the project's PM,
 * its Department Head or an Admin set or change it (the database checks that again, migration 37).
 */
const WIDTHS = [420, 230, 130, 110, 130, 124, 230, 120];
/**
 * Every body row has the height of a task row of the reference project (002 R1 measurements: 41px), and the
 * Task cell has the same three slots in every row — number, name, category + icon — so names, categories and
 * icons line up down the column whether a row is a task, a subtask or an earlier Tasklist row.
 */
const ROW = "h-[41px]";
const NO_SLOT = "w-8 shrink-0 pt-1 text-right text-[13px] font-semibold text-ink-soft";
const ICON_SLOT = "flex w-4 shrink-0 justify-center pt-1";
const HEAD = ["Task", "Assigned Person", "Status", "Start Date", "Deadline", "Allocation", "Comments", "Priority"];
const COLS = HEAD.length;
/** The Excel file adds a Category column after Task. */
const EXPORT_HEAD = ["Task", "Category", "Assigned Person", "Status", "Start Date", "Deadline", "Allocation", "Comments", "Priority"];
const EXPORT_WIDTHS = [420, 110, 230, 130, 110, 110, 110, 230, 120];

function Chip({ person, onRemove, owner }: { person: Person; onRemove?: () => void; owner?: boolean }) {
  const [bg, fg] = personTone(person.id);
  return (
    <span data-testid="assignee-chip" title={owner ? `${person.name} (owner)` : person.name}
      className="inline-flex max-w-full items-center gap-1 rounded-md px-2 py-0.5 text-xs font-semibold" style={{ background: bg, color: fg }}>
      <span className="truncate">{person.name}</span>
      {onRemove ? <button type="button" aria-label={`Remove ${person.name}`} onClick={onRemove} className="rounded opacity-75 hover:opacity-100"><X size={12} /></button> : null}
    </span>
  );
}

function Pill({ tone, children }: { tone: [string, string] | undefined; children: React.ReactNode }) {
  const [bg, fg] = tone ?? ["#e9efe9", "#26332b"];
  return <span className="inline-block min-w-[6rem] rounded-md px-2 py-0.5 text-center text-xs font-semibold" style={{ background: bg, color: fg }}>{children}</span>;
}

/**
 * A sheet cell you type into: saves when you press Enter or leave the cell, Esc puts the saved text back. While a
 * save is refused the text stays (marked red) so nothing typed is lost; the next edit or Esc clears the mark.
 */
function CellText({ value, label, placeholder, maxLength, onSave, autoFocus, required, testId }: {
  value: string; label: string; placeholder?: string; maxLength: number; onSave: (v: string) => Promise<boolean>;
  autoFocus?: boolean; required?: boolean; testId?: string;
}) {
  const [draft, setDraft] = useState(value);
  const [focused, setFocused] = useState(false);
  const [bad, setBad] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (!focused && !bad) setDraft(value); }, [value, focused, bad]);
  useEffect(() => { if (autoFocus) ref.current?.focus(); }, [autoFocus]);

  async function commit() {
    const v = draft.trim();
    if (v === value.trim()) { setDraft(value); setBad(false); return; }
    if (required && !v) { setDraft(value); setBad(false); return; }
    const ok = await onSave(v);
    setBad(!ok);
  }
  return (
    <textarea ref={ref} rows={1} aria-label={label} placeholder={placeholder} maxLength={maxLength} value={draft} data-testid={testId}
      onFocus={() => setFocused(true)}
      onBlur={() => { setFocused(false); void commit(); }}
      onChange={(e) => { setDraft(e.target.value); setBad(false); }}
      onKeyDown={(e) => {
        const action = cellKeyAction(e);
        // Ctrl+Enter: caret to the start of the first line (no line break, no save, nothing submitted)
        if (action === "caret-start") { e.preventDefault(); e.stopPropagation(); caretToStart(e.currentTarget); return; }
        if (action === "commit-down") { e.preventDefault(); e.currentTarget.blur(); }
        if (action === "cancel") { setDraft(value); setBad(false); requestAnimationFrame(() => ref.current?.blur()); }
      }}
      className={`block min-h-7 w-full resize-none rounded border bg-transparent px-1.5 py-1 text-[13px] leading-snug [field-sizing:content]
        placeholder:italic placeholder:text-ink-faint hover:border-line focus:border-steel focus:bg-panel focus:outline-none
        ${bad ? "border-[#b3261e] bg-[#fbeceb]" : "border-transparent"}`} />
  );
}

/** Status: Pending, On-Going, Halted, Done, in that order (Blocked is shown as Halted; the stored value is unchanged). */
function StatusSelect({ value, label, onChange }: { value: string; label: string; onChange: (v: string) => void }) {
  const [bg, fg] = STATUS_TONE[value] ?? ["#e9efe9", "#26332b"];
  const options: string[] = [...TASKLIST_STATUSES];
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}
      className="h-7 w-full rounded-md border-0 px-1 text-center text-xs font-semibold" style={{ background: bg, color: fg }}>
      {/* a task still in another status (e.g. Plan submitted) shows it, so nothing changes until a status is chosen */}
      {[...(options.includes(value) ? [] : [value]), ...options].map((x) => <option key={x} value={x} style={{ background: "#fff", color: "#26332b" }}>{tasklistStatus(x)}</option>)}
    </select>
  );
}

/** General Task / Urgent Task (separate from Priority). */
function CategorySelect({ value, label, onChange }: { value: Category; label: string; onChange: (v: Category) => void }) {
  const [bg, fg] = CATEGORY_TONE[value] ?? CATEGORY_TONE.General;
  return (
    <select aria-label={label} title="Task category" value={value} onChange={(e) => onChange(e.target.value as Category)} data-testid="category"
      className="mt-0.5 h-6 w-[6.5rem] shrink-0 rounded border-0 px-1 text-[11px] font-semibold" style={{ background: bg, color: fg }}>
      {CATEGORIES.map((c) => <option key={c} value={c} style={{ background: "#fff", color: "#26332b" }}>{categoryLabel(c)}</option>)}
    </select>
  );
}

function CategoryPill({ value }: { value: Category }) {
  const [bg, fg] = CATEGORY_TONE[value] ?? CATEGORY_TONE.General;
  return <span className="mt-0.5 w-[6.5rem] shrink-0 rounded px-1.5 py-0.5 text-center text-[11px] font-semibold" style={{ background: bg, color: fg }}>{categoryLabel(value)}</span>;
}

/**
 * Change a task's primary assignee (migration 40): any current member of the project. The extra assigned people stay;
 * one chosen from them becomes the primary assignee instead (listed once). Optionally the previous primary assignee
 * stays on as an extra assigned person (only while still a current member).
 */
function ChangeOwnerDialog({ taskName, owner, extra, people, onSave, onClose }: {
  taskName: string; owner: Person; extra: Person[]; people: Person[];
  onSave: (userId: string, keepPrevious: boolean) => void; onClose: () => void;
}) {
  const [to, setTo] = useState("");
  const [keep, setKeep] = useState(false);
  const choices = people.filter((p) => p.id !== owner.id);
  const ownerIsMember = people.some((p) => p.id === owner.id);
  return (
    <DialogContent title="Change primary assignee" description={taskName}>
      <form data-testid="owner-dialog" className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (to) { onSave(to, keep && ownerIsMember); onClose(); } }}>
        <p className="text-sm text-ink-soft">Now: <span className="font-semibold text-ink" data-testid="owner-now">{owner.name}</span></p>
        <label className="block text-sm font-semibold text-ink">
          New primary assignee
          <select autoFocus value={to} onChange={(e) => setTo(e.target.value)} data-testid="owner-select" aria-label="New primary assignee"
            className="mt-1 h-10 w-full rounded-lg border border-line bg-panel px-2 text-[15px] font-normal focus:border-steel focus:outline-none">
            <option value="">Choose a project member…</option>
            {choices.map((p) => <option key={p.id} value={p.id}>{p.name}{extra.some((x) => x.id === p.id) ? " (already assigned)" : ""}</option>)}
          </select>
        </label>
        <label className={`flex items-start gap-2 text-sm ${ownerIsMember ? "text-ink" : "text-ink-faint"}`}>
          <input type="checkbox" checked={keep && ownerIsMember} disabled={!ownerIsMember} onChange={(e) => setKeep(e.target.checked)}
            data-testid="owner-keep" className="mt-0.5 size-4 accent-steel" />
          <span>Keep {owner.name} as an additional assignee{ownerIsMember ? "" : " (no longer a member of this project)"}</span>
        </label>
        <p className="text-xs text-ink-soft">The other assigned people stay as they are. A task always has one primary assignee.</p>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={!to} data-testid="owner-save">Change</Button>
        </div>
      </form>
    </DialogContent>
  );
}

/**
 * Assigned Person chips with add/remove. `owner`: the task's primary assignee, shown first; it is never removed,
 * only replaced (`onOwner`: the chip opens Change primary assignee).
 */
function PeopleCell({ name, owner, extra, people, editable, onAdd, onRemove, onOwner }: {
  name: string; owner?: Person; extra: Person[]; people: Person[]; editable: boolean;
  onAdd: (userId: string) => void; onRemove: (userId: string) => void; onOwner?: (userId: string, keepPrevious: boolean) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [changing, setChanging] = useState(false);
  const candidates = people.filter((p) => p.id !== owner?.id && !extra.some((x) => x.id === p.id));
  const [bg, fg] = owner ? personTone(owner.id) : ["", ""];
  return (
    <div className="flex flex-wrap items-center gap-1">
      {owner && editable && onOwner ? (
        <Dialog open={changing} onOpenChange={setChanging}>
          <button type="button" onClick={() => setChanging(true)} data-testid="owner-chip" aria-label={`Change primary assignee of ${name} (now ${owner.name})`}
            title={`${owner.name} (primary assignee): click to change`}
            className="inline-flex max-w-full items-center gap-1 rounded-md px-2 py-0.5 text-xs font-semibold ring-steel hover:ring-1 focus-visible:ring-2"
            style={{ background: bg, color: fg }}>
            <span className="truncate">{owner.name}</span><ChevronDown size={12} aria-hidden className="shrink-0 opacity-75" />
          </button>
          {changing ? <ChangeOwnerDialog taskName={name} owner={owner} extra={extra} people={people} onSave={onOwner} onClose={() => setChanging(false)} /> : null}
        </Dialog>
      ) : owner ? <Chip person={owner} owner /> : null}
      {extra.map((p) => <Chip key={p.id} person={p} onRemove={editable ? () => onRemove(p.id) : undefined} />)}
      {!owner && !extra.length && !editable ? <span className="text-[13px] text-ink-faint">-</span> : null}
      {editable && candidates.length ? (adding ? (
        <select autoFocus aria-label="Add a person" className="h-7 max-w-[9rem] rounded border border-line bg-panel px-1 text-xs" defaultValue=""
          onBlur={() => setAdding(false)}
          onChange={(e) => { const id = e.target.value; setAdding(false); if (id) onAdd(id); }}>
          <option value="">Add person…</option>
          {candidates.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      ) : (
        <button type="button" aria-label={`Add a person to ${name}`} onClick={() => setAdding(true)}
          className="rounded-full border border-line p-0.5 text-ink-faint hover:border-steel hover:text-steel"><Plus size={13} /></button>
      )) : null}
    </div>
  );
}


/** One load of the page's data; `loadedAt`: server time just before it was read. */
export type TasklistData = {
  loadedAt: string;
  rows: TasklistRow[];
  /** extra assigned people per task, and the people of each earlier Tasklist row (by row id) */
  assignees: Record<string, Person[]>;
  comments: Record<string, string>;
  /** General / Urgent of each existing task (missing = General) */
  categories: Record<string, Category>;
};

/**
 * A value changed here, shown in place of the loaded one until page data loaded after the save arrives.
 * `at`: server time of the save (Infinity while it is still on its way); `seq`: which save set it.
 */
type Local = { v: unknown; at: number; seq: number };
/** How many times a load older than the latest save is thrown away and asked for again before it is used anyway. */
const STALE_RETRIES = 3;

/**
 * The project's Tasklist, laid out like the team's Google Sheet: a dark header, then each main task as a parent
 * row with its subtasks under it (1a, 1b, …) and a "+ Add subtask" line, with Assigned Person chips, Status,
 * Allocation, Comments and Priority. These are the project's real tasks: the same records as Responsibilities and
 * the Daily Reports, so a task added or changed here is there at once, and the other way round. Every member of the
 * project edits it (cells save on their own; the bar above shows the save state); the database checks every change.
 *
 * Saved values never flicker back: a change shows at once and stays until page data loaded after its save comes in,
 * and page data whose load started before the latest save (a refresh still on its way) is not shown; a fresh load is
 * asked for instead.
 */
export function Tasklist({ projectId, projectName, data, people, owners, meId, canEdit, archived, canExport, manages = false }: {
  projectId: string; projectName: string; data: TasklistData; people: Person[];
  /** who a new task or subtask may go to: managers any current member, engineers themselves or an engineer member */
  owners: Person[]; meId: string;
  canEdit: boolean; archived: boolean; canExport: boolean;
  /** the viewer is the project's PM, Department Head or an Admin (changes a locked allocation too, and deadlines) */
  manages?: boolean;
}) {
  // deadlines: the project's PM, Department Head or Admin only; everyone else reads them
  const canDeadline = canEdit && manages;
  const router = useRouter();
  const toast = useToast();
  const [snap, setSnap] = useState(data);
  const [local, setLocal] = useState<Record<string, Local>>({});
  const lastSave = useRef(0);
  const staleTries = useRef(0);
  const seq = useRef(0);
  const [pending, setPending] = useState(0);
  const [state, setState] = useState<{ ok: boolean; message: string } | null>(null);
  const [exporting, setExporting] = useState(false);

  // take new page data only if it was loaded after the latest save; drop the local values it now contains
  useEffect(() => {
    const t = Date.parse(data.loadedAt);
    if (t < lastSave.current && staleTries.current < STALE_RETRIES) { staleTries.current++; router.refresh(); return; }
    staleTries.current = 0;
    setSnap(data);
    setLocal((o) => Object.fromEntries(Object.entries(o).filter(([, e]) => e.at > t)));
  }, [data, router]);

  const val = <T,>(key: string, loaded: T): T => (key in local ? (local[key].v as T) : loaded);
  const savedAtOf = (r: ActionResult) => (r.ok ? Date.parse(((r.data ?? {}) as { at?: string }).at ?? "") || 0 : 0);
  const done = (r: ActionResult) => {
    if (r.ok) { setState({ ok: true, message: "All changes saved" }); router.refresh(); }
    else { setState({ ok: false, message: r.message }); toast({ ok: false, message: r.message }); }
  };

  /** Run a save; `show`: the values to show at once (by key) while it is on its way and until newer data arrives. */
  const save: Save = async (fn, show = {}) => {
    const mine = ++seq.current;
    const keys = Object.keys(show);
    if (keys.length) setLocal((o) => ({ ...o, ...Object.fromEntries(keys.map((k) => [k, { v: show[k], at: Infinity, seq: mine }])) }));
    setPending((n) => n + 1);
    const r = await fn().catch(() => ({ ok: false as const, message: "Couldn't reach the server. Try again." }));
    setPending((n) => n - 1);
    const at = savedAtOf(r);
    if (r.ok) lastSave.current = Math.max(lastSave.current, at);
    if (keys.length) {
      setLocal((o) => {
        const n = { ...o };
        for (const k of keys) {
          if (n[k]?.seq !== mine) continue;                     // a later change of the same cell owns it now
          if (r.ok) n[k] = { ...n[k], at }; else delete n[k];   // refused: the saved value shows again
        }
        return n;
      });
    }
    done(r);
    return r.ok;
  };

  /** The Allocation cell: its own draft and mark; the bar and the page data follow the save. */
  const saveAllocation = async (taskId: string, v: number | null) => {
    setPending((n) => n + 1);
    const r = await setAllocation(taskId, v).catch(() => ({ ok: false as const, message: "Couldn't reach the server. Try again." }));
    setPending((n) => n - 1);
    if (r.ok) { setState({ ok: true, message: "All changes saved" }); router.refresh(); } else setState({ ok: false, message: r.message });
    return r;
  };

  /**
   * A new main task (parent null) or a subtask, by name: a real task, assigned to the main task's owner (a subtask)
   * or to the viewer when they may own it, else to the first person it may go to. Urgent: its category is set next.
   */
  const ownerOk = (id: string) => owners.some((o) => o.id === id);
  async function addTask(title: string, parent: TasklistTask | null, cat: Category): Promise<boolean> {
    const owner = parent && ownerOk(parent.assigned_to) ? parent.assigned_to : ownerOk(meId) ? meId : owners[0]?.id;
    if (!owner) { toast({ ok: false, message: "There is no current member this task can be assigned to." }); return false; }
    setPending((n) => n + 1);
    const r = await createTask({ project_id: projectId, parent_id: parent?.id ?? null, title, priority: "Normal", assigned_to: owner })
      .catch(() => ({ ok: false as const, message: "Couldn't reach the server. Try again." }));
    let note: string | null = null;
    if (r.ok && cat === "Urgent" && r.data) {
      const c = await saveTasklistCategory({ task_id: r.data.id, category: "Urgent", project_id: projectId }).catch(() => ({ ok: false as const, message: "" }));
      if (!c.ok) note = "its category could not be set to Urgent";
    }
    setPending((n) => n - 1);
    if (r.ok) {
      toast({ ok: true, message: note ? `${r.message}, but ${note}` : `${r.message ?? "Task added"}${parent ? ` under ${parent.code}` : ""}` });
      setState({ ok: true, message: "All changes saved" });
      router.refresh();
    } else { setState({ ok: false, message: r.message ?? "Couldn't add the task" }); toast({ ok: false, message: r.message ?? "Couldn't add the task" }); }
    return r.ok;
  }

  // what is shown: the loaded data with the local values on top (removed rows left out)
  const people_ = (id: string) => val(`p:${id}`, snap.assignees[id] ?? []);
  const rows: TasklistRow[] = snap.rows.flatMap((r): TasklistRow[] => {
    if (r.kind === "heading" || r.kind === "add-subtask") return [r];
    if (r.kind === "row") {
      const x = r.row, k = `r:${x.id}:`;
      if (val(`x:${x.id}`, false)) return [];
      return [{ ...r, row: { ...x, title: val(k + "title", x.title), status: val(k + "status", x.status), priority: val(k + "priority", x.priority),
        comment: val(k + "comment", x.comment), phaseId: val(k + "phase", x.phaseId), category: val(k + "category", x.category) } }];
    }
    const t = r.task, k = `t:${t.id}:`;
    return [{ ...r, task: { ...t, title: val(k + "title", t.title), status: val(k + "status", t.status), priority: val(k + "priority", t.priority),
      assigned_to: val(k + "assigned_to", t.assigned_to), assignee_name: val(k + "assignee_name", t.assignee_name) } }];
  });
  const commentOf = (id: string) => val(`c:${id}`, snap.comments[id] ?? "");
  const categoryOf = (id: string) => val<Category>(`g:${id}`, snap.categories[id] ?? "General");
  const mainCount = rows.filter((r) => r.kind === "task" && r.level === 0).length;

  async function exportExcel() {
    setExporting(true);
    try {
      const out: (string | null)[][] = [];
      const heads: number[] = [];
      for (const r of rows) {
        if (r.kind === "add-subtask") continue;
        if (r.kind === "heading") { heads.push(out.length); out.push([r.label, null, null, null, null, null, null, null, null]); continue; }
        if (r.kind === "row") {
          const x = r.row;
          out.push([x.title || "-", categoryLabel(x.category), people_(x.id).map((p) => p.name).join(", "), tasklistStatus(x.status), "-", "-", "-", x.comment || "-", x.priority]);
          continue;
        }
        const t = r.task;
        if (r.level === 0) heads.push(out.length);
        const names = [t.assignee_name ?? "", ...people_(t.id).map((p) => p.name)].filter(Boolean).join(", ");
        out.push([`${r.level ? "    " : ""}${r.no}. ${t.title}`, categoryLabel(categoryOf(t.id)), names, tasklistStatus(t.status), sheetDay(t.start) || "-", sheetDay(t.due) || "-", allocationText(t.share), commentOf(t.id) || "-", t.priority]);
      }
      await downloadXlsx(`${projectName.replace(/[^\w-]+/g, "-")}-tasklist`, [{
        name: "Tasklist", title: projectName,
        columns: EXPORT_HEAD.map((header, i) => ({ header, width: EXPORT_WIDTHS[i], kind: i === 3 ? "status" : i === 8 ? "priority" : "text", align: i === 1 || i === 3 || i === 4 || i === 5 || i === 6 || i === 8 ? "center" : "left" })),
        rows: out, headerFill: "#34483c",
        rowStyle: (i) => (heads.includes(i) ? { fill: "#dfe8e0", color: "#26332b", bold: true } : undefined),
      }]);
    } catch { toast({ ok: false, message: "The Excel file couldn't be made. Try again." }); }
    setExporting(false);
  }

  /** Add or remove a person on a task or row, showing the new list at once. */
  const peopleOps = (id: string, add: (userId: string) => Promise<ActionResult>, remove: (userId: string) => Promise<ActionResult>) => ({
    onAdd: (userId: string) => {
      const p = people.find((x) => x.id === userId);
      if (p) void save(() => add(userId), { [`p:${id}`]: [...people_(id), p] });
    },
    onRemove: (userId: string) => void save(() => remove(userId), { [`p:${id}`]: people_(id).filter((x) => x.id !== userId) }),
  });
  /**
   * A new primary assignee (migration 40), shown at once: the chosen person leaves the extra people (listed once),
   * the previous primary assignee joins them when kept; the other extra people stay as they are.
   */
  const ownerOp = (t: TasklistTask) => (userId: string, keepPrevious: boolean) => {
    const p = people.find((x) => x.id === userId);
    if (!p || userId === t.assigned_to) return;
    const extra = people_(t.id).filter((x) => x.id !== userId);
    const prev: Person = { id: t.assigned_to, name: t.assignee_name ?? "" };
    const shown = keepPrevious && !extra.some((x) => x.id === prev.id) ? [...extra, prev] : extra;
    void save(() => setTasklistOwner({ task_id: t.id, user_id: userId, keep_previous: keepPrevious, project_id: projectId }),
      { [`t:${t.id}:assigned_to`]: userId, [`t:${t.id}:assignee_name`]: p.name, [`p:${t.id}`]: shown });
  };

  const cell = "border border-line px-2 py-1 align-middle";
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-soft">
          <span>
            {archived ? "This project is archived, so its Tasklist is read-only."
              : canEdit ? "Click a cell to edit it. Changes save on their own (Enter or click away; Esc cancels). Tasks here are the same as in Responsibilities."
                : "Only members of this project can edit its Tasklist."}
          </span>
          {canEdit ? (
            <span data-testid="save-status" aria-live="polite"
              className={`inline-flex items-center gap-1 text-xs font-semibold ${pending ? "text-ink-soft" : state?.ok === false ? "text-[#b3261e]" : "text-[#1d6b40]"}`}>
              {pending ? <><Loader2 size={13} className="animate-spin" />Saving…</>
                : state?.ok === false ? <><AlertCircle size={13} />Not saved: {state.message}</>
                  : state ? <><Check size={13} />{state.message}</> : null}
            </span>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canEdit ? <NewTaskForm onAdd={(title, cat) => addTask(title, null, cat)} /> : null}
          {canExport ? <Button variant="secondary" size="sm" onClick={exportExcel} pending={exporting}><Download size={16} className="mr-1" />Export Excel</Button> : null}
        </div>
      </div>
      <div className="max-h-[calc(100vh-13rem)] overflow-auto rounded-lg border border-line bg-panel" onKeyDownCapture={onSheetKeyDownCapture}>
        <table className="w-full min-w-[1494px] table-fixed border-collapse text-sm" data-testid="tasklist" data-sheet="tasklist">
          <colgroup>{WIDTHS.map((w, i) => <col key={i} style={{ width: w }} />)}</colgroup>
          <thead className="sticky top-0 z-10">
            <tr className="bg-steel text-white">{HEAD.map((h) => <th key={h} className="border border-steel-dark px-2.5 py-2 text-center font-semibold">{h}</th>)}</tr>
          </thead>
          <tbody>
            {mainCount === 0 && !rows.some((r) => r.kind === "row") ? (
              <tr><td colSpan={COLS} className="px-3 py-8 text-center text-ink-soft">{canEdit ? "No tasks yet. Type the first task in New task above." : "No tasks yet."}</td></tr>
            ) : rows.map((r) => {
              if (r.kind === "heading") {
                return (
                  <tr key={r.key} data-testid="tasklist-heading" className={`${ROW} bg-[#dfe8e0]`}>
                    <td colSpan={COLS} className="border border-line px-2.5 py-1.5 font-semibold text-ink">
                      <span>{r.label}</span><span className="ml-2 text-xs font-normal text-ink-soft">{r.count} {r.count === 1 ? "row" : "rows"} · kept as they were; not part of Responsibilities</span>
                    </td>
                  </tr>
                );
              }
              if (r.kind === "add-subtask") {
                return <AddSubtaskLine key={r.key} parent={r.parent} no={r.no} cell={cell} onAdd={(title, cat) => addTask(title, r.parent, cat)} />;
              }
              if (r.kind === "row") {
                const x = r.row;
                return <SheetLine key={r.key} row={x} projectId={projectId} people={people} extra={people_(x.id)}
                  canEdit={canEdit} save={save} cell={cell}
                  ops={peopleOps(x.id, (u) => addTasklistRowAssignee({ row_id: x.id, user_id: u, project_id: projectId }),
                    (u) => removeTasklistRowAssignee({ row_id: x.id, user_id: u, project_id: projectId }))} />;
              }
              const t = r.task;
              return <TaskLine key={r.key} no={r.no} level={r.level} task={t} projectId={projectId} people={people} extra={people_(t.id)}
                comment={commentOf(t.id)} category={categoryOf(t.id)} canEdit={canEdit} canDeadline={canDeadline} canAllocate={canEdit && (manages || !t.contribution_locked)}
                save={save} onAllocation={(v) => saveAllocation(t.id, v)} cell={cell}
                ops={{ ...peopleOps(t.id, (u) => addTaskAssignee({ task_id: t.id, user_id: u, project_id: projectId }),
                  (u) => removeTaskAssignee({ task_id: t.id, user_id: u, project_id: projectId })), onOwner: ownerOp(t) }} />;
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

type PeopleOps = { onAdd: (userId: string) => void; onRemove: (userId: string) => void; onOwner?: (userId: string, keepPrevious: boolean) => void };

/**
 * A task of the project: a main task (parent row, bold) or a subtask (indented under it). Name, people, status,
 * allocation (a main task among the project's main tasks; a subtask among its task's subtasks), comment, priority.
 */
function TaskLine({ no, level, task: t, projectId, people, extra, comment, category, canEdit, canDeadline, canAllocate, save, onAllocation, cell, ops }: {
  no: string; level: 0 | 1; task: TasklistTask; projectId: string; people: Person[]; extra: Person[]; comment: string; category: Category;
  canEdit: boolean; canDeadline: boolean; canAllocate: boolean; save: Save; onAllocation: (v: number | null) => Promise<ActionResult>; cell: string; ops: PeopleOps;
}) {
  const owner: Person = { id: t.assigned_to, name: t.assignee_name ?? "Unassigned" };
  const main = level === 0;
  const done = t.status === "Completed";
  const overdue = !done && Boolean(t.due) && new Date(t.due!) < new Date();
  const patch = (p: TasklistTaskPatch) => save(() => updateTasklistTask({ task_id: t.id, project_id: projectId, patch: p }),
    Object.fromEntries(Object.entries(p).map(([k, v]) => [`t:${t.id}:${k}`, v])));
  return (
    <tr data-testid="tasklist-row" data-task={t.id} data-level={level} className={`${ROW} ${main ? "bg-[#eef3ee] font-semibold" : "hover:bg-paper/60"}`}>
      <td className={cell}>
        <div className={`flex items-start gap-1 ${main ? "" : "pl-5"}`}>
          {main ? null : <CornerDownRight size={13} aria-hidden className="mt-1.5 shrink-0 text-ink-faint" />}
          <span className={NO_SLOT} data-testid="row-no">{no}.</span>
          {canEdit ? (
            <CellText value={t.title} label={`Name of ${t.code}`} maxLength={300} required testId="task-title"
              onSave={(v) => patch({ title: v })} />
          ) : <span className="min-w-0 flex-1 px-1.5 pt-1 text-[13px]" data-testid="task-title-text">{t.title}</span>}
          {canEdit ? (
            <CategorySelect value={category} label={`Category of ${t.title}`}
              onChange={(v) => void save(() => saveTasklistCategory({ task_id: t.id, category: v, project_id: projectId }), { [`g:${t.id}`]: v })} />
          ) : <CategoryPill value={category} />}
          <span className={ICON_SLOT}>
            <Link href={`/projects/${projectId}/tasks/${t.id}`} title={`Open ${t.code}`} aria-label={`Open ${t.code}`}
              className="text-ink-faint hover:text-steel"><ExternalLink size={13} /></Link>
          </span>
        </div>
      </td>
      <td className={`${cell} font-normal`}>
        <PeopleCell name={t.title} owner={owner} extra={extra} people={people} editable={canEdit} onAdd={ops.onAdd} onRemove={ops.onRemove} onOwner={ops.onOwner} />
      </td>
      <td className={`${cell} text-center font-normal`}>
        {canEdit ? <StatusSelect value={t.status} label={`Status of ${t.title}`} onChange={(v) => void patch({ status: v as Status })} />
          : <Pill tone={STATUS_TONE[t.status]}>{tasklistStatus(t.status)}</Pill>}
      </td>
      {/* Start Date: the task's assigned-on day, the same value and format as Start Date in Responsibilities */}
      <td className={`${cell} whitespace-nowrap text-center text-[13px] font-medium`} data-testid="tasklist-start">{sheetDay(t.start) || "-"}</td>
      {/* Deadline: the task's one stored deadline, the same value as Deadline in Responsibilities */}
      <td className={`${cell} text-center font-normal`} data-testid="tasklist-deadline">
        {canDeadline && !done ? (
          <DateCell value={dhakaDateOf(t.due)} label={`Deadline of ${t.title}`} col={main ? "deadline" : "sub-deadline"} overdue={overdue}
            onSave={async (d) => ({ ok: await save(() => setTasklistDeadline({ task_id: t.id, day: d, project_id: projectId })) })} />
        ) : <span className={`text-[13px] font-medium ${overdue ? "text-signal-red" : ""}`} title={overdue ? "Past the deadline" : undefined}>{sheetDay(t.due) || "-"}</span>}
      </td>
      {/* Allocation: a main task relative to the project's other main tasks; a subtask relative to its siblings */}
      <td className={`${cell} text-center font-normal`} data-testid="tasklist-allocation" title={main ? "Share of the project" : "Share of its main task"}>
        <AllocationCell value={t.contribution_pct ?? null} share={t.share ?? null} label={t.code} editable={canAllocate} locked={t.contribution_locked}
          small={!main} onSave={onAllocation} col={main ? "allocation" : "sub-allocation"} />
      </td>
      <td className={`${cell} font-normal`}>
        {canEdit ? (
          <CellText value={comment} label={`Comment on ${t.title}`} placeholder="-" maxLength={500} testId="task-comment"
            onSave={(v) => save(() => saveTasklistComment({ task_id: t.id, body: v, project_id: projectId }), { [`c:${t.id}`]: v })} />
        ) : <span className="text-[13px]">{comment || "-"}</span>}
      </td>
      <td className={`${cell} text-center font-normal`}>
        {canEdit ? <PrioritySelect value={t.priority} label={`Priority of ${t.title}`} onChange={(v) => void patch({ priority: v })} />
          : <PriorityBadge priority={t.priority} className="min-w-[6rem]" />}
      </td>
    </tr>
  );
}

/** Type a name and press Enter (or Add): a new task or subtask is created at once; the field stays for the next one. */
function useNameInput(onAdd: (title: string, cat: Category) => Promise<boolean>) {
  const [title, setTitle] = useState("");
  const [cat, setCat] = useState<Category>("General");
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  async function add() {
    const t = title.trim();
    if (!t || busy) return;
    setBusy(true);
    const ok = await onAdd(t, cat);
    setBusy(false);
    if (ok) { setTitle(""); requestAnimationFrame(() => ref.current?.focus()); }
  }
  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") { e.preventDefault(); if (!e.ctrlKey && !e.metaKey && !e.altKey) void add(); }
    if (e.key === "Escape") { e.preventDefault(); setTitle(""); e.currentTarget.blur(); }
  };
  return { title, setTitle, cat, setCat, busy, ref, add, onKeyDown };
}

/** New main task (top of the Tasklist): name, General / Urgent, Add. */
function NewTaskForm({ onAdd }: { onAdd: (title: string, cat: Category) => Promise<boolean> }) {
  const f = useNameInput(onAdd);
  return (
    <form data-testid="new-task-form" className="flex flex-wrap items-center gap-1.5 rounded-lg border border-line bg-panel px-2 py-1"
      onSubmit={(e) => { e.preventDefault(); void f.add(); }}>
      <span className="text-sm font-semibold text-ink">New task</span>
      <input ref={f.ref} value={f.title} onChange={(e) => f.setTitle(e.target.value)} onKeyDown={f.onKeyDown} maxLength={300} disabled={f.busy}
        placeholder="Type a main task and press Enter…" aria-label="New task name" data-testid="tasklist-new-task"
        className="h-8 w-64 rounded border border-line bg-panel px-1.5 text-sm placeholder:text-ink-faint focus:border-steel focus:outline-none" />
      <select aria-label="Category of the new task" value={f.cat} onChange={(e) => f.setCat(e.target.value as Category)} className="h-8 rounded border border-line bg-panel px-1 text-sm">
        {CATEGORIES.map((c) => <option key={c} value={c}>{categoryLabel(c)}</option>)}
      </select>
      <Button size="sm" type="submit" pending={f.busy} disabled={!f.title.trim()} data-testid="tasklist-add-task"><Plus size={15} className="mr-1" />Add task</Button>
    </form>
  );
}

/** "+ Add subtask" under a main task: the new subtask goes straight in as a row of that task. */
function AddSubtaskLine({ parent, no, cell, onAdd }: { parent: TasklistTask; no: string; cell: string; onAdd: (title: string, cat: Category) => Promise<boolean> }) {
  const f = useNameInput(onAdd);
  return (
    <tr data-testid="tasklist-add-subtask" data-parent={parent.id} className={ROW}>
      <td colSpan={COLS} className={cell}>
        <div className="flex items-center gap-1.5 pl-5">
          <Plus size={13} aria-hidden className="shrink-0 text-ink-faint" />
          <input ref={f.ref} value={f.title} onChange={(e) => f.setTitle(e.target.value)} onKeyDown={f.onKeyDown} maxLength={300} disabled={f.busy}
            placeholder={`+ Add subtask under ${no}. ${parent.title}…`} aria-label={`New subtask of ${parent.code}`} data-testid="tasklist-subtask-input"
            className="h-7 w-[26rem] max-w-full rounded border border-dashed border-line bg-transparent px-1.5 text-[13px] placeholder:text-ink-faint focus:border-steel focus:bg-[#fffdf3] focus:outline-none" />
          {f.title.trim() ? (
            <>
              <select aria-label="Category of the new subtask" value={f.cat} onChange={(e) => f.setCat(e.target.value as Category)} className="h-7 rounded border border-line bg-panel px-1 text-xs">
                {CATEGORIES.map((c) => <option key={c} value={c}>{categoryLabel(c)}</option>)}
              </select>
              <Button size="sm" type="button" pending={f.busy} onClick={() => void f.add()} data-testid="tasklist-add-subtask-button">Add</Button>
            </>
          ) : null}
        </div>
      </td>
    </tr>
  );
}

/**
 * An earlier Tasklist row (added before tasks were shared; not a task, so not in Responsibilities): every cell
 * editable as before; removable while it was never filled in. It has no allocation.
 */
function SheetLine({ row: x, projectId, people, extra, canEdit, save, cell, ops }: {
  row: SheetRow; projectId: string; people: Person[]; extra: Person[];
  canEdit: boolean; save: Save; cell: string; ops: PeopleOps;
}) {
  const label = x.title || "new row";
  const key = (k: string) => (k === "phase_task_id" ? `r:${x.id}:phase` : `r:${x.id}:${k}`);
  const patch = (p: TasklistRowPatch) => save(() => updateTasklistRow({ row_id: x.id, project_id: projectId, patch: p }),
    Object.fromEntries(Object.entries(p).map(([k, v]) => [key(k), v])));
  const blank = !x.title && !x.comment && !extra.length;
  return (
    <tr data-testid="tasklist-sheet-row" data-row={x.id} className={`${ROW} hover:bg-paper/60`} title="Earlier Tasklist row (not a task)">
      <td className={cell}>
        <div className="flex items-start gap-1 pl-5">
          {/* an earlier row has no task number: the slot stays so its name lines up with the tasks' names */}
          <span className={NO_SLOT} aria-hidden data-testid="row-no" />
          {canEdit ? (
            <>
              <CellText value={x.title} label={`Name of ${label}`} placeholder="Type a name…" maxLength={300} testId="row-title"
                onSave={(v) => patch({ title: v })} />
              <CategorySelect value={x.category} label={`Category of ${label}`} onChange={(v) => void patch({ category: v })} />
            </>
          ) : <><span className="min-w-0 flex-1 px-1.5 pt-1 text-[13px]">{x.title || <span className="text-ink-faint">-</span>}</span><CategoryPill value={x.category} /></>}
          <span className={ICON_SLOT}>
            {canEdit && blank ? (
              <button type="button" title="Remove this empty row" aria-label={`Remove ${label}`} data-testid="remove-row"
                onClick={() => void save(() => removeTasklistRow({ row_id: x.id, project_id: projectId }), { [`x:${x.id}`]: true })}
                className="text-ink-faint hover:text-[#b3261e]"><Trash2 size={13} /></button>
            ) : null}
          </span>
        </div>
      </td>
      <td className={cell}>
        <PeopleCell name={label} extra={extra} people={people} editable={canEdit} onAdd={ops.onAdd} onRemove={ops.onRemove} onOwner={ops.onOwner} />
      </td>
      <td className={`${cell} text-center`}>
        {canEdit ? <StatusSelect value={x.status} label={`Status of ${label}`} onChange={(v) => void patch({ status: v as Status })} />
          : <Pill tone={STATUS_TONE[x.status]}>{tasklistStatus(x.status)}</Pill>}
      </td>
      {/* an earlier row is a sheet line, not a task: it has no start date, deadline or allocation */}
      <td className={`${cell} text-center`} data-testid="tasklist-start"><span className="text-[13px] text-ink-faint">-</span></td>
      <td className={`${cell} text-center`} data-testid="tasklist-deadline"><span className="text-[13px] text-ink-faint">-</span></td>
      {/* an earlier row is a sheet line, not a task: it has no allocation */}
      <td className={`${cell} text-center`} data-testid="tasklist-allocation"><span className="text-[13px] text-ink-faint">-</span></td>
      <td className={cell}>
        {canEdit ? (
          <CellText value={x.comment} label={`Comment on ${label}`} placeholder="-" maxLength={500} testId="row-comment"
            onSave={(v) => patch({ comment: v })} />
        ) : <span className="text-[13px]">{x.comment || "-"}</span>}
      </td>
      <td className={`${cell} text-center`}>
        {canEdit ? <PrioritySelect value={x.priority} label={`Priority of ${label}`} onChange={(v) => void patch({ priority: v })} />
          : <PriorityBadge priority={x.priority} className="min-w-[6rem]" />}
      </td>
    </tr>
  );
}
