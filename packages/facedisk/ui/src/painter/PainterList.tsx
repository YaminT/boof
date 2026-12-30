import type { KeyboardEvent, MouseEvent } from "react";
import { StatusDot } from "./ModuleCard.js";
import type { Related } from "./ModuleCard.js";
import { usePainter } from "./panel-context.js";
import type { TreeNode } from "./usePainterTree.js";

const baseName = (path: string) => path.split("/").filter(Boolean).at(-1) ?? path;

/**
 * List view: the same normalized nodes, order, expansion, selection and click rule as the drawing,
 * as an indented tree. A checkbox toggles the explicit edit target set; no extra detail columns.
 */
export function TreeList({
  selectedId,
  editIds,
  related,
  onSelect,
  onToggleEdit,
  onToggle,
}: {
  selectedId?: string;
  editIds: ReadonlySet<string>;
  related: ReadonlyMap<string, Related>;
  onSelect(id: string, event: MouseEvent | KeyboardEvent): void;
  onToggleEdit(id: string): void;
  onToggle(id: string): void;
}) {
  const { tree, statusFor, nav } = usePainter();
  return (
    <div className="absolute inset-0 overflow-auto p-4" data-testid="painter-list">
      <ul
        role="tree"
        aria-label="Project contents"
        className="m-0 grid w-full max-w-3xl list-none gap-1 p-0"
      >
        {tree.nodes.map((node: TreeNode) => {
          const status = statusFor(node.id);
          const dot = status.state !== "none" && status.state !== "unavailable" ? status.state : "";
          const name = node.kind === "file" && node.path ? baseName(node.path) : node.label;
          const rel = related.get(node.id);
          return (
            <li
              key={node.id}
              role="treeitem"
              data-testid="painter-list-row"
              data-tree-id={node.id}
              data-tree-depth={node.depth}
              data-tree-kind={node.kind}
              data-expanded={node.expandable ? String(node.expanded) : "none"}
              data-related={rel ? rel.direction : undefined}
              aria-level={node.depth + 1}
              aria-posinset={node.posInSet}
              aria-setsize={node.setSize}
              aria-expanded={node.expandable ? node.expanded : undefined}
              aria-selected={selectedId === node.id}
              className={`flex items-center gap-1 rounded-lg border bg-surface ${
                selectedId === node.id ? "border-accent-brand" : "border-line"
              }`}
              style={{ marginLeft: node.depth * 24 }}
            >
              {node.expandable ? (
                <button
                  type="button"
                  aria-label={`${node.expanded ? "Collapse" : "Expand"} ${name}`}
                  aria-expanded={node.expanded}
                  className="focus-ring flex h-10 w-8 items-center justify-center text-ink-muted"
                  onClick={() => onToggle(node.id)}
                >
                  {node.expanded ? "▾" : "▸"}
                </button>
              ) : (
                <span className="w-8" aria-hidden="true" />
              )}
              {node.kind !== "root" && (
                <input
                  type="checkbox"
                  aria-label={`Select ${name} as an edit target`}
                  checked={editIds.has(node.id)}
                  onChange={() => onToggleEdit(node.id)}
                />
              )}
              <button
                type="button"
                className="focus-ring flex min-h-10 min-w-0 flex-1 items-center gap-2 rounded-lg bg-transparent px-2 text-left"
                aria-label={`Select ${name}`}
                onClick={(event) => onSelect(node.id, event)}
              >
                <span
                  className={`truncate ${node.kind === "file" ? "font-mono" : "font-semibold"}`}
                >
                  {name}
                </span>
                {(node.kind === "module" || node.kind === "group") && (
                  <span className="text-[12px] text-ink-muted">
                    {node.fileCount} {node.fileCount === 1 ? "file" : "files"}
                  </span>
                )}
                <StatusDot state={dot} />
              </button>
            </li>
          );
        })}
      </ul>
      {nav.scope !== "overview" && (
        <p className="mt-3 text-ink-muted">Showing the contents of the focused branch. </p>
      )}
    </div>
  );
}
