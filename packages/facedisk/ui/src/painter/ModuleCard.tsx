import { memo, type MouseEvent } from "react";
import {
  BaseEdge,
  EdgeLabelRenderer,
  Handle,
  Position,
  getBezierPath,
  type EdgeProps,
  type NodeProps,
} from "@xyflow/react";
import type { OverlayGhost } from "./draft-overlay.js";
import type { ModuleBoundary, ModuleCardData } from "./types.js";
import { BOUNDARY_H, BOUNDARY_W, FILE_H, FILE_W, type Point } from "./module-layout.js";

/** Interior cards grow their text with the canvas's `--painter-text` factor so it stays readable when zoomed out. */
const boost = (px: number) => `calc(${px}px * var(--painter-text, 1))`;
/** Module cards have fixed slots, so their text grows at most 20 % while the canvas shrinks. */
const cardBoost = (px: number) => `calc(${px}px * var(--painter-card-text, 1))`;

/** Arrow labels grow at most 30 %: their gap between ranks is fixed. */
const labelBoost = (px: number) => `calc(${px}px * min(var(--painter-text, 1), 1.3))`;

export type CardActions = {
  open(id: string, event: MouseEvent): void;
  details(id: string): void;
  tasks(id: string): void;
};

export type ModuleNodeData = {
  card: ModuleCardData;
  statusLabel: string;
  statusState: string;
  selected: boolean;
  dimmed: boolean;
  actions: CardActions;
  /** A draft note: the observed card and its counts stay as they are. */
  mark?: { text: string; struck: boolean };
  [key: string]: unknown;
};

export type GhostNodeData = {
  ghost: OverlayGhost;
  open(): void;
  [key: string]: unknown;
};

export type BoundaryNodeData = {
  boundary: ModuleBoundary;
  selected: boolean;
  dimmed: boolean;
  open(boundary: ModuleBoundary): void;
  [key: string]: unknown;
};

const hidden = { opacity: 0, pointerEvents: "none" as const, width: 1, height: 1 };

function Handles() {
  return (
    <>
      <Handle type="target" position={Position.Left} style={hidden} isConnectable={false} />
      <Handle type="source" position={Position.Right} style={hidden} isConnectable={false} />
    </>
  );
}

const ring = (selected: boolean) =>
  selected
    ? "border-accent-brand ring-2 ring-accent-brand/40"
    : "border-line hover:border-ink-muted";

/** Card for a module or an automatic group: the body opens its canvas; Details and the task status are separate buttons. */
export const ModuleCard = memo(function ModuleCard({ data }: NodeProps) {
  const { card, statusLabel, statusState, selected, dimmed, actions, mark } =
    data as ModuleNodeData;
  return (
    <div
      data-testid="painter-module-card"
      data-draft-mark={mark?.text}
      data-card-id={card.id}
      data-card-kind={card.kind}
      data-selected={selected ? "true" : "false"}
      className={`relative rounded-xl border bg-surface text-ink shadow-sm ${ring(selected)}`}
      style={{ width: 232, height: 120, opacity: dimmed ? 0.55 : 1 }}
    >
      <Handles />
      <button
        type="button"
        data-testid="painter-card-open"
        aria-label={`Open ${card.label}`}
        className="focus-ring nodrag absolute inset-0 cursor-pointer rounded-xl bg-transparent p-0 text-left"
        onClick={(event) => actions.open(card.id, event)}
      >
        <span className="absolute left-3 right-3 top-2 flex items-baseline justify-between gap-2">
          <span
            data-testid="painter-card-name"
            title={card.label}
            className={`truncate font-semibold ${mark?.struck ? "line-through" : ""}`}
            style={{ fontSize: cardBoost(14), lineHeight: cardBoost(18) }}
          >
            {card.label}
          </span>
          <span
            aria-hidden="true"
            className="shrink-0 text-ink-muted"
            style={{ fontSize: cardBoost(13) }}
          >
            Open ›
          </span>
        </span>
        <span
          data-testid="painter-card-purpose"
          className="absolute left-3 right-3 top-[28px] line-clamp-2 text-ink-muted"
          style={{ fontSize: cardBoost(12), lineHeight: cardBoost(16) }}
        >
          {card.purpose}
        </span>
        <span
          data-testid="painter-card-files"
          className="absolute bottom-[34px] left-3"
          style={{ fontSize: cardBoost(12), lineHeight: cardBoost(16) }}
        >
          {card.fileCount} {card.fileCount === 1 ? "file" : "files"}
        </span>
        {mark && (
          <span
            data-testid="painter-card-draft"
            className="absolute bottom-[10px] right-3 max-w-[110px] truncate rounded-sm bg-accent px-1 text-[11.5px] leading-[16px] text-ink"
            title={`Draft: ${mark.text}`}
          >
            Draft · {mark.text}
          </span>
        )}
        <span
          data-testid="painter-card-links"
          className="absolute bottom-[10px] left-3 text-ink-muted"
          style={{ fontSize: cardBoost(12), lineHeight: cardBoost(16) }}
        >
          In {card.incoming} · Out {card.outgoing}
        </span>
      </button>
      <button
        type="button"
        data-testid="painter-card-status"
        data-state={statusState}
        aria-label={`Tasks for ${card.label}: ${statusLabel}`}
        className="focus-ring nodrag absolute bottom-[32px] right-2 rounded-md px-1.5 text-ink-muted underline-offset-2 hover:underline"
        style={{ fontSize: cardBoost(12), lineHeight: cardBoost(20) }}
        onClick={() => actions.tasks(card.id)}
      >
        {statusLabel}
      </button>
      <button
        type="button"
        data-testid="painter-card-details"
        aria-label={`Details for ${card.label}`}
        className="focus-ring nodrag absolute bottom-[8px] right-2 rounded-md px-1.5 text-accent-brand hover:underline"
        style={{ fontSize: cardBoost(12), lineHeight: cardBoost(20) }}
        onClick={() => actions.details(card.id)}
      >
        Details ⋯
      </button>
    </div>
  );
});

/** A file inside a module: selecting it opens Details, never another canvas. */
export const FileCard = memo(function FileCard({ data }: NodeProps) {
  const { card, statusLabel, selected, dimmed, actions, mark } = data as ModuleNodeData;
  return (
    <div
      data-testid="painter-file-card"
      data-draft-mark={mark?.text}
      data-card-id={card.id}
      data-selected={selected ? "true" : "false"}
      title={card.path}
      className={`relative rounded-lg border bg-surface text-ink shadow-sm ${ring(selected)}`}
      style={{ width: FILE_W, height: FILE_H, opacity: dimmed ? 0.55 : 1 }}
    >
      <Handles />
      <button
        type="button"
        data-testid="painter-card-open"
        aria-label={`Select ${card.label}`}
        aria-pressed={selected}
        className="focus-ring nodrag absolute inset-0 flex cursor-pointer flex-col gap-0.5 rounded-lg bg-transparent px-3 pt-2 text-left"
        onClick={(event) => actions.open(card.id, event)}
      >
        <span
          data-testid="painter-card-name"
          className={`block w-full truncate font-mono font-semibold ${mark?.struck ? "line-through" : ""}`}
          style={{ fontSize: boost(13), lineHeight: 1.25 }}
        >
          {card.label}
        </span>
        <span
          data-testid="painter-card-role"
          className="block w-full truncate text-ink-muted"
          style={{ fontSize: boost(12), lineHeight: 1.3 }}
        >
          {card.role ?? "Source"}
          {mark ? ` · Draft: ${mark.text}` : ""}
        </span>
        <span
          className="block w-full truncate text-ink-muted"
          style={{ fontSize: boost(12), lineHeight: 1.3 }}
        >
          In {card.incoming} · Out {card.outgoing}
        </span>
      </button>
      <button
        type="button"
        data-testid="painter-card-status"
        aria-label={`Tasks for ${card.label}: ${statusLabel}`}
        className="focus-ring nodrag absolute bottom-[6px] left-2 rounded-md px-1.5 text-ink-muted hover:underline"
        style={{ fontSize: boost(12), lineHeight: 1.3 }}
        onClick={() => actions.tasks(card.id)}
      >
        {statusLabel}
      </button>
    </div>
  );
});

/** A neighbour outside the open module: small, labelled, and it navigates to the module it names. */
export const BoundaryCard = memo(function BoundaryCard({ data }: NodeProps) {
  const { boundary, selected, dimmed, open } = data as BoundaryNodeData;
  return (
    <div
      data-testid="painter-boundary-card"
      data-card-id={boundary.id}
      data-boundary-kind={boundary.kind}
      className={`relative rounded-lg border border-dashed border-ink-muted bg-surface text-ink ${ring(selected)}`}
      style={{ width: BOUNDARY_W, height: BOUNDARY_H, opacity: dimmed ? 0.7 : 1 }}
    >
      <Handles />
      <button
        type="button"
        aria-label={
          boundary.kind === "more"
            ? `${boundary.label}: list connections`
            : `Open ${boundary.label}`
        }
        className="focus-ring nodrag absolute inset-0 flex cursor-pointer flex-col justify-center gap-0.5 rounded-lg bg-transparent px-3 text-left"
        onClick={() => open(boundary)}
      >
        <span
          data-testid="painter-card-name"
          className="block w-full truncate font-semibold"
          style={{ fontSize: boost(13), lineHeight: 1.25 }}
        >
          {boundary.label}
        </span>
        <span
          className="block w-full truncate text-ink"
          style={{ fontSize: boost(12), lineHeight: 1.3, opacity: 0.8 }}
        >
          Outside this module
        </span>
        <span
          className="block w-full truncate text-ink"
          style={{ fontSize: boost(12), lineHeight: 1.3, opacity: 0.8 }}
        >
          In {boundary.incoming} · Out {boundary.outgoing}
        </span>
      </button>
    </div>
  );
});

/** A proposed module: dashed, labelled Draft, with 0 observed files. It never counts as a real card. */
export const GhostCard = memo(function GhostCard({ data }: NodeProps) {
  const { ghost, open } = data as GhostNodeData;
  if (ghost.outside)
    return (
      <div
        data-testid="painter-draft-endpoint"
        data-card-id={ghost.id}
        className="relative rounded-lg border-2 border-dashed border-accent-brand bg-surface text-ink"
        style={{ width: BOUNDARY_W, height: BOUNDARY_H }}
      >
        <Handles />
        <button
          type="button"
          aria-label={`Draft endpoint ${ghost.label}: review`}
          className="focus-ring nodrag absolute inset-0 flex cursor-pointer flex-col justify-center gap-0.5 rounded-lg bg-transparent px-3 text-left"
          onClick={open}
        >
          <span
            data-testid="painter-card-name"
            className="block w-full truncate font-semibold"
            style={{ fontSize: boost(13), lineHeight: 1.25 }}
          >
            {ghost.label}
          </span>
          <span className="block w-full truncate" style={{ fontSize: boost(12), lineHeight: 1.3 }}>
            Outside this module
          </span>
          <span
            className="block w-full truncate text-accent-brand"
            style={{ fontSize: boost(12), lineHeight: 1.3 }}
          >
            Draft endpoint
          </span>
        </button>
      </div>
    );
  return (
    <div
      data-testid="painter-ghost-card"
      data-card-id={ghost.id}
      className="relative rounded-xl border-2 border-dashed border-accent-brand bg-surface text-ink"
      style={{ width: 232, height: 120 }}
    >
      <Handles />
      <button
        type="button"
        aria-label={`Draft module ${ghost.label}: review`}
        className="focus-ring nodrag absolute inset-0 cursor-pointer rounded-xl bg-transparent p-0 text-left"
        onClick={open}
      >
        <span className="absolute left-3 right-3 top-2 flex items-baseline justify-between gap-2">
          <span data-testid="painter-card-name" className="truncate text-[14px] font-semibold">
            {ghost.label}
          </span>
          <span className="shrink-0 text-[12px] text-accent-brand">Draft</span>
        </span>
        <span className="absolute left-3 right-3 top-[28px] line-clamp-2 text-[12px] leading-[16px] text-ink-muted">
          {ghost.purpose}
        </span>
        <span
          data-testid="painter-ghost-files"
          className="absolute bottom-[10px] left-3 text-[12px] leading-[16px]"
        >
          {ghost.fileCount} {ghost.fileCount === 1 ? "file" : "files"} · {ghost.note}
        </span>
      </button>
    </div>
  );
});

export type ProposedEdgeData = {
  kind: "add" | "remove";
  count: number;
  fromLabel: string;
  toLabel: string;
  open(): void;
  [key: string]: unknown;
};

/** A dotted "Proposed" arrow (or a struck removal). The observed graph underneath is untouched. */
export function ProposedEdge(props: EdgeProps) {
  const data = props.data as ProposedEdgeData;
  const [path, labelX, labelY] = getBezierPath(props);
  const remove = data.kind === "remove";
  return (
    <>
      <BaseEdge
        id={props.id}
        path={path}
        markerEnd={props.markerEnd}
        interactionWidth={24}
        style={{
          stroke: "var(--accent-brand, #2563eb)",
          strokeWidth: 2,
          strokeDasharray: remove ? "10 4 2 4" : "2 6",
          strokeLinecap: "round",
        }}
      />
      <EdgeLabelRenderer>
        <button
          type="button"
          data-testid="painter-proposed-bundle"
          data-kind={data.kind}
          data-from={props.source}
          data-to={props.target}
          aria-label={`${remove ? "Proposed removal" : "Proposed"}: ${data.fromLabel} to ${data.toLabel}`}
          className="focus-ring nodrag nopan absolute rounded-full border border-dashed border-accent-brand bg-surface px-2 text-ink"
          style={{
            fontSize: boost(12),
            lineHeight: boost(22),
            transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
            pointerEvents: "all",
            whiteSpace: "nowrap",
            textDecoration: remove ? "line-through" : undefined,
          }}
          onClick={data.open}
        >
          {remove ? "Proposed removal" : "Proposed"}
          {data.count > 1 ? ` ×${data.count}` : ""}
        </button>
      </EdgeLabelRenderer>
    </>
  );
}

export type BundleEdgeData = {
  /** Task state text such as `1 draft`; omitted when there are no tasks. */
  status?: string;
  bundleId: string;
  fromLabel: string;
  toLabel: string;
  label: string;
  /** Interior canvases: a short label in a narrow gap; the full name stays in the accessible name. */
  compact?: boolean;
  route?: Point[];
  labelAt: Point;
  highlighted: boolean;
  dimmed: boolean;
  openDetails(): void;
  [key: string]: unknown;
};

function smoothPath(points: readonly Point[]) {
  const [first, ...rest] = points;
  if (!first) return "";
  if (!rest.length) return `M ${first.x},${first.y}`;
  let path = `M ${first.x},${first.y}`;
  for (let i = 0; i < rest.length; i++) {
    const prev = points[i]!;
    const next = rest[i]!;
    const mx = (prev.x + next.x) / 2;
    path += ` C ${mx},${prev.y} ${mx},${next.y} ${next.x},${next.y}`;
  }
  return path;
}

/** A bundled "imports" arrow: source depends on destination. Label is a real, screen-sized button. */
export function BundleEdge(props: EdgeProps) {
  const data = props.data as BundleEdgeData;
  const [bezier] = getBezierPath(props);
  const path =
    data.route && data.route.length > 0
      ? smoothPath([
          { x: props.sourceX, y: props.sourceY },
          ...data.route,
          { x: props.targetX, y: props.targetY },
        ])
      : bezier;
  const stroke = data.highlighted ? "var(--accent-brand, #2563eb)" : "var(--ink-muted, #6b7280)";
  return (
    <>
      <BaseEdge
        id={props.id}
        path={path}
        markerEnd={props.markerEnd}
        interactionWidth={24}
        style={{
          stroke,
          strokeWidth: data.highlighted ? 2.5 : 1.5,
          opacity: data.dimmed ? 0.3 : 1,
        }}
      />
      <EdgeLabelRenderer>
        <button
          type="button"
          data-testid="painter-bundle"
          data-bundle-id={data.bundleId}
          data-from={props.source}
          data-to={props.target}
          aria-label={`Details: ${data.fromLabel} to ${data.toLabel}`}
          className="focus-ring nodrag nopan absolute rounded-full border border-line bg-surface px-2 text-ink shadow-sm hover:border-accent-brand"
          style={{
            fontSize: data.compact ? boost(12) : labelBoost(12),
            lineHeight: data.compact ? boost(22) : labelBoost(22),
            transform: `translate(-50%, -50%) translate(${data.labelAt.x}px, ${data.labelAt.y}px)`,
            pointerEvents: "all",
            opacity: data.dimmed ? 0.5 : 1,
            whiteSpace: "nowrap",
          }}
          onClick={data.openDetails}
        >
          {data.label}
          {data.compact ? (
            " ›"
          ) : (
            <>
              <span className="group-data-[dense=true]/canvas:hidden"> · Details</span>
              <span className="hidden group-data-[dense=true]/canvas:inline"> ›</span>
            </>
          )}
          {data.status ? ` · ${data.status}` : ""}
        </button>
      </EdgeLabelRenderer>
    </>
  );
}
