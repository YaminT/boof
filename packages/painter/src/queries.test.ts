import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import {
  buildProjection,
  buildFileIndex,
  buildLeafSummary,
  resolveConnectionDetail,
  buildRemovedHistory,
  validateTransientMembers,
  queryPair,
  searchGraph,
  queryImpact,
} from "./queries/index.js";
import type { EvidenceGraphV2, NodeFact, RelationFact } from "./contracts.js";

const node = (id: string, kind: NodeFact["kind"], parent?: string, extra = {}) => ({
  id: `n_${id}` as const,
  kind,
  label: id,
  ...(parent ? { parent: `n_${parent}` as const } : {}),
  evidence: [],
  ...extra,
});
const relation = (id: string, from: string, to: string, kind: RelationFact["kind"], op = id) => ({
  id: `r_${id}` as const,
  from: `n_${from}` as const,
  to: `n_${to}` as const,
  kind,
  operationKey: op,
  basis: "parsed" as const,
  evidence: [],
});
function graph(nodes: NodeFact[], relations: RelationFact[]): EvidenceGraphV2 {
  return {
    schema: 2,
    engine: "test",
    rules: [],
    inputHash: "fixture",
    nodes,
    relations,
    evidence: [],
    coverage: {
      files: {
        eligible: 0,
        parsed: 0,
        partial: 0,
        unsupported: 0,
        excluded: 0,
        skipped: 0,
        failed: 0,
      },
      unresolved: [],
    },
  };
}

const nodes = [
  node("root", "project"),
  node("a", "system", "root"),
  node("b", "system", "root"),
  node("af", "file", "a", { role: "production", codeRole: "service", packageKey: "one" }),
  node("am", "file", "a", { role: "test", codeRole: "module", packageKey: "one" }),
  node("bf", "file", "b", { role: "production", codeRole: "service", packageKey: "two" }),
  node("leaf", "file", "a", { role: "production", codeRole: "service", packageKey: "one" }),
] as NodeFact[];
const relations = [
  relation("out", "af", "bf", "call", "handle"),
  relation("in", "bf", "af", "http", "GET /a"),
  relation("internal", "af", "am", "import"),
  relation("reverse", "am", "af", "import-type"),
  relation("self", "leaf", "leaf", "call", "recursive"),
] as RelationFact[];

describe("P07 evidence-preserving queries", () => {
  it("conserves the F01 shop sample from package overview through orders drill-down", async () => {
    const g = JSON.parse(
      await readFile(new URL("../fixtures/shop-v2.json", import.meta.url), "utf8"),
    ) as EvidenceGraphV2;
    g.nodes.unshift(node("shop-root", "project"));
    for (const item of g.nodes.filter((item) => item.kind === "package"))
      item.parent = "n_shop-root";
    const overview = buildProjection(g, { scopeId: "n_shop-root", mode: "packages" });
    expect(overview.nodes.filter((item) => item.kind === "package")).toHaveLength(5);
    expect(overview.bundles).toHaveLength(9);
    expect(overview.internalRelationIds).toHaveLength(7);
    const shopPair = queryPair(g, "n_pkg_orders", "n_pkg_users");
    expect(shopPair.forward.direct).toHaveLength(1);
    expect(shopPair.reverse.direct).toHaveLength(0);
    expect(shopPair.sharedResources.map((item) => item.nodeId).sort()).toEqual([
      "n_pkg_db",
      "n_pkg_shared",
    ]);
    expect(
      [
        ...overview.bundles.flatMap((item) => item.relationIds),
        ...overview.internalRelationIds,
      ].sort(),
    ).toEqual(g.relations.map((item) => item.id).sort());
    expect(
      overview.bundles.map((item) => [
        item.fromId,
        item.toId,
        item.importPairCount,
        item.declarationCount,
      ]),
    ).toEqual([
      ["n_pkg_api", "n_pkg_orders", 1, 1],
      ["n_pkg_api", "n_pkg_shared", 1, 1],
      ["n_pkg_api", "n_pkg_users", 1, 1],
      ["n_pkg_db", "n_pkg_shared", 2, 1],
      ["n_pkg_orders", "n_pkg_db", 1, 1],
      ["n_pkg_orders", "n_pkg_shared", 3, 1],
      ["n_pkg_orders", "n_pkg_users", 1, 1],
      ["n_pkg_users", "n_pkg_db", 1, 1],
      ["n_pkg_users", "n_pkg_shared", 2, 1],
    ]);
    const orders = buildProjection(g, { scopeId: "n_pkg_orders", mode: "systems" });
    expect(orders.bundles.map((item) => `${item.fromId}->${item.toId}`).sort()).toEqual([
      "n_mod_orders_order-routes->n_mod_orders_order-service",
      "n_mod_orders_order-service->n_mod_orders_pricing-service",
      "n_mod_orders_order-service->n_pkg_db",
      "n_mod_orders_order-service->n_pkg_shared",
      "n_mod_orders_order-service->n_pkg_users",
      "n_mod_orders_pricing-service->n_pkg_shared",
      "n_pkg_api->n_mod_orders_order-routes",
      "n_pkg_api->n_pkg_orders",
      "n_pkg_orders->n_pkg_db",
      "n_pkg_orders->n_pkg_shared",
      "n_pkg_orders->n_pkg_users",
    ]);
    expect(orders.internalRelationIds).toEqual([]);
    expect(
      [...orders.bundles.flatMap((item) => item.relationIds), ...orders.internalRelationIds].sort(),
    ).toEqual(
      g.relations
        .filter(
          (item) =>
            [
              "n_pkg_orders",
              ...g.nodes.filter((node) => node.parent === "n_pkg_orders").map((node) => node.id),
            ].includes(item.from) ||
            [
              "n_pkg_orders",
              ...g.nodes.filter((node) => node.parent === "n_pkg_orders").map((node) => node.id),
            ].includes(item.to),
        )
        .map((item) => item.id)
        .sort(),
    );
  });

  it("conserves repeated F03 sites and operations across role and channel filters", () => {
    const evidence = [
      {
        id: "v_call1",
        role: "caller",
        path: "client.ts",
        start: [1, 1],
        end: [1, 8],
        fileHash: "a",
        rule: "fetch",
        symbol: "load",
      },
      {
        id: "v_call2",
        role: "caller",
        path: "client.ts",
        start: [2, 1],
        end: [2, 8],
        fileHash: "a",
        rule: "fetch",
        symbol: "load",
      },
      {
        id: "v_decl",
        role: "declaration",
        path: "server.ts",
        start: [3, 1],
        end: [3, 8],
        fileHash: "b",
        rule: "route",
        symbol: "load",
      },
      {
        id: "v_receiver",
        role: "receiver",
        path: "server.ts",
        start: [4, 1],
        end: [4, 8],
        fileHash: "b",
        rule: "route",
        symbol: "load",
      },
    ] as EvidenceGraphV2["evidence"];
    const g = graph(
      [
        node("root", "project"),
        node("client", "system", "root"),
        node("server", "system", "root"),
        node("caller", "file", "client", { role: "production" }),
        node("handler", "file", "server", { role: "production" }),
        node("test", "file", "client", { role: "test" }),
        node("test-handler", "file", "server", { role: "test" }),
      ] as NodeFact[],
      [
        {
          ...relation("f03-a", "caller", "handler", "http", "GET /items"),
          evidence: ["v_call1", "v_decl", "v_receiver"],
        },
        {
          ...relation("f03-b", "caller", "handler", "http", "GET /items"),
          evidence: ["v_call2", "v_decl"],
        },
        relation("f03-test", "test", "test-handler", "import", "test-link"),
      ],
    );
    g.evidence = evidence;
    const projection = buildProjection(g, { scopeId: "n_client", mode: "systems" });
    const bundle = projection.bundles[0]!;
    expect(bundle.relationCount).toBe(2);
    expect(bundle.operationCount).toBe(1);
    expect(bundle.siteCount).toBe(3);
    expect(bundle.relationIds).toEqual(["r_f03-a", "r_f03-b"]);
    const productionHttp = buildProjection(g, {
      scopeId: "n_client",
      mode: "systems",
      roles: ["production"],
      channels: ["http"],
    });
    expect(productionHttp.bundles[0]).toMatchObject({
      relationCount: 2,
      operationCount: 1,
      siteCount: 3,
    });
    expect(
      buildProjection(g, { scopeId: "n_client", mode: "systems", roles: ["test"] }).bundles.map(
        (item) => item.relationIds,
      ),
    ).toEqual([["r_f03-test"]]);
  });

  it("conserves F06 cycles, isolates, reciprocal edges and self references", () => {
    const g = graph(
      [
        node("root", "project"),
        node("a", "system", "root"),
        node("b", "system", "root"),
        node("c", "system", "root"),
        node("isolated", "system", "root"),
      ],
      [
        relation("ab", "a", "b", "call", "a-to-b"),
        relation("ba", "b", "a", "call", "b-to-a"),
        relation("bc", "b", "c", "call", "b-to-c"),
        relation("cb", "c", "b", "call", "c-to-b"),
        relation("cc", "c", "c", "call", "recursive"),
      ],
    );
    const projection = buildProjection(g, { scopeId: "n_root", mode: "systems" });
    expect(projection.nodes.map((item) => item.id)).toContain("n_isolated");
    expect(projection.bundles.map((item) => `${item.fromId}->${item.toId}`).sort()).toEqual([
      "n_a->n_b",
      "n_b->n_a",
      "n_b->n_c",
      "n_c->n_b",
    ]);
    expect(projection.internalRelationIds).toEqual(["r_cc"]);
    expect(
      [
        ...projection.bundles.flatMap((item) => item.relationIds),
        ...projection.internalRelationIds,
      ].sort(),
    ).toEqual(g.relations.map((item) => item.id).sort());
    expect(projection.nodes.find((item) => item.id === "n_isolated")).toBeDefined();
  });

  it("proves F13 package declarations, Services only edges, file paging and absent services", async () => {
    const expected = JSON.parse(
      await readFile(new URL("../fixtures/boof-local-declarations.json", import.meta.url), "utf8"),
    ) as { expectedLocalTargetsByPackage: Record<string, string[]> };
    const packageNames = Object.keys(expected.expectedLocalTargetsByPackage).sort();
    const packageId = (name: string) => `n_pkg_${name.replaceAll("@", "").replaceAll("/", "_")}`;
    const packageNodes = packageNames.map((name) =>
      node(packageId(name).slice(2), "package", "root", { packageKey: name, label: name }),
    );
    const servicePaths = ["doctor.ts", "plan-service.ts", "service.ts", "model-details.ts"];
    const serviceNodes = servicePaths.map((path) =>
      node(path, "file", packageId("@boof/heart-server").slice(2), {
        role: "production",
        codeRole: "service",
      }),
    );
    const hiddenModule = node(
      "private-helper.ts",
      "file",
      packageId("@boof/heart-server").slice(2),
      {
        role: "production",
        codeRole: "module",
      },
    );
    const dependencies = packageNames.flatMap((source) =>
      expected.expectedLocalTargetsByPackage[source]!.map((target, index) =>
        relation(
          `dep-${source}-${index}`,
          packageId(source).slice(2),
          packageId(target).slice(2),
          "package-dependency",
          `${source}>${target}`,
        ),
      ),
    );
    const serviceImports = [
      relation("plan-service-type", "plan-service.ts", "service.ts", "import-type", "TaskService"),
      relation("service-doctor", "service.ts", "doctor.ts", "import", "doctor imports"),
      relation("service-plan", "service.ts", "plan-service.ts", "import", "PlanService"),
      relation(
        "service-hidden-module",
        "service.ts",
        "private-helper.ts",
        "import",
        "helper import",
      ),
      relation(
        "hidden-module-doctor",
        "private-helper.ts",
        "doctor.ts",
        "import",
        "helper doctor import",
      ),
    ];
    const f13 = graph(
      [node("root", "project"), ...packageNodes, ...serviceNodes, hiddenModule] as NodeFact[],
      [...dependencies, ...serviceImports],
    );
    const packages = buildProjection(f13, { scopeId: "n_root", mode: "packages" });
    expect(packages.nodes.filter((item) => item.kind === "package")).toHaveLength(8);
    expect(packages.bundles).toHaveLength(18);
    expect(packages.bundles.reduce((sum, item) => sum + item.declarationCount, 0)).toBe(18);
    const services = buildProjection(f13, {
      scopeId: "n_root",
      mode: "systems",
      servicesOnly: true,
    });
    expect(services.nodes).toHaveLength(4);
    expect(services.bundles.flatMap((item) => item.relationIds).sort()).toEqual([
      "r_plan-service-type",
      "r_service-doctor",
      "r_service-plan",
    ]);
    expect(services.hiddenNonServiceCount).toBe(20);
    expect(
      services.bundles.some(
        (item) => item.fromId === "n_plan-service.ts" && item.toId === "n_doctor.ts",
      ),
    ).toBe(false);
    expect(
      buildProjection(f13, {
        scopeId: "n_root",
        mode: "systems",
        servicesOnly: true,
        channels: ["import-type"],
      }).bundles.flatMap((item) => item.relationIds),
    ).toEqual(["r_plan-service-type"]);
    const files = buildFileIndex(f13, { scopeId: "n_root", servicesOnly: true, pageSize: 2 });
    expect(files.total).toBe(4);
    expect(files.items.map((item) => item.label)).toHaveLength(2);
    expect(
      Buffer.byteLength(JSON.stringify({ packages, services, filePage: files }), "utf8"),
    ).toBeLessThanOrEqual(128 * 1024);
    const next = buildFileIndex(f13, {
      scopeId: "n_root",
      servicesOnly: true,
      pageSize: 2,
      cursor: files.nextCursor,
    });
    expect(next.items).toHaveLength(2);
    expect(new Set([...files.items, ...next.items].map((item) => item.id)).size).toBe(4);
    const noServices = graph([node("empty", "project")], []);
    expect(
      buildProjection(noServices, { scopeId: "n_empty", mode: "systems", servicesOnly: true })
        .bundles,
    ).toEqual([]);
  });

  it("pages a bounded large descendant file index beyond ten thousand rows", () => {
    const root = node("large-root", "project");
    const files = Array.from({ length: 10_001 }, (_, index) =>
      node(`file-${String(index).padStart(5, "0")}`, "file", "large-root"),
    );
    const g = graph([root, ...files] as NodeFact[], []);
    const first = buildFileIndex(g, { scopeId: "n_large-root", pageSize: 200 });
    expect(first.total).toBe(10_001);
    expect(first.items).toHaveLength(200);
    expect(first.nextCursor).toBeDefined();
    const last = buildFileIndex(g, {
      scopeId: "n_large-root",
      pageSize: 200,
      cursor: first.nextCursor,
    });
    expect(last.items[0]?.id).not.toBe(first.items[0]?.id);
  });

  it("keeps shared stores separate from calls and returns directional pair answers", () => {
    const extended = graph(
      [...nodes, node("store", "resource", "root")],
      [
        ...relations,
        relation("store-a", "a", "store", "resource"),
        relation("store-b", "b", "store", "resource"),
      ],
    );
    const answer = queryPair(extended, "n_a", "n_b");
    expect(answer.known).toBe(true);
    expect(answer.forward.direct.map((item) => item.id)).toEqual([]);
    expect(answer.reverse.direct.map((item) => item.id)).toEqual([]);
    expect(answer.sharedResources.map((item) => item.nodeId)).toEqual(["n_store"]);
    expect(answer.sharedResources[0]?.reason).toMatch(/shared access/i);
    expect(answer.forward.paths).toEqual([]);
    expect(answer.reasons.length).toBeGreaterThan(0);
    expect(() => queryPair(extended, "n_missing", "n_b")).toThrow(/unknown/i);
  });

  it("finds bounded cycle-safe indirect call paths and indexes literal search terms", () => {
    const extended = graph(
      [...nodes, node("c", "system", "root")],
      [
        ...relations,
        relation("ac", "a", "c", "call"),
        relation("cb", "c", "b", "call"),
        relation("bc", "b", "c", "call"),
      ],
    );
    const answer = queryPair(extended, "n_a", "n_b", { maxHops: 2 });
    expect(answer.forward.paths[0]?.relationIds).toEqual(["r_ac", "r_cb"]);
    expect(answer.forward.paths[0]?.hops).toBe(2);
    expect(answer.forward.paths[0]?.reason).toMatch(/continuous/i);
    expect(
      searchGraph(extended, { term: "n_a", match: "exact" }).items.map((item) => item.nodeId),
    ).toContain("n_a");
    expect(
      searchGraph(extended, { term: "oot/a", match: "substring" }).items.length,
    ).toBeGreaterThan(0);
    const first = searchGraph(extended, { term: "n_", match: "prefix", pageSize: 1 });
    const second = searchGraph(extended, {
      term: "n_",
      match: "prefix",
      pageSize: 1,
      cursor: first.nextCursor,
    });
    expect(first.items).toHaveLength(1);
    expect(second.items).toHaveLength(1);
    expect(first.items[0]?.nodeId).not.toBe(second.items[0]?.nodeId);
  });

  it("caps path ranking and terminates reverse impact traversal through cycles", () => {
    const extended = graph(
      [...nodes, node("c", "system", "root"), node("d", "system", "root")],
      [
        ...relations,
        relation("ac", "a", "c", "call"),
        relation("cb", "c", "b", "call"),
        relation("ad", "a", "d", "call"),
        relation("db", "d", "b", "call"),
        relation("ba", "b", "a", "call"),
        relation("bc", "b", "c", "call"),
      ],
    );
    const pair = queryPair(extended, "n_a", "n_b", { maxHops: 2, maxPaths: 1 });
    expect(pair.forward.paths).toHaveLength(1);
    expect(pair.forward.truncated).toBe(true);
    const impact = queryImpact(extended, "n_a", { maxDepth: 4, maxRelations: 20 });
    expect(impact.items.find((item) => item.nodeId === "n_b")?.distance).toBe(1);
    expect(impact.items.some((item) => item.nodeId === "n_c")).toBe(true);
  });

  it("labels reverse impact and test suggestions without asserting execution or breakage", () => {
    const extended = graph(
      [
        ...nodes,
        node("test-file", "file", "a", { role: "test", label: "af.test.ts" }),
        node("test-file-2", "file", "a", { role: "test", label: "another.test.ts" }),
      ],
      [
        ...relations,
        relation("consumer", "b", "a", "call"),
        relation("test-link", "test-file", "a", "import"),
      ],
    );
    const answer = queryImpact(extended, "n_a");
    expect(answer.items.find((item) => item.nodeId === "n_b")?.distance).toBe(1);
    expect(
      answer.tests.some((item) => item.nodeId === "n_test-file" && item.kind === "linked"),
    ).toBe(true);
    expect(
      answer.tests.some((item) => item.nodeId === "n_test-file-2" && item.kind === "suggestion"),
    ).toBe(true);
    expect(answer.tests.find((item) => item.nodeId === "n_test-file-2")?.reason).toMatch(
      /no test link/i,
    );
    expect(JSON.stringify(answer)).not.toMatch(/pass|breakage/i);
  });
  it("conserves directed membership at each scope and filters before grouping", () => {
    const g = graph(nodes, relations);
    const projection = buildProjection(g, { scopeId: "n_a", mode: "systems" });
    expect(projection.nodes.map((item) => item.id)).toContain("n_b");
    expect(
      projection.bundles
        .map((item) => item.relationIds)
        .flat()
        .sort(),
    ).toEqual(["r_in", "r_internal", "r_out", "r_reverse"]);
    expect(projection.internalRelationIds).toEqual(["r_self"]);
    const filtered = buildProjection(g, { scopeId: "n_a", mode: "systems", roles: ["production"] });
    expect(filtered.bundles.flatMap((item) => item.relationIds).sort()).toEqual(["r_in", "r_out"]);
    expect(filtered.internalRelationIds).toEqual(["r_self"]);
    expect(projection.bundles[0]?.relationCount).toBe(1);
  });

  it("keeps strict service edges, immediate two-way leaf totals, and self references", () => {
    const g = graph(nodes, relations);
    const services = buildProjection(g, { scopeId: "n_root", mode: "systems", servicesOnly: true });
    expect(services.bundles.flatMap((item) => item.relationIds).sort()).toEqual(["r_in", "r_out"]);
    expect(services.hiddenNonServiceCount).toBe(2);
    const leaf = buildLeafSummary(g, "n_af");
    expect(leaf.uses.map((item) => item.id)).toContain("r_out");
    expect(leaf.usedBy.map((item) => item.id)).toContain("r_in");
    expect(buildLeafSummary(g, "n_leaf").self.map((item) => item.id)).toEqual(["r_self"]);
  });

  it("supports package projection and a stable paged descendant index", () => {
    const g = graph(nodes, relations);
    expect(
      buildProjection(g, { scopeId: "n_root", mode: "packages" }).nodes.map((item) => item.id),
    ).toEqual(["n_one", "n_two"]);
    const first = buildFileIndex(g, { scopeId: "n_root", pageSize: 1 });
    const second = buildFileIndex(g, { scopeId: "n_root", pageSize: 1, cursor: first.nextCursor });
    expect(first.items).toHaveLength(1);
    expect(second.items).toHaveLength(1);
    expect(new Set([...first.items, ...second.items].map((item) => item.id)).size).toBe(2);
    expect(() =>
      buildFileIndex(g, {
        scopeId: "n_root",
        pageSize: 1,
        cursor: first.nextCursor,
        roles: ["test"],
      }),
    ).toThrow(/cursor/i);
  });

  it("maps capped owners into a visible overflow group without losing bundle membership", () => {
    const g = graph(nodes, relations);
    const projection = buildProjection(g, { scopeId: "n_root", mode: "systems", maxNodes: 1 });
    const nodeIds = new Set(projection.nodes.map((item) => item.id));
    expect(projection.nodes.find((item) => item.synthetic === "overflow")?.memberIds).toContain(
      "n_b",
    );
    expect(
      projection.bundles.every((item) => nodeIds.has(item.fromId) && nodeIds.has(item.toId)),
    ).toBe(true);
    expect(projection.bundles.flatMap((item) => item.relationIds).sort()).toEqual([
      "r_in",
      "r_out",
    ]);
  });

  it("counts projection overflow and keeps withheld relation IDs drillable", () => {
    const g = graph(nodes, relations);
    const projection = buildProjection(g, { scopeId: "n_root", mode: "systems", maxRelations: 1 });
    const visible = projection.bundles.flatMap((item) => item.relationIds);
    expect(projection.overflowCount).toBeGreaterThan(0);
    expect(
      [...visible, ...projection.overflowRelationIds, ...projection.internalRelationIds].sort(),
    ).toEqual(relations.map((item) => item.id).sort());
    const detail = resolveConnectionDetail(g, projection, projection.overflowGroupId!, {
      pageSize: 1,
    });
    expect(detail.total).toBe(projection.overflowCount);
  });

  it("preserves every repeated relation through bounded detail pages and rejects stale cursors", () => {
    const g = graph(nodes, [...relations, relation("out2", "af", "bf", "call", "handle")]);
    const projection = buildProjection(g, { scopeId: "n_a", mode: "systems" });
    const bundle = projection.bundles.find(
      (item) => item.fromId === "n_af" && item.toId === "n_b",
    )!;
    expect(bundle.relationCount).toBe(2);
    const page = resolveConnectionDetail(g, projection, bundle.id, { pageSize: 1 });
    expect(page.items).toHaveLength(1);
    expect(page.total).toBe(2);
    expect(page.nextCursor).toBeDefined();
    expect(
      resolveConnectionDetail(g, projection, bundle.id, { pageSize: 1, cursor: page.nextCursor })
        .items,
    ).toHaveLength(1);
    expect(() =>
      resolveConnectionDetail(g, projection, bundle.id, { cursor: "stale-cursor" }),
    ).toThrow(/cursor/i);
  });

  it("separates removed-history paging and validates synthetic membership", () => {
    const g = graph(nodes, relations);
    expect(() => validateTransientMembers(g, "n_a", ["n_af", "n_af"])).toThrow(/duplicate/i);
    expect(() => validateTransientMembers(g, "n_a", ["n_bf"])).toThrow(/scope/i);
    const first = buildRemovedHistory(
      [
        {
          id: "n_af",
          kind: "node",
          removedAtGraph: "g1",
          lastKnown: node("af", "file", "a", { label: "af.ts" }),
        },
        { id: "r_out", kind: "relation", removedAtGraph: "g1" },
      ],
      undefined,
      1,
    );
    expect(first.items).toHaveLength(1);
    expect(first.total).toBe(2);
    expect(first.items[0]?.lastKnown).toMatchObject({ label: "af.ts", parent: "n_a" });
    expect(
      buildRemovedHistory(
        [
          {
            id: "n_af",
            kind: "node",
            removedAtGraph: "g1",
            lastKnown: node("af", "file", "a", { label: "af.ts" }),
          },
          { id: "r_out", kind: "relation", removedAtGraph: "g1" },
        ],
        first.nextCursor,
        1,
      ).items,
    ).toHaveLength(1);
  });

  it("binds detail cursors and transient group membership to the exact projection", () => {
    const g = graph(nodes, relations);
    const projection = buildProjection(g, { scopeId: "n_a", mode: "systems" });
    const bundle = projection.bundles.find((item) => item.fromId === "n_af" && item.toId === "n_b");
    expect(bundle).toBeDefined();
    const detail = resolveConnectionDetail(g, projection, bundle!.id, { pageSize: 1 });
    expect(detail.items.map((item) => item.id)).toEqual(["r_out"]);
    expect(() =>
      resolveConnectionDetail(
        g,
        buildProjection(g, { scopeId: "n_b", mode: "systems" }),
        bundle!.id,
      ),
    ).toThrow(/projection/i);
  });
});
