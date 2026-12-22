"use client";

import { useState } from "react";
import { useAuth } from "@/context/AuthContext";
import { cn } from "@/lib/cn";
import { TopbarActions } from "@/components/dashboard/Topbar";
import { Breadcrumb, BreadcrumbItem, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from "@/components/ui/breadcrumb";
import { OnePostAssistant } from "./OnePostAssistant";
import { PlanAssistant } from "./PlanAssistant";

type Mode = "plan" | "one-post";

const MODES: { value: Mode; label: string }[] = [
  { value: "plan", label: "Plan a quarter" },
  { value: "one-post", label: "One post from scratch" },
];

/**
 * /assistant: the AI Assistant page. Plan a quarter (default) plans a quarter; One post from scratch drafts one post from a
 * chat conversation. Both live on the same page and in the same sidebar entry.
 */
export function AssistantPage() {
  const { user } = useAuth();
  const [today] = useState(() => new Date());
  const [mode, setMode] = useState<Mode>("plan");
  // One post draft creation in flight: switching modes would unmount it and hide the result, so the switch waits.
  const [creating, setCreating] = useState(false);
  const selectMode = (next: Mode) => {
    if (!creating) setMode(next);
  };

  return (
    <div className="theme-dashboard flex-1 overflow-y-auto bg-background">
      <div className="mx-auto flex max-w-[110rem] flex-col gap-4 p-4 pt-16 md:p-6 md:pt-6">
        <header className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between xl:gap-6">
          <div className="min-w-0">
            <Breadcrumb>
              <BreadcrumbList>
                <BreadcrumbItem>Content workspace</BreadcrumbItem>
                <BreadcrumbSeparator />
                <BreadcrumbItem>
                  <BreadcrumbPage>AI Assistant</BreadcrumbPage>
                </BreadcrumbItem>
              </BreadcrumbList>
            </Breadcrumb>
            <h1 className="mt-3 type-display-m-6 text-fg">AI Assistant</h1>
            <p className="mt-1 max-w-4xl type-body-r-m text-fg">{mode === "plan" ? "Plan the Quarter with AI" : "One post from scratch"}</p>
          </div>
          <TopbarActions fullName={user?.name ?? ""} avatarUrl={user?.avatarUrl} today={today} />
        </header>

        <div role="group" aria-label="Assistant mode" className="flex flex-wrap items-center gap-2">
          {MODES.map((m) => (
            <button
              key={m.value}
              type="button"
              aria-pressed={mode === m.value}
              disabled={creating}
              onClick={() => selectMode(m.value)}
              className={cn("chip", mode === m.value && "chip-active")}
            >
              {m.label}
            </button>
          ))}
        </div>

        {mode === "plan" ? <PlanAssistant /> : <OnePostAssistant onCreatingChange={setCreating} />}
      </div>
    </div>
  );
}
