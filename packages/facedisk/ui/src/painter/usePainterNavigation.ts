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
      /** Replaces the canvas with a module's contents (or the overview). */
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
    [context, go, scope, selection, tab],
  );
}
