import { describe, expect, it } from "vitest";
import type { PainterDraftBatch, PainterDraftIntent } from "../api-types.js";
import { coalesce, computeOverlay, emptyBatch, hasDraft } from "./draft-overlay.js";
import type { FileItem, ModuleProjection } from "./types.js";

const sections = [
  { id: "sec_checkout", label: "Checkout" },
  { id: "sec_order", label: "Order", parentId: "sec_checkout" },
  { id: "sec_catalog", label: "Catalog" },
];
const file = (id: string, sectionId: string, ancestors: string[] = []): FileItem => ({
  id,
  kind: "file",
  label: id,
  path: `src/${id}.ts`,
  sectionId,
  ancestors: ancestors.map((a) => ({ id: a, label: a })),
});
const files = [
  file("n_place", "sec_order", ["sec_checkout"]),
  file("n_catalog", "sec_catalog"),
  file("n_pay_a", "sec_catalog"),
];
const overview = {
  scope: "overview",
  ancestors: [],
  cards: [
    { id: "sec_checkout", kind: "module", label: "Checkout" },
    { id: "sec_catalog", kind: "module", label: "Catalog" },
  ],
  boundaries: [],
  bundles: [],
} as unknown as ModuleProjection;

const arrow: PainterDraftIntent = {
  id: "int_1",
  kind: "addArrow",
  fromId: "n_place",
  toId: "n_catalog",
  sourceFileId: "n_place",
  targetFileId: "n_catalog",
  dependencyKind: "import",
  purpose: "",
};
const batchOf = (...intents: PainterDraftIntent[]): PainterDraftBatch => ({
  ...emptyBatch(),
  intents,
});

describe("draft overlay", () => {
  it("draws a proposed arrow between the modules that contain its files", () => {
    const overlay = computeOverlay(batchOf(arrow), overview, sections, files);
    expect(overlay.arrows).toEqual([
      expect.objectContaining({ fromNode: "sec_checkout", toNode: "sec_catalog", kind: "add" }),
    ]);
    expect(overlay.ghosts).toEqual([]);
  });

  it("adds a ghost with 0 files for a new module and notes renames and deletes on cards", () => {
    const overlay = computeOverlay(
      batchOf(
        {
          id: "int_2",
          kind: "addModule",
          sectionId: "sec_returns",
          name: "Returns",
          purpose: "",
          parentId: null,
          folder: "src/returns",
          responsibility: "",
        },
        {
          id: "int_3",
          kind: "renameCode",
          sectionId: "sec_catalog",
          newName: "Basket",
          publicNames: false,
        },
        { id: "int_4", kind: "deleteCode", sectionId: "sec_checkout", replacement: "" },
      ),
      overview,
      sections,
      files,
    );
    expect(overlay.ghosts).toMatchObject([{ id: "sec_returns", fileCount: 0, note: "Draft" }]);
    expect(overlay.marks.get("sec_catalog")?.text).toBe("Rename → Basket");
    expect(overlay.marks.get("sec_checkout")).toEqual({ text: "Delete", struck: true });
  });

  it("collapses a repeated rename of the same module to the latest one", () => {
    const rename = (id: string, newName: string): PainterDraftIntent => ({
      id,
      kind: "renameCode",
      sectionId: "sec_catalog",
      newName,
      publicNames: false,
    });
    const next = coalesce([rename("int_a", "One")], rename("int_b", "Two"));
    expect(next).toHaveLength(1);
    expect(next[0]).toMatchObject({ newName: "Two" });
  });

  it("only counts a draft with intents or an owner prompt", () => {
    expect(hasDraft(null)).toBe(false);
    expect(hasDraft(emptyBatch())).toBe(false);
    expect(hasDraft({ ...emptyBatch(), prompt: "x" })).toBe(true);
  });
});
