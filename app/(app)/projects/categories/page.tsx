import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { requireSession } from "@/lib/auth/session";
import { getProjectCategories } from "@/lib/data/projects";
import { createClient } from "@/lib/supabase/server";
import { PageHeader, Section } from "@/components/ui/misc";
import { CategoryManager } from "@/components/projects/category-manager";

export const metadata: Metadata = { title: "Project categories" };

/**
 * Admin: the project categories (migration 39). Create, rename, activate / deactivate; there is no delete, so a
 * project keeps a category it already has when that category is deactivated (shown as inactive, not offered for
 * new assignments). Reached from the Projects page (Categories); the sidebar is unchanged.
 */
export default async function ProjectCategoriesPage() {
  const s = await requireSession();
  if (!s.isAdmin) redirect("/projects");
  const supabase = await createClient();
  const [categories, links] = await Promise.all([
    getProjectCategories(),
    supabase.from("project_category_links").select("category_id"),
  ]);
  const used: Record<string, number> = {};
  for (const l of links.data ?? []) used[l.category_id] = (used[l.category_id] ?? 0) + 1;
  return (
    <>
      <Link href="/projects?view=category" className="mb-2 inline-flex items-center gap-1 text-sm font-semibold text-steel hover:underline"><ChevronLeft size={16} aria-hidden />Projects</Link>
      <PageHeader title="Project categories" lead="Categories group projects across departments (Category View, filters, cards, export). A deactivated category stays on the projects that have it but is no longer offered." />
      <Section title="Categories">
        <CategoryManager categories={categories.map((c) => ({ ...c, projects: used[c.id] ?? 0 }))} />
      </Section>
    </>
  );
}
