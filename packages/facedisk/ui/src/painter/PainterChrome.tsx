import { useEffect, useRef, useState } from "react";
import type { Crumb } from "./PainterWorkspace.js";
import type { ModuleProjection, Stamp } from "./types.js";
import type { PainterNavigation } from "./usePainterNavigation.js";

const chrome =
  "focus-ring rounded-lg border border-line bg-surface px-3 py-1.5 text-[13.6px] disabled:opacity-50";

/** 48 px header: breadcrumb, Search, Files, Tools. Outside the graph transform. */
export function PainterHeader({
  projectName,
  ancestors,
  nav,
  query,
  panelOpen,
  onTools,
}: {
  projectName: string;
  ancestors: Crumb[];
  nav: PainterNavigation;
  query: string;
  panelOpen: boolean;
  /** Opens the Tools list (and leaves any open form). */
  onTools(): void;
}) {
  const [term, setTerm] = useState(query);
  const input = useRef<HTMLInputElement | null>(null);
  useEffect(() => setTerm(query), [query]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      if (target?.isContentEditable) return;
      event.preventDefault();
      input.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  const crumbs: Crumb[] = [{ id: "overview", label: projectName }, ...ancestors];
  const parent = crumbs.length > 1 ? crumbs.at(-2)! : undefined;
  return (
    <header className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-line bg-surface px-3">
      <nav
        aria-label="Map breadcrumb"
        className="flex min-w-[7rem] flex-1 items-center gap-1 overflow-hidden text-[14px]"
      >
        {parent && (
          <button
            type="button"
            className="focus-ring mr-1 shrink-0 rounded-md px-2 py-1 text-ink-muted"
            aria-label={`Up to ${parent.label}`}
            onClick={() => nav.openScope(parent.id)}
          >
            ↑ Up
          </button>
        )}
        <ol className="m-0 flex min-w-0 list-none items-center gap-1 p-0">
          {crumbs.map((crumb, index) => {
            const last = index === crumbs.length - 1;
            return (
              <li key={crumb.id} className="flex min-w-0 items-center gap-1">
                {index > 0 && (
                  <span aria-hidden="true" className="text-ink-muted">
                    /
                  </span>
                )}
                {last ? (
                  <span aria-current="page" className="truncate font-semibold">
                    {crumb.label}
                  </span>
                ) : (
                  <button
                    type="button"
                    className="focus-ring truncate rounded-md px-1 text-accent-brand hover:underline"
                    onClick={() => nav.openScope(crumb.id)}
                  >
                    {crumb.label}
                  </button>
                )}
              </li>
            );
          })}
        </ol>
      </nav>
      <form
        role="search"
        className="shrink-0"
        onSubmit={(event) => {
          event.preventDefault();
          if (term.trim()) nav.openPanel("browse", "search", term.trim());
        }}
      >
        <input
          ref={input}
          type="search"
          aria-label="Search the map"
          placeholder="Search  /"
          value={term}
          className="focus-ring w-44 rounded-lg border border-line bg-page px-2.5 py-1.5 text-[13.6px] max-[719px]:w-24"
          onChange={(event) => setTerm(event.target.value)}
        />
      </form>
      <button
        type="button"
        className={chrome}
        aria-pressed={panelOpen && nav.tab === "browse" && nav.context?.browse === "files"}
        onClick={() => nav.openPanel("browse", "files")}
      >
        Files
      </button>
      <button type="button" className={chrome} aria-pressed={nav.tab === "tools"} onClick={onTools}>
        Tools
      </button>
    </header>
  );
}

/** Compact source footer: snapshot identity, connection density, Coverage and live status. */
export function PainterFooter({
  publication,
  projection,
  density,
  onDensity,
  nav,
  status,
  coverageWarn,
  stale,
}: {
  publication: Stamp | null;
  projection?: ModuleProjection;
  density: "all" | "strongest" | "selected";
  onDensity(next: "all" | "strongest" | "selected"): void;
  nav: PainterNavigation;
  status: string;
  coverageWarn: boolean;
  stale: boolean;
}) {
  const drawn = projection ? projection.bundles.length : 0;
  return (
    <footer className="flex min-h-9 shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-t border-line bg-surface px-3 py-1 text-[13px] text-ink-muted">
      <span>
        Current checkout
        {publication
          ? ` · Updated ${new Date(publication.generation).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} · map ${publication.digest.slice(0, 8)}`
          : ""}
      </span>
      {projection && projection.totalBundles > 0 && (
        <span role="radiogroup" aria-label="Connections:" className="flex items-center gap-2">
          <span>Connections:</span>
          {(["all", "strongest", "selected"] as const).map((value) => (
            <label key={value} className="flex items-center gap-1">
              <input
                type="radio"
                name="painter-density"
                checked={density === value}
                onChange={() => onDensity(value)}
              />
              {value === "all" ? "All" : value === "strongest" ? "Strongest" : "Selected"}
            </label>
          ))}
          {projection.hiddenBundles > 0 && (
            <span data-testid="painter-hidden-count">
              {drawn} of {projection.totalBundles} connections
            </span>
          )}
        </span>
      )}
      <span role="status" className="min-w-0 flex-1 truncate">
        {stale ? "The latest request failed. The last complete map remains available." : status}
      </span>
      <button
        type="button"
        className="focus-ring rounded-md px-2 py-0.5 text-accent-brand hover:underline"
        onClick={() => nav.openPanel("browse", "coverage")}
      >
        Coverage{coverageWarn ? " ⚠" : ""}
      </button>
    </footer>
  );
}
