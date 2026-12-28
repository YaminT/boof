import { parentPort } from "node:worker_threads";
import ts from "painter-typescript";
import { canonicalDigest } from "./canonical.js";
import { javascriptAdapter } from "./extract/javascript.js";
import {
  clearSyntaxFactsCache,
  paintDirectory,
  paint,
  trustWorkerSyntaxFacts,
  warmPainterParsePool,
} from "./engine.js";
import type { WorkerRequest, WorkerResponse } from "./contracts.js";

if (!parentPort) throw new Error("painter worker requires a parent port");

const factsByRoot = new Map<string, import("./contracts.js").SyntaxFactsCache>();

function validRequest(value: unknown): value is WorkerRequest {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (typeof record.id !== "string" || record.id.length < 1 || record.id.length > 128) return false;
  if (record.action === "cancel") return true;
  if (record.action === "clear-cache") return true;
  if (record.action === "warm") return true;
  if (record.action === "parse")
    return (
      typeof record.path === "string" &&
      record.path.length <= 4096 &&
      typeof record.source === "string" &&
      record.source.length <= 2_097_152
    );
  if (record.action === "paint-directory")
    return (
      typeof record.root === "string" &&
      record.root.length <= 16_384 &&
      typeof record.policy === "object" &&
      record.policy !== null &&
      (record.previousFacts === undefined || typeof record.previousFacts === "object")
    );
  if (record.action === "paint-capture")
    return (
      typeof record.sourceKey === "string" &&
      record.sourceKey.length <= 16_384 &&
      Array.isArray(record.files) &&
      record.files.length <= 25_000 &&
      typeof record.policy === "object" &&
      record.policy !== null &&
      record.files.every(
        (file) =>
          typeof file === "object" &&
          file !== null &&
          typeof (file as Record<string, unknown>).path === "string" &&
          typeof (file as Record<string, unknown>).hash === "string" &&
          (file as Record<string, unknown>).bytes instanceof Uint8Array,
      )
    );
  return (
    record.action === "digest" &&
    typeof record.source === "string" &&
    record.source.length <= 1_048_576
  );
}

parentPort.on("message", (value: unknown) => {
  if (!validRequest(value)) {
    const response: WorkerResponse = { id: "invalid", ok: false, code: "invalid_message" };
    parentPort!.postMessage(response);
    return;
  }
  if (value.action === "cancel") {
    const response: WorkerResponse = { id: value.id, ok: false, code: "cancelled" };
    parentPort!.postMessage(response);
    return;
  }
  if (value.action === "clear-cache") {
    factsByRoot.clear();
    clearSyntaxFactsCache();
    parentPort!.postMessage({ id: value.id, ok: true, action: "clear-cache" });
    return;
  }
  if (value.action === "warm") {
    void warmPainterParsePool().then(
      () => {
        parentPort!.postMessage({ id: value.id, ok: true, action: "warm" });
      },
      () => {
        parentPort!.postMessage({ id: value.id, ok: false, code: "paint_failed" });
      },
    );
    return;
  }
  if (value.action === "paint-directory") {
    const stages: Record<string, number> = {};
    const workerFacts = factsByRoot.get(value.root);
    const previousFacts = value.previousFacts ?? workerFacts;
    void paintDirectory(value.root, {
      policy: value.policy,
      signal: new AbortController().signal,
      ...(previousFacts ? { previousFacts } : {}),
      ...(!value.previousFacts && workerFacts ? { previousFacts: workerFacts } : {}),
      stageTimings: stages,
    }).then(
      (result) => {
        trustWorkerSyntaxFacts(result.facts);
        factsByRoot.set(value.root, result.facts);
        while (factsByRoot.size > 4) factsByRoot.delete(factsByRoot.keys().next().value!);
        parentPort!.postMessage({
          id: value.id,
          ok: true,
          action: "paint-directory",
          digest: result.digest,
          ...(value.includeGraph === false
            ? {}
            : { serializedGraph: result.serializedGraph ?? JSON.stringify(result.graph) }),
          coverage: result.graph.coverage,
          diagnostics: result.diagnostics,
          ...(value.includeFacts ? { factsJson: JSON.stringify(result.facts) } : {}),
          stages,
        });
      },
      () => parentPort!.postMessage({ id: value.id, ok: false, code: "paint_failed" }),
    );
    return;
  }
  if (value.action === "paint-capture") {
    const source = {
      stableReads: true,
      omissions: () => value.omissions,
      async *entries() {
        for (const file of value.files)
          yield { path: file.path, size: file.bytes.length, hash: file.hash };
      },
      async read(entry: import("./contracts.js").VirtualEntry) {
        const file = value.files.find((candidate) => candidate.path === entry.path);
        if (!file) throw new Error("Unknown captured source entry");
        return file.bytes;
      },
    };
    const stages: Record<string, number> = {};
    const workerFacts = factsByRoot.get(value.sourceKey);
    void paint(source, {
      policy: value.policy,
      signal: new AbortController().signal,
      ...(value.previousFacts
        ? { previousFacts: value.previousFacts }
        : workerFacts
          ? { previousFacts: workerFacts }
          : {}),
      stageTimings: stages,
    }).then(
      (result) => {
        trustWorkerSyntaxFacts(result.facts);
        factsByRoot.set(value.sourceKey, result.facts);
        while (factsByRoot.size > 4) factsByRoot.delete(factsByRoot.keys().next().value!);
        parentPort!.postMessage({
          id: value.id,
          ok: true,
          action: "paint-directory",
          digest: result.digest,
          ...(value.includeGraph === false
            ? {}
            : { serializedGraph: result.serializedGraph ?? JSON.stringify(result.graph) }),
          coverage: result.graph.coverage,
          diagnostics: result.diagnostics,
          ...(value.includeFacts ? { factsJson: JSON.stringify(result.facts) } : {}),
          stages,
        });
      },
      () => parentPort!.postMessage({ id: value.id, ok: false, code: "paint_failed" }),
    );
    return;
  }
  if (value.action === "parse") {
    try {
      parentPort!.postMessage({
        id: value.id,
        ok: true,
        facts: javascriptAdapter.parse(value.path, value.source),
      });
    } catch {
      parentPort!.postMessage({ id: value.id, ok: false, code: "parse_failed" });
    }
    return;
  }
  const file = ts.createSourceFile(
    "fixture.ts",
    value.source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const parseErrors =
    (file as typeof file & { parseDiagnostics?: readonly unknown[] }).parseDiagnostics?.length ?? 0;
  if (parseErrors) {
    const response: WorkerResponse = { id: value.id, ok: false, code: "parse_failed" };
    parentPort!.postMessage(response);
    return;
  }
  const digest = canonicalDigest({
    schema: 2,
    statements: file.statements.length,
    source: value.source,
  });
  parentPort!.postMessage({
    id: value.id,
    ok: true,
    digest,
    parsedStatements: file.statements.length,
  } satisfies WorkerResponse);
});
