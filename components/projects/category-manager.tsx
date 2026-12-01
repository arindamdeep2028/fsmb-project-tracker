"use client";
import * as React from "react";
import { useRouter } from "next/navigation";
import { Check, Pencil, Plus, X } from "lucide-react";
import { createProjectCategory, updateProjectCategory } from "@/lib/actions/projects";
import { Button } from "@/components/ui/button";
import { FormMessage, Input } from "@/components/ui/form";
import { Table } from "@/components/ui/misc";
import { useToast } from "@/components/toast";
import { cn } from "@/lib/utils";

type Row = { id: string; name: string; active: boolean; sort_order: number; projects: number };

/** Admin list of project categories: add, rename in place, activate / deactivate (migration 39). */
export function CategoryManager({ categories }: { categories: Row[] }) {
  const router = useRouter();
  const toast = useToast();
  const [name, setName] = React.useState("");
  const [result, setResult] = React.useState<{ ok: boolean; message?: string } | null>(null);
  const [editing, setEditing] = React.useState<{ id: string; name: string } | null>(null);
  const [pending, start] = React.useTransition();

  const run = (fn: () => Promise<{ ok: boolean; message?: string }>, after?: () => void) => start(async () => {
    const r = await fn();
    setResult(r.ok ? null : r); toast(r);
    if (r.ok) { after?.(); router.refresh(); }
  });

  return (
    <div className="space-y-4">
      <form className="flex max-w-xl gap-2" onSubmit={(e) => { e.preventDefault(); run(() => createProjectCategory(name), () => setName("")); }}>
        <label htmlFor="new-category" className="sr-only">New category name</label>
        <Input id="new-category" data-testid="new-category" value={name} maxLength={80} placeholder="New category name" onChange={(e) => setName(e.target.value)} />
        <Button type="submit" pending={pending} disabled={!name.trim()} data-testid="add-category"><Plus size={16} aria-hidden />Add category</Button>
      </form>
      <FormMessage result={result} />
      <Table className="rounded-lg border border-line bg-panel">
        <thead><tr><th>Category</th><th className="w-28">Projects</th><th className="w-32">Status</th><th className="w-64 text-right">Actions</th></tr></thead>
        <tbody data-testid="category-rows">
          {categories.map((c) => (
            <tr key={c.id} data-testid={`category-row-${c.name}`}>
              <td>
                {editing?.id === c.id ? (
                  <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); run(() => updateProjectCategory(c.id, { name: editing.name }), () => setEditing(null)); }}>
                    <Input aria-label={`New name for ${c.name}`} value={editing.name} maxLength={80} autoFocus onChange={(e) => setEditing({ id: c.id, name: e.target.value })} />
                    <Button type="submit" size="sm" pending={pending} aria-label="Save name"><Check size={16} /></Button>
                    <Button type="button" size="sm" variant="secondary" aria-label="Cancel" onClick={() => setEditing(null)}><X size={16} /></Button>
                  </form>
                ) : <span className={cn("font-medium", !c.active && "text-ink-soft")}>{c.name}</span>}
              </td>
              <td>{c.projects}</td>
              <td>
                <span className={cn("inline-flex rounded-md px-2 py-0.5 text-[13px] font-medium", c.active ? "bg-life-running-wash text-life-running" : "bg-life-closed-wash text-life-closed")}>
                  {c.active ? "Active" : "Inactive"}
                </span>
              </td>
              <td className="text-right">
                <div className="inline-flex gap-2">
                  {editing?.id !== c.id ? <Button type="button" size="sm" variant="secondary" onClick={() => setEditing({ id: c.id, name: c.name })} data-testid={`rename-${c.name}`}><Pencil size={14} aria-hidden />Rename</Button> : null}
                  <Button type="button" size="sm" variant="secondary" pending={pending} data-testid={`toggle-${c.name}`}
                    onClick={() => run(() => updateProjectCategory(c.id, { active: !c.active }))}>{c.active ? "Deactivate" : "Activate"}</Button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
    </div>
  );
}
