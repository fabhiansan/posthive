"use client";

import { Fragment, useMemo, type ReactNode, type Ref } from "react";
import Link from "next/link";
import { TopbarActions } from "@/components/dashboard/Topbar";
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from "@/components/ui/breadcrumb";
import { useAuth } from "@/context/AuthContext";

type Props = {
  /** The path to here; the last one is the page, the ones before it may link back. */
  crumbs: { label: string; href?: string }[];
  title: string;
  /** Next to the title: the status of a template. */
  badge?: ReactNode;
  subtitle?: string;
  /** Makes the title focusable by code (a wizard moves focus to it when its step changes). */
  headingRef?: Ref<HTMLHeadingElement>;
};

/** The top of the Template Library pages: breadcrumb, title and line on the left, search, date and avatar on the right. */
export function TemplatesHeader({ crumbs, title, badge, subtitle, headingRef }: Props) {
  const { user } = useAuth();
  const now = useMemo(() => new Date(), []);
  return (
    <header className="flex flex-col gap-4 xl:grid xl:grid-cols-[minmax(0,1fr)_auto] xl:items-start xl:gap-x-6 xl:gap-y-0">
      <div className="min-w-0">
        <Breadcrumb>
          <BreadcrumbList>
            {crumbs.map((c, i) => (
              <Fragment key={c.label}>
                {i > 0 && <BreadcrumbSeparator />}
                <BreadcrumbItem>
                  {i === crumbs.length - 1 ? (
                    <BreadcrumbPage>{c.label}</BreadcrumbPage>
                  ) : c.href ? (
                    <BreadcrumbLink asChild>
                      <Link href={c.href}>{c.label}</Link>
                    </BreadcrumbLink>
                  ) : (
                    c.label
                  )}
                </BreadcrumbItem>
              </Fragment>
            ))}
          </BreadcrumbList>
        </Breadcrumb>
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1">
          <h1 ref={headingRef} tabIndex={headingRef ? -1 : undefined} className="type-display-m-6 text-fg outline-none">{title}</h1>
          {badge}
        </div>
      </div>
      {/* From xl the toolbar sits in column 2 of row 1 and the subtitle spans row 2, so it gets the full width. */}
      {subtitle && <p className="-mt-3 type-body-r-s text-fg xl:col-span-2 xl:row-start-2 xl:mt-1">{subtitle}</p>}
      <div className="xl:col-start-2 xl:row-start-1">
        <TopbarActions fullName={user?.name ?? ""} avatarUrl={user?.avatarUrl} today={now} />
      </div>
    </header>
  );
}
