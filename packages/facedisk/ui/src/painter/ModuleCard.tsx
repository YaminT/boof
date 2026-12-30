import { memo, useRef, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import { Handle, Position, ViewportPortal, type NodeProps } from "@xyflow/react";
import { segmentsPath, type Branch, type Segment } from "./module-layout.js";
import type { TreeNode } from "./usePainterTree.js";

export type Related = { direction: "uses" | "usedBy" | "both"; soft: boolean };

export type TreeActions = {
  /** Chevron: expand or collapse only. */
  toggle(id: string): void;
  /** Node body, Enter or Space: select and open Details. */
  select(id: string, event: MouseEvent | KeyboardEvent): void;
  dragStart(id: string, event: PointerEvent): void;
  dragMove(event: PointerEvent): void;
  dragEnd(event: PointerEvent): void;
  openDraft(): void;
};

export type TreeNodeData = {
  node: TreeNode;
  /** Task status for the dot: a state key and its accessible text. */
  statusState: string;
  statusLabel: string;
  selected: boolean;
  tabbable: boolean;
  related?: Related;
  /** A pending draft change on this node: dashed outer ring; the name is struck for a delete. */
  mark?: { text: string; struck: boolean };
  dropState?: "valid" | "invalid";
  draggable: boolean;
  message?: TreeMessage;
  actions: TreeActions;
  [key: string]: unknown;
};

type TreeMessage = {
  text: string;
  focus(): void;
  contents(): void;
  dismiss(): void;
  retry?: () => void;
};

const hidden = { opacity: 0, pointerEvents: "none" as const, width: 1, height: 1 };

const DOT: Record<string, string> = {
  draft: "border-[1.5px] border-ink-muted bg-transparent",
  queued: "border-[1.5px] border-[color:var(--running,#1b66c9)] bg-transparent",
  running: "border-[1.5px] border-[color:var(--running,#1b66c9)] bg-[color:var(--running,#1b66c9)]",
  needs_input: "border-[1.5px] border-[color:var(--warn,#b7791f)] bg-transparent",
  failed: "border-[1.5px] border-[color:var(--failed,#c0392b)] bg-transparent",
  done: "border-[1.5px] border-[color:var(--done,#2e7d52)] bg-transparent",
};

/** Task status as a 6 px dot or ring; shape supplements colour, text appears only in Details. */
export function StatusDot({ state }: { state: string }) {
  const style = DOT[state];
  if (!style) return null;
  return (
    <span
      aria-hidden="true"
      data-testid="painter-node-status"
      data-state={state}
      className={`painter-status-dot inline-block shrink-0 rounded-full ${style} ${
        state === "running" ? "motion-safe:animate-pulse" : ""
      }`}
      style={{ width: 6, height: 6, boxSizing: "border-box" }}
    />
  );
}

const baseName = (path: string) => path.split("/").filter(Boolean).at(-1) ?? path;

function Chevron({ expanded }: { expanded: boolean }) {
  return (
    <svg
      aria-hidden="true"
      width="12"
      height="12"
      viewBox="0 0 12 12"
      style={{ transform: expanded ? "rotate(90deg)" : undefined }}
      className="motion-safe:transition-transform"
    >
      <path d="M4 2 L8 6 L4 10" fill="none" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  );
}

const relatedShadow = (related: Related | undefined) => {
  if (!related) return undefined;
  const blue = related.soft ? "rgba(59,130,246,0.45)" : "rgb(59,130,246)";
  const amber = related.soft ? "rgba(217,119,6,0.45)" : "rgb(217,119,6)";
  if (related.direction === "uses") return `inset 0 0 0 2px ${blue}`;
  if (related.direction === "usedBy") return `inset 0 0 0 2px ${amber}`;
  return `inset 3px 0 0 0 ${blue}, inset -3px 0 0 0 ${amber}, inset 0 2px 0 0 ${blue}, inset 0 -2px 0 0 ${amber}`;
};

const relatedWords = (related: Related | undefined) =>
  related
    ? related.direction === "uses"
      ? related.soft
        ? ", contains something the selection uses"
        : ", used by the selection"
      : related.direction === "usedBy"
        ? related.soft
          ? ", contains something that uses the selection"
          : ", uses the selection"
        : ", related to the selection in both directions"
    : "";

/**
 * One tree node: 224 x 48, a chevron (structure) and a body (selection) that are separate
 * controls. Nothing else is shown until the owner activates it.
 */
export const TreeCard = memo(function TreeCard({
  data,
  positionAbsoluteX,
  positionAbsoluteY,
}: NodeProps) {
  const {
    node,
    statusState,
    statusLabel,
    selected,
    tabbable,
    related,
    mark,
    dropState,
    draggable,
    message,
    actions,
  } = data as TreeNodeData;
  const press = useRef<{ x: number; y: number; dragging: boolean } | null>(null);
  const suppressClick = useRef(false);
  const ghost = node.kind === "ghost";
  const file = node.kind === "file";
  const name = file && node.path ? baseName(node.path) : node.label;
  const count =
    node.kind === "module" || node.kind === "group"
      ? `${node.fileCount} ${node.fileCount === 1 ? "file" : "files"}`
      : ghost
        ? "Proposed"
        : "";
  const dot = statusState !== "none" && statusState !== "unavailable" ? statusState : "";
  const accessible = [
    name,
    file
      ? "file"
      : ghost
        ? "proposed module"
        : node.kind === "group"
          ? "automatic group"
          : node.kind,
    count && !ghost ? count : "",
    dot ? statusLabel : "",
    mark ? `pending change: ${mark.text}` : "",
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <div
      role="treeitem"
      data-testid="painter-tree-node"
      data-tree-id={node.id}
      data-tree-parent={node.parentId ?? ""}
      data-tree-depth={node.depth}
      data-tree-kind={node.kind}
      data-world-x={positionAbsoluteX}
      data-world-y={positionAbsoluteY}
      data-world-w={224}
      data-world-h={48}
      data-expanded={node.expandable ? String(node.expanded) : "none"}
      data-selected={selected ? "true" : "false"}
      data-related={related ? `${related.direction}${related.soft ? "-soft" : ""}` : undefined}
      data-draft-mark={mark?.text}
      data-drop={dropState}
      aria-level={node.depth + 1}
      aria-posinset={node.posInSet}
      aria-setsize={node.setSize}
      aria-expanded={node.expandable ? node.expanded : undefined}
      aria-selected={selected}
      aria-label={`${accessible}${relatedWords(related)}`}
      tabIndex={tabbable ? 0 : -1}
      className={`nodrag nopan focus-ring relative flex items-center rounded-lg border bg-surface text-ink shadow-sm ${
        selected ? "border-accent-brand" : "border-line hover:border-ink-muted"
      } ${ghost || mark ? "border-dashed" : ""} ${dropState === "valid" ? "ring-2 ring-accent-brand" : ""} ${
        dropState === "invalid" ? "opacity-60" : ""
      }`}
      style={{
        width: 224,
        height: 48,
        boxShadow:
          [relatedShadow(related), selected ? "0 0 0 2px var(--accent-brand)" : ""]
            .filter(Boolean)
            .join(", ") || undefined,
        outline: mark ? "2px dashed var(--accent-brand, #2f5a75)" : undefined,
        outlineOffset: mark ? 3 : undefined,
      }}
    >
      <Handle type="target" position={Position.Left} style={hidden} isConnectable={false} />
      <Handle type="source" position={Position.Right} style={hidden} isConnectable={false} />
      {node.expandable ? (
        <button
          type="button"
          data-testid="painter-node-expand"
          tabIndex={-1}
          aria-label={`${node.expanded ? "Collapse" : "Expand"} ${name}`}
          aria-expanded={node.expanded}
          className="nodrag nopan flex shrink-0 cursor-pointer items-center justify-center rounded-md bg-transparent text-ink-muted hover:text-ink"
          style={{ width: 32, height: 40, marginLeft: 3 }}
          onClick={(event) => {
            event.stopPropagation();
            actions.toggle(node.id);
          }}
          onKeyDown={(event) => event.stopPropagation()}
        >
          <Chevron expanded={node.expanded} />
        </button>
      ) : (
        <span aria-hidden="true" className="shrink-0" style={{ width: 35 }} />
      )}
      <button
        type="button"
        data-testid="painter-node-select"
        tabIndex={-1}
        aria-label={`Select ${name}`}
        className="nodrag nopan flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg bg-transparent pr-3 text-left"
        style={{ touchAction: draggable ? "none" : undefined }}
        onClick={(event) => {
          if (suppressClick.current) {
            suppressClick.current = false;
            return;
          }
          actions.select(node.id, event);
        }}
        onPointerDown={(event) => {
          if (!draggable || event.button !== 0) return;
          press.current = { x: event.clientX, y: event.clientY, dragging: false };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const start = press.current;
          if (!start) return;
          if (!start.dragging) {
            if (Math.hypot(event.clientX - start.x, event.clientY - start.y) < 8) return;
            start.dragging = true;
            actions.dragStart(node.id, event);
          }
          actions.dragMove(event);
        }}
        onPointerUp={(event) => {
          const start = press.current;
          press.current = null;
          if (start?.dragging) {
            suppressClick.current = true;
            actions.dragEnd(event);
            // The click that follows a drag release must not select.
            window.setTimeout(() => (suppressClick.current = false), 0);
          }
        }}
        onPointerCancel={(event) => {
          const start = press.current;
          press.current = null;
          if (start?.dragging) actions.dragEnd(event);
        }}
      >
        <span className="flex min-w-0 flex-1 flex-col justify-center">
          <span
            data-testid="painter-node-name"
            className={`block truncate ${file ? "font-mono" : ""} ${
              mark?.struck ? "line-through" : ""
            }`}
            style={{ fontSize: 14, lineHeight: "18px", fontWeight: 600 }}
          >
            {name}
          </span>
          {count && (
            <span
              data-testid="painter-node-files"
              className="block truncate text-ink-muted"
              style={{ fontSize: 12, lineHeight: "16px" }}
            >
              {count}
            </span>
          )}
        </span>
        <StatusDot state={dot} />
      </button>
      {message && (
        <div
          role="alert"
          data-testid="painter-tree-message"
          className="nodrag nopan absolute left-8 top-[52px] z-20 grid w-64 gap-1 rounded-lg border border-line bg-surface p-2 text-[13px] shadow-lg"
          onKeyDown={(event) => event.stopPropagation()}
        >
          <span>{message.text}</span>
          <span className="flex flex-wrap gap-2">
            {message.retry ? (
              <button
                type="button"
                className="focus-ring rounded-md border border-line px-2 py-1"
                onClick={message.retry}
              >
                Retry
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="focus-ring rounded-md border border-line px-2 py-1"
                  onClick={message.focus}
                >
                  Focus tree here
                </button>
                <button
                  type="button"
                  className="focus-ring rounded-md border border-line px-2 py-1"
                  onClick={message.contents}
                >
                  Open contents list
                </button>
              </>
            )}
            <button
              type="button"
              className="focus-ring rounded-md px-2 py-1 text-ink-muted"
              onClick={message.dismiss}
            >
              Dismiss
            </button>
          </span>
        </div>
      )}
    </div>
  );
});

const strokeProps = {
  fill: "none",
  stroke: "var(--ink-muted, #5f6b76)",
  strokeWidth: 1.5,
  strokeLinecap: "butt" as const,
  vectorEffect: "none" as const,
};

/**
 * All containment connectors, in world coordinates. Straight M/L segments only: a shared stem and
 * bus per parent plus one stub per child. Decorative: no hit targets, no arrowheads, no labels.
 */
export function ContainmentLayer({ branches }: { branches: readonly Branch[] }) {
  return (
    <ViewportPortal>
      <svg
        aria-hidden="true"
        focusable="false"
        data-testid="painter-tree-connectors"
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          width: 1,
          height: 1,
          overflow: "visible",
          pointerEvents: "none",
        }}
      >
        {branches.map((branch) => (
          <g
            key={branch.parentId}
            data-testid="painter-tree-branch"
            data-tree-parent={branch.parentId}
          >
            <path
              data-part="trunk"
              data-tree-parent={branch.parentId}
              d={segmentsPath(branch.trunk)}
              {...strokeProps}
            />
            {branch.children.map((child) => (
              <path
                key={child.childId}
                data-part="child"
                data-tree-parent={branch.parentId}
                data-tree-child={child.childId}
                d={segmentsPath([child.stub satisfies Segment])}
                {...strokeProps}
              />
            ))}
          </g>
        ))}
      </svg>
    </ViewportPortal>
  );
}
