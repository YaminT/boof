import { useEffect, useState } from "react";
import type { PainterScopeFile } from "../api-types.js";
import { describeIntent } from "./draft-overlay.js";
import { Heading } from "./PainterDetails.js";
import { usePainter } from "./panel-context.js";

const btn =
  "focus-ring rounded-lg border border-line bg-surface px-3 py-1.5 text-[length:var(--text-body)] disabled:opacity-50";
const field = "rounded-lg border border-line bg-page p-2 font-normal";

/** The bottom tray: present only while a draft exists. It follows the owner across modules. */
export function DraftTray() {
  const { draft, editor, nav } = usePainter();
  if (!draft.visible) return null;
  return (
    <div
      data-testid="painter-draft-tray"
      className="flex min-h-11 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-line bg-accent px-3 py-1.5"
    >
      <strong data-testid="painter-draft-count" className="font-semibold">
        Draft changes ({draft.count}) · Not sent
      </strong>
      <span role="status" className="min-w-0 flex-1 truncate text-[13px] text-ink-muted">
        {draft.save.state === "saving"
          ? "Saving…"
          : draft.save.state === "error" || draft.save.state === "conflict"
            ? draft.save.error
            : "Saved"}
      </span>
      {(draft.save.state === "error" || draft.save.state === "conflict") && (
        <button
          type="button"
          className={btn}
          onClick={() =>
            draft.save.state === "conflict" ? editor.open({ kind: "review" }) : draft.retry()
          }
        >
          {draft.save.state === "conflict" ? "Resolve" : "Retry"}
        </button>
      )}
      <button
        type="button"
        className={btn}
        onClick={() => {
          editor.open({ kind: "review" });
          nav.openPanel("tools");
        }}
      >
        Review
      </button>
    </div>
  );
}

function PathList({
  title,
  items,
  empty,
}: {
  title: string;
  items: PainterScopeFile[];
  empty: string;
}) {
  return (
    <section aria-label={title} className="grid gap-1 rounded-lg border border-line p-2">
      <h3 className="m-0 font-medium">
        {title} ({items.length})
      </h3>
      {items.length === 0 ? (
        <p className="m-0 text-ink-muted">{empty}</p>
      ) : (
        <ul className="m-0 list-none p-0">
          {items.map((file) => (
            <li
              key={`${file.path}${file.movedTo ?? ""}`}
              className="break-all font-mono text-[12px]"
            >
              <span data-testid="scope-path">{file.path}</span>
              {file.movedTo ? ` → ${file.movedTo}` : ""}
              {file.proposed ? " (new)" : ""}
              <span className="font-sans text-ink-muted"> · {file.reasons.join(", ")}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Ordered intents, owner text, the exact scope and the one submit that creates a single draft task. */
export function DraftReview() {
  const { draft, editor, caps, labelOf, pathOf, files, openTask, navigateRoute, pid, publication } =
    usePainter();
  const batch = draft.batch;
  const scope = draft.scope;
  const [verifyText, setVerifyText] = useState("");
  const [pick, setPick] = useState("");
  useEffect(() => setVerifyText((batch?.verify ?? []).join("\n")), [batch?.batchId]);
  // Preview afresh when the review opens so stale warnings are current.
  useEffect(() => {
    void draft.refreshPreview();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batch?.batchId, publication?.id]);
  const errors = scope?.issues.filter((issue) => issue.level === "error") ?? [];
  const warnings = scope?.issues.filter((issue) => issue.level === "warning") ?? [];
  const created = draft.submit.created;
  const reason = !caps.edit
    ? "Creating a task from a draft needs the painter:edit permission."
    : !caps.prompt
      ? "Creating a task needs the tasks:write permission."
      : !scope
        ? "Saving the draft…"
        : errors.length
          ? "Fix the errors above first."
          : draft.save.state !== "idle"
            ? "Resolve the draft save problem first."
            : "";
  return (
    <section aria-label="Draft changes review" className="grid gap-3">
      <button type="button" className={`${btn} justify-self-start`} onClick={editor.close}>
        ‹ Tools
      </button>
      <Heading>Draft changes{batch ? ` (${batch.intents.length})` : ""}</Heading>
      <p data-testid="draft-state" className="m-0 text-ink-muted">
        {created ? "Draft · Not queued" : "Not sent · nothing has changed in your code"}
      </p>

      {created && (
        <div
          role="status"
          data-testid="draft-created"
          className="grid gap-2 rounded-lg border border-line p-2"
        >
          <strong>Draft task created · Draft · Not queued</strong>
          <span className="break-all text-[12.5px]">
            Task {created.taskId}
            {created.replayed ? " (same task as before)" : ""}. Queue it from the task page when you
            want the runner to start.
          </span>
          <span className="flex flex-wrap gap-2">
            <button
              type="button"
              className={btn}
              onClick={() =>
                navigateRoute({ name: "task", pid, taskId: created.taskId, view: "edit" })
              }
            >
              Open task
            </button>
            <button type="button" className={btn} onClick={() => openTask(created.taskId)}>
              Tasks
            </button>
            <button type="button" className={btn} onClick={draft.clearCreated}>
              Dismiss
            </button>
          </span>
        </div>
      )}

      {draft.save.state === "conflict" && (
        <div role="alert" className="grid gap-2 rounded-lg border border-line p-2">
          <span>{draft.save.error}</span>
          <span className="flex flex-wrap gap-2">
            <button type="button" className={btn} onClick={() => void draft.overwrite()}>
              Keep my edits and save
            </button>
            <button type="button" className={btn} onClick={() => void draft.reload()}>
              Load the saved draft
            </button>
          </span>
        </div>
      )}
      {draft.save.state === "error" && (
        <div role="alert" className="grid gap-2 rounded-lg border border-line p-2">
          <span>{draft.save.error}. Your edits are kept here.</span>
          <button type="button" className={`${btn} justify-self-start`} onClick={draft.retry}>
            Retry save
          </button>
        </div>
      )}

      {(draft.stale.source || draft.stale.ownerRevision || draft.stale.declaration) && (
        <div
          role="status"
          data-testid="draft-stale"
          className="grid gap-1 rounded-lg border border-line p-2"
        >
          <strong>Things changed since this draft was saved</strong>
          <span>
            {[
              draft.stale.source && "the checkout was repainted",
              draft.stale.ownerRevision && "the module map was edited",
              draft.stale.declaration && "the module declaration changed",
            ]
              .filter(Boolean)
              .join(", ")}
            .
          </span>
          {draft.difference?.changed && (
            <span data-testid="draft-difference" className="break-all font-mono text-[12px]">
              {[
                ...draft.difference.willChange.added.map((path) => `+ will change ${path}`),
                ...draft.difference.willChange.removed.map((path) => `− will change ${path}`),
                ...draft.difference.contextOnly.added.map((path) => `+ context ${path}`),
                ...draft.difference.contextOnly.removed.map((path) => `− context ${path}`),
              ].join("  ·  ")}
            </span>
          )}
        </div>
      )}

      {draft.submit.rejected && (
        <div
          role="alert"
          data-testid="draft-rejected"
          className="grid gap-1 rounded-lg border border-line p-2"
        >
          <strong>Not created: {draft.submit.rejected.reason.replace(/_/g, " ")}</strong>
          {draft.submit.rejected.reason === "scope_changed" && (
            <span>The scope changed. Review the difference above, then create the task again.</span>
          )}
          {draft.submit.rejected.issues.map((issue) => (
            <span key={`${issue.code}${issue.intentId ?? ""}`}>{issue.message}</span>
          ))}
        </div>
      )}
      {draft.submit.error && (
        <p role="alert" className="m-0 text-failed">
          {draft.submit.error}
        </p>
      )}

      {!batch && !created && <p className="m-0 text-ink-muted">No draft changes.</p>}

      {batch && (
        <>
          <ol aria-label="Draft intents" className="m-0 grid list-none gap-2 p-0">
            {batch.intents.map((intent, index) => (
              <li
                key={intent.id}
                data-testid="draft-intent"
                className="flex flex-wrap items-start gap-2 rounded-lg border border-line p-2"
              >
                <span className="min-w-0 flex-1 break-words">
                  {index + 1}. {describeIntent(intent, labelOf, pathOf, files.items)}
                </span>
                <button
                  type="button"
                  className={btn}
                  disabled={!caps.edit}
                  aria-label={`Remove: ${describeIntent(intent, labelOf, pathOf, files.items)}`}
                  onClick={() => draft.removeIntent(intent.id)}
                >
                  Remove
                </button>
              </li>
            ))}
          </ol>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={btn}
              disabled={!draft.canUndo || !caps.edit}
              onClick={draft.undo}
            >
              Undo
            </button>
            <button
              type="button"
              className={btn}
              disabled={!caps.edit}
              onClick={() => {
                draft.discard();
                editor.close();
              }}
            >
              Discard draft
            </button>
          </div>

          <label className="grid gap-1 font-medium">
            Task title
            <input
              value={batch.title ?? ""}
              maxLength={100}
              disabled={!caps.edit}
              className={field}
              onChange={(event) => draft.patchBatch({ title: event.target.value })}
            />
          </label>
          <label className="grid gap-1 font-medium">
            Owner prompt
            <textarea
              rows={5}
              value={batch.prompt}
              disabled={!caps.edit}
              maxLength={8000}
              className={field}
              onChange={(event) => draft.patchBatch({ prompt: event.target.value })}
            />
          </label>
          <label className="grid gap-1 font-medium">
            Verify commands (one per line; Painter never runs them)
            <textarea
              rows={2}
              value={verifyText}
              disabled={!caps.edit}
              className={field}
              onChange={(event) => {
                setVerifyText(event.target.value);
                draft.patchBatch({
                  verify: event.target.value
                    .split("\n")
                    .map((line) => line.trim())
                    .filter(Boolean),
                });
              }}
            />
          </label>

          <fieldset className="m-0 grid gap-2 rounded-lg border border-line p-2">
            <legend className="px-1 font-medium">Writable files you chose</legend>
            <ul
              aria-label="Chosen writable files"
              className="m-0 flex list-none flex-wrap gap-2 p-0"
            >
              {batch.writeFileIds.map((id) => (
                <li key={id}>
                  <button
                    type="button"
                    disabled={!caps.edit}
                    aria-label={`Remove writable ${pathOf(id)}`}
                    className="focus-ring rounded-full border border-line px-3 py-1 font-mono text-[12px]"
                    onClick={() =>
                      draft.patchBatch({
                        writeFileIds: batch.writeFileIds.filter((item) => item !== id),
                      })
                    }
                  >
                    {pathOf(id) || id} ✕
                  </button>
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap gap-2">
              <select
                aria-label="Add writable file"
                value={pick}
                disabled={!caps.edit}
                className={`${field} min-w-0 flex-1`}
                onChange={(event) => setPick(event.target.value)}
              >
                <option value="">Choose a file…</option>
                {files.items
                  .filter(
                    (file) =>
                      file.kind === "file" &&
                      file.sectionId &&
                      !batch.writeFileIds.includes(file.id),
                  )
                  .map((file) => (
                    <option key={file.id} value={file.id}>
                      {file.path}
                    </option>
                  ))}
              </select>
              <button
                type="button"
                className={btn}
                disabled={!pick || !caps.edit}
                onClick={() => {
                  draft.patchBatch({ writeFileIds: [...batch.writeFileIds, pick] });
                  setPick("");
                }}
              >
                Add file to write set
              </button>
            </div>
          </fieldset>

          {scope && (
            <>
              {errors.length > 0 && (
                <ul
                  aria-label="Errors"
                  role="alert"
                  className="m-0 list-none rounded-lg border border-line p-2 text-failed"
                >
                  {errors.map((issue) => (
                    <li key={`${issue.code}${issue.intentId ?? ""}${issue.message}`}>
                      {issue.message}
                    </li>
                  ))}
                </ul>
              )}
              {warnings.length > 0 && (
                <ul
                  aria-label="Warnings"
                  className="m-0 list-none rounded-lg border border-line p-2"
                >
                  {warnings.map((issue) => (
                    <li key={`${issue.code}${issue.intentId ?? ""}${issue.message}`}>
                      {issue.message}
                    </li>
                  ))}
                </ul>
              )}
              <PathList
                title="Will change"
                items={scope.willChange}
                empty="No existing file is changed."
              />
              <PathList title="Context only" items={scope.contextOnly} empty="No context files." />
              <section aria-label="Verify" className="grid gap-1 rounded-lg border border-line p-2">
                <h3 className="m-0 font-medium">
                  Verify ({scope.verify.commands.length + scope.verify.tests.length})
                </h3>
                {scope.verify.commands.length + scope.verify.tests.length === 0 ? (
                  <p className="m-0 text-ink-muted">No tests or commands yet.</p>
                ) : (
                  <ul className="m-0 list-none p-0 font-mono text-[12px]">
                    {scope.verify.commands.map((command) => (
                      <li key={command}>$ {command}</li>
                    ))}
                    {scope.verify.tests.map((file) => (
                      <li key={file.path}>{file.path}</li>
                    ))}
                  </ul>
                )}
              </section>
              <p data-testid="draft-snapshot" className="m-0 text-[12.5px] text-ink-muted">
                Source map {publication?.digest.slice(0, 8)} · owner revision {draft.ownerRevision}{" "}
                · scope {scope.digest.slice(0, 8)}
              </p>
            </>
          )}

          <div className="grid gap-1">
            <button
              type="button"
              className={`${btn} justify-self-start`}
              disabled={Boolean(reason) || draft.submit.busy}
              aria-describedby="draft-submit-reason"
              onClick={() => void draft.submitDraft()}
            >
              {draft.submit.busy ? "Creating…" : "Create draft task"}
            </button>
            <p id="draft-submit-reason" role="status" className="m-0 text-ink-muted">
              {reason || "Creates one Boof task in draft. It is not queued and nothing runs."}
            </p>
            {draft.submit.error && (
              <button
                type="button"
                className={`${btn} justify-self-start`}
                onClick={() => void draft.submitDraft()}
              >
                Retry
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}
