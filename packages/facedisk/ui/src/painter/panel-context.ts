import { createContext, useContext } from "react";
import type { TaskView } from "../api.js";
import type { PainterNavigation } from "./usePainterNavigation.js";
import type { ModuleProjection, OwnerEdit, Stamp, FileItem } from "./types.js";
import type { PainterDraft } from "./usePainterDraft.js";
import type { PainterTree } from "./usePainterTree.js";
import type { SelectionRelations } from "./PainterDetails.js";

/** A code-change form open in the right panel, or the draft review. */
export type EditorForm =
  | { kind: "addModule"; parentId?: string }
  | { kind: "renameCode"; sectionId?: string }
  | { kind: "split"; sectionId?: string }
  | { kind: "merge"; sectionId?: string }
  | { kind: "moveModule"; sectionId?: string; destinationId?: string | null }
  | { kind: "moveFile"; fileId?: string; destinationId?: string }
  | { kind: "connect"; fromId?: string; toId?: string; sourceFileId?: string }
  | { kind: "deleteArrow"; fromId: string; toId: string }
  | { kind: "deleteCode"; sectionId?: string; fileId?: string }
  | { kind: "review" };

export type PainterSection = {
  id: string;
  label: string;
  parentId?: string;
  purpose?: string;
  color?: string;
  members: string[];
  [key: string]: unknown;
};

export type PainterCtx = {
  pid: string;
  nav: PainterNavigation;
  publication: Stamp | null;
  /** The displayed root's own view (breadcrumbs, labels); the tree holds every other scope. */
  projection?: ModuleProjection;
  tree: PainterTree;
  /** Uses / Used by of the selected node; loaded only after it was activated. */
  relations?: SelectionRelations;
  /** Task status text for a node (Details only). */
  statusFor(id: string): { label: string; state: string };
  /** Reveal a node in the tree (expand its ancestry); focuses the smallest branch when needed. */
  revealNode(id: string): Promise<void>;
  sections: PainterSection[];
  labelOf(id: string): string;
  pathOf(id: string): string;
  files: { items: FileItem[]; byId: Map<string, FileItem>; loading: boolean; error?: string };
  caps: { edit: boolean; refresh: boolean; prompt: boolean };
  tasks: TaskView[];
  painterTasks: TaskView[];
  owner: { revision: number; edits: OwnerEdit[]; removed: Set<string> };
  editError: string;
  saveNodeEdit(target: string, patch: Record<string, unknown>): Promise<void>;
  renameSection(id: string, label: string): Promise<void>;
  /** Map only: forgets the module's boundary; no code is touched. */
  removeSection(id: string): Promise<void>;
  reattach(from: string, to: string): Promise<void>;
  undoReattach(): Promise<void>;
  canUndoReattach: boolean;
  prompt: {
    targets: string[];
    text: string;
    busy: boolean;
    message: string;
    setText(text: string): void;
    toggleTarget(id: string): void;
    addTarget(id: string): void;
    clear(): void;
    submit(): Promise<void>;
  };
  paint: {
    busy: boolean;
    status: string;
    run(): void;
    cancel(): void;
    following: boolean;
    followBusy: boolean;
    toggleFollow(): void;
  };
  draft: PainterDraft;
  /** Task ids the server rolled up onto these cards or arrows. */
  taskIdsFor(ids: readonly string[]): Set<string>;
  editor: {
    form: EditorForm | null;
    open(form: EditorForm): void;
    close(): void;
    setDirty(dirty: boolean): void;
  };
  openFile(id: string): void;
  openTask(taskId: string): void;
  navigateRoute: (to: import("../lib/route.js").Route) => void;
  route: Extract<import("../lib/route.js").Route, { name: "painter" }>;
};

export const PainterContext = createContext<PainterCtx | null>(null);

export function usePainter(): PainterCtx {
  const value = useContext(PainterContext);
  if (!value) throw new Error("Painter context is missing");
  return value;
}
