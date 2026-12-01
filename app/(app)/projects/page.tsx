import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ChevronDown, ChevronLeft, ChevronRight, Folder, FolderOpen, LayoutGrid, Plus, Search, Settings2, SquareKanban, Building2 } from "lucide-react";
import { requireSession } from "@/lib/auth/session";
import { getDepartments, getProjectCategories, getProjectClassification, getStatusHistory, listProjects } from "@/lib/data/projects";
import { canCreateProject, canExportCsv, canManageProject } from "@/lib/auth/capabilities";
import { LIFECYCLE, PROJECT_DEPARTMENTS, lifecycleOf, parseCategory, parseLifecycle, sortDepartments, type ProjectDepartment } from "@/lib/project-status";
import { LinkButton } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/misc";
import { cn } from "@/lib/utils";
import { AutoSubmitSelect, CategoryBoardScroller, ProjectMenuProvider, ProjectsExport, SearchBox, type ExportRow } from "@/components/projects/project-browser";
import { DEPT_TONE, ProjectCard, ProjectMiniCard, TONES, type CardProject } from "@/components/projects/project-card";

export const metadata: Metadata = { title: "Projects" };

type View = "all" | "department" | "category";
type SP = {
  view?: string; status?: string; pd?: string; cat?: string; q?: string; page?: string; per?: string;
  // dashboard links (unchanged): at risk, organisational department, projects I manage
  risk?: string; dept?: string; managed?: string;
  // links made before the redesign: ?category=embedded opened that tab
  category?: string;
};
const PER = [12, 24, 48, 96];
const FOLDER_MAX = 12;   // cards per department folder before "View all"
const COLUMN_MAX = 50;   // cards scrolled inside a category column; "View all" lists every one
const NONE = "none";     // the "No category" column / filter

/**
 * Projects (migration 39 redesign). Three views: All Departments (each project once), By Department (Software,
 * Embedded, Mechanical, Optical folders; a project in several departments shows in each) and Category View (one
 * column per category from public.project_categories; a project in several categories shows in each).
 * Status (All / Running / Halted / Completed), department, category and search filters apply in every view; the
 * counts beside the statuses follow the other filters. RLS decides which projects the viewer sees, as before.
 */
export default async function ProjectsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const s = await requireSession();
  const sp = await searchParams;
  // a pre-redesign link (?category=embedded) opens that department's folder
  const legacy = parseCategory(sp.category);
  if (legacy && !sp.view) {
    const u = new URLSearchParams(Object.entries(sp).filter(([k, v]) => k !== "category" && typeof v === "string") as [string, string][]);
    u.set("view", "department"); u.set("pd", legacy);
    redirect(`/projects?${u.toString()}`);
  }

  const view: View = sp.view === "department" || sp.view === "category" ? sp.view : "all";
  const lifecycle = parseLifecycle(sp.status);
  const pd = parseCategory(sp.pd) as ProjectDepartment | undefined;
  const q = (sp.q ?? "").trim().slice(0, 100);
  const per = PER.includes(Number(sp.per)) ? Number(sp.per) : 24;

  const [all, categories] = await Promise.all([listProjects(), getProjectCategories()]);
  const cls = await getProjectClassification(all.map((p) => p.id));
  const catById = new Map(categories.map((c) => [c.id, c]));
  const cat = sp.cat === NONE ? NONE : sp.cat && catById.has(sp.cat) ? sp.cat : undefined;

  const projects: CardProject[] = all.map((p) => {
    const c = cls[p.id] ?? { departments: [p.category], categoryIds: [] };
    return {
      id: p.id, code: p.code, name: p.name, department: p.department?.name ?? null, pm: p.pm?.full_name ?? null,
      completion: p.metrics?.completion ?? null, planned: p.metrics?.planned ?? null, atRisk: p.metrics?.atRisk === true,
      status: p.status, targetEnd: p.target_end, startDate: p.start_date, canManage: canManageProject(s, p),
      departments: sortDepartments(c.departments.length ? c.departments : [p.category]),
      categories: categories.filter((x) => c.categoryIds.includes(x.id)).map((x) => ({ id: x.id, name: x.name, active: x.active })),
      managingDepartment: p.department?.name ?? null,
    };
  });
  const raw = new Map(all.map((p) => [p.id, p]));

  // dashboard filters, search, department and category: everything but the status
  const needle = q.toLowerCase();
  const base = projects.filter((p) => {
    const r = raw.get(p.id)!;
    if (sp.risk && !p.atRisk) return false;
    if (sp.dept && r.department_id !== sp.dept) return false;
    if (sp.managed && r.metrics?.managed !== true) return false;
    if (pd && !p.departments.includes(pd)) return false;
    if (cat === NONE ? p.categories.length > 0 : cat && !p.categories.some((c) => c.id === cat)) return false;
    if (needle && ![p.code, p.name, p.pm, p.managingDepartment, ...p.departments, ...p.categories.map((c) => c.name)]
      .some((v) => v?.toLowerCase().includes(needle))) return false;
    return true;
  });
  const rows = base.filter((p) => !lifecycle || lifecycleOf(p.status) === lifecycle);
  const history = await getStatusHistory(rows.map((p) => p.id));
  const orgDeptName = sp.dept ? (await getDepartments()).find((d) => d.id === sp.dept)?.name : null;
  const creates = canCreateProject(s);

  // links keep every filter unless told otherwise; changing a filter goes back to page 1
  const keep: Record<string, string | undefined> = {
    view: view === "all" ? undefined : view, status: lifecycle, pd, cat, q: q || undefined, per: per === 24 ? undefined : String(per),
    risk: sp.risk, dept: sp.dept, managed: sp.managed,
  };
  const href = (patch: Record<string, string | undefined | null>) => {
    const u = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...keep, ...patch })) if (v) u.set(k, v);
    const qs = u.toString();
    return qs ? `/projects?${qs}` : "/projects";
  };
  const hidden = (omit: string[]) => Object.entries(keep).filter(([k, v]) => v && !omit.includes(k))
    .map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />);

  const statusPills = [
    { key: "all", label: "All Projects", count: base.length, active: !lifecycle, to: null as string | null },
    ...LIFECYCLE.map((l) => ({ key: l.key, label: l.label, count: base.filter((p) => p.status === l.status).length, active: lifecycle === l.key, to: l.key as string })),
  ];
  const dot: Record<string, string> = { running: "bg-life-running", halted: "bg-life-halted", completed: "bg-signal-neutral" };

  const exportRows: ExportRow[] = rows.map((p) => ({
    code: p.code, name: p.name, status: p.status, completion: p.completion, departments: p.departments,
    categories: p.categories.map((c) => c.name), managingDepartment: p.managingDepartment, pm: p.pm, startDate: p.startDate, targetEnd: p.targetEnd,
  }));
  const filterText = [
    lifecycle ? LIFECYCLE.find((l) => l.key === lifecycle)?.label : "All statuses", pd ? `Department: ${pd}` : null,
    cat ? `Category: ${cat === NONE ? "No category" : catById.get(cat)?.name}` : null, q ? `Search: "${q}"` : null,
  ].filter(Boolean).join(" · ");
  const newHref = `/projects/new${pd || (cat && cat !== NONE) ? `?${new URLSearchParams({ ...(pd ? { pd } : {}), ...(cat && cat !== NONE ? { cat } : {}) }).toString()}` : ""}`;

  const views: { key: View; label: string; icon: typeof Folder }[] = [
    { key: "all", label: "All Departments", icon: LayoutGrid },
    { key: "department", label: "By Department", icon: Building2 },
    { key: "category", label: "Category View", icon: SquareKanban },
  ];
  const deptCount = (d: ProjectDepartment) => rows.filter((p) => p.departments.includes(d)).length;
  // the category board: active categories, inactive ones only while they still hold projects, then "No category"
  const boardCats = categories.filter((c) => c.active || projects.some((p) => p.categories.some((x) => x.id === c.id)));
  const page = (list: CardProject[]) => {
    const pages = Math.max(1, Math.ceil(list.length / per));
    const n = Math.min(Math.max(1, Number(sp.page) || 1), pages);
    return { items: list.slice((n - 1) * per, n * per), n, pages, total: list.length };
  };

  return (
    <ProjectMenuProvider history={history}>
      <div className="mb-5 flex flex-wrap items-start justify-between gap-4">
        <h1 className="text-[32px] font-bold tracking-tight text-ink">Projects</h1>
        <div className="flex flex-wrap items-center gap-2">
          {s.isAdmin ? <LinkButton href="/projects/categories" data-testid="manage-categories"><Settings2 size={18} aria-hidden />Categories</LinkButton> : null}
          {canExportCsv(s) ? <ProjectsExport rows={exportRows} title={`Projects · ${filterText}`} /> : null}
          {creates ? <LinkButton href={newHref} variant="primary" data-testid="new-project"><Plus size={18} aria-hidden />New project</LinkButton> : null}
        </div>
      </div>

      {/* the three views */}
      <nav aria-label="Project views" className="mb-4 flex flex-wrap gap-2.5">
        {views.map((v) => {
          const Icon = v.icon;
          const on = v.key === view;
          return (
            <Link key={v.key} href={href({ view: v.key === "all" ? undefined : v.key, page: undefined, cat: v.key === "category" ? undefined : keep.cat, pd: v.key === "department" ? undefined : keep.pd })}
              aria-current={on ? "page" : undefined} data-testid={`view-${v.key}`}
              className={cn("inline-flex h-11 items-center gap-2.5 rounded-xl border px-5 text-[15px] font-semibold shadow-sm transition-colors",
                on ? "border-steel bg-steel text-white" : "border-line bg-panel text-ink hover:border-steel hover:text-steel")}>
              <Icon size={19} aria-hidden />{v.label}
            </Link>
          );
        })}
      </nav>

      {sp.risk || sp.dept || sp.managed ? (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-steel/30 bg-steel-wash px-4 py-2 text-sm" data-testid="projects-filter">
          <span>Showing <strong>{[sp.risk ? "projects at risk" : null, sp.managed ? "projects you manage" : null].filter(Boolean).join(", ") || "projects"}</strong>
            {orgDeptName ? <> managed by <strong>{orgDeptName}</strong></> : null}{" · "}<span data-testid="record-count">{rows.length} project{rows.length === 1 ? "" : "s"}</span></span>
          <Link href={href({ risk: undefined, dept: undefined, managed: undefined, page: undefined })} className="text-steel hover:underline">Clear filter</Link>
        </div>
      ) : null}

      {/* filters: status, department, category, search */}
      <form action="/projects" method="get" className="mb-6 flex flex-wrap items-center gap-2.5 rounded-2xl border border-line bg-[#f6f9f6] p-3" data-testid="project-filters">
        {hidden(["status", "pd", "cat", "q", "page"])}
        {lifecycle ? <input type="hidden" name="status" value={lifecycle} /> : null}
        <span className="pl-1 text-sm font-semibold">Filters:</span>
        <nav aria-label="Project status" className="flex flex-wrap gap-2">
          {statusPills.map((p) => (
            <Link key={p.key} href={href({ status: p.to, page: undefined })} aria-current={p.active ? "page" : undefined} data-testid={`status-filter-${p.key}`}
              className={cn("inline-flex h-9 items-center gap-2 rounded-full border px-4 text-sm font-semibold transition-colors",
                p.active ? "border-steel bg-steel text-white" : "border-line bg-panel text-ink hover:border-steel hover:text-steel")}>
              {p.key !== "all" ? <span aria-hidden className={cn("size-2.5 rounded-full", dot[p.key])} /> : null}
              {p.label} <span className={p.active ? "text-white/85" : "text-ink-soft"} data-testid={`status-count-${p.key}`}>({p.count})</span>
            </Link>
          ))}
        </nav>
        <span aria-hidden className="mx-1 hidden h-6 w-px bg-line sm:block" />
        {view !== "department" ? (
          <label className="text-sm"><span className="sr-only">Department</span>
            <AutoSubmitSelect name="pd" defaultValue={pd ?? ""} data-testid="filter-department" className="h-9 rounded-lg border border-line bg-panel px-3 text-sm font-medium">
              <option value="">All Departments</option>
              {PROJECT_DEPARTMENTS.map((d) => <option key={d} value={d}>{d}</option>)}
            </AutoSubmitSelect>
          </label>
        ) : pd ? <input type="hidden" name="pd" value={pd} /> : null}
        {view !== "category" ? (
          <label className="text-sm"><span className="sr-only">Category</span>
            <AutoSubmitSelect name="cat" defaultValue={cat ?? ""} data-testid="filter-category" className="h-9 max-w-64 rounded-lg border border-line bg-panel px-3 text-sm font-medium">
              <option value="">All Categories</option>
              {categories.filter((c) => c.active || c.id === cat).map((c) => <option key={c.id} value={c.id}>{c.name}{c.active ? "" : " (inactive)"}</option>)}
              <option value={NONE}>No category</option>
            </AutoSubmitSelect>
          </label>
        ) : cat ? <input type="hidden" name="cat" value={cat} /> : null}
        <label className="relative ml-auto block w-full sm:w-56 xl:w-64">
          <Search size={16} aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-faint" />
          <SearchBox defaultValue={q} />
        </label>
        <noscript><button className="h-9 rounded-lg border border-line bg-panel px-3 text-sm">Apply</button></noscript>
      </form>

      {view === "all" ? (
        <Grid list={rows} pager={page(rows)} per={per} href={href} hidden={hidden} empty={emptyText(creates, base.length > 0)} />
      ) : view === "department" ? (
        <div className="grid gap-6 lg:grid-cols-[15rem_minmax(0,1fr)]">
          <nav aria-label="Departments" className="h-fit rounded-2xl border border-line bg-panel p-2 lg:sticky lg:top-4" data-testid="department-nav">
            <Link href={href({ pd: undefined, page: undefined })} aria-current={!pd ? "page" : undefined}
              className={cn("flex items-center justify-between rounded-xl px-3 py-2.5 text-sm font-semibold", !pd ? "bg-steel text-white" : "hover:bg-steel-wash")}>
              All departments<span className={!pd ? "text-white/85" : "text-ink-soft"}>{rows.length}</span>
            </Link>
            {PROJECT_DEPARTMENTS.map((d) => (
              <Link key={d} href={href({ pd: d, page: undefined })} aria-current={pd === d ? "page" : undefined} data-testid={`dept-nav-${d}`}
                className={cn("mt-1 flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-sm font-medium", pd === d ? "bg-steel text-white" : "hover:bg-steel-wash")}>
                <span aria-hidden className={cn("size-3 rounded", TONES[DEPT_TONE[d]].tab)} />{d}
                <span className={cn("ml-auto", pd === d ? "text-white/85" : "text-ink-soft")}>{deptCount(d)}</span>
              </Link>
            ))}
          </nav>
          <div className="min-w-0 space-y-5">
            {pd ? (
              <FolderShell name={pd} count={deptCount(pd)} toneIdx={DEPT_TONE[pd]} testid={`dept-folder-${pd}`} back={href({ pd: undefined, page: undefined })} backLabel="All departments">
                {(() => { const list = rows.filter((p) => p.departments.includes(pd)); return <Grid list={list} pager={page(list)} per={per} href={href} hidden={hidden} empty={emptyText(creates, base.length > 0)} compact />; })()}
              </FolderShell>
            ) : PROJECT_DEPARTMENTS.map((d) => {
              const list = rows.filter((p) => p.departments.includes(d));
              return (
                <details key={d} open className="group rounded-2xl border border-line bg-panel shadow-[0_2px_10px_rgba(38,51,43,0.05)]" data-testid={`dept-folder-${d}`}>
                  <summary className={cn("flex cursor-pointer list-none items-center gap-3 rounded-2xl bg-gradient-to-r to-white px-5 py-3.5 [&::-webkit-details-marker]:hidden", TONES[DEPT_TONE[d]].wash)}>
                    <Folder size={22} aria-hidden className="text-steel group-open:hidden" /><FolderOpen size={22} aria-hidden className="hidden text-steel group-open:block" />
                    <h2 className="text-lg font-bold">{d}</h2>
                    <span className="rounded-full bg-panel px-2.5 py-0.5 text-sm font-semibold text-ink-soft" data-testid={`dept-count-${d}`}>{list.length}</span>
                    {list.length > FOLDER_MAX ? <Link href={href({ pd: d, page: undefined })} className="ml-auto text-sm font-semibold text-steel hover:underline" data-testid={`dept-viewall-${d}`}>View all ({list.length})</Link>
                      : <Link href={href({ pd: d, page: undefined })} className="ml-auto text-sm font-medium text-steel hover:underline">View all</Link>}
                    <ChevronDown size={20} aria-label="Expand or collapse" className="shrink-0 text-ink-soft transition-transform group-open:rotate-180" />
                  </summary>
                  <div className="px-4 pb-4">
                    {list.length ? (
                      <div className="flex snap-x gap-4 overflow-x-auto pb-2 pt-3" data-testid={`dept-row-${d}`}>
                        {list.slice(0, FOLDER_MAX).map((p) => <ProjectCard key={p.id} p={p} tone={TONES[DEPT_TONE[d]]} className="w-[18.5rem] shrink-0 snap-start" />)}
                        {list.length > FOLDER_MAX ? (
                          <Link href={href({ pd: d, page: undefined })} className="grid w-44 shrink-0 place-items-center rounded-2xl border border-dashed border-line text-sm font-semibold text-steel hover:border-steel">
                            +{list.length - FOLDER_MAX} more<br />View all
                          </Link>
                        ) : null}
                      </div>
                    ) : <p className="pt-3 text-sm text-ink-soft">No {lifecycle ? LIFECYCLE.find((l) => l.key === lifecycle)?.label.toLowerCase() + " " : ""}projects in {d}{q || cat ? " match the filters" : ""}.</p>}
                  </div>
                </details>
              );
            })}
          </div>
        </div>
      ) : (
        /* Category View */
        cat ? (
          <FolderShell name={cat === NONE ? "No category" : catById.get(cat)!.name + (catById.get(cat)!.active ? "" : " (inactive)")} count={rows.length}
            toneIdx={Math.max(0, boardCats.findIndex((c) => c.id === cat)) % TONES.length} testid="category-focus" back={href({ cat: undefined, page: undefined })} backLabel="All categories">
            <Grid list={rows} pager={page(rows)} per={per} href={href} hidden={hidden} empty={emptyText(creates, base.length > 0)} compact />
          </FolderShell>
        ) : (
          <CategoryBoardScroller>
            {[...boardCats.map((c, i) => ({ id: c.id, name: c.name, active: c.active, tone: TONES[i % TONES.length], list: rows.filter((p) => p.categories.some((x) => x.id === c.id)) })),
              ...(projects.some((p) => !p.categories.length) ? [{ id: NONE, name: "No category", active: true, tone: TONES[5], list: rows.filter((p) => !p.categories.length) }] : [])]
              .map((col) => (
                // a fixed-height column: the header and the footer stay put, only the cards scroll (independently per column)
                <section key={col.id} className={cn("flex h-[36rem] w-[17rem] shrink-0 snap-start flex-col overflow-hidden rounded-2xl border bg-gradient-to-b to-[#fbfdfb] p-3", col.tone.wash, col.tone.ring)}
                  data-testid={`category-col-${col.name}`} aria-label={col.name}>
                  <header className="mb-3 flex shrink-0 items-start justify-between gap-2 px-1" data-testid="col-header">
                    <h2 className="text-[15px] font-bold leading-snug">{col.name}{col.active ? "" : <span className="ml-1 text-xs font-medium text-ink-soft">(inactive)</span>}</h2>
                    <span className="shrink-0 rounded-full bg-panel px-2 py-0.5 text-sm font-semibold" data-testid="col-count">{col.list.length}</span>
                  </header>
                  <div tabIndex={0} aria-label={`${col.name} projects`} data-testid="col-scroll"
                    className="-mr-1.5 min-h-0 flex-1 space-y-2.5 overflow-y-auto overscroll-contain pr-1.5 [scrollbar-color:#9aab9f_transparent] [scrollbar-width:thin] focus-visible:outline-offset-0">
                    {col.list.slice(0, COLUMN_MAX).map((p) => <ProjectMiniCard key={p.id} p={p} />)}
                    {!col.list.length ? <p className="px-1 text-sm text-ink-soft">No projects{lifecycle || q || pd ? " match the filters" : " yet"}.</p> : null}
                  </div>
                  <div className="mt-3 flex shrink-0 flex-col gap-1.5" data-testid="col-footer">
                    {col.list.length > 0 ? <Link href={href({ cat: col.id, page: undefined })} className="rounded-lg px-2 py-1.5 text-center text-sm font-semibold text-steel hover:bg-panel" data-testid={`col-viewall-${col.name}`}>
                      View all ({col.list.length})</Link> : null}
                    {creates && col.active && col.id !== NONE ? <Link href={`/projects/new?cat=${col.id}`} className="rounded-lg border border-dashed border-line bg-panel/70 px-2 py-1.5 text-center text-sm font-medium text-steel hover:border-steel">+ Add project</Link> : null}
                  </div>
                </section>
              ))}
          </CategoryBoardScroller>
        )
      )}
    </ProjectMenuProvider>
  );
}

function emptyText(creates: boolean, anyAtAll: boolean) {
  return anyAtAll ? "No projects match these filters." : creates ? "Create the first project with New project." : "Your PM adds you to projects.";
}

function FolderShell({ name, count, toneIdx, testid, back, backLabel, children }: {
  name: string; count: number; toneIdx: number; testid: string; back: string; backLabel: string; children: React.ReactNode;
}) {
  const t = TONES[toneIdx % TONES.length];
  return (
    <section className="relative pt-3" data-testid={testid}>
      <span aria-hidden className={cn("absolute left-5 top-0 h-4 w-28 rounded-t-xl", t.tab)} />
      <div className={cn("rounded-2xl border bg-gradient-to-b to-white to-40% p-5", t.wash, t.ring)}>
        <div className="mb-2 flex flex-wrap items-center gap-3">
          <FolderOpen size={22} aria-hidden className="text-steel" />
          <h2 className="text-xl font-bold">{name}</h2>
          <span className="rounded-full bg-panel px-2.5 py-0.5 text-sm font-semibold text-ink-soft" data-testid="folder-count">{count}</span>
          <Link href={back} className="ml-auto inline-flex items-center gap-1 text-sm font-semibold text-steel hover:underline"><ChevronLeft size={16} aria-hidden />{backLabel}</Link>
        </div>
        {children}
      </div>
    </section>
  );
}

/** A paginated card grid with the projects-per-page choice. */
function Grid({ list, pager, per, href, hidden, empty, compact }: {
  list: CardProject[]; pager: { items: CardProject[]; n: number; pages: number; total: number }; per: number;
  href: (p: Record<string, string | undefined | null>) => string; hidden: (omit: string[]) => React.ReactNode; empty: string; compact?: boolean;
}) {
  if (!list.length) return <EmptyState title="No projects here">{empty}</EmptyState>;
  const from = (pager.n - 1) * per + 1, to = Math.min(pager.n * per, pager.total);
  const nums = Array.from({ length: pager.pages }, (_, i) => i + 1).filter((i) => i === 1 || i === pager.pages || Math.abs(i - pager.n) <= 2);
  return (
    <>
      <div className={cn("grid gap-5 pt-1", compact ? "sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4" : "sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-5")} data-testid="project-grid">
        {pager.items.map((p) => <ProjectCard key={p.id} p={p} />)}
      </div>
      <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4 text-sm" data-testid="pager">
        <span className="text-ink-soft" data-testid="showing">Showing {from}–{to} of {pager.total} project{pager.total === 1 ? "" : "s"}</span>
        <div className="flex flex-wrap items-center gap-3">
          <nav aria-label="Pages" className="flex items-center gap-1">
            {pager.n > 1 ? <Link href={href({ page: String(pager.n - 1) })} aria-label="Previous page" className="grid size-9 place-items-center rounded-lg border border-line bg-panel hover:border-steel"><ChevronLeft size={16} /></Link> : null}
            {nums.map((i, k) => (
              <span key={i} className="flex items-center gap-1">
                {k > 0 && i - nums[k - 1] > 1 ? <span className="px-1 text-ink-faint">…</span> : null}
                <Link href={href({ page: i === 1 ? undefined : String(i) })} aria-current={i === pager.n ? "page" : undefined}
                  className={cn("grid h-9 min-w-9 place-items-center rounded-lg border px-2 font-semibold", i === pager.n ? "border-steel bg-steel text-white" : "border-line bg-panel hover:border-steel")}>{i}</Link>
              </span>
            ))}
            {pager.n < pager.pages ? <Link href={href({ page: String(pager.n + 1) })} aria-label="Next page" className="grid size-9 place-items-center rounded-lg border border-line bg-panel hover:border-steel"><ChevronRight size={16} /></Link> : null}
          </nav>
          <form action="/projects" method="get" className="flex items-center gap-2">
            {hidden(["per", "page"])}
            <label htmlFor="per-page" className="text-ink-soft">Per page</label>
            <AutoSubmitSelect id="per-page" name="per" defaultValue={String(per)} data-testid="per-page" className="h-9 rounded-lg border border-line bg-panel px-2 font-medium">
              {PER.map((n) => <option key={n} value={n}>{n}</option>)}
            </AutoSubmitSelect>
          </form>
        </div>
      </div>
    </>
  );
}
