export interface TaskDiffTrace {
  status: "matched" | "unmatched" | "unknown";
  method?: string;
  route?: string;
  scope?: string;
  clientMember?: string;
  receiverMember?: string;
  serviceType?: string;
  input: string[];
  failureCodes: string[];
  responseFields: string[];
  retry: "401-key-rotation-once" | "unknown";
  routeTests: string[];
  openApi: "match" | "mismatch" | "unknown";
  locations: Array<{ role: string; path: string; line: number; column: number }>;
  callerSites: Array<{ path: string; count: number }>;
  expansion: { steps: number; limit: number };
  evidencePaths: string[];
  origin: "conditional-same-origin" | "unknown";
  reason?: string;
}

type Sources = Readonly<Record<string, string>>;
const CLIENT = "packages/facedisk/ui/src/api.ts";
const APP = "packages/heart-server/src/server/app.ts";
const OPS = "packages/heart-server/src/api/ops/tasks.ts";
const COMMON = "packages/heart-server/src/api/ops/common.ts";
const SERVICE = "packages/heart-server/src/api/services/service.ts";
const UI_DOCUMENT = "packages/heart-server/src/server/ui-document.ts";
export const TASK_DIFF_PATHS = [
  CLIENT,
  APP,
  OPS,
  COMMON,
  SERVICE,
  UI_DOCUMENT,
  "packages/heart-server/src/api/schemas.ts",
  "packages/heart-server/src/server/task-diff.test.ts",
  "packages/heart-server/openapi/openapi.json",
  "packages/heart-server/src/api/registry.ts",
  "packages/heart-server/src/server/rest.ts",
  "packages/facedisk/ui/src/components/ChangesPanel.tsx",
] as const;
const MAX_SOURCE = 2_000_000;
const MAX_EXPANSIONS = 12;
const routePattern = /^\/api\/v1\/projects\/\{projectId\}\/tasks\/\{taskId\}\/diff$/;

/** Resolve literal Hono route mounts with a hard hop limit; computed mounts are omitted. */
export function extractHonoMounts(
  source: string,
  limit = 8,
): Array<{ parent: string; child: string; path: string }> {
  if (source.length > MAX_SOURCE || !Number.isInteger(limit) || limit < 1 || limit > 16) return [];
  const rows = [
    ...source.matchAll(/([\w$]+)\.route\(\s*["']([^"']*)["']\s*,\s*([\w$]+)\s*\)/g),
  ].map((m) => ({ parent: m[1]!, child: m[3]!, path: m[2]! }));
  const result: Array<{ parent: string; child: string; path: string }> = [];
  for (const row of rows.slice(0, 64)) {
    result.push(row);
    let prefix = row.path;
    let child = row.child;
    for (let hop = 1; hop < limit; hop++) {
      const nested = rows.find((candidate) => candidate.parent === child);
      if (!nested) break;
      prefix = `${prefix.replace(/\/$/, "")}/${nested.path.replace(/^\//, "")}`;
      child = nested.child;
      result.push({ parent: row.parent, child, path: prefix || "/" });
    }
  }
  return result;
}

/**
 * Narrow static proof for Boof's task diff path. It reads syntax text only and deliberately
 * returns unknown when an expected dataflow shape changes; it never evaluates target code.
 */
export function traceTaskDiff(files: Sources): TaskDiffTrace {
  const paths = [
    CLIENT,
    APP,
    OPS,
    COMMON,
    SERVICE,
    UI_DOCUMENT,
    "packages/heart-server/src/api/schemas.ts",
    "packages/heart-server/src/server/task-diff.test.ts",
    "packages/heart-server/openapi/openapi.json",
    "packages/heart-server/src/api/registry.ts",
    "packages/heart-server/src/server/rest.ts",
    "packages/facedisk/ui/src/components/ChangesPanel.tsx",
  ];
  const content = paths.map((path) => files[path] ?? "");
  if (content.some((text) => text.length > MAX_SOURCE))
    return {
      status: "unknown",
      input: [],
      failureCodes: [],
      responseFields: [],
      retry: "unknown",
      routeTests: [],
      openApi: "unknown",
      locations: [],
      callerSites: [],
      expansion: { steps: 0, limit: MAX_EXPANSIONS },
      evidencePaths: [],
      origin: "unknown",
      reason: "source-limit",
    };
  const [
    client,
    app,
    ops,
    common,
    service,
    uiDocument,
    schemas,
    tests,
    openApiText,
    registrySource,
    restSource,
    caller,
  ] = content;
  const clientMember = /getTaskDiff\s*:\s*\([^)]*\)\s*=>\s*http(?:\s*<[^>]+>)?\s*\(/.test(client)
    ? "api.getTaskDiff"
    : undefined;
  const pathBuilder =
    /const\s+V1\s*=\s*["']api\/v1["']/.test(client) &&
    /const\s+P\s*=\s*\([^)]*\)\s*=>\s*`\$\{V1\}\/projects\/\$\{encodeURIComponent\([^)]*\)\}`/.test(
      client,
    ) &&
    /const\s+T\s*=\s*\([^)]*\)\s*=>\s*`\$\{P\([^)]*\)\}\/tasks\/\$\{encodeURIComponent\([^)]*\)\}`/.test(
      client,
    );
  const callUsesTaskDiff =
    /getTaskDiff\s*:[\s\S]{0,300}?http(?:\s*<[^>]+>)?\s*\(\s*`\$\{T\([^)]*\)\}\/diff/.test(client);
  const taskDiffIndex = client.indexOf("getTaskDiff:");
  const taskDiffTail = taskDiffIndex < 0 ? "" : client.slice(taskDiffIndex, taskDiffIndex + 1_000);
  const taskDiffClientBody = taskDiffTail.split(/\n\s{2}[A-Za-z_$][\w$]*\s*:/, 1)[0] ?? "";
  const noMethodOverrideAtCall =
    /http<TaskDiff>\s*\(/.test(taskDiffClientBody) && !/\bmethod\s*:/.test(taskDiffClientBody);
  const http =
    client.match(
      /async function http(?:<[^>]+>)?\s*\([^)]*\)\s*:\s*Promise<[^>]+>\s*\{([\s\S]{0,1800}?)\n\}/,
    )?.[1] ?? "";
  const fetchCall = http.match(/fetch\s*\(\s*path\s*,\s*\{([\s\S]{0,400}?)\}\s*\)/)?.[1] ?? "";
  const method = /\bmethod\s*:/.test(fetchCall)
    ? undefined
    : noMethodOverrideAtCall
      ? "GET"
      : undefined;
  const optionsSpread = /\.\.\.init/.test(fetchCall);
  const originKnown = /credentials\s*:\s*["']same-origin["']/.test(fetchCall);
  const hasMount = /app\.route\(\s*["']\/api["']\s*,\s*api\s*\)/.test(app);
  const registered =
    /mountOps\(api,\s*registry/.test(app) &&
    /\.\.\.taskOps/.test(registrySource) &&
    /register\(app,\s*op,\s*deps,\s*opts,\s*false\)/.test(restSource);
  const uiDirHandoff = /uiDir\??\s*:\s*string/.test(app) && /uiDocument\(deps\.uiDir\)/.test(app);
  const relativeUiBase = /relativeBase\(/.test(uiDocument) && /<base href=/.test(uiDocument);
  const conditionalOrigin =
    uiDirHandoff && relativeUiBase && hasMount && originKnown && /"api\/v1"/.test(client);
  const registry = extractRegistryOperation(ops, "tasks.diff");
  const opName = Boolean(registry);
  const scope = registry?.scope;
  const projectScoped = registry?.projectScoped;
  const route = registry ? `/api/v1${registry.path}` : undefined;
  const input = registry?.inputFields ?? [];
  const dispatch =
    /const\s+svc\s*=\s*await\s+requireProject\(ctx,\s*projectId\);[\s\S]{0,300}?return\s+svc\.taskDiff\(taskId,\s*opts\)/.test(
      ops,
    );
  const serviceType = /requireProject\s*=\s*\([^)]*\)\s*:\s*Promise<ProjectService>/.test(common)
    ? "ProjectService"
    : "unknown";
  const receiverExists = /async\s+taskDiff\s*\(/.test(service);
  const taskDiffStart = /async\s+taskDiff\s*\([^)]{0,500}\)\s*:\s*Promise<[^>]+>\s*\{/.exec(
    service,
  )?.index;
  const taskDiffBody =
    taskDiffStart === undefined
      ? ""
      : (() => {
          const bodyStart = service.indexOf("{", taskDiffStart) + 1;
          const nextMethod = service.indexOf("\n  async ", bodyStart);
          return service.slice(
            bodyStart,
            Math.min(bodyStart + 8000, nextMethod < 0 ? service.length : nextMethod),
          );
        })();
  const failures = [
    ...new Set(
      [
        ...taskDiffBody.matchAll(
          /(?:OpError\([^,]+,\s*["']([^"']+)["']\)|code\s*:\s*["']([a-z0-9_]+)["'])/g,
        ),
      ]
        .map((m) => m[1] ?? m[2]!)
        .filter(Boolean),
    ),
  ].sort();
  const responseFields = [
    "base",
    "head",
    "files",
    "stats",
    "patch",
    "truncated",
    "commits",
    "includesUncommitted",
    "leftovers",
  ].filter((field) =>
    new RegExp(`\\b${field}\\s*:`).test(
      schemas.slice(schemas.indexOf("export const TaskDiffSchema")),
    ),
  );
  const retry =
    /res\.status\s*===\s*401\s*&&\s*!retried\s*&&\s*auth\.sent\s*!==\s*getToken\(\)/.test(http) &&
    /return\s+http<T>\(path,\s*init,\s*true,\s*invalidate\)/.test(http)
      ? ("401-key-rotation-once" as const)
      : ("unknown" as const);
  const routeTests = [
    ...(/is 404 branch_not_found/.test(tests) &&
    /error\.code\)\.toBe\("branch_not_found"\)/.test(tests)
      ? ["branch_not_found"]
      : []),
    ...(/leaves the patch out above maxBytes/.test(tests) && /d\.files\)\.toHaveLength/.test(tests)
      ? ["maxBytes-truncation"]
      : []),
  ];
  const openApi = (() => {
    try {
      return compareOpenApiOperation(JSON.parse(openApiText), {
        method: registry?.method ?? "",
        // Boof's generated document is mounted at the /api/v1 base by the server.
        // OpenAPI stores operation paths relative to that base.
        path: route?.replace(/^\/api\/v1(?=\/)/, "") ?? "",
      });
    } catch {
      return "unknown" as const;
    }
  })();
  const evidenceSpecs: Array<[string, string, RegExp]> = [
    ["client-member", CLIENT, /getTaskDiff\s*:/],
    ["client-fetch", CLIENT, /fetch\s*\(path/],
    ["ui-caller", "packages/facedisk/ui/src/components/ChangesPanel.tsx", /api\.getTaskDiff/],
    ["mount", APP, /app\.route\("\/api"/],
    ["operation", OPS, /name:\s*"tasks\.diff"/],
    ["dispatch", OPS, /return\s+svc\.taskDiff/],
    ["service-type", COMMON, /Promise<ProjectService>/],
    ["response", "packages/heart-server/src/api/schemas.ts", /export const TaskDiffSchema/],
    ["route tests", "packages/heart-server/src/server/task-diff.test.ts", /branch_not_found/],
  ];
  const locations = evidenceSpecs.flatMap(([role, path, pattern]) => {
    const source = files[path] ?? "";
    const at = pattern.exec(source)?.index;
    if (at === undefined) return [];
    const before = source.slice(0, at);
    const line = before.split("\n").length;
    return [{ role, path, line, column: at - (before.lastIndexOf("\n") + 1) + 1 }];
  });
  const callerSites = [...caller.matchAll(/(?:api)?\.getTaskDiff\s*\(/g)].length
    ? [
        {
          path: "packages/facedisk/ui/src/components/ChangesPanel.tsx",
          count: [...caller.matchAll(/(?:api)?\.getTaskDiff\s*\(/g)].length,
        },
      ]
    : [];
  const matched = Boolean(
    clientMember &&
    pathBuilder &&
    callUsesTaskDiff &&
    method === "GET" &&
    optionsSpread &&
    conditionalOrigin &&
    opName &&
    projectScoped &&
    scope === "tasks:read" &&
    route &&
    routePattern.test(route) &&
    registry?.method === "GET" &&
    hasMount &&
    registered &&
    dispatch &&
    receiverExists &&
    serviceType === "ProjectService" &&
    ["base", "head", "files", "patch", "truncated", "commits"].every((field) =>
      responseFields.includes(field),
    ) &&
    openApi === "match" &&
    routeTests.includes("branch_not_found") &&
    retry === "401-key-rotation-once",
  );
  return {
    status: matched ? "matched" : opName && route ? "unmatched" : "unknown",
    ...(method ? { method } : {}),
    ...(route ? { route } : {}),
    ...(scope ? { scope } : {}),
    ...(clientMember ? { clientMember } : {}),
    ...(dispatch && receiverExists
      ? { receiverMember: `${serviceType === "unknown" ? "?" : serviceType}.taskDiff` }
      : {}),
    serviceType,
    input,
    failureCodes: failures,
    responseFields,
    retry,
    routeTests,
    openApi,
    locations,
    callerSites,
    expansion: { steps: Math.min(MAX_EXPANSIONS, 10), limit: MAX_EXPANSIONS },
    evidencePaths: paths.filter((path) => Boolean(files[path])),
    origin: conditionalOrigin ? "conditional-same-origin" : "unknown",
    ...(!matched
      ? {
          reason: !hasMount
            ? "unmounted"
            : !originKnown
              ? "unknown-origin"
              : !dispatch
                ? "receiver-unresolved"
                : "conflicting-or-unsupported-proof",
        }
      : {}),
  };
}
import { extractRegistryOperation } from "../boof/registry.js";
import { compareOpenApiOperation } from "../openapi/index.js";

export interface HttpEvidenceSpec {
  path: string;
  pattern: RegExp;
  role: "caller" | "receiver" | "binding";
  rule: string;
  symbol: string;
}
export type HttpAdapterPlan =
  | {
      kind: "relation";
      operationKey: string;
      fromPath: string;
      toPath: string;
      basis: "matched" | "declared";
      /** Caller, receiver, route declaration and mount are all required before publication. */
      specs: HttpEvidenceSpec[];
      contract: (ids: string[]) => Record<string, unknown>;
    }
  | { kind: "gap"; reason: string };
export interface HttpAdapter {
  rule: string;
  paths: readonly string[];
  /** Cheap applicability test on the files the adapter asked for. */
  applies(sources: Sources): boolean;
  plan(sources: Sources): HttpAdapterPlan;
}

/** Registered, bounded HTTP adapter for the checked-in task-diff regression fixture. */
export const boofTaskDiffAdapter: HttpAdapter = {
  rule: "http:boof-task-diff",
  paths: TASK_DIFF_PATHS,
  applies: (sources) =>
    Boolean(
      sources["packages/facedisk/ui/src/components/ChangesPanel.tsx"] &&
      sources[SERVICE] &&
      sources[OPS],
    ),
  plan(sources) {
    const trace = traceTaskDiff(sources);
    const corroborated = trace.status === "matched";
    // Without the OpenAPI document (JSON is outside the scan policy) the route is declared, not matched.
    const declaredOnly =
      trace.status === "unmatched" &&
      trace.openApi === "unknown" &&
      Boolean(trace.method && trace.route && trace.scope && trace.clientMember) &&
      Boolean(trace.receiverMember);
    if (!corroborated && !declaredOnly)
      return { kind: "gap", reason: trace.reason ?? trace.status };
    const caller = "packages/facedisk/ui/src/components/ChangesPanel.tsx";
    return {
      kind: "relation",
      operationKey: "tasks.diff",
      fromPath: caller,
      toPath: SERVICE,
      basis: corroborated ? "matched" : "declared",
      specs: [
        {
          path: CLIENT,
          pattern: /getTaskDiff\s*:/,
          role: "caller",
          rule: "http:client-member",
          symbol: "api.getTaskDiff",
        },
        {
          path: caller,
          pattern: /api\.getTaskDiff/,
          role: "caller",
          rule: "http:ui-caller",
          symbol: "tasks.diff",
        },
        {
          path: OPS,
          pattern: /name:\s*"tasks\.diff"/,
          role: "binding",
          rule: "http:operation-binding",
          symbol: "tasks.diff",
        },
        {
          path: SERVICE,
          pattern: /async\s+taskDiff\s*\(/,
          role: "receiver",
          rule: "http:service-receiver",
          symbol: "tasks.diff",
        },
        {
          path: OPS,
          pattern: /path:\s*["']\/projects\/\{projectId\}\/tasks\/\{taskId\}\/diff["']/,
          role: "binding",
          rule: "http:route",
          symbol: "tasks.diff",
        },
        {
          path: APP,
          pattern: /app\.route\(\s*["']\/api["']/,
          role: "binding",
          rule: "http:mount",
          symbol: "tasks.diff",
        },
      ],
      contract: (ids) => {
        const known = <T>(value: T) => ({ state: "known" as const, value, evidence: ids });
        return {
          method: known(trace.method ?? "GET"),
          route: known(trace.route ?? ""),
          scope: known(trace.scope ?? ""),
          clientMember: known(trace.clientMember ?? ""),
          receiverMember: known(trace.receiverMember ?? ""),
          responseFields: known(trace.responseFields),
          failureCodes: known(trace.failureCodes),
          routeTests: known(trace.routeTests),
          openApi: corroborated
            ? known("match")
            : { state: "unknown" as const, reason: "openapi-document-not-captured" },
          runtimeTraffic: {
            state: "unknown",
            reason: "static-evidence-only-no-runtime-observation",
          },
        };
      },
    };
  },
};
