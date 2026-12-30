import type { PainterDraftBatch, PainterDraftIntent } from "../api-types.js";
import type { FileItem, ModuleProjection } from "./types.js";

type SectionLite = { id: string; label: string; parentId?: string };

export type OverlayGhost = {
  id: string;
  label: string;
  purpose: string;
  fileCount: number;
  note: string;
  intentId: string;
  /** A draft arrow's far end that is not on this canvas: shown as an outside endpoint, not a module. */
  outside?: boolean;
  /** Which side of the observed cards an outside endpoint sits on (dependencies read left to right). */
  side?: "left" | "right";
};
export type OverlayArrow = {
  id: string;
  fromNode: string;
  toNode: string;
  count: number;
  intentIds: string[];
  kind: "add" | "remove";
};
export type Overlay = {
  ghosts: OverlayGhost[];
  arrows: OverlayArrow[];
  /** Draft note per observed card id, for example `Rename → Basket`. Observed counts never change. */
  marks: Map<string, { text: string; struck: boolean }>;
};

export const EMPTY_OVERLAY: Overlay = { ghosts: [], arrows: [], marks: new Map() };

const rand = () => {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
};
export const newIntentId = () => `int_${rand()}`;
export const newBatchId = () => `batch_${rand()}`;
export const newSectionId = (name: string) =>
  `sec_draft_${
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 40) || "module"
  }_${rand()}`;

export function emptyBatch(): PainterDraftBatch {
  return {
    batchId: newBatchId(),
    prompt: "",
    writeFileIds: [],
    contextFileIds: [],
    verify: [],
    intents: [],
  };
}

/** Whether a draft is worth showing in the tray. */
export const hasDraft = (batch: PainterDraftBatch | null): batch is PainterDraftBatch =>
  Boolean(batch && (batch.intents.length > 0 || batch.prompt.trim().length > 0));

/**
 * Successive edits of the same item collapse to the latest one (a second rename of the same module,
 * a repeated connect of the same files), so the review never lists a superseded step.
 */
export function coalesce(
  intents: readonly PainterDraftIntent[],
  next: PainterDraftIntent,
): PainterDraftIntent[] {
  const same = (item: PainterDraftIntent) => {
    if (item.kind !== next.kind) return false;
    switch (next.kind) {
      case "moveModule":
      case "renameCode":
        return (item as typeof next).sectionId === next.sectionId;
      case "moveFile":
        return [...(item as typeof next).fileIds].sort().join() === [...next.fileIds].sort().join();
      case "addArrow": {
        const other = item as typeof next;
        return (
          other.fromId === next.fromId &&
          other.toId === next.toId &&
          other.sourceFileId === next.sourceFileId &&
          other.targetFileId === next.targetFileId
        );
      }
      case "addModule":
        return (item as typeof next).sectionId === next.sectionId;
      default:
        return false;
    }
  };
  const index = intents.findIndex(same);
  if (index < 0) return [...intents, next];
  return intents.map((item, at) => (at === index ? next : item));
}

export function sectionChain(
  id: string,
  sections: readonly SectionLite[],
  files: ReadonlyMap<string, FileItem>,
): string[] {
  const chain: string[] = [];
  const add = (value: string | null | undefined) => {
    if (value && !chain.includes(value)) chain.push(value);
  };
  const file = files.get(id);
  if (file) {
    add(file.sectionId);
    for (const ancestor of [...file.ancestors].reverse()) add(ancestor.id);
  } else add(id);
  const byId = new Map(sections.map((section) => [section.id, section]));
  for (let guard = 0; guard < 16; guard++) {
    const last = chain.at(-1);
    const parent = last ? byId.get(last)?.parentId : undefined;
    if (!parent || chain.includes(parent)) break;
    chain.push(parent);
  }
  return chain;
}

/** The visible canvas node that stands for an endpoint (the file card, its module, or an outside proxy). */
export function visibleNode(
  id: string,
  projection: ModuleProjection,
  sections: readonly SectionLite[],
  files: ReadonlyMap<string, FileItem>,
  ghostIds: ReadonlySet<string>,
): string | undefined {
  if (ghostIds.has(id) || projection.cards.some((card) => card.id === id)) return id;
  for (const candidate of sectionChain(id, sections, files)) {
    if (ghostIds.has(candidate) || projection.cards.some((card) => card.id === candidate))
      return candidate;
    const boundary = projection.boundaries.find((item) => item.sectionIds.includes(candidate));
    if (boundary) return boundary.id;
  }
  return undefined;
}

const filesIn = (sectionId: string, files: readonly FileItem[]) =>
  files.filter(
    (file) =>
      file.kind === "file" &&
      (file.sectionId === sectionId ||
        file.ancestors.some((ancestor) => ancestor.id === sectionId)),
  );
export const sectionFiles = filesIn;

export function computeOverlay(
  batch: PainterDraftBatch | null,
  projection: ModuleProjection | undefined,
  sections: readonly SectionLite[],
  fileItems: readonly FileItem[],
): Overlay {
  if (!batch || !projection || batch.intents.length === 0) return EMPTY_OVERLAY;
  const files = new Map(fileItems.map((file) => [file.id, file]));
  const scope = projection.scope;
  const parentOf = (id: string) =>
    sections.find((section) => section.id === id)?.parentId ?? "overview";
  const ghosts: OverlayGhost[] = [];
  const marks = new Map<string, { text: string; struck: boolean }>();
  const mark = (id: string, text: string, struck = false) => {
    const previous = marks.get(id);
    marks.set(id, { text: previous ? `${previous.text}; ${text}` : text, struck });
  };
  for (const intent of batch.intents) {
    switch (intent.kind) {
      case "addModule":
        if ((intent.parentId ?? "overview") === scope)
          ghosts.push({
            id: intent.sectionId,
            label: intent.name,
            purpose: intent.purpose || `Proposed in ${intent.folder}`,
            fileCount: 0,
            note: "Draft",
            intentId: intent.id,
          });
        break;
      case "renameCode":
        mark(intent.sectionId, `Rename → ${intent.newName}`);
        break;
      case "split": {
        const total = filesIn(intent.sectionId, fileItems).length;
        mark(intent.sectionId, `Split · ${Math.max(0, total - intent.fileIds.length)} remain`);
        if (parentOf(intent.sectionId) === scope)
          ghosts.push({
            id: intent.newSectionId,
            label: intent.newName,
            purpose: `Split from ${sections.find((s) => s.id === intent.sectionId)?.label ?? "a module"}`,
            fileCount: intent.fileIds.length,
            note: "Draft",
            intentId: intent.id,
          });
        break;
      }
      case "merge":
        for (const id of intent.sectionIds) mark(id, "Merge");
        break;
      case "moveModule":
        mark(
          intent.sectionId,
          `Move → ${intent.destinationParentId ? (sections.find((section) => section.id === intent.destinationParentId)?.label ?? intent.destinationParentId) : "Project root"}`,
        );
        mark(intent.destinationParentId ?? "overview", "Move destination");
        break;
      case "moveFile":
        for (const id of intent.fileIds) mark(id, "Move");
        break;
      case "deleteCode":
        if (intent.sectionId) mark(intent.sectionId, "Delete", true);
        for (const id of intent.fileIds ?? []) mark(id, "Delete", true);
        break;
      default:
        break;
    }
  }
  const ghostIds = new Set(ghosts.map((ghost) => ghost.id));
  const merged = new Map<string, OverlayArrow>();
  for (const intent of batch.intents) {
    if (intent.kind !== "addArrow" && intent.kind !== "deleteArrow") continue;
    let from = visibleNode(intent.fromId, projection, sections, files, ghostIds);
    let to = visibleNode(intent.toId, projection, sections, files, ghostIds);
    if (scope !== "overview" && Boolean(from) !== Boolean(to)) {
      // The other end is not on this canvas (no boundary proxy for it): show it as a draft endpoint.
      const missing = from ? intent.toId : intent.fromId;
      const chain = sectionChain(missing, sections, files);
      const top = chain.at(-1);
      const label = sections.find((section) => section.id === top)?.label;
      if (top && label) {
        const id = `draftout_${top}`;
        if (!ghosts.some((ghost) => ghost.id === id))
          ghosts.push({
            id,
            label,
            purpose: "",
            fileCount: 0,
            note: "Draft endpoint",
            intentId: intent.id,
            outside: true,
            side: from ? "right" : "left",
          });
        ghostIds.add(id);
        if (from) to = id;
        else from = id;
      }
    }
    if (!from || !to || from === to) continue;
    const kind = intent.kind === "addArrow" ? "add" : "remove";
    const key = `${kind}:${from}>${to}`;
    const existing = merged.get(key);
    if (existing) {
      existing.count += 1;
      existing.intentIds.push(intent.id);
    } else
      merged.set(key, {
        id: `proposed:${key}`,
        fromNode: from,
        toNode: to,
        count: 1,
        intentIds: [intent.id],
        kind,
      });
  }
  return { ghosts, arrows: [...merged.values()], marks };
}

/**
 * The draft as the tree shows it: a dashed placeholder under each intended parent that is open and
 * a pending-change note per observed node. Proposed dependencies are never drawn in the tree; they
 * appear in the selection's lists. Observed counts and parents are untouched.
 */
export function computeTreeOverlay(
  batch: PainterDraftBatch | null,
  scopes: readonly string[],
  sections: readonly SectionLite[],
  fileItems: readonly FileItem[],
): { ghosts: Map<string, OverlayGhost[]>; marks: Map<string, { text: string; struck: boolean }> } {
  const ghosts = new Map<string, OverlayGhost[]>();
  const marks = new Map<string, { text: string; struck: boolean }>();
  if (!batch || batch.intents.length === 0) return { ghosts, marks };
  const seen = new Set<string>();
  for (const scope of scopes) {
    const overlay = computeOverlay(
      batch,
      {
        scope,
        ancestors: [],
        cards: [],
        boundaries: [],
        bundles: [],
      } as unknown as ModuleProjection,
      sections,
      fileItems,
    );
    const here = overlay.ghosts.filter((ghost) => !ghost.outside && !seen.has(ghost.id));
    for (const ghost of here) seen.add(ghost.id);
    if (here.length) ghosts.set(scope, here);
    for (const [id, mark] of overlay.marks) marks.set(id, mark);
  }
  return { ghosts, marks };
}

/** One plain sentence per intent, from ids resolved against the map. */
export function describeIntent(
  intent: PainterDraftIntent,
  labelOf: (id: string) => string,
  pathOf: (id: string) => string,
  fileItems: readonly FileItem[],
): string {
  const name = (id: string) => (id.startsWith("n_") ? pathOf(id) || labelOf(id) : labelOf(id));
  switch (intent.kind) {
    case "addModule":
      return `Add module ${intent.name} in ${intent.folder || "a new folder"}${intent.parentId ? ` under ${labelOf(intent.parentId)}` : ""}`;
    case "renameCode":
      return `Rename code ${labelOf(intent.sectionId)} → ${intent.newName}${intent.newPath ? ` (${intent.newPath})` : ""}`;
    case "split": {
      const total = filesIn(intent.sectionId, fileItems).length;
      return `Split ${labelOf(intent.sectionId)}: extract ${intent.fileIds.length} of ${total} files into ${intent.newName} (${total - intent.fileIds.length} + ${intent.fileIds.length})`;
    }
    case "merge": {
      const union = new Set(
        intent.sectionIds.flatMap((id) => filesIn(id, fileItems).map((f) => f.id)),
      );
      return `Merge ${intent.sectionIds.map(labelOf).join(" + ")} into ${labelOf(intent.survivorId)} (${union.size} files)`;
    }
    case "moveFile":
      return `Move ${intent.fileIds.map((id) => `${name(id)} → ${intent.targetPaths[id] ?? "?"}`).join(", ")}`;
    case "moveModule":
      return `Move module ${labelOf(intent.sectionId)} into ${
        intent.destinationParentId ? labelOf(intent.destinationParentId) : "the project root"
      } (${intent.destinationFolder})`;
    case "addArrow":
      return `Connect ${name(intent.fromId)} → ${name(intent.toId)}: ${name(intent.sourceFileId)} imports ${intent.targetFileId ? name(intent.targetFileId) : name(intent.toId)}`;
    case "deleteArrow":
      return `Delete ${intent.relationIds.length} import(s) from ${name(intent.fromId)} to ${name(intent.toId)}`;
    case "deleteCode":
      return `Delete ${intent.sectionId ? labelOf(intent.sectionId) : `${intent.fileIds?.length ?? 0} file(s)`}`;
    case "prompt":
      return `Prompt for ${intent.targets.map(name).join(", ")}: ${intent.text.slice(0, 80)}`;
  }
}
