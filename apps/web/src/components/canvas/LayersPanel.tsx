"use client";

import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ChevronDownIcon, ChevronRightIcon, ChevronUpIcon, CircleIcon, EyeIcon, EyeOffIcon, ImageIcon, LayersIcon, PencilIcon, PenToolIcon, SquareIcon, TypeIcon } from "lucide-react";
import type { CanvasNode, MoveTo, NodeType } from "posthive-canvas";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/cn";

const ICONS: Record<NodeType, typeof SquareIcon> = { rect: SquareIcon, ellipse: CircleIcon, text: TypeIcon, image: ImageIcon, group: LayersIcon, path: PenToolIcon };

interface LayersPanelProps {
  /** In paint order (first = bottom). The panel lists them top first, like every design tool. */
  nodes: readonly CanvasNode[];
  selectedId: string | null;
  onSelect(id: string): void;
  onToggleVisible(id: string): void;
  onMove(id: string, to: MoveTo): void;
  onRename(id: string, name: string): void;
  /** The longest layer name (LIMITS.nodeName.max). */
  nameMaxLength: number;
}

function RenameField({ name, maxLength, onDone }: { name: string; maxLength: number; onDone(next: string | null): void }) {
  const ref = useRef<HTMLInputElement>(null);
  const finished = useRef(false); // Enter and the blur it causes must not both commit
  useEffect(() => ref.current?.select(), []);
  const finish = (next: string | null) => {
    if (finished.current) return;
    finished.current = true;
    onDone(next);
  };
  return (
    <Input
      ref={ref}
      defaultValue={name}
      maxLength={maxLength}
      aria-label="Layer name"
      className="h-7 rounded-lg px-2 py-0"
      onBlur={(e) => finish(e.currentTarget.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") finish(e.currentTarget.value);
        else if (e.key === "Escape") finish(null);
      }}
    />
  );
}

/** One row of the tree: children sit indented under their group, siblings shown top-most first. */
interface Row {
  node: CanvasNode;
  depth: number;
  /** The node or one of its ancestors is hidden; the row shows dimmed. */
  dimmed: boolean;
  hasChildren: boolean;
  /** Position in the full display order (collapse does not change it), for the move buttons' end-of-list state. */
  pos: number;
  total: number;
}

/** Indent per depth level; --d is set on the row's li. */
const INDENT = { button: "pl-[calc(0.5rem+var(--d)*0.75rem)]", rename: "pl-[calc(0.25rem+var(--d)*0.75rem)]" };

export function LayersPanel({ nodes, selectedId, onSelect, onToggleVisible, onMove, onRename, nameMaxLength }: LayersPanelProps) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  // Collapsed ids survive doc updates (ids never change); drop ids of nodes that are gone.
  useEffect(() => {
    setCollapsed((prev) => {
      if (prev.size === 0) return prev;
      const ids = new Set(nodes.map((n) => n.id));
      const next = new Set([...prev].filter((id) => ids.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [nodes]);

  const rows = useMemo(() => {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const children = new Map<string, CanvasNode[]>();
    const roots: CanvasNode[] = [];
    for (const n of nodes) {
      // A dangling parentId (deleted or invalid) still renders the node at the root.
      const parent = n.parentId === null ? undefined : byId.get(n.parentId);
      if (parent?.type === "group") {
        const list = children.get(parent.id);
        list ? list.push(n) : children.set(parent.id, [n]);
      } else roots.push(n);
    }
    type Tree = Omit<Row, "pos" | "total">;
    const walk = (list: CanvasNode[], depth: number, hidden: boolean, skipCollapsed: boolean): Tree[] => {
      const out: Tree[] = [];
      for (let i = list.length - 1; i >= 0; i--) {
        const node = list[i];
        const dimmed = hidden || !node.visible;
        const kids = children.get(node.id) ?? [];
        out.push({ node, depth, dimmed, hasChildren: kids.length > 0 });
        if (!(skipCollapsed && collapsed.has(node.id))) out.push(...walk(kids, depth + 1, dimmed, skipCollapsed));
      }
      return out;
    };
    const full = walk(roots, 0, false, false);
    const pos = new Map(full.map((t, i) => [t.node.id, i]));
    const visible = collapsed.size === 0 ? full : walk(roots, 0, false, true);
    return visible.map((t) => ({ ...t, pos: pos.get(t.node.id)!, total: full.length }));
  }, [nodes, collapsed]);

  const toggle = (id: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });

  return (
    <div className="flex h-full min-h-0 flex-col">
      <h2 className="flex h-12 shrink-0 items-center border-b border-border px-4 type-body-sb-s text-fg">Layers</h2>
      {nodes.length === 0 ? (
        <Empty className="border-0">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <LayersIcon />
            </EmptyMedia>
            <EmptyTitle>No layers yet</EmptyTitle>
            <EmptyDescription>Shapes, text and images you add will be listed here.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <ul className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-2">
          {rows.map((row) => {
            const { node, depth, dimmed, hasChildren, pos, total } = row;
            const Icon = ICONS[node.type];
            const active = node.id === selectedId;
            const isCollapsed = collapsed.has(node.id);
            return (
              <li
                key={node.id}
                style={{ "--d": depth } as CSSProperties}
                className={cn("flex items-center gap-1 rounded-lg pr-1", active ? "bg-brand-100 text-brand-800" : "text-fg hover:bg-neutral-100")}
              >
                {hasChildren && (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-expanded={!isCollapsed}
                    aria-label={`${isCollapsed ? "Expand" : "Collapse"} ${node.name}`}
                    onClick={() => toggle(node.id)}
                  >
                    {isCollapsed ? <ChevronRightIcon /> : <ChevronDownIcon />}
                  </Button>
                )}
                {renaming === node.id ? (
                  <div className={cn("min-w-0 flex-1 p-1", depth > 0 && INDENT.rename)}>
                    <RenameField
                      name={node.name}
                      maxLength={nameMaxLength}
                      onDone={(next) => {
                        setRenaming(null);
                        if (next !== null && next.trim() && next !== node.name) onRename(node.id, next.trim());
                      }}
                    />
                  </div>
                ) : (
                  <button
                    type="button"
                    aria-pressed={active}
                    title="Double-click or press F2 to rename"
                    onClick={() => onSelect(node.id)}
                    onDoubleClick={() => setRenaming(node.id)}
                    onKeyDown={(e) => e.key === "F2" && setRenaming(node.id)}
                    className={cn(
                      "flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                      depth > 0 && INDENT.button,
                      dimmed && "opacity-50",
                    )}
                  >
                    <Icon className="size-4 shrink-0" />
                    <span className="truncate type-body-m-s">{node.name}</span>
                    {/* Marketing may change this layer once published. A hidden one cannot be published as editable (shown in red). */}
                    {node.permission !== "protected" && (
                      <>
                        <PencilIcon aria-hidden className={cn("size-3.5 shrink-0", node.visible ? "text-brand-800" : "text-red-600")} />
                        <span className="sr-only">{node.visible ? "Editable by Marketing" : "Editable by Marketing, but hidden"}</span>
                      </>
                    )}
                  </button>
                )}
                {active && renaming !== node.id && (
                  <>
                    <Button variant="ghost" size="icon-sm" aria-label="Bring forward" disabled={pos === 0} onClick={() => onMove(node.id, "up")}>
                      <ChevronUpIcon />
                    </Button>
                    <Button variant="ghost" size="icon-sm" aria-label="Send backward" disabled={pos === total - 1} onClick={() => onMove(node.id, "down")}>
                      <ChevronDownIcon />
                    </Button>
                  </>
                )}
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={node.visible ? `Hide ${node.name}` : `Show ${node.name}`}
                  aria-pressed={!node.visible}
                  onClick={() => onToggleVisible(node.id)}
                >
                  {node.visible ? <EyeIcon /> : <EyeOffIcon />}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
