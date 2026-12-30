import { useMemo, useState, type ReactNode } from "react";
import type { PainterDraftIntent } from "../api-types.js";
import { newIntentId, newSectionId, sectionFiles } from "./draft-overlay.js";
import { Heading } from "./PainterDetails.js";
import { usePainter, type EditorForm } from "./panel-context.js";
import type { ConnectionResult, FileItem } from "./types.js";
import { usePainterQuery } from "./usePainterQuery.js";

const btn =
  "focus-ring rounded-lg border border-line bg-surface px-3 py-1.5 text-[length:var(--text-body)] disabled:opacity-50";
const field = "rounded-lg border border-line bg-page p-2 font-normal";

function Frame({
  title,
  badge,
  children,
  onBack,
}: {
  title: string;
  badge: string;
  children: ReactNode;
  onBack(): void;
}) {
  return (
    <section aria-label={title} className="grid gap-3">
      <button type="button" className={`${btn} justify-self-start`} onClick={onBack}>
        ‹ Tools
      </button>
      <Heading>{title}</Heading>
      <p className="m-0 text-ink-muted">{badge}</p>
      {children}
    </section>
  );
}

function Footer({
  label,
  disabled,
  reason,
  onAdd,
  onCancel,
}: {
  label: string;
  disabled: boolean;
  reason: string;
  onAdd(): void;
  onCancel(): void;
}) {
  const { caps, draft } = usePainter();
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap gap-2">
        <button
          type="submit"
          className={btn}
          disabled={disabled || !caps.edit}
          onClick={(event) => {
            event.preventDefault();
            onAdd();
          }}
        >
          {label}
        </button>
        <button type="button" className={btn} onClick={onCancel}>
          Cancel
        </button>
      </div>
      {!caps.edit && (
        <p role="status" className="m-0 text-ink-muted">
          Editing the draft needs the painter:edit permission.
        </p>
      )}
      {caps.edit && disabled && reason && <p className="m-0 text-ink-muted">{reason}</p>}
      {draft.save.state !== "idle" && draft.save.error && (
        <p role="alert" className="m-0 text-failed">
          {draft.save.error}
        </p>
      )}
    </div>
  );
}

function useEditor() {
  const ctx = usePainter();
  const touch = () => ctx.editor.setDirty(true);
  const finish = () => ctx.editor.close();
  const sections = ctx.sections;
  const sectionLabel = (id: string) => {
    const parts: string[] = [];
    let current = sections.find((s) => s.id === id);
    for (let guard = 0; current && guard < 8; guard++) {
      parts.unshift(current.label);
      current = current.parentId ? sections.find((s) => s.id === current!.parentId) : undefined;
    }
    return parts.join(" / ") || id;
  };
  const appFiles = useMemo(
    () => ctx.files.items.filter((file) => file.kind === "file" && file.sectionId),
    [ctx.files.items],
  );
  return { ...ctx, touch, finish, sectionLabel, appFiles };
}

function SectionSelect({
  label,
  value,
  onChange,
  exclude,
  none,
}: {
  label: string;
  value: string;
  onChange(value: string): void;
  exclude?: string[];
  none?: string;
}) {
  const ed = useEditor();
  return (
    <label className="grid gap-1 font-medium">
      {label}
      <select
        aria-label={label}
        value={value}
        className={field}
        onChange={(event) => {
          ed.touch();
          onChange(event.target.value);
        }}
      >
        <option value="">{none ?? "Choose…"}</option>
        {ed.sections
          .filter((section) => !exclude?.includes(section.id))
          .map((section) => (
            <option key={section.id} value={section.id}>
              {ed.sectionLabel(section.id)}
            </option>
          ))}
      </select>
    </label>
  );
}

function Text({
  label,
  value,
  onChange,
  multiline,
  placeholder,
}: {
  label: string;
  value: string;
  onChange(value: string): void;
  multiline?: boolean;
  placeholder?: string;
}) {
  const ed = useEditor();
  const props = {
    "aria-label": label,
    value,
    placeholder,
    className: field,
    onChange: (event: { target: { value: string } }) => {
      ed.touch();
      onChange(event.target.value);
    },
  };
  return (
    <label className="grid gap-1 font-medium">
      {label}
      {multiline ? <textarea rows={3} {...props} /> : <input {...props} />}
    </label>
  );
}

/** A module (an endpoint of any depth) or a file, for Connect. */
function EndpointSelect({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange(value: string): void;
}) {
  const ed = useEditor();
  return (
    <label className="grid gap-1 font-medium">
      {label}
      <select
        aria-label={label}
        value={value}
        className={field}
        onChange={(event) => {
          ed.touch();
          onChange(event.target.value);
        }}
      >
        <option value="">Choose…</option>
        <optgroup label="Modules">
          {ed.sections.map((section) => (
            <option key={section.id} value={section.id}>
              Module · {ed.sectionLabel(section.id)}
            </option>
          ))}
        </optgroup>
        <optgroup label="Files">
          {ed.appFiles.map((file) => (
            <option key={file.id} value={file.id}>
              {file.path}
            </option>
          ))}
        </optgroup>
      </select>
    </label>
  );
}

function FileSelect({
  label,
  value,
  onChange,
  files,
  none,
}: {
  label: string;
  value: string;
  onChange(value: string): void;
  files: readonly FileItem[];
  none?: string;
}) {
  const ed = useEditor();
  return (
    <label className="grid gap-1 font-medium">
      {label}
      <select
        aria-label={label}
        value={value}
        className={field}
        onChange={(event) => {
          ed.touch();
          onChange(event.target.value);
        }}
      >
        <option value="">{none ?? "Choose…"}</option>
        {files.map((file) => (
          <option key={file.id} value={file.id}>
            {file.path}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Existing files the owner makes writable alongside the structural change (tests, extra callers). */
function WriteTargets({ value, onChange }: { value: string[]; onChange(next: string[]): void }) {
  const ed = useEditor();
  const [pick, setPick] = useState("");
  return (
    <fieldset className="m-0 grid gap-2 rounded-lg border border-line p-2">
      <legend className="px-1 font-medium">Also writable (tests, callers)</legend>
      <div className="flex flex-wrap gap-2">
        <label className="sr-only" htmlFor="painter-write-pick">
          Writable file
        </label>
        <select
          id="painter-write-pick"
          aria-label="Writable file"
          value={pick}
          className={`${field} min-w-0 flex-1`}
          onChange={(event) => setPick(event.target.value)}
        >
          <option value="">Choose a file…</option>
          {ed.appFiles
            .filter((file) => !value.includes(file.id))
            .map((file) => (
              <option key={file.id} value={file.id}>
                {file.path}
              </option>
            ))}
        </select>
        <button
          type="button"
          className={btn}
          disabled={!pick}
          onClick={() => {
            ed.touch();
            onChange([...value, pick]);
            setPick("");
          }}
        >
          Add writable file
        </button>
      </div>
      <ul aria-label="Writable files" className="m-0 flex list-none flex-wrap gap-2 p-0">
        {value.map((id) => (
          <li key={id}>
            <button
              type="button"
              aria-label={`Remove writable ${ed.pathOf(id)}`}
              className="focus-ring rounded-full border border-line px-3 py-1 font-mono text-[12px]"
              onClick={() => onChange(value.filter((item) => item !== id))}
            >
              {ed.pathOf(id) || id} ✕
            </button>
          </li>
        ))}
      </ul>
    </fieldset>
  );
}

const slugFolder = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

function AddModuleForm({ init }: { init: Extract<EditorForm, { kind: "addModule" }> }) {
  const ed = useEditor();
  const [name, setName] = useState("");
  const [purpose, setPurpose] = useState("");
  const [parent, setParent] = useState(init.parentId ?? "");
  const [folder, setFolder] = useState("");
  const [responsibility, setResponsibility] = useState("");
  const [folderTouched, setFolderTouched] = useState(false);
  const effectiveFolder = folderTouched ? folder : name ? `src/${slugFolder(name)}` : "";
  const invalid = !name.trim() || !effectiveFolder.trim() || effectiveFolder.startsWith("/");
  return (
    <Frame
      title="Add module"
      badge="Code change · adds a ghost card to the map and a request to create the code. Nothing is written yet."
      onBack={ed.finish}
    >
      <Text label="Module name" value={name} onChange={setName} />
      <Text label="Purpose" value={purpose} onChange={setPurpose} />
      <SectionSelect label="Parent module" value={parent} onChange={setParent} none="Top level" />
      <Text
        label="Proposed folder"
        value={effectiveFolder}
        onChange={(value) => {
          setFolderTouched(true);
          setFolder(value);
        }}
      />
      <Text
        label="Initial responsibility"
        value={responsibility}
        multiline
        onChange={setResponsibility}
      />
      <Footer
        label="Add to draft changes"
        disabled={invalid}
        reason="Name and a repository-relative folder are required."
        onCancel={ed.finish}
        onAdd={() => {
          ed.draft.addIntent({
            id: newIntentId(),
            kind: "addModule",
            sectionId: newSectionId(name),
            name: name.trim(),
            purpose: purpose.trim(),
            parentId: parent || null,
            folder: effectiveFolder.trim(),
            responsibility: responsibility.trim(),
          });
          ed.finish();
        }}
      />
    </Frame>
  );
}

function RenameCodeForm({ init }: { init: Extract<EditorForm, { kind: "renameCode" }> }) {
  const ed = useEditor();
  const [sectionId, setSectionId] = useState(init.sectionId ?? "");
  const [newName, setNewName] = useState("");
  const [newPath, setNewPath] = useState("");
  const [publicNames, setPublicNames] = useState(false);
  return (
    <Frame
      title="Rename code"
      badge="Code change · renames the module's code and directory. To change only the name on the map, use Rename display label (Map only)."
      onBack={ed.finish}
    >
      <SectionSelect label="Module" value={sectionId} onChange={setSectionId} />
      <Text label="New name" value={newName} onChange={setNewName} />
      <Text label="New directory path (optional)" value={newPath} onChange={setNewPath} />
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={publicNames}
          onChange={(event) => {
            ed.touch();
            setPublicNames(event.target.checked);
          }}
        />
        Public names must change too
      </label>
      <Footer
        label="Add to draft changes"
        disabled={!sectionId || !newName.trim()}
        reason="Choose a module and enter its new name."
        onCancel={ed.finish}
        onAdd={() => {
          ed.draft.addIntent({
            id: newIntentId(),
            kind: "renameCode",
            sectionId,
            newName: newName.trim(),
            ...(newPath.trim() ? { newPath: newPath.trim() } : {}),
            publicNames,
          });
          ed.finish();
        }}
      />
    </Frame>
  );
}

function SplitForm({ init }: { init: Extract<EditorForm, { kind: "split" }> }) {
  const ed = useEditor();
  const [sectionId, setSectionId] = useState(init.sectionId ?? "");
  const [picked, setPicked] = useState<string[]>([]);
  const [newName, setNewName] = useState("");
  const [folder, setFolder] = useState("");
  const [iface, setIface] = useState("");
  const candidates = sectionId ? sectionFiles(sectionId, ed.files.items) : [];
  return (
    <Frame
      title="Split module"
      badge="Code change · extracts files into a new module. The observed counts stay as they are until the work is done."
      onBack={ed.finish}
    >
      <SectionSelect
        label="Module to split"
        value={sectionId}
        onChange={(value) => {
          setSectionId(value);
          setPicked([]);
        }}
      />
      <fieldset className="m-0 grid gap-1 rounded-lg border border-line p-2">
        <legend className="px-1 font-medium">Files to extract</legend>
        {candidates.length === 0 && <p className="m-0 text-ink-muted">Choose a module first.</p>}
        {candidates.map((file) => (
          <label key={file.id} className="flex items-center gap-2 font-mono text-[12.5px]">
            <input
              type="checkbox"
              checked={picked.includes(file.id)}
              onChange={(event) => {
                ed.touch();
                setPicked(
                  event.target.checked
                    ? [...picked, file.id]
                    : picked.filter((id) => id !== file.id),
                );
              }}
            />
            {file.path}
          </label>
        ))}
      </fieldset>
      <p data-testid="split-preview" className="m-0">
        Result: {Math.max(0, candidates.length - picked.length)} + {picked.length} files
      </p>
      <Text label="New module name" value={newName} onChange={setNewName} />
      <Text label="Destination folder" value={folder} onChange={setFolder} />
      <Text label="Desired public interface" value={iface} multiline onChange={setIface} />
      <Footer
        label="Add to draft changes"
        disabled={
          !sectionId ||
          !picked.length ||
          picked.length >= candidates.length ||
          !newName.trim() ||
          !folder.trim()
        }
        reason="Pick some (not all) files, a name and a destination folder."
        onCancel={ed.finish}
        onAdd={() => {
          ed.draft.addIntent({
            id: newIntentId(),
            kind: "split",
            sectionId,
            fileIds: picked,
            newSectionId: newSectionId(newName),
            newName: newName.trim(),
            destinationFolder: folder.trim(),
            publicInterface: iface.trim(),
          });
          ed.finish();
        }}
      />
    </Frame>
  );
}

function MergeForm({ init }: { init: Extract<EditorForm, { kind: "merge" }> }) {
  const ed = useEditor();
  const [a, setA] = useState(init.sectionId ?? "");
  const [b, setB] = useState("");
  const [survivor, setSurvivor] = useState("");
  const [name, setName] = useState("");
  const [folder, setFolder] = useState("");
  const [goal, setGoal] = useState("");
  const union = useMemo(
    () =>
      new Set(
        [a, b].filter(Boolean).flatMap((id) => sectionFiles(id, ed.files.items).map((f) => f.id)),
      ).size,
    [a, b, ed.files.items],
  );
  const chosen = [a, b].filter(Boolean);
  return (
    <Frame
      title="Merge modules"
      badge="Code change · combines two modules into one. Nothing is moved until the task runs."
      onBack={ed.finish}
    >
      <SectionSelect label="First module" value={a} onChange={setA} exclude={b ? [b] : []} />
      <SectionSelect label="Second module" value={b} onChange={setB} exclude={a ? [a] : []} />
      <fieldset className="m-0 grid gap-1 rounded-lg border border-line p-2">
        <legend className="px-1 font-medium">Surviving module</legend>
        {chosen.map((id) => (
          <label key={id} className="flex items-center gap-2">
            <input
              type="radio"
              name="survivor"
              checked={survivor === id}
              onChange={() => {
                ed.touch();
                setSurvivor(id);
              }}
            />
            {ed.sectionLabel(id)}
          </label>
        ))}
      </fieldset>
      <p data-testid="merge-preview" className="m-0">
        Union: {union} files{chosen.length === 2 ? " (no duplicates)" : ""}
      </p>
      <Text label="Name after merge" value={name} onChange={setName} />
      <Text label="Folder after merge" value={folder} onChange={setFolder} />
      <Text label="Interface consolidation goal" value={goal} multiline onChange={setGoal} />
      <Footer
        label="Add to draft changes"
        disabled={!a || !b || !survivor}
        reason="Choose two modules and the one that survives."
        onCancel={ed.finish}
        onAdd={() => {
          ed.draft.addIntent({
            id: newIntentId(),
            kind: "merge",
            sectionIds: [a, b],
            survivorId: survivor,
            name: name.trim() || ed.labelOf(survivor),
            folder: folder.trim(),
            goal: goal.trim(),
          });
          ed.finish();
        }}
      />
    </Frame>
  );
}

function MoveModuleForm({ init }: { init: Extract<EditorForm, { kind: "moveModule" }> }) {
  const ed = useEditor();
  const [sectionId, setSectionId] = useState(init.sectionId ?? "");
  const [dest, setDest] = useState(init.destinationId ?? "");
  const [folder, setFolder] = useState("");
  const [purpose, setPurpose] = useState("");
  const [retained, setRetained] = useState<string[]>([]);
  const [paths, setPaths] = useState<Record<string, string>>({});
  const candidates = sectionFiles(sectionId, ed.files.items);
  const excluded = ed.sections
    .filter((section) => {
      const seen = new Set<string>();
      let id: string | undefined = section.id;
      while (id && !seen.has(id)) {
        if (id === sectionId) return true;
        seen.add(id);
        id = ed.sections.find((parent) => parent.id === id)?.parentId;
      }
      return false;
    })
    .map((section) => section.id);
  const common = candidates[0]?.path.split("/").slice(0, -1) ?? [];
  while (common.length && candidates.some((file) => !file.path.startsWith(common.join("/") + "/")))
    common.pop();
  const targets = Object.fromEntries(
    candidates
      .filter((file) => !retained.includes(file.id))
      .map((file) => [
        file.id,
        paths[file.id] ??
          (folder.trim()
            ? `${folder.replace(/\/$/, "")}/${file.path.slice(common.length ? common.join("/").length + 1 : 0)}`
            : ""),
      ]),
  );
  const currentParent = ed.sections.find((section) => section.id === sectionId)?.parentId;
  return (
    <Frame
      title="Move module"
      badge="Code change · review every path. Nested module IDs and ownership stay intact; source files remain unchanged until the task result is reviewed."
      onBack={ed.finish}
    >
      <SectionSelect
        label="Module to move"
        value={sectionId}
        onChange={(value) => {
          setSectionId(value);
          setPaths({});
          setRetained([]);
          setDest("");
        }}
      />
      <p className="m-0">
        Current parent: {currentParent ? ed.labelOf(currentParent) : "Project root"}
      </p>
      <SectionSelect
        label="Destination parent"
        value={dest}
        onChange={setDest}
        exclude={excluded}
        none="Project root"
      />
      <Text label="Destination folder" value={folder} onChange={setFolder} />
      <Text label="Purpose of move" value={purpose} onChange={setPurpose} multiline />
      <fieldset className="m-0 grid gap-2 rounded border border-line p-2">
        <legend>Review paths ({candidates.length} files)</legend>
        {ed.files.loading && <p role="status">Loading file inventory…</p>}
        {ed.files.error && (
          <p role="alert">
            {ed.files.error}. Reopen after refreshing the map to review the complete inventory.
          </p>
        )}
        {candidates.map((file) => (
          <div key={file.id} className="grid gap-1 border-b border-line pb-2">
            <p className="m-0 break-all font-mono text-[12px]">{file.path}</p>
            <label className="flex gap-2">
              <input
                type="checkbox"
                checked={retained.includes(file.id)}
                onChange={(event) => {
                  ed.touch();
                  setRetained(
                    event.target.checked
                      ? [...retained, file.id]
                      : retained.filter((id) => id !== file.id),
                  );
                }}
              />
              Retain {file.path} in place
            </label>
            {!retained.includes(file.id) && (
              <Text
                label={`Target path for ${file.path}`}
                value={targets[file.id] ?? ""}
                onChange={(value) => setPaths({ ...paths, [file.id]: value })}
              />
            )}
          </div>
        ))}
      </fieldset>
      <p className="m-0 text-ink-muted">
        Review shows moved paths, retained files as context, the destination folder and affected
        importers before creating a task.
      </p>
      <Footer
        label="Add to draft changes"
        disabled={
          !sectionId ||
          ed.files.loading ||
          Boolean(ed.files.error) ||
          excluded.includes(dest) ||
          !folder.trim() ||
          !purpose.trim() ||
          candidates.length > 500 ||
          Object.values(targets).some((path) => !path.trim())
        }
        reason="Choose a valid parent, folder and purpose, and review each moved or retained file (maximum 500)."
        onCancel={ed.finish}
        onAdd={() => {
          ed.draft.addIntent({
            id: newIntentId(),
            kind: "moveModule",
            sectionId,
            destinationParentId: dest || null,
            destinationFolder: folder.trim(),
            targetPaths: targets,
            retainedFileIds: retained,
            purpose: purpose.trim(),
          });
          ed.finish();
        }}
      />
    </Frame>
  );
}

function MoveFileForm({ init }: { init: Extract<EditorForm, { kind: "moveFile" }> }) {
  const ed = useEditor();
  const [fileId, setFileId] = useState(init.fileId ?? "");
  const [dest, setDest] = useState(init.destinationId ?? "");
  const [target, setTarget] = useState("");
  const current = ed.pathOf(fileId);
  const effective = target || (fileId ? current : "");
  return (
    <Frame
      title="Move file"
      badge="Code change · moves the file and updates its importers. The observed tree stays in place until the result is reviewed."
      onBack={ed.finish}
    >
      <FileSelect
        label="File"
        value={fileId}
        files={ed.appFiles}
        onChange={(value) => {
          setFileId(value);
          setTarget("");
        }}
      />
      <SectionSelect label="Destination module" value={dest} onChange={setDest} />
      <Text label="New path" value={effective} onChange={setTarget} />
      <Footer
        label="Add to draft changes"
        disabled={!fileId || !dest || !effective.trim() || effective === current}
        reason="Choose a file, a destination module and a different path."
        onCancel={ed.finish}
        onAdd={() => {
          ed.draft.addIntent({
            id: newIntentId(),
            kind: "moveFile",
            fileIds: [fileId],
            destinationSectionId: dest,
            targetPaths: { [fileId]: effective.trim() },
          });
          ed.finish();
        }}
      />
    </Frame>
  );
}

function ConnectForm({ init }: { init: Extract<EditorForm, { kind: "connect" }> }) {
  const ed = useEditor();
  const [from, setFrom] = useState(init.fromId ?? "");
  const [to, setTo] = useState(init.toId ?? "");
  const [sourceFile, setSourceFile] = useState(init.sourceFileId ?? "");
  const [targetFile, setTargetFile] = useState("");
  const [purpose, setPurpose] = useState("");
  const [writes, setWrites] = useState<string[]>([]);
  const fromIsFile = from.startsWith("n_");
  const toIsFile = to.startsWith("n_");
  const sourceCandidates = from && !fromIsFile ? sectionFiles(from, ed.files.items) : [];
  const targetCandidates = to && !toIsFile ? sectionFiles(to, ed.files.items) : [];
  const source = fromIsFile ? from : sourceFile;
  const target = toIsFile ? to : targetFile;
  return (
    <Frame
      title="Connect"
      badge="Code change · proposes that the source imports the destination. A Proposed row appears in Details; no import exists yet."
      onBack={ed.finish}
    >
      <EndpointSelect
        label="Source"
        value={from}
        onChange={(value) => {
          setFrom(value);
          setSourceFile("");
        }}
      />
      {sourceCandidates.length > 0 && (
        <FileSelect
          label="Source file"
          value={sourceFile}
          files={sourceCandidates}
          onChange={setSourceFile}
        />
      )}
      <EndpointSelect
        label="Destination"
        value={to}
        onChange={(value) => {
          setTo(value);
          setTargetFile("");
        }}
      />
      {targetCandidates.length > 0 && (
        <FileSelect
          label="Target file"
          value={targetFile}
          files={targetCandidates}
          none="Any file of the module"
          onChange={setTargetFile}
        />
      )}
      <p className="m-0 text-ink-muted">Dependency kind: import (source depends on destination)</p>
      <Text label="Purpose and instruction" value={purpose} multiline onChange={setPurpose} />
      <WriteTargets value={writes} onChange={setWrites} />
      <Footer
        label="Add to draft changes"
        disabled={!from || !to || from === to || !source}
        reason="Choose a source (with its file) and a different destination."
        onCancel={ed.finish}
        onAdd={() => {
          ed.draft.addIntent(
            {
              id: newIntentId(),
              kind: "addArrow",
              fromId: from,
              toId: to,
              sourceFileId: source,
              ...(target ? { targetFileId: target } : {}),
              dependencyKind: "import",
              purpose: purpose.trim(),
            },
            { prompt: purpose.trim(), writeFileIds: writes },
          );
          ed.finish();
        }}
      />
    </Frame>
  );
}

function DeleteArrowForm({ init }: { init: Extract<EditorForm, { kind: "deleteArrow" }> }) {
  const ed = useEditor();
  const { pid, publication } = ed;
  const [picked, setPicked] = useState<string[]>([]);
  const [replacement, setReplacement] = useState("");
  const outside = init.fromId.startsWith("boundary_") || init.toId.startsWith("boundary_");
  const query = usePainterQuery<ConnectionResult>(
    pid,
    publication && !outside
      ? { action: "connection", at: publication.id, fromId: init.fromId, toId: init.toId }
      : null,
  );
  const items = query.data?.items ?? [];
  return (
    <Frame
      title="Delete arrow"
      badge="Code change · asks for the chosen imports to be removed. Choose the exact relations; nothing is deleted yet."
      onBack={ed.finish}
    >
      <p className="m-0">
        {ed.labelOf(init.fromId)} → {ed.labelOf(init.toId)}
      </p>
      {outside && (
        <p role="status" className="m-0 text-ink-muted">
          Open the module on the other side of this proxy to delete the arrow.
        </p>
      )}
      {query.loading && <p className="m-0 text-ink-muted">Loading relations…</p>}
      <fieldset className="m-0 grid gap-1 rounded-lg border border-line p-2">
        <legend className="px-1 font-medium">Relations to remove</legend>
        {items.map((item) => (
          <label key={item.id} className="flex items-start gap-2 text-[12.5px]">
            <input
              type="checkbox"
              checked={picked.includes(item.id)}
              onChange={(event) => {
                ed.touch();
                setPicked(
                  event.target.checked
                    ? [...picked, item.id]
                    : picked.filter((id) => id !== item.id),
                );
              }}
            />
            <span className="break-all">
              {item.kind}: {item.operationKey}
            </span>
          </label>
        ))}
      </fieldset>
      <Text
        label="Expected replacement behavior"
        value={replacement}
        multiline
        onChange={setReplacement}
      />
      <Footer
        label="Add to draft changes"
        disabled={!picked.length || outside}
        reason="Choose at least one relation."
        onCancel={ed.finish}
        onAdd={() => {
          ed.draft.addIntent({
            id: newIntentId(),
            kind: "deleteArrow",
            fromId: init.fromId,
            toId: init.toId,
            relationIds: picked,
            replacement: replacement.trim(),
          });
          ed.finish();
        }}
      />
    </Frame>
  );
}

function DeleteCodeForm({ init }: { init: Extract<EditorForm, { kind: "deleteCode" }> }) {
  const ed = useEditor();
  const [sectionId, setSectionId] = useState(init.sectionId ?? "");
  const [fileId, setFileId] = useState(init.fileId ?? "");
  const [replacement, setReplacement] = useState("");
  const removing = (
    fileId
      ? [ed.pathOf(fileId)]
      : sectionId
        ? sectionFiles(sectionId, ed.files.items).map((f) => f.path)
        : []
  ).filter(Boolean);
  return (
    <Frame
      title="Delete code"
      badge="Code change · marks code for removal and shows a struck card. Nothing is deleted until the task runs and you review it."
      onBack={ed.finish}
    >
      <SectionSelect
        label="Module to delete"
        value={sectionId}
        onChange={(value) => {
          setSectionId(value);
          if (value) setFileId("");
        }}
        none="None (delete one file)"
      />
      <FileSelect
        label="File to delete"
        value={fileId}
        files={ed.appFiles}
        none="None (delete a module)"
        onChange={(value) => {
          setFileId(value);
          if (value) setSectionId("");
        }}
      />
      {removing.length > 0 && (
        <details open>
          <summary>Removal list ({removing.length})</summary>
          <ul className="m-0 pl-5 font-mono text-[12px]">
            {removing.map((path) => (
              <li key={path}>{path}</li>
            ))}
          </ul>
        </details>
      )}
      <Text
        label="Replacement behavior for consumers"
        value={replacement}
        multiline
        onChange={setReplacement}
      />
      <Footer
        label="Add to draft changes"
        disabled={!sectionId && !fileId}
        reason="Choose a module or a file."
        onCancel={ed.finish}
        onAdd={() => {
          const intent: PainterDraftIntent = fileId
            ? {
                id: newIntentId(),
                kind: "deleteCode",
                fileIds: [fileId],
                replacement: replacement.trim(),
              }
            : { id: newIntentId(), kind: "deleteCode", sectionId, replacement: replacement.trim() };
          ed.draft.addIntent(intent);
          ed.finish();
        }}
      />
    </Frame>
  );
}

export function EditForm({ form }: { form: EditorForm }) {
  switch (form.kind) {
    case "addModule":
      return <AddModuleForm init={form} />;
    case "renameCode":
      return <RenameCodeForm init={form} />;
    case "split":
      return <SplitForm init={form} />;
    case "merge":
      return <MergeForm init={form} />;
    case "moveModule":
      return <MoveModuleForm init={form} />;
    case "moveFile":
      return <MoveFileForm init={form} />;
    case "connect":
      return <ConnectForm init={form} />;
    case "deleteArrow":
      return <DeleteArrowForm init={form} />;
    case "deleteCode":
      return <DeleteCodeForm init={form} />;
    default:
      return null;
  }
}

/** Tools: every code-changing action as a list entry, with the map-only note. */
export function EditActions() {
  const { editor, caps, nav } = usePainter();
  const entries: Array<{ label: string; form: EditorForm; hint: string }> = [
    { label: "Add module", form: { kind: "addModule" }, hint: "Propose a new module and folder" },
    { label: "Connect", form: { kind: "connect" }, hint: "Propose that one part imports another" },
    { label: "Rename code", form: { kind: "renameCode" }, hint: "Rename a module's code" },
    { label: "Split", form: { kind: "split" }, hint: "Extract files into a new module" },
    { label: "Merge", form: { kind: "merge" }, hint: "Combine two modules" },
    {
      label: "Move module",
      form: { kind: "moveModule" },
      hint: "Review a module’s parent and code paths",
    },
    { label: "Move file", form: { kind: "moveFile" }, hint: "Move a file to another module" },
    { label: "Delete code", form: { kind: "deleteCode" }, hint: "Remove a module or file" },
  ];
  return (
    <section aria-label="Change code" className="grid gap-2 rounded-lg border border-line p-2">
      <h3 className="m-0 font-medium">Change code</h3>
      <p className="m-0 text-ink-muted">
        Each action joins your draft changes. Nothing changes until you review and create a task.
      </p>
      <ul className="m-0 grid list-none gap-1 p-0">
        {entries.map((entry) => (
          <li key={entry.label}>
            <button
              type="button"
              className={`${btn} w-full text-left`}
              disabled={!caps.edit}
              onClick={() => editor.open(entry.form)}
            >
              {entry.label} <span className="text-ink-muted">· {entry.hint}</span>
            </button>
          </li>
        ))}
      </ul>
      <p className="m-0 text-ink-muted">
        Map only: use Rename display label in a module's Details. It never touches code.
        {!caps.edit ? " Needs the painter:edit permission." : ""}
      </p>
      <button
        type="button"
        className={`${btn} justify-self-start`}
        onClick={() => nav.openPanel("details")}
      >
        Details
      </button>
    </section>
  );
}
