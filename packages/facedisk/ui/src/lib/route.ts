export type SettingsPageId =
  "project" | "agents" | "profiles" | "budgets" | "keys" | "automation" | "accounts";
export type TaskView = "edit" | "changes" | "questions";
export type PainterSelection =
  | { kind: "overview" }
  | { kind: "node"; id: string }
  | { kind: "section"; id: string }
  | { kind: "edge"; from: string; to: string }
  | { kind: "pair"; a: string; b: string }
  | { kind: "impact"; id: string };
export interface PainterContext {
  at?: string;
  inside?: string;
  trail?: string[];
  rel?: string;
  task?: string;
  file?: string;
  side?: "before" | "after";
  view?: "systems" | "packages" | "services" | "files" | "list" | "tree" | "dependencies";
  /** Displayed tree root (focus scope: a section or group); absent means the project root. */
  sec?: string;
  /** Right-panel tab; absent means the panel is closed. */
  panel?: PainterPanelTab;
  /** Browse list shown when the Browse tab is open. */
  browse?: PainterBrowseView;
  /** Search term shown in Browse. */
  q?: string;
}
export type PainterPanelTab = "details" | "prompt" | "tasks" | "browse" | "tools";
export const PAINTER_PANEL_TABS: readonly PainterPanelTab[] = [
  "details",
  "prompt",
  "tasks",
  "browse",
  "tools",
];
export type PainterBrowseView =
  "modules" | "files" | "connections" | "removed" | "search" | "coverage" | "technical";
export const PAINTER_BROWSE_VIEWS: readonly PainterBrowseView[] = [
  "modules",
  "files",
  "connections",
  "removed",
  "search",
  "coverage",
  "technical",
];
export type Route =
  | { name: "home" }
  | { name: "overview"; pid: string }
  | { name: "painter"; pid: string; selection: PainterSelection; context?: PainterContext }
  | { name: "tasks"; pid: string }
  | { name: "task"; pid: string; taskId: string; view: TaskView; file?: string }
  | { name: "plans"; pid: string; planId?: string; goalId?: string }
  | { name: "wizard"; pid: string }
  | { name: "settings"; pid: string; page: SettingsPageId }
  | { name: "inbox" }
  | { name: "doctor" };

const SETTINGS_PAGES: readonly SettingsPageId[] = [
  "project",
  "agents",
  "profiles",
  "budgets",
  "keys",
  "automation",
  "accounts",
];

const PAINTER_ID = /^[A-Za-z0-9._:-]{1,160}$/;
const painterId = (value: string | null): string | undefined =>
  value && PAINTER_ID.test(value) ? value : undefined;

/** Parses an app-relative path such as "p/boof/tasks"; one leading "/" is ignored. */
export function parseRoute(path: string): Route | null {
  if (path.startsWith("#")) return null;
  const queryAt = path.indexOf("?");
  const query = queryAt < 0 ? "" : path.slice(queryAt + 1);
  path = queryAt < 0 ? path : path.slice(0, queryAt);
  // One leading and one trailing slash are fine; empty, "." and ".." segments are not routes, and
  // neither are paths longer than the ones the server answers with the UI (see isUiPath).
  const trimmed = path.replace(/^\//, "").replace(/\/$/, "");
  // "./" is how formatRoute writes Home.
  if (trimmed === "" || trimmed === ".") return { name: "home" };
  let segs: string[];
  try {
    segs = trimmed.split("/").map((s) => decodeURIComponent(s));
  } catch {
    return null;
  }
  if (trimmed.split("/").some((s) => s === "" || s === "." || s === "..")) return null;
  if (segs.some((s) => s === "." || s === "..")) return null;
  if (segs[0] === "inbox") return segs.length === 1 ? { name: "inbox" } : null;
  if (segs[0] === "doctor") return segs.length === 1 ? { name: "doctor" } : null;
  if (segs.length > 5) return null;
  if (segs[0] !== "p" || !segs[1]) return null;
  const pid = segs[1];
  const [section, a, b] = segs.slice(2);
  switch (section) {
    case "painter": {
      let selection: PainterSelection = { kind: "overview" };
      if (a === "n" && b && segs.length === 5 && painterId(b)) {
        selection = { kind: "node", id: b };
      } else if (a === "s" && b && segs.length === 5 && painterId(b)) {
        selection = { kind: "section", id: b };
      } else if (a === "e" && b && segs.length === 5) {
        const [from, to, extra] = b.split("~");
        if (
          !from ||
          !to ||
          extra !== undefined ||
          from === to ||
          !painterId(from) ||
          !painterId(to)
        )
          return null;
        selection = { kind: "edge", from, to };
      } else if (a === "pair" && b && segs.length === 5) {
        const [first, second, extra] = b.split("~");
        if (
          !first ||
          !second ||
          extra !== undefined ||
          first === second ||
          !painterId(first) ||
          !painterId(second)
        )
          return null;
        selection = { kind: "pair", a: first, b: second };
      } else if (a === "impact" && b && segs.length === 5 && painterId(b)) {
        selection = { kind: "impact", id: b };
      } else if (a !== undefined) return null;
      const params = new URLSearchParams(query);
      const context: PainterContext = {};
      const at = painterId(params.get("at"));
      const inside = painterId(params.get("inside"));
      const trail = params.get("trail")?.split(",").filter(Boolean);
      const rel = painterId(params.get("rel"));
      const task = painterId(params.get("task"));
      const side = params.get("side");
      const view = params.get("view");
      const sec = painterId(params.get("sec"));
      const panel = params.get("panel");
      const browse = params.get("browse");
      const q = params.get("q");
      if (sec) context.sec = sec;
      if (PAINTER_PANEL_TABS.some((tab) => tab === panel)) context.panel = panel as PainterPanelTab;
      if (PAINTER_BROWSE_VIEWS.some((item) => item === browse))
        context.browse = browse as PainterBrowseView;
      if (q && q.length <= 200) context.q = q;
      if (at) context.at = at;
      if (inside) context.inside = inside;
      if (trail?.length && trail.length <= 32 && trail.every((id) => painterId(id)))
        context.trail = trail;
      if (rel) context.rel = rel;
      if (task) context.task = task;
      if (side === "before" || side === "after") context.side = side;
      if (
        view === "systems" ||
        view === "packages" ||
        view === "services" ||
        view === "files" ||
        view === "list" ||
        view === "tree" ||
        view === "dependencies"
      )
        context.view = view;
      return {
        name: "painter",
        pid,
        selection,
        ...(Object.keys(context).length ? { context } : {}),
      };
    }
    case "tasks":
      if (!a) return { name: "tasks", pid };
      return {
        name: "task",
        pid,
        taskId: a,
        view: b === "changes" || b === "questions" ? b : "edit",
      };
    case "plans": {
      if (a === "new" && !b) return { name: "wizard", pid };
      const route: Route = { name: "plans", pid };
      if (a) route.planId = a;
      if (a && b) route.goalId = b;
      return route;
    }
    case "settings": {
      const page = SETTINGS_PAGES.find((p) => p === a) ?? "project";
      return { name: "settings", pid, page };
    }
    default:
      return { name: "overview", pid };
  }
}

/** App-relative (never starts with "/" or "#"); resolved against the pinned document base. */
export function formatRoute(route: Route): string {
  if (route.name === "home") return "./";
  if (route.name === "inbox") return "inbox";
  if (route.name === "doctor") return "doctor";
  const e = encodeURIComponent;
  const base = `p/${e(route.pid)}`;
  switch (route.name) {
    case "overview":
      return base;
    case "painter": {
      const selection = route.selection;
      let p = `${base}/painter`;
      if (selection.kind === "node") p += `/n/${e(selection.id)}`;
      else if (selection.kind === "section") p += `/s/${e(selection.id)}`;
      else if (selection.kind === "edge") p += `/e/${e(selection.from)}~${e(selection.to)}`;
      else if (selection.kind === "pair") p += `/pair/${e(selection.a)}~${e(selection.b)}`;
      else if (selection.kind === "impact") p += `/impact/${e(selection.id)}`;
      const c = route.context;
      if (c) {
        const q = new URLSearchParams();
        for (const key of ["at", "inside", "sec", "rel", "task", "panel", "browse", "q"] as const)
          if (c[key]) q.set(key, c[key]!);
        if (c.trail?.length) q.set("trail", c.trail.join(","));
        if (c.side) q.set("side", c.side);
        if (c.view) q.set("view", c.view);
        if (q.size) p += `?${q.toString()}`;
      }
      return p;
    }
    case "tasks":
      return `${base}/tasks`;
    case "task": {
      const t = `${base}/tasks/${e(route.taskId)}`;
      return route.view === "edit" ? t : `${t}/${route.view}`;
    }
    case "plans": {
      let p = `${base}/plans`;
      if (route.planId) {
        p += `/${e(route.planId)}`;
        if (route.goalId) p += `/${e(route.goalId)}`;
      }
      return p;
    }
    case "wizard":
      return `${base}/plans/new`;
    case "settings":
      return route.page === "project" ? `${base}/settings` : `${base}/settings/${route.page}`;
  }
}

type PrivateRouteState =
  | { kind: "painter-file"; pid: string; taskId: string; file: string }
  | { kind: "task-file"; pid: string; taskId: string; file: string };

function safePrivateFile(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 512 &&
    !value.startsWith("/") &&
    !value.split("/").some((part) => !part || part === "." || part === ".." || part.includes("\\"))
  );
}

/** Keep selected file paths in same-tab history state, never in the address bar. */
export function routeHistoryState(route: Route): PrivateRouteState | null {
  if (route.name === "painter" && route.context?.task && safePrivateFile(route.context.file))
    return {
      kind: "painter-file",
      pid: route.pid,
      taskId: route.context.task,
      file: route.context.file,
    };
  if (route.name === "task" && safePrivateFile(route.file))
    return { kind: "task-file", pid: route.pid, taskId: route.taskId, file: route.file };
  return null;
}

/** Restore private file context only when the history entry still names the same project/task. */
export function restoreRouteHistory(route: Route | null, state: unknown): Route | null {
  if (!route || !state || typeof state !== "object") return route;
  const saved = state as Partial<PrivateRouteState>;
  if (!safePrivateFile(saved.file) || saved.pid !== routePid(route)) return route;
  if (
    route.name === "painter" &&
    saved.kind === "painter-file" &&
    route.context?.task === saved.taskId
  )
    return { ...route, context: { ...route.context, file: saved.file } };
  if (route.name === "task" && saved.kind === "task-file" && route.taskId === saved.taskId)
    return { ...route, file: saved.file };
  return route;
}

/** Routes that belong to a project (all but Home, the Inbox and the Doctor). */
export function hasPid<R extends Route>(
  route: R,
): route is Exclude<R, { name: "home" | "inbox" | "doctor" }> {
  return route.name !== "home" && route.name !== "inbox" && route.name !== "doctor";
}

export function routePid(route: Route | null): string | null {
  return route && hasPid(route) ? route.pid : null;
}

/** Only operational project destinations participate in the empty-project plan wizard. */
export function eligibleForEmptyProjectWizard(route: Route | null): boolean {
  return route?.name === "overview" || route?.name === "tasks" || route?.name === "plans";
}

/** The equivalent screen in project `pid`; ids that belong to the old project are dropped. */
export function routeForProject(route: Route | null, pid: string): Route {
  switch (route?.name) {
    case "tasks":
    case "task":
      return { name: "tasks", pid };
    case "painter":
      return { name: "painter", pid, selection: { kind: "overview" } };
    case "plans":
    case "wizard":
      return { name: "plans", pid };
    case "settings":
      return { name: "settings", pid, page: route.page };
    default:
      return { name: "overview", pid };
  }
}

/** The list a task or plan page belongs to; other routes are returned as they are. */
export function listRouteFor(route: Route): Route {
  if (route.name === "task") return { name: "tasks", pid: route.pid };
  if (route.name === "plans" && route.planId) return { name: "plans", pid: route.pid };
  return route;
}

/**
 * The route that should replace the current one, or null when it is valid or the facts are not
 * loaded yet: no route means the selected project's Overview; an unknown project falls back to the
 * list of the selected project.
 */
export function correctedRoute(
  route: Route | null,
  projectIds: readonly string[] | null,
  selectedId: string | null,
): Route | null {
  if (!projectIds || !selectedId) return null;
  if (!route) return { name: "overview", pid: selectedId };
  if (!hasPid(route) || projectIds.includes(route.pid)) return null;
  return routeForProject(route, selectedId);
}

/** Stable identity for a route, so a fresh parse of the same URL is not a new route. */
export function routeKey(route: Route | null): string {
  if (!route) return "";
  switch (route.name) {
    case "home":
      return "home";
    case "inbox":
      return "inbox";
    case "doctor":
      return "doctor";
    case "overview":
      return `overview:${route.pid}`;
    case "painter":
      return `painter:${route.pid}:${JSON.stringify(route.selection)}:${JSON.stringify(route.context ?? {})}`;
    case "tasks":
      return `tasks:${route.pid}`;
    case "task":
      return `task:${route.pid}:${route.taskId}:${route.view}:${route.file ?? ""}`;
    case "plans":
      return `plans:${route.pid}:${route.planId ?? ""}:${route.goalId ?? ""}`;
    case "wizard":
      return `wizard:${route.pid}`;
    case "settings":
      return `settings:${route.pid}:${route.page}`;
  }
}

export function sameRoute(a: Route | null, b: Route | null): boolean {
  return routeKey(a) === routeKey(b);
}

/**
 * The route object to store after a location change. A fresh parse of the same path is the same
 * route, so callers keep `prev` and skip a render. The query string is part of that identity:
 * `?epic=` and `?manage=` are not on the route, and a change that only touches them must render.
 */
export function routeAfterNavigation(
  prev: Route | null,
  next: Route | null,
  prevSearch: string,
  search: string,
): Route | null {
  return sameRoute(prev, next) && prevSearch === search ? prev : next;
}

/**
 * The route to remember as "where the user came from" when `current` becomes `next`.
 * Switching tabs of one task keeps the origin. Saving a new task (the id replaces `__new__`)
 * keeps it too, so Back still returns to the list the user left.
 */
export function nextPrevious(
  previous: Route | null,
  current: Route | null,
  next: Route | null,
): Route | null {
  if (sameRoute(current, next)) return previous;
  const sameTask =
    current?.name === "task" &&
    next?.name === "task" &&
    current.pid === next.pid &&
    current.taskId === next.taskId;
  const created =
    current?.name === "task" &&
    current.taskId === "__new__" &&
    next?.name === "task" &&
    next.pid === current.pid &&
    next.taskId !== "__new__";
  if (sameTask || created) return previous;
  return current;
}

/** Where a task's "← …" link goes, and what it says, given the route the user came from. */
export function backFor(previous: Route | null, pid: string): { route: Route; label: string } {
  if (previous && hasPid(previous) && previous.pid === pid) {
    if (previous.name === "plans")
      return { route: previous, label: previous.planId ? "← Plan" : "← Plans" };
    if (previous.name === "tasks") return { route: previous, label: "← Tasks" };
    if (previous.name === "painter") return { route: previous, label: "← Painter" };
    if (previous.name === "overview") return { route: previous, label: "← Overview" };
  }
  return { route: { name: "tasks", pid }, label: "← Tasks" };
}
