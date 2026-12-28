import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dagre from "@dagrejs/dagre";
import {
  Background,
  BaseEdge,
  Controls,
  EdgeLabelRenderer,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  getStraightPath,
  getBezierPath,
  useEdgesState,
  useNodesState,
  type Edge,
  type EdgeProps,
  type Node,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { api } from "../api.js";
import type { Route } from "../lib/route.js";
import { formatRoute } from "../lib/route.js";
import { painterFixtureEnabled } from "../lib/painter-capability.js";
import { ProjectPageSwitcher } from "../shell/ProjectPageSwitcher.js";
import { useLive } from "../useLive.js";
import type { TaskView } from "../api.js";
import { onTokenChange } from "../token.js";
import { createTaskReviewCoalescer } from "./task-review.js";

type Stamp = { id: string; generation: number; digest: string; bytes: number };
type MapNode = {
  id: string;
  label: string;
  kind: string;
  path?: string;
  evidence?: string[];
  parent?: string;
  expandable?: boolean;
  expanded?: boolean;
  synthetic?: string;
  memberIds?: string[];
};
type Bundle = {
  id: string;
  fromId: string;
  toId: string;
  relationIds: readonly string[];
  relationCount: number;
  operationCount: number;
  siteCount: number;
  channelCounts: Record<string, number>;
};
type Projection = {
  nodes: readonly MapNode[];
  bundles: readonly Bundle[];
  withheld?: number;
  query?: { scopeId?: string };
};
type ConnectionResult = {
  items?: Array<{
    id: string;
    kind: string;
    operationKey: string;
    basis: string;
    evidence: string[];
    contract?: Record<string, unknown>;
  }>;
  total?: number;
  relationCount?: number;
  operationCount?: number;
  siteCount?: number;
  gaps?: string[];
};
type EvidenceResult = {
  evidence?: {
    path: string;
    start: [number, number];
    end: [number, number];
    rule: string;
    role: string;
  };
  excerpt?: string;
};
type NodeRelations = {
  relations: Array<{ id: string; from: string; to: string; kind: string; operationKey: string }>;
  total: number;
};
type OwnerEdit = {
  scope: string;
  target: string;
  note?: string;
  x?: number;
  y?: number;
  pinned?: boolean;
};
type OwnerState = { revision: number; edits: OwnerEdit[] };
type ReattachUndo = { from: string; to: string; edit: OwnerEdit };
type StatusResult = {
  publication: Stamp | null;
  coverage?: unknown;
  ownerState?: OwnerState;
  removedTargets?: string[];
  capabilities?: { edit: boolean; refresh: boolean };
};
type TaskComparison = {
  action: "changes";
  taskId: string;
  state: "available" | "unavailable";
  reason?: string;
  head?: string;
  publication?: {
    base: {
      base: string;
      head: string;
      provenance: "task-log-ancestry-checked" | "estimated-merge-base";
    };
    beforeCommit: string;
    headCommit: string;
    liveFiles?: {
      observedAt: string;
      files: Array<{ path: string; oldPath?: string; status: string }>;
    };
    delta: {
      added: Array<{
        id?: string;
        label?: string;
        kind?: string;
        from?: string;
        to?: string;
        operationKey?: string;
      }>;
      removed: Array<{
        id?: string;
        label?: string;
        kind?: string;
        from?: string;
        to?: string;
        operationKey?: string;
      }>;
      changed: Array<{
        before: {
          id?: string;
          label?: string;
          kind?: string;
          from?: string;
          to?: string;
          operationKey?: string;
        };
        after: {
          id?: string;
          label?: string;
          kind?: string;
          from?: string;
          to?: string;
          operationKey?: string;
        };
        fields: string[];
      }>;
      indeterminate: unknown[];
      evidenceMoved: unknown[];
      formerConsumers?: Record<string, string[]>;
      currentConsumers?: Record<string, string[]>;
    };
  };
};
type ViewResult = { publication: Stamp; projection: Projection };
type PairResult = {
  publication: Stamp;
  answer: {
    a: string;
    b: string;
    forward: {
      direct: Array<{ id: string; kind: string; operationKey: string; evidence: string[] }>;
      paths: Array<{ nodeIds: string[]; relationIds: string[]; reason: string }>;
      truncated: boolean;
    };
    reverse: {
      direct: Array<{ id: string; kind: string; operationKey: string; evidence: string[] }>;
      paths: Array<{ nodeIds: string[]; relationIds: string[]; reason: string }>;
      truncated: boolean;
    };
    sharedResources: Array<{ nodeId: string; label: string; reason: string }>;
  };
};
type SearchResult = {
  publication: Stamp;
  items: Array<{ nodeId: string; label: string; path: string; field: string }>;
  total: number;
  nextCursor?: string;
  truncated: boolean;
};
type ImpactResult = {
  publication: Stamp;
  answer: {
    items: Array<{
      nodeId: string;
      label: string;
      distance: number;
      kind: string;
      relationIds: string[];
    }>;
    tests: Array<{
      nodeId: string;
      label: string;
      kind: string;
      reason: string;
      relationIds: string[];
    }>;
    truncated: boolean;
  };
};
const NODE_W = 200;
const NODE_H = 82;
const shortLabel = (label: string) => label.split("/").filter(Boolean).at(-1) ?? label;

export function visibleHierarchy(projection: Projection, expanded: Set<string>) {
  const byId = new Map(projection.nodes.map((node) => [node.id, node]));
  const children = new Map<string, MapNode[]>();
  for (const node of projection.nodes) {
    if (node.parent) children.set(node.parent, [...(children.get(node.parent) ?? []), node]);
  }
  for (const items of children.values()) items.sort((a, b) => a.label.localeCompare(b.label));
  const visible = new Set<string>();
  const scope = projection.query?.scopeId
    ? byId.get(projection.query.scopeId)
    : projection.nodes.find((node) => node.kind === "project");
  const roots = scope
    ? (children.get(scope.id) ?? [])
    : projection.nodes.filter((node) => !node.parent || !byId.has(node.parent));
  const visit = (node: MapNode) => {
    visible.add(node.id);
    if (expanded.has(node.id)) for (const child of children.get(node.id) ?? []) visit(child);
  };
  roots.forEach(visit);
  const endpoint = (id: string) => {
    let node = byId.get(id);
    const seen = new Set<string>();
    while (node && !visible.has(node.id) && node.parent && !seen.has(node.id)) {
      seen.add(node.id);
      node = byId.get(node.parent);
    }
    return node?.id ?? id;
  };
  const groups = projection.nodes.filter((node) => (children.get(node.id)?.length ?? 0) > 0);
  const bundles = new Map<string, Bundle>();
  for (const bundle of projection.bundles) {
    const fromId = endpoint(bundle.fromId);
    const toId = endpoint(bundle.toId);
    if (fromId === toId) continue;
    const id = `${fromId}->${toId}`;
    const previous = bundles.get(id);
    if (previous) {
      previous.relationIds = [...new Set([...previous.relationIds, ...bundle.relationIds])].sort();
      previous.relationCount += bundle.relationCount;
      previous.operationCount += bundle.operationCount;
      previous.siteCount += bundle.siteCount;
      for (const [kind, count] of Object.entries(bundle.channelCounts))
        previous.channelCounts[kind] = (previous.channelCounts[kind] ?? 0) + count;
    } else
      bundles.set(id, { ...bundle, id, fromId, toId, channelCounts: { ...bundle.channelCounts } });
  }
  return {
    nodes: projection.nodes
      .filter((node) => visible.has(node.id))
      .map((node) => ({
        ...node,
        expandable: (children.get(node.id)?.length ?? 0) > 0 || !!node.memberIds?.length,
        expanded: expanded.has(node.id),
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    groups,
    bundles: [...bundles.values()].sort(
      (a, b) => a.fromId.localeCompare(b.fromId) || a.toId.localeCompare(b.toId),
    ),
  };
}

export function strongestConnections(bundles: readonly Bundle[]) {
  const keep = new Set<string>();
  const largest = Math.max(0, ...bundles.map((edge) => edge.relationCount));
  for (const edge of bundles) if (edge.relationCount >= largest * 0.1) keep.add(edge.id);
  for (const [field, endpoint] of [
    ["out", "fromId"],
    ["in", "toId"],
  ] as const) {
    const groups = new Map<string, Bundle[]>();
    for (const edge of bundles) {
      const key = edge[endpoint];
      groups.set(key, [...(groups.get(key) ?? []), edge]);
    }
    for (const values of groups.values())
      values
        .sort((a, b) => b.relationCount - a.relationCount || a.id.localeCompare(b.id))
        .slice(0, 2)
        .forEach((edge) => keep.add(edge.id));
  }
  // Remove a weaker transitive shortcut first: its evidence remains in the full list.
  const shortcuts = bundles.filter((edge) =>
    bundles.some(
      (first) =>
        first.fromId === edge.fromId &&
        first.toId !== edge.toId &&
        first.relationCount > edge.relationCount &&
        bundles.some(
          (second) =>
            second.fromId === first.toId &&
            second.toId === edge.toId &&
            second.relationCount > edge.relationCount,
        ),
    ),
  );
  for (const edge of shortcuts) keep.delete(edge.id);
  const ranked = bundles
    .filter((edge) => keep.has(edge.id))
    .sort((a, b) => b.relationCount - a.relationCount || a.id.localeCompare(b.id));
  // Keep the overview legible on unusually dense package graphs; all remaining edges stay listed.
  return ranked
    .slice(0, 12)
    .sort((a, b) => a.fromId.localeCompare(b.fromId) || a.toId.localeCompare(b.toId));
}

function HierarchyNode({
  data,
}: {
  data: {
    label: string;
    kind: string;
    path?: string;
    synthetic?: string;
    selfRelationCount?: number;
    expandable?: boolean;
    expanded?: boolean;
    onToggle?: () => void;
  };
}) {
  return (
    <div className="flex h-full flex-col justify-center">
      <Handle type="target" position={Position.Left} />
      <span
        className="font-medium"
        data-painter-name="true"
        style={{ fontSize: 24, lineHeight: "26px", overflowWrap: "anywhere", maxWidth: "100%" }}
        title={data.label.length > 22 ? (data.path ?? data.label) : undefined}
        aria-label={data.label}
      >
        {data.kind === "file" ? data.label.split("/").at(-1) : data.label}
      </span>
      <span
        data-painter-kind="true"
        className="text-[length:var(--text-meta)] text-ink-muted"
        style={{ fontSize: 16, lineHeight: "18px" }}
      >
        {data.kind}
      </span>
      {!!data.selfRelationCount && (
        <span className="text-[11px] text-ink-muted">{data.selfRelationCount} self-relations</span>
      )}
      {data.expandable && (
        <button
          type="button"
          className="nodrag nopan mt-1 self-start text-xs underline"
          aria-label={
            data.synthetic === "overflow" && /^\d+ more/.test(data.label)
              ? `Open ${data.label}`
              : `${data.expanded ? "Collapse" : "Expand"} ${data.label}`
          }
          onClick={data.onToggle}
        >
          {data.synthetic === "overflow" && /^\d+ more/.test(data.label)
            ? "Open more"
            : `${data.expanded ? "Collapse" : "Expand"} contents`}
        </button>
      )}
      <Handle type="source" position={Position.Right} />
    </div>
  );
}
const nodeTypes = { hierarchy: HierarchyNode };

const FIXTURE = {
  publication: { id: "fixture-publication", generation: 1, digest: "fixture", bytes: 1 },
  projection: {
    nodes: [
      { id: "ui", label: "Web UI", kind: "system" },
      { id: "server", label: "Heart Server", kind: "system" },
      { id: "runner", label: "Runner", kind: "system" },
    ],
    bundles: [
      {
        id: "ui-server",
        fromId: "ui",
        toId: "server",
        relationIds: ["http-task-diff"],
        relationCount: 1,
        operationCount: 1,
        siteCount: 4,
        channelCounts: { http: 1 },
      },
      {
        id: "server-ui",
        fromId: "server",
        toId: "ui",
        relationIds: ["http-events"],
        relationCount: 1,
        operationCount: 1,
        siteCount: 2,
        channelCounts: { http: 1 },
      },
      {
        id: "server-runner",
        fromId: "server",
        toId: "runner",
        relationIds: ["runner-dispatch"],
        relationCount: 1,
        operationCount: 0,
        siteCount: 1,
        channelCounts: { import: 1 },
      },
    ],
  },
} as { publication: Stamp; projection: Projection };
const FIXTURE_LONG: Projection = {
  nodes: [
    ...FIXTURE.projection.nodes,
    ...Array.from({ length: 120 }, (_, index) => ({
      id: `chain-${String(index).padStart(3, "0")}`,
      label: `Service ${index + 1}`,
      kind: "system",
    })),
  ],
  bundles: [
    ...FIXTURE.projection.bundles,
    ...Array.from({ length: 119 }, (_, index) => ({
      id: `chain-edge-${index}`,
      fromId: `chain-${String(index).padStart(3, "0")}`,
      toId: `chain-${String(index + 1).padStart(3, "0")}`,
      relationIds: [`chain-rel-${index}`],
      relationCount: 1,
      operationCount: 0,
      siteCount: 1,
      channelCounts: { import: 1 },
    })),
  ],
};

function layout(
  projection: Projection,
  positions: Map<string, { x: number; y: number }>,
  onToggle?: (id: string) => void,
) {
  const graph = new dagre.graphlib.Graph();
  graph.setDefaultEdgeLabel(() => ({}));
  const nodes = [...projection.nodes].sort((a, b) => a.id.localeCompare(b.id));
  graph.setGraph({
    rankdir: "LR",
    ranker: "network-simplex",
    nodesep: 40,
    ranksep: 90,
    edgesep: 2,
    marginx: 4,
    marginy: 4,
  });
  const allEdges = [...projection.bundles].sort(
    (a, b) => a.fromId.localeCompare(b.fromId) || a.toId.localeCompare(b.toId),
  );
  const visibleNodeIds = new Set(nodes.map((node) => node.id));
  const edges = allEdges.filter(
    (edge) =>
      edge.fromId !== edge.toId && visibleNodeIds.has(edge.fromId) && visibleNodeIds.has(edge.toId),
  );
  const selfCounts = new Map<string, number>();
  for (const edge of allEdges) {
    if (edge.fromId === edge.toId)
      selfCounts.set(edge.fromId, (selfCounts.get(edge.fromId) ?? 0) + edge.relationCount);
  }
  nodes.forEach((node) => graph.setNode(node.id, { width: NODE_W, height: NODE_H }));
  edges.forEach((edge) => graph.setEdge(edge.fromId, edge.toId, { width: 0, height: 0 }));
  dagre.layout(graph);
  const compact = nodes.length <= 20;
  // Barycenter sweeps reorder nodes within Dagre's rank columns to reduce crossings.
  const rankGroups = new Map<number, MapNode[]>();
  for (const node of nodes) {
    const rank = graph.node(node.id).x;
    rankGroups.set(rank, [...(rankGroups.get(rank) ?? []), node]);
  }
  const ranks = [...rankGroups.keys()].sort((a, b) => a - b);
  const adjacency = new Map<string, string[]>();
  for (const edge of edges) {
    adjacency.set(edge.fromId, [...(adjacency.get(edge.fromId) ?? []), edge.toId]);
    adjacency.set(edge.toId, [...(adjacency.get(edge.toId) ?? []), edge.fromId]);
  }
  for (let sweep = 0; sweep < 6; sweep += 1) {
    const order = sweep % 2 ? [...ranks].reverse() : ranks;
    for (const rank of order) {
      const group = rankGroups.get(rank)!;
      const neighborRank =
        sweep % 2 ? ranks[ranks.indexOf(rank) + 1] : ranks[ranks.indexOf(rank) - 1];
      if (neighborRank === undefined) continue;
      const neighborOrder = new Map((rankGroups.get(neighborRank) ?? []).map((n, i) => [n.id, i]));
      group.sort((a, b) => {
        const score = (node: MapNode) => {
          const indexes = (adjacency.get(node.id) ?? [])
            .map((id) => neighborOrder.get(id))
            .filter((v): v is number => v !== undefined);
          return indexes.length
            ? indexes.reduce((sum, value) => sum + value, 0) / indexes.length
            : Number.MAX_SAFE_INTEGER;
        };
        return score(a) - score(b) || a.id.localeCompare(b.id);
      });
    }
  }
  const ranked = ranks.flatMap((rank) => rankGroups.get(rank) ?? []);
  const compactCenters = new Map<string, { x: number; y: number }>();
  if (compact) {
    const columns = Math.min(3, Math.max(1, Math.ceil(ranked.length / 3)));
    ranked.forEach((node, index) => {
      const column = Math.min(columns - 1, Math.floor((index * columns) / ranked.length));
      const members = ranked.filter(
        (candidate, candidateIndex) =>
          Math.min(columns - 1, Math.floor((candidateIndex * columns) / ranked.length)) === column,
      );
      const row = members.findIndex((candidate) => candidate.id === node.id);
      compactCenters.set(node.id, {
        x: 110 + column * 340,
        y: ((members.length - 1) * -180) / 2 + row * 180,
      });
    });
  }
  const center = (node: MapNode) => compactCenters.get(node.id) ?? graph.node(node.id);
  const labelBoxes: Array<{ x: number; y: number; width: number; height: number }> = nodes.map(
    (node) => {
      const placed = center(node);
      const saved = positions.get(node.id);
      return {
        x: saved ? saved.x + NODE_W / 2 : placed.x,
        y: saved ? saved.y + NODE_H / 2 : placed.y,
        width: NODE_W,
        height: NODE_H,
      };
    },
  );
  return {
    nodes: nodes.map((node) => {
      const placed = center(node);
      const saved = positions.get(node.id);
      return {
        id: node.id,
        type: "hierarchy",
        position: saved ?? { x: placed.x - NODE_W / 2, y: placed.y - NODE_H / 2 },
        width: NODE_W,
        height: NODE_H,
        data: {
          ...node,
          ...(selfCounts.has(node.id) ? { selfRelationCount: selfCounts.get(node.id) } : {}),
          onToggle: () => onToggle?.(node.id),
        },
        style: {
          width: NODE_W,
          height: NODE_H,
          borderRadius: 10,
          border: "1px solid var(--line)",
          background: "var(--surface)",
          color: "var(--ink)",
          padding: 8,
          fontSize: 16,
        },
      } satisfies Node;
    }),
    edges: [...edges]
      .sort((a, b) => b.relationCount - a.relationCount || a.id.localeCompare(b.id))
      .map((edge) => {
        const from = center(nodes.find((node) => node.id === edge.fromId)!);
        const to = center(nodes.find((node) => node.id === edge.toId)!);
        const fromSaved = positions.get(edge.fromId);
        const toSaved = positions.get(edge.toId);
        const [, labelX, labelY] = getStraightPath({
          sourceX: fromSaved ? fromSaved.x + NODE_W : from.x + NODE_W / 2,
          sourceY: fromSaved ? fromSaved.y + NODE_H / 2 : from.y,
          targetX: toSaved ? toSaved.x : to.x - NODE_W / 2,
          targetY: toSaved ? toSaved.y + NODE_H / 2 : to.y,
        });
        const width = Math.max(24, String(edge.relationCount).length * 9 + 12);
        const height = 24;
        const a = fromSaved
          ? { x: fromSaved.x + NODE_W, y: fromSaved.y + NODE_H / 2 }
          : { x: from.x + NODE_W / 2, y: from.y };
        const b = toSaved
          ? { x: toSaved.x, y: toSaved.y + NODE_H / 2 }
          : { x: to.x - NODE_W / 2, y: to.y };
        const candidates = [0.5, 0.4, 0.6, 0.3, 0.7];
        const chosen = candidates
          .map((t) => ({ t, x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }))
          .find(({ x, y }) =>
            labelBoxes.every(
              (placed) =>
                Math.abs(x - placed.x) >= (width + placed.width) / 2 + 32 ||
                Math.abs(y - placed.y) >= (height + placed.height) / 2 + 32,
            ),
          );
        if (chosen) labelBoxes.push({ x: chosen.x, y: chosen.y, width, height });
        return {
          id: edge.id,
          source: edge.fromId,
          target: edge.toId,
          type: "painter",
          data: {
            label: `${edge.relationCount} relationship${edge.relationCount === 1 ? "" : "s"}`,
            labelOffsetX: chosen ? chosen.x - labelX : 0,
            labelOffsetY: chosen ? chosen.y - labelY : 0,
            placedLabelX: chosen?.x ?? labelX,
            placedLabelY: chosen?.y ?? labelY,
            showLabel: !!chosen,
            labelT: chosen?.t ?? 0.5,
            pairOffset: allEdges.some(
              (candidate) => candidate.fromId === edge.toId && candidate.toId === edge.fromId,
            )
              ? edge.fromId.localeCompare(edge.toId) < 0
                ? 10
                : -10
              : 0,
            edge,
          },
        } satisfies Edge;
      }),
  };
}

function DetailsEdge(
  props: EdgeProps<
    Edge<{
      label: string;
      edge: Bundle;
      labelOffsetX: number;
      labelOffsetY: number;
      showLabel: boolean;
      labelT: number;
      placedLabelX: number;
      placedLabelY: number;
      pairOffset: number;
    }>
  >,
) {
  const pairOffset = props.data?.pairOffset ?? 0;
  const dx = props.targetX - props.sourceX;
  const dy = props.targetY - props.sourceY;
  const length = Math.hypot(dx, dy) || 1;
  const normalX = (-dy / length) * pairOffset;
  const normalY = (dx / length) * pairOffset;
  const [path, curveLabelX, curveLabelY] = getBezierPath({
    ...props,
    sourceX: props.sourceX + normalX,
    sourceY: props.sourceY + normalY,
    targetX: props.targetX + normalX,
    targetY: props.targetY + normalY,
  });
  const labelX = props.data?.placedLabelX ?? curveLabelX;
  const labelY = props.data?.placedLabelY ?? curveLabelY;
  const offsetX = props.data?.labelOffsetX ?? 0;
  const offsetY = props.data?.labelOffsetY ?? 0;
  return (
    <>
      <BaseEdge
        id={props.id}
        path={path}
        markerEnd="url(#painter-arrow)"
        interactionWidth={24}
        style={{
          stroke: "#64748b",
          strokeOpacity: 0.72,
          strokeWidth: Math.min(
            3,
            1 + Math.log2(Math.max(1, props.data?.edge.relationCount ?? 1)) * 0.3,
          ),
        }}
      />
      <EdgeLabelRenderer>
        {props.data?.showLabel && (
          <button
            type="button"
            data-path-label-x={labelX}
            data-path-label-y={labelY}
            aria-label={`Details: ${props.source} to ${props.target}`}
            title={`${props.data?.edge.relationCount} relationships · Open details`}
            className="painter-details-action focus-ring nodrag nopan rounded border border-line bg-surface px-1 py-0 text-[12px] leading-4 text-ink shadow-sm"
            style={{
              position: "absolute",
              minHeight: 0,
              height: 22,
              transform: `translate(-50%, -50%) translate(${labelX + offsetX}px,${labelY + offsetY}px)`,
              pointerEvents: "all",
            }}
            onClick={() =>
              props.data &&
              window.dispatchEvent(
                new CustomEvent("painter-open-edge", { detail: props.data.edge }),
              )
            }
          >
            {props.data?.edge.relationCount}
          </button>
        )}
      </EdgeLabelRenderer>
    </>
  );
}
const edgeTypes = { painter: DetailsEdge };

export function PainterPage({
  pid,
  route,
  navigate,
}: {
  pid: string;
  route: Extract<Route, { name: "painter" }>;
  navigate: (to: Route) => void;
}) {
  const fixture = painterFixtureEnabled();
  const fixtureProjection =
    fixture && new URLSearchParams(window.location.search).get("long") === "120"
      ? FIXTURE_LONG
      : FIXTURE.projection;
  const [publication, setPublication] = useState<Stamp | null>(
    fixture ? FIXTURE.publication : null,
  );
  const [projection, setProjection] = useState<Projection | null>(
    fixture ? fixtureProjection : null,
  );
  const [knownNodeLabels, setKnownNodeLabels] = useState<Map<string, string>>(new Map());
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const [status, setStatus] = useState(
    fixture ? "Test fixture · no project scan" : "Checking map status…",
  );
  const [busy, setBusy] = useState(false);
  const [following, setFollowing] = useState(false);
  const [followBusy, setFollowBusy] = useState(false);
  const [canEdit, setCanEdit] = useState(fixture);
  const [canRefresh, setCanRefresh] = useState(fixture);
  useEffect(() => {
    if (!following || fixture) return;
    return () => {
      void api.runPainter(pid, { action: "follow", enabled: false }).catch(() => undefined);
    };
  }, [following, fixture, pid]);
  const routeView = route.context?.view;
  const initialMode: "systems" | "packages" | "files" =
    routeView === "systems" || routeView === "files" ? routeView : "packages";
  const [mode, setMode] = useState<"systems" | "packages" | "files">(initialMode);
  useEffect(() => {
    setMode(initialMode);
  }, [route.context?.view]);
  const [servicesOnly, setServicesOnly] = useState(false);
  const [edgeDetail, setEdgeDetail] = useState<ConnectionResult | null>(null);
  const [selectedOperation, setSelectedOperation] = useState("");
  const [edgeImpact, setEdgeImpact] = useState<ImpactResult | null>(null);
  const [savedPositions, setSavedPositions] = useState<Map<string, { x: number; y: number }>>(
    new Map(),
  );
  const [note, setNote] = useState("");
  const [evidence, setEvidence] = useState<EvidenceResult | null>(null);
  const [editRevision, setEditRevision] = useState(0);
  const [ownerEdits, setOwnerEdits] = useState<OwnerEdit[]>([]);
  const [removedTargets, setRemovedTargets] = useState<Set<string>>(new Set());
  const [editError, setEditError] = useState("");
  const [reattachUndo, setReattachUndo] = useState<ReattachUndo | null>(null);
  const [tasks, setTasks] = useState<TaskView[]>([]);
  const [taskId, setTaskId] = useState(route.context?.task ?? "");
  const [taskComparison, setTaskComparison] = useState<TaskComparison | null>(null);
  const [taskFiles, setTaskFiles] = useState<Array<{ path: string; oldPath?: string }>>([]);
  const [taskIncludesUncommitted, setTaskIncludesUncommitted] = useState(false);
  const [taskDiffTruncated, setTaskDiffTruncated] = useState(false);
  const [taskLeftovers, setTaskLeftovers] = useState<{ ref: string; sha: string } | undefined>();
  const [taskDiffStamp, setTaskDiffStamp] = useState<{ base: string; head: string } | null>(null);
  const [taskReviewBusy, setTaskReviewBusy] = useState(false);
  const [taskReviewError, setTaskReviewError] = useState("");
  const [selectedTaskChange, setSelectedTaskChange] = useState<{
    kind: string;
    label: string;
    detail: string;
    formerConsumers?: string[];
  } | null>(null);
  const activeTask = useRef(taskId);
  const taskIdentityEpoch = useRef(0);
  activeTask.current = taskId;
  const taskSide = route.context?.side ?? "after";
  const hasVerifiedLiveFiles = Boolean(
    taskComparison?.state === "available" &&
    taskComparison.publication?.liveFiles &&
    taskComparison.publication.base.base === taskComparison.publication.beforeCommit &&
    taskComparison.publication.base.head === taskComparison.publication.headCommit,
  );
  const returnToTaskFile = async (path: string) => {
    try {
      await api.getTask(pid, taskId);
      navigate({ name: "task", pid, taskId, view: "changes", file: path });
    } catch (error) {
      setTaskReviewError(
        error instanceof Error ? error.message : "Task access is no longer available",
      );
    }
  };
  const openAuthorizedPlanGoal = async (planId: string, goalId: string) => {
    try {
      const plan = await api.getPlan(pid, planId);
      if (!plan.goals.some((goal) => goal.id === goalId))
        throw new Error("Plan goal is no longer available");
      navigate({ name: "plans", pid, planId, goalId });
    } catch (error) {
      setTaskReviewError(
        error instanceof Error ? error.message : "Plan access is no longer available",
      );
    }
  };
  useEffect(() => {
    setKnownNodeLabels(new Map());
  }, [pid]);

  useEffect(() => {
    setTaskId(route.context?.task ?? "");
  }, [route.context?.task]);
  useEffect(() => {
    setTaskComparison((current) => (current && current.taskId !== taskId ? null : current));
    setTaskFiles([]);
    setTaskDiffStamp(null);
    setTaskIncludesUncommitted(false);
    setTaskDiffTruncated(false);
    setTaskReviewError("");
  }, [taskId]);
  useEffect(() => {
    const clearPrivateState = () => {
      taskIdentityEpoch.current += 1;
      activeTask.current = "";
      setTaskId("");
      setTasks([]);
      setTaskComparison(null);
      setTaskFiles([]);
      setTaskDiffStamp(null);
      setTaskIncludesUncommitted(false);
      setTaskDiffTruncated(false);
      setTaskLeftovers(undefined);
      setSelectedTaskChange(null);
      setTaskReviewBusy(false);
      setTaskReviewError("");
    };
    const unsubscribe = onTokenChange(clearPrivateState);
    return unsubscribe;
  }, []);
  useEffect(() => {
    setTaskId(route.context?.task ?? "");
    setTasks([]);
    setTaskComparison(null);
    setTaskFiles([]);
    setTaskDiffStamp(null);
    setTaskIncludesUncommitted(false);
    setTaskDiffTruncated(false);
    setTaskLeftovers(undefined);
    setSelectedTaskChange(null);
    setTaskReviewError("");
    let active = true;
    void api
      .listTasks(pid)
      .then((items) => {
        if (active) setTasks(items);
      })
      .catch(() => {
        if (active) setTasks([]);
      });
    return () => {
      active = false;
    };
  }, [pid, route.context?.task]);

  const loadTaskReview = useCallback(
    async (id: string) => {
      if (!id) return;
      const identityEpoch = taskIdentityEpoch.current;
      setTaskReviewBusy(true);
      setTaskReviewError("");
      try {
        const [comparison, diff] = await Promise.all([
          api.runPainter<TaskComparison>(pid, { action: "changes", taskId: id }),
          api.getTaskDiff(pid, id),
        ]);
        if (activeTask.current !== id || taskIdentityEpoch.current !== identityEpoch) return;
        setTaskComparison(comparison.result);
        setSelectedTaskChange(null);
        setTaskFiles(
          diff.files.map((file) => ({
            path: file.path,
            ...(file.oldPath ? { oldPath: file.oldPath } : {}),
          })),
        );
        setTaskIncludesUncommitted(Boolean(diff.includesUncommitted));
        setTaskDiffTruncated(diff.truncated);
        setTaskLeftovers(diff.leftovers);
        setTaskDiffStamp({ base: diff.base.sha, head: diff.head.sha });
      } catch (error) {
        if (activeTask.current === id && taskIdentityEpoch.current === identityEpoch)
          setTaskReviewError(error instanceof Error ? error.message : String(error));
      } finally {
        if (activeTask.current === id && taskIdentityEpoch.current === identityEpoch)
          setTaskReviewBusy(false);
      }
    },
    [pid],
  );

  const taskRecheck = useMemo(
    () => createTaskReviewCoalescer((id) => void loadTaskReview(id)),
    [loadTaskReview],
  );
  useEffect(() => {
    taskRecheck.activate(taskId);
    return () => taskRecheck.cancel();
  }, [taskId, taskRecheck]);
  useLive({
    onEvent: (event) => {
      if (event.project === pid && event.task === activeTask.current)
        taskRecheck.schedule(event.task);
    },
    onChanged: (project) => {
      if (!following || fixture || project !== pid) return;
      if (followTimer.current !== null) window.clearTimeout(followTimer.current);
      followTimer.current = window.setTimeout(() => {
        followTimer.current = null;
        void paint();
      }, 500);
    },
    onReconnect: () => {
      if (activeTask.current) taskRecheck.schedule(activeTask.current);
      if (following && !fixture) void paint();
    },
  });
  const [compareMode, setCompareMode] = useState(false);
  const [pairA, setPairA] = useState("");
  const [pairB, setPairB] = useState("");
  const [pairResult, setPairResult] = useState<PairResult | null>(null);
  const [searchTerm, setSearchTerm] = useState("");
  const [searchResult, setSearchResult] = useState<SearchResult | null>(null);
  const [searchError, setSearchError] = useState("");
  const [impactResult, setImpactResult] = useState<ImpactResult | null>(null);
  const [nodeRelations, setNodeRelations] = useState<{
    uses: NodeRelations | null;
    usedBy: NodeRelations | null;
  }>({ uses: null, usedBy: null });
  const [stale, setStale] = useState(false);
  const current = useRef({ pid, epoch: 0 });
  const requestControllers = useRef(new Set<AbortController>());
  const paintController = useRef<AbortController | null>(null);
  const followTimer = useRef<number | null>(null);
  const searchController = useRef<AbortController | null>(null);
  const activePublication = useRef<Stamp | null>(publication);
  activePublication.current = publication;
  const makeController = () => {
    const controller = new AbortController();
    requestControllers.current.add(controller);
    return controller;
  };
  const releaseController = (controller: AbortController) => {
    requestControllers.current.delete(controller);
  };
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const flowInstance = useRef<{
    fitView: (options: { padding: number }) => Promise<boolean>;
  } | null>(null);
  const selection = route.selection;
  const context = route.context;
  const toggleGroup = useCallback(
    (nodeId: string) => {
      const group = projection?.nodes.find((item) => item.id === nodeId);
      if (group?.synthetic === "overflow" && /^\d+ more/.test(group.label)) {
        setMode("files");
        setServicesOnly(false);
        return;
      }
      setExpandedGroups((current) => {
        const next = new Set(current);
        if (next.has(nodeId)) next.delete(nodeId);
        else next.add(nodeId);
        return next;
      });
    },
    [projection],
  );
  const hierarchy = useMemo(
    () => (projection ? visibleHierarchy(projection, expandedGroups) : null),
    [expandedGroups, projection],
  );
  const densityKey = `boof:painter:connections:${encodeURIComponent(pid)}`;
  const densityWasSaved = useRef<boolean | null>(null);
  const [connectionDensity, setConnectionDensity] = useState<"all" | "strongest" | "selected">(
    () => {
      try {
        const saved = window.localStorage.getItem(densityKey);
        densityWasSaved.current = saved !== null;
        return saved === "all" || saved === "strongest" || saved === "selected" ? saved : "all";
      } catch {
        return "all";
      }
    },
  );
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(densityKey);
      densityWasSaved.current = saved !== null;
      setConnectionDensity(
        saved === "all" || saved === "strongest" || saved === "selected" ? saved : "all",
      );
    } catch {
      densityWasSaved.current = false;
      setConnectionDensity("all");
    }
  }, [densityKey]);
  useEffect(() => {
    try {
      window.localStorage.setItem(densityKey, connectionDensity);
    } catch {
      // Storage can be disabled; the current page state still works.
    }
  }, [connectionDensity, densityKey]);
  const defaultDensitySet = useRef("");
  useEffect(() => {
    if (!hierarchy || defaultDensitySet.current === `${pid}:${mode}`) return;
    defaultDensitySet.current = `${pid}:${mode}`;
    if (hierarchy.bundles.length > 12) {
      try {
        if (!densityWasSaved.current) setConnectionDensity("strongest");
      } catch {
        if (!densityWasSaved.current) setConnectionDensity("strongest");
      }
    }
  }, [densityKey, hierarchy, mode, pid]);
  const strongest = useMemo(() => strongestConnections(hierarchy?.bundles ?? []), [hierarchy]);
  const densityBundles = useMemo(() => {
    const all = hierarchy?.bundles ?? [];
    if (connectionDensity === "all") return all;
    if (connectionDensity === "selected" && selection.kind === "node")
      return all.filter((edge) => edge.fromId === selection.id || edge.toId === selection.id);
    if (connectionDensity === "selected") return all;
    return strongest;
  }, [connectionDensity, hierarchy, selection, strongest]);
  const hiddenCount = (hierarchy?.bundles.length ?? 0) - densityBundles.length;
  useEffect(() => {
    if (selection.kind === "node") setConnectionDensity("selected");
  }, [selection]);
  useEffect(() => {
    searchController.current?.abort();
    searchController.current = null;
    setSearchResult(null);
    setSearchError("");
  }, [pid, publication?.id]);
  const resumeKey = `boof:painter:last-view:${pid}`;
  const atOverview =
    selection.kind === "overview" && !context?.inside && !(context?.trail?.length ?? 0);
  const [resumable, setResumable] = useState<Route | null>(null);
  useEffect(() => {
    // Session-scoped and per project: never carries another project's route or survives the tab.
    try {
      if (atOverview) {
        const saved = window.sessionStorage.getItem(resumeKey);
        setResumable(saved ? (JSON.parse(saved) as Route) : null);
      } else {
        window.sessionStorage.setItem(resumeKey, JSON.stringify({ ...route, pid }));
        setResumable(null);
      }
    } catch {
      setResumable(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resumeKey, atOverview, selection.kind, context?.inside, context?.trail?.join(",")]);
  const connectionsRef = useRef<HTMLElement | null>(null);
  const connectionDetailsRef = useRef<HTMLElement | null>(null);
  const lastEdgeTriggerRef = useRef<HTMLElement | null>(null);
  const restoreConnectionsFocus = useRef(false);

  useEffect(() => {
    if (selection.kind !== "overview") return;
    if (restoreConnectionsFocus.current || lastEdgeTriggerRef.current) {
      (lastEdgeTriggerRef.current?.isConnected
        ? lastEdgeTriggerRef.current
        : connectionsRef.current
      )?.focus();
    }
    restoreConnectionsFocus.current = false;
  }, [selection.kind]);

  useEffect(() => {
    if (selection.kind === "overview") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      restoreConnectionsFocus.current = true;
      navigate({ name: "painter", pid, selection: { kind: "overview" }, context });
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [context, navigate, pid, selection.kind]);

  useEffect(() => {
    if (selection.kind === "edge") {
      if (document.activeElement instanceof HTMLElement)
        lastEdgeTriggerRef.current = document.activeElement;
      connectionDetailsRef.current?.focus();
    }
  }, [
    selection.kind,
    selection.kind === "edge" ? selection.from : "",
    selection.kind === "edge" ? selection.to : "",
  ]);

  useEffect(() => {
    setPairA(selection.kind === "pair" ? selection.a : "");
    setPairB(selection.kind === "pair" ? selection.b : "");
    setPairResult(null);
    if (selection.kind !== "pair" || !publication) return;
    if (fixture) {
      const found = FIXTURE.projection.bundles.find(
        (bundle) => bundle.fromId === selection.a && bundle.toId === selection.b,
      );
      setPairResult({
        publication,
        answer: {
          a: selection.a,
          b: selection.b,
          forward: {
            direct: found
              ? [{ id: found.id, kind: "http", operationKey: "fixture connection", evidence: [] }]
              : [],
            paths: [],
            truncated: false,
          },
          reverse: { direct: [], paths: [], truncated: false },
          sharedResources: [],
        },
      });
      return;
    }
    const controller = makeController();
    let active = true;
    void api
      .runPainter<PairResult>(
        pid,
        { action: "pair", at: publication.id, a: selection.a, b: selection.b },
        controller.signal,
      )
      .then((response) => {
        if (active && response.result.publication.id === publication.id)
          setPairResult(response.result);
      })
      .catch(() => {
        if (active) setPairResult(null);
      });
    return () => {
      active = false;
      controller.abort();
      releaseController(controller);
    };
  }, [fixture, pid, publication?.id, selection]);

  useEffect(() => {
    setImpactResult(null);
    if (selection.kind !== "impact" || !publication) return;
    if (fixture) {
      setImpactResult({ publication, answer: { items: [], tests: [], truncated: false } });
      return;
    }
    const controller = makeController();
    let active = true;
    void api
      .runPainter<ImpactResult>(
        pid,
        { action: "impact", at: publication.id, nodeId: selection.id },
        controller.signal,
      )
      .then((response) => {
        if (active && response.result.publication.id === publication.id)
          setImpactResult(response.result);
      })
      .catch(() => {
        if (active) setImpactResult(null);
      });
    return () => {
      active = false;
      controller.abort();
      releaseController(controller);
    };
  }, [fixture, pid, publication?.id, selection]);

  const loadView = useCallback(
    async (stamp: Stamp, nextMode = mode, nextServices = servicesOnly) => {
      if (fixture) {
        setPublication(stamp);
        setProjection(fixtureProjection);
        setStatus("Map is ready · test fixture");
        return;
      }
      const requestId = ++current.current.epoch;
      const controller = makeController();
      try {
        const response = await api.runPainter<ViewResult>(
          pid,
          {
            action: "view",
            at: stamp.id,
            inside: context?.inside,
            mode: nextMode,
            servicesOnly: nextServices,
          },
          controller.signal,
        );
        if (current.current.pid !== pid || current.current.epoch !== requestId) return;
        if (response.result.publication.id !== stamp.id) return;
        setPublication(stamp);
        setProjection(response.result.projection);
        setStale(false);
        setStatus("Map is ready");
      } catch (error) {
        if (controller.signal.aborted || current.current.epoch !== requestId) return;
        setStale(true);
        setStatus(error instanceof Error ? error.message : "Map view is unavailable");
      }
      releaseController(controller);
    },
    [context?.inside, fixture, fixtureProjection, mode, pid, servicesOnly],
  );

  // The project-entry effect must not restart (aborting an in-flight Paint and clearing the map) when
  // only the view mode or drill context changes, so it reads the latest loader through a ref.
  const loadViewRef = useRef(loadView);
  loadViewRef.current = loadView;
  const publicationRef = useRef<Stamp | null>(null);
  publicationRef.current = publication;
  const drilledInside = context?.inside;
  const lastView = useRef({ inside: drilledInside, mode });
  useEffect(() => {
    if (lastView.current.inside === drilledInside && lastView.current.mode === mode) return;
    lastView.current = { inside: drilledInside, mode };
    if (!fixture && publicationRef.current) void loadViewRef.current(publicationRef.current);
  }, [drilledInside, fixture, mode]);
  useEffect(() => {
    for (const controller of requestControllers.current) controller.abort();
    requestControllers.current.clear();
    current.current = { pid, epoch: current.current.epoch + 1 };
    setPublication(null);
    setProjection(null);
    setOwnerEdits([]);
    setSavedPositions(new Map());
    setCanEdit(false);
    setCanRefresh(false);
    setNodeRelations({ uses: null, usedBy: null });
    setPairResult(null);
    setImpactResult(null);
    setSearchResult(null);
    setSearchError("");
    setStatus("Checking project access…");
    if (fixture) {
      setCanEdit(true);
      setCanRefresh(true);
      setPublication(FIXTURE.publication);
      setProjection(fixtureProjection);
      setStatus("Map is ready · test fixture");
      return;
    }
    const requestId = current.current.epoch;
    const controller = makeController();
    void api
      .runPainter<StatusResult>(pid, { action: "status" }, controller.signal)
      .then((response) => {
        if (
          controller.signal.aborted ||
          current.current.pid !== pid ||
          current.current.epoch !== requestId
        )
          return;
        const stamp = response.result.publication;
        setCanEdit(response.result.capabilities?.edit ?? false);
        setCanRefresh(response.result.capabilities?.refresh ?? false);
        const ownerState = response.result.ownerState;
        setRemovedTargets(new Set(response.result.removedTargets ?? []));
        if (ownerState) {
          setEditRevision(ownerState.revision);
          setOwnerEdits(ownerState.edits);
          setSavedPositions(
            new Map(
              ownerState.edits
                .filter((edit) => edit.x !== undefined && edit.y !== undefined)
                .map((edit) => [edit.target, { x: edit.x!, y: edit.y! }]),
            ),
          );
        }
        setPublication(stamp);
        if (stamp) void loadViewRef.current(stamp);
        else setStatus("No map yet · Paint now to build the first snapshot");
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted && current.current.epoch === requestId)
          setStatus(error instanceof Error ? error.message : "Map is unavailable");
      });
    return () => {
      controller.abort();
      releaseController(controller);
      current.current.epoch += 1;
    };
  }, [fixture, fixtureProjection, pid]);

  useEffect(() => {
    if (!hierarchy) return;
    const laidOut = layout(
      { nodes: hierarchy.nodes, bundles: densityBundles },
      savedPositions,
      toggleGroup,
    );
    setNodes(laidOut.nodes);
    setEdges(laidOut.edges);
  }, [densityBundles, hierarchy, savedPositions, setEdges, setNodes, toggleGroup]);

  const fitKey = `${pid}:${context?.inside ?? "project"}:${mode}:${servicesOnly}`;
  useEffect(() => {
    if (!hierarchy?.nodes.length) return;
    let secondFrame = 0;
    const firstFrame = requestAnimationFrame(() => {
      secondFrame = requestAnimationFrame(() => {
        void flowInstance.current?.fitView({ padding: 0.18 });
      });
    });
    return () => {
      cancelAnimationFrame(firstFrame);
      cancelAnimationFrame(secondFrame);
    };
  }, [fitKey, hierarchy?.nodes.length]);

  useEffect(() => {
    if (!projection) return;
    setKnownNodeLabels((previous) => {
      const next = new Map(previous);
      for (const node of projection.nodes) next.set(node.id, node.label);
      return next;
    });
  }, [projection]);

  useEffect(() => {
    setExpandedGroups(new Set());
  }, [mode, context?.inside]);

  useEffect(() => {
    const listener = (event: Event) => {
      const bundle = (event as CustomEvent<Bundle>).detail;
      navigate({
        name: "painter",
        pid,
        selection: { kind: "edge", from: bundle.fromId, to: bundle.toId },
        context: { ...context, at: publication?.id, view: mode },
      });
    };
    window.addEventListener("painter-open-edge", listener);
    return () => window.removeEventListener("painter-open-edge", listener);
  }, [context, mode, navigate, pid, publication?.id]);

  const selectedBundle = useMemo(
    () =>
      projection?.bundles.find(
        (item) =>
          selection.kind === "edge" && item.fromId === selection.from && item.toId === selection.to,
      ) ??
      (selection.kind === "edge"
        ? {
            id: `${selection.from}->${selection.to}`,
            fromId: selection.from,
            toId: selection.to,
            relationIds: [],
            relationCount: 0,
            operationCount: 0,
            siteCount: 0,
            channelCounts: {},
          }
        : undefined),
    [projection, selection],
  );
  useEffect(() => {
    setEdgeDetail(null);
    setSelectedOperation("");
    if (!selectedBundle || !publication || fixture) return;
    const requestId = ++current.current.epoch;
    const controller = makeController();
    void api
      .runPainter<ConnectionResult>(
        pid,
        {
          action: "connection",
          at: publication.id,
          fromId: selectedBundle.fromId,
          toId: selectedBundle.toId,
        },
        controller.signal,
      )
      .then((response) => {
        if (!controller.signal.aborted && current.current.epoch === requestId)
          setEdgeDetail(response.result);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted && current.current.epoch === requestId)
          setEdgeDetail({
            gaps: [error instanceof Error ? error.message : "Connection details unavailable"],
          });
      });
    return () => {
      controller.abort();
      releaseController(controller);
    };
  }, [fixture, pid, publication?.id, selectedBundle]);

  const activeOperationId =
    edgeDetail?.items?.find((item) => item.id === selectedOperation)?.id ??
    edgeDetail?.items?.[0]?.id;
  useEffect(() => {
    setEdgeImpact(null);
    if (!selectedBundle || !publication || fixture || !activeOperationId) return;
    const controller = makeController();
    let active = true;
    void api
      .runPainter<ImpactResult>(
        pid,
        { action: "impact", at: publication.id, relationId: activeOperationId },
        controller.signal,
      )
      .then((response) => {
        if (active && response.result.publication.id === publication.id)
          setEdgeImpact(response.result);
      })
      .catch(() => {
        if (active) setEdgeImpact(null);
      });
    return () => {
      active = false;
      controller.abort();
      releaseController(controller);
    };
  }, [activeOperationId, fixture, pid, publication?.id, selectedBundle]);

  useEffect(() => {
    if (!following || fixture) return;
    let active = true;
    const controller = makeController();
    const timer = window.setInterval(() => {
      void api
        .runPainter<StatusResult>(pid, { action: "status" }, controller.signal)
        .then((response) => {
          if (
            !active ||
            !response.result.publication ||
            response.result.publication.id === publication?.id
          )
            return;
          void loadView(response.result.publication);
        })
        .catch(() => undefined);
    }, 2500);
    return () => {
      active = false;
      controller.abort();
      releaseController(controller);
      window.clearInterval(timer);
    };
  }, [fixture, following, loadView, pid, publication?.id]);

  useEffect(() => {
    if (following) return;
    if (followTimer.current !== null) window.clearTimeout(followTimer.current);
    followTimer.current = null;
  }, [following]);

  useEffect(
    () => () => {
      if (followTimer.current !== null) window.clearTimeout(followTimer.current);
      paintController.current?.abort();
    },
    [],
  );

  const paint = async () => {
    if (fixture) {
      setStatus("Map is ready · test fixture");
      return;
    }
    const requestId = ++current.current.epoch;
    const controller = makeController();
    paintController.current = controller;
    setBusy(true);
    setStatus("Painting project…");
    try {
      const response = await api.runPainter<StatusResult>(
        pid,
        { action: "paint", mode: "rebuild" },
        controller.signal,
      );
      if (current.current.pid !== pid || current.current.epoch !== requestId) return;
      const stamp = response.result.publication;
      if (stamp) await loadViewRef.current(stamp);
    } catch (error) {
      if (controller.signal.aborted) {
        if (current.current.epoch === requestId)
          setStatus("Paint cancelled · last map remains available");
      } else if (current.current.epoch === requestId)
        setStatus(
          error instanceof Error
            ? error.message
            : "Paint failed; the last complete map is still shown",
        );
    } finally {
      releaseController(controller);
      const currentPaint = paintController.current === controller;
      if (currentPaint) {
        paintController.current = null;
        setBusy(false);
      }
    }
  };

  const cancelPaint = () => {
    if (!paintController.current) return;
    current.current.epoch += 1;
    paintController.current.abort();
    paintController.current = null;
    setBusy(false);
    setStatus("Paint cancelled · last map remains available");
  };

  const openNode = (nodeId: string, knownKind?: string) =>
    (() => {
      const node = projection?.nodes.find((item) => item.id === nodeId);
      if ((knownKind ?? node?.kind) === "package") {
        navigate({
          name: "painter",
          pid,
          selection: { kind: "overview" },
          context: {
            ...context,
            inside: nodeId,
            trail: [...(context?.trail ?? []), nodeId],
            at: publication?.id,
            view: "systems",
          },
        });
        return;
      }
      navigate({
        name: "painter",
        pid,
        selection: { kind: "node", id: nodeId },
        context: { ...context, at: publication?.id, view: mode },
      });
    })();
  const selectedNode =
    selection.kind === "node"
      ? projection?.nodes.find((item) => item.id === selection.id)
      : undefined;
  const selectedNodeEdit = selectedNode
    ? ownerEdits.find(
        (edit) => edit.target === selectedNode.id && edit.scope === (context?.inside ?? "project"),
      )
    : undefined;
  useEffect(() => {
    if (!selectedNode) return;
    setNote(selectedNodeEdit?.note ?? "");
  }, [selectedNodeEdit?.note, selectedNode?.id]);
  useEffect(() => {
    setNodeRelations({ uses: null, usedBy: null });
    if (!selectedNode || !publication || fixture) return;
    const controller = makeController();
    let active = true;
    const load = (section: "uses" | "usedBy") =>
      api
        .runPainter<NodeRelations>(
          pid,
          {
            action: "node",
            at: publication.id,
            nodeId: selectedNode.id,
            section,
          },
          controller.signal,
        )
        .then((response) => {
          if (active) setNodeRelations((previous) => ({ ...previous, [section]: response.result }));
        })
        .catch(() => undefined);
    void Promise.all([load("uses"), load("usedBy")]);
    return () => {
      active = false;
      controller.abort();
      releaseController(controller);
    };
  }, [fixture, pid, publication?.id, selectedNode?.id]);
  const saveEdit = async (target: string, patch: Record<string, unknown>) => {
    if (fixture || !publication || !target.startsWith("n_")) return;
    setEditError("");
    try {
      const response = await api.runPainter<{ state: OwnerState }>(pid, {
        action: "save",
        at: publication.id,
        expectedRevision: editRevision,
        patch: { scope: context?.inside ?? "project", target, ...patch },
      });
      setEditRevision(response.result.state.revision);
      setOwnerEdits(response.result.state.edits);
      setEditError("");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not save this edit";
      setEditError(message);
    }
  };
  const reloadOwnerEdits = async () => {
    try {
      const response = await api.runPainter<StatusResult>(pid, { action: "status" });
      const state = response.result.ownerState;
      if (!state) throw new Error("Saved edits are unavailable");
      setEditRevision(state.revision);
      setOwnerEdits(state.edits);
      setRemovedTargets(new Set(response.result.removedTargets ?? []));
      setSavedPositions(
        new Map(
          state.edits
            .filter((edit) => edit.x !== undefined && edit.y !== undefined)
            .map((edit) => [edit.target, { x: edit.x!, y: edit.y! }]),
        ),
      );
      setEditError("");
    } catch (error) {
      setEditError(error instanceof Error ? error.message : "Saved edits are unavailable");
    }
  };
  const reattachEdit = async (from: string, to: string) => {
    if (!publication || fixture) return;
    setEditError("");
    try {
      const response = await api.runPainter<{ state: OwnerState; undo: ReattachUndo }>(pid, {
        action: "reattach",
        at: publication.id,
        expectedRevision: editRevision,
        from,
        to,
      });
      setEditRevision(response.result.state.revision);
      setOwnerEdits(response.result.state.edits);
      setReattachUndo(response.result.undo);
      setRemovedTargets((current) => new Set([...current].filter((id) => id !== from)));
    } catch (error) {
      setEditError(error instanceof Error ? error.message : "Could not reattach this edit");
    }
  };
  const undoReattach = async () => {
    if (!publication || !reattachUndo) return;
    try {
      const response = await api.runPainter<{ state: OwnerState }>(pid, {
        action: "undoReattach",
        at: publication.id,
        expectedRevision: editRevision,
        undo: reattachUndo,
      });
      setEditRevision(response.result.state.revision);
      setOwnerEdits(response.result.state.edits);
      setReattachUndo(null);
      setRemovedTargets((current) => new Set([...current, reattachUndo.from]));
    } catch (error) {
      setEditError(error instanceof Error ? error.message : "Could not undo reattachment");
    }
  };
  const toggleFollow = async () => {
    if (followBusy) return;
    if (fixture) {
      setFollowing((value) => !value);
      return;
    }
    setFollowBusy(true);
    try {
      const next = !following;
      const response = await api.runPainter<{ following: boolean }>(pid, {
        action: "follow",
        enabled: next,
      });
      setFollowing(response.result.following);
      setStatus(response.result.following ? "Following checkout saves" : "Follow saves stopped");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Follow saves is unavailable");
      setFollowing(false);
    } finally {
      setFollowBusy(false);
    }
  };
  const showEvidence = async (id: string) => {
    if (fixture || !publication) return;
    setEvidence(null);
    try {
      const response = await api.runPainter<EvidenceResult>(pid, {
        action: "evidence",
        at: publication.id,
        evidenceId: id,
      });
      setEvidence(response.result);
    } catch (error) {
      setEvidence({
        evidence: {
          path: "",
          start: [0, 0],
          end: [0, 0],
          rule: "unavailable",
          role: error instanceof Error ? error.message : "Evidence unavailable",
        },
      });
    }
  };
  const runSearch = async () => {
    setSearchError("");
    setSearchResult(null);
    const term = searchTerm.trim();
    if (!term) return;
    if (fixture) {
      const items = (projection?.nodes ?? [])
        .filter((node) => node.label.toLocaleLowerCase().includes(term.toLocaleLowerCase()))
        .map((node) => ({ nodeId: node.id, label: node.label, path: node.label, field: "name" }));
      setSearchResult({ publication: publication!, items, total: items.length, truncated: false });
      return;
    }
    if (!publication) return;
    searchController.current?.abort();
    const controller = makeController();
    searchController.current = controller;
    try {
      const response = await api.runPainter<SearchResult>(
        pid,
        { action: "search", at: publication.id, term },
        controller.signal,
      );
      if (
        !controller.signal.aborted &&
        activePublication.current?.id === publication.id &&
        response.result.publication.id === publication.id
      )
        setSearchResult(response.result);
    } catch (error) {
      if (!controller.signal.aborted)
        setSearchError(error instanceof Error ? error.message : "Search failed");
    } finally {
      releaseController(controller);
      if (searchController.current === controller) searchController.current = null;
    }
  };

  const choosePairEndpoint = (nodeId: string) => {
    if (!pairA || pairB) {
      setPairA(nodeId);
      setPairB("");
    } else if (nodeId !== pairA) {
      setPairB(nodeId);
    }
    setCompareMode(true);
  };

  return (
    <div
      className="flex w-full min-w-0 gap-4"
      style={{ flexDirection: "column" }}
      data-testid="painter-page"
    >
      <a
        className="painter-skip-link focus-ring"
        href="#painter-connections"
        onClick={(event) => {
          event.preventDefault();
          const target = document.getElementById("painter-connections");
          target?.scrollIntoView({ block: "start" });
          target?.focus();
        }}
      >
        Skip to connections
      </a>
      <ProjectPageSwitcher pid={pid} current="painter" />
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="m-0 text-[length:var(--text-page)] font-semibold">Painter</h1>
          <p className="mt-1 mb-0 text-[length:var(--text-row)] text-ink-muted">Project diagram</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span role="status" className="text-[length:var(--text-meta)] text-ink-muted">
            {status}
          </span>
          <button
            type="button"
            className="focus-ring rounded-lg border border-line bg-surface px-3 py-2"
            aria-pressed={following}
            disabled={!canRefresh || followBusy}
            onClick={() => void toggleFollow()}
          >
            {following ? "Follow saves on" : "Follow saves"}
          </button>
          <button
            type="button"
            disabled={busy || !canRefresh}
            className="focus-ring rounded-lg border border-line bg-surface px-3 py-2"
            onClick={() => void paint()}
          >
            {busy ? "Painting…" : "Paint now"}
          </button>
          {busy && (
            <button
              type="button"
              className="focus-ring rounded-lg border border-line bg-surface px-3 py-2"
              onClick={cancelPaint}
            >
              Cancel paint
            </button>
          )}
        </div>
      </header>
      {stale && (
        <p role="alert" className="m-0 rounded-lg border border-line p-3">
          The latest request failed. The last complete map remains available.
        </p>
      )}
      <section aria-label="Task changes" className="rounded-xl border border-line bg-surface p-3">
        <div className="flex flex-wrap items-end gap-2">
          <label className="min-w-52 flex-1 text-sm font-medium" htmlFor="painter-task-source">
            Task source
            <select
              id="painter-task-source"
              value={taskId}
              className="mt-1 block w-full rounded-md border border-line bg-page px-2 py-2"
              onChange={(event) => {
                const id = event.target.value;
                setTaskId(id);
                setTaskComparison(null);
                setTaskFiles([]);
                setTaskDiffStamp(null);
                setTaskReviewError("");
                if (id)
                  navigate({
                    name: "painter",
                    pid,
                    selection: route.selection,
                    context: { ...route.context, task: id, side: "after" },
                  });
              }}
            >
              <option value="">Choose a task</option>
              {tasks.map((task) => (
                <option key={task.frontmatter.id} value={task.frontmatter.id}>
                  {task.frontmatter.title} · {task.frontmatter.status}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            disabled={!taskId || taskReviewBusy}
            className="focus-ring rounded-lg border border-line px-3 py-2"
            onClick={() => void loadTaskReview(taskId)}
          >
            {taskReviewBusy ? "Checking task…" : "Map changes"}
          </button>
          {taskId && (
            <>
              <button
                type="button"
                aria-pressed={(route.context?.side ?? "after") === "before"}
                className="focus-ring rounded-lg border border-line px-3 py-2"
                onClick={() =>
                  navigate({
                    name: "painter",
                    pid,
                    selection: route.selection,
                    context: { ...route.context, task: taskId, side: "before" },
                  })
                }
              >
                Before
              </button>
              <button
                type="button"
                aria-pressed={(route.context?.side ?? "after") === "after"}
                className="focus-ring rounded-lg border border-line px-3 py-2"
                onClick={() =>
                  navigate({
                    name: "painter",
                    pid,
                    selection: route.selection,
                    context: { ...route.context, task: taskId, side: "after" },
                  })
                }
              >
                After
              </button>
              <button
                type="button"
                className="focus-ring rounded-lg border border-line px-3 py-2"
                onClick={() => navigate({ name: "task", pid, taskId, view: "changes" })}
              >
                Back to task Changes
              </button>
              {tasks.find((task) => task.frontmatter.id === taskId)?.frontmatter.planRef &&
                (() => {
                  const ref = tasks.find((task) => task.frontmatter.id === taskId)!.frontmatter
                    .planRef!;
                  return (
                    <button
                      type="button"
                      className="focus-ring rounded-lg border border-line px-3 py-2"
                      onClick={() => void openAuthorizedPlanGoal(ref.planId, ref.goalId)}
                    >
                      Plan goal · {ref.goalId}
                    </button>
                  );
                })()}
            </>
          )}
        </div>
        {taskReviewError && (
          <p role="alert" className="mb-0 mt-2 text-failed">
            {taskReviewError}
          </p>
        )}
        {taskComparison?.state === "unavailable" && (
          <p role="status" className="mb-0 mt-2 text-ink-muted">
            Task comparison unavailable ({taskComparison.reason ?? "source-unavailable"}). The
            regular Changes view remains available.
          </p>
        )}
        {taskComparison?.state === "available" && taskComparison.publication && (
          <div className="mt-3">
            <p className="m-0 text-[length:var(--text-meta)]">
              {taskComparison.publication.base.provenance === "task-log-ancestry-checked"
                ? "Task log · ancestry checked"
                : "Estimated from merge base"}
              {" · "}
              {tasks.find((task) => task.frontmatter.id === taskId)?.branch ??
                `boof-runner/${taskId}`}
              {" · "}base{" "}
              <code title={taskComparison.publication.beforeCommit}>
                {taskComparison.publication.beforeCommit.slice(0, 12)}
              </code>
              {" → "}head{" "}
              <code title={taskComparison.publication.headCommit}>
                {taskComparison.publication.headCommit.slice(0, 12)}
              </code>
            </p>
            <p className="mb-2 mt-1 text-[length:var(--text-meta)] text-ink-muted">
              {taskComparison.publication.delta.added.length} added ·{" "}
              {taskComparison.publication.delta.removed.length} removed ·{" "}
              {taskComparison.publication.delta.changed.length} changed ·{" "}
              {taskComparison.publication.delta.indeterminate.length} indeterminate
            </p>
            {hasVerifiedLiveFiles && taskComparison.publication.liveFiles ? (
              <section
                aria-label="Live task files"
                className="my-2 rounded-lg border border-accent-brand/40 p-2"
              >
                <h3 className="m-0 text-sm font-semibold">Live touched files · verified source</h3>
                <p className="mb-1 mt-1 text-xs text-ink-muted">
                  Worktree metadata matched base{" "}
                  {taskComparison.publication.beforeCommit.slice(0, 12)} and head{" "}
                  {taskComparison.publication.headCommit.slice(0, 12)} · observed{" "}
                  {taskComparison.publication.liveFiles.observedAt}.
                </p>
                {taskComparison.publication.liveFiles.files.length === 0 ? (
                  <p className="m-0 text-xs text-ink-muted">No live files were reported.</p>
                ) : (
                  <ul className="m-0 list-none p-0 text-xs">
                    {taskComparison.publication.liveFiles.files.map((file) => (
                      <li key={`${file.oldPath ?? ""}:${file.path}`} className="font-mono">
                        {file.oldPath ? `${file.oldPath} → ` : ""}
                        {file.path} · {file.status}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            ) : (
              <p role="status" className="my-2 text-xs text-ink-muted">
                Live worktree file markers are unavailable for this comparison.
              </p>
            )}
            {taskDiffStamp &&
              (taskDiffStamp.base !== taskComparison.publication.beforeCommit ||
                taskDiffStamp.head !== taskComparison.publication.headCommit) && (
                <p role="status" className="my-2 rounded-lg bg-accent-brand/10 px-3 py-2 text-sm">
                  Changes uses a different base or head from this committed map comparison. Its file
                  list is not overlaid here. Open task Changes to inspect the diff.
                </p>
              )}
            <div className="grid gap-3 sm:grid-cols-2">
              {(taskSide === "before"
                ? (["removed", "changed"] as const)
                : (["added", "changed"] as const)
              ).map((kind) => {
                const items = taskComparison.publication!.delta[kind];
                return (
                  <section
                    key={kind}
                    aria-label={`${kind} interactions`}
                    className="rounded-lg border border-line p-2"
                  >
                    <h3 className="m-0 capitalize text-sm font-semibold">{kind} interactions</h3>
                    {items.length === 0 ? (
                      <p className="mb-0 mt-1 text-xs text-ink-muted">None</p>
                    ) : (
                      <ul className="m-0 mt-1 list-none p-0">
                        {items.map((item, index) => {
                          const record = "before" in item ? item[taskSide] : item;
                          const label =
                            record.label ??
                            (record.from && record.to
                              ? `${record.from} → ${record.to}`
                              : (record.operationKey ??
                                record.id ??
                                `${kind} interaction ${index + 1}`));
                          const key = `${kind}:${record.id ?? index}`;
                          const detail =
                            "before" in item
                              ? `Before: ${item.before.from ?? "?"} → ${item.before.to ?? "?"} · After: ${item.after.from ?? "?"} → ${item.after.to ?? "?"} · Fields: ${item.fields.join(", ")}`
                              : `${record.kind ?? "relationship"}${record.operationKey ? ` · ${record.operationKey}` : ""}${record.from && record.to ? ` · ${record.from} → ${record.to}` : ""}`;
                          return (
                            <li key={key}>
                              <button
                                type="button"
                                className="w-full truncate py-1 text-left text-xs underline"
                                onClick={() =>
                                  setSelectedTaskChange({
                                    kind,
                                    label,
                                    detail,
                                    formerConsumers:
                                      kind === "removed"
                                        ? [
                                            ...new Set(
                                              Object.values(
                                                taskComparison.publication!.delta.formerConsumers ??
                                                  {},
                                              ).flat(),
                                            ),
                                          ]
                                        : undefined,
                                  })
                                }
                              >
                                {label}
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </section>
                );
              })}
            </div>
            {selectedTaskChange && (
              <p role="status" className="mb-0 mt-2 text-sm">
                <strong>
                  {selectedTaskChange.kind} · {selectedTaskChange.label}
                </strong>
                <br />
                {selectedTaskChange.detail}. Semantic comparison excludes live patch text.
                {selectedTaskChange.formerConsumers &&
                  selectedTaskChange.formerConsumers.length > 0 && (
                    <>
                      <br />
                      Previously recorded consumers on the before side:{" "}
                      {selectedTaskChange.formerConsumers.join(", ")}.
                    </>
                  )}
              </p>
            )}
            {taskIncludesUncommitted && (
              <p className="my-2 rounded-lg bg-accent-brand/10 px-3 py-2 text-sm">
                The combined Task Changes file list includes uncommitted edits. They remain file
                markers only and are excluded from the committed relationship comparison.
              </p>
            )}
            {taskDiffTruncated && (
              <p role="status" className="my-2 text-xs text-ink-muted">
                The patch is truncated or loaded per file. The verified file list remains available
                in Changes.
              </p>
            )}
            {taskLeftovers && (
              <p className="my-2 rounded-lg bg-accent-brand/10 px-3 py-2 text-sm">
                Task Changes reports saved work on separate leftovers branch{" "}
                <code>{taskLeftovers.ref}</code>. It is excluded from this comparison.
              </p>
            )}
            {taskFiles.length > 0 &&
              taskDiffStamp?.base === taskComparison.publication.beforeCommit &&
              taskDiffStamp.head === taskComparison.publication.headCommit && (
                <ul aria-label="Task changed files" className="m-0 list-none p-0 text-sm">
                  {taskFiles.map((file) => (
                    <li
                      key={`${file.oldPath ?? ""}:${file.path}`}
                      className="flex flex-wrap gap-2 border-t border-line py-1.5"
                    >
                      <span className="font-mono">
                        {file.oldPath ? `${file.oldPath} → ` : ""}
                        {file.path}
                      </span>
                      <button
                        type="button"
                        className="ml-auto text-accent-brand underline"
                        onClick={() => void returnToTaskFile(file.path)}
                      >
                        Open file in Changes
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            <p className="mb-0 mt-2 text-[length:var(--text-meta)] text-ink-muted">
              Verified task Changes file list. Live files are not treated as recomputed
              relationships.
            </p>
          </div>
        )}
      </section>
      <div
        className="painter-map-controls flex w-full min-w-0 items-center gap-2"
        aria-label="Map controls"
      >
        <button
          type="button"
          aria-pressed={compareMode}
          className="focus-ring rounded-lg border border-line bg-surface px-3 py-2"
          onClick={() => {
            setCompareMode((value) => !value);
            setPairA("");
            setPairB("");
          }}
        >
          Compare
        </button>
        {(["systems", "packages", "files"] as const).map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={mode === value}
            className="focus-ring rounded-lg border border-line bg-surface px-3 py-2 capitalize"
            onClick={() => {
              setMode(value);
              if (publication) void loadView(publication, value, servicesOnly);
            }}
          >
            {value === "files" ? "Files index" : value === "packages" ? "Packages" : "Systems"}
          </button>
        ))}
        <button
          type="button"
          aria-pressed={servicesOnly}
          className="focus-ring rounded-lg border border-line bg-surface px-3 py-2"
          onClick={() => {
            const next = !servicesOnly;
            setServicesOnly(next);
            if (publication) void loadView(publication, mode, next);
          }}
        >
          Services only
        </button>
        <button
          type="button"
          className="focus-ring rounded-lg border border-line bg-surface px-3 py-2"
          onClick={() =>
            navigate({
              name: "painter",
              pid,
              selection: { kind: "overview" },
              context: { ...context, inside: undefined, trail: [] },
            })
          }
        >
          Project
        </button>
        {resumable && resumable.name === "painter" && resumable.pid === pid ? (
          <button
            type="button"
            className="focus-ring rounded-lg border border-line bg-surface px-3 py-2"
            onClick={() => navigate(resumable)}
          >
            Resume last view
          </button>
        ) : null}
        {context?.inside && (
          <button
            type="button"
            className="focus-ring rounded-lg border border-line bg-surface px-3 py-2"
            onClick={() => {
              const parentTrail = (context.trail ?? []).slice(0, -1);
              const returnedSelection = context.inside!;
              navigate({
                name: "painter",
                pid,
                selection: { kind: "node", id: returnedSelection },
                context: { ...context, inside: parentTrail.at(-1), trail: parentTrail },
              });
            }}
          >
            Back
          </button>
        )}
        {context?.trail?.length ? (
          <nav aria-label="Map breadcrumb" className="flex flex-wrap items-center gap-1 text-sm">
            <button
              type="button"
              className="focus-ring rounded px-2 py-1 underline"
              onClick={() =>
                navigate({
                  name: "painter",
                  pid,
                  selection: { kind: "overview" },
                  context: { ...context, inside: undefined, trail: [] },
                })
              }
            >
              Project
            </button>
            {context.trail.map((id, index) => (
              <span key={`${id}-${index}`} className="flex items-center gap-1">
                <span aria-hidden="true">›</span>
                {index === context.trail!.length - 1 ? (
                  <span aria-current="page">
                    {knownNodeLabels.get(id) ??
                      hierarchy?.groups.find((node) => node.id === id)?.label ??
                      projection?.nodes.find((node) => node.id === id)?.label ??
                      id}
                  </span>
                ) : (
                  <button
                    type="button"
                    className="focus-ring rounded px-2 py-1 underline"
                    onClick={() => {
                      const nextTrail = context.trail!.slice(0, index + 1);
                      navigate({
                        name: "painter",
                        pid,
                        selection: { kind: "overview" },
                        context: { ...context, inside: id, trail: nextTrail },
                      });
                    }}
                  >
                    {knownNodeLabels.get(id) ??
                      hierarchy?.groups.find((node) => node.id === id)?.label ??
                      projection?.nodes.find((node) => node.id === id)?.label ??
                      id}
                  </button>
                )}
              </span>
            ))}
          </nav>
        ) : null}
        {selectedNode && (
          <span className="text-[length:var(--text-meta)] text-ink-muted">
            {selectedNode.label}
          </span>
        )}
      </div>
      <section
        aria-label="Map legend"
        className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-ink-muted"
      >
        <span className="font-medium text-ink">How to read:</span>
        <span>Arrow = depends on / calls</span>
        <span>Dashed arrow = static-only evidence</span>
        <span>Package · application · service · file</span>
      </section>
      <section
        className="grid gap-3 rounded-xl border border-line bg-surface p-3 lg:grid-cols-[minmax(240px,1fr)_minmax(280px,1fr)]"
        aria-label="Search and compare"
      >
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void runSearch();
          }}
        >
          <label className="min-w-0 flex-1 text-sm font-medium" htmlFor="painter-search">
            Search this snapshot
            <input
              id="painter-search"
              value={searchTerm}
              onChange={(event) => setSearchTerm(event.target.value)}
              className="mt-1 block w-full rounded-lg border border-line bg-page px-3 py-2"
              maxLength={256}
              placeholder="Name, path, symbol, route or operation"
            />
          </label>
          <button
            type="submit"
            className="focus-ring min-h-11 rounded-lg border border-line px-3 py-2"
          >
            Search
          </button>
        </form>
        <div className="min-w-0">
          {compareMode ? (
            <div className="space-y-2">
              <p className="m-0 text-sm text-ink-muted">
                Choose A and B from the visible nodes. The pair keeps both identities when swapped.
              </p>
              <div className="flex flex-wrap gap-2">
                <label className="text-sm">
                  A
                  <select
                    aria-label="Compare endpoint A"
                    value={pairA}
                    onChange={(event) => setPairA(event.target.value)}
                    className="ml-2 min-h-11 max-w-48 rounded border border-line bg-page px-2"
                  >
                    <option value="">Choose A</option>
                    {projection?.nodes.map((node) => (
                      <option key={node.id} value={node.id}>
                        {node.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-sm">
                  B
                  <select
                    aria-label="Compare endpoint B"
                    value={pairB}
                    onChange={(event) => setPairB(event.target.value)}
                    className="ml-2 min-h-11 max-w-48 rounded border border-line bg-page px-2"
                  >
                    <option value="">Choose B</option>
                    {projection?.nodes
                      .filter((node) => node.id !== pairA)
                      .map((node) => (
                        <option key={node.id} value={node.id}>
                          {node.label}
                        </option>
                      ))}
                  </select>
                </label>
                <button
                  type="button"
                  disabled={!pairA || !pairB || pairA === pairB}
                  className="focus-ring min-h-11 rounded-lg border border-line px-3 py-2 disabled:opacity-50"
                  onClick={() =>
                    navigate({
                      name: "painter",
                      pid,
                      selection: { kind: "pair", a: pairA, b: pairB },
                      context: { ...context, at: publication?.id, view: mode },
                    })
                  }
                >
                  Compare pair
                </button>
              </div>
            </div>
          ) : (
            <p className="m-0 text-sm text-ink-muted">
              Use Compare to select two nodes or open a saved pair route.
            </p>
          )}
        </div>
        {(searchResult || searchError) && (
          <div className="lg:col-span-2" aria-live="polite">
            {searchError && (
              <p role="alert" className="m-0">
                {searchError}
              </p>
            )}
            {searchResult && (
              <>
                <p className="m-0 text-sm">
                  {searchResult.total
                    ? `${searchResult.total} search result${searchResult.total === 1 ? "" : "s"}`
                    : "No results in this snapshot"}
                  {searchResult.truncated ? " · results capped" : ""}
                </p>
                <ul className="m-0 mt-2 flex flex-wrap gap-2 list-none p-0">
                  {searchResult.items.map((item) => (
                    <li key={item.nodeId}>
                      <button
                        type="button"
                        className="focus-ring rounded border border-line px-3 py-2 text-left"
                        onClick={() => openNode(item.nodeId)}
                      >
                        {item.label}
                        <span className="block text-xs text-ink-muted">
                          {item.path} · {item.field}
                        </span>
                      </button>
                      {compareMode && (
                        <div className="mt-1 flex gap-2">
                          <button
                            type="button"
                            className="focus-ring rounded border border-line px-2 py-1 text-xs"
                            onClick={() => choosePairEndpoint(item.nodeId)}
                          >
                            Use as A
                          </button>
                          <button
                            type="button"
                            className="focus-ring rounded border border-line px-2 py-1 text-xs"
                            disabled={item.nodeId === pairA}
                            onClick={() => {
                              if (!pairA || pairA === item.nodeId) {
                                setPairA("");
                              }
                              setPairB(item.nodeId);
                              setCompareMode(true);
                            }}
                          >
                            Use as B
                          </button>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        )}
      </section>
      <div
        className={`grid w-full min-w-0 gap-3 ${selection.kind === "overview" ? "xl:grid-cols-1" : "xl:grid-cols-[minmax(0,1fr)_360px]"}`}
        style={{ width: "100%" }}
      >
        <section
          aria-label="Project map"
          style={{
            position: "relative",
            width: "100%",
            height: "min(68vh, 760px)",
            minHeight: 560,
          }}
          className="min-w-0 overflow-hidden rounded-xl border border-line bg-page"
        >
          {nodes.length ? (
            <ReactFlow
              onInit={(instance) => {
                flowInstance.current = instance;
                requestAnimationFrame(() =>
                  requestAnimationFrame(() => void instance.fitView({ padding: 0.18 })),
                );
              }}
              style={{ width: "100%", height: "100%" }}
              nodes={nodes}
              edges={edges}
              nodeTypes={nodeTypes}
              edgeTypes={edgeTypes}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onNodeMouseEnter={(_, node) => {
                const linked = new Set([
                  node.id,
                  ...(hierarchy?.bundles ?? [])
                    .filter((edge) => edge.fromId === node.id || edge.toId === node.id)
                    .flatMap((edge) => [edge.fromId, edge.toId]),
                ]);
                setNodes((current) =>
                  current.map((item) => ({
                    ...item,
                    style: {
                      ...item.style,
                      opacity: linked.has(item.id) ? 1 : 0.2,
                      transition: "opacity 120ms",
                    },
                  })),
                );
                setEdges((current) =>
                  current.map((edge) => ({
                    ...edge,
                    style: {
                      ...edge.style,
                      opacity: edge.source === node.id || edge.target === node.id ? 1 : 0.2,
                    },
                  })),
                );
              }}
              onNodeMouseLeave={() => {
                setNodes((current) =>
                  current.map((item) => ({ ...item, style: { ...item.style, opacity: 1 } })),
                );
                setEdges((current) =>
                  current.map((edge) => ({ ...edge, style: { ...edge.style, opacity: 1 } })),
                );
              }}
              onEdgeMouseEnter={(_, edge) => {
                setEdges((current) =>
                  current.map((item) => ({
                    ...item,
                    data: item.id === edge.id ? { ...item.data, showLabel: true } : item.data,
                    style: { ...item.style, opacity: item.id === edge.id ? 1 : 0.2 },
                  })),
                );
                setNodes((current) =>
                  current.map((item) => ({
                    ...item,
                    style: {
                      ...item.style,
                      opacity: item.id === edge.source || item.id === edge.target ? 1 : 0.2,
                    },
                  })),
                );
              }}
              onEdgeMouseLeave={() => {
                setNodes((current) =>
                  current.map((item) => ({ ...item, style: { ...item.style, opacity: 1 } })),
                );
                setEdges((current) =>
                  current.map((edge) => ({ ...edge, style: { ...edge.style, opacity: 1 } })),
                );
              }}
              onNodeClick={(_, node) =>
                compareMode
                  ? choosePairEndpoint(node.id)
                  : openNode(node.id, String(node.data.kind))
              }
              onNodeDragStop={(_, node) => {
                if (!canEdit) return;
                setSavedPositions((previous) => new Map(previous).set(node.id, node.position));
                void saveEdit(node.id, { x: node.position.x, y: node.position.y });
              }}
              fitView
              fitViewOptions={{ padding: 0.18 }}
              minZoom={0.55}
              maxZoom={1}
              nodesConnectable={false}
              aria-label="Project relationship map"
            >
              <Background />
              <Controls showInteractive={false} />
              <MiniMap
                pannable
                zoomable
                ariaLabel="Map minimap"
                nodeStrokeWidth={3}
                style={{ width: 104, height: 72 }}
              />
            </ReactFlow>
          ) : (
            <div className="grid h-full place-items-center p-8 text-center text-ink-muted">
              {publication
                ? "This scope has no visible nodes. Check coverage or choose another map level."
                : "Paint now to create the first project map."}
            </div>
          )}
        </section>
        <aside className="min-w-0 space-y-3">
          {selection.kind === "pair" ? (
            <section
              role="region"
              aria-label="Pair comparison"
              className="rounded-xl border border-line bg-surface p-4"
            >
              <h2 className="m-0 font-semibold">Pair comparison</h2>
              <p className="mb-0 mt-2">
                A: {projection?.nodes.find((item) => item.id === selection.a)?.label ?? selection.a}{" "}
                · B:{" "}
                {projection?.nodes.find((item) => item.id === selection.b)?.label ?? selection.b}
              </p>
              <button
                type="button"
                className="focus-ring mt-3 min-h-11 rounded border border-line px-3"
                onClick={() =>
                  navigate({
                    name: "painter",
                    pid,
                    selection: { kind: "pair", a: selection.b, b: selection.a },
                    context,
                  })
                }
              >
                Swap A and B
              </button>
              {!pairResult ? (
                <p role="status">Loading pair evidence…</p>
              ) : (
                <>
                  {(["forward", "reverse"] as const).map((direction) => {
                    const data = pairResult?.answer[direction];
                    const from = direction === "forward" ? selection.a : selection.b;
                    const to = direction === "forward" ? selection.b : selection.a;
                    return (
                      <section key={direction} className="mt-3 rounded-lg border border-line p-3">
                        <h3 className="m-0 font-medium">
                          {projection?.nodes.find((item) => item.id === from)?.label ?? from} →{" "}
                          {projection?.nodes.find((item) => item.id === to)?.label ?? to}
                        </h3>
                        {data?.direct.map((relation) => (
                          <button
                            key={relation.id}
                            type="button"
                            className="focus-ring mt-2 block rounded border border-line px-2 py-1 text-left"
                            onClick={() =>
                              navigate({
                                name: "painter",
                                pid,
                                selection: { kind: "edge", from, to },
                                context: { ...context, at: publication?.id, view: mode },
                              })
                            }
                          >
                            {relation.kind} · {relation.operationKey} · Inspect hop
                          </button>
                        ))}
                        {data?.paths.map((path, index) => (
                          <button
                            key={`${direction}-${index}`}
                            type="button"
                            className="focus-ring mt-2 block rounded border border-line px-2 py-1 text-left"
                            onClick={() => {
                              const first = path.nodeIds[0],
                                second = path.nodeIds[1];
                              if (first && second)
                                navigate({
                                  name: "painter",
                                  pid,
                                  selection: { kind: "edge", from: first, to: second },
                                  context: { ...context, at: publication?.id, view: mode },
                                });
                            }}
                          >
                            {path.nodeIds
                              .map(
                                (id) =>
                                  projection?.nodes.find((item) => item.id === id)?.label ?? id,
                              )
                              .join(" → ")}{" "}
                            · Inspect first hop
                          </button>
                        ))}
                        {!data?.direct.length && !data?.paths.length && (
                          <p className="mb-0 mt-2 text-sm text-ink-muted">
                            No direct or mediated path established in this snapshot.
                          </p>
                        )}
                        {data?.truncated && (
                          <p className="mb-0 mt-2 text-sm">Path results reached the query limit.</p>
                        )}
                      </section>
                    );
                  })}
                  <section className="mt-3 rounded-lg border border-line p-3">
                    <h3 className="m-0 font-medium">Shared dependencies and resources</h3>
                    {pairResult?.answer.sharedResources.length ? (
                      pairResult.answer.sharedResources.map((item) => (
                        <p key={item.nodeId} className="mb-0 mt-2">
                          {item.label} · shared access, not a peer call
                        </p>
                      ))
                    ) : (
                      <p className="mb-0 mt-2 text-sm text-ink-muted">No shared resource found.</p>
                    )}
                  </section>
                  <section className="mt-3 rounded-lg border border-line p-3">
                    <h3 className="m-0 font-medium">Gaps</h3>
                    <p className="mb-0 mt-2 text-sm text-ink-muted">
                      {pairResult.answer.forward.direct.length ||
                      pairResult.answer.forward.paths.length ||
                      pairResult.answer.reverse.direct.length ||
                      pairResult.answer.reverse.paths.length
                        ? "The query found supported paths. Coverage limits and unresolved targets are listed in Coverage."
                        : "No direct or mediated path was established in either direction in this snapshot. Check Coverage for unsupported or unresolved sources."}
                    </p>
                  </section>
                  <p className="mb-0 mt-3 text-xs text-ink-muted">
                    A gap means no supported relationship was found in this snapshot; it does not
                    prove runtime absence.
                  </p>
                </>
              )}
            </section>
          ) : selection.kind === "impact" ? (
            <section
              role="region"
              aria-label="Impact"
              className="rounded-xl border border-line bg-surface p-4"
            >
              <h2 className="m-0 font-semibold">Possible impact</h2>
              {!impactResult ? (
                <p role="status">Loading callers and tests…</p>
              ) : (
                <>
                  <h3 className="mt-3 mb-1">Callers</h3>
                  {impactResult.answer.items.map((item) => (
                    <p key={item.nodeId} className="m-0 mt-2">
                      <button
                        className="focus-ring underline"
                        type="button"
                        onClick={() => openNode(item.nodeId)}
                      >
                        {item.label}
                      </button>{" "}
                      · {item.kind}, {item.distance} hop{item.distance === 1 ? "" : "s"} ·
                      supporting relations {item.relationIds.join(", ") || "not linked"}
                    </p>
                  ))}
                  {!impactResult.answer.items.length && (
                    <p className="m-0 text-ink-muted">No callers found.</p>
                  )}
                  <h3 className="mt-3 mb-1">Tests</h3>
                  {impactResult.answer.tests.map((item) => (
                    <p key={item.nodeId} className="m-0 mt-2">
                      <button
                        className="focus-ring underline"
                        type="button"
                        onClick={() => openNode(item.nodeId)}
                      >
                        {item.label}
                      </button>{" "}
                      · {item.kind}: {item.reason}
                      {item.relationIds.length ? ` · ${item.relationIds.join(", ")}` : ""}
                    </p>
                  ))}
                  {!impactResult.answer.tests.length && (
                    <p className="m-0 text-ink-muted">No linked or nearby test suggestions.</p>
                  )}
                  {impactResult.answer.truncated && <p>Impact traversal reached its bound.</p>}
                  <p className="mb-0 mt-3 text-xs text-ink-muted">
                    These are possible review targets from static relations, not claims of breakage
                    or execution.
                  </p>
                </>
              )}
            </section>
          ) : selectedBundle ? (
            <section
              role="region"
              aria-label="Connection details"
              ref={connectionDetailsRef}
              tabIndex={-1}
              className="rounded-xl border border-line bg-surface p-4"
            >
              <h2 className="m-0 text-[length:var(--text-section)] font-semibold">
                <span
                  title={projection?.nodes.find((item) => item.id === selectedBundle.fromId)?.label}
                >
                  {shortLabel(
                    projection?.nodes.find((item) => item.id === selectedBundle.fromId)?.label ??
                      selectedBundle.fromId,
                  )}
                </span>{" "}
                →{" "}
                <span
                  title={projection?.nodes.find((item) => item.id === selectedBundle.toId)?.label}
                >
                  {shortLabel(
                    projection?.nodes.find((item) => item.id === selectedBundle.toId)?.label ??
                      selectedBundle.toId,
                  )}
                </span>
              </h2>
              <p className="mb-0 mt-2 text-[length:var(--text-meta)] text-ink-muted">
                {edgeDetail?.relationCount ?? selectedBundle.relationCount} relationships ·{" "}
                {edgeDetail?.operationCount ?? selectedBundle.operationCount} operations ·{" "}
                {edgeDetail?.siteCount ?? selectedBundle.siteCount} evidence sites
              </p>
              {fixture ? (
                <div className="mt-4 space-y-2">
                  <h3 className="m-0 text-[length:var(--text-body)] font-semibold">
                    Get task changes
                  </h3>
                  <p className="m-0">
                    Changes calls <code>api.getTaskDiff</code>, which sends GET{" "}
                    <code>
                      /api/v1/projects/{"{projectId}"}/tasks/{"{taskId}"}/diff
                    </code>
                    .
                  </p>
                  <p className="m-0">
                    The server requires <code>tasks:read</code> and project access. The handler
                    calls <code>ProjectService.taskDiff</code>. Results include base, head, files,
                    statistics, commits and an optional patch. Large diffs retain the file list when
                    the patch is truncated; a missing branch can return{" "}
                    <code>branch_not_found</code>.
                  </p>
                  <p className="m-0 text-ink-muted">
                    Static source evidence only. Runtime traffic, latency and request volume are
                    unknown.
                  </p>
                </div>
              ) : (
                <>
                  <ConnectionFacts
                    detail={edgeDetail}
                    selectedId={selectedOperation}
                    onSelect={setSelectedOperation}
                    onEvidence={(id) => void showEvidence(id)}
                  />
                  {!fixture && activeOperationId && (
                    <section className="mt-4 rounded-lg border border-line p-3">
                      <h3 className="m-0 font-semibold">Linked tests</h3>
                      {!edgeImpact ? (
                        <p role="status" className="mb-0 mt-2 text-sm text-ink-muted">
                          Loading linked test evidence…
                        </p>
                      ) : edgeImpact.answer.tests.length ? (
                        <ul className="m-0 mt-2 list-none space-y-1 p-0 text-sm">
                          {edgeImpact.answer.tests.map((test) => (
                            <li key={test.nodeId}>
                              <button
                                type="button"
                                className="focus-ring underline"
                                onClick={() => openNode(test.nodeId)}
                              >
                                {test.label}
                              </button>{" "}
                              · {test.reason}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="mb-0 mt-2 text-sm text-ink-muted">
                          No linked tests established for this operation.
                        </p>
                      )}
                    </section>
                  )}
                </>
              )}
              {evidence && (
                <div className="mt-3 rounded-lg border border-line p-3">
                  <h3 className="m-0 font-semibold">Source evidence</h3>
                  <p className="mb-1 mt-2">{evidence.evidence?.path || evidence.evidence?.role}</p>
                  {evidence.evidence?.path && (
                    <p className="m-0 text-sm">
                      Lines {evidence.evidence.start[0]}–{evidence.evidence.end[0]} ·{" "}
                      {evidence.evidence.rule}
                    </p>
                  )}
                  {evidence.excerpt && (
                    <pre className="max-h-48 overflow-auto whitespace-pre-wrap text-xs">
                      {evidence.excerpt}
                    </pre>
                  )}
                </div>
              )}
            </section>
          ) : selectedNode ? (
            <section
              role="region"
              aria-label="Node details"
              className="rounded-xl border border-line bg-surface p-4"
            >
              <h2 className="m-0 font-semibold">{selectedNode.label}</h2>
              <p className="text-ink-muted">{selectedNode.kind}</p>
              {selectedNode.kind !== "file" && (
                <button
                  type="button"
                  className="focus-ring rounded border border-line px-3 py-2"
                  onClick={() =>
                    navigate({
                      name: "painter",
                      pid,
                      selection: { kind: "overview" },
                      context: {
                        ...context,
                        inside: selectedNode.id,
                        trail: [
                          ...(context?.trail ?? []).filter((id) => id !== selectedNode.id),
                          selectedNode.id,
                        ],
                        at: publication?.id,
                        view: mode,
                      },
                    })
                  }
                >
                  Open inside
                </button>
              )}
              <div className="mt-2 flex flex-wrap gap-2">
                <button
                  type="button"
                  className="focus-ring rounded border border-line px-3 py-2"
                  onClick={() => {
                    setCompareMode(true);
                    setPairA(selectedNode.id);
                    setPairB("");
                  }}
                >
                  Compare with…
                </button>
                <button
                  type="button"
                  className="focus-ring rounded border border-line px-3 py-2"
                  onClick={() =>
                    navigate({
                      name: "painter",
                      pid,
                      selection: { kind: "impact", id: selectedNode.id },
                      context: { ...context, at: publication?.id, view: mode },
                    })
                  }
                >
                  Impact
                </button>
              </div>
              <div className="mt-3 grid gap-2 sm:grid-cols-2">
                {(["uses", "usedBy"] as const).map((direction) => (
                  <section
                    key={direction}
                    aria-label={direction === "uses" ? "Outgoing links" : "Incoming links"}
                    className="rounded-lg border border-line p-2"
                  >
                    <h3 className="m-0 text-sm font-semibold">
                      {direction === "uses" ? "Uses" : "Used by"} ·{" "}
                      {nodeRelations[direction]?.total ?? "…"}
                    </h3>
                    <ul className="m-0 mt-2 list-none space-y-1 p-0 text-sm">
                      {(nodeRelations[direction]?.relations ?? []).map((relation) => {
                        const otherId = direction === "uses" ? relation.to : relation.from;
                        const other = projection?.nodes.find((item) => item.id === otherId);
                        return (
                          <li key={relation.id}>
                            <button
                              type="button"
                              className="focus-ring rounded-sm text-left underline"
                              onClick={() =>
                                navigate({
                                  name: "painter",
                                  pid,
                                  selection: {
                                    kind: "edge",
                                    from: relation.from,
                                    to: relation.to,
                                  },
                                  context: { ...context, at: publication?.id, view: mode },
                                })
                              }
                            >
                              {relation.kind} · {other?.label ?? relation.operationKey} · Details
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                    {nodeRelations[direction] && !nodeRelations[direction]?.total && (
                      <p className="mb-0 mt-1 text-xs text-ink-muted">
                        No relationships established.
                      </p>
                    )}
                  </section>
                ))}
              </div>
              <label className="block text-sm font-medium" htmlFor="painter-note">
                Note
              </label>
              {!canEdit && (
                <p role="status" className="mb-1 mt-2 text-sm text-ink-muted">
                  Read-only map · your session has no Painter edit permission.
                </p>
              )}
              <textarea
                id="painter-note"
                value={note}
                disabled={!canEdit}
                onChange={(event) => setNote(event.target.value)}
                className="mt-1 w-full rounded-lg border border-line bg-page p-2"
                rows={3}
              />
              <div className="mt-2 flex gap-2">
                <button
                  type="button"
                  disabled={!canEdit}
                  className="focus-ring rounded border border-line px-3 py-2"
                  onClick={() => void saveEdit(selectedNode.id, { note })}
                >
                  Save note
                </button>
                <button
                  type="button"
                  disabled={!canEdit}
                  className="focus-ring rounded border border-line px-3 py-2"
                  aria-pressed={Boolean(selectedNodeEdit?.pinned)}
                  onClick={() =>
                    void saveEdit(selectedNode.id, {
                      pinned: !selectedNodeEdit?.pinned,
                    })
                  }
                >
                  {selectedNodeEdit?.pinned ? "Unpin" : "Pin"}
                </button>
                <button
                  type="button"
                  disabled={!canEdit}
                  className="focus-ring rounded border border-line px-3 py-2"
                  onClick={() => void saveEdit(selectedNode.id, { reset: true })}
                >
                  Reset saved edits
                </button>
              </div>
              {editError && (
                <div className="mt-2">
                  <p role="alert" className="mb-1">
                    {editError}
                  </p>
                  <button
                    type="button"
                    className="focus-ring rounded border border-line px-3 py-2"
                    onClick={() => void reloadOwnerEdits()}
                  >
                    Reload saved edits
                  </button>
                </div>
              )}
              <p className="mb-0 mt-2 text-[length:var(--text-meta)] text-ink-muted">
                Owner edit revision {editRevision}; reload after a conflict.
              </p>
              {(ownerEdits.filter((edit) => removedTargets.has(edit.target)).length > 0 ||
                reattachUndo) && (
                <section
                  aria-label="Removed node edits"
                  className="mt-3 rounded-lg border border-line p-3"
                >
                  <h3 className="m-0 text-sm font-semibold">Removed node edits</h3>
                  <ul className="m-0 mt-2 list-none space-y-2 p-0 text-sm">
                    {ownerEdits
                      .filter((edit) => removedTargets.has(edit.target))
                      .map((edit) => (
                        <li key={`${edit.scope}:${edit.target}`}>
                          <span>{knownNodeLabels.get(edit.target) ?? edit.target}</span>
                          {edit.note ? <p className="mb-1 mt-1">{edit.note}</p> : null}
                          {projection?.nodes.some((node) => node.id === selectedNode.id) ? (
                            <button
                              type="button"
                              disabled={!canEdit}
                              className="focus-ring rounded border border-line px-2 py-1"
                              onClick={() => void reattachEdit(edit.target, selectedNode.id)}
                            >
                              Reattach to {selectedNode.label}
                            </button>
                          ) : null}
                        </li>
                      ))}
                  </ul>
                  {reattachUndo ? (
                    <button
                      type="button"
                      disabled={!canEdit}
                      className="focus-ring mt-2 rounded border border-line px-2 py-1"
                      onClick={() => void undoReattach()}
                    >
                      Undo reattachment
                    </button>
                  ) : null}
                </section>
              )}
            </section>
          ) : (
            <section className="rounded-xl border border-line bg-surface p-4">
              <h2 className="m-0 font-semibold">Project map</h2>
              <p className="mb-0 mt-2 text-ink-muted">
                Choose a node or a directed connection to inspect its evidence.
              </p>
            </section>
          )}
          <section
            id="painter-connections"
            ref={connectionsRef}
            tabIndex={-1}
            className="rounded-xl border border-line bg-surface p-4 focus:outline-2 focus:outline-offset-2 focus:outline-[var(--ring)]"
          >
            <h2 className="m-0 font-semibold">Connections</h2>
            {(mode === "packages" || (hierarchy?.bundles.length ?? 0) > 12) && (
              <fieldset
                role="radiogroup"
                aria-label="Connections:"
                className="mt-3 flex flex-wrap items-center gap-2 border-0 p-0"
              >
                <legend className="mr-2 font-medium">Connections:</legend>
                {(["all", "strongest", "selected"] as const).map((density) => (
                  <label
                    key={density}
                    className="inline-flex items-center gap-1 rounded border border-line px-2 py-1"
                  >
                    <input
                      type="radio"
                      name={`connection-density-${pid}`}
                      value={density}
                      checked={connectionDensity === density}
                      onChange={() => setConnectionDensity(density)}
                    />
                    {density === "all" ? "All" : density === "strongest" ? "Strongest" : "Selected"}
                  </label>
                ))}
              </fieldset>
            )}
            {hiddenCount > 0 && (
              <p className="mb-0 mt-2 text-ink-muted" aria-live="polite">
                Showing {densityBundles.length} of {hierarchy?.bundles.length} connections ·{" "}
                {hiddenCount} hidden.{" "}
                <button
                  type="button"
                  className="focus-ring underline"
                  onClick={() => setConnectionDensity("all")}
                >
                  Show all
                </button>
              </p>
            )}
            <ul aria-label="Connections" className="m-0 mt-3 list-none space-y-2 p-0">
              {hierarchy?.bundles.map((bundle) => {
                const isHidden = !densityBundles.some((shown) => shown.id === bundle.id);
                const from =
                  projection?.nodes.find((item) => item.id === bundle.fromId)?.label ??
                  bundle.fromId;
                const to =
                  projection?.nodes.find((item) => item.id === bundle.toId)?.label ?? bundle.toId;
                return (
                  <li
                    key={bundle.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line px-3 py-2"
                  >
                    <span>
                      {from} → {to}
                      {isHidden ? (
                        <span className="ml-2 text-ink-muted">
                          Hidden · {bundle.relationCount} relations
                        </span>
                      ) : null}
                    </span>
                    <button
                      type="button"
                      className="painter-details-action focus-ring rounded-md border border-line px-2 py-1"
                      aria-label={`Details: ${from} to ${to}`}
                      onClick={() =>
                        navigate({
                          name: "painter",
                          pid,
                          selection: { kind: "edge", from: bundle.fromId, to: bundle.toId },
                          context: { ...context, at: publication?.id, view: mode },
                        })
                      }
                    >
                      Details
                    </button>
                  </li>
                );
              })}
            </ul>
            {!hierarchy?.bundles.length && (
              <p className="mb-0 mt-2 text-ink-muted">No verified connections in this scope.</p>
            )}
          </section>
          <section className="rounded-xl border border-line bg-surface p-4">
            <h2 className="m-0 font-semibold">Nodes</h2>
            <ul aria-label="Map nodes" className="m-0 mt-3 list-none space-y-2 p-0">
              {hierarchy?.nodes.map((node) => (
                <li key={node.id} className="rounded-lg border border-line px-3 py-2">
                  <a
                    className="focus-ring rounded-sm font-medium"
                    title={node.path ?? node.label}
                    href={formatRoute({
                      name: "painter",
                      pid,
                      selection: { kind: "node", id: node.id },
                      context: { ...context, at: publication?.id, view: mode },
                    })}
                    onClick={(event) => {
                      event.preventDefault();
                      openNode(node.id, node.kind);
                    }}
                  >
                    {node.label}
                  </a>
                  <span className="ml-2 text-xs text-ink-muted">{node.kind}</span>
                  {node.expandable && (
                    <button
                      type="button"
                      className="focus-ring ml-2 rounded px-2 py-1 underline"
                      aria-label={`${node.expanded ? "Collapse" : "Expand"} ${node.label}`}
                      onClick={() => toggleGroup(node.id)}
                    >
                      {node.expanded ? "Collapse" : "Expand"} contents
                    </button>
                  )}
                </li>
              ))}
            </ul>
            {!hierarchy?.nodes.length && (
              <p className="mb-0 mt-2 text-ink-muted">No nodes in this scope.</p>
            )}
          </section>
        </aside>
      </div>
      <footer className="text-[length:var(--text-meta)] text-ink-muted">
        {publication
          ? `Publication ${publication.id} · ${publication.bytes.toLocaleString()} bytes`
          : "No published map"}
      </footer>
    </div>
  );
}

function ConnectionFacts({
  detail,
  selectedId,
  onSelect,
  onEvidence,
}: {
  detail: ConnectionResult | null;
  selectedId: string;
  onSelect: (id: string) => void;
  onEvidence: (id: string) => void;
}) {
  if (!detail) return <p className="mb-0 mt-4 text-ink-muted">Loading connection evidence…</p>;
  return (
    <div className="mt-4 space-y-3">
      <h3 className="m-0 text-[length:var(--text-body)] font-semibold">
        Operations and relationships
      </h3>
      {detail.items && detail.items.length > 1 && (
        <label className="block text-sm font-medium" htmlFor="painter-operation">
          Select an operation
          <select
            id="painter-operation"
            className="mt-1 block w-full rounded-md border border-line bg-page px-2 py-2"
            value={selectedId || detail.items[0]?.id || ""}
            onChange={(event) => onSelect(event.target.value)}
          >
            {detail.items.map((item) => (
              <option key={item.id} value={item.id}>
                {item.kind} · {item.operationKey}
              </option>
            ))}
          </select>
        </label>
      )}
      {detail.items
        ?.filter((item) => !selectedId || detail.items?.length === 1 || item.id === selectedId)
        .map((item) => (
          <article key={item.id} className="rounded-lg border border-line p-3">
            <p className="m-0 font-medium">
              {item.kind}: {item.operationKey}
            </p>
            <p className="mb-0 mt-1 text-[length:var(--text-meta)] text-ink-muted">
              Evidence basis: {item.basis}
            </p>
            {Object.entries(item.contract ?? {}).map(([key, value]) => (
              <p key={key} className="mb-0 mt-1 text-sm">
                {key}:{" "}
                {typeof value === "object" && value && "state" in value
                  ? String((value as { state: unknown }).state)
                  : "unknown"}
              </p>
            ))}
            <div className="mt-2 flex flex-wrap gap-2">
              {item.evidence?.map((id) => (
                <button
                  key={id}
                  type="button"
                  className="focus-ring rounded border border-line px-2 py-1 text-xs"
                  onClick={() => onEvidence(id)}
                >
                  Source evidence
                </button>
              ))}
            </div>
          </article>
        ))}
      {detail.gaps?.map((gap) => (
        <p key={gap} className="mb-0 text-sm text-ink-muted">
          Missing information: {gap}
        </p>
      ))}
      {!detail.items?.length && !detail.gaps?.length && (
        <p className="mb-0 text-ink-muted">No relationship details were published.</p>
      )}
    </div>
  );
}
