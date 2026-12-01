import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { requireSession } from "@/lib/auth/session";
import { canCreateProject } from "@/lib/auth/capabilities";
import { getDepartments, getPmCandidates, getProjectCategories } from "@/lib/data/projects";
import { parseCategory } from "@/lib/project-status";
import { PageHeader, Section } from "@/components/ui/misc";
import { ProjectForm } from "@/components/projects/project-form";

export const metadata: Metadata = { title: "New project" };

/**
 * New project with one or more departments and any number of categories (migration 39). Opened from the Projects
 * page, the department (?pd=embedded) or category (?cat=<id>) being viewed is ticked to start with; ?category= is
 * the pre-redesign spelling of ?pd=.
 */
export default async function NewProjectPage({ searchParams }: { searchParams: Promise<{ pd?: string; cat?: string; category?: string }> }) {
  const s = await requireSession();
  if (!canCreateProject(s)) redirect("/projects");
  const sp = await searchParams;
  const dept = parseCategory(sp.pd ?? sp.category) ?? "Software";
  const [departments, pms, categories] = await Promise.all([getDepartments(), getPmCandidates(), getProjectCategories()]);
  const mine = departments.filter((d) => d.active && (s.isAdmin || s.headedDepartmentIds.includes(d.id)));
  const cat = categories.find((c) => c.id === sp.cat && c.active);
  return (
    <>
      <PageHeader title="New project" lead="Choose its departments and categories. The lead PM becomes a project member automatically. New projects start as Running." />
      <Section title="Project details">
        <ProjectForm departments={mine} pms={pms} canEditStructure categories={categories}
          initialDepartments={[dept]} initialCategories={cat ? [cat.id] : []} />
      </Section>
    </>
  );
}
