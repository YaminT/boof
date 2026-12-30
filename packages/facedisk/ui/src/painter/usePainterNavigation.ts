import { useCallback, useMemo } from "react";
import type {
  PainterBrowseView,
  PainterContext,
  PainterPanelTab,
  PainterSelection,
  Route,
} from "../lib/route.js";

type PainterRoute = Extract<Route, { name: "painter" }>;

export type PainterNavigation = ReturnType<typeof usePainterNavigation>;

/**
 * Navigation and selection are separate: the canvas scope (`sec`) changes only by opening a module
 * or going Up/Back; selecting a card, file or arrow changes the selection and the panel, never the
 * scope. Every state lives in the URL, so browser Back/Forward and reload restore it.
 */
export function usePainterNavigation(
  pid: string,
  route: PainterRoute,
  navigate: (to: Route) => void,
) {
  const context = route.context;
  const scope = context?.sec ?? "overview";
  const tab = context?.panel;
  const selection = route.selection;
  const view: "tree" | "list" | "dependencies" =
    context?.view === "list" || context?.view === "dependencies" ? context.view : "tree";

  const go = useCallback(
    (nextSelection: PainterSelection, patch: Partial<Record<keyof PainterContext, unknown>>) => {
      const merged: Record<string, unknown> = { ...(route.context ?? {}), ...patch };
      for (const key of Object.keys(merged)) if (merged[key] === undefined) delete merged[key];
      navigate({
        name: "painter",
        pid,
        selection: nextSelection,
        ...(Object.keys(merged).length ? { context: merged as PainterContext } : {}),
      });
    },
    [navigate, pid, route.context],
  );

  return useMemo(
    () => ({
      scope,
      tab,
      selection,
      context,
      view,
      /** Focus tree here: makes a section or group the displayed root (or the project overview). */
      openScope(id: string, extra?: { selection?: PainterSelection }) {
        const keepPanel = tab && tab !== "details" ? tab : undefined;
        go(extra?.selection ?? { kind: "overview" }, {
          sec: id === "overview" ? undefined : id,
          panel: extra?.selection ? "details" : keepPanel,
          at: undefined,
          inside: undefined,
          trail: undefined,
          rel: undefined,
          view: undefined,
        });
      },
      /** Selects an item and opens Details without leaving the canvas. */
      select(next: PainterSelection, panel: PainterPanelTab = "details", scopeId?: string) {
        go(next, {
          panel,
          ...(scopeId === undefined
            ? {}
            : { sec: scopeId === "overview" ? undefined : scopeId, at: undefined }),
        });
      },
      clearSelection() {
        go({ kind: "overview" }, {});
      },
      /** Empty canvas: no selection, no panel (and no dependency highlights). */
      clear() {
        go({ kind: "overview" }, { panel: undefined, browse: undefined, q: undefined });
      },
      /** Keeps a selection outline but closes the panel (a collapse hid the old selection). */
      selectQuietly(next: PainterSelection) {
        go(next, { panel: undefined, browse: undefined, q: undefined });
      },
      /** Tree, Dependencies or List for the displayed root; the tree is the default. */
      setView(next: "tree" | "list" | "dependencies") {
        go(selection, { view: next === "tree" ? undefined : next });
      },
      /** The complete contents list of a section or group, outside the drawing limits. */
      openContents(id: string) {
        go(
          { kind: "overview" },
          {
            sec: id === "overview" ? undefined : id,
            panel: undefined,
            browse: undefined,
            q: undefined,
            at: undefined,
            inside: undefined,
            trail: undefined,
            rel: undefined,
            view: "list",
          },
        );
      },
      openPanel(next: PainterPanelTab, browse?: PainterBrowseView, q?: string) {
        go(selection, {
          panel: next,
          browse: next === "browse" ? (browse ?? context?.browse ?? "modules") : undefined,
          q: next === "browse" ? q : undefined,
        });
      },
      closePanel() {
        go(selection, { panel: undefined, browse: undefined, q: undefined });
      },
      patchContext(patch: Partial<Record<keyof PainterContext, unknown>>) {
        go(selection, patch);
      },
    }),
    [context, go, scope, selection, tab, view],
  );
}
