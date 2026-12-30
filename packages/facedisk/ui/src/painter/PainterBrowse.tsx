import { useEffect, useMemo, useState } from "react";
import type { PainterBrowseView } from "../lib/route.js";
import { usePainter, type PainterSection } from "./panel-context.js";
import { Heading } from "./PainterDetails.js";
import { usePainterQuery } from "./usePainterQuery.js";
import type { FileItem, ModuleViewResult, Page, Projection } from "./types.js";

const btn =
  "focus-ring rounded-lg border border-line bg-surface px-3 py-1.5 text-[length:var(--text-body)] disabled:opacity-50";
const link = "focus-ring cursor-pointer bg-transparent p-0 text-left text-accent-brand underline";
const TITLES: Record<PainterBrowseView, string> = {
  modules: "Modules",
  files: "Files",
  connections: "Connections",
  removed: "Removed",
  search: "Search",
  coverage: "Coverage",
  technical: "Technical",
};
const TAB_ORDER: PainterBrowseView[] = ["modules", "files", "connections", "removed", "technical"];

export function BrowseView() {
  const { nav } = usePainter();
  const view = nav.context?.browse ?? "modules";
  return (
    <div className="grid gap-3">
      <nav aria-label="Browse lists" className="flex flex-wrap gap-1.5">
        {TAB_ORDER.map((item) => (
          <button
            key={item}
            type="button"
            aria-pressed={view === item}
            className={`focus-ring rounded-full border px-3 py-1 text-[13px] ${
              view === item
                ? "border-accent-brand bg-accent text-ink"
                : "border-line text-ink-muted"
            }`}
            onClick={() => nav.openPanel("browse", item)}
          >
            {TITLES[item]}
          </button>
        ))}
        {(view === "search" || view === "coverage") && (
          <span className="px-2 py-1 text-[13px] font-semibold">{TITLES[view]}</span>
        )}
      </nav>
      {view === "modules" && <ModulesList />}
      {view === "files" && <FilesList />}
      {view === "connections" && <ConnectionsList />}
      {view === "removed" && <RemovedList />}
      {view === "search" && <SearchResults />}
      {view === "coverage" && <CoverageView />}
      {view === "technical" && <TechnicalViews />}
    </div>
  );
}

function ModulesList() {
  const { sections, nav, prompt } = usePainter();
  const rows = useMemo(() => {
    const byParent = new Map<string, PainterSection[]>();
    for (const section of sections)
      byParent.set(section.parentId ?? "", [
        ...(byParent.get(section.parentId ?? "") ?? []),
        section,
      ]);
    const out: Array<{ section: PainterSection; depth: number }> = [];
    const walk = (parent: string, depth: number) => {
      for (const section of (byParent.get(parent) ?? []).sort((a, b) =>
        a.label.localeCompare(b.label),
      )) {
        out.push({ section, depth });
        walk(section.id, depth + 1);
      }
    };
    walk("", 0);
    return out;
  }, [sections]);
  return (
    <section aria-label="Modules" className="grid gap-2">
      <Heading>Modules</Heading>
      {rows.length === 0 ? (
        <p className="m-0 text-ink-muted">
          No modules yet. Files and Coverage still list the project's inventory.
        </p>
      ) : (
        <ul aria-label="Module list" className="m-0 list-none p-0">
          {rows.map(({ section, depth }) => (
            <li
              key={section.id}
              className="flex flex-wrap items-center gap-2 border-b border-line py-1.5"
              style={{ paddingLeft: depth * 16 }}
            >
              <input
                type="checkbox"
                aria-label={`Select ${section.label} for a prompt`}
                checked={prompt.targets.includes(section.id)}
                onChange={() => prompt.toggleTarget(section.id)}
              />
              <button type="button" className={link} onClick={() => nav.openScope(section.id)}>
                Open {section.label}
              </button>
              <button
                type="button"
                className={link}
                aria-label={`Details for ${section.label}`}
                onClick={() => nav.select({ kind: "section", id: section.id })}
              >
                Details
              </button>
              {section.purpose && (
                <span className="w-full text-[12px] text-ink-muted">{String(section.purpose)}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function FilesList() {
  const { pid, publication, nav, prompt } = usePainter();
  const [category, setCategory] = useState<"all" | "application" | "project">("all");
  const [cursor, setCursor] = useState<string | undefined>();
  const [loaded, setLoaded] = useState<FileItem[]>([]);
  const [term, setTerm] = useState("");
  const base = {
    action: "files" as const,
    at: publication?.id ?? "",
    pageSize: 200,
    term,
    category,
  };
  const page = usePainterQuery<Page<FileItem>>(pid, publication ? { ...base, cursor } : null);
  const app = usePainterQuery<Page<FileItem>>(
    pid,
    publication
      ? { action: "files", at: publication.id, category: "application", pageSize: 1 }
      : null,
  );
  const project = usePainterQuery<Page<FileItem>>(
    pid,
    publication ? { action: "files", at: publication.id, category: "project", pageSize: 1 } : null,
  );
  useEffect(() => {
    setCursor(undefined);
    setLoaded([]);
  }, [category, term, publication?.id]);
  const items = useMemo(() => {
    const merged = new Map<string, FileItem>();
    for (const item of [...loaded, ...(page.data?.items ?? [])]) merged.set(item.id, item);
    return [...merged.values()];
  }, [loaded, page.data]);
  const open = (file: FileItem) =>
    nav.select({ kind: "node", id: file.id }, "details", file.sectionId ?? nav.scope);
  return (
    <section aria-label="Files" className="grid gap-2">
      <Heading>Files</Heading>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="File category">
        {(
          [
            ["all", "All", (app.data?.total ?? 0) + (project.data?.total ?? 0)],
            ["application", "Application and test files", app.data?.total ?? 0],
            ["project", "Project files", project.data?.total ?? 0],
          ] as const
        ).map(([id, label, count]) => (
          <button
            key={id}
            type="button"
            aria-pressed={category === id}
            className={`focus-ring rounded-full border px-3 py-1 text-[13px] ${
              category === id ? "border-accent-brand bg-accent" : "border-line"
            }`}
            onClick={() => setCategory(id)}
          >
            {label} ({count})
          </button>
        ))}
      </div>
      <p role="status" data-testid="painter-file-totals" className="m-0 text-ink-muted">
        {app.data?.total ?? "…"} application and test files · {project.data?.total ?? "…"} project
        files · {(app.data?.total ?? 0) + (project.data?.total ?? 0)} total
      </p>
      <input
        type="search"
        aria-label="Filter files"
        placeholder="Filter by name or path"
        value={term}
        className="rounded-lg border border-line bg-page px-2 py-1.5"
        onChange={(event) => setTerm(event.target.value)}
      />
      {page.error && (
        <p role="alert" className="m-0 text-failed">
          {page.error}
        </p>
      )}
      <ul aria-label="File list" className="m-0 list-none p-0">
        {items.map((file) => (
          <li key={file.id} className="flex items-center gap-2 border-b border-line py-1.5">
            <input
              type="checkbox"
              aria-label={`Select ${file.path} for a prompt`}
              checked={prompt.targets.includes(file.id)}
              onChange={() => prompt.toggleTarget(file.id)}
            />
            <button
              type="button"
              className={`${link} break-all font-mono text-[12.5px]`}
              data-testid="painter-file-row"
              onClick={() => open(file)}
            >
              {file.path}
            </button>
            <span className="ml-auto shrink-0 text-[12px] text-ink-muted">
              {file.sectionId ? (file.role ?? "") : "Project file"}
            </span>
          </li>
        ))}
      </ul>
      {page.data?.nextCursor && (
        <button
          type="button"
          className={btn}
          onClick={() => {
            setLoaded(items);
            setCursor(page.data!.nextCursor);
          }}
        >
          Show more ({items.length} of {page.data.total})
        </button>
      )}
    </section>
  );
}

function ConnectionsList() {
  const { pid, publication, nav, labelOf, projection } = usePainter();
  const all = usePainterQuery<ModuleViewResult>(
    pid,
    publication ? { action: "view", at: publication.id, scope: nav.scope, density: "all" } : null,
  );
  const shown = all.data?.projection ?? projection;
  return (
    <section aria-label="Connections" className="grid gap-2">
      <Heading>Connections</Heading>
      <p role="status" className="m-0 text-ink-muted">
        {shown ? `${shown.totalBundles} at this level` : "Loading…"}
        {projection && projection.hiddenBundles > 0
          ? ` · ${projection.totalBundles - projection.hiddenBundles} of ${projection.totalBundles} drawn`
          : ""}
      </p>
      <ul aria-label="Connections list" className="m-0 list-none p-0">
        {(shown?.bundles ?? []).map((bundle) => (
          <li
            key={bundle.id}
            className="flex flex-wrap items-center gap-2 border-b border-line py-1.5"
          >
            <span>
              {labelOf(bundle.fromId)} → {labelOf(bundle.toId)}
            </span>
            <button
              type="button"
              className={link}
              aria-label={`Details: ${labelOf(bundle.fromId)} to ${labelOf(bundle.toId)}`}
              onClick={() => nav.select({ kind: "edge", from: bundle.fromId, to: bundle.toId })}
            >
              {bundle.relationCount} {bundle.relationCount === 1 ? "import" : "imports"} · Details
            </button>
          </li>
        ))}
      </ul>
      {shown && shown.boundaries.length > 0 && (
        <p className="m-0 text-ink-muted">
          Outside this module: {shown.boundaries.map((boundary) => boundary.label).join(", ")}
        </p>
      )}
    </section>
  );
}

function RemovedList() {
  const ctx = usePainter();
  const { owner, files, labelOf } = ctx;
  const [target, setTarget] = useState<Record<string, string>>({});
  const removed = [...owner.removed];
  return (
    <section aria-label="Removed node edits" className="grid gap-2">
      <Heading>Removed</Heading>
      <p className="m-0 text-ink-muted">
        Notes and pins whose file is no longer in the map. Reattach one to a current file.
      </p>
      {ctx.canUndoReattach && (
        <button
          type="button"
          className={`${btn} justify-self-start`}
          onClick={() => void ctx.undoReattach()}
        >
          Undo reattachment
        </button>
      )}
      {removed.length === 0 && <p className="m-0 text-ink-muted">Nothing was removed.</p>}
      <ul className="m-0 list-none p-0">
        {removed.map((id) => {
          const edit = owner.edits.find((item) => item.target === id);
          return (
            <li key={id} className="grid gap-1 border-b border-line py-2">
              <span className="break-all font-mono text-[12.5px]">{labelOf(id)}</span>
              {edit?.note && <span>{edit.note}</span>}
              <label className="grid gap-1">
                Reattach {labelOf(id)} to
                <select
                  value={target[id] ?? ""}
                  className="rounded-lg border border-line bg-page p-1.5"
                  onChange={(event) => setTarget({ ...target, [id]: event.target.value })}
                >
                  <option value="">Choose a file</option>
                  {files.items
                    .filter((file) => file.kind === "file")
                    .map((file) => (
                      <option key={file.id} value={file.id}>
                        {file.path}
                      </option>
                    ))}
                </select>
              </label>
              <button
                type="button"
                className={`${btn} justify-self-start`}
                disabled={!ctx.caps.edit || !target[id]}
                onClick={() => void ctx.reattach(id, target[id]!)}
              >
                Reattach
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

type SearchItem = FileItem & { kind: "file" | "module" };

function SearchResults() {
  const { pid, publication, nav } = usePainter();
  const term = nav.context?.q ?? "";
  const [cursor, setCursor] = useState<string | undefined>();
  const [more, setMore] = useState<SearchItem[]>([]);
  useEffect(() => {
    setCursor(undefined);
    setMore([]);
  }, [term, publication?.id]);
  const query = usePainterQuery<Page<SearchItem>>(
    pid,
    publication && term.trim()
      ? { action: "search", at: publication.id, term: term.trim(), scope: "overview", cursor }
      : null,
  );
  const items = [...more, ...(query.data?.items ?? [])];
  const open = (item: SearchItem) => {
    const owner = item.ancestors.at(-1)?.id;
    if (item.kind === "file")
      nav.select({ kind: "node", id: item.id }, "details", item.sectionId ?? owner ?? "overview");
    else {
      const parent = item.ancestors.at(-2)?.id ?? "overview";
      nav.select({ kind: "section", id: item.id }, "details", parent);
    }
  };
  return (
    <section aria-label="Search results" className="grid gap-2">
      <Heading>Search results{term ? ` for “${term}”` : ""}</Heading>
      {!term.trim() && (
        <p className="m-0 text-ink-muted">Type in Search to find modules and files.</p>
      )}
      {query.error && (
        <p role="alert" className="m-0 text-failed">
          {query.error}
        </p>
      )}
      {query.loading && (
        <p role="status" className="m-0 text-ink-muted">
          Searching…
        </p>
      )}
      {term.trim() && !query.loading && !query.error && items.length === 0 && (
        <p role="status" className="m-0 text-ink-muted">
          No matches in this snapshot.
        </p>
      )}
      <ul aria-label="Search matches" className="m-0 list-none p-0">
        {items.map((item) => (
          <li key={`${item.kind}:${item.id}`} className="grid gap-0.5 border-b border-line py-1.5">
            <button type="button" className={`${link} break-all`} onClick={() => open(item)}>
              {item.kind === "module" ? `Module · ${item.label}` : item.path}
            </button>
            <span className="text-[12px] text-ink-muted">
              In{" "}
              {item.ancestors.length
                ? item.ancestors.map((a) => a.label).join(" / ")
                : "Project files"}
            </span>
          </li>
        ))}
      </ul>
      {query.data?.nextCursor && (
        <button
          type="button"
          className={btn}
          onClick={() => {
            setMore(items);
            setCursor(query.data!.nextCursor);
          }}
        >
          Show more ({items.length} of {query.data.total})
        </button>
      )}
    </section>
  );
}

function CoverageView() {
  const { pid, publication, paint, caps } = usePainter();
  const query = usePainterQuery<{
    coverage?: Record<string, unknown>;
    projectFileIds?: string[];
    inventoryOnlyFileIds?: string[];
    assignmentConflicts?: unknown[];
    moduleDeclaration?: { status: string; error?: string };
  }>(pid, publication ? { action: "coverage", at: publication.id } : null);
  const data = query.data;
  return (
    <section aria-label="Coverage" className="grid gap-2">
      <Heading>Coverage and source</Heading>
      {publication && (
        <p className="m-0 text-ink-muted">
          Last successful snapshot · generation {publication.generation} ·{" "}
          {publication.digest.slice(0, 12)}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={btn}
          disabled={paint.busy || !caps.refresh}
          onClick={paint.run}
        >
          {paint.busy ? "Painting…" : "Paint now"}
        </button>
        {paint.busy && (
          <button type="button" className={btn} onClick={paint.cancel}>
            Cancel paint
          </button>
        )}
        <button
          type="button"
          className={btn}
          aria-pressed={paint.following}
          disabled={!caps.refresh || paint.followBusy}
          onClick={paint.toggleFollow}
        >
          {paint.following ? "Follow saves on" : "Follow saves"}
        </button>
      </div>
      <p role="status" className="m-0 text-ink-muted">
        {paint.status}
      </p>
      {query.error && (
        <p role="alert" className="m-0 text-failed">
          {query.error}
        </p>
      )}
      {data && (
        <>
          <ul aria-label="Coverage facts" className="m-0 list-none p-0">
            {Object.entries(data.coverage ?? {}).map(([key, value]) => (
              <li key={key}>
                {key}:{" "}
                {Array.isArray(value)
                  ? `${value.length} item${value.length === 1 ? "" : "s"}`
                  : typeof value === "object" && value
                    ? JSON.stringify(value).slice(0, 160)
                    : String(value)}
              </li>
            ))}
            <li>Project files outside modules: {data.projectFileIds?.length ?? 0}</li>
            <li>Inventory-only files (not analyzed): {data.inventoryOnlyFileIds?.length ?? 0}</li>
            <li>Assignment conflicts: {data.assignmentConflicts?.length ?? 0}</li>
          </ul>
          {data.moduleDeclaration && data.moduleDeclaration.status === "invalid" && (
            <p role="alert" className="m-0 text-failed">
              painter.modules.json is invalid: {data.moduleDeclaration.error}
            </p>
          )}
        </>
      )}
    </section>
  );
}

function TechnicalViews() {
  const { pid, publication, nav, labelOf } = usePainter();
  const [mode, setMode] = useState<"packages" | "systems" | "files">("packages");
  const [servicesOnly, setServicesOnly] = useState(false);
  const query = usePainterQuery<{ projection: Projection }>(
    pid,
    publication ? { action: "view", at: publication.id, mode, servicesOnly } : null,
  );
  const projection = query.data?.projection;
  const name = (id: string) =>
    projection?.nodes.find((node) => node.id === id)?.label ?? labelOf(id);
  return (
    <section aria-label="Technical views" className="grid gap-2">
      <Heading>Technical views</Heading>
      <p className="m-0 text-ink-muted">Analyzer packages and services, outside the feature map.</p>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Technical view">
        {(["systems", "packages", "files"] as const).map((item) => (
          <button
            key={item}
            type="button"
            aria-pressed={mode === item}
            className={`focus-ring rounded-full border px-3 py-1 text-[13px] ${
              mode === item ? "border-accent-brand bg-accent" : "border-line"
            }`}
            onClick={() => setMode(item)}
          >
            {item === "files" ? "Files index" : item[0]!.toUpperCase() + item.slice(1)}
          </button>
        ))}
        <button
          type="button"
          aria-pressed={servicesOnly}
          className="focus-ring rounded-full border border-line px-3 py-1 text-[13px]"
          onClick={() => setServicesOnly(!servicesOnly)}
        >
          Services only
        </button>
      </div>
      {query.error && (
        <p role="alert" className="m-0 text-failed">
          {query.error}
        </p>
      )}
      <ul aria-label="Technical nodes" className="m-0 list-none p-0">
        {(projection?.nodes ?? []).slice(0, 200).map((node) => (
          <li key={node.id} className="flex items-center gap-2 border-b border-line py-1">
            <button
              type="button"
              className={link}
              onClick={() => nav.select({ kind: "node", id: node.id })}
            >
              {node.label}
            </button>
            <span className="text-[12px] text-ink-muted">{node.kind}</span>
          </li>
        ))}
      </ul>
      <ul aria-label="Technical connections" className="m-0 list-none p-0">
        {(projection?.bundles ?? []).slice(0, 100).map((bundle) => (
          <li key={bundle.id} className="py-1">
            <button
              type="button"
              className={link}
              aria-label={`Details: ${name(bundle.fromId)} to ${name(bundle.toId)}`}
              onClick={() => nav.select({ kind: "edge", from: bundle.fromId, to: bundle.toId })}
            >
              {name(bundle.fromId)} → {name(bundle.toId)} ({bundle.relationCount})
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
