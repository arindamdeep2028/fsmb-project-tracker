"use client";
import * as React from "react";
import { useRouter } from "next/navigation";
import { ChevronLeft, ChevronRight, Download } from "lucide-react";
import type { StatusHistoryRow } from "@/lib/data/projects";
import { projectStatusLabel } from "@/lib/project-status";
import { downloadXlsx } from "@/lib/xlsx";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { ActionsMenu, HistoryDialog, StatusDialog, type Open, type ProjectRow } from "./project-list";

/**
 * Client pieces of the Projects page (migration 39 redesign): one shared Actions menu state (Edit, Change status,
 * status history: the same dialogs and rules as before), selects that apply on change, and the Excel export.
 */
const MenuCtx = React.createContext<(o: Open) => void>(() => {});

export function ProjectMenuProvider({ history, children }: { history: Record<string, StatusHistoryRow[]>; children: React.ReactNode }) {
  const [open, setOpen] = React.useState<Open>(null);
  return (
    <MenuCtx.Provider value={setOpen}>
      {children}
      <Dialog open={open?.kind === "status"} onOpenChange={(o) => { if (!o) setOpen(null); }}>
        {open?.kind === "status" ? <StatusDialog project={open.project} to={open.to} onDone={() => setOpen(null)} /> : null}
      </Dialog>
      <Dialog open={open?.kind === "history"} onOpenChange={(o) => { if (!o) setOpen(null); }}>
        {open?.kind === "history" ? <HistoryDialog project={open.project} rows={history[open.project.id] ?? []} /> : null}
      </Dialog>
    </MenuCtx.Provider>
  );
}

export function ProjectCardMenu({ project }: { project: ProjectRow }) {
  const onOpen = React.useContext(MenuCtx);
  return <ActionsMenu project={project} onOpen={onOpen} />;
}

/** A select inside a GET form that applies as soon as it changes (the filters keep working without JavaScript via Apply). */
export function AutoSubmitSelect(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} onChange={(e) => { props.onChange?.(e); e.currentTarget.form?.requestSubmit(); }} />;
}

/** Search box: submits its form on Enter; clearing it (the × of a search field) shows every project again. */
export function SearchBox({ defaultValue }: { defaultValue: string }) {
  const router = useRouter();
  return (
    <input type="search" name="q" defaultValue={defaultValue} placeholder="Search projects…" aria-label="Search projects" data-testid="project-search"
      onChange={(e) => { if (e.currentTarget.value === "" && defaultValue) e.currentTarget.form?.requestSubmit(); }}
      onKeyDown={(e) => { if (e.key === "Escape" && defaultValue) { e.currentTarget.value = ""; router.refresh(); } }}
      className="h-10 w-full rounded-lg border border-line bg-panel pl-9 pr-3 text-[15px] placeholder:text-ink-faint focus:border-steel focus:outline-none" />
  );
}

/**
 * The Category View board: categories side by side with an always-visible horizontal scrollbar, plus left / right
 * buttons that move one screen at a time (shown while there is more to see in that direction).
 */
export function CategoryBoardScroller({ children }: { children: React.ReactNode }) {
  const ref = React.useRef<HTMLDivElement>(null);
  const track = React.useRef<HTMLDivElement>(null);
  // scroll position as fractions: where the visible part starts and how much of the board it shows
  const [view, setView] = React.useState({ start: 0, size: 1, left: false, right: false });
  const measure = React.useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    setView({
      start: max > 0 ? (el.scrollLeft / el.scrollWidth) : 0, size: el.scrollWidth ? el.clientWidth / el.scrollWidth : 1,
      left: el.scrollLeft > 4, right: el.scrollLeft < max - 4,
    });
  }, []);
  React.useEffect(() => {
    measure();
    const ro = new ResizeObserver(measure);
    if (ref.current) ro.observe(ref.current);
    return () => ro.disconnect();
  }, [measure]);
  const move = (dir: 1 | -1) => ref.current?.scrollBy({ left: dir * Math.max(280, ref.current.clientWidth * 0.8), behavior: "smooth" });

  // the always-visible scrollbar under the board (native bars are hidden on overlay-scrollbar systems): drag the
  // thumb, click the track to jump, or use the arrow / Home / End keys on it
  const drag = React.useRef<{ x: number; left: number } | null>(null);
  const onThumbDown = (e: React.PointerEvent) => {
    e.preventDefault(); e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, left: ref.current?.scrollLeft ?? 0 };
  };
  const onThumbMove = (e: React.PointerEvent) => {
    const el = ref.current, t = track.current;
    if (!drag.current || !el || !t) return;
    el.style.scrollBehavior = "auto";
    el.scrollLeft = drag.current.left + (e.clientX - drag.current.x) * (el.scrollWidth / t.clientWidth);
  };
  const onThumbUp = () => { drag.current = null; if (ref.current) ref.current.style.scrollBehavior = ""; };
  const onTrackDown = (e: React.PointerEvent) => {
    const el = ref.current, t = track.current;
    if (!el || !t) return;
    const f = (e.clientX - t.getBoundingClientRect().left) / t.clientWidth;
    el.scrollTo({ left: f * el.scrollWidth - el.clientWidth / 2, behavior: "smooth" });
  };
  const onKey = (e: React.KeyboardEvent) => {
    const el = ref.current;
    if (!el) return;
    const step = { ArrowRight: 120, ArrowLeft: -120, PageDown: el.clientWidth, PageUp: -el.clientWidth } as Record<string, number>;
    if (e.key in step) { e.preventDefault(); el.scrollBy({ left: step[e.key], behavior: "smooth" }); }
    if (e.key === "Home") { e.preventDefault(); el.scrollTo({ left: 0, behavior: "smooth" }); }
    if (e.key === "End") { e.preventDefault(); el.scrollTo({ left: el.scrollWidth, behavior: "smooth" }); }
  };
  const arrow = "absolute top-1/2 z-10 grid size-11 -translate-y-1/2 place-items-center rounded-full border border-line bg-panel text-ink shadow-[0_4px_14px_rgba(38,51,43,0.18)] hover:border-steel hover:text-steel";
  const scrollable = view.size < 0.999;
  return (
    <div>
      <div className="relative">
        {view.left ? <button type="button" aria-label="Scroll categories left" data-testid="board-left" onClick={() => move(-1)} className={`${arrow} -left-3`}><ChevronLeft size={22} /></button> : null}
        <div ref={ref} onScroll={measure} data-testid="category-board" id="category-board"
          className="-mx-1 flex snap-x scroll-px-1 gap-4 overflow-x-auto scroll-smooth px-1 pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {children}
        </div>
        {view.right ? <button type="button" aria-label="Scroll categories right" data-testid="board-right" onClick={() => move(1)} className={`${arrow} -right-3`}><ChevronRight size={22} /></button> : null}
      </div>
      {scrollable ? (
        <div ref={track} role="scrollbar" aria-label="Scroll categories" aria-controls="category-board" aria-orientation="horizontal"
          aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((view.start / Math.max(0.0001, 1 - view.size)) * 100)} tabIndex={0}
          onPointerDown={onTrackDown} onKeyDown={onKey} data-testid="board-scrollbar"
          className="relative mt-2 h-3 w-full cursor-pointer rounded-full bg-[#e3ebe4] focus-visible:outline-offset-2">
          <div data-testid="board-scrollbar-thumb" onPointerDown={onThumbDown} onPointerMove={onThumbMove} onPointerUp={onThumbUp} onPointerCancel={onThumbUp}
            className="absolute inset-y-0 cursor-grab touch-none rounded-full bg-steel transition-colors hover:bg-steel-dark active:cursor-grabbing"
            style={{ left: `${view.start * 100}%`, width: `${Math.max(view.size * 100, 6)}%` }} />
        </div>
      ) : null}
    </div>
  );
}

export type ExportRow = {
  code: string; name: string; status: ProjectRow["status"]; completion: number | null; departments: string[]; categories: string[];
  managingDepartment: string | null; pm: string | null; startDate: string | null; targetEnd: string | null;
};

/** The filtered project list (every page) as an Excel file. */
export function ProjectsExport({ rows, title }: { rows: ExportRow[]; title: string }) {
  const [busy, setBusy] = React.useState(false);
  async function run() {
    setBusy(true);
    try {
      await downloadXlsx(`Projects ${new Date().toISOString().slice(0, 10)}.xlsx`, [{
        name: "Projects", title,
        columns: [
          { header: "Code", width: 80 }, { header: "Project", width: 260 }, { header: "Status", width: 100 },
          { header: "Completion %", width: 100, align: "right", kind: "percent" }, { header: "Departments", width: 180 },
          { header: "Categories", width: 260 }, { header: "Managing department", width: 160 }, { header: "Lead PM", width: 160 },
          { header: "Start", width: 100, kind: "date" }, { header: "Target end", width: 100, kind: "date" },
        ],
        rows: rows.map((r) => [r.code, r.name, projectStatusLabel(r.status), r.completion, r.departments.join(", "), r.categories.join(", "),
          r.managingDepartment, r.pm, r.startDate, r.targetEnd]),
      }]);
    } finally { setBusy(false); }
  }
  return (
    <Button type="button" variant="secondary" onClick={run} pending={busy} data-testid="projects-export" disabled={!rows.length}>
      <Download size={18} aria-hidden />Export
    </Button>
  );
}
