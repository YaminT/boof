import { describe, expect, it } from "vitest";
import {
  backFor,
  correctedRoute,
  formatRoute,
  listRouteFor,
  nextPrevious,
  parseRoute,
  routeForProject,
  routePid,
  eligibleForEmptyProjectWizard,
  routeAfterNavigation,
  routeHistoryState,
  restoreRouteHistory,
  sameRoute,
  type Route,
} from "./route";

describe("parseRoute", () => {
  it("parses a project overview", () => {
    expect(parseRoute("p/boof")).toEqual({ name: "overview", pid: "boof" });
    expect(parseRoute("p/boof/")).toEqual({ name: "overview", pid: "boof" });
  });

  it("parses tasks and task views", () => {
    expect(parseRoute("p/boof/tasks")).toEqual({ name: "tasks", pid: "boof" });
    expect(parseRoute("p/boof/tasks/fix-login")).toEqual({
      name: "task",
      pid: "boof",
      taskId: "fix-login",
      view: "edit",
    });
    expect(parseRoute("p/boof/tasks/fix-login/changes")).toEqual({
      name: "task",
      pid: "boof",
      taskId: "fix-login",
      view: "changes",
    });
    expect(parseRoute("p/boof/tasks/fix-login/questions")).toEqual({
      name: "task",
      pid: "boof",
      taskId: "fix-login",
      view: "questions",
    });
  });

  it("parses plans and goals without undefined keys", () => {
    const bare = parseRoute("p/boof/plans");
    expect(bare).toEqual({ name: "plans", pid: "boof" });
    expect(bare && "planId" in bare).toBe(false);
    expect(parseRoute("p/boof/plans/repo")).toEqual({
      name: "plans",
      pid: "boof",
      planId: "repo",
    });
    expect(parseRoute("p/boof/plans/repo/migration-lock")).toEqual({
      name: "plans",
      pid: "boof",
      planId: "repo",
      goalId: "migration-lock",
    });
  });

  it("parses settings pages with a fallback", () => {
    expect(parseRoute("p/boof/settings")).toEqual({
      name: "settings",
      pid: "boof",
      page: "project",
    });
    expect(parseRoute("p/boof/settings/keys")).toEqual({
      name: "settings",
      pid: "boof",
      page: "keys",
    });
    expect(parseRoute("p/boof/settings/nope")).toEqual({
      name: "settings",
      pid: "boof",
      page: "project",
    });
  });

  it("parses Painter overview, entity links and validated context filters", () => {
    expect(parseRoute("p/boof/painter")).toEqual({
      name: "painter",
      pid: "boof",
      selection: { kind: "overview" },
    });
    expect(
      parseRoute(
        "p/boof/painter/n/system-1?view=files&at=system-1&inside=module-1&rel=uses&side=after&task=t-1",
      ),
    ).toEqual({
      name: "painter",
      pid: "boof",
      selection: { kind: "node", id: "system-1" },
      context: {
        view: "files",
        at: "system-1",
        inside: "module-1",
        rel: "uses",
        side: "after",
        task: "t-1",
      },
    });
    expect(parseRoute("p/boof/painter/e/from~to")).toEqual({
      name: "painter",
      pid: "boof",
      selection: { kind: "edge", from: "from", to: "to" },
    });
    expect(parseRoute("p/boof/painter/pair/a~b")).toMatchObject({
      selection: { kind: "pair", a: "a", b: "b" },
    });
    expect(parseRoute("p/boof/painter/impact/node-1")).toMatchObject({
      selection: { kind: "impact", id: "node-1" },
    });
  });

  it("round-trips an explicit Painter scope trail for Back and breadcrumb navigation", () => {
    const route: Route = {
      name: "painter",
      pid: "boof",
      selection: { kind: "overview" },
      context: { inside: "n_service", trail: ["n_system", "n_service"], view: "files" },
    };
    expect(parseRoute(formatRoute(route))).toEqual(route);
    expect(parseRoute("p/boof/painter?inside=n_service&trail=n_system,bad%2Fid")?.name).toBe(
      "painter",
    );
    expect(parseRoute("p/boof/painter?inside=n_service&trail=n_system,bad%2Fid")).toMatchObject({
      context: { inside: "n_service" },
    });
  });

  it("round trips the tree, dependencies and list views and ignores unknown ones", () => {
    for (const view of ["tree", "dependencies", "list"] as const) {
      const parsed = parseRoute(`p/shop/painter?sec=sec_checkout&view=${view}`);
      expect(parsed).toMatchObject({ context: { sec: "sec_checkout", view } });
      expect(parseRoute(formatRoute(parsed!))).toEqual(parsed);
    }
    const unknown = parseRoute("p/shop/painter?view=matrix");
    expect(unknown?.name === "painter" && unknown.context?.view).toBeFalsy();
  });

  it("round trips workspace scope, panel, browse view and search in the URL", () => {
    const parsed = parseRoute("p/shop/painter?sec=sec_checkout&panel=browse&browse=files&q=order");
    expect(parsed).toMatchObject({
      name: "painter",
      context: { sec: "sec_checkout", panel: "browse", browse: "files", q: "order" },
    });
    expect(parseRoute(formatRoute(parsed!))).toEqual(parsed);
    const section = parseRoute("p/shop/painter/s/sec_order?panel=details");
    expect(section).toMatchObject({
      selection: { kind: "section", id: "sec_order" },
      context: { panel: "details" },
    });
    expect(parseRoute(formatRoute(section!))).toEqual(section);
    const bad = parseRoute("p/shop/painter?panel=nope&browse=nope");
    expect(bad?.name === "painter" && bad.context?.panel).toBeFalsy();
  });

  it("keeps selected task files in matching local history state, outside the URL", () => {
    const taskRoute: Route = {
      name: "task",
      pid: "boof",
      taskId: "task-a",
      view: "changes",
      file: "packages/server/src/api.ts",
    };
    const url = formatRoute(taskRoute);
    const state = routeHistoryState(taskRoute);
    expect(url).toBe("p/boof/tasks/task-a/changes");
    expect(url).not.toContain("api.ts");
    expect(restoreRouteHistory(parseRoute(url), state)).toEqual(taskRoute);
    expect(restoreRouteHistory(parseRoute("p/boof/tasks/task-b/changes"), state)).toEqual({
      name: "task",
      pid: "boof",
      taskId: "task-b",
      view: "changes",
    });
  });

  it("rejects malformed Painter selections and drops invalid query values", () => {
    expect(parseRoute("p/boof/painter/e/a~a")).toBeNull();
    expect(parseRoute("p/boof/painter/pair/a~b~c")).toBeNull();
    expect(parseRoute("p/boof/painter/n/%2Fetc")).toBeNull();
    expect(parseRoute("p/boof/painter?task=bad%2Fid&side=middle&view=javascript")).toEqual({
      name: "painter",
      pid: "boof",
      selection: { kind: "overview" },
    });
  });

  it("parses the doctor page", () => {
    expect(parseRoute("doctor")).toEqual({ name: "doctor" });
    expect(parseRoute("doctor/x")).toBeNull();
  });

  it("parses the inbox", () => {
    expect(parseRoute("inbox")).toEqual({ name: "inbox" });
  });

  it("parses the bare path as Home and formats it back", () => {
    for (const h of ["", "/"]) expect(parseRoute(h)).toEqual({ name: "home" });
    expect(formatRoute({ name: "home" })).toBe("./");
    expect(routePid({ name: "home" })).toBeNull();
    expect(correctedRoute({ name: "home" }, ["a"], "a")).toBeNull();
  });

  it("returns null for unknown and hash input", () => {
    for (const h of ["elsewhere", "#/p/boof"]) expect(parseRoute(h)).toBeNull();
  });

  it("rejects over-long paths, empty and dot segments", () => {
    for (const p of [
      "inbox/a",
      "inbox/a/b/c",
      "p/x/tasks/a/b/c/d/e",
      "p//x",
      "//p/x",
      "p/x/../y",
      "p/./x",
      "p/..",
    ])
      expect(parseRoute(p), p).toBeNull();
    expect(parseRoute("p/x/tasks/a/b")).not.toBeNull();
  });

  it("ignores one leading slash", () => {
    expect(parseRoute("/p/boof/")).toEqual({ name: "overview", pid: "boof" });
  });

  it("falls back to overview for unknown project sections", () => {
    expect(parseRoute("p/boof/bogus")).toEqual({ name: "overview", pid: "boof" });
  });

  it("decodes segments", () => {
    expect(parseRoute("p/my%20proj/tasks/a%2Fb")).toEqual({
      name: "task",
      pid: "my proj",
      taskId: "a/b",
      view: "edit",
    });
  });

  it("returns null on malformed encoding", () => {
    expect(parseRoute("p/%E0%A4%A")).toBeNull();
  });
});

describe("formatRoute", () => {
  const routes: Route[] = [
    { name: "overview", pid: "boof" },
    { name: "tasks", pid: "boof" },
    { name: "task", pid: "boof", taskId: "fix-login", view: "edit" },
    { name: "task", pid: "boof", taskId: "fix-login", view: "changes" },
    { name: "task", pid: "boof", taskId: "fix-login", view: "questions" },
    { name: "task", pid: "my proj", taskId: "a/b", view: "edit" },
    { name: "task", pid: "boof", taskId: "a?b#c%d", view: "edit" },
    { name: "plans", pid: "boof" },
    { name: "plans", pid: "boof", planId: "repo" },
    { name: "plans", pid: "boof", planId: "repo", goalId: "migration-lock" },
    { name: "settings", pid: "boof", page: "project" },
    { name: "settings", pid: "boof", page: "keys" },
    { name: "painter", pid: "boof", selection: { kind: "overview" } },
    {
      name: "painter",
      pid: "boof",
      selection: { kind: "edge", from: "node-a", to: "node-b" },
      context: { view: "files", side: "before", task: "task-a" },
    },
    { name: "inbox" },
    { name: "doctor" },
  ];

  it("round-trips every route", () => {
    for (const r of routes) expect(parseRoute(formatRoute(r))).toEqual(r);
  });

  it("never emits %2F (a proxy may decode it and move the base)", () => {
    for (const r of routes.filter((r) => !JSON.stringify(r).includes("a/b")))
      expect(formatRoute(r)).not.toMatch(/%2f/i);
  });

  it("never starts with / or #", () => {
    for (const r of routes) expect(formatRoute(r)).not.toMatch(/^[/#]/);
  });

  it("drops a goal id that has no plan id", () => {
    expect(formatRoute({ name: "plans", pid: "boof", goalId: "g" })).toBe("p/boof/plans");
  });

  it("formats specific shapes", () => {
    expect(formatRoute({ name: "overview", pid: "my proj" })).toBe("p/my%20proj");
    expect(formatRoute({ name: "inbox" })).toBe("inbox");
    expect(formatRoute({ name: "settings", pid: "boof", page: "project" })).toBe("p/boof/settings");
    expect(formatRoute({ name: "task", pid: "boof", taskId: "t", view: "edit" })).toBe(
      "p/boof/tasks/t",
    );
  });
});

describe("routePid", () => {
  it("returns the project id or null", () => {
    expect(routePid({ name: "inbox" })).toBeNull();
    expect(routePid(null)).toBeNull();
    expect(routePid({ name: "tasks", pid: "boof" })).toBe("boof");
  });
});

describe("empty project wizard eligibility", () => {
  it("keeps Painter, Home and the existing wizard outside automatic wizard routing", () => {
    expect(
      eligibleForEmptyProjectWizard({ name: "painter", pid: "a", selection: { kind: "overview" } }),
    ).toBe(false);
    expect(eligibleForEmptyProjectWizard({ name: "home" })).toBe(false);
    expect(eligibleForEmptyProjectWizard({ name: "wizard", pid: "a" })).toBe(false);
    expect(eligibleForEmptyProjectWizard({ name: "overview", pid: "a" })).toBe(true);
    expect(eligibleForEmptyProjectWizard({ name: "plans", pid: "a" })).toBe(true);
  });
});

describe("routeForProject", () => {
  it("drops the plan and goal ids when switching from a plan", () => {
    const r = routeForProject({ name: "plans", pid: "a", planId: "p1", goalId: "g1" }, "b");
    expect(r).toEqual({ name: "plans", pid: "b" });
    expect("planId" in r).toBe(false);
  });
  it("drops the task id when switching from a task", () => {
    expect(routeForProject({ name: "task", pid: "a", taskId: "t1", view: "changes" }, "b")).toEqual(
      {
        name: "tasks",
        pid: "b",
      },
    );
  });
  it("keeps the settings page", () => {
    expect(routeForProject({ name: "settings", pid: "a", page: "keys" }, "b")).toEqual({
      name: "settings",
      pid: "b",
      page: "keys",
    });
  });
  it("drops Painter entity state on project switch", () => {
    expect(
      routeForProject(
        { name: "painter", pid: "a", selection: { kind: "node", id: "private-a" } },
        "b",
      ),
    ).toEqual({ name: "painter", pid: "b", selection: { kind: "overview" } });
  });
  it("maps the rest to the equivalent screen", () => {
    expect(routeForProject({ name: "overview", pid: "a" }, "b")).toEqual({
      name: "overview",
      pid: "b",
    });
    expect(routeForProject({ name: "tasks", pid: "a" }, "b")).toEqual({ name: "tasks", pid: "b" });
    expect(routeForProject({ name: "inbox" }, "b")).toEqual({ name: "overview", pid: "b" });
    expect(routeForProject(null, "b")).toEqual({ name: "overview", pid: "b" });
  });
});

describe("listRouteFor", () => {
  it("goes from a task or plan to its list", () => {
    expect(listRouteFor({ name: "task", pid: "a", taskId: "t", view: "edit" })).toEqual({
      name: "tasks",
      pid: "a",
    });
    expect(listRouteFor({ name: "plans", pid: "a", planId: "p" })).toEqual({
      name: "plans",
      pid: "a",
    });
  });
  it("returns other routes as they are", () => {
    for (const r of [
      { name: "overview", pid: "a" },
      { name: "tasks", pid: "a" },
      { name: "settings", pid: "a", page: "keys" },
    ] as Route[])
      expect(listRouteFor(r)).toBe(r);
  });
});

describe("correctedRoute", () => {
  it("waits for the facts", () => {
    expect(correctedRoute({ name: "tasks", pid: "x" }, null, "sel")).toBeNull();
    expect(correctedRoute({ name: "tasks", pid: "x" }, ["sel"], null)).toBeNull();
  });
  it("sends no route to the selected project's overview", () => {
    expect(correctedRoute(null, ["sel"], "sel")).toEqual({ name: "overview", pid: "sel" });
  });
  it("leaves the inbox and known projects alone", () => {
    expect(correctedRoute({ name: "inbox" }, ["sel"], "sel")).toBeNull();
    expect(correctedRoute({ name: "tasks", pid: "sel" }, ["sel"], "sel")).toBeNull();
  });
  it("replaces an unknown project with the selected one's list", () => {
    expect(
      correctedRoute({ name: "task", pid: "gone", taskId: "t1", view: "edit" }, ["sel"], "sel"),
    ).toEqual({
      name: "tasks",
      pid: "sel",
    });
  });
  it("drops an unavailable Painter selection instead of resolving it in another project", () => {
    expect(
      correctedRoute(
        { name: "painter", pid: "gone", selection: { kind: "node", id: "old" } },
        ["sel"],
        "sel",
      ),
    ).toEqual({ name: "painter", pid: "sel", selection: { kind: "overview" } });
  });
});

describe("sameRoute", () => {
  it("treats a fresh parse of the same URL as the same route", () => {
    const a = parseRoute("p/boof/tasks/fix");
    const b = parseRoute("p/boof/tasks/fix");
    expect(a).not.toBe(b);
    expect(sameRoute(a, b)).toBe(true);
    expect(sameRoute(a, parseRoute("p/boof/tasks"))).toBe(false);
  });
});

describe("routeAfterNavigation", () => {
  const tasks = () => parseRoute("p/demo/tasks");

  it("keeps the previous object when the path and the query are unchanged", () => {
    const prev = tasks();
    const next = tasks();
    expect(next).not.toBe(prev);
    expect(routeAfterNavigation(prev, next, "?epic=alpha", "?epic=alpha")).toBe(prev);
  });

  it("returns a new route when only the query string changes", () => {
    const prev = tasks();
    const next = tasks();
    expect(sameRoute(prev, next)).toBe(true);
    expect(routeAfterNavigation(prev, next, "", "?epic=alpha")).toBe(next);
    expect(routeAfterNavigation(prev, next, "?epic=alpha", "?manage=epics")).toBe(next);
    expect(routeAfterNavigation(prev, next, "?epic=alpha", "")).toBe(next);
  });
});

describe("nextPrevious", () => {
  const overview: Route = { name: "overview", pid: "a" };
  const creating: Route = { name: "task", pid: "a", taskId: "__new__", view: "edit" };
  const created: Route = { name: "task", pid: "a", taskId: "real", view: "edit" };

  it("keeps the screen the user left when a new task gets its id", () => {
    expect(nextPrevious(overview, creating, created)).toBe(overview);
  });

  it("keeps the origin when only the task tab changes", () => {
    const edit: Route = { name: "task", pid: "a", taskId: "real", view: "edit" };
    const changes: Route = { name: "task", pid: "a", taskId: "real", view: "changes" };
    expect(nextPrevious(overview, edit, changes)).toBe(overview);
  });

  it("remembers the route that was just left", () => {
    const tasks: Route = { name: "tasks", pid: "a" };
    expect(nextPrevious(null, overview, tasks)).toBe(overview);
  });
});

describe("backFor", () => {
  const tasks: Route = { name: "tasks", pid: "a" };
  it("returns to a plan, the plans list, tasks or the overview of the same project", () => {
    const plan: Route = { name: "plans", pid: "a", planId: "p", goalId: "g" };
    expect(backFor(plan, "a")).toEqual({ route: plan, label: "← Plan" });
    const plans: Route = { name: "plans", pid: "a" };
    expect(backFor(plans, "a")).toEqual({ route: plans, label: "← Plans" });
    expect(backFor(tasks, "a").label).toBe("← Tasks");
    const painter: Route = { name: "painter", pid: "a", selection: { kind: "node", id: "n" } };
    expect(backFor(painter, "a")).toEqual({ route: painter, label: "← Painter" });
    const ov: Route = { name: "overview", pid: "a" };
    expect(backFor(ov, "a")).toEqual({ route: ov, label: "← Overview" });
  });
  it("falls back to the task list", () => {
    for (const prev of [
      { name: "plans", pid: "b", planId: "p" },
      { name: "inbox" },
      { name: "settings", pid: "a", page: "keys" },
      { name: "task", pid: "a", taskId: "t", view: "edit" },
      null,
    ] as (Route | null)[])
      expect(backFor(prev, "a")).toEqual({ route: tasks, label: "← Tasks" });
  });
});

describe("wizard route", () => {
  it("round-trips p/<pid>/plans/new and leaves the plan route alone", () => {
    expect(parseRoute("p/a/plans/new")).toEqual({ name: "wizard", pid: "a" });
    expect(formatRoute({ name: "wizard", pid: "a" })).toBe("p/a/plans/new");
    expect(parseRoute("p/a/plans/other")).toEqual({ name: "plans", pid: "a", planId: "other" });
    expect(routePid({ name: "wizard", pid: "a" })).toBe("a");
  });

  it("parses the Home path that formatRoute writes", () => {
    expect(parseRoute(formatRoute({ name: "home" }))).toEqual({ name: "home" });
    expect(parseRoute(".")).toEqual({ name: "home" });
    expect(parseRoute("./x")).toBeNull();
  });
});
