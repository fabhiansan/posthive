"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeftIcon, MessageSquareIcon, PanelLeftIcon, PanelRightIcon, SlidersHorizontalIcon, SparklesIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/cn";
import { AiChatPanel } from "./AiChatPanel";
import { AiGeneratePanel, useAiGenerateSession, type AiEditorBridge } from "./AiGeneratePanel";

interface CanvasShellProps {
  title: string;
  /**
   * Makes the name editable (a saved design). It gets the text as typed, on Enter or when the field loses focus;
   * the editor cleans it and may refuse it (a blank name), and the field then shows the title again.
   */
  onRename?(name: string): void;
  nameMaxLength?: number;
  /** The save state, next to the name. */
  status?: React.ReactNode;
  /** A notice under the top bar (a conflict, a deleted design). */
  banner?: React.ReactNode;
  /** Asked before the back link leaves: resolve true to go, false to stay. */
  onBeforeLeave?(): Promise<boolean>;
  /** Where the header's back link goes: the page that opened the editor (an internal path). */
  backHref?: string;
  /** What the back link is called, for a screen reader. */
  backLabel?: string;
  /** Tools, undo/redo and zoom: the centre of the top bar. */
  toolbar: React.ReactNode;
  /** Right end of the top bar (export). */
  actions: React.ReactNode;
  layers: React.ReactNode;
  properties: React.ReactNode;
  /** What the Assistant tab shows instead of the placeholder (Marketing's Generate Design). */
  assistant?: React.ReactNode;
  /** The Comments tab beside Assistant (the Admin's feedback on a post); no tab when left out. */
  comments?: React.ReactNode;
  /** What the AI Generate tab reads from and writes to the open design. Without it the tab can generate but not place text. */
  aiGenerate?: AiEditorBridge;
  /** Controlled right-panel tab (optional: the shell owns the state when omitted). */
  panel?: string;
  onPanelChange?(value: string): void;
  /** Increment to open the narrow-screen right sheet (ignored on desktop and where matchMedia is unavailable). */
  openRightPanelSignal?: number;
  /** Called with that signal once the narrow-screen sheet it opened (or found open) has its content mounted. Never on desktop. */
  onRightSheetReady?(signal: number): void;
  /** Changes whenever the Properties tab should come forward (a double-click on text). */
  propertiesSignal?: number;
  /** A bar under the editor row (save status and the main actions). */
  footer?: React.ReactNode;
  /** The editor surface. It fills the space between the panels. */
  children: React.ReactNode;
}

function NameField({ value, maxLength, onCommit, fill = false }: { value: string; maxLength?: number; onCommit(name: string): void; fill?: boolean }) {
  // The text typed is kept apart from the title until it is committed, so a refused name can simply fall back.
  const [draft, setDraft] = useState<string | null>(null);
  const cancelled = useRef(false);
  return (
    <Input
      aria-label="Design name"
      value={draft ?? value}
      maxLength={maxLength}
      className={cn("h-8 rounded-lg px-2 py-0 type-body-sb-s", fill ? "w-full" : "w-40 lg:w-56")}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        if (draft !== null && !cancelled.current) onCommit(draft);
        cancelled.current = false;
        setDraft(null);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          cancelled.current = true;
          e.currentTarget.blur();
        }
      }}
    />
  );
}

/** Scroll the hidden-scrollbar tab row just enough to show `tabEl`, with 8px of padding. */
function revealTab(row: HTMLElement, tabEl: HTMLElement) {
  const rowBox = row.getBoundingClientRect();
  const box = tabEl.getBoundingClientRect();
  const pad = 8;
  if (box.left < rowBox.left + pad) row.scrollLeft += box.left - rowBox.left - pad;
  else if (box.right > rowBox.right - pad) row.scrollLeft += box.right - rowBox.right + pad;
}

function RightPanelContent({ tab, onTabChange, comments, properties, aiPanel, assistant }: { tab: string; onTabChange(value: string): void; comments?: React.ReactNode; properties: React.ReactNode; aiPanel: React.ReactNode; assistant?: React.ReactNode }) {
  const rowRef = useRef<HTMLDivElement>(null);
  // Focus already reveals its tab; remember it so the active-tab effect below does not scroll twice for automatic activation.
  const focusRevealed = useRef<HTMLElement | null>(null);
  const shown = tab === "comments" && !comments ? "properties" : tab;
  // Programmatic selection (a pin opening Comments) must reveal the active tab too, not only keyboard focus.
  useEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    const active = row.querySelector<HTMLElement>('[role="tab"][data-state="active"]');
    const alreadyRevealedByFocus = active !== null && focusRevealed.current === active;
    focusRevealed.current = null;
    if (active && !alreadyRevealedByFocus) revealTab(row, active);
  }, [shown, Boolean(comments)]);
  return (
    <Tabs value={shown} onValueChange={onTabChange} className="h-full min-h-0 w-full min-w-0 gap-0 overflow-hidden">
      {/* Only the tab row scrolls sideways when the three tabs do not fit; the panel itself never does. */}
      {/* The scrollbar is hidden, so a focused or active tab scrolls this row just enough to show itself. */}
      <div
        ref={rowRef}
        data-testid="right-panel-tabs"
        className="w-full min-w-0 shrink-0 overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        onFocus={(e) => {
          const tabEl = (e.target as HTMLElement).closest<HTMLElement>("[role=tab]");
          if (!tabEl) return;
          revealTab(e.currentTarget, tabEl);
          focusRevealed.current = tabEl;
        }}
      >
        <TabsList variant="line" className="w-max min-w-full px-2">
          <TabsTrigger value="properties" className="shrink-0">
            <SlidersHorizontalIcon /> Properties
          </TabsTrigger>
          <TabsTrigger value="assistant" className="shrink-0">
            <SparklesIcon /> Assistant
          </TabsTrigger>
          <TabsTrigger value="ai" className="shrink-0">
            <SparklesIcon /> AI Generate
          </TabsTrigger>
          {comments && (
            <TabsTrigger value="comments" className="shrink-0">
              <MessageSquareIcon /> Comments
            </TabsTrigger>
          )}
        </TabsList>
      </div>
      {/* Both tabs stay mounted, so switching tabs keeps a half-typed message. The narrow-screen sheet
          unmounts when it closes and loses it, which is fine while the placeholder cannot send. */}
      <TabsContent value="properties" forceMount className="flex min-h-0 flex-col overflow-y-auto data-[state=inactive]:hidden">
        {properties}
      </TabsContent>
      <TabsContent value="assistant" forceMount className="flex min-h-0 flex-col data-[state=inactive]:hidden">
        {assistant ?? <AiChatPanel />}
      </TabsContent>
      {/* Mounted too, and its state lives in the shell, so a half-written prompt and the suggestions survive tab and sheet changes. */}
      <TabsContent value="ai" forceMount className="flex min-h-0 flex-col data-[state=inactive]:hidden">
        {aiPanel}
      </TabsContent>
      {comments && (
        <TabsContent value="comments" className="flex min-h-0 min-w-0 flex-col overflow-y-auto overflow-x-hidden">
          {comments}
        </TabsContent>
      )}
    </Tabs>
  );
}

/** Rendered inside the sheet's content, so its effect runs only once that content is mounted. */
function SheetReady({ signal, onReady }: { signal: number; onReady(signal: number): void }) {
  useEffect(() => {
    if (signal > 0) onReady(signal);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new pending signal reports
  }, [signal]);
  return null;
}

/**
 * The standalone Canvas layout: no dashboard sidebar. Layers and the right panel sit beside the
 * editor on large screens and open as sheets below that.
 */
export function CanvasShell({ title, onRename, nameMaxLength, status, banner, onBeforeLeave, backHref = "/canvas", backLabel = "Back to canvas", toolbar, actions, layers, properties, comments, assistant, aiGenerate, panel, onPanelChange, openRightPanelSignal = 0, onRightSheetReady, propertiesSignal = 0, footer, children }: CanvasShellProps) {
  const router = useRouter();
  const aiSession = useAiGenerateSession();
  const [innerTab, setInnerTab] = useState("properties");
  const [rightOpen, setRightOpen] = useState(false);
  const [pendingSheetSignal, setPendingSheetSignal] = useState(0);
  const tab = panel ?? innerTab;
  const setTab = (next: string) => {
    if (panel === undefined) setInnerTab(next);
    onPanelChange?.(next);
  };
  useEffect(() => {
    if (propertiesSignal <= 0) return;
    if (panel === undefined) setInnerTab("properties");
    onPanelChange?.("properties");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new signal brings Properties forward
  }, [propertiesSignal]);
  useEffect(() => {
    if (openRightPanelSignal <= 0) return;
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    if (window.matchMedia("(max-width: 1023px)").matches) {
      setRightOpen(true);
      setPendingSheetSignal(openRightPanelSignal);
    }
  }, [openRightPanelSignal]);

  // The right panel is rendered twice (beside the editor, and inside the narrow-screen sheet), both from one tab state.
  const rightPanel = <RightPanelContent tab={tab} onTabChange={setTab} comments={comments} assistant={assistant} properties={properties} aiPanel={<AiGeneratePanel session={aiSession} bridge={aiGenerate} />} />;
  const rightPanelTitle = comments ? "Properties, assistant, AI Generate and comments" : "Properties, assistant and AI Generate";

  return (
    <div className="theme-dashboard flex h-dvh flex-col bg-background">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-border bg-surface px-3">
        <Link
          href={backHref}
          aria-label={backLabel}
          onClick={async (e) => {
            // Leaving saves first. A click that opens a new tab or window is left alone.
            if (!onBeforeLeave || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
            e.preventDefault();
            if (await onBeforeLeave()) router.push(backHref);
          }}
          className="flex shrink-0 items-center gap-2 rounded-lg p-1 text-fg outline-none hover:bg-neutral-100 focus-visible:ring-2 focus-visible:ring-ring/40"
        >
          <ArrowLeftIcon className="size-4 text-muted" />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/icon.svg" alt="" className="size-7 rounded-lg" />
        </Link>
        <div className="hidden min-w-0 shrink-0 items-center sm:flex">
          {onRename ? <NameField value={title} maxLength={nameMaxLength} onCommit={onRename} /> : <p className="max-w-48 truncate type-body-sb-s text-fg">{title}</p>}
        </div>
        {/* Outside the wrapper above on purpose: a failing save must be visible on a narrow screen too (as an icon there). */}
        {status && <div className="flex shrink-0 items-center">{status}</div>}

        <div role="toolbar" aria-label="Tools" className="flex min-w-0 flex-1 items-center justify-center gap-1 overflow-x-auto">
          {toolbar}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Sheet>
            <SheetTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label="Layers" className="lg:hidden">
                <PanelLeftIcon />
              </Button>
            </SheetTrigger>
            <SheetContent side="left" className="w-72 gap-0 p-0">
              <SheetTitle className="sr-only">Layers</SheetTitle>
              {layers}
            </SheetContent>
          </Sheet>
          <Sheet
            open={rightOpen}
            onOpenChange={(open) => {
              setRightOpen(open);
              if (!open) setPendingSheetSignal(0);
            }}
          >
            <SheetTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label={rightPanelTitle} title={rightPanelTitle} className="lg:hidden">
                <PanelRightIcon />
              </Button>
            </SheetTrigger>
            <SheetContent side="right" className="gap-0 p-0">
              <SheetTitle className="sr-only">{rightPanelTitle}</SheetTitle>
              <SheetReady
                signal={pendingSheetSignal}
                onReady={(signal) => {
                  setPendingSheetSignal(0);
                  onRightSheetReady?.(signal);
                }}
              />
              {rightPanel}
            </SheetContent>
          </Sheet>
          {actions}
        </div>
      </header>
      {/* Below sm the top bar has no room for the name, so it sits here, still renamable, with the note that the editor is built for
          a larger screen (it stays usable). */}
      <div data-testid="small-screen-bar" className="flex shrink-0 flex-col gap-1.5 border-b border-border bg-surface px-3 py-2 sm:hidden">
        {onRename ? <NameField value={title} maxLength={nameMaxLength} onCommit={onRename} fill /> : <p className="truncate type-body-sb-s text-fg">{title}</p>}
        <p className="type-body-r-xs text-muted">Canvas works best on a larger screen. You can still edit here.</p>
      </div>
      {banner && <div className="shrink-0 border-b border-border bg-surface px-3 py-2 empty:hidden">{banner}</div>}

      <div className="flex min-h-0 flex-1">
        <aside className="hidden w-60 shrink-0 border-r border-border rounded-b-lg bg-surface lg:block">{layers}</aside>
        <main className="relative min-w-0 flex-1 bg-background">{children}</main>
        <aside className="hidden w-80 min-w-0 shrink-0 overflow-hidden border-l border-border rounded-b-lg bg-surface lg:block">{rightPanel}</aside>
      </div>
      {footer && <footer className="shrink-0 px-3 pb-3 md:px-4 md:pb-4">{footer}</footer>}
    </div>
  );
}
