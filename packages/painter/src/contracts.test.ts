import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  validateEnvelope,
  type DirectoryEnvelopeV2,
  type EvidenceGraphV2,
  type PainterRequest,
} from "./contracts.js";
import { checkDirectory } from "./portable-check.js";
import { paintDirectory } from "./portable-paint.js";
import { reconcileEnvelope, migrateV1Envelope } from "./reconcile/envelope.js";
import { paintPortable } from "./portable-paint.js";

const readFixture = async (name: string) =>
  JSON.parse(await readFile(new URL(`../fixtures/${name}`, import.meta.url), "utf8")) as unknown;

describe("Painter v2 contract and reference cases", () => {
  it("reconciles an immutable graph while preserving all owner edits and removal history", async () => {
    const old = (await readFixture("directory-envelope-v2.json")) as {
      envelope: import("./contracts.js").DirectoryEnvelopeV2;
    };
    const before = structuredClone(old.envelope);
    const removedNode = before.graph.nodes.at(-1)!;
    before.edits = [
      { scope: "project", target: removedNode.id, note: "keep", x: 10, y: 20, pinned: true },
    ];
    const removedRelation = before.graph.relations[0]!;
    const afterGraph = structuredClone(before.graph);
    afterGraph.nodes = afterGraph.nodes.filter((node) => node.id !== removedNode.id);
    afterGraph.relations = afterGraph.relations.filter(
      (relation) =>
        relation.id !== removedRelation.id &&
        relation.from !== removedNode.id &&
        relation.to !== removedNode.id,
    );
    const result = reconcileEnvelope(before, afterGraph);

    expect(result.graph).toEqual(afterGraph);
    expect(result.removed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: removedNode.id,
          kind: "node",
          removedAtGraph: afterGraph.inputHash,
          lastKnown: removedNode,
        }),
        expect.objectContaining({
          id: removedRelation.id,
          kind: "relation",
          removedAtGraph: afterGraph.inputHash,
          lastKnown: removedRelation,
        }),
      ]),
    );
    expect(result.edits).toEqual(before.edits);
    expect(before.graph).toEqual(old.envelope.graph);
    expect(() =>
      validateEnvelope({
        ...result,
        removed: [{ ...result.removed[0]!, lastKnown: { id: "n_other", kind: "file" } }],
      }),
    ).toThrow(/removal/i);
  });

  it("converts a valid v1 map and rejects malformed legacy data", () => {
    const migrated = migrateV1Envelope({
      version: 1,
      nodes: [{ id: "old-a", name: "A", x: 4, y: 8, note: "kept", pinned: true }],
      edges: [],
    });
    expect(migrated.version).toBe(2);
    expect(migrated.edits).toContainEqual(
      expect.objectContaining({ note: "kept", x: 4, y: 8, pinned: true }),
    );
    expect(() => migrateV1Envelope({ version: 1, nodes: "bad", edges: [] })).toThrow();
  });

  it("converts prototype v1 ownership, placements, notes, removals, and stable edge IDs without roots or timestamps", () => {
    const migrated = migrateV1Envelope({
      version: 1,
      root: "/private/checkout",
      generatedAt: "2026-01-01T00:00:00Z",
      nodes: [
        { id: "pkg", label: "Package", kind: "package", x: 1, y: 2, pinned: true },
        { id: "svc", label: "Orders", kind: "service", parent: "pkg", x: 3, y: 4, note: "mine" },
        { id: "gone", label: "Old", kind: "module", parent: "svc", status: "removed" },
      ],
      edges: [{ id: "edge-old", from: "svc", to: "gone", kind: "imports", status: "removed" }],
    });
    expect(migrated.graph.nodes.map((node) => node.kind)).toEqual(["package", "service"]);
    expect(migrated.graph.nodes[1]!.parent).toBe(migrated.graph.nodes[0]!.id);
    expect(migrated.edits).toEqual([
      expect.objectContaining({ target: migrated.graph.nodes[0]!.id, x: 1, y: 2, pinned: true }),
      expect.objectContaining({ target: migrated.graph.nodes[1]!.id, x: 3, y: 4, note: "mine" }),
    ]);
    expect(migrated.removed.map((item) => item.id)).toEqual([
      expect.stringMatching(/^n_/),
      expect.stringMatching(/^r_/),
    ]);
    expect(migrated.removed[1]!.lastKnown?.id).toBe(migrated.removed[1]!.id);
    expect(JSON.stringify(migrated)).not.toContain("/private/checkout");
    expect(JSON.stringify(migrated)).not.toContain("2026-01-01");
  });

  it("skips a byte-identical portable paint write and refuses unrelated or linked output", async () => {
    const { mkdtemp, readFile, stat, symlink, writeFile, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const root = await mkdtemp(join(tmpdir(), "painter-portable-"));
    try {
      const output = join(root, "map.json");
      const graph = JSON.parse(
        await readFile(new URL("../fixtures/shop-v2.json", import.meta.url), "utf8"),
      ) as EvidenceGraphV2;
      const engine = {
        paintDirectory: async () => ({
          graph,
          digest: "fixture",
          diagnostics: [],
          facts: { version: 1 as const, entries: {} },
        }),
      };
      await paintPortable(engine, root, output, {
        policy: {} as never,
        signal: new AbortController().signal,
      });
      const before = await stat(output);
      await new Promise((resolve) => setTimeout(resolve, 20));
      await paintPortable(engine, root, output, {
        policy: {} as never,
        signal: new AbortController().signal,
      });
      expect((await stat(output)).mtimeMs).toBe(before.mtimeMs);
      const unrelated = join(root, "other.json");
      await writeFile(unrelated, "not a Painter file");
      await expect(
        paintPortable(engine, root, unrelated, {
          policy: {} as never,
          signal: new AbortController().signal,
        }),
      ).rejects.toThrow(/unrelated|invalid/i);
      const link = join(root, "linked.json");
      await symlink(unrelated, link);
      await expect(
        paintPortable(engine, root, link, {
          policy: {} as never,
          signal: new AbortController().signal,
        }),
      ).rejects.toThrow(/link/i);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("pins the eight verified shop checks independently of extraction", async () => {
    const fixture = (await readFixture("shop-v2.json")) as EvidenceGraphV2;
    expect(fixture.nodes.filter((node) => node.kind === "package")).toHaveLength(5);
    expect(fixture.nodes.filter((node) => node.codeRole === "service")).toHaveLength(4);
    expect(fixture.nodes.filter((node) => node.kind === "module")).toHaveLength(8);
    expect(fixture.relations.filter((relation) => relation.kind === "import")).toHaveLength(20);
    expect(
      fixture.relations.filter((relation) => relation.kind === "package-dependency"),
    ).toHaveLength(9);
    expect(
      fixture.relations.filter(
        (relation) =>
          relation.kind === "import" &&
          fixture.nodes.find((node) => node.id === relation.from)?.parent ===
            fixture.nodes.find((node) => node.id === relation.to)?.parent,
      ),
    ).toHaveLength(7);
    expect(
      fixture.relations.filter(
        (relation) =>
          relation.kind === "import" &&
          fixture.nodes.find((node) => node.id === relation.from)?.parent !==
            fixture.nodes.find((node) => node.id === relation.to)?.parent,
      ),
    ).toHaveLength(13);
    expect(fixture.relations.filter((relation) => relation.kind === "http")).toHaveLength(0);
  });

  it("pins the prototype shop identities and ordered dependency set", async () => {
    const fixture = (await readFixture("shop-v2.json")) as EvidenceGraphV2;
    expect(
      fixture.nodes.filter((node) => node.kind === "package").map((node) => node.label),
    ).toEqual(["api", "db", "orders", "shared", "users"]);
    expect(
      fixture.nodes.filter((node) => node.codeRole === "service").map((node) => node.id),
    ).toEqual([
      "n_mod_orders_order-service",
      "n_mod_orders_pricing-service",
      "n_mod_users_auth-service",
      "n_mod_users_user-service",
    ]);
    expect(
      fixture.relations
        .filter((relation) => relation.kind === "package-dependency")
        .map((relation) => `${relation.from}->${relation.to}`),
    ).toEqual([
      "n_pkg_api->n_pkg_orders",
      "n_pkg_api->n_pkg_shared",
      "n_pkg_api->n_pkg_users",
      "n_pkg_db->n_pkg_shared",
      "n_pkg_orders->n_pkg_db",
      "n_pkg_orders->n_pkg_shared",
      "n_pkg_orders->n_pkg_users",
      "n_pkg_users->n_pkg_db",
      "n_pkg_users->n_pkg_shared",
    ]);
  });

  it("preserves the orders detail membership and the order-service to user-service import", async () => {
    const fixture = (await readFixture("shop-v2.json")) as EvidenceGraphV2;
    const orders = fixture.nodes
      .filter((node) => node.parent === "n_pkg_orders")
      .map((node) => node.label)
      .sort();
    expect(orders).toEqual(["order-routes", "order-service", "pricing-service"]);
    expect(
      fixture.relations.some(
        (relation) =>
          relation.kind === "import" &&
          relation.from === "n_mod_orders_order-service" &&
          relation.to === "n_mod_users_user-service",
      ),
    ).toBe(true);
    expect(fixture.relations.some((relation) => relation.kind === "http")).toBe(false);
  });

  it("pins F13 local declarations and the type/value service import distinction", async () => {
    const fixture = (await readFixture("boof-local-declarations.json")) as {
      expectedCounts: Record<string, number>;
      expectedLocalTargetsByPackage: Record<string, string[]>;
      serviceImports: { source: string; target: string; values: string[]; types: string[] }[];
    };
    expect(Object.keys(fixture.expectedLocalTargetsByPackage)).toHaveLength(8);
    expect(Object.values(fixture.expectedLocalTargetsByPackage).flat()).toHaveLength(18);
    expect(fixture.expectedCounts).toEqual({
      packages: 8,
      declarations: 18,
      serviceFiles: 4,
      serviceImports: 3,
    });
    expect(fixture.serviceImports.find((item) => item.source === "plan-service.ts")).toMatchObject({
      values: [],
      types: ["TaskService"],
    });
    expect(
      fixture.serviceImports.find(
        (item) => item.source === "service.ts" && item.target === "doctor.ts",
      )?.values,
    ).toEqual(["gitCheck", "poolCheck", "writableDirCheck"]);
  });

  it("keeps task-diff dispatch evidence, and type-only imports are not executable", async () => {
    const fixture = (await readFixture("boof-task-diff.json")) as {
      evidence: unknown[];
      relations: { channel: string; basis: string }[];
      negative: { typeOnlyExecutable: boolean; unknownChannelMatched: boolean };
    };
    expect(fixture.evidence).toHaveLength(7);
    expect(fixture.relations).toContainEqual({ channel: "http", basis: "matched" });
    expect(fixture.relations).toContainEqual({ channel: "import-type", basis: "declared" });
    expect(fixture.negative.typeOnlyExecutable).toBe(false);
    expect(fixture.negative.unknownChannelMatched).toBe(false);
    expect(
      fixture.relations.some(
        (relation) => relation.channel === "unknown" && relation.basis === "matched",
      ),
    ).toBe(false);
  });

  it("validates the v2 directory envelope and three-click journeys", async () => {
    const fixture = (await readFixture("directory-envelope-v2.json")) as {
      envelope: unknown;
      journeys: { id: string; clicks: number }[];
    };
    expect(() => validateEnvelope(fixture.envelope)).not.toThrow();
    const journeys = fixture.journeys;
    expect(journeys.map(({ id, clicks }) => [id, clicks])).toEqual([
      ["overview-to-file", 3],
      ["overview-to-uses", 3],
      ["overview-to-users", 3],
    ]);
    const bytes = JSON.stringify(fixture);
    expect(bytes).not.toMatch(/\/home\/|ANTHROPIC_API_KEY|sourceRoot|2026-\d\d-\d\dT/);
  });

  it("keeps canonical reference fixture bytes free of roots, secrets, and timestamps", async () => {
    const [shop, boof, envelope, invalid, f13] = await Promise.all([
      readFile(new URL("../fixtures/shop-v2.json", import.meta.url), "utf8"),
      readFile(new URL("../fixtures/boof-task-diff.json", import.meta.url), "utf8"),
      readFile(new URL("../fixtures/directory-envelope-v2.json", import.meta.url), "utf8"),
      readFile(new URL("../fixtures/dispatch-invalid.json", import.meta.url), "utf8"),
      readFile(new URL("../fixtures/boof-local-declarations.json", import.meta.url), "utf8"),
    ]);
    for (const bytes of [shop, boof, envelope, invalid, f13])
      expect(bytes).not.toMatch(
        /\/home\/|ANTHROPIC_(?:API_KEY|AUTH_TOKEN|BASE_URL)|sourceRoot|\"(?:createdAt|timestamp)\"/,
      );
    expect(shop.endsWith("\n")).toBe(true);
    expect(boof.endsWith("\n")).toBe(true);
    expect(envelope.endsWith("\n")).toBe(true);
    expect(invalid.endsWith("\n")).toBe(true);
    expect(f13.endsWith("\n")).toBe(true);
  });

  it("rejects matched communication without a source, receiver, and binding proof", async () => {
    const fixture = (await readFixture("directory-envelope-v2.json")) as {
      envelope: { graph: EvidenceGraphV2 };
    };
    const bad = structuredClone(fixture.envelope);
    bad.graph.evidence = [
      {
        id: "v_caller",
        role: "caller",
        path: "src/client.ts",
        start: [1, 1],
        end: [1, 2],
        fileHash: "a".repeat(64),
        rule: "test",
      },
      {
        id: "v_receiver",
        role: "receiver",
        path: "src/server.ts",
        start: [1, 1],
        end: [1, 2],
        fileHash: "b".repeat(64),
        rule: "test",
      },
    ];
    bad.graph.nodes = [
      { id: "n_from", kind: "system", label: "Client", evidence: [] },
      { id: "n_to", kind: "system", label: "Server", evidence: [] },
    ];
    bad.graph.relations = [
      {
        id: "r_call",
        from: "n_from",
        to: "n_to",
        kind: "http",
        operationKey: "GET /x",
        basis: "matched",
        evidence: ["v_caller", "v_receiver"],
      },
    ];
    expect(() => validateEnvelope(bad)).toThrow(/binding evidence/);
  });

  it("rejects matched http communication that has caller, receiver and binding but no route or mount proof", async () => {
    const fixture = (await readFixture("directory-envelope-v2.json")) as {
      envelope: { graph: EvidenceGraphV2 };
    };
    const bad = structuredClone(fixture.envelope);
    const fact = (id: string, role: EvidenceGraphV2["evidence"][number]["role"], rule: string) => ({
      id: id as `v_${string}`,
      role,
      path: "src/x.ts",
      start: [1, 1] as [number, number],
      end: [1, 2] as [number, number],
      fileHash: "a".repeat(64),
      rule,
    });
    bad.graph.evidence = [
      fact("v_caller", "caller", "http:fetch-client"),
      fact("v_receiver", "receiver", "http:route-handler"),
      fact("v_binding", "binding", "http:operation-binding"),
    ];
    bad.graph.nodes = [
      { id: "n_from", kind: "system", label: "Client", evidence: [] },
      { id: "n_to", kind: "system", label: "Server", evidence: [] },
    ];
    bad.graph.relations = [
      {
        id: "r_call",
        from: "n_from",
        to: "n_to",
        kind: "http",
        operationKey: "GET /x",
        basis: "matched",
        evidence: ["v_caller", "v_receiver", "v_binding"],
      },
    ];
    expect(() => validateEnvelope(bad)).toThrow(/route or mount evidence/);
    bad.graph.evidence.push(
      fact("v_route", "binding", "http:route"),
      fact("v_mount", "binding", "http:mount"),
    );
    bad.graph.relations[0]!.evidence = [
      "v_caller",
      "v_receiver",
      "v_binding",
      "v_route",
      "v_mount",
    ];
    expect(() => validateEnvelope(bad)).not.toThrow();
  });

  it("rejects invalid facts and unknown channels without accepting guessed paths", () => {
    expect(() => validateEnvelope({ version: 1, graph: {}, removed: [], edits: {} })).toThrow();
    expect(() => validateEnvelope({ version: 2, graph: {}, removed: [], edits: {} })).toThrow();
    const invalid = {
      schema: 2,
      nodes: [{ id: "n_bad", kind: "system", label: "bad", path: "/home/private/project" }],
      relations: [
        {
          id: "r_bad",
          from: "n_bad",
          to: "n_missing",
          kind: "http",
          basis: "matched",
          evidence: [],
        },
      ],
      evidence: [],
    };
    expect(() =>
      validateEnvelope({ version: 2, graph: invalid, removed: [], edits: {} }),
    ).toThrow();
  });

  it("reserves one painter.run operation with twelve strict action tags", () => {
    const tags: PainterRequest["action"][] = [
      "status",
      "paint",
      "view",
      "node",
      "connection",
      "pair",
      "impact",
      "search",
      "coverage",
      "evidence",
      "changes",
      "save",
    ];
    expect(new Set(tags).size).toBe(12);
  });

  it("routes portable check and paint shims to the same engine entry", async () => {
    const result = {
      graph: {} as EvidenceGraphV2,
      digest: "fixture",
      diagnostics: [],
      facts: { version: 1 as const, entries: {} },
    };
    const calls: string[] = [];
    const engine = {
      paintDirectory: async (root: string) => {
        calls.push(root);
        return result;
      },
    };
    const options = { policy: {} as never, signal: new AbortController().signal };
    await expect(checkDirectory(engine, "fixture-root", options)).resolves.toBe(result);
    await expect(paintDirectory(engine, "fixture-root", options)).resolves.toBe(result);
    expect(calls).toEqual(["fixture-root", "fixture-root"]);
  });

  it("keeps every level's owner edits and tombstones removed facts until matching IDs return", async () => {
    const fixture = (await readFixture("directory-envelope-v2.json")) as {
      envelope: DirectoryEnvelopeV2;
    };
    const original = fixture.envelope;
    const edits = original.graph.nodes.map((node, index) => ({
      scope: node.parent ?? node.id,
      target: node.id,
      x: index * 10,
      y: index * -10,
      note: `note-${index}`,
      pinned: index % 2 === 0,
    }));
    const complete = { ...original, edits };
    const removedGraph = {
      ...original.graph,
      nodes: original.graph.nodes.slice(0, 1),
      relations: [],
    };
    const removed = reconcileEnvelope(complete, removedGraph);
    expect(removed.removed.map((item) => item.id).sort()).toEqual(
      [
        ...original.graph.nodes.slice(1).map((node) => node.id),
        ...original.graph.relations.map((relation) => relation.id),
      ].sort(),
    );
    expect(removed.edits).toEqual(edits);
    const restored = reconcileEnvelope(removed, original.graph);
    expect(restored.removed).toEqual([]);
    expect(restored.edits).toEqual(edits);
    expect(new Set(restored.edits.map((edit) => edit.target))).toEqual(
      new Set(original.graph.nodes.map((node) => node.id)),
    );
    for (const [index, edit] of restored.edits.entries())
      expect(edit).toMatchObject({
        x: index * 10,
        y: index * -10,
        note: `note-${index}`,
        pinned: index % 2 === 0,
      });
  });
});
