import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { api } from "../api.js";
import { compareSiblings, treeKey } from "./module-layout.js";
import type { ModuleCardData, ModuleViewResult, Stamp } from "./types.js";

/** Tree limits (tree-design section 1). */
export const MAX_FANOUT = 12;
export const MAX_NODES = 64;
export const MAX_DEPTH = 6;
const CONCURRENCY = 4;

export type TreeKind = "root" | "module" | "group" | "file" | "ghost";

export type TreeNode = {
  id: string;
  parentId: string | null;
  /** Display depth relative to the displayed root. */
  depth: number;
  kind: TreeKind;
  label: string;
  fileCount: number;
  path?: string;
  role?: "Source" | "Test";
  /** True when a chevron is shown: a known non-empty (or not yet read) module or group. */
  expandable: boolean;
  expanded: boolean;
  /** Position among the visible siblings, for the tree accessibility attributes. */
  posInSet: number;
  setSize: number;
  card?: ModuleCardData;
};

type Entry = {
  id: string;
  kind: "module" | "group" | "file";
  label: string;
  path?: string;
  fileCount: number;
  card: ModuleCardData;
};

const toEntry = (card: ModuleCardData): Entry => ({
  id: card.id,
  kind: card.kind,
  label: card.label,
  path: card.path,
  fileCount: card.fileCount,
  card,
});

/** Immediate child count when the server reports it (tree-metadata additions), otherwise unknown. */
const reportedChildCount = (card: ModuleCardData): number | undefined => {
  const value = (card as { childCount?: unknown }).childCount;
  return typeof value === "number" ? value : undefined;
};

export type CapCheck = { ok: true } | { ok: false; reason: "nodes" | "depth" };

/** Whether `count` more nodes at `depth` fit the drawing limits. Atomic: all of them or none. */
export function capCheck(visible: number, depth: number, count: number): CapCheck {
  if (depth > MAX_DEPTH) return { ok: false, reason: "depth" };
  if (visible + count > MAX_NODES) return { ok: false, reason: "nodes" };
  return { ok: true };
}

export type Materialized = {
  /** Visible node ids in preorder, root first. */
  order: string[];
  childrenOf: Map<string, string[]>;
  depthOf: Map<string, number>;
  /** Expanded ids that could not open (limits) or are still loading. */
  skipped: Set<string>;
  pending: Set<string>;
};

/**
 * Walks the root's loaded children in order, opening every id in `expanded`. An expansion that
 * would break a limit is skipped as a whole, so a branch is never shown partly.
 */
export function materialize(
  rootId: string,
  children: ReadonlyMap<string, readonly string[]>,
  expanded: ReadonlySet<string>,
): Materialized {
  const order: string[] = [];
  const childrenOf = new Map<string, string[]>();
  const depthOf = new Map<string, number>();
  const skipped = new Set<string>();
  const pending = new Set<string>();
  // Later siblings (at every ancestor level) already count against the budget.
  const reservedAfter = new Map<string, number>();
  const walk = (id: string, depth: number) => {
    order.push(id);
    depthOf.set(id, depth);
    if (id !== rootId && !expanded.has(id)) return;
    const loaded = children.get(id);
    if (!loaded) {
      if (id !== rootId) pending.add(id);
      return;
    }
    const reserved = reservedAfter.get(id) ?? 0;
    if (id !== rootId && !capCheck(order.length + reserved, depth + 1, loaded.length).ok) {
      skipped.add(id);
      return;
    }
    childrenOf.set(id, [...loaded]);
    loaded.forEach((child, index) => {
      reservedAfter.set(child, reserved + (loaded.length - 1 - index));
      walk(child, depth + 1);
    });
  };
  walk(rootId, 0);
  return { order, childrenOf, depthOf, skipped, pending };
}

type Store = {
  /** scope id -> ordered child entries */
  children: Map<string, Entry[]>;
  /** every entry ever read in this publication, by id */
  entries: Map<string, Entry>;
  results: Map<string, ModuleViewResult>;
  errors: Map<string, string>;
  inflight: Map<string, Promise<boolean>>;
};

const emptyStore = (): Store => ({
  children: new Map(),
  entries: new Map(),
  results: new Map(),
  errors: new Map(),
  inflight: new Map(),
});

const loadSaved = (pid: string, root: string): Set<string> => {
  try {
    const raw = window.sessionStorage.getItem(treeKey(pid, root));
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    if (Array.isArray(parsed))
      return new Set(parsed.filter((v): v is string => typeof v === "string").slice(0, MAX_NODES));
  } catch {
    /* no storage: expansion starts closed */
  }
  return new Set();
};

export type ToggleResult =
  { ok: true } | { ok: false; reason: "nodes" | "depth" | "error"; message: string };

export type PainterTree = ReturnType<typeof usePainterTree>;

/**
 * The containment tree: one lazy `view` read per newly expanded section or group (at most four at
 * a time, de-duplicated), cached per publication. Expansion is a preference per node id, bounded
 * and remembered per project and displayed root; an expansion that would break the 64-node or
 * depth-6 limit is refused whole and leaves the tree as it was.
 */
export function usePainterTree({
  pid,
  publication,
  rootId,
  rootLabel,
  version,
}: {
  pid: string;
  publication: Stamp | null;
  /** Displayed root: "overview" or a section/group id (Focus tree here). */
  rootId: string;
  rootLabel: string;
  /** Bump to re-read every loaded scope in place (task status, owner edits). */
  version: number;
}) {
  const store = useRef<Store>(emptyStore());
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const epoch = useRef(0);
  const controllers = useRef(new Set<AbortController>());
  const running = useRef(0);
  const waiting = useRef<Array<() => void>>([]);
  const storeKey = publication ? `${pid}:${publication.id}` : "";
  const keyRef = useRef(storeKey);
  const [loadingScopes, setLoadingScopes] = useState<ReadonlySet<string>>(new Set());

  // New project or publication: drop every cached read and cancel the obsolete requests.
  if (keyRef.current !== storeKey) {
    keyRef.current = storeKey;
    epoch.current += 1;
    store.current = emptyStore();
    for (const controller of controllers.current) controller.abort();
    controllers.current.clear();
    running.current = 0;
    waiting.current = [];
  }
  useEffect(
    () => () => {
      epoch.current += 1;
      for (const controller of controllers.current) controller.abort();
    },
    [],
  );

  const savedKey = `${pid}\0${rootId}`;
  const [expandedState, setExpandedState] = useState<{ key: string; ids: Set<string> }>(() => ({
    key: savedKey,
    ids: loadSaved(pid, rootId),
  }));
  let expanded = expandedState.ids;
  if (expandedState.key !== savedKey) {
    // A different project or displayed root: its own remembered expansion, read synchronously.
    expanded = loadSaved(pid, rootId);
    setExpandedState({ key: savedKey, ids: expanded });
  }
  const setExpanded = useCallback(
    (next: Set<string>) => {
      setExpandedState({ key: savedKey, ids: next });
      try {
        window.sessionStorage.setItem(
          treeKey(pid, rootId),
          JSON.stringify([...next].slice(0, MAX_NODES * 2)),
        );
      } catch {
        /* expansion stays in memory only */
      }
    },
    [pid, rootId, savedKey],
  );

  const gate = useCallback(async () => {
    if (running.current < CONCURRENCY) {
      running.current += 1;
      return;
    }
    await new Promise<void>((resolve) => waiting.current.push(resolve));
    running.current += 1;
  }, []);
  const release = useCallback(() => {
    running.current -= 1;
    waiting.current.shift()?.();
  }, []);

  /** Reads one scope's immediate display children. Resolves true when they are cached. */
  const load = useCallback(
    (scope: string, force = false): Promise<boolean> => {
      if (!publication) return Promise.resolve(false);
      const current = store.current;
      if (!force && current.children.has(scope)) return Promise.resolve(true);
      const pending = current.inflight.get(scope);
      if (pending) return pending;
      const mine = epoch.current;
      const controller = new AbortController();
      controllers.current.add(controller);
      setLoadingScopes((previous) => new Set(previous).add(scope));
      const task = (async () => {
        await gate();
        try {
          if (controller.signal.aborted) return false;
          const response = await api.runPainter<ModuleViewResult>(
            pid,
            { action: "view", at: publication.id, scope, includeRelationships: false },
            controller.signal,
          );
          if (epoch.current !== mine || controller.signal.aborted) return false;
          const entries = response.result.projection.cards.map(toEntry);
          entries.sort(compareSiblings);
          current.children.set(scope, entries);
          for (const entry of entries) current.entries.set(entry.id, entry);
          current.results.set(scope, response.result);
          current.errors.delete(scope);
          return true;
        } catch (error) {
          if (epoch.current === mine && !controller.signal.aborted)
            current.errors.set(
              scope,
              error instanceof Error ? error.message : "Could not read this branch",
            );
          return false;
        } finally {
          release();
          controllers.current.delete(controller);
          current.inflight.delete(scope);
          if (epoch.current === mine) {
            setLoadingScopes((previous) => {
              const next = new Set(previous);
              next.delete(scope);
              return next;
            });
            rerender();
          }
        }
      })();
      current.inflight.set(scope, task);
      return task;
    },
    [gate, pid, publication, release],
  );

  // The displayed root always loads; every expanded id loads lazily when it becomes reachable.
  const ordered = useMemo(
    () => materialize(rootId, mapOf(store.current.children), expanded),
    // `rerender` bumps this through the store ref
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rootId, expanded, store.current.children.size, loadingScopes],
  );
  useEffect(() => {
    if (!publication) return;
    void load(rootId);
    for (const id of ordered.pending) void load(id);
  }, [load, ordered.pending, publication, rootId]);

  // A newer status/owner version re-reads the loaded scopes in place; nothing is cleared first.
  const lastVersion = useRef(version);
  useEffect(() => {
    if (lastVersion.current === version) return;
    lastVersion.current = version;
    for (const scope of [...store.current.children.keys()]) void load(scope, true);
  }, [load, version]);

  const rootResult = store.current.results.get(rootId);
  const rootChildren = store.current.children.get(rootId);

  const nodes = useMemo<TreeNode[]>(() => {
    const { children, entries } = store.current;
    const out: TreeNode[] = [];
    const rootEntry = entries.get(rootId);
    for (const id of ordered.order) {
      const depth = ordered.depthOf.get(id)!;
      if (id === rootId) {
        out.push({
          id,
          parentId: null,
          depth: 0,
          kind: "root",
          label: id === "overview" ? rootLabel : (rootEntry?.label ?? rootLabel),
          fileCount: rootEntry?.fileCount ?? 0,
          expandable: false,
          expanded: true,
          posInSet: 1,
          setSize: 1,
          card: rootEntry?.card,
        });
        continue;
      }
      const entry = entries.get(id)!;
      const parentId = [...ordered.childrenOf].find(([, kids]) => kids.includes(id))?.[0] ?? rootId;
      const siblings = children.get(parentId) ?? [];
      const loadedChildren = children.get(id);
      const reported = reportedChildCount(entry.card);
      const expandable =
        entry.kind !== "file" &&
        (reported !== undefined
          ? reported > 0
          : loadedChildren
            ? loadedChildren.length > 0
            : entry.fileCount > 0);
      out.push({
        id,
        parentId,
        depth,
        kind: entry.kind,
        label: entry.label,
        fileCount: entry.fileCount,
        path: entry.path,
        role: entry.card.role,
        expandable,
        expanded: ordered.childrenOf.has(id),
        posInSet: siblings.findIndex((s) => s.id === id) + 1,
        setSize: siblings.length,
        card: entry.card,
      });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ordered, rootId, rootLabel, rootChildren, loadingScopes]);

  const toggle = useCallback(
    async (id: string): Promise<ToggleResult> => {
      if (expanded.has(id) && ordered.childrenOf.has(id)) {
        const next = new Set(expanded);
        next.delete(id);
        setExpanded(next);
        return { ok: true };
      }
      const loaded = await load(id);
      if (!loaded)
        return {
          ok: false,
          reason: "error",
          message: store.current.errors.get(id) ?? "Could not read this branch",
        };
      const next = new Set(expanded);
      next.add(id);
      const after = materialize(rootId, mapOf(store.current.children), next);
      if (!after.childrenOf.has(id) || after.skipped.size > ordered.skipped.size) {
        const depth = ordered.depthOf.get(id) ?? 0;
        const reason = depth + 1 > MAX_DEPTH ? "depth" : "nodes";
        return {
          ok: false,
          reason,
          message:
            reason === "depth"
              ? "This branch is too deep to draw here."
              : "Too many nodes to draw at once.",
        };
      }
      setExpanded(next);
      return { ok: true };
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [expanded, load, ordered, rootId, setExpanded],
  );

  const retry = useCallback((id: string) => load(id, true), [load]);

  /** Opens every ancestor on the path (root first), loading each level. Atomic against the limits. */
  const reveal = useCallback(
    async (path: readonly string[]): Promise<ToggleResult> => {
      let next = new Set(expanded);
      let scope = rootId;
      for (const target of path) {
        if (target === rootId) continue;
        if (!(await load(scope))) return { ok: false, reason: "error", message: "Unavailable" };
        let found = store.current.children.get(scope)?.find((e) => e.id === target);
        if (!found) {
          // The target may sit inside an automatic group of this scope.
          for (const group of store.current.children
            .get(scope)
            ?.filter((e) => e.kind === "group") ?? []) {
            if (!(await load(group.id))) continue;
            found = store.current.children.get(group.id)?.find((e) => e.id === target);
            if (found) {
              next.add(group.id);
              break;
            }
          }
        }
        if (!found) return { ok: false, reason: "error", message: "Not found in this tree" };
        if (target !== path[path.length - 1] || found.kind !== "file") next.add(target);
        scope = target;
      }
      if (path.length && store.current.entries.get(path[path.length - 1]!)?.kind !== "file")
        await load(scope);
      const after = materialize(rootId, mapOf(store.current.children), next);
      const last = path[path.length - 1];
      if (after.skipped.size > ordered.skipped.size || (last && !after.depthOf.has(last)))
        return { ok: false, reason: "nodes", message: "Too many nodes to draw at once." };
      setExpanded(next);
      return { ok: true };
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [expanded, load, ordered, rootId, setExpanded],
  );

  return {
    rootId,
    nodes,
    expanded,
    childrenOf: ordered.childrenOf,
    toggle,
    retry,
    reveal,
    /** Entry lookup for any id read so far (visible or not). */
    entryOf: (id: string) => store.current.entries.get(id),
    /** The cards of one scope as read (for Browse and status roll-ups). */
    cardsOf: (scope: string) => store.current.children.get(scope)?.map((entry) => entry.card),
    allCards: () => [...store.current.entries.values()].map((entry) => entry.card),
    result: rootResult,
    error: store.current.errors.get(rootId),
    loading: loadingScopes.has(rootId) || !rootChildren,
    loadingScopes,
    errorOf: (id: string) => store.current.errors.get(id),
    version: store.current.children.size,
    ready: Boolean(rootChildren),
  };
}

const mapOf = (children: Map<string, Entry[]>): Map<string, string[]> =>
  new Map([...children].map(([scope, entries]) => [scope, entries.map((entry) => entry.id)]));
