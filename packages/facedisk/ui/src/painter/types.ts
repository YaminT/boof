import type { PainterModuleView } from "../api-types.js";

export type Stamp = { id: string; generation: number; digest: string; bytes: number };
export type MapNode = {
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
export type Bundle = {
  id: string;
  fromId: string;
  toId: string;
  relationIds: readonly string[];
  relationCount: number;
  operationCount: number;
  siteCount: number;
  channelCounts: Record<string, number>;
};
export type Projection = {
  nodes: readonly MapNode[];
  bundles: readonly Bundle[];
  withheld?: number;
  query?: { scopeId?: string };
};
export type ConnectionResult = {
  endpoints?: Record<string, EndpointInfo>;
  items?: Array<{
    id: string;
    from?: string;
    to?: string;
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
export type EvidenceResult = {
  evidence?: {
    path: string;
    start: [number, number];
    end: [number, number];
    rule: string;
    role: string;
  };
  excerpt?: string;
};
export type EndpointInfo = { label: string; kind: string; fileId?: string; path?: string };
export type NodeRelations = {
  endpoints?: Record<string, EndpointInfo>;
  relations: Array<{ id: string; from: string; to: string; kind: string; operationKey: string }>;
  total: number;
};
export type OwnerEdit = {
  scope: string;
  target: string;
  note?: string;
  x?: number;
  y?: number;
  pinned?: boolean;
};
export type OwnerSection = { id: string; label: string; members: string[]; color?: string };
export type OwnerState = { revision: number; edits: OwnerEdit[]; sections: OwnerSection[] };
export type ReattachUndo = { from: string; to: string; edit: OwnerEdit };
export type StatusResult = {
  publication: Stamp | null;
  coverage?: unknown;
  ownerState?: OwnerState;
  removedTargets?: string[];
  capabilities?: { edit: boolean; refresh: boolean; tasksWrite?: boolean };
};
export type TaskComparison = {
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
export type ViewResult = { publication: Stamp; projection: Projection };
export type PairResult = {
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
export type SearchResult = {
  publication: Stamp;
  items: Array<{ nodeId: string; label: string; path: string; field: string }>;
  total: number;
  nextCursor?: string;
  truncated: boolean;
};
export type ImpactResult = {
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

export type ModuleProjection = PainterModuleView["projection"];
export type ModuleCardData = ModuleProjection["cards"][number];
export type ModuleBoundary = ModuleProjection["boundaries"][number];
export type ModuleBundle = ModuleProjection["bundles"][number];
export type ModuleViewResult = PainterModuleView;
export type FileItem = {
  id: string;
  kind: "file" | "module";
  label: string;
  path: string;
  role?: "Source" | "Test";
  purpose?: string;
  sectionId: string | null;
  analysis?: string;
  ancestors: Array<{ id: string; label: string }>;
};
export type Page<T> = { items: T[]; total: number; nextCursor?: string };
export type SectionDetail = {
  section: OwnerSection & {
    parentId?: string;
    purpose?: string;
    fileCount: number;
    automatic?: boolean;
    taskSummary?: { state: string };
    [key: string]: unknown;
  };
  ancestors: Array<{ id: string; label: string }>;
  ownerRevision: number;
};
