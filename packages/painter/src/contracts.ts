/** Stable, analyzer-independent facts and transport shapes for Painter v2. */
export type NodeId = `n_${string}`;
export type RelationId = `r_${string}`;
export type EvidenceId = `v_${string}`;
export type Channel =
  | "import"
  | "import-type"
  | "call"
  | "package-dependency"
  | "http"
  | "stream"
  | "event"
  | "resource"
  | "ipc";
export type Basis = "parsed" | "declared" | "matched" | "possible";

export type ContractField<T> =
  | { state: "known"; value: T; evidence: EvidenceId[] }
  | { state: "unknown"; reason: string }
  | { state: "conflict"; candidates: Array<{ value: T; evidence: EvidenceId[] }> };

export interface EvidenceFact {
  id: EvidenceId;
  role: "caller" | "receiver" | "declaration" | "binding" | "definition" | "test";
  path: string;
  start: [number, number];
  end: [number, number];
  fileHash: string;
  rule: string;
  symbol?: string;
}

export interface NodeFact {
  id: NodeId;
  parent?: NodeId;
  kind:
    | "project"
    | "system"
    | "package"
    | "service"
    | "module"
    | "file"
    | "operation"
    | "resource"
    | "unknown";
  label: string;
  packageKey?: string;
  owner?: ContractField<string>;
  codeRole?: "service" | "module";
  role?: "production" | "test" | "build" | "example" | "unknown";
  evidence: EvidenceId[];
}

export interface RelationFact {
  id: RelationId;
  from: NodeId;
  to: NodeId;
  kind: Channel;
  operationKey: string;
  basis: Basis;
  evidence: EvidenceId[];
  contract?: Record<string, ContractField<unknown>>;
}

export interface CoverageFact {
  files: {
    eligible: number;
    parsed: number;
    partial: number;
    unsupported: number;
    excluded: number;
    skipped: number;
    failed: number;
  };
  unresolved: Array<{ rule: string; reason: string; count: number }>;
}

export interface EvidenceGraphV2 {
  schema: 2;
  engine: string;
  rules: Array<{ name: string; version: string }>;
  inputHash: string;
  nodes: NodeFact[];
  relations: RelationFact[];
  evidence: EvidenceFact[];
  coverage: CoverageFact;
}

export interface PublicationStamp {
  id: string;
  source: {
    kind: "checkout" | "task";
    projectGeneration: number;
    taskId?: string;
    side?: "before" | "after";
    commit?: string;
  };
  graphDigest: string;
}

export type GraphDelta = {
  added: Array<NodeFact | RelationFact>;
  removed: Array<NodeFact | RelationFact>;
  changed: Array<{ before: RelationFact; after: RelationFact; fields: string[] }>;
  indeterminate: Array<{ id: string; reason: string }>;
};

export interface DirectoryEnvelopeV2 {
  version: 2;
  graph: EvidenceGraphV2;
  removed: Array<{
    id: NodeId | RelationId;
    kind: "node" | "relation";
    removedAtGraph: string;
    /** Optional in v2 so older envelopes remain readable. */
    lastKnown?: NodeFact | RelationFact;
  }>;
  edits: Array<{
    scope: string;
    target: NodeId;
    note?: string;
    x?: number;
    y?: number;
    pinned?: boolean;
  }>;
}

/** A bounded virtual source used by tests and immutable task snapshots. */
export interface VirtualSource {
  entries: (signal: AbortSignal) => AsyncIterable<VirtualEntry>;
  read: (entry: VirtualEntry, signal: AbortSignal) => Promise<Uint8Array>;
  omissions?: () => Array<{
    reason: "ignored" | "excluded" | "unsupported" | "limit";
    count: number;
  }>;
  /** Directory sources validate each opened descriptor and post-read path identity. */
  stableReads?: boolean;
  /** Revalidate a stable inventory using the source's captured file and directory identities. */
  validate?: (entries: readonly VirtualEntry[], signal: AbortSignal) => Promise<void>;
  /** Maximum concurrent validated reads; generic virtual sources remain sequential by default. */
  readConcurrency?: number;
}
export interface VirtualEntry {
  path: string;
  size: number;
  hash?: string;
  /** Stable source identity supplied by trusted directory inventories. */
  statKey?: string;
  /** Opaque cache namespace supplied by the directory source. */
  captureKey?: string;
}
export interface ScanPolicy {
  maxFiles: number;
  maxBytes: number;
  maxFileBytes: number;
  maxDepth?: number;
  maxTimeMs?: number;
  maxDiagnostics?: number;
  includeExtensions: string[];
  excludedPrefixes: string[];
}
export interface ScanProgress {
  phase: "inventory" | "parse" | "link" | "complete";
  completed: number;
  total?: number;
}
export interface WorkerDigestRequest {
  id: string;
  action: "digest";
  source: string;
}
export interface WorkerCancelRequest {
  id: string;
  action: "cancel";
}
export interface WorkerClearCacheRequest {
  id: string;
  action: "clear-cache";
}
export interface WorkerWarmRequest {
  id: string;
  action: "warm";
}
export interface WorkerParseRequest {
  id: string;
  action: "parse";
  path: string;
  source: string;
}
export interface WorkerPaintRequest {
  id: string;
  action: "paint-directory";
  root: string;
  policy: ScanPolicy;
  includeGraph?: boolean;
  includeFacts?: boolean;
  previousFacts?: SyntaxFactsCache;
}
export interface WorkerPaintCaptureRequest {
  id: string;
  action: "paint-capture";
  sourceKey: string;
  files: Array<{ path: string; hash: string; bytes: Uint8Array; identity?: string }>;
  omissions: Array<{ reason: "ignored" | "excluded" | "unsupported" | "limit"; count: number }>;
  policy: ScanPolicy;
  includeGraph?: boolean;
  includeFacts?: boolean;
  previousFacts?: SyntaxFactsCache;
}
export type WorkerRequest =
  | WorkerDigestRequest
  | WorkerCancelRequest
  | WorkerClearCacheRequest
  | WorkerWarmRequest
  | WorkerParseRequest
  | WorkerPaintRequest
  | WorkerPaintCaptureRequest;
export interface WorkerDigestResponse {
  id: string;
  ok: true;
  digest: string;
  parsedStatements: number;
}
export interface WorkerErrorResponse {
  id: string;
  ok: false;
  code: "invalid_message" | "parse_failed" | "cancelled" | "paint_failed";
}
export interface WorkerClearCacheResponse {
  id: string;
  ok: true;
  action: "clear-cache";
}
export interface WorkerWarmResponse {
  id: string;
  ok: true;
  action: "warm";
}
export interface WorkerParseResponse {
  id: string;
  ok: true;
  facts: SyntaxFacts;
}
export interface WorkerPaintResponse {
  id: string;
  ok: true;
  action: "paint-directory";
  digest: string;
  serializedGraph?: string;
  coverage: EvidenceGraphV2["coverage"];
  diagnostics: string[];
  factsJson?: string;
  stages: Record<string, number>;
}
export type WorkerResponse =
  | WorkerDigestResponse
  | WorkerParseResponse
  | WorkerPaintResponse
  | WorkerClearCacheResponse
  | WorkerWarmResponse
  | WorkerErrorResponse;

export interface ScanResult {
  graph: EvidenceGraphV2;
  digest: string;
  /** Exact JSON.stringify(graph) output, shared with service publication paths. */
  serializedGraph?: string;
  diagnostics: string[];
  facts: SyntaxFactsCache;
  /** Optional worker-produced syntax-cache JSON; avoids cloning the large facts object. */
  serializedFacts?: string;
}
export interface SyntaxFactsCache {
  version: 1;
  entries: Record<
    string,
    { fileHash: string; adapter: string; adapterVersion: string; facts: SyntaxFacts }
  >;
  /** Reusable per-file link contributions. Opaque engine cache data. */
  links?: Record<
    string,
    {
      key: string;
      dependencies?: Array<[string, string]>;
      /** Resolved target (or null) for each import specifier in this file. */
      resolutionAnswers?: Array<[string, "types" | "import" | "require", string | null]>;
      relations: RelationFact[];
      evidence: EvidenceFact[];
      unresolved: Array<[string, number]>;
    }
  >;
  /** Reusable syntax-derived nodes and spans; invalidated by source or project signature. */
  syntaxContributions?: Record<
    string,
    { key: string; nodes: NodeFact[]; evidence: EvidenceFact[] }
  >;
}
export interface SyntaxFacts {
  imports: Array<{
    specifier: string;
    start: number;
    end: number;
    typeOnly: boolean;
    bindings: Array<{ imported: string; local: string; typeOnly: boolean }>;
    reExport?: boolean;
    condition?: "import" | "require";
  }>;
  declarations: Array<{
    name: string;
    start: number;
    end: number;
    exported: boolean;
    typeOnly: boolean;
    container?: string;
    returnType?: string;
  }>;
  calls: Array<{ name: string; start: number; end: number; receiver?: string; shadowed?: boolean }>;
  locals?: Array<{ name: string; immutable: boolean; initializerCall?: string; awaited?: boolean }>;
  gaps?: Array<{ rule: string; reason: string; start: number; end: number }>;
  diagnostics: string[];
}
export interface PaintOptions {
  policy: ScanPolicy;
  signal: AbortSignal;
  progress?: (progress: ScanProgress) => void;
  previousFacts?: SyntaxFactsCache;
  /** Standalone portable output excluded from source capture. */
  outputPath?: string;
  /** Optional low-overhead stage recorder used by the real-tree benchmark. */
  stageTimings?: Record<string, number>;
}
export interface ProjectionQuery {
  inside?: NodeId;
  mode: "systems" | "packages" | "files";
  servicesOnly?: boolean;
  showRemoved?: boolean;
}
export interface Projection {
  nodes: NodeFact[];
  relations: RelationFact[];
  withheld: number;
}
/** P02 API surface; capture and graph behavior are implemented in later goals. */
export interface PainterEngine {
  paintDirectory(root: string, options: PaintOptions): Promise<ScanResult>;
  paint(source: VirtualSource, options: PaintOptions): Promise<ScanResult>;
  compare(before: EvidenceGraphV2, after: EvidenceGraphV2): GraphDelta;
  projectView(graph: EvidenceGraphV2, query: ProjectionQuery): Projection;
}

/** Twelve action tags share one strict painter.run operation. */
export type PainterRequest =
  | { action: "status"; taskId?: string; waitForChange?: number }
  | { action: "paint"; taskId?: string; mode: "check" | "rebuild" }
  | {
      action: "view";
      at: string;
      inside?: NodeId;
      mode?: "systems" | "packages" | "files";
      cursor?: string;
      servicesOnly?: boolean;
      showRemoved?: boolean;
    }
  | {
      action: "node";
      at: string;
      nodeId: NodeId;
      section: "summary" | "inside" | "uses" | "usedBy" | "tests" | "removed";
      cursor?: string;
    }
  | { action: "connection"; at: string; fromId: NodeId; toId: NodeId; relationId?: RelationId }
  | { action: "pair"; at: string; a: NodeId; b: NodeId; depth?: number }
  | { action: "impact"; at: string; nodeId?: NodeId; relationId?: RelationId; depth?: number }
  | { action: "search"; at: string; term: string; cursor?: string }
  | { action: "coverage"; at: string; rule?: string; language?: string; reason?: string }
  | { action: "evidence"; at: string; evidenceId: EvidenceId }
  | {
      action: "changes";
      taskId: string;
      cursor?: string;
      filter?: "all" | "added" | "removed" | "changed" | "indeterminate";
    }
  | {
      action: "save";
      at: string;
      expectedRevision: number;
      target: NodeId;
      patch: { note?: string | null; x?: number; y?: number; pinned?: boolean } | { reset: true };
    };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const safePath = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length > 0 &&
  !value.startsWith("/") &&
  !/^[A-Za-z]:[\\/]/.test(value) &&
  !value.split("/").includes("..");

export function validateEnvelope(value: unknown): asserts value is DirectoryEnvelopeV2 {
  if (!isRecord(value) || value.version !== 2 || !isRecord(value.graph) || value.graph.schema !== 2)
    throw new Error("invalid Painter v2 envelope");
  const graph = value.graph;
  if (
    !Array.isArray(graph.nodes) ||
    !Array.isArray(graph.relations) ||
    !Array.isArray(graph.evidence)
  )
    throw new Error("invalid graph arrays");
  const graphEvidence = graph.evidence as unknown[];
  const nodes = new Set<string>();
  for (const node of graph.nodes) {
    if (
      !isRecord(node) ||
      typeof node.id !== "string" ||
      !node.id.startsWith("n_") ||
      typeof node.label !== "string" ||
      !Array.isArray(node.evidence)
    )
      throw new Error("invalid node fact");
    nodes.add(node.id);
  }
  const evidence = new Set<string>();
  for (const item of graph.evidence) {
    if (
      !isRecord(item) ||
      typeof item.id !== "string" ||
      !item.id.startsWith("v_") ||
      !safePath(item.path) ||
      !Array.isArray(item.start) ||
      !Array.isArray(item.end) ||
      item.start.length !== 2 ||
      item.end.length !== 2 ||
      item.start.some((n) => !Number.isInteger(n) || Number(n) < 1) ||
      item.end.some((n) => !Number.isInteger(n) || Number(n) < 1)
    )
      throw new Error("invalid evidence fact");
    evidence.add(item.id);
  }
  const channels: Channel[] = [
    "import",
    "import-type",
    "call",
    "package-dependency",
    "http",
    "stream",
    "event",
    "resource",
    "ipc",
  ];
  for (const relation of graph.relations) {
    const relationEvidence = Array.isArray(
      relation && isRecord(relation) ? relation.evidence : null,
    )
      ? (relation.evidence as unknown[])
      : [];
    if (
      !isRecord(relation) ||
      typeof relation.id !== "string" ||
      !relation.id.startsWith("r_") ||
      !nodes.has(String(relation.from)) ||
      !nodes.has(String(relation.to)) ||
      !channels.includes(relation.kind as Channel) ||
      !Array.isArray(relation.evidence) ||
      relationEvidence.some((id) => !evidence.has(String(id)))
    )
      throw new Error("invalid relation fact");
    if (
      relation.basis === "matched" &&
      (!relationEvidence.length ||
        !["caller", "receiver", "binding"].every((role) =>
          relationEvidence.some((id) =>
            graphEvidence.some((item) => isRecord(item) && item.id === id && item.role === role),
          ),
        ))
    )
      throw new Error("matched communication lacks caller, receiver, or binding evidence");
    if (relation.basis === "matched" && relation.kind === "http") {
      const rules = new Set(
        relationEvidence.flatMap((id) =>
          graphEvidence.flatMap((item) =>
            isRecord(item) && item.id === id && typeof item.rule === "string" ? [item.rule] : [],
          ),
        ),
      );
      if (!rules.has("http:route") || !(rules.has("http:mount") || rules.has("http:app-root")))
        throw new Error("matched http communication lacks route or mount evidence");
    }
  }
  if (!Array.isArray(value.removed) || !Array.isArray(value.edits))
    throw new Error("invalid history or edits");
  const removedNodeIds = new Set(
    (value.removed as unknown[])
      .filter((item) => isRecord(item) && item.kind === "node")
      .map((item) => (item as Record<string, unknown>).id),
  );
  for (const edit of value.edits)
    if (
      !isRecord(edit) ||
      typeof edit.scope !== "string" ||
      (!nodes.has(String(edit.target)) && !removedNodeIds.has(edit.target)) ||
      (edit.note !== undefined && typeof edit.note !== "string") ||
      [edit.x, edit.y].some((n) => n !== undefined && (!Number.isFinite(n) || !Number.isInteger(n)))
    )
      throw new Error("invalid edit");
  for (const removed of value.removed)
    if (
      !isRecord(removed) ||
      !["node", "relation"].includes(String(removed.kind)) ||
      typeof removed.id !== "string" ||
      !/^(?:r|n)_[a-z0-9_-]+$/.test(removed.id) ||
      (removed.lastKnown !== undefined &&
        (!isRecord(removed.lastKnown) ||
          removed.lastKnown.id !== removed.id ||
          (removed.kind === "node" && "from" in removed.lastKnown) ||
          (removed.kind === "relation" &&
            (!("from" in removed.lastKnown) || !("to" in removed.lastKnown)))))
    )
      throw new Error("invalid removal");
}
