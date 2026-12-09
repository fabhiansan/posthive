import Link from "next/link";
import { TemplateCover } from "@/components/templates/TemplateCover";
import { formatText } from "@/lib/template-library";
import type { DesignTemplate } from "@/lib/templates";

const RECENT = 4;

/** The templates changed last (`updatedAt`, else `createdAt`), newest first. There is no usage data, so this is "updated", never "used". */
export const recentlyUpdated = (templates: readonly DesignTemplate[]): DesignTemplate[] =>
  [...templates].sort((a, b) => (b.updatedAt ?? b.createdAt).localeCompare(a.updatedAt ?? a.createdAt)).slice(0, RECENT);

/** The full-width card under the entry: four templates, each a link to its own page; an honest empty line when there are none. Nothing is drawn until the list has loaded (`ready`). */
export function RecentTemplates({ templates, ready }: { templates: readonly DesignTemplate[]; ready: boolean }) {
  const items = recentlyUpdated(templates);
  if (!ready) return null;
  return (
    <section aria-labelledby="recent-templates" className="card w-full p-5">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="recent-templates" className="type-body-sb-m text-fg">Recently updated</h2>
        {items.length > 0 && <p className="type-body-r-xs text-muted">Open one to edit it</p>}
      </div>
      {items.length === 0 ? <p className="mt-3 type-body-r-s text-muted">No templates yet. The ones you create appear here.</p> : <ul className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {items.map((t) => (
          <li key={t.id}>
            <Link href={`/templates/${t.id}`} className="group flex flex-col gap-2 rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring/40">
              <TemplateCover template={t} className="aspect-4/5 w-full" />
              <span className="truncate type-body-sb-s text-fg group-hover:underline">{t.name || t.category}</span>
              <span className="w-fit rounded-full bg-brand-100 px-2.5 py-0.5 type-body-m-xs text-brand-800">{formatText(t) ?? "No format yet"}</span>
            </Link>
          </li>
        ))}
      </ul>}
    </section>
  );
}
