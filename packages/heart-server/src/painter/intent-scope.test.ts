import { describe, expect, it } from "vitest";
import type { EvidenceGraphV2, ModuleOwnership } from "@boof/painter";
import { resolveIntentScope } from "./intent-scope.js";
import type { DraftBatch } from "./draft-store.js";

const file = (id: string, path: string, role: "source" | "test" = "source") => ({
  id: `n_${id}`,
  kind: "file" as const,
  label: path.split("/").at(-1)!,
  evidence: [`v_${id}`],
  role,
});
const PATHS: Record<string, string> = {
  place: "src/checkout/order/place-order.ts",
  receipt: "src/checkout/order/receipt.ts",
  placetest: "src/checkout/tests/place-order.test.ts",
  catalog: "src/catalog/catalog.ts",
  cart: "src/cart/cart.ts",
  pricing: "src/catalog/pricing.ts",
};
const graph = {
  schema: 2,
  engine: "t",
  rules: [],
  inputHash: "x",
  nodes: [
    { id: "n_project", kind: "project", label: "p", evidence: [] },
    file("place", "src/checkout/order/place-order.ts"),
    file("receipt", "src/checkout/order/receipt.ts"),
    file("placetest", "src/checkout/tests/place-order.test.ts", "test"),
    file("catalog", "src/catalog/catalog.ts"),
    file("cart", "src/cart/cart.ts"),
    file("pricing", "src/catalog/pricing.ts"),
  ],
  relations: [
    {
      id: "r_place_cart",
      from: "n_place",
      to: "n_cart",
      kind: "import",
      operationKey: "k",
      basis: "static",
      evidence: ["v_place"],
    },
    {
      id: "r_cart_catalog",
      from: "n_cart",
      to: "n_catalog",
      kind: "import",
      operationKey: "k",
      basis: "static",
      evidence: ["v_cart"],
    },
    {
      id: "r_test_place",
      from: "n_placetest",
      to: "n_place",
      kind: "import",
      operationKey: "k",
      basis: "static",
      evidence: ["v_placetest"],
    },
  ],
  evidence: Object.entries(PATHS).map(([id, path]) => ({
    id: `v_${id}`,
    path,
    start: [1, 1],
    end: [1, 2],
    fileHash: "h",
  })),
  coverage: {},
} as unknown as EvidenceGraphV2;
const ownership: ModuleOwnership = {
  sections: [
    { id: "sec_checkout", label: "Checkout", parentId: null },
    { id: "sec_order", label: "Order", parentId: "sec_checkout" },
    { id: "sec_tests", label: "Tests", parentId: "sec_checkout" },
    { id: "sec_catalog", label: "Catalog", parentId: null },
    { id: "sec_cart", label: "Cart", parentId: null },
  ],
  fileOwners: {
    n_place: "sec_order",
    n_receipt: "sec_order",
    n_placetest: "sec_tests",
    n_catalog: "sec_catalog",
    n_pricing: "sec_catalog",
    n_cart: "sec_cart",
  },
};
const batch = (intents: DraftBatch["intents"], extra: Partial<DraftBatch> = {}): DraftBatch => ({
  batchId: "batch_00000001",
  prompt: "",
  writeFileIds: [],
  contextFileIds: [],
  verify: [],
  intents,
  ...extra,
});
const scope = (b: DraftBatch) => resolveIntentScope(graph, ownership, b, { bindings: [] });
const paths = (items: Array<{ path: string }>) => items.map((i) => i.path);

describe("intent scope", () => {
  it("makes the stale-price connect a two-file write set with Catalog as context only", () => {
    const result = scope(
      batch(
        [
          {
            id: "int_arrow",
            kind: "addArrow",
            fromId: "n_place",
            toId: "n_catalog",
            sourceFileId: "n_place",
            targetFileId: "n_catalog",
            dependencyKind: "import",
            purpose: "Recheck prices",
          },
          {
            id: "int_prompt",
            kind: "prompt",
            targets: ["n_place", "sec_catalog"],
            text: "Recheck prices",
          },
        ],
        {
          prompt: "Recheck current product prices",
          writeFileIds: ["n_placetest"],
          verify: ["npm test"],
        },
      ),
    );
    expect(result.issues.filter((i) => i.level === "error")).toEqual([]);
    expect(paths(result.willChange)).toEqual([
      "src/checkout/order/place-order.ts",
      "src/checkout/tests/place-order.test.ts",
    ]);
    expect(paths(result.contextOnly)).toContain("src/catalog/catalog.ts");
    expect(paths(result.contextOnly)).not.toContain("src/checkout/order/place-order.ts");
    expect(result.targetSectionIds).toEqual(
      expect.arrayContaining(["sec_checkout", "sec_order", "sec_catalog", "sec_tests"]),
    );
    expect(result.proposedEndpoints).toEqual([
      expect.objectContaining({
        intentId: "int_arrow",
        fromFileId: "n_place",
        toFileId: "n_catalog",
        fromSectionId: "sec_order",
        toSectionId: "sec_catalog",
      }),
    ]);
    expect(result.relationIds).toEqual([]);
    expect(result.verify.commands).toEqual(["npm test"]);
    expect(result.summary[0]).toContain("Connect");
    expect(result.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(scope(batch([], {})).digest).not.toBe(result.digest);
  });

  it("rejects an arrow that already exists, a self arrow and unknown files", () => {
    const base = { kind: "addArrow", dependencyKind: "import", purpose: "p" } as const;
    const codes = (intent: object) =>
      scope(batch([{ id: "int_a", ...base, ...intent } as never])).issues.map((i) => i.code);
    expect(
      codes({ fromId: "n_place", toId: "n_cart", sourceFileId: "n_place", targetFileId: "n_cart" }),
    ).toContain("already_exists");
    expect(
      codes({
        fromId: "n_place",
        toId: "n_place",
        sourceFileId: "n_place",
        targetFileId: "n_place",
      }),
    ).toContain("self_arrow");
    expect(
      codes({ fromId: "n_place", toId: "n_nope", sourceFileId: "n_place", targetFileId: "n_nope" }),
    ).toContain("unknown_target");
  });

  it("adds an empty module as a valid target with a proposed folder", () => {
    const result = scope(
      batch([
        {
          id: "int_m",
          kind: "addModule",
          sectionId: "sec_returns",
          name: "Returns",
          purpose: "Refunds",
          parentId: null,
          folder: "src/returns",
          responsibility: "Handle returns",
        },
        { id: "int_p", kind: "prompt", targets: ["sec_returns"], text: "Start returns" },
      ]),
    );
    expect(result.issues.filter((i) => i.level === "error")).toEqual([]);
    expect(result.targetSectionIds).toContain("sec_returns");
    expect(result.willChange).toEqual([
      expect.objectContaining({ path: "src/returns/", proposed: true }),
    ]);
    const bad = scope(
      batch([
        {
          id: "int_m",
          kind: "addModule",
          sectionId: "sec_cart",
          name: "Cart2",
          purpose: "",
          parentId: null,
          folder: "src/cart",
          responsibility: "",
        },
      ]),
    );
    expect(bad.issues.map((i) => i.code)).toEqual(
      expect.arrayContaining(["id_exists", "folder_exists"]),
    );
  });

  it("previews move, split, merge, rename and delete without duplicating files", () => {
    const move = scope(
      batch([
        {
          id: "int_mv",
          kind: "moveFile",
          fileIds: ["n_receipt"],
          destinationSectionId: "sec_tests",
          targetPaths: { n_receipt: "src/checkout/tests/receipt.ts" },
        },
      ]),
    );
    expect(move.willChange).toEqual([
      expect.objectContaining({
        path: "src/checkout/order/receipt.ts",
        movedTo: "src/checkout/tests/receipt.ts",
      }),
    ]);
    const split = scope(
      batch([
        {
          id: "int_sp",
          kind: "split",
          sectionId: "sec_catalog",
          fileIds: ["n_pricing"],
          newSectionId: "sec_pricing",
          newName: "Pricing",
          destinationFolder: "src/pricing",
          publicInterface: "price()",
        },
      ]),
    );
    expect(split.issues.filter((i) => i.level === "error")).toEqual([]);
    expect(paths(split.willChange)).toContain("src/catalog/pricing.ts");
    expect(split.willChange.find((f) => f.path.endsWith("pricing.ts"))?.movedTo).toBe(
      "src/pricing/pricing.ts",
    );
    const allFiles = scope(
      batch([
        {
          id: "int_sp",
          kind: "split",
          sectionId: "sec_catalog",
          fileIds: ["n_pricing", "n_catalog"],
          newSectionId: "sec_pricing",
          newName: "Pricing",
          destinationFolder: "src/pricing",
          publicInterface: "",
        },
      ]),
    );
    expect(allFiles.issues.map((i) => i.code)).toContain("split_empties_module");
    const merge = scope(
      batch([
        {
          id: "int_mg",
          kind: "merge",
          sectionIds: ["sec_order", "sec_tests"],
          survivorId: "sec_order",
          name: "Order",
          folder: "src/checkout/order",
          goal: "one module",
        },
      ]),
    );
    expect(paths(merge.willChange)).toEqual(["src/checkout/tests/place-order.test.ts"]);
    const rename = scope(
      batch([
        {
          id: "int_rn",
          kind: "renameCode",
          sectionId: "sec_catalog",
          newName: "Products",
          newPath: "src/products",
          publicNames: false,
        },
      ]),
    );
    expect(paths(rename.willChange)).toEqual(
      expect.arrayContaining([
        "src/catalog/catalog.ts",
        "src/catalog/pricing.ts",
        "src/cart/cart.ts",
      ]),
    );
    const del = scope(
      batch([{ id: "int_dl", kind: "deleteCode", fileIds: ["n_cart"], replacement: "inline it" }]),
    );
    expect(paths(del.willChange)).toEqual(
      expect.arrayContaining(["src/cart/cart.ts", "src/checkout/order/place-order.ts"]),
    );
    const delArrow = scope(
      batch([
        {
          id: "int_da",
          kind: "deleteArrow",
          fromId: "sec_order",
          toId: "sec_cart",
          relationIds: ["r_place_cart"],
          replacement: "none",
        },
      ]),
    );
    expect(delArrow.relationIds).toEqual(["r_place_cart"]);
    expect(paths(delArrow.willChange)).toEqual(["src/checkout/order/place-order.ts"]);
    expect(paths(delArrow.contextOnly)).toEqual(["src/cart/cart.ts"]);
    const wrong = scope(
      batch([
        {
          id: "int_da",
          kind: "deleteArrow",
          fromId: "sec_order",
          toId: "sec_catalog",
          relationIds: ["r_place_cart"],
          replacement: "",
        },
      ]),
    );
    expect(wrong.issues.map((i) => i.code)).toContain("relation_mismatch");
  });

  it("flags contradictions: duplicate ids, a file in two structural intents, collisions and cycles", () => {
    const issues = scope(
      batch([
        {
          id: "int_1",
          kind: "moveFile",
          fileIds: ["n_receipt"],
          destinationSectionId: "sec_tests",
          targetPaths: { n_receipt: "src/checkout/tests/receipt.ts" },
        },
        { id: "int_1", kind: "deleteCode", fileIds: ["n_receipt"], replacement: "" },
        {
          id: "int_3",
          kind: "moveFile",
          fileIds: ["n_receipt"],
          destinationSectionId: "sec_tests",
          targetPaths: { n_receipt: "src/catalog/catalog.ts" },
        },
        {
          id: "int_4",
          kind: "merge",
          sectionIds: ["sec_checkout", "sec_order"],
          survivorId: "sec_checkout",
          name: "x",
          folder: "",
          goal: "",
        },
      ]),
    ).issues.map((i) => i.code);
    expect(issues).toEqual(
      expect.arrayContaining(["duplicate_intent", "conflict", "path_collision", "hierarchy_cycle"]),
    );
  });

  it("is deterministic and bounds nothing silently", () => {
    const b = batch([
      { id: "int_p", kind: "prompt", targets: ["sec_catalog", "r_place_cart"], text: "t" },
    ]);
    expect(scope(b)).toEqual(scope(structuredClone(b)));
    const result = scope(b);
    expect(paths(result.contextOnly)).toEqual(
      expect.arrayContaining([
        "src/catalog/catalog.ts",
        "src/catalog/pricing.ts",
        "src/cart/cart.ts",
      ]),
    );
    expect(result.issues.map((i) => i.code)).toContain("no_write_scope");
    expect(result.relationIds).toContain("r_place_cart");
  });
});
