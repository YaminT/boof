import { useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { api } from "../api.js";
import type { PainterDependencyMatrix } from "../api-types.js";
import type { ModuleViewResult } from "./types.js";
import { compareSiblings, treeKey } from "./module-layout.js";
import { dependencyCycles } from "./dependency-cycles.js";
import { useDependencyPages } from "./useDependencyPages.js";
import { usePainter } from "./panel-context.js";

const btn =
  "focus-ring rounded-md border border-line bg-surface px-2 py-1 text-[13px] disabled:opacity-50";
type Cut = { ids: string[]; history: Array<{ label: string; ids: string[] }> };

export function PainterDependencies() {
  const { pid, publication, nav, projection, owner } = usePainter();
  const scope = nav.scope;
  const storageKey = `${treeKey(pid, scope)}:matrix:${publication?.id}:${owner.revision}`;
  const [saved, setSaved] = useState<{ key: string; cut: Cut } | null>(null);
  const initial = projection?.cards
    .slice()
    .sort(compareSiblings)
    .map((card) => card.id);
  const cut = saved?.key === storageKey ? saved.cut : { ids: initial ?? [], history: [] };
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(storageKey);
      if (raw) {
        const value = JSON.parse(raw) as Cut;
        if (Array.isArray(value.ids) && value.ids.length <= 64 && Array.isArray(value.history))
          setSaved({ key: storageKey, cut: value });
      }
    } catch {
      /* start with the overview partition */
    }
  }, [storageKey]);
  const update = (next: Cut) => {
    setSaved({ key: storageKey, cut: next });
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      /* memory only */
    }
  };
  const query = useDependencyPages<PainterDependencyMatrix>(
    pid,
    publication && initial
      ? {
          action: "view",
          at: publication.id,
          presentation: "dependencies",
          scope,
          axisIds: cut.ids,
        }
      : null,
  );
  const [table, setTable] = useState(false);
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [limited, setLimited] = useState<string>();
  const [hover, setHover] = useState<{ row: string; col: string }>();
  const [showCycles, setShowCycles] = useState(false);
  const axes = query.data?.axes ?? [];
  const rows = query.data?.rows ?? [];
  const cycles = useMemo(
    () =>
      dependencyCycles(
        axes.map((axis) => axis.id),
        rows,
      ),
    [axes, rows],
  );
  const cells = new Map(rows.map((row) => [`${row.fromId}\0${row.toId}`, row]));
  const names = new Map(axes.map((axis) => [axis.id, axis.label]));
  const open = (from: string, to: string) => nav.select({ kind: "edge", from, to });
  const epoch = useRef(storageKey);
  epoch.current = storageKey;
  const expand = async (id: string) => {
    if (!publication || busy) return;
    const mine = storageKey;
    setBusy(true);
    setError("");
    setLimited(undefined);
    try {
      const { result } = await api.runPainter<ModuleViewResult>(pid, {
        action: "view",
        at: publication.id,
        scope: id,
        includeRelationships: false,
      });
      if (epoch.current !== mine) return;
      if (result.ownerRevision !== query.data?.ownerRevision)
        throw new Error("The map changed. Refresh dependencies before expanding.");
      const children = result.projection.cards
        .slice()
        .sort(compareSiblings)
        .map((card) => card.id);
      if (!children.length) {
        setError("This axis has no children.");
        return;
      }
      if (cut.ids.length - 1 + children.length > 64) {
        setLimited(id);
        return;
      }
      update({
        ids: cut.ids.flatMap((axis) => (axis === id ? children : [axis])),
        history: [...cut.history, { label: names.get(id) ?? id, ids: cut.ids }],
      });
    } catch (cause) {
      if (epoch.current === mine)
        setError(cause instanceof Error ? cause.message : "Could not expand axis");
    } finally {
      if (epoch.current === mine) setBusy(false);
    }
  };
  const scroll = useRef<HTMLDivElement>(null);
  const virtual = useVirtualizer({
    count: axes.length,
    getScrollElement: () => scroll.current,
    estimateSize: () => 44,
    overscan: 4,
    scrollMargin: 96,
  });
  const virtualRows = virtual.getVirtualItems();
  const start = virtualRows[0]?.index ?? 0;
  const end = virtualRows.at(-1)?.index ?? Math.min(axes.length - 1, 16);
  const pairs = rows.filter((row) =>
    `${names.get(row.fromId)} ${names.get(row.toId)}`.toLowerCase().includes(search.toLowerCase()),
  );
  return (
    <section
      aria-label="Dependencies"
      data-testid="painter-dependencies"
      className="absolute inset-0 z-10 flex min-h-0 min-w-0 flex-col bg-page p-3"
    >
      <div className="flex shrink-0 flex-wrap items-center gap-2 pb-2">
        <h2 className="m-0 text-[16px] font-semibold">Dependencies</h2>
        <span data-testid="painter-matrix-summary">
          {query.data ? `${axes.length} axes · ${query.data.totalPairs} ordered pairs` : "Loading…"}
        </span>
        <button type="button" className={btn} aria-pressed={!table} onClick={() => setTable(false)}>
          Matrix
        </button>
        <button type="button" className={btn} aria-pressed={table} onClick={() => setTable(true)}>
          Ordered pairs
        </button>
        <button
          type="button"
          className={btn}
          disabled={!query.data}
          aria-expanded={showCycles}
          onClick={() => setShowCycles(!showCycles)}
        >
          {query.data ? `Cycles (${cycles.length})` : "Cycle analysis incomplete"}
        </button>
        {cut.history.length > 0 && (
          <button
            type="button"
            className={btn}
            disabled={busy}
            onClick={() => {
              const previous = cut.history.at(-1)!;
              update({ ids: previous.ids, history: cut.history.slice(0, -1) });
            }}
          >
            Collapse {cut.history.at(-1)!.label} axis
          </button>
        )}
      </div>
      <p className="m-0 pb-2 text-[12px] text-ink-muted">
        Static dependencies; row uses column.{" "}
        {scope === "overview"
          ? "Owned application and test files"
          : `Focused scope: ${projection?.scopeSummary?.label ?? scope}; outside scope omitted`}
        . Project files and external or unresolved endpoints are outside this matrix.
      </p>
      {(error || query.error) && (
        <p role="alert" className="m-0 pb-2">
          {error || query.error}{" "}
          <button
            type="button"
            className={btn}
            onClick={() => {
              setError("");
              query.refresh();
            }}
          >
            Refresh dependencies
          </button>
        </p>
      )}
      {limited && (
        <p role="status">
          64-axis limit. Search ordered pairs or{" "}
          <button
            type="button"
            className={btn}
            onClick={() =>
              nav.patchContext({ sec: limited, panel: undefined, view: "dependencies" })
            }
          >
            Focus dependencies here
          </button>
        </p>
      )}
      {showCycles && query.data && (
        <div
          aria-label="Cycle members"
          className="mb-2 max-h-32 overflow-auto rounded border border-line p-2 text-[13px]"
        >
          {cycles.length === 0
            ? "No cycles in this partition."
            : cycles.map((cycle) => (
                <p key={cycle[0]} className="m-0">
                  {cycle.some((id) => axes.find((axis) => axis.id === id)?.kind === "group")
                    ? "Cycle between these groups"
                    : "Cycle in this partition"}
                  : {cycle.map((id) => names.get(id)).join(", ")}. Expand axes to refine.
                </p>
              ))}
        </div>
      )}
      {table ? (
        <>
          <label className="mb-2 flex flex-wrap items-center gap-2 text-[13px]">
            Search ordered pairs
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              className="min-w-0 rounded border border-line bg-surface p-1"
            />
          </label>
          <div className="min-h-0 overflow-auto">
            <table aria-label="Ordered dependency pairs" className="w-full text-left text-[13px]">
              <thead className="sticky top-0 bg-surface">
                <tr>
                  <th>Source (uses)</th>
                  <th>Destination</th>
                  <th>Relations</th>
                </tr>
              </thead>
              <tbody>
                {pairs.map((row) => (
                  <tr key={`${row.fromId}:${row.toId}`}>
                    <td>{names.get(row.fromId)}</td>
                    <td>{names.get(row.toId)}</td>
                    <td>
                      <button
                        className={btn}
                        type="button"
                        aria-label={`${names.get(row.fromId)} uses ${names.get(row.toId)}: ${row.relationCount} relations`}
                        onClick={() => open(row.fromId, row.toId)}
                      >
                        {row.relationCount} · Details
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {query.data && !pairs.length && <p>No matching pairs.</p>}
          </div>
        </>
      ) : (
        <div
          ref={scroll}
          className="min-h-0 min-w-0 flex-1 overflow-auto rounded-lg border border-line"
          tabIndex={0}
          aria-label="Scrollable dependency matrix"
        >
          <table
            aria-label="Dependency matrix; row uses column"
            className="border-separate border-spacing-0 text-center text-[12px]"
            style={{ tableLayout: "fixed", width: 180 + axes.length * 88 }}
          >
            <thead className="sticky top-0 z-20 bg-surface">
              <tr style={{ height: 96 }}>
                <th
                  className="sticky left-0 z-30 border-b border-line bg-surface p-2 text-left"
                  style={{ width: 180 }}
                >
                  Row uses column
                  <br />
                  <span className="font-normal">— internal relations</span>
                </th>
                {axes.map((axis) => (
                  <th
                    key={axis.id}
                    scope="col"
                    data-testid="painter-matrix-axis"
                    data-axis-id={axis.id}
                    className="border-b border-l border-line bg-surface p-1 align-bottom"
                    style={{ width: 88 }}
                  >
                    <span className="block break-words">{axis.label}</span>
                    {axis.kind !== "file" && (
                      <button
                        type="button"
                        className={`${btn} mt-1 px-1 text-[11px]`}
                        disabled={busy || !query.data}
                        aria-label={`Expand axis ${axis.label}`}
                        onClick={() => void expand(axis.id)}
                      >
                        Expand axis
                      </button>
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {start > 0 && (
                <tr aria-hidden="true">
                  <td colSpan={axes.length + 1} style={{ height: start * 44 }} />
                </tr>
              )}
              {axes.slice(start, end + 1).map((axis) => (
                <tr key={axis.id} style={{ height: 44 }}>
                  <th
                    scope="row"
                    className="sticky left-0 z-10 border-b border-line bg-surface px-2 text-left"
                  >
                    {axis.label}
                  </th>
                  {axes.map((column) => {
                    const diagonal = axis.id === column.id;
                    const cell = cells.get(`${axis.id}\0${column.id}`);
                    const cycle =
                      showCycles &&
                      cycles.some(
                        (component) => component.includes(axis.id) && component.includes(column.id),
                      );
                    return (
                      <td
                        key={column.id}
                        data-testid="painter-matrix-cell"
                        data-from={axis.id}
                        data-to={column.id}
                        data-count={cell?.relationCount ?? 0}
                        data-diagonal={diagonal || undefined}
                        data-cycle={cycle || undefined}
                        className={`border-b border-l border-line p-0 ${cycle ? "outline outline-1 -outline-offset-2 outline-amber-600" : ""} ${hover?.row === axis.id || hover?.col === column.id ? "ring-1 ring-inset ring-accent-brand/30" : ""}`}
                        onMouseEnter={() => setHover({ row: axis.id, col: column.id })}
                        onMouseLeave={() => setHover(undefined)}
                      >
                        {diagonal ? (
                          <button
                            type="button"
                            className="focus-ring h-11 w-full text-ink-muted"
                            aria-label={`Internal relations; open ${axis.label}`}
                            onClick={() =>
                              nav.select(
                                axis.kind === "file"
                                  ? { kind: "node", id: axis.id }
                                  : { kind: "section", id: axis.id },
                              )
                            }
                          >
                            —
                          </button>
                        ) : cell ? (
                          <button
                            type="button"
                            className="focus-ring h-11 w-full font-medium"
                            style={{
                              backgroundColor: `color-mix(in srgb, var(--accent-brand, #2875c7) ${Math.min(42, 8 + Math.log2(cell.relationCount + 1) * 7)}%, transparent)`,
                            }}
                            aria-label={`${axis.label} uses ${column.label}: ${cell.relationCount} relations`}
                            onFocus={() => setHover({ row: axis.id, col: column.id })}
                            onBlur={() => setHover(undefined)}
                            onClick={() => open(axis.id, column.id)}
                          >
                            {cell.relationCount}
                          </button>
                        ) : null}
                      </td>
                    );
                  })}
                </tr>
              ))}
              {end < axes.length - 1 && (
                <tr aria-hidden="true">
                  <td colSpan={axes.length + 1} style={{ height: (axes.length - end - 1) * 44 }} />
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
