import { createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { PainterPage } from "../../src/painter/PainterPage.js";
import { HomeLink, Rail } from "../../src/shell/Rail.js";
import { BottomBar } from "../../src/shell/BottomBar.js";
import { useRoute } from "../../src/lib/useRoute.js";
import type { Route } from "../../src/lib/route.js";
import { conciergeContextOf } from "../../src/shell/AppShell.js";
import "./fixture.css";
import { storiesHref } from "../../src/lib/painter-capability.js";
import { ProjectPageSwitcher } from "../../src/shell/ProjectPageSwitcher.js";

function Fixture() {
  const { route, navigate } = useRoute();
  const pid = route && "pid" in route ? route.pid : "demo";
  const go = (key: string) => {
    if (key === "home") navigate({ name: "home" });
    else if (key === "painter") navigate({ name: "painter", pid, selection: { kind: "overview" } });
    else if (key === "overview") navigate({ name: "overview", pid });
    else if (key === "tasks") navigate({ name: "tasks", pid });
    else if (key === "plans") navigate({ name: "plans", pid });
  };
  const routeIsPainter = route?.name === "painter";
  return h(
    "div",
    {
      className: `flex bg-page text-ink ${routeIsPainter ? "h-dvh overflow-hidden" : "min-h-screen"}`,
    },
    h("div", { className: "h-11 min-[720px]:hidden" }, h(HomeLink)),
    h(
      "aside",
      { className: "hidden min-[720px]:block w-56 border-r border-line bg-surface p-3" },
      h(HomeLink),
      h(Rail, {
        active: route?.name === "painter" ? "painter" : "overview",
        counts: { tasks: 0, plans: 0, inbox: 0 },
        go: go as never,
        projectMenu: null,
        footer: null,
        painterEnabled: true,
      }),
    ),
    h(
      "main",
      {
        className: routeIsPainter
          ? "flex min-h-0 min-w-0 flex-1 flex-col px-4 pt-2 pb-14 min-[720px]:px-8 min-[720px]:pb-2"
          : "min-w-0 flex-1 p-4 pb-20",
      },
      routeIsPainter && route.name === "painter"
        ? h(PainterPage, { pid, route, navigate: navigate as (to: Route) => void })
        : h(
            "section",
            null,
            h(ProjectPageSwitcher, { pid, current: "overview" }),
            h("h1", null, "Overview"),
            h("a", { href: `p/${pid}/painter` }, "Open Painter"),
          ),
      h(
        "output",
        { "data-testid": "concierge-context" },
        String(conciergeContextOf(route) === null),
      ),
    ),
    h(BottomBar, {
      active: route?.name === "painter" ? "painter" : "overview",
      counts: { tasks: 0, plans: 0, inbox: 0 },
      go: go as never,
      painterEnabled: true,
      moreContent: () => (storiesHref() ? h("a", { href: storiesHref()! }, "Stories") : null),
    }),
  );
}

createRoot(document.getElementById("root")!).render(h(Fixture));
