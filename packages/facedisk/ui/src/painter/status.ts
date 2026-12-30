import type { PainterTaskSummary } from "../api-types.js";
import type { TaskView } from "../api.js";

export type TaskRollup = { state: string; label: string; count: number; taskId?: string };

/** Highest-priority actionable state first (design section 2). */
const PRIORITY = ["needs input", "failed", "running", "queued", "draft", "done"] as const;
type State = (typeof PRIORITY)[number];

export function taskState(status: string): State {
  switch (status) {
    case "running":
      return "running";
    case "done":
      return "done";
    case "failed":
    case "stopped":
      return "failed";
    case "needs_input":
    case "waiting":
    case "blocked":
      return "needs input";
    case "draft":
      return "draft";
    default:
      return "queued";
  }
}

const TEXT: Record<State, (count: number) => string> = {
  "needs input": () => "Needs input",
  failed: () => "Failed",
  running: (count) => `${count} running`,
  queued: (count) => `${count} queued`,
  draft: (count) => `${count} draft`,
  done: () => "Done · Review",
};

/** Text for a set of tasks: `No tasks`, `1 draft`, `Failed · 3 tasks`. It never claims code was applied. */
export function rollupTasks(tasks: readonly TaskView[]): TaskRollup {
  const live = [
    ...new Map(
      tasks
        .filter((task) => task.frontmatter.status !== "archived")
        .map((t) => [t.frontmatter.id, t]),
    ).values(),
  ];
  if (!live.length) return { state: "none", label: "No tasks", count: 0 };
  const states = live.map((task) => taskState(task.frontmatter.status));
  const top = PRIORITY.find((candidate) => states.includes(candidate)) ?? "queued";
  const inTop = states.filter((state) => state === top).length;
  const base = TEXT[top](inTop);
  const label =
    live.length > 1 && (top === "failed" || top === "needs input" || top === "done")
      ? `${base} · ${live.length} tasks`
      : base;
  const pick = live.find((task) => taskState(task.frontmatter.status) === top);
  return { state: top, label, count: live.length, taskId: pick?.frontmatter.id };
}

/** Tasks the Painter prompt labelled with this target (modules, files or arrows). */
export function tasksForTargets(tasks: readonly TaskView[], ids: readonly string[]): TaskView[] {
  return tasks.filter(
    (task) =>
      task.frontmatter.labels?.includes("painter") &&
      ids.some((id) => task.frontmatter.labels?.includes(`painter-${id}`)),
  );
}

const SUMMARY_PRIORITY = ["needs_input", "failed", "running", "queued", "draft", "done"] as const;

/**
 * Text for a server-side task summary (durable associations plus legacy labels). Without
 * `tasks:read` the server sends `unavailable`, never a count. "Done" only means a result can be
 * reviewed; it never says the code was applied.
 */
export function summaryStatus(summary: PainterTaskSummary | undefined): {
  label: string;
  state: string;
} {
  if (!summary || summary.state === "unavailable")
    return { label: "Tasks unavailable", state: "unavailable" };
  if (summary.total === 0 || summary.state === "none") return { label: "No tasks", state: "none" };
  const top = SUMMARY_PRIORITY.find((state) => summary.counts[state] > 0) ?? "queued";
  const count = summary.counts[top];
  const base =
    top === "needs_input"
      ? "Needs input"
      : top === "failed"
        ? "Failed"
        : top === "done"
          ? "Done · Review"
          : `${count} ${top}`;
  const label =
    summary.total > 1 && (top === "needs_input" || top === "failed" || top === "done")
      ? `${base} · ${summary.total} tasks`
      : base;
  return { label: summary.inherited ? `${label} (inherited)` : label, state: top };
}
