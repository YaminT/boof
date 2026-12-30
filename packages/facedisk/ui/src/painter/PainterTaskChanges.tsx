import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type TaskView } from "../api.js";
import type { Route } from "../lib/route.js";
import { onTokenChange } from "../token.js";
import { useLive } from "../useLive.js";
import { createTaskReviewCoalescer } from "./task-review.js";
import type { TaskComparison } from "./types.js";

type PainterRoute = Extract<Route, { name: "painter" }>;

/** Verified before/after comparison of one task's branch; it never changes the checkout map. */
export function PainterTaskChanges({
  pid,
  route,
  navigate,
  tasks,
  taskId,
}: {
  pid: string;
  route: PainterRoute;
  navigate: (to: Route) => void;
  tasks: TaskView[];
  taskId: string;
}) {
  const [taskComparison, setTaskComparison] = useState<TaskComparison | null>(null);
  const [taskFiles, setTaskFiles] = useState<Array<{ path: string; oldPath?: string }>>([]);
  const [taskIncludesUncommitted, setTaskIncludesUncommitted] = useState(false);
  const [taskDiffTruncated, setTaskDiffTruncated] = useState(false);
  const [taskLeftovers, setTaskLeftovers] = useState<{ ref: string; sha: string } | undefined>();
  const [taskDiffStamp, setTaskDiffStamp] = useState<{ base: string; head: string } | null>(null);
  const [taskReviewBusy, setTaskReviewBusy] = useState(false);
  const [taskReviewError, setTaskReviewError] = useState("");
  const [selectedTaskChange, setSelectedTaskChange] = useState<{
    kind: string;
    label: string;
    detail: string;
    formerConsumers?: string[];
  } | null>(null);
  const activeTask = useRef(taskId);
  const taskIdentityEpoch = useRef(0);
  activeTask.current = taskId;
  const taskSide = route.context?.side ?? "after";
  const hasVerifiedLiveFiles = Boolean(
    taskComparison?.state === "available" &&
    taskComparison.publication?.liveFiles &&
    taskComparison.publication.base.base === taskComparison.publication.beforeCommit &&
    taskComparison.publication.base.head === taskComparison.publication.headCommit,
  );
  const returnToTaskFile = async (path: string) => {
    try {
      await api.getTask(pid, taskId);
      navigate({ name: "task", pid, taskId, view: "changes", file: path });
    } catch (error) {
      setTaskReviewError(
        error instanceof Error ? error.message : "Task access is no longer available",
      );
    }
  };
  const openAuthorizedPlanGoal = async (planId: string, goalId: string) => {
    try {
      const plan = await api.getPlan(pid, planId);
      if (!plan.goals.some((goal) => goal.id === goalId))
        throw new Error("Plan goal is no longer available");
      navigate({ name: "plans", pid, planId, goalId });
    } catch (error) {
      setTaskReviewError(
        error instanceof Error ? error.message : "Plan access is no longer available",
      );
    }
  };
  useEffect(() => {
    setTaskComparison((current) => (current && current.taskId !== taskId ? null : current));
    setTaskFiles([]);
    setTaskDiffStamp(null);
    setTaskIncludesUncommitted(false);
    setTaskDiffTruncated(false);
    setTaskReviewError("");
    setTaskLeftovers(undefined);
    setSelectedTaskChange(null);
  }, [taskId]);
  useEffect(() => {
    const clearPrivateState = () => {
      taskIdentityEpoch.current += 1;
      activeTask.current = "";
      setTaskComparison(null);
      setTaskFiles([]);
      setTaskDiffStamp(null);
      setTaskIncludesUncommitted(false);
      setTaskDiffTruncated(false);
      setTaskLeftovers(undefined);
      setSelectedTaskChange(null);
      setTaskReviewBusy(false);
      setTaskReviewError("");
    };
    return onTokenChange(clearPrivateState);
  }, []);
  const loadTaskReview = useCallback(
    async (id: string) => {
      if (!id) return;
      const identityEpoch = taskIdentityEpoch.current;
      setTaskReviewBusy(true);
      setTaskReviewError("");
      try {
        const [comparison, diff] = await Promise.all([
          api.runPainter<TaskComparison>(pid, { action: "changes", taskId: id }),
          api.getTaskDiff(pid, id),
        ]);
        if (activeTask.current !== id || taskIdentityEpoch.current !== identityEpoch) return;
        setTaskComparison(comparison.result);
        setSelectedTaskChange(null);
        setTaskFiles(
          diff.files.map((file) => ({
            path: file.path,
            ...(file.oldPath ? { oldPath: file.oldPath } : {}),
          })),
        );
        setTaskIncludesUncommitted(Boolean(diff.includesUncommitted));
        setTaskDiffTruncated(diff.truncated);
        setTaskLeftovers(diff.leftovers);
        setTaskDiffStamp({ base: diff.base.sha, head: diff.head.sha });
      } catch (error) {
        if (activeTask.current === id && taskIdentityEpoch.current === identityEpoch)
          setTaskReviewError(error instanceof Error ? error.message : String(error));
      } finally {
        if (activeTask.current === id && taskIdentityEpoch.current === identityEpoch)
          setTaskReviewBusy(false);
      }
    },
    [pid],
  );
  const taskRecheck = useMemo(
    () => createTaskReviewCoalescer((id) => void loadTaskReview(id)),
    [loadTaskReview],
  );
  useEffect(() => {
    taskRecheck.activate(taskId);
    return () => taskRecheck.cancel();
  }, [taskId, taskRecheck]);
  useLive({
    onEvent: (event) => {
      if (event.project === pid && event.task === activeTask.current)
        taskRecheck.schedule(event.task);
    },
    onReconnect: () => {
      if (activeTask.current) taskRecheck.schedule(activeTask.current);
    },
  });
  const go = (side: "before" | "after") =>
    navigate({
      name: "painter",
      pid,
      selection: route.selection,
      context: { ...route.context, task: taskId, side },
    });

  return (
    <section aria-label="Task changes" className="grid gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={!taskId || taskReviewBusy}
          className="focus-ring rounded-lg border border-line px-3 py-1.5"
          onClick={() => void loadTaskReview(taskId)}
        >
          {taskReviewBusy ? "Checking task…" : "Map changes"}
        </button>
        <button
          type="button"
          aria-pressed={taskSide === "before"}
          className="focus-ring rounded-lg border border-line px-3 py-1.5"
          onClick={() => go("before")}
        >
          Before
        </button>
        <button
          type="button"
          aria-pressed={taskSide === "after"}
          className="focus-ring rounded-lg border border-line px-3 py-1.5"
          onClick={() => go("after")}
        >
          After
        </button>
        <button
          type="button"
          className="focus-ring rounded-lg border border-line px-3 py-1.5"
          onClick={() => navigate({ name: "task", pid, taskId, view: "changes" })}
        >
          Back to task Changes
        </button>
        {tasks.find((task) => task.frontmatter.id === taskId)?.frontmatter.planRef &&
          (() => {
            const ref = tasks.find((task) => task.frontmatter.id === taskId)!.frontmatter.planRef!;
            return (
              <button
                type="button"
                className="focus-ring rounded-lg border border-line px-3 py-1.5"
                onClick={() => void openAuthorizedPlanGoal(ref.planId, ref.goalId)}
              >
                Plan goal · {ref.goalId}
              </button>
            );
          })()}
      </div>
      {taskReviewError && (
        <p role="alert" className="mb-0 mt-2 text-failed">
          {taskReviewError}
        </p>
      )}
      {taskComparison?.state === "unavailable" && (
        <p role="status" className="mb-0 mt-2 text-ink-muted">
          Task comparison unavailable ({taskComparison.reason ?? "source-unavailable"}). The regular
          Changes view remains available.
        </p>
      )}
      {taskComparison?.state === "available" && taskComparison.publication && (
        <div className="mt-3">
          <p className="m-0 text-[length:var(--text-meta)]">
            {taskComparison.publication.base.provenance === "task-log-ancestry-checked"
              ? "Task log · ancestry checked"
              : "Estimated from merge base"}
            {" · "}
            {tasks.find((task) => task.frontmatter.id === taskId)?.branch ??
              `boof-runner/${taskId}`}
            {" · "}base{" "}
            <code title={taskComparison.publication.beforeCommit}>
              {taskComparison.publication.beforeCommit.slice(0, 12)}
            </code>
            {" → "}head{" "}
            <code title={taskComparison.publication.headCommit}>
              {taskComparison.publication.headCommit.slice(0, 12)}
            </code>
          </p>
          <p className="mb-2 mt-1 text-[length:var(--text-meta)] text-ink-muted">
            {taskComparison.publication.delta.added.length} added ·{" "}
            {taskComparison.publication.delta.removed.length} removed ·{" "}
            {taskComparison.publication.delta.changed.length} changed ·{" "}
            {taskComparison.publication.delta.indeterminate.length} indeterminate
          </p>
          {hasVerifiedLiveFiles && taskComparison.publication.liveFiles ? (
            <section
              aria-label="Live task files"
              className="my-2 rounded-lg border border-accent-brand/40 p-2"
            >
              <h3 className="m-0 text-sm font-semibold">Live touched files · verified source</h3>
              <p className="mb-1 mt-1 text-xs text-ink-muted">
                Worktree metadata matched base{" "}
                {taskComparison.publication.beforeCommit.slice(0, 12)} and head{" "}
                {taskComparison.publication.headCommit.slice(0, 12)} · observed{" "}
                {taskComparison.publication.liveFiles.observedAt}.
              </p>
              {taskComparison.publication.liveFiles.files.length === 0 ? (
                <p className="m-0 text-xs text-ink-muted">No live files were reported.</p>
              ) : (
                <ul className="m-0 list-none p-0 text-xs">
                  {taskComparison.publication.liveFiles.files.map((file) => (
                    <li key={`${file.oldPath ?? ""}:${file.path}`} className="font-mono">
                      {file.oldPath ? `${file.oldPath} → ` : ""}
                      {file.path} · {file.status}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ) : (
            <p role="status" className="my-2 text-xs text-ink-muted">
              Live worktree file markers are unavailable for this comparison.
            </p>
          )}
          {taskDiffStamp &&
            (taskDiffStamp.base !== taskComparison.publication.beforeCommit ||
              taskDiffStamp.head !== taskComparison.publication.headCommit) && (
              <p role="status" className="my-2 rounded-lg bg-accent-brand/10 px-3 py-2 text-sm">
                Changes uses a different base or head from this committed map comparison. Its file
                list is not overlaid here. Open task Changes to inspect the diff.
              </p>
            )}
          <div className="grid gap-3 grid-cols-1">
            {(taskSide === "before"
              ? (["removed", "changed"] as const)
              : (["added", "changed"] as const)
            ).map((kind) => {
              const items = taskComparison.publication!.delta[kind];
              return (
                <section
                  key={kind}
                  aria-label={`${kind} interactions`}
                  className="rounded-lg border border-line p-2"
                >
                  <h3 className="m-0 capitalize text-sm font-semibold">{kind} interactions</h3>
                  {items.length === 0 ? (
                    <p className="mb-0 mt-1 text-xs text-ink-muted">None</p>
                  ) : (
                    <ul className="m-0 mt-1 list-none p-0">
                      {items.map((item, index) => {
                        const record = "before" in item ? item[taskSide] : item;
                        const label =
                          record.label ??
                          (record.operationKey
                            ? `${record.kind ?? "interaction"}: ${record.operationKey}`
                            : record.from && record.to
                              ? `${record.from} → ${record.to}`
                              : (record.id ?? `${kind} interaction ${index + 1}`));
                        const key = `${kind}:${record.id ?? index}`;
                        const detail =
                          "before" in item
                            ? `Before: ${item.before.from ?? "?"} → ${item.before.to ?? "?"} · After: ${item.after.from ?? "?"} → ${item.after.to ?? "?"} · Fields: ${item.fields.join(", ")}`
                            : `${record.kind ?? "relationship"}${record.operationKey ? ` · ${record.operationKey}` : ""}${record.from && record.to ? ` · ${record.from} → ${record.to}` : ""}`;
                        return (
                          <li key={key}>
                            <button
                              type="button"
                              className="w-full truncate py-1 text-left text-xs underline"
                              onClick={() =>
                                setSelectedTaskChange({
                                  kind,
                                  label,
                                  detail,
                                  formerConsumers:
                                    kind === "removed"
                                      ? [
                                          ...new Set(
                                            Object.values(
                                              taskComparison.publication!.delta.formerConsumers ??
                                                {},
                                            ).flat(),
                                          ),
                                        ]
                                      : undefined,
                                })
                              }
                            >
                              {label}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>
              );
            })}
          </div>
          {selectedTaskChange && (
            <p role="status" className="mb-0 mt-2 text-sm">
              <strong>
                {selectedTaskChange.kind} · {selectedTaskChange.label}
              </strong>
              <br />
              {selectedTaskChange.detail}. Semantic comparison excludes live patch text.
              {selectedTaskChange.formerConsumers &&
                selectedTaskChange.formerConsumers.length > 0 && (
                  <>
                    <br />
                    Previously recorded consumers on the before side:{" "}
                    {selectedTaskChange.formerConsumers.join(", ")}.
                  </>
                )}
            </p>
          )}
          {taskIncludesUncommitted && (
            <p className="my-2 rounded-lg bg-accent-brand/10 px-3 py-2 text-sm">
              The combined Task Changes file list includes uncommitted edits. They remain file
              markers only and are excluded from the committed relationship comparison.
            </p>
          )}
          {taskDiffTruncated && (
            <p role="status" className="my-2 text-xs text-ink-muted">
              The patch is truncated or loaded per file. The verified file list remains available in
              Changes.
            </p>
          )}
          {taskLeftovers && (
            <p className="my-2 rounded-lg bg-accent-brand/10 px-3 py-2 text-sm">
              Task Changes reports saved work on separate leftovers branch{" "}
              <code>{taskLeftovers.ref}</code>. It is excluded from this comparison.
            </p>
          )}
          {taskFiles.length > 0 &&
            taskDiffStamp?.base === taskComparison.publication.beforeCommit &&
            taskDiffStamp.head === taskComparison.publication.headCommit && (
              <ul aria-label="Task changed files" className="m-0 list-none p-0 text-sm">
                {taskFiles.map((file) => (
                  <li
                    key={`${file.oldPath ?? ""}:${file.path}`}
                    className="flex flex-wrap gap-2 border-t border-line py-1.5"
                  >
                    <span className="font-mono">
                      {file.oldPath ? `${file.oldPath} → ` : ""}
                      {file.path}
                    </span>
                    <button
                      type="button"
                      className="ml-auto text-accent-brand underline"
                      onClick={() => void returnToTaskFile(file.path)}
                    >
                      Open file in Changes
                    </button>
                  </li>
                ))}
              </ul>
            )}
          <p className="mb-0 mt-2 text-[length:var(--text-meta)] text-ink-muted">
            Verified task Changes file list. Live files are not treated as recomputed relationships.
          </p>
        </div>
      )}
    </section>
  );
}
