import { useEffect, useMemo, useState } from "react";
import type { PainterDependencyNeighbors } from "../api-types.js";
import { useDependencyPages } from "./useDependencyPages.js";
import { api } from "../api.js";
import type { PainterSelection } from "../lib/route.js";
import { sectionChain } from "./draft-overlay.js";
import { usePainter } from "./panel-context.js";
import { usePainterQuery } from "./usePainterQuery.js";
import type {
  ConnectionResult,
  EvidenceResult,
  ImpactResult,
  NodeRelations,
  PairResult,
  SectionDetail,
  Stamp,
} from "./types.js";

const btn =
  "focus-ring rounded-lg border border-line bg-surface px-3 py-1.5 text-[length:var(--text-body)] disabled:opacity-50";
const link = "focus-ring cursor-pointer bg-transparent p-0 text-left text-accent-brand underline";

/** `3 imports` when every relation is an import, otherwise `3 relations`. */
export function relationLabel(count: number, channels: Record<string, number> = {}) {
  const kinds = Object.keys(channels);
  const onlyImports = kinds.length === 1 && kinds[0] === "import";
  return `${count} ${onlyImports ? (count === 1 ? "import" : "imports") : count === 1 ? "relation" : "relations"}`;
}

/** One neighbour of the selected module or group, as the existing reads report it. */
export type NeighborRow = {
  key: string;
  /** Real section/group id of the neighbour; empty for an aggregate of several modules. */
  id: string;
  label: string;
  count: number;
  text: string;
  /** The row can open a directional connection (not an aggregate). */
  linkable: boolean;
  /** Section ids the neighbour stands for (for outlines and Reveal). */
  sectionIds: string[];
  inside?: string;
};

export type SelectionRelations = {
  id: string;
  kind: "module" | "file";
  loading: boolean;
  error?: string;
  modules?: { uses: NeighborRow[]; usedBy: NeighborRow[] };
  files?: { uses?: NodeRelations; usedBy?: NodeRelations };
};

/** Complete canonical neighbors, fetched only after node activation. */
export function useSelectionRelations(
  pid: string,
  publication: Stamp | null,
  selection: PainterSelection,
  _parentScope: string | undefined,
  enabled: boolean,
): SelectionRelations | undefined {
  const id = selection.kind === "section" || selection.kind === "node" ? selection.id : "";
  const on = enabled && Boolean(publication) && Boolean(id);
  const request = (direction: "uses" | "usedBy") =>
    on && publication
      ? {
          action: "view" as const,
          at: publication.id,
          presentation: "dependencies" as const,
          targetId: id,
          direction,
        }
      : null;
  const uses = useDependencyPages<PainterDependencyNeighbors>(pid, request("uses"));
  const usedBy = useDependencyPages<PainterDependencyNeighbors>(pid, request("usedBy"));
  return useMemo(() => {
    if (!on) return undefined;
    const rows = (data?: PainterDependencyNeighbors): NeighborRow[] =>
      (data?.rows ?? []).map((row) => ({
        key: row.neighborId,
        id: row.neighborId,
        label: row.label,
        count: row.relationCount,
        text: relationLabel(row.relationCount, row.channels),
        linkable: true,
        sectionIds: [row.neighborId],
        inside: row.ancestry.length
          ? `inside ${row.ancestry.map((part) => part.label).join(" / ")}`
          : undefined,
      }));
    return {
      id,
      kind: selection.kind === "node" ? "file" : "module",
      loading: uses.loading || usedBy.loading,
      error: uses.error ?? usedBy.error,
      modules:
        uses.data && usedBy.data ? { uses: rows(uses.data), usedBy: rows(usedBy.data) } : undefined,
    };
  }, [
    id,
    on,
    selection.kind,
    uses.data,
    uses.loading,
    uses.error,
    usedBy.data,
    usedBy.loading,
    usedBy.error,
  ]);
}

/** Proposed dependencies from the draft (kept apart from the observed rows and counts; never drawn in the tree). */
function ProposedRows({ direction, selfId }: { direction: "uses" | "usedBy"; selfId: string }) {
  const { draft, labelOf, sections, files } = usePainter();
  const title = direction === "uses" ? "Uses" : "Used by";
  const rows = (draft.batch?.intents ?? []).flatMap((intent) => {
    if (intent.kind !== "addArrow") return [];
    const mine = direction === "uses" ? intent.fromId : intent.toId;
    if (mine !== selfId && !sectionChain(mine, sections, files.byId).includes(selfId)) return [];
    return [{ id: intent.id, other: direction === "uses" ? intent.toId : intent.fromId }];
  });
  if (!rows.length) return null;
  return (
    <ul aria-label={`Proposed ${title}`} className="m-0 list-none border-t border-line p-0 pt-1">
      {rows.map((item) => (
        <li
          key={item.id}
          data-testid="painter-proposed-row"
          className="flex flex-wrap items-baseline gap-x-2 py-1"
        >
          <span className="font-medium">{labelOf(item.other)}</span>
          <span className="rounded-sm border border-dashed border-accent-brand px-1 text-[12px]">
            Proposed · Not sent
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Four neighbours per direction, then "Show all (N)": no list is cut off without its total. */
function NeighborList({
  direction,
  rows,
  loading,
  selfId,
}: {
  direction: "uses" | "usedBy";
  rows: NeighborRow[] | undefined;
  loading: boolean;
  selfId: string;
}) {
  const { nav, revealNode, labelOf } = usePainter();
  const [all, setAll] = useState(false);
  useEffect(() => setAll(false), [selfId]);
  const title = direction === "uses" ? "Uses" : "Used by";
  const shown = rows ? (all ? rows : rows.slice(0, 4)) : [];
  return (
    <section
      aria-label={title}
      data-testid={`painter-${direction === "uses" ? "uses" : "used-by"}`}
      className="grid gap-1 rounded-lg border border-line p-2"
    >
      <h3 className="m-0 font-medium">
        {title}
        {rows ? ` (${rows.length})` : ""}
      </h3>
      {!rows ? (
        <p className="m-0 text-ink-muted">{loading ? "Loading…" : "Unavailable."}</p>
      ) : rows.length === 0 ? (
        <p className="m-0 text-ink-muted">None.</p>
      ) : (
        <ul className="m-0 list-none p-0">
          {shown.map((row) => (
            <li
              key={row.key}
              data-testid="painter-dependency-row"
              data-neighbor={row.id || undefined}
              className="grid gap-0.5 border-b border-line py-1.5 last:border-b-0"
            >
              <span className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-medium">{row.label}</span>
                <span className="text-[12.5px] text-ink-muted">· {row.text}</span>
                {row.inside && <span className="text-[12.5px] text-ink-muted">{row.inside}</span>}
              </span>
              {row.linkable && (
                <span className="flex flex-wrap gap-3 text-[12.5px]">
                  <button
                    type="button"
                    className={link}
                    aria-label={`Details: ${
                      direction === "uses"
                        ? `${labelOf(selfId)} to ${row.label}`
                        : `${row.label} to ${labelOf(selfId)}`
                    }`}
                    onClick={() =>
                      nav.select(
                        direction === "uses"
                          ? { kind: "edge", from: selfId, to: row.id }
                          : { kind: "edge", from: row.id, to: selfId },
                      )
                    }
                  >
                    Connection details
                  </button>
                  <button
                    type="button"
                    className={link}
                    aria-label={`Reveal ${row.label} in tree`}
                    onClick={() => void revealNode(row.id)}
                  >
                    Reveal in tree
                  </button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      <ProposedRows direction={direction} selfId={selfId} />
      {rows && rows.length > 4 && !all && (
        <button type="button" className={`${link} justify-self-start`} onClick={() => setAll(true)}>
          Show all ({rows.length})
        </button>
      )}
    </section>
  );
}

const LEGEND = (
  <p
    data-testid="painter-relation-legend"
    className="m-0 flex flex-wrap gap-x-3 text-[12.5px] text-ink-muted"
  >
    <span>
      <span
        aria-hidden="true"
        className="inline-block h-2 w-2 rounded-sm border-2 border-blue-500"
      />{" "}
      Uses
    </span>
    <span>
      <span
        aria-hidden="true"
        className="inline-block h-2 w-2 rounded-sm border-2 border-amber-600"
      />{" "}
      Used by
    </span>
  </p>
);

export function Heading({ children }: { children: React.ReactNode }) {
  return <h2 className="m-0 text-[length:var(--text-section)] font-semibold">{children}</h2>;
}

/** Evidence opens as a nested panel view with its own Back, not another page region. */
export function EvidenceView({ evidenceId, onBack }: { evidenceId: string; onBack(): void }) {
  const { pid, publication } = usePainter();
  const [state, setState] = useState<{ result?: EvidenceResult; error?: string }>({});
  useEffect(() => {
    if (!publication) return;
    setState({});
    let active = true;
    api
      .runPainter<EvidenceResult>(pid, {
        action: "evidence",
        at: publication.id,
        evidenceId,
        excerpt: true,
      })
      .catch(() =>
        api.runPainter<EvidenceResult>(pid, { action: "evidence", at: publication.id, evidenceId }),
      )
      .then((response) => active && setState({ result: response.result }))
      .catch(
        (error: unknown) =>
          active && setState({ error: error instanceof Error ? error.message : "Unavailable" }),
      );
    return () => {
      active = false;
    };
  }, [evidenceId, pid, publication]);
  const evidence = state.result?.evidence;
  return (
    <section aria-label="Evidence" className="grid gap-2">
      <button type="button" className={`${btn} justify-self-start`} onClick={onBack}>
        ‹ Back
      </button>
      <h3 className="m-0 font-semibold">Source evidence</h3>
      {state.error && (
        <p role="alert" className="m-0 text-failed">
          {state.error}
        </p>
      )}
      {evidence && (
        <p className="m-0 break-all text-[13px]">
          <span className="font-mono">{evidence.path}</span>
          <br />
          Lines {evidence.start[0]}–{evidence.end[0]} · {evidence.rule} · {evidence.role}
        </p>
      )}
      {state.result?.excerpt && (
        <pre className="m-0 max-h-72 overflow-auto rounded-lg border border-line p-2 text-[12px]">
          {state.result.excerpt}
        </pre>
      )}
    </section>
  );
}

function Impact({ result }: { result?: ImpactResult }) {
  const { labelOf } = usePainter();
  if (!result) return <p className="m-0 text-ink-muted">Checking impact…</p>;
  const { items, tests, truncated } = result.answer;
  return (
    <div className="grid gap-2 text-[length:var(--text-body)]">
      <h3 className="m-0 font-medium">Callers</h3>
      {items.length === 0 ? (
        <p className="m-0 text-ink-muted">None found.</p>
      ) : (
        <ul className="m-0 list-none p-0">
          {items.map((item) => (
            <li key={item.nodeId}>
              {labelOf(item.nodeId) || item.label} · {item.kind} · distance {item.distance}
            </li>
          ))}
        </ul>
      )}
      <h3 className="m-0 font-medium">Tests</h3>
      {tests.length === 0 ? (
        <p className="m-0 text-ink-muted">No linked tests found.</p>
      ) : (
        <ul className="m-0 list-none p-0">
          {tests.map((item) => (
            <li key={item.nodeId}>
              {labelOf(item.nodeId) || item.label} · {item.reason}
            </li>
          ))}
        </ul>
      )}
      {truncated && <p className="m-0 text-ink-muted">Results are bounded; more may exist.</p>}
    </div>
  );
}

export function ImpactDetails({ id }: { id: string }) {
  const { pid, publication, labelOf } = usePainter();
  const request = publication
    ? {
        action: "impact" as const,
        at: publication.id,
        ...(id.startsWith("sec_") || id.startsWith("grp_") ? { sectionId: id } : { nodeId: id }),
      }
    : null;
  const query = usePainterQuery<ImpactResult>(pid, request);
  return (
    <section aria-label="Impact" className="grid gap-2">
      <Heading>Possible impact · {labelOf(id)}</Heading>
      <p className="m-0 text-ink-muted">
        Static analysis only: callers and tests reached by following imports.
      </p>
      {query.error && (
        <p role="alert" className="m-0 text-failed">
          {query.error}
        </p>
      )}
      {!query.error && <Impact result={query.data} />}
    </section>
  );
}

export function PairDetails({ a, b }: { a: string; b: string }) {
  const { pid, publication, labelOf, nav } = usePainter();
  const query = usePainterQuery<PairResult>(
    pid,
    publication ? { action: "pair", at: publication.id, a, b } : null,
  );
  const answer = query.data?.answer;
  const section = (title: string, side?: PairResult["answer"]["forward"]) => (
    <section className="grid gap-1 rounded-lg border border-line p-2" key={title}>
      <h3 className="m-0 font-medium">{title}</h3>
      {!side || (side.direct.length === 0 && side.paths.length === 0) ? (
        <p className="m-0 text-ink-muted">No direct or mediated dependency.</p>
      ) : (
        <ul className="m-0 list-none p-0">
          {side.direct.map((item) => (
            <li key={item.id}>
              Direct · {item.kind} · {item.operationKey}
            </li>
          ))}
          {side.paths.map((path, index) => (
            <li key={index}>Through {path.nodeIds.map((id) => labelOf(id)).join(" → ")}</li>
          ))}
        </ul>
      )}
      {side?.truncated && <p className="m-0 text-ink-muted">Paths are bounded.</p>}
    </section>
  );
  return (
    <section aria-label="Pair comparison" className="grid gap-2">
      <Heading>
        {labelOf(a)} ↔ {labelOf(b)}
      </Heading>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={btn}
          onClick={() => nav.select({ kind: "pair", a: b, b: a })}
        >
          Swap
        </button>
        <button type="button" className={btn} onClick={() => nav.clearSelection()}>
          Return
        </button>
      </div>
      {query.error && (
        <p role="alert" className="m-0 text-failed">
          {query.error}
        </p>
      )}
      {query.loading && <p className="m-0 text-ink-muted">Comparing…</p>}
      {answer && (
        <>
          {section(`${labelOf(a)} depends on ${labelOf(b)}`, answer.forward)}
          {section(`${labelOf(b)} depends on ${labelOf(a)}`, answer.reverse)}
          <section className="grid gap-1 rounded-lg border border-line p-2">
            <h3 className="m-0 font-medium">Shared dependencies and resources</h3>
            {(answer.sharedResources ?? []).length === 0 ? (
              <p className="m-0 text-ink-muted">None.</p>
            ) : (
              <ul className="m-0 list-none p-0">
                {answer.sharedResources.map((item) => (
                  <li key={item.nodeId}>
                    {item.label} · {item.reason}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </section>
  );
}

export function ConnectionDetails({ from, to }: { from: string; to: string }) {
  const ctx = usePainter();
  const { pid, publication, labelOf, pathOf, nav } = ctx;
  const [evidenceId, setEvidenceId] = useState("");
  const [picked, setPicked] = useState("");
  const query = usePainterQuery<ConnectionResult>(
    pid,
    publication
      ? {
          action: "connection",
          at: publication.id,
          fromId: from,
          toId: to,
          ...(from.startsWith("boundary_") || to.startsWith("boundary_")
            ? { scope: nav.scope }
            : {}),
        }
      : null,
  );
  const items = query.data?.items ?? [];
  const name = (id: string) => {
    const known = labelOf(id);
    return known === id ? (query.data?.endpoints?.[id]?.label ?? id) : known;
  };
  const active = items.find((item) => item.id === picked) ?? items[0];
  // Impact is a named action: nothing is requested until Linked tests is chosen.
  const [testsOpen, setTestsOpen] = useState(false);
  const impact = usePainterQuery<ImpactResult>(
    pid,
    publication && active && testsOpen
      ? { action: "impact", at: publication.id, relationId: active.id }
      : null,
  );
  if (evidenceId) return <EvidenceView evidenceId={evidenceId} onBack={() => setEvidenceId("")} />;
  return (
    <section aria-label="Connection details" className="grid gap-3">
      <Heading>
        {name(from)} → {name(to)}
      </Heading>
      <p className="m-0 text-ink-muted">
        Source depends on destination. Found by static analysis of the code.
        {query.data
          ? ` ${query.data.relationCount ?? query.data.total ?? items.length} relationships · ${query.data.operationCount ?? items.length} operations · ${query.data.siteCount ?? 0} evidence sites`
          : ""}
      </p>
      {query.loading && <p className="m-0 text-ink-muted">Loading connection…</p>}
      {query.error && (
        <p role="alert" className="m-0 text-failed">
          {query.error}
        </p>
      )}
      {query.data?.gaps?.map((gap) => (
        <p key={gap} role="status" className="m-0">
          {gap}
        </p>
      ))}
      {items.length > 0 && (
        <ul aria-label="Relations in this connection" className="m-0 grid list-none gap-2 p-0">
          {items.map((item) => {
            const ends = query.data?.endpoints ?? {};
            const source = (item.from && (ends[item.from]?.path ?? pathOf(item.from))) || "";
            const target = (item.to && (ends[item.to]?.path ?? pathOf(item.to))) || "";
            const symbols = [item.from, item.to].map((id) => (id ? ends[id]?.label : undefined));
            return (
              <li
                key={item.id}
                data-testid="painter-relation"
                className="grid gap-1 rounded-lg border border-line p-2"
              >
                <strong className="font-semibold">
                  {item.kind}: {item.operationKey}
                </strong>
                {symbols[0] && symbols[1] && symbols[0] !== symbols[1] && (
                  <span className="text-[12.5px] text-ink-muted">
                    {symbols[0]} → {symbols[1]}
                  </span>
                )}
                {source && (
                  <span className="break-all font-mono text-[12px]">
                    {source}
                    {target ? ` → ${target}` : ""}
                  </span>
                )}
                {item.basis && (
                  <span className="text-[12.5px] text-ink-muted">Evidence basis: {item.basis}</span>
                )}
                {Object.entries(item.contract ?? {}).map(([key, value]) => (
                  <span key={key} className="text-[12.5px]">
                    {key}:{" "}
                    {typeof value === "object" && value && "state" in value
                      ? String((value as { state: unknown }).state)
                      : "unknown"}
                  </span>
                ))}
                <span className="flex flex-wrap gap-3">
                  {item.evidence?.map((id, index) => (
                    <button
                      key={id}
                      type="button"
                      className={link}
                      aria-label={`Source evidence ${index + 1} for ${item.kind} ${item.operationKey}`}
                      onClick={() => setEvidenceId(id)}
                    >
                      Source evidence
                    </button>
                  ))}
                  <button
                    type="button"
                    className={link}
                    aria-pressed={testsOpen && active?.id === item.id}
                    onClick={() => {
                      setPicked(item.id);
                      setTestsOpen(true);
                    }}
                  >
                    Linked tests
                  </button>
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {active && testsOpen && (
        <section aria-label="Linked tests" className="grid gap-1 rounded-lg border border-line p-2">
          <h3 className="m-0 font-medium">Linked tests</h3>
          {impact.data ? (
            impact.data.answer.tests.length ? (
              <ul className="m-0 list-none p-0">
                {impact.data.answer.tests.map((test) => (
                  <li key={test.nodeId}>{labelOf(test.nodeId) || test.label}</li>
                ))}
              </ul>
            ) : (
              <p className="m-0 text-ink-muted">No linked tests found.</p>
            )
          ) : (
            <p className="m-0 text-ink-muted">Checking…</p>
          )}
        </section>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={btn}
          disabled={from.startsWith("boundary_") || to.startsWith("boundary_")}
          onClick={() => nav.select({ kind: "pair", a: from, b: to })}
        >
          Compare endpoints
        </button>
        <button
          type="button"
          className={btn}
          disabled={items.length === 0}
          onClick={() => {
            for (const item of items.slice(0, 50)) ctx.prompt.addTarget(item.id);
            nav.openPanel("prompt");
          }}
        >
          Add prompt for this arrow
        </button>
        <button
          type="button"
          className={btn}
          disabled={!ctx.caps.edit || items.length === 0}
          onClick={() => ctx.editor.open({ kind: "deleteArrow", fromId: from, toId: to })}
        >
          Delete arrow
        </button>
        <button type="button" className={btn} onClick={() => nav.clearSelection()}>
          Close
        </button>
      </div>
    </section>
  );
}

export function FileDetails({ id }: { id: string }) {
  const ctx = usePainter();
  const { pid, publication, labelOf, pathOf, nav, caps, owner } = ctx;
  const relations = ctx.relations?.id === id ? ctx.relations : undefined;
  const summary = usePainterQuery<{
    node: { evidence?: string[]; kind?: string; role?: string };
    gaps?: string[];
  }>(
    pid,
    publication ? { action: "node", at: publication.id, nodeId: id, section: "summary" } : null,
  );
  const edit = owner.edits.find((item) => item.target === id && item.scope === nav.scope);
  const [note, setNote] = useState(edit?.note ?? "");
  const [evidenceId, setEvidenceId] = useState("");
  useEffect(() => setNote(edit?.note ?? ""), [edit?.note, id]);
  if (evidenceId) return <EvidenceView evidenceId={evidenceId} onBack={() => setEvidenceId("")} />;
  const evidence = summary.data?.node.evidence ?? [];
  return (
    <section aria-label="Node details" className="grid gap-3">
      <Heading>{labelOf(id)}</Heading>
      <p data-testid="painter-file-path" className="m-0 break-all font-mono text-[13px]">
        {pathOf(id)}
      </p>
      {summary.data?.gaps?.map((gap) => (
        <p key={gap} role="status" className="m-0">
          {gap}
        </p>
      ))}
      {LEGEND}
      {relations?.error && <p role="alert">{relations.error}</p>}
      <NeighborList
        direction="uses"
        rows={relations?.modules?.uses}
        loading={relations?.loading ?? true}
        selfId={id}
      />
      <NeighborList
        direction="usedBy"
        rows={relations?.modules?.usedBy}
        loading={relations?.loading ?? true}
        selfId={id}
      />
      {evidence.length > 0 && (
        <section aria-label="Evidence" className="grid gap-1 rounded-lg border border-line p-2">
          <h3 className="m-0 font-medium">Evidence</h3>
          <button type="button" className={link} onClick={() => setEvidenceId(evidence[0]!)}>
            Show definition evidence ({evidence.length})
          </button>
        </section>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={btn}
          onClick={() => {
            ctx.prompt.addTarget(id);
            nav.openPanel("prompt");
          }}
        >
          Add prompt
        </button>
        <button type="button" className={btn} onClick={() => nav.select({ kind: "impact", id })}>
          Impact
        </button>
        <button
          type="button"
          className={btn}
          disabled={!caps.edit}
          onClick={() => ctx.editor.open({ kind: "connect", fromId: id })}
        >
          Connect from selection
        </button>
        <button
          type="button"
          className={btn}
          disabled={!caps.edit}
          onClick={() => ctx.editor.open({ kind: "moveFile", fileId: id })}
        >
          Move to…
        </button>
        <button
          type="button"
          className={btn}
          disabled={!caps.edit}
          onClick={() =>
            ctx.editor.open({
              kind: "moveFile",
              fileId: id,
              destinationId: ctx.files.byId.get(id)?.sectionId ?? undefined,
            })
          }
        >
          Rename
        </button>
        <button
          type="button"
          className={btn}
          disabled={!caps.edit}
          onClick={() => ctx.editor.open({ kind: "deleteCode", fileId: id })}
        >
          Delete code
        </button>
      </div>
      <label className="grid gap-1 font-medium">
        Note (map only)
        <textarea
          value={note}
          disabled={!caps.edit}
          rows={3}
          className="rounded-lg border border-line bg-page p-2 font-normal"
          onChange={(event) => setNote(event.target.value)}
        />
      </label>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={btn}
          disabled={!caps.edit || note === (edit?.note ?? "")}
          onClick={() => void ctx.saveNodeEdit(id, { note })}
        >
          Save note
        </button>
        <button
          type="button"
          className={btn}
          aria-pressed={edit?.pinned === true}
          disabled={!caps.edit}
          onClick={() => void ctx.saveNodeEdit(id, { pinned: !(edit?.pinned === true) })}
        >
          {edit?.pinned ? "Unpin" : "Pin"}
        </button>
      </div>
      {!caps.edit && (
        <p className="m-0 text-ink-muted">Saving notes needs the painter:edit permission.</p>
      )}
      {ctx.editError && (
        <p role="alert" className="m-0 text-failed">
          {ctx.editError}
        </p>
      )}
    </section>
  );
}

export function ModuleDetails({ id }: { id: string }) {
  const ctx = usePainter();
  const { pid, publication, nav, caps, labelOf } = ctx;
  const query = usePainterQuery<SectionDetail>(
    pid,
    publication ? { action: "section", at: publication.id, sectionId: id } : null,
  );
  const section = query.data?.section;
  const [name, setName] = useState("");
  const currentLabel = labelOf(id);
  useEffect(() => setName(currentLabel), [currentLabel]);
  const relations = ctx.relations?.id === id ? ctx.relations : undefined;
  const automatic = section?.automatic === true || !ctx.sections.some((item) => item.id === id);
  const isRoot = id === ctx.tree.rootId;
  return (
    <section aria-label="Module details" className="grid gap-3">
      <Heading>{labelOf(id)}</Heading>
      {query.error && (
        <p role="alert" className="m-0 text-failed">
          {query.error}
        </p>
      )}
      {section && (
        <>
          <p data-testid="painter-details-purpose" className="m-0">
            {automatic ? "Automatic group" : section.purpose || "No purpose recorded."}
          </p>
          <p data-testid="painter-details-files" className="m-0 text-ink-muted">
            {section.fileCount} {section.fileCount === 1 ? "file" : "files"} in this{" "}
            {automatic ? "group" : "module"} and its children
            {automatic ? " · Automatic group, not a code feature" : ""}
          </p>
          {query.data && query.data.ancestors.length > 0 && (
            <p className="m-0 text-ink-muted">
              In {query.data.ancestors.map((ancestor) => ancestor.label).join(" / ")}
            </p>
          )}
        </>
      )}
      <ModuleTaskText id={id} />
      {!isRoot && (
        <>
          {LEGEND}
          {relations?.error && (
            <p role="alert" className="m-0 text-failed">
              {relations.error}
            </p>
          )}
          <NeighborList
            direction="uses"
            rows={relations?.modules?.uses}
            loading={relations?.loading ?? true}
            selfId={id}
          />
          <NeighborList
            direction="usedBy"
            rows={relations?.modules?.usedBy}
            loading={relations?.loading ?? true}
            selfId={id}
          />
        </>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={btn} onClick={() => nav.openScope(id)}>
          Focus tree here
        </button>
        <button
          type="button"
          className={btn}
          onClick={() => {
            ctx.prompt.addTarget(id);
            nav.openPanel("prompt");
          }}
        >
          Add prompt
        </button>
        <button type="button" className={btn} onClick={() => nav.select({ kind: "impact", id })}>
          Impact
        </button>
        <button type="button" className={btn} onClick={() => nav.openPanel("tools")}>
          Compare with…
        </button>
      </div>
      {!automatic && (
        <section aria-label="Change code" className="grid gap-2 rounded-lg border border-line p-2">
          <h3 className="m-0 font-medium">Change code · reviewed draft</h3>
          <div className="flex flex-wrap gap-2">
            {(
              [
                ["Connect from selection", { kind: "connect", fromId: id }],
                ["Add child", { kind: "addModule", parentId: id }],
                ["Rename code", { kind: "renameCode", sectionId: id }],
                ["Split", { kind: "split", sectionId: id }],
                ["Merge", { kind: "merge", sectionId: id }],
                ["Delete code", { kind: "deleteCode", sectionId: id }],
                ["Move to…", { kind: "moveModule", sectionId: id }],
              ] as const
            ).map(([label, form]) => (
              <button
                key={label}
                type="button"
                className={btn}
                disabled={!caps.edit}
                onClick={() => ctx.editor.open(form)}
              >
                {label}
              </button>
            ))}
          </div>
          {!caps.edit && (
            <p className="m-0 text-ink-muted">Draft edits need the painter:edit permission.</p>
          )}
        </section>
      )}
      {automatic && (
        <p className="m-0 text-ink-muted">
          Automatic groups only keep the tree readable. They cannot be renamed, moved or used as
          code destinations.{" "}
          <button type="button" className={link} onClick={() => nav.openContents(id)}>
            Open contents list
          </button>
        </p>
      )}
      {!automatic && (
        <form
          className="grid gap-2 rounded-lg border border-line p-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (name.trim() && name.trim() !== section?.label)
              void ctx.renameSection(id, name.trim());
          }}
        >
          <label className="grid gap-1 font-medium">
            Rename display label · Map only
            <input
              value={name}
              disabled={!caps.edit}
              maxLength={80}
              className="rounded-lg border border-line bg-page p-2 font-normal"
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <button
            type="submit"
            className={`${btn} justify-self-start`}
            disabled={!caps.edit || !name.trim() || name.trim() === currentLabel}
          >
            Rename label
          </button>
          <p className="m-0 text-ink-muted">
            Changes the name on the map only. It does not rename any folder or file.
            {!caps.edit ? " Needs the painter:edit permission." : ""}
          </p>
          <button
            type="button"
            className={`${btn} justify-self-start`}
            disabled={!caps.edit}
            onClick={() => void ctx.removeSection(id)}
          >
            Remove from map · Map only
          </button>
        </form>
      )}
      {ctx.editError && (
        <p role="alert" className="m-0 text-failed">
          {ctx.editError}
        </p>
      )}
    </section>
  );
}

/** Task text for the selected node: only here, never on the idle tree. */
function ModuleTaskText({ id }: { id: string }) {
  const { tree, statusFor } = usePainter();
  const entry = tree.entryOf(id);
  const status = statusFor(id);
  if (!entry && status.state === "none") return null;
  return (
    <p data-testid="painter-details-tasks" className="m-0 text-ink-muted">
      {status.state === "unavailable" ? "Tasks unavailable" : status.label}
    </p>
  );
}
