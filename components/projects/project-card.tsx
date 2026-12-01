import Link from "next/link";
import { CalendarDays, Layers, LayoutGrid, UserRound } from "lucide-react";
import { fmtDate } from "@/lib/time";
import { cn, pct } from "@/lib/utils";
import type { ProjectDepartment } from "@/lib/project-status";
import { Badge } from "@/components/ui/misc";
import { ProjectStatusBadge } from "./project-status";
import { ProjectCardMenu } from "./project-browser";
import type { ProjectRow } from "./project-list";

/** A project as the Projects page shows it: the menu row plus its departments and categories (migration 39). */
export type CardProject = ProjectRow & {
  departments: ProjectDepartment[];
  categories: { id: string; name: string; active: boolean }[];
  managingDepartment: string | null;
  startDate: string | null;
};

/** Folder colours: one per project department; categories cycle through the same soft palette. */
export const TONES = [
  { tab: "bg-[#7fd1a4]", wash: "from-[#e6f6ec]", ring: "border-[#bfe5cd]", bar: "bg-[#2e7d55]" },   // green
  { tab: "bg-[#8fb7f2]", wash: "from-[#e8f0fc]", ring: "border-[#c9dcf6]", bar: "bg-[#2f6fb3]" },   // blue
  { tab: "bg-[#c3a6f0]", wash: "from-[#f1eafc]", ring: "border-[#dccdf5]", bar: "bg-[#6f4bb8]" },   // purple
  { tab: "bg-[#f4cf7a]", wash: "from-[#fdf5e1]", ring: "border-[#f1e0b3]", bar: "bg-[#a86b0c]" },   // amber
  { tab: "bg-[#f2a3ab]", wash: "from-[#fdeaec]", ring: "border-[#f5ccd1]", bar: "bg-[#b4424f]" },   // rose
  { tab: "bg-[#8fd5d9]", wash: "from-[#e5f6f7]", ring: "border-[#c3e8ea]", bar: "bg-[#23797e]" },   // teal
] as const;
export const DEPT_TONE: Record<ProjectDepartment, number> = { Software: 0, Embedded: 1, Mechanical: 2, Optical: 3 };
export type Tone = (typeof TONES)[number];

function Progress({ value, label, slim }: { value: number | null; label: string; slim?: boolean }) {
  const v = Math.max(0, Math.min(100, Number(value ?? 0)));
  return (
    <div className="flex items-center gap-2.5">
      <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value ?? undefined}
        className={cn("relative flex-1 overflow-hidden rounded-full bg-line-soft", slim ? "h-1.5" : "h-2")}>
        <span className="absolute inset-y-0 left-0 rounded-full bg-steel" style={{ width: `${v}%` }} />
      </div>
      <span className={cn("shrink-0 font-semibold tabular-nums", slim ? "text-xs" : "text-sm")}>{pct(value)}</span>
    </div>
  );
}

function Meta({ icon: Icon, label, children }: { icon: typeof Layers; label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 items-start gap-2.5 text-sm">
      <Icon size={16} aria-label={label} className="mt-0.5 shrink-0 text-ink-soft" />
      <span className="min-w-0 break-words text-ink">{children}</span>
    </div>
  );
}

const catText = (p: CardProject) => p.categories.length
  ? p.categories.map((c) => c.name + (c.active ? "" : " (inactive)")).join(", ")
  : <span className="text-ink-faint">No category</span>;

/** The full project card (All Departments grid, department folders, focused lists). */
export function ProjectCard({ p, tone, className }: { p: CardProject; tone?: Tone; className?: string }) {
  const t = tone ?? TONES[DEPT_TONE[p.departments[0] ?? "Software"]];
  return (
    <article data-testid={`project-card-${p.code}`} data-project={p.code} className={cn("relative pt-3", className)}>
      <span aria-hidden className={cn("absolute left-4 top-0 h-4 w-24 rounded-t-xl", t.tab)} />
      <div className={cn("flex h-full flex-col rounded-2xl border bg-gradient-to-b to-white to-60% p-4 shadow-[0_2px_10px_rgba(38,51,43,0.06)] transition-shadow hover:shadow-[0_6px_20px_rgba(38,51,43,0.10)]", t.wash, t.ring)}>
        <div className="flex items-start justify-between gap-2">
          <h3 className="min-w-0 text-[17px] font-semibold leading-snug">
            <Link href={`/projects/${p.id}`} className="hover:text-steel hover:underline"><span className="mr-1.5">{p.code}</span>{p.name}</Link>
          </h3>
          <div className="-mr-1 -mt-1 shrink-0"><ProjectCardMenu project={p} /></div>
        </div>
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          <ProjectStatusBadge status={p.status} className="px-2 py-0.5 text-[13px]" />
          {p.atRisk ? <Badge signal="red">At risk</Badge> : null}
        </div>
        <div className="mt-3.5"><Progress value={p.completion} label={`${p.code} completion`} /></div>
        <div className="mt-3.5 space-y-2 border-t border-line-soft pt-3.5">
          <Meta icon={Layers} label="Departments"><span data-testid="card-departments">{p.departments.join(", ") || "—"}</span></Meta>
          <Meta icon={LayoutGrid} label="Categories"><span data-testid="card-categories">{catText(p)}</span></Meta>
          <Meta icon={UserRound} label="Lead PM">{p.pm ?? <span className="text-ink-faint">No PM yet</span>}</Meta>
          <Meta icon={CalendarDays} label="Target end">{p.targetEnd ? fmtDate(p.targetEnd) : "—"}</Meta>
        </div>
      </div>
    </article>
  );
}

/** The compact card of the Category board columns. */
export function ProjectMiniCard({ p }: { p: CardProject }) {
  return (
    <article data-testid={`mini-card-${p.code}`} data-project={p.code} className="rounded-xl border border-line bg-panel p-3 shadow-[0_1px_4px_rgba(38,51,43,0.06)]">
      <div className="flex items-start justify-between gap-1">
        <h4 className="min-w-0 text-[14px] font-semibold leading-snug">
          <Link href={`/projects/${p.id}`} className="hover:text-steel hover:underline"><span className="mr-1">{p.code}</span>{p.name}</Link>
        </h4>
        <div className="-mr-1.5 -mt-1 shrink-0"><ProjectCardMenu project={p} /></div>
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-1">
        <ProjectStatusBadge status={p.status} className="px-1.5 py-0 text-xs" />
        {p.atRisk ? <Badge signal="red" className="text-xs">At risk</Badge> : null}
      </div>
      <div className="mt-2"><Progress value={p.completion} label={`${p.code} completion`} slim /></div>
      <p className="mt-1.5 truncate text-xs text-ink-soft" title={p.departments.join(", ")}>{p.departments.join(" · ") || "—"}</p>
    </article>
  );
}
