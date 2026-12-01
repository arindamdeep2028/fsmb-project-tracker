"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { createProject, setProjectClassification, updateProject } from "@/lib/actions/projects";
import { PROJECT_DEPARTMENTS, nextStatuses, projectStatusLabel, sortDepartments, type ProjectCategory, type ProjectDepartment } from "@/lib/project-status";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Field, FormMessage, Input, Select, Textarea } from "@/components/ui/form";
import { useToast } from "@/components/toast";

const schema = z.object({
  code: z.string().trim().min(1, "Add a project code").max(20),
  name: z.string().trim().min(1, "Add a project name").max(200),
  description: z.string().max(5000),
  department_id: z.string().min(1, "Choose a department"),
  pm_id: z.string(),
  status: z.enum(["Active", "On hold", "Completed", "Cancelled"]),
  start_date: z.string(),
  target_end: z.string(),
  notes: z.string().max(5000),
});
type V = z.infer<typeof schema>;
type Project = Partial<{ id: string; code: string; name: string; description: string | null; department_id: string; pm_id: string | null; status: V["status"]; category: ProjectCategory; start_date: string | null; target_end: string | null; notes: string | null }>;

/**
 * New project (Department Head, Admin) and project details. Structural fields (code, managing department, lead PM,
 * project departments and categories) are editable by Department Head / Admin only. Migration 39: a project has one
 * or more departments (Software, Embedded, Mechanical, Optical) and any number of categories (public.project_categories);
 * both are saved through public.set_project_classification. The managing department (public.departments) still
 * decides which Department Head manages the project. New projects start as Running; on an existing project the
 * status list offers only the allowed moves.
 */
export function ProjectForm({ project, departments, pms, canEditStructure, categories, initialDepartments, initialCategories }: {
  project?: Project; departments: { id: string; name: string }[]; pms: { id: string; full_name: string }[]; canEditStructure: boolean;
  /** every category (inactive ones are offered only when the project already has them) */
  categories: { id: string; name: string; active: boolean }[];
  initialDepartments: ProjectDepartment[]; initialCategories: string[];
}) {
  const router = useRouter();
  const toast = useToast();
  const [result, setResult] = useState<{ ok: boolean; message?: string } | null>(null);
  const [depts, setDepts] = useState<ProjectDepartment[]>(sortDepartments(initialDepartments));
  const [cats, setCats] = useState<string[]>(initialCategories);
  const [saved, setSaved] = useState({ depts: sortDepartments(initialDepartments), cats: initialCategories });
  const [clsError, setClsError] = useState<string | null>(null);
  const clsChanged = JSON.stringify(sortDepartments(depts)) !== JSON.stringify(saved.depts)
    || JSON.stringify([...cats].sort()) !== JSON.stringify([...saved.cats].sort());
  const shownCats = categories.filter((c) => c.active || saved.cats.includes(c.id));
  const toggle = <T,>(xs: T[], x: T) => (xs.includes(x) ? xs.filter((y) => y !== x) : [...xs, x]);
  const f = useForm<V>({
    resolver: zodResolver(schema),
    defaultValues: {
      code: project?.code ?? "", name: project?.name ?? "", description: project?.description ?? "",
      department_id: project?.department_id ?? departments[0]?.id ?? "", pm_id: project?.pm_id ?? "",
      status: project?.status ?? "Active", start_date: project?.start_date ?? "", target_end: project?.target_end ?? "", notes: project?.notes ?? "",
    },
  });
  const e = f.formState.errors;
  async function onSubmit(v: V) {
    if (canEditStructure && !depts.length) { setClsError("Choose at least one department"); return; }
    setClsError(null);
    const payload = { ...v, pm_id: v.pm_id || null };
    const cls = { departments: sortDepartments(depts), categories: cats };
    if (project?.id) {
      const d = f.formState.dirtyFields;
      const patch = Object.fromEntries(Object.entries(payload).filter(([k]) => d[k as keyof V]));
      let r: { ok: boolean; message?: string } = { ok: true, message: "Project saved" };
      if (Object.keys(patch).length) r = await updateProject(project.id, patch);
      if (r.ok && canEditStructure && clsChanged) {
        const c = await setProjectClassification(project.id, cls);
        r = c.ok ? { ok: true, message: Object.keys(patch).length ? "Project saved" : c.message } : c;
        if (c.ok) setSaved({ depts: cls.departments, cats: [...cats] });
      }
      setResult(r); toast(r);
      if (r.ok) { f.reset(v); router.refresh(); }
    } else {
      const r = await createProject(payload, cls);
      setResult(r);
      if (r.ok && r.data) { toast(r); router.push(`/projects/${r.data.id}`); }
    }
  }
  return (
    <form onSubmit={f.handleSubmit(onSubmit)} className="max-w-2xl space-y-4">
      <div className="grid gap-4 sm:grid-cols-[10rem_minmax(0,1fr)]">
        <Field label="Code" htmlFor="p-code" error={e.code?.message} hint="For example P07"><Input id="p-code" {...f.register("code")} disabled={!canEditStructure} /></Field>
        <Field label="Name" htmlFor="p-name" error={e.name?.message}><Input id="p-name" {...f.register("name")} /></Field>
      </div>
      <Field label="Description" htmlFor="p-desc"><Textarea id="p-desc" rows={3} {...f.register("description")} /></Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Managing department" htmlFor="p-dept" error={e.department_id?.message} hint="Decides which Department Head manages the project (access).">
          <Select id="p-dept" {...f.register("department_id")} disabled={!canEditStructure}>{departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select>
        </Field>
        <Field label="Lead PM" htmlFor="p-pm" hint="Added to the project as PM automatically.">
          <Select id="p-pm" {...f.register("pm_id")} disabled={!canEditStructure}><option value="">None yet</option>{pms.map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}</Select>
        </Field>
        {project?.id && project.status ? (
          <Field label="Status" htmlFor="p-status" hint="Changes are kept in the project's status history.">
            <Select id="p-status" {...f.register("status")}>
              {[project.status, ...nextStatuses(project.status)].map((s) => <option key={s} value={s}>{projectStatusLabel(s)}</option>)}
            </Select>
          </Field>
        ) : null}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Start" htmlFor="p-start"><Input id="p-start" type="date" {...f.register("start_date")} /></Field>
          <Field label="Target end" htmlFor="p-end"><Input id="p-end" type="date" {...f.register("target_end")} /></Field>
        </div>
      </div>
      <fieldset className="space-y-2" data-testid="project-departments">
        <legend className="text-sm font-medium">Departments <span className="font-normal text-ink-soft">(one or more)</span></legend>
        <div className="flex flex-wrap gap-2">
          {PROJECT_DEPARTMENTS.map((d) => <Chip key={d} label={d} on={depts.includes(d)} disabled={!canEditStructure} onClick={() => setDepts((x) => toggle(x, d))} />)}
        </div>
        {clsError ? <p role="alert" className="text-sm text-signal-red">{clsError}</p> : null}
      </fieldset>
      <fieldset className="space-y-2" data-testid="project-categories">
        <legend className="text-sm font-medium">Categories <span className="font-normal text-ink-soft">(any number)</span></legend>
        <div className="flex flex-wrap gap-2">
          {shownCats.map((c) => <Chip key={c.id} label={c.name + (c.active ? "" : " (inactive)")} on={cats.includes(c.id)} disabled={!canEditStructure || (!c.active && !cats.includes(c.id))} onClick={() => setCats((x) => toggle(x, c.id))} />)}
          {!shownCats.length ? <span className="text-sm text-ink-soft">No categories yet. An Admin adds them under Projects, Categories.</span> : null}
        </div>
      </fieldset>
      <Field label="Notes" htmlFor="p-notes"><Textarea id="p-notes" rows={3} {...f.register("notes")} /></Field>
      <FormMessage result={result && !result.ok ? result : null} />
      <Button type="submit" pending={f.formState.isSubmitting}>{project?.id ? "Save project" : "Create project"}</Button>
    </form>
  );
}

/** A checkbox shown as a toggle chip (departments and categories). */
function Chip({ label, on, disabled, onClick }: { label: string; on: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <label className={cn("inline-flex cursor-pointer select-none items-center gap-2 rounded-full border px-3.5 py-1.5 text-sm font-medium transition-colors",
      on ? "border-steel bg-steel text-white" : "border-line bg-panel text-ink hover:border-steel", disabled && "cursor-not-allowed opacity-60")}>
      <input type="checkbox" className="sr-only" checked={on} disabled={disabled} onChange={onClick} aria-label={label} />
      {on ? <span aria-hidden>✓</span> : null}{label}
    </label>
  );
}
