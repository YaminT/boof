import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { cpus } from "node:os";
import { performance } from "node:perf_hooks";
import { Worker } from "node:worker_threads";
import { setFlagsFromString } from "node:v8";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import ts from "painter-typescript";
import type {
  EvidenceFact,
  EvidenceGraphV2,
  NodeFact,
  NodeId,
  RelationFact,
  RelationId,
  EvidenceId,
  PaintOptions,
  ScanResult,
  VirtualSource,
  SyntaxFactsCache,
  WorkerParseResponse,
} from "./contracts.js";
import {
  captureSource,
  clearDirectoryCaptureCache,
  directorySource,
  type CapturedFile,
} from "./source/directory.js";
import { javascriptAdapter } from "./extract/javascript.js";
import { clearPainterWorkerCaches } from "./worker-client.js";
import {
  analyzeChannels,
  bindObservationEvidence,
  channelCandidatePaths,
  channelResourceId,
  unresolvedChannelFacts,
} from "./adapters/channels.js";
import { boofTaskDiffAdapter, type HttpAdapter } from "./adapters/http/boof-task-diff.js";
import { joinFetchHono } from "./adapters/http/fetch-hono.js";

const HTTP_ADAPTERS: readonly HttpAdapter[] = [boofTaskDiffAdapter];
const recentResults = new Map<string, ScanResult>();
const decodedSourceCache = new Map<string, { text: string; bytes: number }>();
let decodedSourceBytes = 0;
const MAX_DECODED_SOURCE_BYTES = 32 * 1024 * 1024;
const trustedWorkerFacts = new WeakSet<SyntaxFactsCache>();

/** Mark an engine-produced facts object private to the persistent worker cache. */
export function trustWorkerSyntaxFacts(facts: SyntaxFactsCache): void {
  trustedWorkerFacts.add(facts);
}
const channelAnalysisMemo = new Map<
  string,
  {
    unresolved: ReturnType<typeof unresolvedChannelFacts>;
    observations: ReturnType<typeof analyzeChannels>;
  }
>();
const fetchHonoMemo = new Map<string, ReturnType<typeof joinFetchHono>>();
// Resolution is a pure function of the accepted path inventory, package manifests,
// tsconfig path maps, and the importing file/specifier. Keep a small cross-paint
// memo so an edit to one source file does not repeat resolution for every other
// unchanged import. The complete input signature is part of every key, so changes
// to package/config/path inventory cannot reuse stale answers.
const resolvedSpecCache = new Map<string, string | null>();
const resolvedExportCache = new Map<
  string,
  {
    signature: string;
    result: { path: string; declaration: ExtractedDeclaration } | undefined;
    dependencies: Array<[string, string]>;
  }
>();
let activeResolutionSignature = "";
import {
  isAdapter,
  type ExtractedDeclaration,
  type LanguageAdapter,
  type SyntaxFacts,
} from "./extract/adapter.js";

type Manifest = {
  name?: string;
  workspaces?: unknown;
  dependencies?: unknown;
  devDependencies?: unknown;
  optionalDependencies?: unknown;
  peerDependencies?: unknown;
  exports?: unknown;
  main?: unknown;
  module?: unknown;
  bin?: unknown;
  scripts?: unknown;
};
type Package = { key: string; name: string; root: string; manifest: Manifest };
type Config = {
  serviceRules: {
    includeDefaults: boolean;
    directories: string[];
    stemSuffixes: string[];
    includeFiles: string[];
    excludeFiles: string[];
  };
  systems: Array<{ key: string; label: string; kind: string; roots: string[]; owner?: string }>;
  bindings: Array<{ client: string; origin: string; prefix: string; target: string }>;
  receivers: Array<{
    system: string;
    method: string;
    template: string;
    file: string;
    symbol: string;
  }>;
  resources: Array<{
    system: string;
    resource: string;
    kind: "file" | "process" | "ipc";
    action: "read" | "write" | "launch" | "send" | "receive";
  }>;
  exclude: string[];
};
const EMPTY_CONFIG: Config = {
  serviceRules: {
    includeDefaults: true,
    directories: [],
    stemSuffixes: [],
    includeFiles: [],
    excludeFiles: [],
  },
  systems: [],
  bindings: [],
  receivers: [],
  resources: [],
  exclude: [],
};
const SOURCE_EXT = new Set([".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".mts", ".cts"]);
const INVENTORY_EXT = new Set([...SOURCE_EXT, ".py", ".c", ".h", ".rs", ".go"]);
const SORT = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const tupleId = <P extends "n" | "r" | "v">(
  prefix: P,
  tuple: unknown,
): P extends "n" ? NodeId : P extends "r" ? RelationId : EvidenceId =>
  `${prefix}_${createHash("sha256").update(JSON.stringify(tuple)).digest("hex").slice(0, 32)}` as P extends "n"
    ? NodeId
    : P extends "r"
      ? RelationId
      : EvidenceId;
function parseJson(file: CapturedFile): unknown {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(file.bytes));
  } catch {
    throw new Error(`Invalid JSON manifest at ${file.path}`);
  }
}
function validPath(value: unknown): value is string {
  return (
    typeof value === "string" &&
    !!value &&
    !value.startsWith("/") &&
    !value.includes("\\") &&
    value.split("/").every((part) => part && part !== "." && part !== "..")
  );
}
function strings(value: unknown, field: string): string[] {
  if (value === undefined) return [];
  if (
    !Array.isArray(value) ||
    value.length > 64 ||
    value.some((entry) => typeof entry !== "string" || !entry.trim())
  )
    throw new Error(`Invalid Painter config field ${field}`);
  return value as string[];
}
function configFor(files: CapturedFile[]): Config {
  const file = files.find((item) => item.path === ".boof/painter.json");
  if (!file) return EMPTY_CONFIG;
  const value = parseJson(file);
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid Painter config object");
  const obj = value as Record<string, unknown>;
  if (
    obj.version !== 1 ||
    Object.keys(obj).some(
      (key) =>
        ![
          "version",
          "serviceRules",
          "systems",
          "bindings",
          "exclude",
          "receivers",
          "resources",
        ].includes(key),
    )
  )
    throw new Error("Invalid Painter config version or unknown field");
  const rules =
    obj.serviceRules === undefined
      ? EMPTY_CONFIG.serviceRules
      : (obj.serviceRules as Record<string, unknown>);
  if (
    !rules ||
    typeof rules !== "object" ||
    Array.isArray(rules) ||
    Object.keys(rules).some(
      (key) =>
        ![
          "includeDefaults",
          "directories",
          "stemSuffixes",
          "includeFiles",
          "excludeFiles",
        ].includes(key),
    )
  )
    throw new Error("Invalid Painter serviceRules");
  if (rules.includeDefaults !== undefined && typeof rules.includeDefaults !== "boolean")
    throw new Error("Invalid Painter config field serviceRules.includeDefaults");
  const dirs = strings(rules.directories, "serviceRules.directories");
  const suffixes = strings(rules.stemSuffixes, "serviceRules.stemSuffixes");
  const includes = strings(rules.includeFiles, "serviceRules.includeFiles");
  const excludes = strings(rules.excludeFiles, "serviceRules.excludeFiles");
  if (dirs.some((name) => name.includes("/") || name === "." || name === ".."))
    throw new Error("Invalid Painter serviceRules directory segment");
  if ([...includes, ...excludes].some((path) => !validPath(path)))
    throw new Error("Invalid Painter config file path");
  if (obj.systems !== undefined && !Array.isArray(obj.systems))
    throw new Error("Invalid Painter config field systems");
  const systems = Array.isArray(obj.systems) ? obj.systems : [];
  if (systems.length > 128) throw new Error("Painter systems limit exceeded");
  const keys = new Set<string>();
  const parsedSystems = systems.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item))
      throw new Error("Invalid Painter system");
    const system = item as Record<string, unknown>;
    if (
      Object.keys(system).some(
        (key) => !["key", "label", "kind", "roots", "owner"].includes(key),
      ) ||
      typeof system.key !== "string" ||
      !/^[a-z0-9][a-z0-9-]{0,63}$/.test(system.key) ||
      typeof system.label !== "string" ||
      system.label.length > 80 ||
      typeof system.kind !== "string" ||
      !["app", "service", "worker", "library", "store", "external"].includes(system.kind)
    )
      throw new Error("Invalid Painter system fields");
    if (keys.has(system.key)) throw new Error("Duplicate Painter system key");
    keys.add(system.key);
    const roots = strings(system.roots, `systems.${system.key}.roots`);
    if (roots.some((path) => !validPath(path))) throw new Error("Invalid Painter system root");
    if (
      system.owner !== undefined &&
      (typeof system.owner !== "string" ||
        system.owner.length > 80 ||
        /[\r\n\0]/.test(system.owner))
    )
      throw new Error("Invalid Painter owner label");
    return {
      key: system.key,
      label: system.label,
      kind: system.kind,
      roots,
      ...(typeof system.owner === "string" ? { owner: system.owner } : {}),
    };
  });
  const excluded = strings(obj.exclude, "exclude");
  if (excluded.some((path) => !validPath(path))) throw new Error("Invalid Painter exclusion");
  const receiverValues = obj.receivers ?? [];
  if (!Array.isArray(receiverValues) || receiverValues.length > 256)
    throw new Error("Invalid Painter config field receivers");
  const receivers = receiverValues.map((item) => {
    if (
      !isRecord(item) ||
      Object.keys(item).some(
        (key) => !["system", "method", "template", "file", "symbol"].includes(key),
      ) ||
      typeof item.system !== "string" ||
      !keys.has(item.system) ||
      typeof item.method !== "string" ||
      !/^[A-Z]{3,10}$/.test(item.method) ||
      typeof item.template !== "string" ||
      item.template.length > 256 ||
      !item.template.startsWith("/") ||
      /[?#\0\r\n]/.test(item.template) ||
      item.template.split("/").includes("..") ||
      item.template.includes("//") ||
      typeof item.file !== "string" ||
      !validPath(item.file) ||
      typeof item.symbol !== "string" ||
      !/^[A-Za-z_$][\w$]{0,127}$/.test(item.symbol)
    )
      throw new Error("Invalid Painter receiver declaration");
    return {
      system: item.system,
      method: item.method,
      template: item.template,
      file: item.file,
      symbol: item.symbol,
    };
  });
  const resourceValues = obj.resources ?? [];
  if (!Array.isArray(resourceValues) || resourceValues.length > 256)
    throw new Error("Invalid Painter config field resources");
  const resources = resourceValues.map((item) => {
    if (
      !isRecord(item) ||
      Object.keys(item).some((key) => !["system", "resource", "kind", "action"].includes(key)) ||
      typeof item.system !== "string" ||
      !keys.has(item.system) ||
      typeof item.resource !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(item.resource) ||
      !["file", "process", "ipc"].includes(String(item.kind)) ||
      !["read", "write", "launch", "send", "receive"].includes(String(item.action))
    )
      throw new Error("Invalid Painter resource declaration");
    const kind = item.kind as "file" | "process" | "ipc";
    const action = item.action as "read" | "write" | "launch" | "send" | "receive";
    if (
      (kind === "file" && !["read", "write"].includes(action)) ||
      (kind === "process" && action !== "launch") ||
      (kind === "ipc" && !["send", "receive"].includes(action))
    )
      throw new Error("Invalid Painter resource action for kind");
    return { system: item.system, resource: item.resource, kind, action };
  });
  const bindingValues = obj.bindings ?? [];
  if (!Array.isArray(bindingValues) || bindingValues.length > 128)
    throw new Error("Invalid Painter config field bindings");
  const bindings = bindingValues.map((item) => {
    if (
      !isRecord(item) ||
      Object.keys(item).some((key) => !["client", "origin", "prefix", "target"].includes(key)) ||
      typeof item.client !== "string" ||
      !keys.has(item.client) ||
      typeof item.target !== "string" ||
      !keys.has(item.target) ||
      typeof item.origin !== "string" ||
      !/^(?:same-origin|[A-Za-z0-9._-]{1,128})$/.test(item.origin) ||
      typeof item.prefix !== "string" ||
      !item.prefix.startsWith("/") ||
      item.prefix.length > 128 ||
      /[?#\0\r\n]/.test(item.prefix) ||
      item.prefix.split("/").includes("..") ||
      item.prefix.startsWith("//")
    )
      throw new Error("Invalid Painter binding declaration");
    return { client: item.client, target: item.target, origin: item.origin, prefix: item.prefix };
  });
  return {
    serviceRules: {
      includeDefaults: rules.includeDefaults !== false,
      directories: dirs,
      stemSuffixes: suffixes,
      includeFiles: includes,
      excludeFiles: excludes,
    },
    systems: parsedSystems,
    bindings,
    receivers,
    resources,
    exclude: excluded,
  };
}
function expandWorkspace(pattern: string, paths: Set<string>): string[] {
  const clean = pattern.replace(/\/$/, "");
  if (!clean || clean.startsWith("!") || clean.includes("**")) return [];
  const roots = [...paths]
    .filter((path) => path.endsWith("/package.json"))
    .map((path) => path.slice(0, -"/package.json".length));
  const parts = clean.split("/");
  if (!parts.some((part) => part.includes("*"))) return roots.includes(clean) ? [clean] : [];
  const matcher = new RegExp(
    `^${parts.map((part) => (part === "*" ? "[^/]+" : part.replace(/[.*+?^${}()|[\\]\\]/g, "\\$&"))).join("/")}$`,
  );
  return roots.filter((root) => matcher.test(root));
}
function packagesFrom(files: CapturedFile[]): Package[] {
  const byPath = new Map(files.map((file) => [file.path, file]));
  const rootFile = byPath.get("package.json");
  const paths = new Set(byPath.keys());
  const root = rootFile ? (parseJson(rootFile) as Manifest) : {};
  const workspacesRaw = root.workspaces;
  const patterns = Array.isArray(workspacesRaw)
    ? workspacesRaw
    : workspacesRaw &&
        typeof workspacesRaw === "object" &&
        Array.isArray((workspacesRaw as { packages?: unknown }).packages)
      ? (workspacesRaw as { packages: unknown[] }).packages
      : [];
  const rootHasWorkspaces =
    Array.isArray(workspacesRaw) ||
    (!!workspacesRaw &&
      typeof workspacesRaw === "object" &&
      Array.isArray((workspacesRaw as { packages?: unknown }).packages));
  const roots = new Set<string>();
  if (rootHasWorkspaces) {
    const positive = patterns.filter(
      (item): item is string => typeof item === "string" && !item.startsWith("!"),
    );
    const negative = patterns
      .filter((item): item is string => typeof item === "string" && item.startsWith("!"))
      .map((item) => item.slice(1));
    for (const pattern of positive)
      for (const item of expandWorkspace(pattern, paths))
        if (
          !negative.some((excluded) =>
            expandWorkspace(excluded, new Set([`${item}/package.json`])).includes(item),
          )
        )
          roots.add(item);
    const visited = new Set<string>();
    for (const dir of roots) {
      const queue = [dir];
      while (queue.length) {
        const parent = queue.shift()!;
        if (visited.has(parent)) continue;
        visited.add(parent);
        const manifestFile = byPath.get(`${parent}/package.json`);
        if (!manifestFile) continue;
        const manifest = parseJson(manifestFile) as Manifest;
        const nestedRaw = manifest.workspaces;
        const nested = Array.isArray(nestedRaw)
          ? nestedRaw
          : nestedRaw &&
              typeof nestedRaw === "object" &&
              Array.isArray((nestedRaw as { packages?: unknown }).packages)
            ? (nestedRaw as { packages: unknown[] }).packages
            : [];
        for (const pattern of nested.filter(
          (item): item is string => typeof item === "string" && !item.startsWith("!"),
        )) {
          const prefixed = `${parent}/${pattern}`;
          for (const item of expandWorkspace(prefixed, paths))
            if (!roots.has(item)) {
              roots.add(item);
              queue.push(item);
            }
        }
      }
    }
  } else {
    roots.add(".");
  }
  const dirs = [...roots].sort(SORT);
  const result: Package[] = [];
  for (const dir of dirs) {
    const manifestFile = byPath.get(`${dir}/package.json`);
    if (!manifestFile) continue;
    const manifest = parseJson(manifestFile) as Manifest;
    const name =
      typeof manifest.name === "string" && manifest.name
        ? manifest.name
        : (dir.split("/").at(-1) ?? dir);
    result.push({ key: `${name}@${dir}`, name, root: dir, manifest });
  }
  if (!result.length)
    result.push({
      key: typeof root.name === "string" ? root.name : "project",
      name: typeof root.name === "string" ? root.name : "project",
      root: ".",
      manifest: root,
    });
  return result;
}
function nearestPackage(path: string, packages: Package[]): Package | undefined {
  return [...packages]
    .filter((pkg) => pkg.root === "." || path.startsWith(`${pkg.root}/`))
    .sort((a, b) => b.root.length - a.root.length)[0];
}
function role(path: string): NodeFact["role"] {
  if (/(^|\/)(__tests__|tests?|spec)\//i.test(path) || /\.(test|spec)\.[^.]+$/i.test(path))
    return "test";
  if (/(^|\/)(fixtures?|examples?)\//i.test(path)) return "example";
  if (/(^|\/)(scripts?|config)\//i.test(path) || /\.(config|setup)\.[^.]+$/i.test(path))
    return "build";
  return "production";
}
function serviceRule(path: string, config: Config): string | undefined {
  if (config.serviceRules.excludeFiles.includes(path)) return undefined;
  if (config.serviceRules.includeFiles.includes(path)) return "config:includeFiles";
  const ext = path.slice(path.lastIndexOf("."));
  const stem = path.slice(0, -ext.length).split("/").at(-1) ?? path;
  if (config.serviceRules.includeDefaults && path.split("/").includes("services"))
    return "service-directory";
  if (
    config.serviceRules.includeDefaults &&
    (stem.endsWith("-service") || stem.endsWith("Service"))
  )
    return "service-stem";
  if (config.serviceRules.directories.some((name) => path.split("/").includes(name)))
    return "config:directory";
  if (config.serviceRules.stemSuffixes.some((suffix) => stem.endsWith(suffix)))
    return "config:stemSuffix";
  return undefined;
}
const lineStartsByHash = new Map<string, number[]>();
function lineStarts(file: CapturedFile, text: string): number[] {
  const cached = lineStartsByHash.get(file.hash);
  if (cached) return cached;
  const starts = [0];
  for (let index = 0; index < text.length; index++)
    if (text.charCodeAt(index) === 10) starts.push(index + 1);
  lineStartsByHash.set(file.hash, starts);
  return starts;
}
function sourcePosition(starts: number[], offset: number): [number, number] {
  let low = 0;
  let high = starts.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (starts[middle]! <= offset) low = middle + 1;
    else high = middle;
  }
  const lineIndex = Math.max(0, low - 1);
  return [lineIndex + 1, offset - starts[lineIndex]! + 1];
}
function span(
  path: string,
  file: CapturedFile,
  text: string,
  start: number,
  end: number,
  role: EvidenceFact["role"],
  rule: string,
  symbol?: string,
): EvidenceFact {
  const starts = lineStarts(file, text);
  const safeStart = Math.max(0, Math.min(start, text.length));
  const safeEnd = Math.max(safeStart, Math.min(end, text.length));
  return {
    id: tupleId("v", [rule, file.hash, path, role, safeStart, safeEnd, symbol ?? null]),
    role,
    path,
    start: sourcePosition(starts, safeStart),
    end: sourcePosition(starts, safeEnd),
    fileHash: file.hash,
    rule,
    ...(symbol ? { symbol } : {}),
  };
}
function candidate(path: string): string[] {
  const dot = path.lastIndexOf(".");
  const ext = dot > path.lastIndexOf("/") ? path.slice(dot) : "";
  const replace: Record<string, string[]> = {
    ".js": [".ts", ".tsx", ".js"],
    ".mjs": [".mts", ".mjs"],
    ".cjs": [".cts", ".cjs"],
  };
  if (replace[ext]) return replace[ext].map((item) => path.slice(0, -ext.length) + item);
  if (ext) return [path];
  return [".ts", ".tsx", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs"]
    .map((item) => path + item)
    .concat(["index.ts", "index.tsx", "index.js", "index.jsx"].map((item) => `${path}/${item}`));
}
function exportTarget(
  value: unknown,
  condition: "types" | "import" | "require",
  depth = 0,
): string | undefined {
  if (depth > 4) return undefined;
  if (typeof value === "string") return value;
  if (!isRecord(value)) return undefined;
  const priority =
    condition === "types"
      ? ["types", "import", "node", "default"]
      : condition === "require"
        ? ["require", "node", "default", "types"]
        : ["types", "import", "node", "default"];
  for (const selectedCondition of priority) {
    if (value[selectedCondition] === undefined) continue;
    const target = exportTarget(value[selectedCondition], condition, depth + 1);
    if (target) return target;
  }
  return undefined;
}
function resolveSpec(
  from: string,
  spec: string,
  files: Map<string, CapturedFile>,
  packages: Package[],
  aliases: Array<{ prefix: string; target: string }>,
  condition: "types" | "import" | "require" = "import",
): string | undefined {
  const cacheKey = `${activeResolutionSignature}\0${from}\0${spec}\0${condition}`;
  if (resolvedSpecCache.has(cacheKey)) return resolvedSpecCache.get(cacheKey) ?? undefined;
  const finish = (value: string | undefined): string | undefined => {
    resolvedSpecCache.set(cacheKey, value ?? null);
    while (resolvedSpecCache.size > 200_000)
      resolvedSpecCache.delete(resolvedSpecCache.keys().next().value!);
    return value;
  };
  let base: string | undefined;
  if (spec.startsWith(".")) base = from.slice(0, from.lastIndexOf("/") + 1) + spec;
  else {
    const alias = aliases
      .filter(
        (item) =>
          spec === item.prefix ||
          spec.startsWith(item.prefix.endsWith("/") ? item.prefix : `${item.prefix}/`),
      )
      .sort((a, b) => b.prefix.length - a.prefix.length)[0];
    if (alias)
      base = `${alias.target}/${spec.slice(alias.prefix.replace(/\*$/, "").length).replace(/^\//, "")}`;
    if (!base) {
      const pkg = [...packages]
        .filter((item) => spec === item.name || spec.startsWith(`${item.name}/`))
        .sort((a, b) => b.name.length - a.name.length)[0];
      if (pkg) {
        const sub = spec === pkg.name ? "" : spec.slice(pkg.name.length + 1);
        let target = sub;
        if (pkg.manifest.exports && typeof pkg.manifest.exports === "object") {
          const exportsMap = pkg.manifest.exports as Record<string, unknown>;
          const key = sub ? `./${sub}` : ".";
          const exact = exportsMap[key];
          const patterns = Object.keys(exportsMap)
            .filter(
              (candidate) =>
                candidate.includes("*") &&
                key.startsWith(candidate.split("*")[0]!) &&
                key.endsWith(candidate.split("*").at(-1)!),
            )
            .sort((a, b) => b.length - a.length || SORT(a, b));
          const pattern = patterns[0];
          const selected =
            exact ??
            (pattern ? exportsMap[pattern] : undefined) ??
            (!Object.keys(exportsMap).some((candidate) => candidate.startsWith(".")) && key === "."
              ? exportsMap
              : undefined);
          const resolvedTarget = exportTarget(selected, condition);
          if (resolvedTarget) {
            const substitution = pattern
              ? key.slice(
                  pattern.indexOf("*") >= 0 ? pattern.indexOf("*") : 0,
                  key.length - (pattern.length - pattern.indexOf("*") - 1),
                )
              : "";
            const resolvedExport = pattern
              ? resolvedTarget.replace("*", substitution)
              : resolvedTarget;
            target = resolvedExport.startsWith("./") ? resolvedExport.slice(2) : resolvedExport;
          } else if (exact !== undefined || pattern || exportsMap["."] !== undefined || key === ".")
            return finish(undefined);
        }
        base = `${pkg.root === "." ? "" : `${pkg.root}/`}${target}`;
        if (!sub && !pkg.manifest.exports)
          base = `${pkg.root === "." ? "" : `${pkg.root}/`}src/index`;
        if (base === "") base = pkg.root === "." ? "index" : `${pkg.root}/index`;
      }
    }
  }
  if (!base) return finish(undefined);
  const normalized = base
    .split("/")
    .reduce<string[]>((parts, segment) => {
      if (!segment || segment === ".") return parts;
      if (segment === "..") parts.pop();
      else parts.push(segment);
      return parts;
    }, [])
    .join("/");
  for (const path of candidate(normalized)) if (files.has(path)) return finish(path);
  return finish(undefined);
}
function aliasPaths(
  path: string,
  files: Map<string, CapturedFile>,
  cache: Map<string, Array<{ prefix: string; target: string }>>,
): Array<{ prefix: string; target: string }> {
  const normalize = (value: string): string | undefined => {
    if (value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value)) return undefined;
    const output: string[] = [];
    for (const part of value.replaceAll("\\", "/").split("/")) {
      if (!part || part === ".") continue;
      if (part === "..") {
        if (!output.length) return undefined;
        output.pop();
      } else output.push(part);
    }
    return output.join("/");
  };
  const parts = path.split("/");
  for (let i = parts.length - 1; i >= 0; i--) {
    const configPath = [...parts.slice(0, i), "tsconfig.json"].join("/");
    const item = files.get(configPath);
    if (!item) continue;
    const cached = cache.get(configPath);
    if (cached) return cached;
    try {
      type ConfigShape = {
        extends?: unknown;
        compilerOptions?: { baseUrl?: unknown; paths?: unknown };
      };
      const chain: Array<{ path: string; value: ConfigShape }> = [];
      const visited = new Set<string>();
      const load = (current: string, depth: number): void => {
        if (depth > 8 || visited.has(current))
          throw new Error("tsconfig extends cycle or depth limit");
        visited.add(current);
        const source = files.get(current);
        if (!source) throw new Error("tsconfig extends is not in the accepted inventory");
        const parsed = ts.parseConfigFileTextToJson(
          current,
          new TextDecoder().decode(source.bytes),
        );
        if (parsed.error || !isRecord(parsed.config)) throw new Error("invalid tsconfig JSONC");
        const value = parsed.config as ConfigShape;
        if (value.extends !== undefined) {
          if (typeof value.extends !== "string" || !value.extends.startsWith("."))
            throw new Error("unsupported tsconfig extends reference");
          const base = normalize(
            `${current.slice(0, current.lastIndexOf("/") + 1)}${value.extends}`,
          );
          if (!base) throw new Error("tsconfig extends escapes inventory root");
          const candidates = base.endsWith(".json")
            ? [base]
            : [`${base}.json`, `${base}/tsconfig.json`];
          const resolved = candidates.find((candidate) => files.has(candidate));
          if (!resolved) throw new Error("tsconfig extends target is missing");
          load(resolved, depth + 1);
        }
        chain.push({ path: current, value });
      };
      load(configPath, 0);
      const merged = new Map<string, { root: string; targets: string[] }>();
      for (const entry of chain) {
        const compiler = entry.value.compilerOptions;
        if (!compiler || compiler.paths === undefined) continue;
        if (!isRecord(compiler.paths)) throw new Error("invalid tsconfig paths map");
        const directory = entry.path.includes("/")
          ? entry.path.slice(0, entry.path.lastIndexOf("/"))
          : "";
        const root =
          typeof compiler.baseUrl === "string"
            ? normalize(`${directory}/${compiler.baseUrl}`)
            : directory;
        if (root === undefined) throw new Error("tsconfig baseUrl escapes inventory root");
        for (const [prefix, targets] of Object.entries(compiler.paths)) {
          if (
            !prefix ||
            !Array.isArray(targets) ||
            targets.length > 8 ||
            targets.some((target) => typeof target !== "string")
          )
            throw new Error("invalid tsconfig paths entry");
          merged.set(prefix, { root, targets: targets as string[] });
        }
      }
      const aliases = [...merged].flatMap(([prefix, value]) =>
        value.targets.map((target) => {
          const targetRoot = value.root
            ? `${value.root}/${target.replace(/\*$/, "")}`
            : target.replace(/\*$/, "");
          const resolved = normalize(targetRoot);
          if (!resolved) throw new Error("tsconfig path target escapes inventory root");
          return { prefix: prefix.replace(/\*$/, ""), target: resolved };
        }),
      );
      cache.set(configPath, aliases);
      return aliases;
    } catch {
      cache.set(configPath, []);
      return [];
    }
  }
  return [];
}
function resolveExport(
  path: string,
  name: string,
  parsedFacts: Map<string, SyntaxFacts>,
  files: Map<string, CapturedFile>,
  packages: Package[],
  aliases: Array<{ prefix: string; target: string }>,
  visited = new Set<string>(),
): { path: string; declaration: ExtractedDeclaration } | undefined {
  const key = `${path}\0${name}`;
  if (visited.has(key)) return undefined;
  const cached = resolvedExportCache.get(key);
  if (
    cached?.signature === activeResolutionSignature &&
    cached.dependencies.every(([dependency, hash]) => files.get(dependency)?.hash === hash)
  ) {
    for (const [dependency] of cached.dependencies) visited.add(`${dependency}\0*`);
    return cached.result;
  }
  const visitedBefore = new Set(visited);
  visited.add(key);
  const facts = parsedFacts.get(path);
  if (!facts) return undefined;
  const direct = facts.declarations.filter((item) => item.name === name && item.exported);
  if (direct.length === 1) {
    const result = { path, declaration: direct[0]! };
    resolvedExportCache.set(key, {
      signature: activeResolutionSignature,
      result,
      dependencies: [[path, files.get(path)?.hash ?? ""]],
    });
    return result;
  }
  if (direct.length > 1) return undefined;
  const matches = facts.imports.flatMap((item) => {
    if (!item.reExport) return [];
    const binding = item.bindings.find((candidate) => candidate.local === name);
    const exportedName =
      binding?.imported ??
      (item.bindings.some((candidate) => candidate.imported === "*") ? name : undefined);
    if (!exportedName) return [];
    const target = resolveSpec(
      path,
      item.specifier,
      files,
      packages,
      aliases,
      item.typeOnly ? "types" : (item.condition ?? "import"),
    );
    return target ? [{ target, exportedName }] : [];
  });
  if (matches.length !== 1) return undefined;
  const match = matches[0]!;
  const result = resolveExport(
    match.target,
    match.exportedName,
    parsedFacts,
    files,
    packages,
    aliases,
    visited,
  );
  const dependencies = [...visited]
    .filter((entry) => !visitedBefore.has(entry))
    .map((entry) => entry.slice(0, entry.lastIndexOf("\0")))
    .filter((dependency) => files.has(dependency))
    .map((dependency) => [dependency, files.get(dependency)!.hash] as [string, string]);
  resolvedExportCache.set(key, { signature: activeResolutionSignature, result, dependencies });
  while (resolvedExportCache.size > 100_000)
    resolvedExportCache.delete(resolvedExportCache.keys().next().value!);
  return result;
}

export async function paint(source: VirtualSource, options: PaintOptions): Promise<ScanResult> {
  return paintWithAdapters(source, options, [javascriptAdapter]);
}
export async function paintDirectory(root: string, options: PaintOptions): Promise<ScanResult> {
  const source = await directorySource(root, options.policy, {
    ...(options.outputPath ? { outputPath: options.outputPath } : {}),
  });
  return paint(source, options);
}
export async function checkDirectory(root: string, options: PaintOptions): Promise<ScanResult> {
  return paintDirectory(root, options);
}

/** Drops reusable parse facts; the next scan behaves as a cold scan. */
export function clearSyntaxFactsCache(): SyntaxFactsCache {
  clearPainterWorkerCaches();
  clearDirectoryCaptureCache();
  recentResults.clear();
  decodedSourceCache.clear();
  decodedSourceBytes = 0;
  channelAnalysisMemo.clear();
  fetchHonoMemo.clear();
  return { version: 1, entries: {} };
}
function decodedSource(file: CapturedFile): string {
  const key = `${file.path}\0${file.hash}`;
  const cached = decodedSourceCache.get(key);
  if (cached) {
    decodedSourceCache.delete(key);
    decodedSourceCache.set(key, cached);
    return cached.text;
  }
  const text = new TextDecoder("utf-8", { fatal: true }).decode(file.bytes);
  const bytes = text.length * 2;
  if (bytes <= MAX_DECODED_SOURCE_BYTES) {
    decodedSourceCache.set(key, { text, bytes });
    decodedSourceBytes += bytes;
    while (decodedSourceBytes > MAX_DECODED_SOURCE_BYTES) {
      const oldest = decodedSourceCache.keys().next().value;
      if (oldest === undefined) break;
      decodedSourceBytes -= decodedSourceCache.get(oldest)!.bytes;
      decodedSourceCache.delete(oldest);
    }
  }
  return text;
}
function cachedDecodedSource(path: string, hash: string): string | undefined {
  return decodedSourceCache.get(`${path}\0${hash}`)?.text;
}
function isCommentOnlyAppend(previous: string, current: string): boolean {
  if (!current.startsWith(previous) || current.length === previous.length) return false;
  const suffix = current.slice(previous.length);
  if (!/\s/.test(suffix[0]!)) return false;
  let index = 0;
  while (index < suffix.length) {
    if (/\s/.test(suffix[index]!)) {
      index += 1;
      continue;
    }
    if (suffix.startsWith("//", index)) {
      if (suffix.startsWith("///", index)) return false;
      const lineEnd = suffix.indexOf("\n", index + 2);
      index = lineEnd < 0 ? suffix.length : lineEnd + 1;
      continue;
    }
    if (suffix.startsWith("/*", index)) {
      const commentEnd = suffix.indexOf("*/", index + 2);
      if (commentEnd < 0) return false;
      index = commentEnd + 2;
      continue;
    }
    return false;
  }
  return true;
}
export async function paintWithAdapters(
  source: VirtualSource,
  options: PaintOptions,
  adapters: readonly LanguageAdapter[],
): Promise<ScanResult> {
  if (adapters.some((adapter) => !isAdapter(adapter)))
    throw new Error("Invalid Painter language adapter");
  let stageStart = performance.now();
  const capture = await captureSource(source, options.policy, options.signal, options.stageTimings);
  if (options.stageTimings) options.stageTimings.capture = performance.now() - stageStart;
  const resultKey = `${capture.inputHash}\0${adapters.map((adapter) => `${adapter.id}:${adapter.version}`).join(",")}`;
  const cachedResult = source.stableReads ? recentResults.get(resultKey) : undefined;
  if (cachedResult) return cachedResult;
  options.progress?.({ phase: "parse", completed: 0, total: capture.files.length });
  const files = new Map(capture.files.map((file) => [file.path, file]));
  // Resolver outcomes are reusable only when every fact that can change resolution
  // is stable. Source contents are intentionally omitted: changed importers generate
  // different specifier keys, while export lookup still runs against current syntax.
  const resolutionFacts = capture.files
    .filter(
      (file) =>
        file.path === "package.json" ||
        file.path.endsWith("/package.json") ||
        file.path === "tsconfig.json" ||
        file.path.endsWith("/tsconfig.json"),
    )
    .map((file) => `${file.path}:${file.hash}`)
    .join("\n");
  const resolutionSignature = createHash("sha256").update(resolutionFacts).digest("hex");
  activeResolutionSignature = resolutionSignature;
  stageStart = performance.now();
  const config = configFor(capture.files);
  const packages = packagesFrom(capture.files);
  const nodes: NodeFact[] = [];
  const relations: RelationFact[] = [];
  const relationIds = new Set<RelationId>();
  const evidence: EvidenceFact[] = [];
  const ids = new Map<string, string>();
  const addNode = (node: NodeFact, key: string) => {
    const previous = ids.get(node.id);
    if (previous && previous !== key) throw new Error("Painter stable ID collision");
    ids.set(node.id, key);
    nodes.push(node);
  };
  const projectId = tupleId("n", ["project", "v2"]);
  addNode({ id: projectId, kind: "project", label: "Project", evidence: [] }, "project");
  const pkgNodes = new Map<string, NodeId>();
  for (const pkg of packages) {
    const id = tupleId("n", ["package", pkg.key]);
    pkgNodes.set(pkg.key, id);
    addNode(
      {
        id,
        parent: projectId,
        kind: "package",
        label: pkg.name,
        packageKey: pkg.key,
        evidence: [],
      },
      pkg.key,
    );
  }
  const systems: Array<{
    key: string;
    label: string;
    kind: string;
    roots: string[];
    owner?: string;
    package?: Package;
  }> = config.systems.map((system) => ({ ...system }));
  for (const pkg of packages) {
    for (const surface of ["ui", "cli"]) {
      const root = `${pkg.root === "." ? "" : `${pkg.root}/`}${surface}`;
      if (
        capture.files.some((file) => file.path.startsWith(`${root}/`)) &&
        !systems.some((system) => system.roots.includes(root))
      )
        systems.push({
          key: `${pkg.name}@${pkg.root}-${surface}`,
          label: surface === "ui" ? "UI" : "CLI",
          kind: "app",
          roots: [root],
          package: pkg,
        });
    }
  }
  for (const pkg of packages) {
    const packagePrefix = pkg.root === "." ? "" : `${pkg.root}/`;
    const scripts = isRecord(pkg.manifest.scripts) ? pkg.manifest.scripts : {};
    for (const command of Object.values(scripts)) {
      if (typeof command !== "string") continue;
      const build = command.match(/\bvite\s+build\s+([A-Za-z0-9._/-]+)/);
      if (!build) continue;
      const root = `${packagePrefix}${build[1]}`.replace(/\/$/, "");
      const html = capture.files.find((file) => file.path === `${root}/index.html`);
      if (!html || systems.some((system) => system.roots.includes(root))) continue;
      const htmlText = new TextDecoder("utf-8").decode(html.bytes);
      const entries = [...htmlText.matchAll(/<script\b([^>]*)>/gi)].some((match) => {
        const attrs = match[1] ?? "";
        if (!/\btype\s*=\s*["']module["']/i.test(attrs)) return false;
        const src = attrs.match(/\bsrc\s*=\s*["']([^"']+)["']/i)?.[1];
        if (!src || src.startsWith("/") || src.startsWith("//") || src.includes("..")) return false;
        const entry = `${root}/${src.replace(/^\.\//, "")}`.replace(/\/+/g, "/");
        return (
          files.has(entry) && SOURCE_EXT.has(entry.slice(entry.lastIndexOf(".")).toLowerCase())
        );
      });
      if (entries)
        systems.push({
          key: `${pkg.name}@${pkg.root}-web`,
          label: "UI",
          kind: "app",
          roots: [root],
          package: pkg,
        });
    }
    const exportText = JSON.stringify(pkg.manifest.exports ?? {});
    if (/\.\/cli(?:\/|\*)/.test(exportText)) {
      const root = `${packagePrefix}cli`;
      if (
        capture.files.some((file) => file.path.startsWith(`${root}/`)) &&
        !systems.some((system) => system.roots.includes(root))
      )
        systems.push({
          key: `${pkg.name}@${pkg.root}-cli-export`,
          label: "CLI",
          kind: "app",
          roots: [root],
          package: pkg,
        });
    }
  }
  for (const pkg of packages)
    if (pkg.root === "bin" && !systems.some((system) => system.roots.includes("bin")))
      systems.push({ key: "bin", label: "bin", kind: "app", roots: ["bin"], package: pkg });
  const systemNodes = new Map<string, NodeId>();
  const configFile = capture.files.find((file) => file.path === ".boof/painter.json");
  const configText = configFile ? new TextDecoder().decode(configFile.bytes) : "";
  for (const system of systems.sort((a, b) => SORT(a.key, b.key))) {
    const id = tupleId("n", ["system", system.key]);
    systemNodes.set(system.key, id);
    let owner: NodeFact["owner"];
    let systemEvidence: EvidenceId[] = [];
    if (system.owner && configFile) {
      const ev = span(
        configFile.path,
        configFile,
        configText,
        0,
        configText.length,
        "declaration",
        "config:system-owner",
        system.key,
      );
      evidence.push(ev);
      systemEvidence = [ev.id];
      owner = { state: "known", value: system.owner, evidence: [ev.id] };
    }
    addNode(
      {
        id,
        parent: system.package ? pkgNodes.get(system.package.key) : projectId,
        kind: "system",
        label: system.label,
        ...(owner ? { owner } : {}),
        evidence: systemEvidence,
      },
      `system:${system.key}`,
    );
  }
  const owners = new Map<string, { pkg?: Package; system?: (typeof systems)[number] }>();
  const fileNodes = new Map<string, NodeId>();
  for (const file of capture.files) {
    const ext = file.path.slice(file.path.lastIndexOf(".")).toLowerCase();
    if (!INVENTORY_EXT.has(ext)) continue;
    if (config.exclude.some((prefix) => file.path === prefix || file.path.startsWith(`${prefix}/`)))
      continue;
    const pkg = nearestPackage(file.path, packages);
    const matches = systems
      .filter((system) =>
        system.roots.some((root) => file.path === root || file.path.startsWith(`${root}/`)),
      )
      .sort(
        (a, b) =>
          b.roots.reduce(
            (len, root) => (file.path.startsWith(`${root}/`) ? Math.max(len, root.length) : len),
            0,
          ) -
          a.roots.reduce(
            (len, root) => (file.path.startsWith(`${root}/`) ? Math.max(len, root.length) : len),
            0,
          ),
      );
    const system = matches[0];
    const id = tupleId("n", ["file", file.path]);
    fileNodes.set(file.path, id);
    owners.set(file.path, { pkg, system });
    const text = new TextDecoder("utf-8", { fatal: true }).decode(file.bytes);
    const definition = span(file.path, file, text, 0, text.length, "definition", "inventory:file");
    evidence.push(definition);
    const codeRole = serviceRule(file.path, config) ? "service" : "module";
    addNode(
      {
        id,
        parent: system ? systemNodes.get(system.key) : pkg ? pkgNodes.get(pkg.key) : projectId,
        kind: "file",
        label: file.path.split("/").at(-1)!,
        ...(pkg ? { packageKey: pkg.key } : {}),
        codeRole,
        role: role(file.path),
        evidence: [definition.id],
      },
      `file:${file.path}`,
    );
  }
  const packageByName = new Map<string, Package[]>();
  for (const pkg of packages)
    packageByName.set(pkg.name, [...(packageByName.get(pkg.name) ?? []), pkg]);
  const packageNames = [...packageByName.keys()].sort((a, b) => b.length - a.length || SORT(a, b));
  const unresolved = new Map<string, number>();
  const noteUnresolved = (rule: string, reason: string) => {
    const key = `${rule}\0${reason}`;
    unresolved.set(key, (unresolved.get(key) ?? 0) + 1);
  };
  const addRelation = (
    from: NodeId,
    to: NodeId,
    kind: RelationFact["kind"],
    operationKey: string,
    ev: EvidenceFact[],
    basis: RelationFact["basis"] = "parsed",
  ) => {
    const evidenceIds = ev.map((item) => item.id).sort(SORT);
    const id = tupleId("r", [from, to, kind, operationKey]);
    if (!relationIds.has(id)) {
      relationIds.add(id);
      relations.push({ id, from, to, kind, operationKey, basis, evidence: evidenceIds });
    }
  };
  if (configFile) {
    const configSource = new TextDecoder().decode(configFile.bytes);
    for (const binding of config.bindings) {
      const start = Math.max(0, configSource.indexOf(binding.prefix));
      const ev = span(
        configFile.path,
        configFile,
        configSource,
        start,
        Math.min(configSource.length, start + binding.prefix.length),
        "binding",
        "config:binding",
        `${binding.client}->${binding.target}`,
      );
      evidence.push(ev);
      for (const key of [binding.client, binding.target]) {
        const node = nodes.find((item) => item.id === systemNodes.get(key));
        if (node && !node.evidence.includes(ev.id)) node.evidence.push(ev.id);
      }
    }
    for (const receiver of config.receivers) {
      const parent = fileNodes.get(receiver.file);
      if (!files.has(receiver.file) || !parent) {
        noteUnresolved("config:receiver", "declared-file-not-in-inventory");
        continue;
      }
      const start = Math.max(0, configSource.indexOf(receiver.template));
      const ev = span(
        configFile.path,
        configFile,
        configSource,
        start,
        Math.min(configSource.length, start + receiver.template.length),
        "receiver",
        "config:receiver",
        receiver.symbol,
      );
      evidence.push(ev);
      const id = tupleId("n", [
        "receiver",
        receiver.system,
        receiver.method,
        receiver.template,
        receiver.file,
        receiver.symbol,
      ]);
      addNode(
        {
          id,
          parent,
          kind: "operation",
          label: `${receiver.method} ${receiver.template}`,
          packageKey: owners.get(receiver.file)?.pkg?.key,
          role: role(receiver.file),
          evidence: [ev.id],
        },
        `receiver:${receiver.system}:${receiver.method}:${receiver.template}:${receiver.file}:${receiver.symbol}`,
      );
    }
    for (const declared of config.resources) {
      const systemId = systemNodes.get(declared.system);
      if (!systemId) continue;
      const resourceId = channelResourceId(`declared:${declared.kind}:${declared.resource}`);
      if (!nodes.some((node) => node.id === resourceId))
        addNode(
          {
            id: resourceId,
            parent: projectId,
            kind: "resource",
            label: declared.resource,
            evidence: [],
          },
          `declared-resource:${declared.kind}:${declared.resource}`,
        );
      const start = Math.max(0, configSource.indexOf(declared.resource));
      const ev = span(
        configFile.path,
        configFile,
        configSource,
        start,
        Math.min(configSource.length, start + declared.resource.length),
        "declaration",
        "config:resource",
        declared.resource,
      );
      evidence.push(ev);
      const channel: RelationFact["kind"] = declared.kind === "ipc" ? "ipc" : "resource";
      const from = declared.action === "receive" ? resourceId : systemId;
      const to = declared.action === "receive" ? systemId : resourceId;
      addRelation(
        from,
        to,
        channel,
        `${declared.kind}:${declared.action}:${declared.resource}`,
        [ev],
        "declared",
      );
    }
  }
  let parsed = 0;
  let failed = 0;
  let unsupported = 0;
  const parsedFacts = new Map<string, SyntaxFacts>();
  const cachedEntries: SyntaxFactsCache["entries"] = {};
  const aliasCache = new Map<string, Array<{ prefix: string; target: string }>>();
  const aliasesFor = (path: string) => aliasPaths(path, files, aliasCache);
  const cachedLinks: NonNullable<SyntaxFactsCache["links"]> = {};
  const cachedSyntaxContributions: NonNullable<SyntaxFactsCache["syntaxContributions"]> = {};
  const previousLinks =
    options.previousFacts?.version === 1 ? (options.previousFacts.links ?? {}) : {};
  const previousSyntaxContributions =
    options.previousFacts?.version === 1 ? (options.previousFacts.syntaxContributions ?? {}) : {};
  const previousEntries =
    options.previousFacts?.version === 1 && isRecord(options.previousFacts.entries)
      ? options.previousFacts.entries
      : {};
  const hasTrustedPreviousFacts =
    options.previousFacts !== undefined && trustedWorkerFacts.has(options.previousFacts);
  stageStart = performance.now();
  const filesToParse: Array<{ index: number; path: string; source: string }> = [];
  const sourceByIndex = new Map<number, string>();
  // Validate a supplied cache entry once per paint. The parse selection and result
  // assembly loops both need the same decision; repeating the recursive shape check
  // here made a one-file edit walk every cached AST summary twice.
  const validPreviousEntries = new Map<string, SyntaxFactsCache["entries"][string]>();
  if (adapters.length === 1 && adapters[0] === javascriptAdapter) {
    capture.files.forEach((file, index) => {
      const ext = file.path.slice(file.path.lastIndexOf(".")).toLowerCase();
      if (!javascriptAdapter.extensions.includes(ext)) return;
      const candidate = previousEntries[file.path];
      const reusable =
        !!candidate &&
        (hasTrustedPreviousFacts || validCachedFacts(candidate)) &&
        candidate.adapter === javascriptAdapter.id &&
        candidate.adapterVersion === javascriptAdapter.version;
      if (reusable && candidate.fileHash === file.hash) {
        validPreviousEntries.set(file.path, candidate);
        return;
      }
      const sourceText = decodedSource(file);
      const oldSource = reusable ? cachedDecodedSource(file.path, candidate.fileHash) : undefined;
      if (
        reusable &&
        oldSource !== undefined &&
        candidate.facts.diagnostics.length === 0 &&
        isCommentOnlyAppend(oldSource, sourceText)
      ) {
        validPreviousEntries.set(file.path, { ...candidate, fileHash: file.hash });
        sourceByIndex.set(index, sourceText);
        return;
      }
      sourceByIndex.set(index, sourceText);
      filesToParse.push({ index, path: file.path, source: sourceText });
    });
  }
  // Worker startup/structured clone costs more than parsing a tiny edit batch.
  // Keep the worker pool for batches where parallelism can amortize that cost.
  const workerFacts =
    filesToParse.length > 2 ? await parseColdFilesInWorkers(filesToParse) : undefined;
  // Another project may have completed its worker await while this paint was
  // suspended. From here through linking the engine is synchronous, so restore
  // this paint's signature before consulting the shared bounded memo.
  activeResolutionSignature = resolutionSignature;
  for (const [fileIndex, file] of capture.files.entries()) {
    if (options.signal.aborted) throw new Error("Painter scan cancelled");
    const ext = file.path.slice(file.path.lastIndexOf(".")).toLowerCase();
    const adapter = adapters.find((item) => item.extensions.includes(ext));
    if (!adapter) {
      if (SOURCE_EXT.has(ext) || /\.(py|c|h|rs|go)$/.test(file.path)) unsupported++;
      continue;
    }
    let text: string | undefined;
    const sourceText = () => (text ??= sourceByIndex.get(fileIndex) ?? decodedSource(file));
    let facts: SyntaxFacts;
    const validatedCandidate = validPreviousEntries.get(file.path);
    const candidate = validatedCandidate ?? previousEntries[file.path];
    if (
      candidate &&
      (validatedCandidate !== undefined ||
        hasTrustedPreviousFacts ||
        validCachedFacts(candidate)) &&
      candidate.fileHash === file.hash &&
      candidate.adapter === adapter.id &&
      candidate.adapterVersion === adapter.version
    ) {
      // Facts are read-only during relinking. Reusing the validated cache object avoids cloning
      // tens of thousands of large AST summaries on every no-op or single-file repaint.
      facts = candidate.facts;
    } else if (workerFacts?.has(fileIndex)) {
      facts = workerFacts.get(fileIndex)!;
    } else
      try {
        facts = adapter.parse(file.path, sourceText());
      } catch {
        failed++;
        noteUnresolved("syntax-diagnostics-guard", "diagnostics-unavailable");
        continue;
      }
    cachedEntries[file.path] = {
      fileHash: file.hash,
      adapter: adapter.id,
      adapterVersion: adapter.version,
      facts,
    };
    if (facts.diagnostics.length) {
      failed++;
      noteUnresolved("syntax-diagnostics", "invalid-syntax");
      parsedFacts.set(file.path, {
        imports: [],
        declarations: [],
        calls: [],
        diagnostics: facts.diagnostics,
      });
      continue;
    }
    for (const gap of facts.gaps ?? []) noteUnresolved(gap.rule, gap.reason);
    parsed++;
    parsedFacts.set(file.path, facts);
    const syntaxKey = createHash("sha256")
      .update(resolutionSignature)
      .update("\0")
      .update(file.hash)
      .update("\0")
      .update(`${adapter.id}:${adapter.version}`)
      .digest("hex");
    const previousSyntax = previousSyntaxContributions[file.path];
    if (
      (hasTrustedPreviousFacts || validSyntaxContribution(previousSyntax)) &&
      previousSyntax?.key === syntaxKey
    ) {
      nodes.push(...previousSyntax.nodes);
      evidence.push(...previousSyntax.evidence);
      cachedSyntaxContributions[file.path] = previousSyntax;
      continue;
    }
    const source = sourceText();
    const syntaxNodeStart = nodes.length;
    const syntaxEvidenceStart = evidence.length;
    const declared = new Set<string>();
    for (const declaration of facts.declarations) {
      // A name declared twice in one file (overloads, shadowed locals) keeps its first span.
      if (declared.has(declaration.name)) continue;
      declared.add(declaration.name);
      const id = tupleId("n", ["declaration", file.path, declaration.name]);
      const ev = span(
        file.path,
        file,
        source,
        declaration.start,
        declaration.end,
        "definition",
        declaration.typeOnly ? "syntax:type-declaration" : "syntax:declaration",
        declaration.name,
      );
      evidence.push(ev);
      addNode(
        {
          id,
          parent: fileNodes.get(file.path),
          kind: "operation",
          label: declaration.name,
          packageKey: owners.get(file.path)?.pkg?.key,
          role: role(file.path),
          evidence: [ev.id],
        },
        `declaration:${file.path}:${declaration.name}`,
      );
    }
    cachedSyntaxContributions[file.path] = {
      key: syntaxKey,
      nodes: nodes.slice(syntaxNodeStart),
      evidence: evidence.slice(syntaxEvidenceStart),
    };
  }
  if (options.stageTimings) options.stageTimings.parse = performance.now() - stageStart;
  // Local package declarations remain distinct from syntax imports.
  stageStart = performance.now();
  for (const pkg of packages)
    for (const field of [
      "dependencies",
      "devDependencies",
      "optionalDependencies",
      "peerDependencies",
    ] as const) {
      const block = pkg.manifest[field];
      if (!block || typeof block !== "object" || Array.isArray(block)) continue;
      for (const name of Object.keys(block as Record<string, unknown>).sort(SORT)) {
        const target = packageByName.get(name);
        if (!target || target.length !== 1 || target[0]!.key === pkg.key) continue;
        const from = pkgNodes.get(pkg.key)!;
        const to = pkgNodes.get(target[0]!.key)!;
        const manifestFile = capture.files.find(
          (item) => item.path === `${pkg.root === "." ? "" : `${pkg.root}/`}package.json`,
        )!;
        const text = new TextDecoder().decode(manifestFile.bytes);
        const ev = span(
          manifestFile.path,
          manifestFile,
          text,
          0,
          text.length,
          "declaration",
          `manifest:${field}`,
          name,
        );
        evidence.push(ev);
        addRelation(from, to, "package-dependency", field, [ev]);
      }
    }
  // Resolve imports against only the captured inventory, aliases and local workspace manifests.
  let linkCacheReused = 0;
  const priorEntryPaths = Object.keys(previousEntries);
  const inventoryPathsSame =
    priorEntryPaths.length === files.size && priorEntryPaths.every((path) => files.has(path));
  const changedSourcePaths = new Set<string>();
  for (const [path, file] of files) {
    if (previousEntries[path]?.fileHash !== file.hash) changedSourcePaths.add(path);
  }
  for (const path of priorEntryPaths) if (!files.has(path)) changedSourcePaths.add(path);
  const resolutionAnswersByPath = new Map<
    string,
    Array<[string, "types" | "import" | "require", string | null]>
  >();
  if (!inventoryPathsSame) {
    for (const [path, facts] of parsedFacts) {
      const aliases = aliasesFor(path);
      const answers = facts.imports.map((item) => {
        const condition = item.typeOnly ? "types" : (item.condition ?? "import");
        const target = resolveSpec(path, item.specifier, files, packages, aliases, condition);
        return [item.specifier, condition, target ?? null] as [
          string,
          "types" | "import" | "require",
          string | null,
        ];
      });
      resolutionAnswersByPath.set(path, answers);
      const previous = previousLinks[path]?.resolutionAnswers;
      if (!previous || JSON.stringify(previous) !== JSON.stringify(answers))
        changedSourcePaths.add(path);
    }
  }
  const affectedLinks = new Set<string>();
  if (changedSourcePaths.size) {
    const reverseDependencies = new Map<string, Set<string>>();
    for (const [importer, cached] of Object.entries(previousLinks)) {
      for (const [dependency] of cached.dependencies ?? []) {
        const importers = reverseDependencies.get(dependency) ?? new Set<string>();
        importers.add(importer);
        reverseDependencies.set(dependency, importers);
      }
    }
    for (const changedPath of changedSourcePaths) {
      for (const importer of reverseDependencies.get(changedPath) ?? [])
        affectedLinks.add(importer);
      affectedLinks.add(changedPath);
    }
  }
  for (const [path, facts] of parsedFacts) {
    // Per-file link results depend on the importing syntax, every resolution answer it
    // consumed, and the imported syntax reachable through re-export/type-import chains.
    // Include the resolver signature so package.json or tsconfig changes invalidate
    // the answer even when source bytes are unchanged.
    const linkKey = createHash("sha256")
      .update(resolutionSignature)
      .update("\0")
      .update(files.get(path)?.hash ?? "")
      .digest("hex");
    const previousLink = previousLinks[path];
    // With an identical path inventory, a changed source can only invalidate its
    // own link contribution and contributions that previously depended on it.
    // Avoid re-resolving and re-walking dependency closures for every other file.
    if (
      previousLink?.key === linkKey &&
      inventoryPathsSame &&
      !affectedLinks.has(path) &&
      previousLink.resolutionAnswers
    ) {
      linkCacheReused++;
      cachedLinks[path] = previousLink;
      for (const fact of previousLink.relations) {
        if (!relationIds.has(fact.id)) {
          relationIds.add(fact.id);
          relations.push(fact);
        }
      }
      evidence.push(...previousLink.evidence);
      for (const [key, count] of previousLink.unresolved)
        unresolved.set(key, (unresolved.get(key) ?? 0) + count);
      continue;
    }
    const aliases = aliasesFor(path);
    const resolutionAnswers =
      resolutionAnswersByPath.get(path) ??
      facts.imports.map((item) => {
        const condition = item.typeOnly ? "types" : (item.condition ?? "import");
        const target = resolveSpec(path, item.specifier, files, packages, aliases, condition);
        return [item.specifier, condition, target ?? null] as [
          string,
          "types" | "import" | "require",
          string | null,
        ];
      });
    const dependenciesValid =
      !!previousLink?.dependencies &&
      previousLink.dependencies.every(([dependency, hash]) => files.get(dependency)?.hash === hash);
    const answersValid =
      !!previousLink?.resolutionAnswers &&
      JSON.stringify(previousLink.resolutionAnswers) === JSON.stringify(resolutionAnswers);
    if (previousLink?.key === linkKey && dependenciesValid && answersValid) {
      linkCacheReused++;
      for (const fact of previousLink.relations) {
        if (!relationIds.has(fact.id)) {
          relationIds.add(fact.id);
          relations.push(fact);
        }
      }
      evidence.push(...previousLink.evidence);
      for (const [key, count] of previousLink.unresolved)
        unresolved.set(key, (unresolved.get(key) ?? 0) + count);
      cachedLinks[path] = previousLink;
      continue;
    }
    const dependencyPaths = new Set<string>();
    const pending: Array<{ path: string; depth: number }> = [{ path, depth: 0 }];
    const visited = new Set<string>();
    while (pending.length) {
      const { path: current, depth } = pending.pop()!;
      const visitKey = `${current}\0${depth > 1 ? "reexports" : "all"}`;
      if (visited.has(visitKey)) continue;
      visited.add(visitKey);
      const currentFacts = parsedFacts.get(current);
      if (!currentFacts) continue;
      for (const imported of currentFacts.imports) {
        if (depth > 1 && !imported.reExport) continue;
        const target = resolveSpec(
          current,
          imported.specifier,
          files,
          packages,
          aliasesFor(current),
          imported.typeOnly ? "types" : (imported.condition ?? "import"),
        );
        if (!target || target === path) continue;
        dependencyPaths.add(target);
        // A directly imported helper may consume a type from its own imports. Follow
        // those one level, then continue only through re-export edges to cover barrels.
        if (parsedFacts.has(target)) pending.push({ path: target, depth: depth + 1 });
      }
    }
    const dependencyHashes = [...dependencyPaths]
      .sort(SORT)
      .map(
        (dependency) => [dependency, files.get(dependency)?.hash ?? "missing"] as [string, string],
      );
    const relationStart = relations.length;
    const evidenceStart = evidence.length;
    const unresolvedBefore = new Map(unresolved);
    const sourceFile = files.get(path)!;
    const text = new TextDecoder().decode(sourceFile.bytes);
    const fromId = fileNodes.get(path)!;
    for (const item of facts.imports) {
      if (!item.specifier.startsWith(".")) {
        const packageName = packageNames.find(
          (name) => item.specifier === name || item.specifier.startsWith(`${name}/`),
        );
        const packageMatch = packageName
          ? ([packageName, packageByName.get(packageName)!] as const)
          : undefined;
        if (packageMatch && packageMatch[1].length > 1) {
          noteUnresolved("resolver:import", "ambiguous-package-name");
          continue;
        }
      }
      const targetPath = resolveSpec(
        path,
        item.specifier,
        files,
        packages,
        aliases,
        item.typeOnly ? "types" : (item.condition ?? "import"),
      );
      if (!targetPath || !fileNodes.has(targetPath)) {
        noteUnresolved("resolver:import", "unresolved-or-external");
        continue;
      }
      const sourceEv = span(
        path,
        sourceFile,
        text,
        item.start,
        item.end,
        "caller",
        item.typeOnly ? "syntax:type-import" : "syntax:import",
        item.specifier,
      );
      evidence.push(sourceEv);
      if (!item.bindings.length) {
        const targetId = fileNodes.get(targetPath)!;
        addRelation(fromId, targetId, item.typeOnly ? "import-type" : "import", item.specifier, [
          sourceEv,
        ]);
        continue;
      }
      for (const binding of item.bindings) {
        if (binding.imported === "*") {
          addRelation(
            fromId,
            fileNodes.get(targetPath)!,
            binding.typeOnly ? "import-type" : "import",
            `${item.specifier}:*`,
            [sourceEv],
          );
          continue;
        }
        const resolved = resolveExport(
          targetPath,
          binding.imported,
          parsedFacts,
          files,
          packages,
          aliasesFor(path),
        );
        const targetId = resolved
          ? tupleId("n", ["declaration", resolved.path, resolved.declaration.name])
          : fileNodes.get(targetPath)!;
        addRelation(
          fromId,
          targetId,
          binding.typeOnly ? "import-type" : "import",
          `${item.specifier}:${binding.imported}`,
          [sourceEv],
        );
      }
      // Calls are linked only for an unambiguous immutable imported object or lexical binding.
      const importBindings = new Map(
        item.bindings.map((binding) => [
          binding.local,
          { targetPath, imported: binding.imported, typeOnly: binding.typeOnly },
        ]),
      );
      const localCalls = facts.calls.filter((call) =>
        call.receiver ? importBindings.has(call.receiver) : importBindings.has(call.name),
      );
      for (const call of localCalls) {
        if (call.shadowed) {
          noteUnresolved("resolver:call", "shadowed-receiver");
          continue;
        }
        const bound = call.receiver
          ? importBindings.get(call.receiver)!
          : importBindings.get(call.name)!;
        if (bound.typeOnly) {
          noteUnresolved("resolver:call", "type-only-binding");
          continue;
        }
        const importedName = call.receiver ? call.name : bound.imported;
        const resolved = resolveExport(
          bound.targetPath,
          importedName,
          parsedFacts,
          files,
          packages,
          aliasesFor(path),
        );
        if (!resolved) {
          noteUnresolved("resolver:call", "missing-or-ambiguous-declaration");
          continue;
        }
        const ev = span(
          path,
          sourceFile,
          text,
          call.start,
          call.end,
          "caller",
          "syntax:call",
          call.name,
        );
        evidence.push(ev);
        const target = tupleId("n", ["declaration", resolved.path, resolved.declaration.name]);
        addRelation(
          fromId,
          target,
          "call",
          call.receiver ? `${call.receiver}.${call.name}` : call.name,
          [ev],
        );
      }
    }
    for (const call of facts.calls) {
      if (call.receiver) {
        const receiverLocal = facts.locals?.find((item) => item.name === call.receiver);
        const local = facts.locals?.find(
          (item) =>
            item.name === call.receiver && item.immutable && item.awaited && item.initializerCall,
        );
        if (local?.initializerCall) {
          const localHelper = facts.declarations.filter(
            (item) => item.name === local.initializerCall,
          );
          let helperPath = path;
          let helper = localHelper.length === 1 ? localHelper[0] : undefined;
          if (!helper) {
            const helperBinding = facts.imports.flatMap((item) => {
              const binding = item.bindings.find(
                (candidate) => candidate.local === local.initializerCall,
              );
              const targetPath = resolveSpec(
                path,
                item.specifier,
                files,
                packages,
                aliasesFor(path),
                item.typeOnly ? "types" : (item.condition ?? "import"),
              );
              return binding && targetPath ? [{ binding, targetPath }] : [];
            });
            if (helperBinding.length === 1) {
              helperPath = helperBinding[0]!.targetPath;
              helper = resolveExport(
                helperPath,
                helperBinding[0]!.binding.imported,
                parsedFacts,
                files,
                packages,
                aliasesFor(path),
              )?.declaration;
            }
          }
          const typeName = helper?.returnType?.match(/^Promise\s*<\s*([A-Za-z_$][\w$]*)\s*>$/)?.[1];
          const helperFacts = parsedFacts.get(helperPath);
          let methodPath = helperPath;
          let methodFacts = helperFacts;
          if (typeName && !helperFacts?.declarations.some((item) => item.container === typeName)) {
            const typeBindings = (helperFacts?.imports ?? []).flatMap((item) => {
              const binding = item.bindings.find(
                (candidate) => candidate.local === typeName && candidate.typeOnly,
              );
              const targetPath = resolveSpec(
                helperPath,
                item.specifier,
                files,
                packages,
                aliasesFor(helperPath),
                "types",
              );
              return binding && targetPath ? [{ binding, targetPath }] : [];
            });
            if (typeBindings.length === 1) {
              methodPath = typeBindings[0]!.targetPath;
              methodFacts = parsedFacts.get(methodPath);
            }
          }
          const methods = typeName
            ? (methodFacts?.declarations ?? []).filter(
                (item) => item.container === typeName && item.name === call.name && item.exported,
              )
            : [];
          if (methods.length === 1 && helper) {
            const helperFile = files.get(helperPath);
            const methodFile = files.get(methodPath);
            const helperText = helperFile ? new TextDecoder().decode(helperFile.bytes) : "";
            const methodText = methodFile ? new TextDecoder().decode(methodFile.bytes) : "";
            const callEvidence = span(
              path,
              sourceFile,
              text,
              call.start,
              call.end,
              "caller",
              "syntax:typed-member-call",
              `${call.receiver}.${call.name}`,
            );
            const helperEvidence = helperFile
              ? span(
                  helperPath,
                  helperFile,
                  helperText,
                  helper.start,
                  helper.end,
                  "definition",
                  "syntax:explicit-promise-return",
                  helper.name,
                )
              : undefined;
            const method = methods[0]!;
            const methodEvidence = methodFile
              ? span(
                  methodPath,
                  methodFile,
                  methodText,
                  method.start,
                  method.end,
                  "definition",
                  "syntax:typed-member-target",
                  `${typeName}.${method.name}`,
                )
              : undefined;
            const allEvidence = [callEvidence, helperEvidence, methodEvidence].filter(
              (item): item is EvidenceFact => !!item,
            );
            evidence.push(...allEvidence);
            addRelation(
              fromId,
              tupleId("n", ["declaration", methodPath, method.name]),
              "call",
              `${call.receiver}.${call.name}`,
              allEvidence,
            );
          } else {
            noteUnresolved("resolver:call", "typed-member-target-unresolved");
          }
        } else if (receiverLocal)
          noteUnresolved(
            "resolver:call",
            receiverLocal.immutable ? "untyped-receiver" : "mutable-receiver",
          );
        continue;
      }
      const localDeclarations = facts.declarations.filter((item) => item.name === call.name);
      if (localDeclarations.length !== 1) continue;
      const ev = span(
        path,
        sourceFile,
        text,
        call.start,
        call.end,
        "caller",
        "syntax:lexical-call",
        call.name,
      );
      evidence.push(ev);
      addRelation(fromId, tupleId("n", ["declaration", path, call.name]), "call", call.name, [ev]);
    }
    cachedLinks[path] = {
      key: linkKey,
      dependencies: dependencyHashes,
      resolutionAnswers,
      relations: relations.slice(relationStart),
      evidence: evidence.slice(evidenceStart),
      unresolved: [...unresolved]
        .map(([key, count]) => [key, count - (unresolvedBefore.get(key) ?? 0)] as [string, number])
        .filter(([, count]) => count > 0),
    };
  }
  if (options.stageTimings) options.stageTimings.incrementalLinkFiles = linkCacheReused;
  // Channel adapters consume only already captured source strings and emit bounded, typed evidence.
  const channelSource = Object.fromEntries(
    capture.files
      .filter((file) => parsedFacts.has(file.path))
      .map((file) => [file.path, decodedSource(file)]),
  );
  const channelCandidates = channelCandidatePaths(channelSource);
  const channelKey = createHash("sha256")
    .update(
      channelCandidates.map((path) => `${path}:${files.get(path)?.hash ?? "missing"}`).join("\n"),
    )
    .digest("hex");
  let channelAnalysis = channelAnalysisMemo.get(channelKey);
  if (!channelAnalysis) {
    channelAnalysis = {
      unresolved: unresolvedChannelFacts(channelSource),
      observations: analyzeChannels(channelSource),
    };
    channelAnalysisMemo.set(channelKey, channelAnalysis);
    while (channelAnalysisMemo.size > 8)
      channelAnalysisMemo.delete(channelAnalysisMemo.keys().next().value!);
  }
  for (const issue of channelAnalysis.unresolved) noteUnresolved(issue.rule, issue.reason);
  for (const observation of channelAnalysis.observations) {
    let from = fileNodes.get(observation.fromPath);
    let to = observation.toPath ? fileNodes.get(observation.toPath) : undefined;
    if (observation.channelResource) {
      const channel = channelResourceId(`channel:${observation.channelResource}`);
      if (!nodes.some((node) => node.id === channel))
        addNode(
          {
            id: channel,
            parent: projectId,
            kind: "resource",
            label: observation.channelResource,
            evidence: [],
          },
          `channel:${observation.channelResource}`,
        );
      if (observation.channelLeg === "publisher") to = channel;
      else {
        from = channel;
      }
    }
    if (!from) continue;
    if (!observation.toPath && observation.channel === "resource") {
      const resource = observation.contract.resource;
      if (resource?.state !== "known" || typeof resource.value !== "string") continue;
      to = channelResourceId(resource.value);
      if (!nodes.some((node) => node.id === to))
        addNode(
          { id: to, parent: projectId, kind: "resource", label: resource.value, evidence: [] },
          `resource:${resource.value}`,
        );
    }
    if (!to) continue;
    const sourceFile = files.get(observation.evidence[0]?.path ?? observation.fromPath);
    if (!sourceFile) continue;
    const evs = observation.evidence.flatMap((item) => {
      const file = files.get(item.path);
      const text = channelSource[item.path];
      return file && text
        ? [span(item.path, file, text, item.start, item.end, item.role, item.rule, item.symbol)]
        : [];
    });
    if (!evs.length) continue;
    evidence.push(...evs);
    const id = tupleId("r", [from, to, observation.channel, observation.operationKey]);
    if (!relationIds.has(id)) {
      relationIds.add(id);
      relations.push({
        id,
        from,
        to,
        kind: observation.channel,
        operationKey: observation.operationKey,
        basis: observation.basis,
        evidence: evs.map((item) => item.id).sort(SORT),
        contract: bindObservationEvidence(observation, evs.map((item) => item.id).sort(SORT)),
      });
    }
  }
  // Generic literal fetch client -> Hono route join over every registered file. A relation is
  // published only with caller, receiver, route declaration and mount/root proof; anything the
  // bounded analyzer cannot prove is a reported gap.
  {
    const fetchCandidates = Object.entries(channelSource)
      .filter(([, text]) => /fetch|Hono/.test(text))
      .map(([path]) => path)
      .sort(SORT);
    const fetchKey = createHash("sha256")
      .update(
        fetchCandidates.map((path) => `${path}:${files.get(path)?.hash ?? "missing"}`).join("\n"),
      )
      .digest("hex");
    let joined = fetchHonoMemo.get(fetchKey);
    if (!joined) {
      joined = joinFetchHono(channelSource);
      fetchHonoMemo.set(fetchKey, joined);
      while (fetchHonoMemo.size > 8) fetchHonoMemo.delete(fetchHonoMemo.keys().next().value!);
    }
    for (const gap of joined.gaps) noteUnresolved("http:fetch-hono", gap.reason);
    for (const item of joined.joins) {
      const fromFile = files.get(item.caller.path);
      const toFile = files.get(item.receiver.path);
      const from = fileNodes.get(item.caller.path);
      const to = fileNodes.get(item.receiver.path);
      const fromText = channelSource[item.caller.path];
      const toText = channelSource[item.receiver.path];
      if (!fromFile || !toFile || !from || !to || fromText === undefined || toText === undefined) {
        noteUnresolved("http:fetch-hono", "unregistered-endpoint");
        continue;
      }
      const evs = [
        span(
          item.caller.path,
          fromFile,
          fromText,
          item.caller.start,
          item.caller.end,
          "caller",
          "http:fetch-client",
        ),
        span(
          item.receiver.path,
          toFile,
          toText,
          item.receiver.start,
          item.receiver.end,
          "receiver",
          "http:route-handler",
        ),
        span(
          item.route_.path,
          toFile,
          toText,
          item.route_.start,
          item.route_.end,
          "binding",
          "http:route",
        ),
      ];
      let complete = true;
      item.mounts.forEach((mount, index) => {
        const mountFile = files.get(mount.path);
        const mountText = channelSource[mount.path];
        if (!mountFile || mountText === undefined) {
          complete = false;
          return;
        }
        evs.push(
          span(
            mount.path,
            mountFile,
            mountText,
            mount.start,
            mount.end,
            "binding",
            index === item.mounts.length - 1 ? "http:app-root" : "http:mount",
          ),
        );
      });
      if (!complete) {
        noteUnresolved("http:fetch-hono", "mount-source-unavailable");
        continue;
      }
      evidence.push(...evs);
      const ids = evs.map((ev) => ev.id).sort(SORT);
      const known = <T>(value: T) => ({ state: "known" as const, value, evidence: ids });
      const operationKey = `${item.method} ${item.route}`;
      const id = tupleId("r", [from, to, "http", operationKey]);
      if (relationIds.has(id)) continue;
      relationIds.add(id);
      relations.push({
        id,
        from,
        to,
        kind: "http",
        operationKey,
        basis: "matched",
        evidence: ids,
        contract: {
          method: known(item.method),
          route: known(item.route),
          openApi: { state: "unknown", reason: "openapi-document-not-captured" },
          runtimeTraffic: {
            state: "unknown",
            reason: "static-evidence-only-no-runtime-observation",
          },
        },
      });
    }
  }
  // Registered project adapters declare the files they need; the engine names none of them.
  for (const adapter of HTTP_ADAPTERS) {
    const sources: Record<string, string> = {};
    for (const file of capture.files)
      if (adapter.paths.includes(file.path))
        sources[file.path] = new TextDecoder().decode(file.bytes);
    if (!adapter.applies(sources)) continue;
    const plan = adapter.plan(sources);
    if (plan.kind === "gap") {
      noteUnresolved(adapter.rule, plan.reason);
      continue;
    }
    const from = fileNodes.get(plan.fromPath);
    const to = fileNodes.get(plan.toPath);
    const evs: EvidenceFact[] = [];
    for (const spec of plan.specs) {
      const text = sources[spec.path];
      const file = files.get(spec.path);
      const index = text === undefined ? undefined : spec.pattern.exec(text)?.index;
      if (!file || text === undefined || index === undefined) continue;
      evs.push(span(spec.path, file, text, index, index + 1, spec.role, spec.rule, spec.symbol));
    }
    // Every spec is required: caller, receiver, route declaration and mount.
    if (!from || !to || evs.length !== plan.specs.length) {
      noteUnresolved(adapter.rule, "missing-route-or-mount-proof");
      continue;
    }
    evidence.push(...evs);
    const ids = evs.map((item) => item.id).sort(SORT);
    const id = tupleId("r", [from, to, "http", plan.operationKey]);
    if (relationIds.has(id)) continue;
    relationIds.add(id);
    relations.push({
      id,
      from,
      to,
      kind: "http",
      operationKey: plan.operationKey,
      basis: plan.basis,
      evidence: ids,
      contract: plan.contract(ids) as NonNullable<RelationFact["contract"]>,
    });
  }
  if (options.stageTimings) options.stageTimings.link = performance.now() - stageStart;
  stageStart = performance.now();
  const omissions = capture.omissions;
  const uniqueEvidence = new Map<EvidenceId, EvidenceFact>();
  for (const fact of evidence) {
    const previous = uniqueEvidence.get(fact.id);
    if (previous && JSON.stringify(previous) !== JSON.stringify(fact))
      throw new Error(`Painter evidence ID collision at ${fact.path}`);
    uniqueEvidence.set(fact.id, fact);
  }
  const graph: EvidenceGraphV2 = {
    schema: 2,
    engine: "painter-p04/2",
    rules: [
      { name: "ownership", version: "1" },
      { name: "javascript-typescript", version: "2" },
      { name: "local-resolver", version: "2" },
    ],
    inputHash: capture.inputHash,
    nodes: nodes.sort((a, b) => SORT(a.id, b.id)),
    relations: relations.sort((a, b) => SORT(a.id, b.id)),
    evidence: [...uniqueEvidence.values()].sort((a, b) => SORT(a.id, b.id)),
    coverage: {
      files: {
        eligible: capture.files.length,
        parsed,
        partial: 0,
        unsupported,
        excluded: omissions
          .filter((item) => item.reason === "excluded")
          .reduce((n, item) => n + item.count, 0),
        skipped: omissions
          .filter((item) => item.reason === "limit")
          .reduce((n, item) => n + item.count, 0),
        failed,
      },
      unresolved: [...unresolved]
        .map(([key, count]) => {
          const [rule, reason] = key.split("\0");
          return { rule: rule!, reason: reason!, count };
        })
        .sort((a, b) => SORT(`${a.rule}:${a.reason}`, `${b.rule}:${b.reason}`)),
    },
  };
  if (options.stageTimings) options.stageTimings.project = performance.now() - stageStart;
  options.progress?.({
    phase: "complete",
    completed: capture.files.length,
    total: capture.files.length,
  });
  const serializeStart = performance.now();
  const serializedGraph = JSON.stringify(graph);
  if (options.stageTimings) options.stageTimings.serialize = performance.now() - serializeStart;
  const result: ScanResult = {
    graph,
    serializedGraph,
    digest: (() => {
      const digestStart = performance.now();
      const result = createHash("sha256").update(serializedGraph).digest("hex");
      if (options.stageTimings) options.stageTimings.digest = performance.now() - digestStart;
      return result;
    })(),
    diagnostics: graph.coverage.unresolved.map(
      (item) => `${item.rule}: ${item.reason} (${item.count})`,
    ),
    facts: {
      version: 1,
      entries: cachedEntries,
      links: cachedLinks,
      syntaxContributions: cachedSyntaxContributions,
    },
  };
  if (source.stableReads) {
    recentResults.set(resultKey, result);
    while (recentResults.size > 2) recentResults.delete(recentResults.keys().next().value!);
  }
  return result;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function validCachedFacts(value: unknown): value is SyntaxFactsCache["entries"][string] {
  if (
    !isRecord(value) ||
    typeof value.fileHash !== "string" ||
    !/^[0-9a-f]{64}$/.test(value.fileHash) ||
    typeof value.adapter !== "string" ||
    typeof value.adapterVersion !== "string" ||
    !isRecord(value.facts)
  )
    return false;
  const facts = value.facts;
  if (
    !Array.isArray(facts.imports) ||
    !Array.isArray(facts.declarations) ||
    !Array.isArray(facts.calls) ||
    !Array.isArray(facts.diagnostics)
  )
    return false;
  return (
    facts.diagnostics.every((item) => typeof item === "string") &&
    facts.imports.every(
      (item) =>
        isRecord(item) &&
        typeof item.specifier === "string" &&
        Number.isSafeInteger(item.start) &&
        Number.isSafeInteger(item.end) &&
        (item.start as number) >= 0 &&
        (item.end as number) >= (item.start as number) &&
        Array.isArray(item.bindings) &&
        (item.reExport === undefined || typeof item.reExport === "boolean") &&
        (item.condition === undefined ||
          item.condition === "import" ||
          item.condition === "require") &&
        item.bindings.every(
          (binding) =>
            isRecord(binding) &&
            typeof binding.imported === "string" &&
            typeof binding.local === "string" &&
            typeof binding.typeOnly === "boolean",
        ),
    ) &&
    facts.declarations.every(
      (item) =>
        isRecord(item) &&
        typeof item.name === "string" &&
        Number.isSafeInteger(item.start) &&
        Number.isSafeInteger(item.end) &&
        (item.start as number) >= 0 &&
        (item.end as number) >= (item.start as number) &&
        typeof item.exported === "boolean" &&
        typeof item.typeOnly === "boolean" &&
        (item.container === undefined || typeof item.container === "string") &&
        (item.returnType === undefined || typeof item.returnType === "string"),
    ) &&
    facts.calls.every(
      (item) =>
        isRecord(item) &&
        typeof item.name === "string" &&
        Number.isSafeInteger(item.start) &&
        Number.isSafeInteger(item.end) &&
        (item.start as number) >= 0 &&
        (item.end as number) >= (item.start as number) &&
        (item.receiver === undefined || typeof item.receiver === "string") &&
        (item.shadowed === undefined || typeof item.shadowed === "boolean"),
    ) &&
    (facts.locals === undefined ||
      (Array.isArray(facts.locals) &&
        facts.locals.every(
          (item) =>
            isRecord(item) &&
            typeof item.name === "string" &&
            typeof item.immutable === "boolean" &&
            (item.initializerCall === undefined || typeof item.initializerCall === "string") &&
            (item.awaited === undefined || typeof item.awaited === "boolean"),
        ))) &&
    (facts.gaps === undefined ||
      (Array.isArray(facts.gaps) &&
        facts.gaps.every(
          (item) =>
            isRecord(item) &&
            typeof item.rule === "string" &&
            typeof item.reason === "string" &&
            Number.isSafeInteger(item.start) &&
            Number.isSafeInteger(item.end) &&
            (item.start as number) >= 0 &&
            (item.end as number) >= (item.start as number),
        )))
  );
}
function validSyntaxContribution(
  value: unknown,
): value is NonNullable<SyntaxFactsCache["syntaxContributions"]>[string] {
  if (!isRecord(value) || typeof value.key !== "string") return false;
  if (!Array.isArray(value.nodes) || !Array.isArray(value.evidence)) return false;
  return (
    value.nodes.every(
      (item) => isRecord(item) && typeof item.id === "string" && typeof item.kind === "string",
    ) &&
    value.evidence.every(
      (item) =>
        isRecord(item) &&
        typeof item.id === "string" &&
        typeof item.path === "string" &&
        Number.isSafeInteger(item.start) &&
        Number.isSafeInteger(item.end),
    )
  );
}

/** Parse independent cold files off the request thread; results retain input order. */
let parsePool: Worker[] = [];
let parsePoolLock: Promise<void> = Promise.resolve();
let parseWorkerSequence = 0;
let warmFlagsSet = false;

function setPainterWarmFlags(): void {
  if (warmFlagsSet) return;
  warmFlagsSet = true;
  try {
    // Both flags are supported by Node 22 and harmless when the bundled worker
    // runs under Electron. Keep this best-effort for older staged runtimes.
    setFlagsFromString("--always-sparkplug --no-lazy-feedback-allocation");
  } catch {
    // V8 flag support varies across embedded Node versions.
  }
}

/** Prepare the nested parse workers while the service is starting, not on its first large paint. */
export async function warmPainterParsePool(): Promise<void> {
  setPainterWarmFlags();
  const workerPath =
    typeof __dirname === "string"
      ? resolve(__dirname, "../../painter/dist/painter-worker.cjs")
      : fileURLToPath(new URL("../dist/painter-worker.cjs", import.meta.url));
  if (!existsSync(workerPath)) return;
  const warmSource = (index: number) => `
    import type { Request, Response } from "./types.js";
    export interface Options { enabled?: boolean; label: string; }
    export type WarmState${index} = { kind: "ready"; value: Response } | { kind: "waiting"; retryAt: number };
    export const warmValue${index} = (input: Request, options: Options = { label: "warm" }): Response => {
      const values = input.items?.map((item, position) => ({
        ...item,
        index: position,
        ready: Boolean(options.enabled),
        label: options.label,
        key: "${index}:" + position + ":" + String(item.id ?? "unknown"),
      })) ?? [];
      return { id: input.id, values: values.filter((item) => item.key.length > 0), label: options.label };
    };
    export class WarmService${index} {
      private readonly pending = new Map<string, WarmState${index}>();
      constructor(private readonly callback: (value: Response) => void, private readonly options: Options) {}
      async run(value: Request): Promise<void> {
        if (!value.ok) { this.pending.set(value.id, { kind: "waiting", retryAt: Date.now() + 10 }); return; }
        const result = warmValue${index}(value, { ...this.options, enabled: true, label: "ready" });
        this.pending.set(value.id, { kind: "ready", value: result });
        this.callback(result);
      }
      read(id: string): WarmState${index} | undefined { return this.pending.get(id); }
    }
  `;
  const libFile = resolve(
    dirname(ts.getDefaultLibFilePath({ target: ts.ScriptTarget.Latest })),
    "lib.es5.d.ts",
  );
  const libSource = ts.sys.readFile(libFile);
  // The paint worker handles small edits itself, so warm its adapter as well as
  // the nested workers used for large cold batches.
  for (let sample = 0; sample < 96; sample++)
    javascriptAdapter.parse(
      sample % 2 ? `warm-${sample}.tsx` : `warm-${sample}.ts`,
      warmSource(sample),
    );
  if (libSource) javascriptAdapter.parse("warm-lib.d.ts", libSource);
  // Keep one CPU available to the paint worker while nested workers parse independent files.
  const size = Math.max(1, Math.min(4, cpus().length - 1));
  const ready = parsePoolLock;
  let release!: () => void;
  parsePoolLock = new Promise<void>((resolve) => (release = resolve));
  await ready;
  try {
    while (parsePool.length < size) {
      const worker = new Worker(workerPath);
      worker.unref();
      parsePool.push(worker);
    }
    for (const worker of parsePool) worker.ref();
    await Promise.all(
      parsePool.map(async (worker, workerIndex) => {
        for (let sample = 0; sample < 96; sample++) {
          const id = `warm-parse-${workerIndex}-${parseWorkerSequence++}`;
          await new Promise<void>((resolve, reject) => {
            const cleanup = () => {
              worker.off("message", onMessage);
              worker.off("error", onError);
            };
            const onMessage = (message: WorkerParseResponse | { id?: string }) => {
              if (message.id !== id) return;
              cleanup();
              if ("ok" in message && !message.ok) reject(new Error("parse warmup failed"));
              else resolve();
            };
            const onError = (error: Error) => {
              cleanup();
              reject(error);
            };
            worker.on("message", onMessage);
            worker.once("error", onError);
            const path = sample % 2 ? `warm-${sample}.tsx` : `warm-${sample}.ts`;
            worker.postMessage({
              id,
              action: "parse",
              path,
              source:
                warmSource(sample) +
                (path.endsWith(".tsx")
                  ? `\nexport const component${sample} = <T extends { id: string }>({ id }: T) => <section data-id={id} />;\n`
                  : ""),
            });
          });
        }
        if (libSource) {
          const id = `warm-parse-${workerIndex}-${parseWorkerSequence++}`;
          await new Promise<void>((resolve, reject) => {
            const onMessage = (message: WorkerParseResponse | { id?: string }) => {
              if (message.id !== id) return;
              worker.off("message", onMessage);
              worker.off("error", onError);
              if ("ok" in message && !message.ok) reject(new Error("library warmup failed"));
              else resolve();
            };
            const onError = (error: Error) => {
              worker.off("message", onMessage);
              reject(error);
            };
            worker.on("message", onMessage);
            worker.once("error", onError);
            worker.postMessage({ id, action: "parse", path: "warm-lib.d.ts", source: libSource });
          });
        }
      }),
    );
  } finally {
    for (const worker of parsePool) worker.unref();
    release();
  }
  // Keep service readiness independent of this larger warm-up. It runs in the worker's
  // background and yields between paint passes so real requests can make progress.
  setImmediate(() => {
    void warmPainterEnginePipeline(warmSource).catch(() => undefined);
  });
}

/** Compile the complete parse/link/project path on a bounded in-memory source. */
async function warmPainterEnginePipeline(warmSource: (index: number) => string): Promise<void> {
  const encoder = new TextEncoder();
  const policy = {
    maxFiles: 400,
    maxBytes: 12 * 1024 * 1024,
    maxFileBytes: 64 * 1024,
    maxDepth: 16,
    includeExtensions: [".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".mts", ".cts"],
    excludedPrefixes: [],
  };
  // Exercise the real parse/link/project/digest path and the adapters used by
  // ordinary application trees. Warm files have a distinct namespace and never
  // share an on-disk project root or persisted facts cache with a real project.
  for (let round = 0; round < 3; round++) {
    const contents = new Map<string, Uint8Array>();
    for (let pkg = 0; pkg < 8; pkg++)
      contents.set(
        `packages/warm-${pkg}/package.json`,
        encoder.encode(JSON.stringify({ name: `@warm/pkg-${pkg}`, main: "src/index.ts" })),
      );
    for (let file = 0; file < 320; file++) {
      const packageIndex = file % 8;
      const localIndex = Math.floor(file / 8);
      const path = `packages/warm-${packageIndex}/src/module-${localIndex}.ts`;
      const sample = round * 320 + file;
      const next = (localIndex + 1) % 40;
      contents.set(
        path,
        encoder.encode(
          `import { module${next} } from "./module-${next}.js";\n` +
            `export class Warm${sample} { value = module${next}; run() { return this.value; } }\n` +
            `export const useWarm${sample} = () => ({ value: new Warm${sample}().run() });\n` +
            (file % 24 === 0
              ? `const app = new Hono(); app.get("/warm/${sample}", (c) => c.json({ value: useWarm${sample}() }));\nexport const client${sample} = () => fetch("/warm/${sample}");\n`
              : "") +
            (file % 32 === 0
              ? `const broker = new Broker("warm-${sample}"); broker.publish("warm.event", { value: useWarm${sample}() });\n`
              : "") +
            `${warmSource(sample)}\nexport const module${localIndex} = new Warm${sample}().run();\n`,
        ),
      );
    }
    contents.set(
      "packages/warm-0/src/component.tsx",
      encoder.encode(
        `${warmSource(round * 128 + 128)}\nexport const component${round} = <T extends { id: string }>({ id }: T) => <section data-id={id} />;`,
      ),
    );
    const source: VirtualSource = {
      readConcurrency: 8,
      entries: async function* () {
        for (const [path, bytes] of contents)
          yield { path, size: bytes.byteLength, statKey: `${bytes.byteLength}` };
      },
      read: async (entry) => contents.get(entry.path) ?? new Uint8Array(),
    };
    await paint(source, { policy, signal: new AbortController().signal });
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}
async function parseColdFilesInWorkers(
  jobs: Array<{ index: number; path: string; source: string }>,
): Promise<Map<number, SyntaxFacts> | undefined> {
  let workerPath: string;
  try {
    workerPath =
      typeof __dirname === "string"
        ? resolve(__dirname, "../../painter/dist/painter-worker.cjs")
        : fileURLToPath(new URL("../dist/painter-worker.cjs", import.meta.url));
  } catch {
    return undefined;
  }
  if (jobs.length < 1 || !existsSync(workerPath)) return undefined;
  // Leave two schedulable CPUs for the outer paint worker and service thread. Saturating
  // every other CPU with cold parses can delay the caller's event loop on modest hosts.
  const size = Math.min(Math.max(1, cpus().length - 1), 4, jobs.length);
  let release!: () => void;
  const ready = parsePoolLock;
  parsePoolLock = new Promise<void>((resolve) => (release = resolve));
  await ready;
  const results = new Map<number, SyntaxFacts>();
  let next = 0;
  try {
    while (parsePool.length < size) {
      const worker = new Worker(workerPath);
      worker.unref();
      parsePool.push(worker);
    }
    const workers = parsePool.slice(0, size);
    await Promise.all(
      Array.from({ length: size }, async (_, workerIndex) => {
        const worker = workers[workerIndex]!;
        worker.ref();
        let sequence = 0;
        while (next < jobs.length) {
          const job = jobs[next++];
          if (!job) break;
          const id = `parse-${workerIndex}-${sequence++}`;
          const response = await new Promise<WorkerParseResponse>((resolve, reject) => {
            const onMessage = (message: WorkerParseResponse) => {
              if (!message || message.id !== id) return;
              worker.off("message", onMessage);
              worker.off("error", onError);
              if (!message.ok || !("facts" in message)) reject(new Error("worker parse failed"));
              else resolve(message);
            };
            const onError = (error: Error) => {
              worker.off("message", onMessage);
              reject(error);
            };
            worker.once("message", onMessage);
            worker.once("error", onError);
            worker.postMessage({ id, action: "parse", path: job.path, source: job.source });
          });
          results.set(job.index, response.facts);
        }
      }),
    );
    return results;
  } catch {
    await Promise.all(parsePool.map((worker) => worker.terminate().catch(() => 0)));
    parsePool = [];
    return undefined;
  } finally {
    for (const worker of parsePool) worker.unref();
    release();
  }
}
