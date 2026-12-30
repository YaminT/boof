import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { PainterPanelTab } from "../lib/route.js";
import { BrowseView } from "./PainterBrowse.js";
import {
  ConnectionDetails,
  FileDetails,
  Heading,
  ImpactDetails,
  ModuleDetails,
  PairDetails,
} from "./PainterDetails.js";
import { DraftReview } from "./PainterDraftReview.js";
import { EditActions, EditForm } from "./PainterEditForms.js";
import { PainterTaskChanges } from "./PainterTaskChanges.js";
import { newIntentId } from "./draft-overlay.js";
import { usePainter } from "./panel-context.js";
import { rollupTasks, tasksForTargets } from "./status.js";

const btn =
  "focus-ring rounded-lg border border-line bg-surface px-3 py-1.5 text-[length:var(--text-body)] disabled:opacity-50";

const TABS: Array<{ id: PainterPanelTab; label: string }> = [
  { id: "details", label: "Details" },
  { id: "prompt", label: "Add prompt" },
  { id: "tasks", label: "Tasks" },
  { id: "browse", label: "Browse" },
];

function DetailsView() {
  const { nav, projection } = usePainter();
  const selection = nav.selection;
  if (selection.kind === "section") return <ModuleDetails id={selection.id} />;
  if (selection.kind === "node") return <FileDetails id={selection.id} />;
  if (selection.kind === "edge")
    return <ConnectionDetails from={selection.from} to={selection.to} />;
  if (selection.kind === "pair") return <PairDetails a={selection.a} b={selection.b} />;
  if (selection.kind === "impact") return <ImpactDetails id={selection.id} />;
  if (nav.scope !== "overview") return <ModuleDetails id={nav.scope} />;
  return (
    <section aria-label="Project details" className="grid gap-2">
      <Heading>Project overview</Heading>
      <p className="m-0">
        {projection
          ? `${projection.cards.length} modules and ${projection.totalBundles} dependency bundles.`
          : "Loading…"}{" "}
        Open a module to see what it contains, or choose Details on a card.
      </p>
      <p className="m-0 text-ink-muted">
        An arrow means the source imports the destination. It comes from static analysis.
      </p>
    </section>
  );
}

function PromptView() {
  const { prompt, caps, labelOf, projection, nav, draft, editor } = usePainter();
  const ref = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => ref.current?.focus(), []);
  const modules = prompt.targets.filter((id) => id.startsWith("sec_") || id.startsWith("grp_"));
  const files = projection
    ? modules.reduce(
        (sum, id) => sum + (projection.cards.find((card) => card.id === id)?.fileCount ?? 0),
        0,
      )
    : 0;
  return (
    <section aria-label="Add prompt inspector" className="grid gap-3">
      <Heading>Add prompt</Heading>
      <p className="m-0 text-ink-muted">
        Describe a change to the selected targets. This creates one draft Boof task; nothing runs
        until you queue it.
      </p>
      <ul aria-label="Prompt targets" className="m-0 flex list-none flex-wrap gap-2 p-0">
        {prompt.targets.length === 0 && (
          <li className="text-ink-muted">
            Select a module, file or arrow, then choose Add prompt in Details.
          </li>
        )}
        {prompt.targets.map((id) => (
          <li key={id}>
            <button
              type="button"
              aria-label={`Remove target ${labelOf(id)}`}
              className="focus-ring rounded-full border border-line px-3 py-1 text-[13px]"
              onClick={() => prompt.toggleTarget(id)}
            >
              {labelOf(id)} ✕
            </button>
          </li>
        ))}
      </ul>
      {prompt.targets.length > 0 && (
        <p data-testid="prompt-scope-preview" className="m-0 text-[length:var(--text-body)]">
          Scope: {prompt.targets.length} target{prompt.targets.length === 1 ? "" : "s"}
          {modules.length ? ` · about ${files} files in ${modules.length} module(s)` : ""}. The
          server resolves the exact files when the task is created.
        </p>
      )}
      <label className="grid gap-1 font-medium">
        Prompt text
        <textarea
          ref={ref}
          aria-label="Prompt text"
          rows={5}
          value={prompt.text}
          className="rounded-lg border border-line bg-page p-2 font-normal"
          onChange={(event) => prompt.setText(event.target.value)}
        />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={btn}
          disabled={
            !caps.prompt || prompt.busy || !prompt.text.trim() || prompt.targets.length === 0
          }
          onClick={() => void prompt.submit()}
        >
          {prompt.busy ? "Creating…" : "Create draft task"}
        </button>
        <button
          type="button"
          className={btn}
          disabled={!caps.edit || !prompt.text.trim() || prompt.targets.length === 0}
          onClick={() => {
            draft.addIntent({
              id: newIntentId(),
              kind: "prompt",
              targets: prompt.targets,
              text: prompt.text.trim(),
            });
            prompt.clear();
            editor.open({ kind: "review" });
          }}
        >
          Add to draft changes
        </button>
        <button type="button" className={btn} onClick={() => prompt.clear()}>
          Clear
        </button>
        <button type="button" className={btn} onClick={() => nav.openPanel("tasks")}>
          Tasks
        </button>
      </div>
      {!caps.prompt && (
        <p role="status" className="m-0 text-ink-muted">
          Creating a task needs the tasks:write permission.
        </p>
      )}
      {prompt.message && (
        <p role="status" className="m-0">
          {prompt.message}
        </p>
      )}
    </section>
  );
}

function TasksView() {
  const { nav, painterTasks, tasks, openTask, route, navigateRoute, pid, labelOf, taskIdsFor } =
    usePainter();
  const [all, setAll] = useState(false);
  const selected = nav.selection;
  const ids = [
    ...(selected.kind === "section" || selected.kind === "node" ? [selected.id] : []),
    ...(nav.scope !== "overview" ? [nav.scope] : []),
  ];
  const summarized = taskIdsFor(ids);
  const scoped =
    all || ids.length === 0
      ? painterTasks
      : painterTasks.filter(
          (task) => summarized.has(task.frontmatter.id) || tasksForTargets([task], ids).length > 0,
        );
  const taskId = nav.context?.task ?? "";
  return (
    <section aria-label="Painter tasks" className="grid gap-3">
      <Heading>Tasks</Heading>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={all} onChange={(event) => setAll(event.target.checked)} />
        All Painter tasks in this project
      </label>
      {!all && ids.length > 0 && (
        <p className="m-0 text-ink-muted">For {ids.map((id) => labelOf(id)).join(", ")}</p>
      )}
      {scoped.length === 0 && <p className="m-0 text-ink-muted">No tasks yet.</p>}
      <ul aria-label="Painter task list" className="m-0 list-none p-0">
        {scoped.map((task) => (
          <li key={task.frontmatter.id} className="grid gap-1 border-b border-line py-2">
            <strong className="font-semibold">{task.frontmatter.title}</strong>
            <span className="text-ink-muted" data-testid="task-state">
              {rollupTasks([task]).label} · {task.frontmatter.status}
            </span>
            {task.frontmatter.status === "draft" && (
              <span className="text-ink-muted">Draft · Not queued</span>
            )}
            {task.frontmatter.status === "done" && (
              <span className="text-ink-muted">
                Task branch · Not applied to checkout. Review it with Map changes.
              </span>
            )}
            <span className="flex flex-wrap gap-3">
              <button
                type="button"
                className="focus-ring bg-transparent p-0 text-accent-brand underline"
                onClick={() =>
                  navigateRoute({ name: "task", pid, taskId: task.frontmatter.id, view: "edit" })
                }
              >
                Open task
              </button>
              <button
                type="button"
                className="focus-ring bg-transparent p-0 text-accent-brand underline"
                aria-label={`Map changes for ${task.frontmatter.title}`}
                onClick={() => openTask(task.frontmatter.id)}
              >
                Map changes
              </button>
            </span>
          </li>
        ))}
      </ul>
      {taskId && tasks.some((task) => task.frontmatter.id === taskId) && (
        <PainterTaskChanges
          pid={pid}
          route={route}
          navigate={navigateRoute}
          tasks={tasks}
          taskId={taskId}
        />
      )}
    </section>
  );
}

function ToolsView() {
  const { nav, sections, labelOf, files, editor } = usePainter();
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const options = [
    ...sections.map((section) => ({ id: section.id, label: `Module · ${section.label}` })),
    ...files.items
      .filter((file) => file.kind === "file" && file.sectionId)
      .map((file) => ({ id: file.id, label: file.path })),
  ];
  if (editor.form?.kind === "review") return <DraftReview />;
  if (editor.form) return <EditForm form={editor.form} />;
  return (
    <section aria-label="Tools" className="grid gap-3">
      <Heading>Tools</Heading>
      <EditActions />
      <section aria-label="Compare" className="grid gap-2 rounded-lg border border-line p-2">
        <h3 className="m-0 font-medium">Compare</h3>
        {(
          [
            ["Compare endpoint A", a, setA],
            ["Compare endpoint B", b, setB],
          ] as const
        ).map(([label, value, set]) => (
          <label key={label} className="grid gap-1">
            {label}
            <select
              aria-label={label}
              value={value}
              className="rounded-lg border border-line bg-page p-1.5"
              onChange={(event) => set(event.target.value)}
            >
              <option value="">Choose…</option>
              {options.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        ))}
        <button
          type="button"
          className={`${btn} justify-self-start`}
          disabled={!a || !b || a === b}
          onClick={() => nav.select({ kind: "pair", a, b })}
        >
          Compare {a && b ? `${labelOf(a)} and ${labelOf(b)}` : ""}
        </button>
      </section>
      <section aria-label="Layout" className="grid gap-2 rounded-lg border border-line p-2">
        <h3 className="m-0 font-medium">Layout</h3>
        <button
          type="button"
          className={`${btn} justify-self-start`}
          onClick={() => {
            try {
              for (const key of Object.keys(window.sessionStorage))
                if (key.startsWith("boof:painter:pos:")) window.sessionStorage.removeItem(key);
            } catch {
              /* nothing stored */
            }
            nav.patchContext({ at: undefined });
            window.dispatchEvent(new CustomEvent("painter-arrange"));
          }}
        >
          Arrange unpinned
        </button>
      </section>
    </section>
  );
}

/** One right panel: four tabs plus the Tools action view. Escape closes the topmost view. */
export function PainterPanel({ width, onWidth }: { width: number; onWidth(next: number): void }) {
  const { nav, prompt, editor } = usePainter();
  const tab = nav.tab ?? "details";
  const body = useRef<HTMLDivElement | null>(null);
  // A different view starts at its top, not wherever the previous one was scrolled.
  useEffect(() => {
    body.current?.scrollTo({ top: 0 });
  }, [tab, editor.form?.kind, nav.selection]);
  const drag = useRef<{ x: number; width: number } | null>(null);
  const onDown = (event: ReactPointerEvent) => {
    drag.current = { x: event.clientX, width };
    (event.target as HTMLElement).setPointerCapture(event.pointerId);
  };
  const onMove = (event: ReactPointerEvent) => {
    if (!drag.current) return;
    onWidth(Math.min(440, Math.max(320, drag.current.width + drag.current.x - event.clientX)));
  };
  return (
    <aside
      aria-label="Painter panel"
      data-testid="painter-panel"
      className="z-30 flex min-h-0 w-[var(--painter-panel-w)] shrink-0 flex-col border-l border-line bg-surface max-[1199px]:absolute max-[1199px]:inset-y-0 max-[1199px]:right-0 max-[1199px]:shadow-2xl max-[719px]:fixed max-[719px]:inset-0 max-[719px]:z-50 max-[719px]:w-full"
      style={{ ["--painter-panel-w" as string]: `${width}px` }}
    >
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize panel"
        className="absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize max-[1199px]:hidden"
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={() => (drag.current = null)}
      />
      <div className="sticky top-0 flex items-center gap-1 border-b border-line bg-surface px-2 py-2">
        <div role="tablist" aria-label="Panel" className="flex min-w-0 flex-1 flex-wrap gap-1">
          {TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={nav.tab === item.id}
              className={`focus-ring rounded-md px-2.5 py-1 text-[13.6px] ${
                nav.tab === item.id ? "bg-accent font-semibold" : "text-ink-muted"
              }`}
              onClick={() => nav.openPanel(item.id)}
            >
              {item.label}
              {item.id === "prompt" && prompt.targets.length > 0
                ? ` (${prompt.targets.length})`
                : ""}
            </button>
          ))}
        </div>
        <button
          type="button"
          aria-label="Close panel"
          className="focus-ring rounded-md px-2 py-1 text-[16px]"
          onClick={() => nav.closePanel()}
        >
          ✕
        </button>
      </div>
      <div
        ref={body}
        data-testid="painter-panel-body"
        className="min-h-0 flex-1 overflow-y-auto p-3"
      >
        {tab === "details" && <DetailsView />}
        {tab === "prompt" && <PromptView />}
        {tab === "tasks" && <TasksView />}
        {tab === "browse" && <BrowseView />}
        {tab === "tools" && <ToolsView />}
      </div>
    </aside>
  );
}
