import { describe, expect, it } from "vitest";
import { clearSyntaxFactsCache, paint, paintWithAdapters } from "./engine.js";
import { javascriptAdapter } from "./extract/javascript.js";
import type { ScanPolicy, VirtualSource } from "./contracts.js";

const policy: ScanPolicy = {
  maxFiles: 100,
  maxBytes: 1_000_000,
  maxFileBytes: 100_000,
  includeExtensions: [
    ".json",
    ".ts",
    ".tsx",
    ".js",
    ".jsx",
    ".mjs",
    ".cjs",
    ".mts",
    ".cts",
    ".py",
    ".c",
  ],
  excludedPrefixes: [],
};

function source(files: Record<string, string>): VirtualSource {
  const entries = Object.entries(files).map(([path, text]) => ({
    path,
    size: Buffer.byteLength(text),
  }));
  return {
    async *entries() {
      yield* entries;
    },
    async read(entry) {
      return new TextEncoder().encode(files[entry.path]);
    },
  };
}

const options = () => ({ policy, signal: new AbortController().signal });

describe("P04 syntax extraction and ownership", () => {
  it.each([".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".mts", ".cts"])(
    "parses supported source variant %s with the extension-specific mode",
    (extension) => {
      expect(
        javascriptAdapter.parse(`src/file${extension}`, "export const value = 1;").diagnostics,
      ).toEqual([]);
    },
  );
  it("keeps UI and CLI ownership distinct, resolves aliases, JS extensions and type-only imports", async () => {
    const result = await paint(
      source({
        "package.json": JSON.stringify({ name: "root-app", workspaces: ["packages/*"] }),
        "packages/facedisk/package.json": JSON.stringify({
          name: "@boof/facedisk",
          exports: { "./cli/*.js": "./cli/*.js" },
        }),
        "packages/facedisk/ui/tsconfig.json": JSON.stringify({
          extends: "../../../tsconfig.base.json",
        }),
        "tsconfig.base.json":
          '{ // shared aliases\n "compilerOptions": { "paths": { "@/*": ["packages/facedisk/ui/src/*"] }, }, }',
        "packages/facedisk/ui/src/app.ts":
          'import type { Shape } from "./types.js"; import { api } from "@/api"; api.run(); void import("./lazy.js");',
        "packages/facedisk/ui/src/lazy.ts": "export const lazy = true;",
        "packages/facedisk/ui/src/app.test.ts": "export const testFixture = true;",
        "packages/facedisk/ui/src/api.ts": "export const api = { run() {} };",
        "packages/facedisk/ui/src/types.ts": "export interface Shape { ok: boolean }",
        "packages/facedisk/cli/main.ts": 'import { run } from "@boof/facedisk/cli/task.js"; run();',
        "packages/facedisk/cli/task.ts": "export function run() {}",
      }),
      options(),
    );

    const paths = new Map(result.graph.nodes.map((node) => [node.label, node]));
    const ui = result.graph.nodes.find((node) => node.kind === "system" && node.label === "UI");
    const cli = result.graph.nodes.find((node) => node.kind === "system" && node.label === "CLI");
    expect(ui).toBeDefined();
    expect(cli).toBeDefined();
    expect(ui?.id).not.toBe(cli?.id);
    expect(result.graph.relations.some((relation) => relation.kind === "import-type")).toBe(true);
    expect(result.graph.relations.some((relation) => relation.kind === "import")).toBe(true);
    expect(
      result.graph.relations.some(
        (relation) => relation.kind === "import" && relation.operationKey === "./lazy.js",
      ),
    ).toBe(true);
    expect(result.graph.nodes.find((node) => node.label === "app.test.ts")?.role).toBe("test");
    expect(
      result.graph.relations.some(
        (relation) => relation.kind === "call" && relation.operationKey === "api.run",
      ),
    ).toBe(true);
    expect([...paths.values()].some((node) => node.label === "task.ts")).toBe(true);
  });

  it("classifies code services independently and keeps duplicate workspace names path-qualified", async () => {
    const result = await paint(
      source({
        "package.json": JSON.stringify({ name: "root", workspaces: ["a", "b"] }),
        "a/package.json": JSON.stringify({ name: "same" }),
        "b/package.json": JSON.stringify({ name: "same" }),
        "a/src/UserService.ts": "export class UserService {}",
        "b/src/services/queue.ts": "export function queue() {}",
        "b/src/microservices/helper.ts": "export function help() {}",
      }),
      options(),
    );
    const serviceFiles = result.graph.nodes.filter(
      (node) => node.kind === "file" && node.codeRole === "service",
    );
    expect(serviceFiles.map((node) => node.label).sort()).toEqual(["UserService.ts", "queue.ts"]);
    expect(
      result.graph.nodes.filter((node) => node.kind === "package" && node.label === "same"),
    ).toHaveLength(2);
    expect(new Set(result.graph.nodes.map((node) => node.id)).size).toBe(result.graph.nodes.length);
  });

  it("discovers nested literal workspaces and honors root workspace exclusions", async () => {
    const result = await paint(
      source({
        "package.json": JSON.stringify({ workspaces: ["packages/*", "!packages/ignored"] }),
        "packages/core/package.json": JSON.stringify({ name: "@x/core", workspaces: ["nested/*"] }),
        "packages/core/nested/plugin/package.json": JSON.stringify({ name: "@x/plugin" }),
        "packages/ignored/package.json": JSON.stringify({ name: "@x/ignored" }),
        "packages/core/src/index.ts": "export const core = true;",
        "packages/core/nested/plugin/src/index.ts": "export const plugin = true;",
        "packages/ignored/src/index.ts": "export const ignored = true;",
      }),
      options(),
    );
    expect(
      result.graph.nodes
        .filter((node) => node.kind === "package")
        .map((node) => node.label)
        .sort(),
    ).toEqual(["@x/core", "@x/plugin"]);
    expect(
      result.graph.nodes.some(
        (node) => node.label === "index.ts" && node.packageKey?.includes("ignored"),
      ),
    ).toBe(false);
  });

  it("fails closed on syntax diagnostics and records unsupported language inventory", async () => {
    const result = await paint(
      source({
        "package.json": JSON.stringify({ name: "solo" }),
        "src/bad.ts": "export const = ;",
        "src/dynamic.ts": 'const target = "./x"; void import(target); require(target);',
        "src/foreign.py": "import os\n",
        "src/foreign.c": "int main() { return 0; }",
      }),
      options(),
    );
    expect(result.graph.nodes.some((node) => node.label === "bad.ts")).toBe(true);
    expect(result.graph.relations).toHaveLength(0);
    expect(result.graph.coverage.files.failed).toBe(1);
    expect(result.graph.coverage.files.unsupported).toBe(2);
    expect(
      result.graph.nodes.some((node) => node.kind === "file" && node.label === "foreign.py"),
    ).toBe(true);
    expect(result.graph.coverage.unresolved.some((item) => item.rule.includes("syntax"))).toBe(
      true,
    );
    expect(result.graph.coverage.unresolved).toContainEqual(
      expect.objectContaining({
        rule: "syntax:dynamic-import",
        reason: "computed-specifier",
        count: 1,
      }),
    );
    expect(result.graph.coverage.unresolved).toContainEqual(
      expect.objectContaining({ rule: "syntax:require", reason: "computed-specifier", count: 1 }),
    );
  });

  it("reports local manifest pairs separately from import edges", async () => {
    const result = await paint(
      source({
        "package.json": JSON.stringify({ name: "root", workspaces: ["packages/*"] }),
        "packages/a/package.json": JSON.stringify({
          name: "@x/a",
          dependencies: { "@x/b": "1" },
          devDependencies: { "@x/c": "1" },
        }),
        "packages/b/package.json": JSON.stringify({ name: "@x/b" }),
        "packages/c/package.json": JSON.stringify({ name: "@x/c" }),
        "packages/a/src/index.ts": 'import { b } from "@x/b"; export { b };',
        "packages/b/src/index.ts": "export const b = 1;",
      }),
      options(),
    );
    const declared = result.graph.relations.filter(
      (relation) => relation.kind === "package-dependency",
    );
    expect(declared).toHaveLength(2);
    expect(declared.map((relation) => relation.operationKey).sort()).toEqual([
      "dependencies",
      "devDependencies",
    ]);
    expect(result.graph.relations.some((relation) => relation.kind === "import")).toBe(true);
  });

  it("applies literal service overrides while preserving file identity", async () => {
    const files = {
      ".boof/painter.json": JSON.stringify({
        version: 1,
        serviceRules: {
          includeDefaults: false,
          directories: ["handlers"],
          stemSuffixes: ["Gateway"],
          includeFiles: ["src/forced.ts"],
          excludeFiles: ["src/user-service.ts"],
        },
        systems: [
          { key: "app", label: "Application", kind: "app", roots: ["src"], owner: "Platform team" },
        ],
      }),
      "src/user-service.ts": "export function user() {}",
      "src/handlers/queue.ts": "export function queue() {}",
      "src/httpGateway.ts": "export function gateway() {}",
      "src/forced.ts": "export function forced() {}",
      "src/ordinary.ts": "export function ordinary() {}",
    };
    const before = await paint(
      source({ "src/user-service.ts": "export function user() {}" }),
      options(),
    );
    const result = await paint(source(files), options());
    const codeRoles = new Map(
      result.graph.nodes
        .filter((node) => node.kind === "file")
        .map((node) => [node.label, node.codeRole]),
    );
    expect(codeRoles.get("user-service.ts")).toBe("module");
    expect(codeRoles.get("queue.ts")).toBe("service");
    expect(codeRoles.get("httpGateway.ts")).toBe("service");
    expect(codeRoles.get("forced.ts")).toBe("service");
    expect(codeRoles.get("ordinary.ts")).toBe("module");
    const app = result.graph.nodes.find(
      (node) => node.kind === "system" && node.label === "Application",
    );
    expect(app?.owner).toMatchObject({ state: "known", value: "Platform team" });
    expect(
      app?.owner?.state === "known" &&
        app.owner.evidence.every((id) => result.graph.evidence.some((item) => item.id === id)),
    ).toBe(true);
    const oldFile = before.graph.nodes.find((node) => node.kind === "file");
    const currentFile = result.graph.nodes.find(
      (node) => node.kind === "file" && node.label === "user-service.ts",
    );
    expect(currentFile?.id).toBe(oldFile?.id);
  });

  it("uses the common language adapter contract without loading project code", async () => {
    const fake = {
      id: "fake-python",
      version: "test",
      extensions: [".py"],
      parse: () => ({
        imports: [],
        declarations: [{ name: "handler", start: 0, end: 7, exported: true, typeOnly: false }],
        calls: [],
        diagnostics: [],
      }),
    };
    const result = await paintWithAdapters(
      source({ "src/entry.py": "def handler(): pass\n" }),
      options(),
      [fake],
    );
    expect(result.graph.coverage.files.parsed).toBe(1);
    expect(result.graph.coverage.files.unsupported).toBe(0);
    expect(
      result.graph.nodes.some((node) => node.label === "handler" && node.kind === "operation"),
    ).toBe(true);
  });

  it("keeps ambiguous package bindings unresolved and does not choose a duplicate workspace by order", async () => {
    const result = await paint(
      source({
        "package.json": JSON.stringify({ name: "root", workspaces: ["packages/*"] }),
        "packages/one/package.json": JSON.stringify({ name: "@x/shared" }),
        "packages/two/package.json": JSON.stringify({ name: "@x/shared" }),
        "app/main.ts": 'import { run } from "@x/shared"; run();',
        "packages/one/src/index.ts": "export function run() {}",
        "packages/two/src/index.ts": "export function run() {}",
      }),
      options(),
    );

    expect(result.graph.relations.filter((relation) => relation.kind === "import")).toHaveLength(0);
    expect(result.graph.coverage.unresolved).toContainEqual(
      expect.objectContaining({
        rule: "resolver:import",
        reason: "ambiguous-package-name",
        count: 1,
      }),
    );
  });

  it("follows named and star barrels to one exported declaration and leaves shadowed members unresolved", async () => {
    const result = await paint(
      source({
        "package.json": JSON.stringify({ name: "root" }),
        "src/main.ts":
          'import { run } from "./barrel.js"; run(); import * as api from "./api.js"; api.get(); import { cycle } from "./cycle-a.js"; cycle(); function nested(api: unknown) { api.get(); }',
        "src/barrel.ts": 'export { run as run } from "./impl.js";',
        "src/cycle-a.ts": 'export * from "./cycle-b.js";',
        "src/cycle-b.ts": 'export * from "./cycle-a.js";',
        "src/impl.ts": "export function run() {}",
        "src/api.ts": "export function get() {}",
      }),
      options(),
    );

    const runDeclaration = result.graph.nodes.find(
      (node) => node.kind === "operation" && node.label === "run",
    );
    expect(runDeclaration?.id).toBeDefined();
    expect(
      result.graph.relations.some(
        (relation) => relation.kind === "call" && relation.to === runDeclaration?.id,
      ),
    ).toBe(true);
    expect(
      result.graph.relations.filter(
        (relation) => relation.kind === "call" && relation.operationKey === "api.get",
      ),
    ).toHaveLength(1);
    expect(
      result.graph.coverage.unresolved.some(
        (item) => item.reason === "missing-or-ambiguous-declaration",
      ),
    ).toBe(true);
  });

  it("records configured receiver and resource facts with config evidence", async () => {
    const result = await paint(
      source({
        ".boof/painter.json": JSON.stringify({
          version: 1,
          systems: [{ key: "api", label: "API", kind: "service", roots: ["src"] }],
          receivers: [
            {
              system: "api",
              method: "GET",
              template: "/orders/{id}",
              file: "src/orders.py",
              symbol: "get_order",
            },
          ],
          resources: [
            { system: "api", resource: "project-events", kind: "file", action: "read" },
            { system: "api", resource: "worker-control", kind: "ipc", action: "send" },
          ],
        }),
        "src/orders.py": "def get_order(): pass\n",
      }),
      options(),
    );

    expect(
      result.graph.nodes
        .filter((node) => node.kind === "resource")
        .map((node) => node.label)
        .sort(),
    ).toEqual(["project-events", "worker-control"]);
    expect(result.graph.relations.filter((relation) => relation.kind === "resource")).toHaveLength(
      1,
    );
    expect(result.graph.relations.filter((relation) => relation.kind === "ipc")).toHaveLength(1);
    expect(
      result.graph.relations.every((relation) =>
        relation.evidence.every((id) => result.graph.evidence.some((item) => item.id === id)),
      ),
    ).toBe(true);
  });

  it("matches the F13 package declarations, bin, four default services and three typed service imports", async () => {
    const targets: Record<string, string[]> = {
      "@boof/boof": ["@boof/facedisk", "@boof/heart", "@boof/heart-server", "@boof/runner"],
      "@boof/desktop": ["@boof/boof", "@boof/heart", "@boof/heart-server", "@boof/runner"],
      "@boof/facedisk": ["@boof/heart", "@boof/heart-server"],
      "@boof/gateway": ["@boof/heart"],
      "@boof/heart": [],
      "@boof/heart-server": ["@boof/heart", "@boof/owlish", "@boof/runner"],
      "@boof/owlish": ["@boof/gateway", "@boof/heart"],
      "@boof/runner": ["@boof/heart", "@boof/owlish"],
    };
    const files: Record<string, string> = {
      "package.json": JSON.stringify({ workspaces: ["packages/*", "bin"] }),
    };
    for (const [name, dependencies] of Object.entries(targets)) {
      const directory = name === "@boof/boof" ? "bin" : `packages/${name.slice("@boof/".length)}`;
      files[`${directory}/package.json`] = JSON.stringify({
        name,
        dependencies: Object.fromEntries(dependencies.map((target) => [target, "workspace:*"])),
      });
    }
    files["packages/facedisk/ui/src/main.ts"] = "export function app() {}";
    files["packages/facedisk/cli/main.ts"] = "export function cli() {}";
    files["packages/heart-server/src/api/services/doctor.ts"] =
      "export function gitCheck() {} export function poolCheck() {} export function writableDirCheck() {} export interface DoctorCheck {} export interface ToolReadiness {}";
    files["packages/heart-server/src/api/services/plan-service.ts"] =
      'import type { TaskService } from "./service.js"; export class PlanService {}';
    files["packages/heart-server/src/api/services/service.ts"] =
      'import { gitCheck, poolCheck, writableDirCheck, type DoctorCheck, type ToolReadiness } from "./doctor.js"; import { PlanService } from "./plan-service.js"; export class Service {}';
    files["packages/heart-server/src/api/services/model-details.ts"] =
      "export function modelDetails() {}";
    const result = await paint(source(files), options());
    const packages = result.graph.nodes.filter((node) => node.kind === "package");
    expect(packages).toHaveLength(8);
    const declarations = result.graph.relations.filter(
      (relation) => relation.kind === "package-dependency",
    );
    expect(declarations).toHaveLength(18);
    const packageLabels = new Map(packages.map((node) => [node.id, node.label]));
    const actualPairs = declarations
      .map((relation) => `${packageLabels.get(relation.from)}>${packageLabels.get(relation.to)}`)
      .sort();
    const expectedPairs = Object.entries(targets)
      .flatMap(([from, to]) => to.map((target) => `${from}>${target}`))
      .sort();
    expect(actualPairs).toEqual(expectedPairs);
    expect(packages.some((node) => node.packageKey?.startsWith("@boof/boof@bin"))).toBe(true);
    expect(
      result.graph.nodes.filter((node) => node.kind === "file" && node.codeRole === "service"),
    ).toHaveLength(4);
    const imports = result.graph.relations.filter(
      (relation) => relation.kind === "import" || relation.kind === "import-type",
    );
    expect(imports).toHaveLength(7);
    expect(imports.filter((relation) => relation.kind === "import-type")).toHaveLength(3);
    expect(imports.filter((relation) => relation.kind === "import")).toHaveLength(4);
    expect(result.graph.nodes.some((node) => node.kind === "system" && node.label === "UI")).toBe(
      true,
    );
    expect(result.graph.nodes.some((node) => node.kind === "system" && node.label === "CLI")).toBe(
      true,
    );
  });

  it("selects typed and runtime conditional exports independently and rejects unsafe configuration", async () => {
    const result = await paint(
      source({
        "package.json": JSON.stringify({ workspaces: ["packages/*"] }),
        "packages/client/package.json": JSON.stringify({ name: "@x/client" }),
        "packages/lib/package.json": JSON.stringify({
          name: "@x/lib",
          exports: { ".": { types: "./types.d.ts", import: "./esm.js", require: "./cjs.cjs" } },
        }),
        "packages/client/src/main.ts":
          'import type { Shape } from "@x/lib"; import { run } from "@x/lib";',
        "packages/lib/types.d.ts": "export interface Shape { ok: boolean }",
        "packages/lib/esm.ts": "export function run() {}",
        "packages/lib/cjs.cts": "export function run() {}",
      }),
      options(),
    );
    const imports = result.graph.relations.filter(
      (relation) => relation.kind === "import-type" || relation.kind === "import",
    );
    expect(imports).toHaveLength(2);
    expect(imports.map((relation) => relation.kind).sort()).toEqual(["import", "import-type"]);
    expect(
      new Set(
        imports.map(
          (relation) => result.graph.nodes.find((node) => node.id === relation.to)?.parent,
        ),
      ),
    ).toHaveLength(2);

    await expect(
      paint(
        source({
          ".boof/painter.json": JSON.stringify({
            version: 1,
            systems: [],
            bindings: [
              {
                client: "a",
                target: "b",
                origin: "https://user:secret@example.test",
                prefix: "/api",
              },
            ],
          }),
          "src/file.ts": "export {}",
        }),
        options(),
      ),
    ).rejects.toThrow("Invalid Painter binding declaration");
  });

  it("gives global exclusion and explicit file exclusion priority over service inclusion", async () => {
    const result = await paint(
      source({
        ".boof/painter.json": JSON.stringify({
          version: 1,
          serviceRules: {
            includeDefaults: false,
            directories: ["services"],
            stemSuffixes: ["Service"],
            includeFiles: ["src/blockedService.ts", "src/hidden/hiddenService.ts"],
            excludeFiles: ["src/blockedService.ts"],
          },
          exclude: ["src/hidden"],
        }),
        "src/blockedService.ts": "export function blocked() {}",
        "src/allowed/TaskService.ts": "export function task() {}",
        "src/hidden/hiddenService.ts": "export function hidden() {}",
      }),
      options(),
    );
    const files = result.graph.nodes.filter((node) => node.kind === "file");
    expect(files.find((node) => node.label === "blockedService.ts")?.codeRole).toBe("module");
    expect(files.find((node) => node.label === "TaskService.ts")?.codeRole).toBe("service");
    expect(files.some((node) => node.label === "hiddenService.ts")).toBe(false);
  });

  it("infers a nested web application only from a local build root and admitted module HTML", async () => {
    const result = await paint(
      source({
        "package.json": JSON.stringify({ workspaces: ["packages/*"] }),
        "packages/site/package.json": JSON.stringify({
          name: "@x/site",
          scripts: { build: "vite build dashboard" },
          exports: { "./cli/*": "./cli/*.js" },
        }),
        "packages/site/dashboard/index.html":
          '<html><script type="module" src="./main.ts"></script></html>',
        "packages/site/dashboard/main.ts": "export const app = true;",
        "packages/site/cli/main.ts": "export function run() {}",
      }),
      options(),
    );
    const systems = result.graph.nodes.filter((node) => node.kind === "system");
    expect(
      systems.some(
        (node) =>
          node.label === "UI" &&
          node.parent ===
            result.graph.nodes.find((item) => item.kind === "package" && item.label === "@x/site")
              ?.id,
      ),
    ).toBe(true);
    expect(systems.some((node) => node.label === "CLI")).toBe(true);
    expect(
      result.graph.nodes.find((node) => node.label === "main.ts" && node.kind === "file")?.parent,
    ).toBe(systems.find((node) => node.label === "UI")?.id);
  });

  it("resolves one immutable awaited local through an explicit Promise return type", async () => {
    const result = await paint(
      source({
        "package.json": JSON.stringify({ name: "one" }),
        "src/project.ts":
          "export class ProjectService { taskDiff() {} } export function requireProject(): Promise<ProjectService> { throw new Error() } export async function run() { const svc = await requireProject(); svc.taskDiff(); let other = await requireProject(); other.taskDiff(); }",
      }),
      options(),
    );
    const method = result.graph.nodes.find(
      (node) => node.kind === "operation" && node.label === "taskDiff",
    );
    expect(
      result.graph.relations.some(
        (relation) =>
          relation.kind === "call" &&
          relation.to === method?.id &&
          relation.operationKey === "svc.taskDiff",
      ),
    ).toBe(true);
    expect(
      result.graph.relations.some(
        (relation) => relation.kind === "call" && relation.operationKey === "other.taskDiff",
      ),
    ).toBe(false);
    expect(
      result.graph.coverage.unresolved.some((item) => item.reason === "mutable-receiver"),
    ).toBe(true);
    expect(
      result.graph.coverage.unresolved.some(
        (item) => item.reason === "typed-member-target-unresolved",
      ),
    ).toBe(false);
  });

  it("reuses only hash and adapter-matched syntax facts, then relinks to cold-identical bytes", async () => {
    let parses = 0;
    const adapter = {
      id: "fake-ts",
      version: "1",
      extensions: [".ts"],
      parse: (_path: string, text: string) => {
        parses++;
        return {
          imports: [],
          declarations: [
            { name: text.trim(), start: 0, end: text.length, exported: true, typeOnly: false },
          ],
          calls: [],
          diagnostics: [],
        };
      },
    };
    const firstSource = source({ "src/a.ts": "alpha" });
    const cold = await paintWithAdapters(firstSource, options(), [adapter]);
    expect(parses).toBe(1);
    parses = 0;
    const warm = await paintWithAdapters(firstSource, { ...options(), previousFacts: cold.facts }, [
      adapter,
    ]);
    expect(parses).toBe(0);
    expect(warm.digest).toBe(cold.digest);
    const changedSource = source({ "src/a.ts": "bravo" });
    const incremental = await paintWithAdapters(
      changedSource,
      { ...options(), previousFacts: cold.facts },
      [adapter],
    );
    expect(parses).toBe(1);
    const fresh = await paintWithAdapters(changedSource, options(), [adapter]);
    expect(incremental.digest).toBe(fresh.digest);
    expect(incremental.graph).toEqual(fresh.graph);
    const poisoned = structuredClone(cold.facts);
    poisoned.entries["src/a.ts"]!.facts.imports = [
      {
        specifier: "./x",
        start: 0,
        end: 1,
        typeOnly: false,
        bindings: [{ imported: "x", local: "x", typeOnly: "bad" } as never],
      },
    ];
    parses = 0;
    await paintWithAdapters(firstSource, { ...options(), previousFacts: poisoned }, [adapter]);
    expect(parses).toBe(1);
    parses = 0;
    const cleared = await paintWithAdapters(
      firstSource,
      { ...options(), previousFacts: clearSyntaxFactsCache() },
      [adapter],
    );
    expect(parses).toBe(1);
    expect(cleared.graph).toEqual(cold.graph);
  });

  it("reuses AST facts for an appended trivia-only comment and rebuilds byte-identical output", async () => {
    clearSyntaxFactsCache();
    const original = "export const value = 1;\n";
    const cold = await paint(source({ "src/a.ts": original }), options());
    const appended = source({ "src/a.ts": `${original}\n// benchmark-style save\n` });
    const incremental = await paint(appended, { ...options(), previousFacts: cold.facts });
    const rebuilt = await paint(appended, options());
    expect(incremental.serializedGraph).toBe(rebuilt.serializedGraph);
    expect(incremental.digest).toBe(rebuilt.digest);
  });

  it("matches cold output after each F07-style add, change, rename, and removal mutation", async () => {
    const adapter = {
      id: "f07-fake",
      version: "1",
      extensions: [".ts"],
      parse: (_path: string, text: string) => ({
        imports: [],
        declarations: [
          { name: text.trim(), start: 0, end: text.length, exported: true, typeOnly: false },
        ],
        calls: [],
        diagnostics: [],
      }),
    };
    const states: Array<Record<string, string>> = [
      { "src/a.ts": "alpha", "src/b.ts": "bravo" },
      { "src/a.ts": "charlie", "src/b.ts": "bravo" },
      { "src/a.ts": "charlie", "src/b.ts": "bravo", "src/c.ts": "delta" },
      { "src/a.ts": "charlie", "src/c.ts": "bravo", "src/d.ts": "delta" },
      { "src/a.ts": "charlie", "src/d.ts": "delta" },
    ];
    let previousFacts: import("./contracts.js").SyntaxFactsCache | undefined;
    for (const files of states) {
      const incremental = await paintWithAdapters(
        source(files),
        { ...options(), ...(previousFacts ? { previousFacts } : {}) },
        [adapter],
      );
      const cold = await paintWithAdapters(source(files), options(), [adapter]);
      expect(incremental.graph).toEqual(cold.graph);
      expect(incremental.digest).toBe(cold.digest);
      previousFacts = incremental.facts;
    }
  });

  it("matches cold digests after a seeded sequence of random fixture edits", async () => {
    let seed = 0x8badf00d;
    const next = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed;
    };
    let files: Record<string, string> = {
      "src/a.ts": 'import { b } from "./b.js"; export const a = b();',
      "src/b.ts": "export function b() { return 1; }",
      "src/c.ts": "export const c = 3;",
      "src/d.ts": 'import { c } from "./c.js"; export const d = c;',
    };
    let previousFacts: import("./contracts.js").SyntaxFactsCache | undefined;
    for (let round = 0; round < 32; round += 1) {
      const keys = Object.keys(files).sort();
      const action = next() % 3;
      const selected = keys[next() % keys.length];
      if (action === 0 && selected) files[selected] += `\n// seeded edit ${next()}`;
      else if (action === 1 && keys.length > 2 && selected) delete files[selected];
      else files[`src/new-${round}.ts`] = `export const value${round} = ${next()};`;

      const incremental = await paint(source(files), {
        ...options(),
        ...(previousFacts ? { previousFacts } : {}),
      });
      const full = await paint(source(files), options());
      expect(incremental.digest).toBe(full.digest);
      expect(incremental.graph).toEqual(full.graph);
      expect(JSON.stringify(incremental.graph)).toBe(JSON.stringify(full.graph));
      previousFacts = incremental.facts;
    }
  });

  it("keeps full-rebuild parity across config edits, rename and invalid source", async () => {
    let files: Record<string, string> = {
      "package.json": JSON.stringify({ name: "fixture", workspaces: ["packages/*"] }),
      "tsconfig.json": JSON.stringify({
        compilerOptions: { paths: { "@/*": ["src/*"] } },
      }),
      "src/a.ts": 'import { value } from "@/b"; export const result = value;',
      "src/b.ts": "export const value = 1;",
    };
    let previousFacts: import("./contracts.js").SyntaxFactsCache | undefined;
    const states: Array<(current: Record<string, string>) => Record<string, string>> = [
      (current: Record<string, string>) => ({
        ...current,
        "src/c.ts": "export const value = 2;",
      }),
      (current: Record<string, string>) => {
        const next: Record<string, string> = {
          ...current,
          "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@/*": ["src/c/*"] } } }),
        };
        next["src/c/value.ts"] = "export const value = 3;";
        delete next["src/c.ts"];
        return next;
      },
      (current: Record<string, string>) => {
        const next: Record<string, string> = {
          ...current,
          "package.json": JSON.stringify({ name: "fixture-renamed", workspaces: ["modules/*"] }),
        };
        next["src/c/renamed.ts"] = next["src/c/value.ts"]!;
        delete next["src/c/value.ts"];
        return next;
      },
    ];
    for (const update of states) {
      files = update(files);
      const incremental = await paint(source(files), {
        ...options(),
        ...(previousFacts ? { previousFacts } : {}),
      });
      const full = await paint(source(files), options());
      expect(incremental.graph).toEqual(full.graph);
      expect(incremental.digest).toBe(full.digest);
      expect(JSON.stringify(incremental.graph)).toBe(JSON.stringify(full.graph));
      previousFacts = incremental.facts;
    }
    const invalid: VirtualSource = {
      ...source(files),
      async read(entry) {
        return entry.path === "src/c/renamed.ts"
          ? new Uint8Array([0xff, 0xfe])
          : new TextEncoder().encode(files[entry.path]);
      },
    };
    await expect(paint(invalid, { ...options(), previousFacts })).rejects.toThrow();
    await expect(paint(invalid, options())).rejects.toThrow();
  });

  it("invalidates a cached re-export answer when an unchanged importer target changes", async () => {
    let files: Record<string, string> = {
      "src/consumer.ts":
        'import { publicValue } from "./barrel.js"; export const result = publicValue;',
      "src/barrel.ts": 'export { value as publicValue } from "./target.js";',
      "src/target.ts": "export const value = 1;",
    };
    const first = await paint(source(files), options());
    files = { ...files, "src/target.ts": "export const replacement = 2;" };
    const incremental = await paint(source(files), {
      ...options(),
      previousFacts: first.facts,
    });
    const clean = await paint(source(files), options());
    expect(incremental.digest).toBe(clean.digest);
    expect(JSON.stringify(incremental.graph)).toBe(JSON.stringify(clean.graph));
  });

  it("relinks a dependent when an imported file is deleted", async () => {
    let files: Record<string, string> = {
      "src/consumer.ts": 'import { value } from "./target.js"; export const result = value;',
      "src/target.ts": "export const value = 1;",
    };
    const first = await paint(source(files), options());
    delete files["src/target.ts"];
    const incremental = await paint(source(files), {
      ...options(),
      previousFacts: first.facts,
    });
    const clean = await paint(source(files), options());
    expect(incremental.digest).toBe(clean.digest);
    expect(JSON.stringify(incremental.graph)).toBe(JSON.stringify(clean.graph));
  });

  it("matches serialized clean output through seeded resolver and source mutations", async () => {
    let seed = 0x16c0ffee;
    const next = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed;
    };
    let files: Record<string, string> = {
      "package.json": JSON.stringify({ name: "seeded", workspaces: ["packages/*"] }),
      "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@/*": ["src/*"] } } }),
      "src/consumer.ts": 'import { value } from "@/target"; export const result = value;',
      "src/target.ts": "export const value = 1;",
      "src/other.ts": 'import { result } from "./consumer.js"; export const copy = result;',
    };
    let previousFacts: import("./contracts.js").SyntaxFactsCache | undefined;
    const compare = async () => {
      const incremental = await paint(source(files), {
        ...options(),
        ...(previousFacts ? { previousFacts } : {}),
      });
      const clean = await paint(source(files), options());
      expect(JSON.stringify(incremental.graph)).toBe(JSON.stringify(clean.graph));
      previousFacts = incremental.facts;
    };
    await compare();
    for (let round = 0; round < 24; round += 1) {
      switch (next() % 7) {
        case 0:
          files["src/target.ts"] = `export const value = ${next()};`;
          break;
        case 1:
          files[`src/new-${round}.ts`] = `export const added${round} = ${next()};`;
          break;
        case 2: {
          const removable = Object.keys(files).find((path) => path.startsWith("src/new-"));
          if (removable) delete files[removable];
          else delete files["src/other.ts"];
          break;
        }
        case 3:
          if (files["src/other.ts"]) {
            files["src/renamed.ts"] = files["src/other.ts"]!;
            delete files["src/other.ts"];
          }
          break;
        case 4:
          files["package.json"] = JSON.stringify({
            name: `seeded-${round}`,
            workspaces: ["packages/*"],
          });
          break;
        case 5:
          files["tsconfig.json"] = JSON.stringify({
            compilerOptions: { paths: { "@/*": [round % 2 ? "src/*" : "missing/*"] } },
          });
          break;
        case 6:
          files["src/invalid.ts"] = "export const = ;";
          break;
      }
      await compare();
    }
  });

  describe("generic HTTP relations", () => {
    const pair = {
      "web/client.ts":
        'export const load = (id: string) => fetch(`/api/billing/invoices/${id}`, { method: "POST" });\n',
      "svc/invoices.ts":
        'import { Hono } from "hono";\nexport const invoices = new Hono();\ninvoices.post("/invoices/:invoiceId", (c) => c.json({}));\n',
      "svc/app.ts":
        'import { Hono } from "hono";\nimport { invoices } from "./invoices.js";\nconst app = new Hono();\napp.route("/api/billing", invoices);\nexport default app;\n',
    };
    const http = (graph: { relations: Array<{ kind: string }> }) =>
      graph.relations.filter((relation) => relation.kind === "http");

    it("publishes a matched relation with caller, receiver, route and mount evidence for any registered files", async () => {
      const result = await paint(source(pair), options());
      const [relation] = http(result.graph) as typeof result.graph.relations;
      expect(relation).toMatchObject({
        operationKey: "POST /api/billing/invoices/{}",
        basis: "matched",
      });
      const rules = relation!.evidence.map(
        (id) => result.graph.evidence.find((item) => item.id === id)!.rule,
      );
      expect(rules).toEqual(
        expect.arrayContaining([
          "http:fetch-client",
          "http:route-handler",
          "http:route",
          "http:app-root",
        ]),
      );
      const roles = new Set(
        relation!.evidence.map((id) => result.graph.evidence.find((item) => item.id === id)!.role),
      );
      expect(roles).toEqual(new Set(["caller", "receiver", "binding"]));
    });

    it("emits no relation and reports a gap for a wrong method or wrong mount", async () => {
      for (const changed of [
        { "web/client.ts": pair["web/client.ts"].replace("POST", "DELETE") },
        { "svc/app.ts": pair["svc/app.ts"].replace("/api/billing", "/api/payments") },
      ]) {
        const result = await paint(source({ ...pair, ...changed }), options());
        expect(http(result.graph)).toEqual([]);
        expect(result.graph.coverage.unresolved).toContainEqual({
          rule: "http:fetch-hono",
          reason: "no-matching-route",
          count: 1,
        });
      }
    });
  });
});
