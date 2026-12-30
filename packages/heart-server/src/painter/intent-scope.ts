import { createHash } from "node:crypto";
import {
  moduleAncestors,
  moduleFilePath,
  moduleFiles,
  moduleNodeFiles,
  type EvidenceGraphV2,
  type ModuleOwnership,
} from "@boof/painter";
import { safeModuleFolder } from "./sections.js";
import type { DraftBatch } from "./draft-store.js";

export interface ScopeFile {
  path: string;
  fileId?: string;
  /** A path that does not exist yet (a new module folder). */
  proposed?: true;
  /** Destination of a move/rename; the entry itself is the existing source path. */
  movedTo?: string;
  reasons: string[];
  intentIds: string[];
}
export interface IntentIssue {
  level: "error" | "warning";
  code: string;
  intentId?: string;
  message: string;
}
export interface ProposedEndpoint {
  intentId: string;
  kind: "import";
  fromId: string;
  toId: string;
  fromSectionId: string | null;
  toSectionId: string | null;
  fromFileId: string | null;
  toFileId: string | null;
  purpose: string;
}
/** A reviewed parent/binding change, kept so a later verified owner update can reconcile it. */
export interface ModuleMove {
  intentId: string;
  sectionId: string;
  fromParentId: string | null;
  destinationParentId: string | null;
  destinationFolder: string;
}
export interface ResolvedScope {
  /** Existing paths the runner is expected to change, plus proposed new paths. */
  willChange: ScopeFile[];
  /** Callers, interfaces and evidence the runner reads but does not own. */
  contextOnly: ScopeFile[];
  verify: { commands: string[]; tests: ScopeFile[] };
  /** Owner sections of every write/endpoint file, explicit targets, and all their ancestors. */
  targetSectionIds: string[];
  /** Sections that own a written/endpoint file or were named by an intent (no ancestors). */
  ownerSectionIds: string[];
  /** Only the sections an intent or prompt named directly: a task on them is inherited by children. */
  explicitSectionIds: string[];
  relationIds: string[];
  proposedEndpoints: ProposedEndpoint[];
  /** Present only when the batch contains moveModule intents. */
  moduleMoves?: ModuleMove[];
  summary: string[];
  issues: IntentIssue[];
  digest: string;
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const base = (path: string) => path.split("/").at(-1) ?? path;

/**
 * Resolves a batch of change intents against the authorized graph and owner hierarchy. Pure and
 * deterministic: the same inputs give the same scope and digest. Never reads files, never calls a
 * model. A file whose import specifiers must change is "Will change"; everything else the runner
 * only needs to read is "Context only".
 */
export function resolveIntentScope(
  graph: EvidenceGraphV2,
  ownership: ModuleOwnership,
  batch: DraftBatch,
  ctx: { bindings: readonly string[] },
): ResolvedScope {
  const issues: IntentIssue[] = [];
  const issue = (level: IntentIssue["level"], code: string, message: string, intentId?: string) =>
    issues.push({ level, code, message, ...(intentId ? { intentId } : {}) });
  const nodes = new Map<string, EvidenceGraphV2["nodes"][number]>(
    graph.nodes.map((n) => [n.id as string, n]),
  );
  const isFile = (id: string) => nodes.get(id)?.kind === "file";
  const pathOf = (id: string) => moduleFilePath(graph, id);
  const allPaths = new Set(graph.nodes.filter((n) => n.kind === "file").map((n) => pathOf(n.id)));
  const nodeFile = moduleNodeFiles(graph);
  const fileRels: Array<{ id: string; from: string; to: string }> = [];
  for (const r of graph.relations) {
    const from = nodeFile.get(r.from),
      to = nodeFile.get(r.to);
    if (from && to && from !== to) fileRels.push({ id: r.id as string, from, to });
  }
  const existing = new Map(ownership.sections.map((s) => [s.id, s]));
  const proposed = new Map<string, { label: string; parentId: string | null }>();
  for (const intent of batch.intents) {
    if (
      intent.kind === "addModule" &&
      !existing.has(intent.sectionId) &&
      !proposed.has(intent.sectionId)
    )
      proposed.set(intent.sectionId, { label: intent.name, parentId: intent.parentId });
    if (
      intent.kind === "split" &&
      !existing.has(intent.newSectionId) &&
      !proposed.has(intent.newSectionId)
    )
      proposed.set(intent.newSectionId, { label: intent.newName, parentId: intent.sectionId });
  }
  const knownSection = (id: string) => existing.has(id) || proposed.has(id);
  const sectionLabel = (id: string) => existing.get(id)?.label ?? proposed.get(id)?.label ?? id;
  const endpointLabel = (id: string) =>
    id.startsWith("sec_")
      ? sectionLabel(id)
      : isFile(id)
        ? base(pathOf(id))
        : (nodes.get(id)?.label ?? id);
  const sectionChain = (id: string): string[] => {
    if (existing.has(id)) return moduleAncestors(ownership, id).map((s) => s.id);
    const seen = new Set<string>();
    const chain: string[] = [];
    for (let at: string | null | undefined = id; at && !seen.has(at);) {
      seen.add(at);
      chain.unshift(at);
      at = existing.has(at)
        ? (existing.get(at)?.parentId ?? null)
        : (proposed.get(at)?.parentId ?? null);
    }
    return chain;
  };
  const sectionFiles = (id: string): string[] =>
    existing.has(id) ? moduleFiles(graph, ownership, id) : [];
  const importersOf = (set: ReadonlySet<string>): string[] => [
    ...new Set(fileRels.filter((r) => set.has(r.to) && !set.has(r.from)).map((r) => r.from)),
  ];
  const importedBy = (set: ReadonlySet<string>): string[] => [
    ...new Set(fileRels.filter((r) => set.has(r.from) && !set.has(r.to)).map((r) => r.to)),
  ];

  const write = new Map<string, ScopeFile>();
  const context = new Map<string, ScopeFile>();
  const owners = new Set<string>();
  const relationIds = new Set<string>();
  const proposedEndpoints: ProposedEndpoint[] = [];
  const summary: string[] = [];
  const structural = new Map<string, string[]>();
  const gone = new Map<string, string>();
  const refs: Array<{ section: string; intentId: string }> = [];
  const movedAway = new Set<string>();
  const moduleMoves: ModuleMove[] = [];
  const effectiveParent = new Map<string, string | null>();
  for (const intent of batch.intents)
    if (intent.kind === "moveModule" && !effectiveParent.has(intent.sectionId))
      effectiveParent.set(intent.sectionId, intent.destinationParentId);
  const isGroup = (id: string) =>
    id.startsWith("sec_auto_") || (ownership.groups ?? []).some((g) => g.id === id);
  /** Ancestors of a section after every moveModule in the batch is applied. */
  const movedChain = (id: string): string[] => {
    const seen = new Set<string>();
    const chain: string[] = [];
    for (let at: string | null | undefined = id; at && !seen.has(at);) {
      seen.add(at);
      chain.push(at);
      at = effectiveParent.has(at)
        ? effectiveParent.get(at)
        : existing.has(at)
          ? (existing.get(at)?.parentId ?? null)
          : (proposed.get(at)?.parentId ?? null);
    }
    return chain;
  };

  const add = (
    into: Map<string, ScopeFile>,
    fileId: string,
    reason: string,
    intentId?: string,
    extra: Partial<Pick<ScopeFile, "movedTo">> = {},
  ) => {
    const current = into.get(fileId) ?? {
      path: pathOf(fileId),
      fileId,
      reasons: [],
      intentIds: [],
    };
    if (!current.reasons.includes(reason)) current.reasons.push(reason);
    if (intentId && !current.intentIds.includes(intentId)) current.intentIds.push(intentId);
    if (extra.movedTo) current.movedTo = extra.movedTo;
    into.set(fileId, current);
    if (into === write) {
      const owner = ownership.fileOwners[fileId];
      if (owner) owners.add(owner);
    }
  };
  const explicit = new Set<string>();
  const ref = (section: string, intentId: string) => {
    refs.push({ section, intentId });
    explicit.add(section);
  };
  const claim = (fileId: string, intentId: string) => {
    structural.set(fileId, [...(structural.get(fileId) ?? []), intentId]);
  };
  const needFiles = (ids: readonly string[], intentId: string): string[] => {
    const ok: string[] = [];
    for (const id of ids)
      if (isFile(id)) ok.push(id);
      else issue("error", "unknown_target", `${id} is not a file in this map`, intentId);
    return ok;
  };
  const needSection = (id: string, intentId: string, allowProposed = true): boolean => {
    if (existing.has(id) || (allowProposed && proposed.has(id))) return true;
    issue("error", "unknown_target", `${id} is not a module in this map`, intentId);
    return false;
  };
  const siblingLabelTaken = (
    name: string,
    parentId: string | null | undefined,
    exceptId?: string,
  ) =>
    ownership.sections.some(
      (s) =>
        s.id !== exceptId &&
        (s.parentId ?? null) === (parentId ?? null) &&
        s.label.trim().toLowerCase() === name.trim().toLowerCase(),
    );
  const checkPath = (value: string, intentId: string, what: string): boolean => {
    if (safeModuleFolder(value)) return true;
    issue("error", "invalid_path", `${what} "${value}" is not a safe repository path`, intentId);
    return false;
  };

  const seenIds = new Set<string>();
  const pendingTargets = new Map<string, string>(); // destination path -> intent
  for (const intent of batch.intents) {
    const id = intent.id;
    if (seenIds.has(id)) issue("error", "duplicate_intent", `Intent id ${id} is used twice`, id);
    seenIds.add(id);
    switch (intent.kind) {
      case "addModule": {
        summary.push(`Add module "${intent.name}" (${intent.sectionId}) in ${intent.folder}/`);
        if (
          existing.has(intent.sectionId) ||
          [...batch.intents].filter(
            (i) => i.kind === "addModule" && i.sectionId === intent.sectionId,
          ).length > 1
        )
          issue("error", "id_exists", `Module id ${intent.sectionId} is already used`, id);
        if (intent.parentId) {
          ref(intent.parentId, id);
          needSection(intent.parentId, id);
        }
        if (siblingLabelTaken(intent.name, intent.parentId))
          issue("error", "collision", `A sibling module is already named "${intent.name}"`, id);
        if (checkPath(intent.folder, id, "Folder")) {
          const folder = intent.folder.replace(/\/+$/, "");
          if (
            allPaths.has(folder) ||
            [...allPaths].some((p) => p.startsWith(`${folder}/`)) ||
            ctx.bindings.some((b) => b.replace(/\/+$/, "") === folder)
          )
            issue(
              "error",
              "folder_exists",
              `${folder} already contains code or is bound to a module`,
              id,
            );
          const key = `proposed:${folder}/`;
          write.set(key, {
            path: `${folder}/`,
            proposed: true,
            reasons: ["new module folder"],
            intentIds: [id],
          });
        }
        owners.add(intent.sectionId);
        explicit.add(intent.sectionId);
        break;
      }
      case "renameCode": {
        summary.push(
          `Rename code of ${sectionLabel(intent.sectionId)} to "${intent.newName}"${intent.newPath ? ` at ${intent.newPath}` : ""}${intent.publicNames ? " (public names change)" : ""}`,
        );
        ref(intent.sectionId, id);
        if (!needSection(intent.sectionId, id, false)) break;
        if (
          siblingLabelTaken(
            intent.newName,
            existing.get(intent.sectionId)?.parentId,
            intent.sectionId,
          )
        )
          issue("error", "collision", `A sibling module is already named "${intent.newName}"`, id);
        const files = new Set(sectionFiles(intent.sectionId));
        if (intent.newPath) {
          if (checkPath(intent.newPath, id, "Path")) {
            const folder = intent.newPath.replace(/\/+$/, "");
            if (
              [...allPaths].some(
                (p) =>
                  !files.has(
                    [...nodes.values()].find((n) => n.kind === "file" && pathOf(n.id) === p)
                      ?.id as string,
                  ) &&
                  (p === folder || p.startsWith(`${folder}/`)),
              )
            )
              issue("error", "path_collision", `${folder} already contains other code`, id);
          }
        }
        for (const f of files) add(write, f, "rename", id);
        for (const f of importersOf(files))
          add(
            intent.newPath ? write : context,
            f,
            intent.newPath ? "importer path update" : "importer",
            id,
          );
        owners.add(intent.sectionId);
        break;
      }
      case "split": {
        summary.push(
          `Split ${intent.fileIds.length} file(s) out of ${sectionLabel(intent.sectionId)} into new module "${intent.newName}" at ${intent.destinationFolder}/`,
        );
        ref(intent.sectionId, id);
        if (
          existing.has(intent.newSectionId) ||
          [...batch.intents].filter(
            (i) =>
              (i.kind === "addModule" && i.sectionId === intent.newSectionId) ||
              (i.kind === "split" && i.newSectionId === intent.newSectionId),
          ).length > 1
        )
          issue("error", "id_exists", `Module id ${intent.newSectionId} is already used`, id);
        if (!needSection(intent.sectionId, id, false)) break;
        const owned = new Set(sectionFiles(intent.sectionId));
        const moved = new Set(needFiles(intent.fileIds, id));
        for (const f of moved)
          if (!owned.has(f))
            issue(
              "error",
              "not_member",
              `${pathOf(f)} is not in ${sectionLabel(intent.sectionId)}`,
              id,
            );
        if (moved.size >= owned.size && owned.size > 0)
          issue("error", "split_empties_module", "A split must leave at least one file behind", id);
        if (siblingLabelTaken(intent.newName, existing.get(intent.sectionId)?.parentId))
          issue("error", "collision", `A sibling module is already named "${intent.newName}"`, id);
        const folderOk = checkPath(intent.destinationFolder, id, "Folder");
        for (const f of moved) {
          claim(f, id);
          const to = folderOk
            ? `${intent.destinationFolder.replace(/\/+$/, "")}/${base(pathOf(f))}`
            : undefined;
          if (to) {
            if (pendingTargets.has(to) || allPaths.has(to))
              issue("error", "path_collision", `${to} already exists`, id);
            pendingTargets.set(to, id);
            movedAway.add(f);
          }
          add(write, f, "split out", id, to ? { movedTo: to } : {});
        }
        for (const f of importersOf(moved)) add(write, f, "importer path update", id);
        for (const f of importedBy(moved)) add(context, f, "boundary dependency", id);
        owners.add(intent.sectionId).add(intent.newSectionId);
        explicit.add(intent.newSectionId);
        break;
      }
      case "merge": {
        const [a, b] = intent.sectionIds as [string, string];
        summary.push(
          `Merge ${sectionLabel(a)} and ${sectionLabel(b)} into ${sectionLabel(intent.survivorId)}`,
        );
        if (a === b) issue("error", "invalid_merge", "Choose two different modules", id);
        if (!intent.sectionIds.includes(intent.survivorId))
          issue("error", "invalid_merge", "The surviving module must be one of the two", id);
        if (!needSection(a, id, false) || !needSection(b, id, false)) break;
        if (sectionChain(a).includes(b) || sectionChain(b).includes(a))
          issue(
            "error",
            "hierarchy_cycle",
            "A module cannot merge with its own ancestor or descendant",
            id,
          );
        const away = a === intent.survivorId ? b : a;
        gone.set(away, id);
        const awayFiles = new Set(sectionFiles(away));
        const keepFiles = sectionFiles(intent.survivorId === a ? a : b);
        const folder = intent.folder.trim().replace(/\/+$/, "");
        const folderOk = folder ? checkPath(folder, id, "Folder") : false;
        for (const f of awayFiles) {
          claim(f, id);
          const to = folderOk ? `${folder}/${base(pathOf(f))}` : undefined;
          if (to) {
            if (pendingTargets.has(to) || (allPaths.has(to) && to !== pathOf(f)))
              issue("error", "path_collision", `${to} already exists`, id);
            pendingTargets.set(to, id);
            movedAway.add(f);
          }
          add(
            write,
            f,
            `merge into ${sectionLabel(intent.survivorId)}`,
            id,
            to ? { movedTo: to } : {},
          );
        }
        const both = new Set([...awayFiles, ...keepFiles]);
        for (const f of importersOf(both))
          add(folderOk ? write : context, f, folderOk ? "importer path update" : "caller", id);
        for (const f of keepFiles) add(context, f, "merge survivor", id);
        owners.add(a).add(b);
        explicit.add(a).add(b);
        break;
      }
      case "moveFile": {
        ref(intent.destinationSectionId, id);
        needSection(intent.destinationSectionId, id);
        const files = new Set(needFiles(intent.fileIds, id));
        for (const f of files) {
          claim(f, id);
          const to = intent.targetPaths[f];
          if (!to) {
            issue("error", "missing_target_path", `Choose a target path for ${pathOf(f)}`, id);
            add(write, f, "move", id);
            continue;
          }
          summary.push(`Move ${pathOf(f)} → ${to}`);
          if (!checkPath(to, id, "Target path")) {
            add(write, f, "move", id);
            continue;
          }
          if (to === pathOf(f)) issue("error", "path_collision", `${to} is the current path`, id);
          else if (pendingTargets.has(to) || allPaths.has(to))
            issue("error", "path_collision", `${to} already exists`, id);
          pendingTargets.set(to, id);
          movedAway.add(f);
          add(write, f, "move", id, { movedTo: to });
        }
        for (const f of importersOf(files)) add(write, f, "importer path update", id);
        owners.add(intent.destinationSectionId);
        break;
      }
      case "moveModule": {
        ref(intent.sectionId, id);
        const known = needSection(intent.sectionId, id, false);
        const parent = intent.destinationParentId;
        let parentOk = true;
        if (parent) {
          ref(parent, id);
          if (isGroup(parent)) {
            issue("error", "group_destination", "An automatic group cannot hold a module", id);
            parentOk = false;
          } else parentOk = needSection(parent, id);
        }
        summary.push(
          `Move module "${sectionLabel(intent.sectionId)}" (${intent.sectionId}) under ${parent ? `"${sectionLabel(parent)}"` : "the project root"}, to folder ${intent.destinationFolder.replace(/\/+$/, "")}/`,
        );
        if (
          batch.intents.filter((i) => i.kind === "moveModule" && i.sectionId === intent.sectionId)
            .length > 1
        )
          issue(
            "error",
            "conflict",
            `${sectionLabel(intent.sectionId)} is moved more than once`,
            id,
          );
        if (known && parent && parentOk && movedChain(parent).includes(intent.sectionId))
          issue(
            "error",
            "hierarchy_cycle",
            "A module cannot move into itself or one of its own descendants",
            id,
          );
        if (!known) break;
        const folderOk = checkPath(intent.destinationFolder, id, "Folder");
        const folder = intent.destinationFolder.replace(/\/+$/, "");
        const inventory = new Set(sectionFiles(intent.sectionId));
        const retained = new Set(needFiles(intent.retainedFileIds, id));
        const targets = Object.keys(intent.targetPaths);
        for (const f of [...retained, ...needFiles(targets, id)])
          if (!inventory.has(f))
            issue(
              "error",
              "not_member",
              `${pathOf(f)} is not in ${sectionLabel(intent.sectionId)}`,
              id,
            );
        for (const f of targets)
          if (retained.has(f))
            issue("error", "retained_conflict", `${pathOf(f)} is both moved and retained`, id);
        if (folderOk) {
          if (
            [...nodes.values()].some(
              (n) =>
                n.kind === "file" &&
                !inventory.has(n.id) &&
                (pathOf(n.id) === folder || pathOf(n.id).startsWith(`${folder}/`)),
            )
          )
            issue("error", "folder_exists", `${folder} already contains other code`, id);
          write.set(`proposed:${folder}/`, {
            path: `${folder}/`,
            proposed: true,
            reasons: ["module folder"],
            intentIds: [id],
          });
        }
        const moved = new Set<string>();
        for (const f of [...inventory].sort(cmp)) {
          claim(f, id);
          if (retained.has(f)) {
            summary.push(`Keep ${pathOf(f)} in place`);
            add(context, f, "stays in place", id);
            continue;
          }
          const to = intent.targetPaths[f];
          if (!to) {
            issue("error", "missing_target_path", `Choose a target path for ${pathOf(f)}`, id);
            add(write, f, "move module", id);
            continue;
          }
          moved.add(f);
          summary.push(`Move ${pathOf(f)} → ${to}`);
          if (!checkPath(to, id, "Target path")) {
            add(write, f, "move module", id);
            continue;
          }
          if (folderOk && !to.startsWith(`${folder}/`))
            issue("error", "outside_destination", `${to} is outside ${folder}/`, id);
          if (to === pathOf(f)) issue("error", "path_collision", `${to} is the current path`, id);
          else if (pendingTargets.has(to) || allPaths.has(to))
            issue("error", "path_collision", `${to} already exists`, id);
          pendingTargets.set(to, id);
          movedAway.add(f);
          add(write, f, "move module", id, { movedTo: to });
        }
        for (const f of importersOf(moved)) add(write, f, "importer path update", id);
        for (const f of importedBy(moved))
          if (!inventory.has(f)) add(context, f, "boundary dependency", id);
        owners.add(intent.sectionId);
        if (parent && parentOk) owners.add(parent);
        moduleMoves.push({
          intentId: id,
          sectionId: intent.sectionId,
          fromParentId: existing.get(intent.sectionId)?.parentId ?? null,
          destinationParentId: parent,
          destinationFolder: folder,
        });
        break;
      }
      case "addArrow": {
        summary.push(
          `Connect ${endpointLabel(intent.fromId)} → ${endpointLabel(intent.toId)} (import): ${endpointLabel(intent.sourceFileId)} imports ${endpointLabel(intent.targetFileId ?? intent.toId)}${intent.purpose.trim() ? ` — ${intent.purpose.trim()}` : ""}`,
        );
        const fromOk = intent.fromId.startsWith("sec_")
          ? needSection(intent.fromId, id)
          : isFile(intent.fromId) ||
            (issue("error", "unknown_target", `${intent.fromId} is not in this map`, id), false);
        const toOk = intent.toId.startsWith("sec_")
          ? needSection(intent.toId, id)
          : isFile(intent.toId) ||
            (issue("error", "unknown_target", `${intent.toId} is not in this map`, id), false);
        const source = needFiles([intent.sourceFileId], id)[0];
        const targetFile = intent.targetFileId ?? (isFile(intent.toId) ? intent.toId : undefined);
        const target = targetFile ? needFiles([targetFile], id)[0] : undefined;
        if (intent.fromId.startsWith("sec_")) ref(intent.fromId, id);
        if (intent.toId.startsWith("sec_")) ref(intent.toId, id);
        if (fromOk && source) {
          if (
            isFile(intent.fromId)
              ? intent.fromId !== source
              : existing.has(intent.fromId) && !sectionFiles(intent.fromId).includes(source)
          )
            issue(
              "error",
              "endpoint_mismatch",
              "The source file is not part of the source endpoint",
              id,
            );
        }
        if (toOk && target) {
          if (
            isFile(intent.toId)
              ? intent.toId !== target
              : existing.has(intent.toId) && !sectionFiles(intent.toId).includes(target)
          )
            issue(
              "error",
              "endpoint_mismatch",
              "The target file is not part of the destination endpoint",
              id,
            );
        }
        if (source && target && source === target)
          issue("error", "self_arrow", "A file cannot depend on itself", id);
        if (source) {
          const targets = target
            ? new Set([target])
            : new Set(intent.toId.startsWith("sec_") ? sectionFiles(intent.toId) : []);
          if (fileRels.some((r) => r.from === source && targets.has(r.to)))
            issue(
              "error",
              "already_exists",
              "This dependency already exists in the analyzed code",
              id,
            );
        }
        if (!target && intent.toId.startsWith("sec_"))
          issue("warning", "no_target_interface", "No destination file/interface was selected", id);
        if (source) add(write, source, "add dependency", id);
        if (target) {
          add(context, target, "dependency target", id);
          const owner = ownership.fileOwners[target];
          if (owner) owners.add(owner);
        }
        if (intent.toId.startsWith("sec_")) owners.add(intent.toId);
        if (intent.fromId.startsWith("sec_")) owners.add(intent.fromId);
        proposedEndpoints.push({
          intentId: id,
          kind: "import",
          fromId: intent.fromId,
          toId: intent.toId,
          fromSectionId: source
            ? (ownership.fileOwners[source] ?? null)
            : intent.fromId.startsWith("sec_")
              ? intent.fromId
              : null,
          toSectionId: target
            ? (ownership.fileOwners[target] ?? null)
            : intent.toId.startsWith("sec_")
              ? intent.toId
              : null,
          fromFileId: source ?? null,
          toFileId: target ?? null,
          purpose: intent.purpose,
        });
        break;
      }
      case "deleteArrow": {
        summary.push(
          `Delete ${intent.relationIds.length} import relation(s) from ${endpointLabel(intent.fromId)} to ${endpointLabel(intent.toId)}${intent.replacement.trim() ? ` — ${intent.replacement.trim()}` : ""}`,
        );
        const side = (endpointId: string): Set<string> =>
          endpointId.startsWith("sec_") ? new Set(sectionFiles(endpointId)) : new Set([endpointId]);
        if (intent.fromId.startsWith("sec_")) ref(intent.fromId, id);
        if (intent.toId.startsWith("sec_")) ref(intent.toId, id);
        const from = side(intent.fromId),
          to = side(intent.toId);
        for (const relationId of intent.relationIds) {
          const found = fileRels.find((r) => r.id === relationId);
          if (!found) {
            issue("error", "unknown_target", `${relationId} is not a relation in this map`, id);
            continue;
          }
          if (!from.has(found.from) || !to.has(found.to)) {
            issue(
              "error",
              "relation_mismatch",
              `${relationId} does not run from ${endpointLabel(intent.fromId)} to ${endpointLabel(intent.toId)}`,
              id,
            );
            continue;
          }
          relationIds.add(relationId);
          add(write, found.from, "remove dependency", id);
          add(context, found.to, "target contract", id);
        }
        break;
      }
      case "deleteCode": {
        const set = new Set(needFiles(intent.fileIds ?? [], id));
        if (intent.sectionId) {
          ref(intent.sectionId, id);
          if (needSection(intent.sectionId, id, false)) {
            for (const f of sectionFiles(intent.sectionId)) set.add(f);
            gone.set(intent.sectionId, id);
            owners.add(intent.sectionId);
          }
        }
        if (set.size === 0) issue("error", "empty_delete", "Nothing is selected for deletion", id);
        summary.push(
          `Delete ${set.size} file(s): ${[...set]
            .map((f) => pathOf(f))
            .sort(cmp)
            .join(", ")}${intent.replacement.trim() ? ` — ${intent.replacement.trim()}` : ""}`,
        );
        for (const f of set) {
          claim(f, id);
          add(write, f, "remove", id);
        }
        for (const f of importersOf(set)) add(write, f, "consumer of removed code", id);
        break;
      }
      case "prompt": {
        summary.push(
          `Prompt on ${intent.targets.length} target(s): ${intent.text.trim().replace(/\s+/g, " ")}`,
        );
        for (const target of intent.targets) {
          if (target.startsWith("sec_")) {
            ref(target, id);
            if (needSection(target, id)) {
              owners.add(target);
              for (const f of sectionFiles(target)) add(context, f, "module target", id);
            }
          } else if (target.startsWith("r_")) {
            const found =
              fileRels.find((r) => r.id === target) ??
              (graph.relations.some((r) => r.id === target) ? null : undefined);
            if (found === undefined)
              issue("error", "unknown_target", `${target} is not a relation in this map`, id);
            else {
              relationIds.add(target);
              if (found) {
                add(context, found.from, "relation endpoint", id);
                add(context, found.to, "relation endpoint", id);
              }
            }
          } else if (isFile(target)) add(write, target, "prompt target", id);
          else if (nodes.has(target)) {
            const set = [...nodeFile]
              .filter(([n]) => n === target || isUnder(nodes, n, target))
              .map(([, f]) => f);
            for (const f of set) add(context, f, "prompt target", id);
          } else issue("error", "unknown_target", `${target} is not in this map`, id);
        }
        break;
      }
    }
  }

  for (const fileId of needFiles(batch.writeFileIds, "batch"))
    add(write, fileId, "owner-selected write target");
  for (const fileId of needFiles(batch.contextFileIds, "batch"))
    add(context, fileId, "owner-selected context");
  for (const [fileId, by] of structural)
    if (by.length > 1)
      issue(
        "error",
        "conflict",
        `${pathOf(fileId)} is changed by more than one structural intent (${[...new Set(by)].join(", ")})`,
        by[1],
      );
  for (const entry of refs) {
    const owner = gone.get(entry.section);
    if (owner && owner !== entry.intentId)
      issue(
        "error",
        "deleted_target",
        `${sectionLabel(entry.section)} is removed by ${owner}`,
        entry.intentId,
      );
  }
  for (const key of context.keys()) if (write.has(key)) context.delete(key);
  if (write.size === 0 && batch.intents.length > 0)
    issue(
      "warning",
      "no_write_scope",
      "No file is selected for writing; the task would change nothing",
      "batch",
    );
  const writeIds = new Set([...write.keys()].filter((k) => !k.startsWith("proposed:")));
  const tests = new Map<string, ScopeFile>();
  for (const r of fileRels)
    for (const [a, b] of [
      [r.from, r.to],
      [r.to, r.from],
    ] as const)
      if (nodes.get(a)?.role === "test" && writeIds.has(b) && !write.has(a))
        tests.set(a, {
          path: pathOf(a),
          fileId: a,
          reasons: ["test of a changed file"],
          intentIds: [],
        });
  const ownerSectionIds = [...owners].filter(knownSection).sort(cmp);
  const targetSectionIds = [...new Set(ownerSectionIds.flatMap(sectionChain))].sort(cmp);
  const sortFiles = (m: Map<string, ScopeFile>): ScopeFile[] =>
    [...m.values()]
      .map((f) => ({
        ...f,
        reasons: [...f.reasons].sort(cmp),
        intentIds: [...f.intentIds].sort(cmp),
      }))
      .sort((a, b) => cmp(a.path, b.path) || cmp(a.fileId ?? "", b.fileId ?? ""));
  const result = {
    willChange: sortFiles(write),
    contextOnly: sortFiles(context),
    verify: { commands: [...batch.verify], tests: sortFiles(tests) },
    targetSectionIds,
    ownerSectionIds,
    explicitSectionIds: [...explicit].filter(knownSection).sort(cmp),
    relationIds: [...relationIds].sort(cmp),
    proposedEndpoints,
    ...(moduleMoves.length ? { moduleMoves } : {}),
    summary,
  };
  issues.sort(
    (a, b) =>
      (a.level === b.level ? 0 : a.level === "error" ? -1 : 1) ||
      cmp(a.code, b.code) ||
      cmp(a.intentId ?? "", b.intentId ?? "") ||
      cmp(a.message, b.message),
  );
  const digest = createHash("sha256")
    .update(
      JSON.stringify({
        result,
        batchId: batch.batchId,
        prompt: batch.prompt,
        intents: batch.intents,
      }),
    )
    .digest("hex");
  return { ...result, issues, digest };
}

function isUnder(nodes: Map<string, { parent?: string }>, id: string, ancestor: string): boolean {
  const seen = new Set<string>();
  for (let at = nodes.get(id)?.parent; at && !seen.has(at); at = nodes.get(at)?.parent) {
    if (at === ancestor) return true;
    seen.add(at);
  }
  return false;
}
