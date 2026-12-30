import { useState, type ReactNode } from "react";
import type { Project } from "@boof/heart/schema";
import { TooltipProvider } from "@/ui/tooltip";
import type { AppData } from "../useAppData.js";
import type { Route } from "../lib/route.js";
import type { HarnessesState } from "../useHarnesses.js";
import { AddProjectModal } from "../components/Projects.js";
import { CommandConsole, type ConsoleAssistant } from "./CommandConsole.js";
import { useConcierge } from "./useConcierge.js";
import type { ConciergeContext } from "../api-types.js";
import { CommandPalette, SearchButton } from "./CommandPalette.js";
import { availableActions } from "../lib/console-command.js";
import { useHeldScopes } from "../lib/useHeldScopes.js";
import { useCommandActions } from "./useCommandActions.js";
import { useEpics } from "../tasks/useEpics.js";
import { BottomBar } from "./BottomBar.js";
import { ProjectMenu } from "./ProjectMenu.js";
import { HomeLink, Rail } from "./Rail.js";
import { RunnerOverviewContext } from "../lib/runner-overview-context.js";
import { useRunnerOverview } from "../lib/useRunnerOverview.js";
import { TopBar } from "./TopBar.js";
import { ThemeMenu } from "./ThemeMenu.js";
import { inboxCount, inboxGroups } from "../lib/inbox.js";
import { groupTasks } from "../lib/task-groups.js";
import { navKey, type NavCounts, type NavKey } from "./nav.js";
import { usePainterEnabled, storiesHref } from "../lib/painter-capability.js";

const OPEN_STATUSES = new Set(["draft", "pending", "running", "action"]);

/**
 * On narrow screens the project menu lives in the "More" sheet, which closes when the dialog
 * opens, so the dialog has nothing to return focus to: hand it to the More button instead.
 */
function restoreMoreFocus() {
  window.setTimeout(() => {
    if (document.activeElement && document.activeElement !== document.body) return;
    const more = document.querySelector<HTMLElement>("[data-more-trigger]");
    if (more && more.offsetParent !== null) more.focus();
  }, 100);
}

/** What the assistant is told about the screen: the screen name and ids; the server adds titles. */
export function conciergeContextOf(route: Route | null): ConciergeContext | null {
  if (!route || route.name === "home") return null;
  switch (route.name) {
    case "painter":
      return null;
    case "task":
      return { screen: "task", taskId: route.taskId };
    case "wizard":
      return { screen: "plans" };
    case "plans":
      return {
        screen: "plans",
        ...(route.planId ? { planId: route.planId } : {}),
        ...(route.goalId ? { goalId: route.goalId } : {}),
      };
    default:
      return { screen: route.name };
  }
}

export function AppShell({
  data,
  projects,
  selected,
  route,
  navigate,
  onSelectProject,
  onProjectAdded,
  harnesses,
  children,
}: {
  data: AppData;
  projects: Project[] | null;
  selected: Project | null;
  route: Route | null;
  navigate: (to: Route, opts?: { replace?: boolean }) => void;
  onSelectProject: (id: string) => void;
  onProjectAdded: (project: Project) => void;
  /** The readiness check App already loaded; the topbar and the actions read it from here. */
  harnesses: HarnessesState;
  children: ReactNode;
}) {
  const runner = useRunnerOverview();
  const [adding, setAdding] = useState(false);
  const [searching, setSearching] = useState(false);
  const pid = selected?.id ?? null;
  const painterIsEnabled = usePainterEnabled(pid ?? undefined);
  const stories = storiesHref();
  const epics = useEpics(pid, data.tasks);
  // The hierarchy actions apply to the task on screen (not to a new, unsaved one).
  const currentTask =
    route?.name === "task"
      ? (data.tasks.find((t) => t.frontmatter.id === route.taskId) ?? null)
      : null;
  const held = useHeldScopes();
  const agentBlocked = harnesses.status !== null && !harnesses.status.anyReady;
  const concierge = useConcierge(pid, conciergeContextOf(route), () => {
    void Promise.all([data.refresh(), epics.reload()]);
  });
  const conciergeAvailable = concierge.status?.available === true;
  const assistant: ConsoleAssistant = {
    available: conciergeAvailable,
    reason: concierge.status
      ? concierge.status.reason
      : "The assistant's status could not be read.",
    noProject: pid === null,
    state: concierge.state,
    ask: (text) => void concierge.ask(text),
    apply: concierge.apply,
    discard: concierge.discard,
    cancel: concierge.cancel,
  };
  // Without the assistant there is no conversation to reset; the command still succeeds.
  const resetAssistant = () => (conciergeAvailable ? concierge.reset() : undefined);
  const palette = useCommandActions({
    data,
    projects,
    pid,
    navigate,
    onSelectProject,
    epics,
    currentTask,
    resetAssistant,
    agentBlocked,
    painterEnabled: painterIsEnabled,
    mode: "toast",
  });
  const consoleActions = useCommandActions({
    data,
    projects,
    pid,
    navigate,
    onSelectProject,
    epics,
    currentTask,
    resetAssistant,
    agentBlocked,
    painterEnabled: painterIsEnabled,
    mode: "throw",
  });
  const counts: NavCounts = {
    tasks: data.tasks.filter((t) => OPEN_STATUSES.has(t.frontmatter.status)).length,
    plans: data.plans.length,
    inbox: inboxCount(
      inboxGroups(
        data.actions,
        selected
          ? { pid: selected.id, needsYou: groupTasks(data.tasks, data.plans).needsYou }
          : null,
        projects ?? [],
      ),
    ),
  };

  const go = (key: NavKey) => {
    if (key === "home") return navigate({ name: "home" });
    if (key === "inbox") return navigate({ name: "inbox" });
    if (!pid) return;
    if (key === "painter")
      return navigate({ name: "painter", pid, selection: { kind: "overview" } });
    if (key === "settings") return navigate({ name: "settings", pid, page: "project" });
    navigate({ name: key, pid });
  };

  // `close` shuts the More sheet before an action in it runs; the rail passes nothing.
  const projectMenu = (close?: () => void) => (
    <ProjectMenu
      projects={projects}
      selected={selected}
      onSelect={(id) => {
        close?.();
        onSelectProject(id);
      }}
      onAddProject={() => {
        close?.();
        setAdding(true);
      }}
    />
  );

  return (
    <RunnerOverviewContext.Provider value={runner}>
      <TooltipProvider>
        <div
          className={`flex bg-page font-sans text-ink ${route?.name === "painter" ? "h-dvh overflow-hidden" : "min-h-screen"}`}
        >
          <Rail
            active={navKey(route)}
            counts={counts}
            go={go}
            painterEnabled={painterIsEnabled}
            projectMenu={projectMenu()}
            footer={
              <>
                <SearchButton onClick={() => setSearching(true)} withShortcut />
                <ThemeMenu />
              </>
            }
          />
          <div
            className={`flex min-w-0 flex-1 flex-col px-4 min-[720px]:px-8 ${route?.name === "painter" ? "min-h-0" : ""}`}
          >
            <div className="flex h-11 items-center min-[720px]:hidden">
              <HomeLink />
            </div>
            <TopBar
              runner={runner}
              data={data}
              projects={projects}
              selected={selected}
              needsYou={counts.inbox}
              harnesses={harnesses}
            />
            <main
              className={
                route?.name === "painter"
                  ? "mx-auto flex min-h-0 w-full min-w-0 flex-1 flex-col pt-2 pb-14 min-[720px]:pb-2"
                  : "mx-auto w-full max-w-[1320px] min-w-0 flex-1 pt-6 pb-8 min-[720px]:pb-12"
              }
            >
              {children}
            </main>
            <CommandConsole actions={consoleActions.actions} assistant={assistant} />
          </div>
          <BottomBar
            active={navKey(route)}
            counts={counts}
            go={go}
            painterEnabled={painterIsEnabled}
            moreContent={(close) => (
              <>
                {painterIsEnabled && stories && (
                  <a
                    href={stories}
                    className="focus-ring flex h-9 items-center rounded-lg px-2 text-[length:var(--text-body)] text-ink-muted hover:bg-accent hover:text-ink"
                  >
                    Stories
                  </a>
                )}
                <SearchButton
                  onClick={() => {
                    close();
                    setSearching(true);
                  }}
                />
                {projectMenu(close)}
                <ThemeMenu onPicked={close} />
              </>
            )}
          />
          <CommandPalette
            actions={availableActions(palette.actions, held)}
            open={searching}
            onOpenChange={setSearching}
          />
          {palette.stopDialog}
          {consoleActions.stopDialog}
          <AddProjectModal
            open={adding}
            onOpenChange={(open) => {
              setAdding(open);
              if (!open) restoreMoreFocus();
            }}
            projectsRoot={data.settings?.projectsRoot}
            onAdded={(p) => {
              setAdding(false);
              onProjectAdded(p);
            }}
          />
        </div>
      </TooltipProvider>
    </RunnerOverviewContext.Provider>
  );
}
