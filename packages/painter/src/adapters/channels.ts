import ts from "painter-typescript";
import type {
  ContractField,
  EvidenceFact,
  EvidenceId,
  NodeId,
  RelationFact,
} from "../contracts.js";

export interface ChannelObservation {
  fromPath: string;
  toPath?: string;
  channel: "stream" | "event" | "resource";
  operationKey: string;
  basis: RelationFact["basis"];
  contract: NonNullable<RelationFact["contract"]>;
  channelResource?: string;
  channelLeg?: "publisher" | "consumer";
  evidence: Array<{
    path: string;
    start: number;
    end: number;
    role: EvidenceFact["role"];
    rule: string;
    symbol: string;
  }>;
}

type ParsedFile = { path: string; text: string; source: ts.SourceFile };
type Binding = {
  file: ParsedFile;
  instance: string;
  method: string;
  args: ts.NodeArray<ts.Expression>;
  start: number;
  end: number;
};
type SourceEvidence = ChannelObservation["evidence"][number];
const known = <T>(value: T): ContractField<T> => ({ state: "known", value, evidence: [] });
const unknown = (reason: string): ContractField<never> => ({ state: "unknown", reason });
const literal = (node: ts.Expression | undefined): string | undefined =>
  node && ts.isStringLiteral(node) ? node.text : undefined;

const CHANNEL_MARKERS = [
  "connectEventStream",
  "useLive",
  "readSse",
  "Broker",
  "Database",
  ".route",
] as const;

/** Cheap lexical gate for files that can contain a currently supported channel shape. */
export function channelCandidatePaths(files: Readonly<Record<string, string>>): string[] {
  return Object.entries(files)
    .filter(([, text]) => CHANNEL_MARKERS.some((marker) => text.includes(marker)))
    .map(([path]) => path)
    .sort((a, b) => a.localeCompare(b));
}

function parsedFiles(files: Readonly<Record<string, string>>): ParsedFile[] {
  return Object.entries(files)
    .filter(([, text]) => CHANNEL_MARKERS.some((marker) => text.includes(marker)))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([path, text]) => ({
      path,
      text,
      source: ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS),
    }));
}

function channelCalls(file: ParsedFile): Binding[] {
  const instances = new Map<string, { type: "Broker" | "Database"; identity: string }>();
  const out: Binding[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      ts.isNewExpression(node.initializer) &&
      ts.isIdentifier(node.initializer.expression)
    ) {
      const type = node.initializer.expression.text;
      const identity = literal(node.initializer.arguments?.[0]);
      if ((type === "Broker" || type === "Database") && identity)
        instances.set(node.name.text, { type, identity });
    }
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression)
    ) {
      const instance = node.expression.expression.text;
      const bound = instances.get(instance);
      if (bound)
        out.push({
          file,
          instance: bound.identity,
          method: `${bound.type}.${node.expression.name.text}`,
          args: node.arguments,
          start: node.getStart(file.source),
          end: node.end,
        });
    }
    ts.forEachChild(node, visit);
  };
  visit(file.source);
  return out;
}

function relativeModule(
  from: string,
  specifier: string,
  files: ParsedFile[],
): ParsedFile | undefined {
  if (!specifier.startsWith(".")) return undefined;
  const parts = from.split("/");
  parts.pop();
  for (const part of specifier.split("/")) {
    if (part === "." || part === "") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  let base = parts.join("/");
  if (/\.(?:js|jsx|mjs|cjs)$/.test(base)) base = base.replace(/\.(?:js|jsx|mjs|cjs)$/, "");
  return files.find(
    (file) =>
      file.path === base || [".ts", ".tsx", ".js", ".jsx"].some((ext) => file.path === base + ext),
  );
}

function fetchSseTrace(file: ParsedFile, files: ParsedFile[]): SourceEvidence[] | undefined {
  let useLive: ts.FunctionDeclaration | undefined;
  let connect: ts.CallExpression | undefined;
  let helperImport: ts.ImportDeclaration | undefined;
  for (const statement of file.source.statements) {
    if (
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      statement.importClause?.namedBindings &&
      ts.isNamedImports(statement.importClause.namedBindings) &&
      statement.importClause.namedBindings.elements.some(
        (element) => element.name.text === "connectEventStream",
      )
    )
      helperImport = statement;
    if (ts.isFunctionDeclaration(statement) && statement.name?.text === "useLive")
      useLive = statement;
  }
  if (!useLive || !helperImport || !ts.isStringLiteral(helperImport.moduleSpecifier))
    return undefined;
  const clientCalls: ts.CallExpression[] = [];
  const findClient = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "connectEventStream"
    )
      clientCalls.push(node);
    ts.forEachChild(node, findClient);
  };
  findClient(file.source);
  if (!clientCalls.length) return undefined;
  const useLiveCallsStart = (node: ts.Node): boolean => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "start"
    )
      return true;
    return ts.forEachChild(node, useLiveCallsStart) ?? false;
  };
  if (!useLiveCallsStart(useLive)) return undefined;
  connect = clientCalls[0];
  const helper = relativeModule(file.path, helperImport.moduleSpecifier.text, files);
  if (!helper) return undefined;
  let fetchCall: ts.CallExpression | undefined;
  let fetchValue: ts.VariableDeclaration | undefined;
  let readCall: ts.CallExpression | undefined;
  let localReader: ts.FunctionDeclaration | undefined;
  let parserImport: ts.ImportDeclaration | undefined;
  const findHelperCalls = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      if (ts.isIdentifier(node.expression) && node.expression.text === "fetch") fetchCall = node;
      if (
        fetchValue &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === fetchValue.name.getText(helper.source)
      )
        fetchCall = node;
      if (ts.isIdentifier(node.expression) && node.expression.text === "readSse") readCall = node;
    }
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      node.name.text === "doFetch"
    ) {
      const containsFetch = (child: ts.Node): boolean =>
        (ts.isIdentifier(child) && child.text === "fetch") ||
        (ts.forEachChild(child, containsFetch) ?? false);
      if (containsFetch(node.initializer)) fetchValue = node;
    }
    if (ts.isFunctionDeclaration(node) && node.name?.text === "readSse") localReader = node;
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      node.importClause?.namedBindings &&
      ts.isNamedImports(node.importClause.namedBindings) &&
      node.importClause.namedBindings.elements.some((element) => element.name.text === "readSse")
    )
      parserImport = node;
    ts.forEachChild(node, findHelperCalls);
  };
  findHelperCalls(helper.source);
  if ((!fetchCall && !fetchValue) || !readCall) return undefined;
  const parser =
    parserImport && ts.isStringLiteral(parserImport.moduleSpecifier)
      ? relativeModule(helper.path, parserImport.moduleSpecifier.text, files)
      : undefined;
  let reader = localReader;
  if (!reader && parser)
    for (const statement of parser.source.statements)
      if (ts.isFunctionDeclaration(statement) && statement.name?.text === "readSse")
        reader = statement;
  if (!reader) return undefined;
  return [
    {
      path: file.path,
      start: useLive.getStart(file.source),
      end: useLive.end,
      role: "caller",
      rule: "stream:use-live-subscription",
      symbol: "useLive",
    },
    {
      path: file.path,
      start: connect!.getStart(file.source),
      end: connect!.end,
      role: "caller",
      rule: "stream:connect-event-stream",
      symbol: "connectEventStream",
    },
    {
      path: helper.path,
      start: fetchCall?.getStart(helper.source) ?? fetchValue!.getStart(helper.source),
      end: fetchCall?.end ?? fetchValue!.end,
      role: "definition",
      rule: "stream:fetch-transport",
      symbol: fetchCall
        ? fetchValue
          ? "fetch-backed doFetch call"
          : "fetch"
        : "fetch-backed doFetch",
    },
    {
      path: helper.path,
      start: readCall.getStart(helper.source),
      end: readCall.end,
      role: "definition",
      rule: "stream:sse-reader-call",
      symbol: "readSse",
    },
    {
      path: parser?.path ?? helper.path,
      start: reader.getStart(parser?.source ?? helper.source),
      end: reader.end,
      role: "definition",
      rule: "stream:sse-reader-definition",
      symbol: "readSse",
    },
  ];
}

function sseObservations(files: ParsedFile[]): ChannelObservation[] {
  const clients: Array<{
    file: ParsedFile;
    endpoint: string;
    start: number;
    end: number;
    trace: SourceEvidence[];
  }> = [];
  const handlers: Array<{
    file: ParsedFile;
    route: string;
    handler: string;
    start: number;
    end: number;
    mountStart: number;
    mountEnd: number;
  }> = [];
  for (const file of files) {
    const trace = fetchSseTrace(file, files);
    const mounts = new Map<string, ts.CallExpression>();
    const findMounts = (node: ts.Node): void => {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "route" &&
        literal(node.arguments[0]) === "/api" &&
        node.arguments[1] &&
        ts.isIdentifier(node.arguments[1])
      )
        mounts.set(node.arguments[1].text, node);
      ts.forEachChild(node, findMounts);
    };
    findMounts(file.source);
    const constants = new Map<string, string>();
    const collect = (node: ts.Node): void => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
        const value = literal(node.initializer);
        if (value) constants.set(node.name.text, value);
      }
      ts.forEachChild(node, collect);
    };
    collect(file.source);
    const visit = (node: ts.Node): void => {
      if (
        trace &&
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "connectEventStream"
      ) {
        const arg = node.arguments[0];
        if (arg && ts.isObjectLiteralExpression(arg))
          for (const property of arg.properties) {
            if (!ts.isPropertyAssignment(property) || property.name.getText(file.source) !== "url")
              continue;
            const value =
              literal(property.initializer) ??
              (ts.isIdentifier(property.initializer)
                ? constants.get(property.initializer.text)
                : undefined);
            if (value)
              clients.push({
                file,
                endpoint: value,
                start: node.getStart(file.source),
                end: node.end,
                trace,
              });
          }
      }
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.arguments.length >= 2
      ) {
        const route = literal(node.arguments[0]);
        const handler = node.arguments.at(-1)!;
        const router = ts.isIdentifier(node.expression.expression)
          ? node.expression.expression.text
          : "";
        const mount = mounts.get(router);
        if (
          route &&
          mount &&
          /\.get$/.test(node.expression.getText(file.source)) &&
          (ts.isIdentifier(handler) ||
            ts.isArrowFunction(handler) ||
            ts.isFunctionExpression(handler))
        )
          handlers.push({
            file,
            route,
            handler: ts.isIdentifier(handler) ? handler.text : `GET ${route}`,
            start: node.getStart(file.source),
            end: node.end,
            mountStart: mount.getStart(file.source),
            mountEnd: mount.end,
          });
      }
      ts.forEachChild(node, visit);
    };
    if (trace) visit(file.source);
    else {
      const visitServer = (node: ts.Node): void => {
        if (
          ts.isCallExpression(node) &&
          ts.isPropertyAccessExpression(node.expression) &&
          node.arguments.length >= 2
        ) {
          const route = literal(node.arguments[0]);
          const handler = node.arguments.at(-1)!;
          const router = ts.isIdentifier(node.expression.expression)
            ? node.expression.expression.text
            : "";
          const mount = mounts.get(router);
          if (
            route &&
            mount &&
            /\.get$/.test(node.expression.getText(file.source)) &&
            (ts.isIdentifier(handler) ||
              ts.isArrowFunction(handler) ||
              ts.isFunctionExpression(handler))
          )
            handlers.push({
              file,
              route,
              handler: ts.isIdentifier(handler) ? handler.text : `GET ${route}`,
              start: node.getStart(file.source),
              end: node.end,
              mountStart: mount.getStart(file.source),
              mountEnd: mount.end,
            });
        }
        ts.forEachChild(node, visitServer);
      };
      visitServer(file.source);
    }
  }
  const observations: ChannelObservation[] = [];
  for (const client of clients)
    for (const server of handlers) {
      const route = client.endpoint.replace(/^api\//, "/").replace(/^\//, "/");
      if (!route.endsWith(server.route)) continue;
      const common = {
        route: known(server.route),
        transport: known("SSE over fetch"),
        retry: unknown("static-retry-policy-not-established"),
        ordering: unknown("stream-ordering-not-established"),
        delivery: unknown("delivery-guarantee-not-established"),
      };
      observations.push({
        fromPath: client.file.path,
        toPath: server.file.path,
        channel: "stream",
        operationKey: `${server.route}:subscription`,
        basis: "matched",
        contract: { ...common, phase: known("subscription") },
        evidence: [
          ...client.trace,
          {
            path: client.file.path,
            start: client.start,
            end: client.end,
            role: "caller",
            rule: "stream:fetch-sse-subscription",
            symbol: "connectEventStream",
          },
          {
            path: server.file.path,
            start: server.start,
            end: server.end,
            role: "receiver",
            rule: "stream:mounted-handler",
            symbol: server.handler,
          },
          {
            path: server.file.path,
            start: server.mountStart,
            end: server.mountEnd,
            role: "binding",
            rule: "stream:api-mount",
            symbol: "/api",
          },
        ],
      });
      observations.push({
        fromPath: server.file.path,
        toPath: client.file.path,
        channel: "stream",
        operationKey: `${server.route}:delivery`,
        basis: "matched",
        contract: { ...common, phase: known("delivery") },
        evidence: [
          ...client.trace,
          {
            path: server.file.path,
            start: server.start,
            end: server.end,
            role: "receiver",
            rule: "stream:server-delivery",
            symbol: server.handler,
          },
          {
            path: server.file.path,
            start: server.mountStart,
            end: server.mountEnd,
            role: "binding",
            rule: "stream:api-mount",
            symbol: "/api",
          },
          {
            path: client.file.path,
            start: client.start,
            end: client.end,
            role: "caller",
            rule: "stream:client-reader",
            symbol: "connectEventStream",
          },
        ],
      });
    }
  return observations;
}

export function analyzeChannels(files: Readonly<Record<string, string>>): ChannelObservation[] {
  const parsed = parsedFiles(files);
  const observations = sseObservations(parsed);
  const publishers: Array<{ binding: Binding; topic: string }> = [];
  const subscribers: Array<{ binding: Binding; topic: string }> = [];
  for (const file of parsed)
    for (const binding of channelCalls(file)) {
      const topic = literal(binding.args[0]);
      if (binding.method === "Broker.publish" && topic) publishers.push({ binding, topic });
      if (binding.method === "Broker.subscribe" && topic) subscribers.push({ binding, topic });
      const storeMethod = binding.method.slice("Database.".length);
      if (
        binding.method.startsWith("Database.") &&
        ["get", "find", "select", "query", "insert", "update", "delete", "upsert"].includes(
          storeMethod,
        )
      ) {
        const access = ["get", "find", "select", "query"].includes(storeMethod) ? "read" : "write";
        observations.push({
          fromPath: file.path,
          channel: "resource",
          operationKey: `store:${binding.instance}:${storeMethod}`,
          basis: "declared",
          contract: {
            resource: known(binding.instance),
            access: known(access),
            ordering: unknown("store-ordering-not-established"),
          },
          evidence: [
            {
              path: file.path,
              start: binding.start,
              end: binding.end,
              role: "binding",
              rule: "store:literal-binding-access",
              symbol: storeMethod,
            },
          ],
        });
      }
    }
  for (const publisher of publishers)
    for (const subscriber of subscribers) {
      if (
        publisher.binding.instance !== subscriber.binding.instance ||
        publisher.topic !== subscriber.topic
      )
        continue;
      observations.push({
        fromPath: publisher.binding.file.path,
        toPath: subscriber.binding.file.path,
        channel: "event",
        operationKey: `${publisher.binding.instance}:${publisher.topic}`,
        channelResource: `${publisher.binding.instance}:${publisher.topic}`,
        channelLeg: "publisher",
        basis: "matched",
        contract: {
          broker: known(publisher.binding.instance),
          topic: known(publisher.topic),
          leg: known("publisher"),
          delivery: unknown("broker-delivery-semantics-not-established"),
          ordering: unknown("broker-ordering-not-established"),
          retries: unknown("broker-retry-policy-not-established"),
        },
        evidence: [
          {
            path: publisher.binding.file.path,
            start: publisher.binding.start,
            end: publisher.binding.end,
            role: "caller",
            rule: "broker:literal-publish",
            symbol: "publish",
          },
          {
            path: subscriber.binding.file.path,
            start: subscriber.binding.start,
            end: subscriber.binding.end,
            role: "receiver",
            rule: "broker:literal-subscribe",
            symbol: "subscribe",
          },
        ],
      });
      observations.push({
        fromPath: publisher.binding.file.path,
        toPath: subscriber.binding.file.path,
        channel: "event",
        operationKey: `${publisher.binding.instance}:${publisher.topic}`,
        channelResource: `${publisher.binding.instance}:${publisher.topic}`,
        channelLeg: "consumer",
        basis: "matched",
        contract: {
          broker: known(publisher.binding.instance),
          topic: known(publisher.topic),
          leg: known("consumer"),
          delivery: unknown("broker-delivery-semantics-not-established"),
          ordering: unknown("broker-ordering-not-established"),
          retries: unknown("broker-retry-policy-not-established"),
        },
        evidence: [
          {
            path: subscriber.binding.file.path,
            start: subscriber.binding.start,
            end: subscriber.binding.end,
            role: "receiver",
            rule: "broker:literal-subscribe",
            symbol: "subscribe",
          },
        ],
      });
    }
  return observations.sort((a, b) =>
    `${a.channel}:${a.fromPath}:${a.toPath ?? ""}:${a.operationKey}`.localeCompare(
      `${b.channel}:${b.fromPath}:${b.toPath ?? ""}:${b.operationKey}`,
    ),
  );
}

/** Count unsupported dynamic channel shapes without exposing their runtime values. */
export function unresolvedChannelFacts(
  files: Readonly<Record<string, string>>,
): Array<{ rule: string; reason: string }> {
  const issues: Array<{ rule: string; reason: string }> = [];
  for (const file of parsedFiles(files)) {
    const constants = new Map<string, string>();
    const collect = (node: ts.Node): void => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
        const value = literal(node.initializer);
        if (value) constants.set(node.name.text, value);
      }
      ts.forEachChild(node, collect);
    };
    collect(file.source);
    const visit = (node: ts.Node): void => {
      if (
        ts.isNewExpression(node) &&
        ts.isIdentifier(node.expression) &&
        ["Broker", "Database"].includes(node.expression.text) &&
        !literal(node.arguments?.[0])
      )
        issues.push({
          rule: node.expression.text === "Broker" ? "broker:identity" : "store:identity",
          reason: "dynamic-identity",
        });
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "connectEventStream"
      ) {
        const options = node.arguments[0];
        const url =
          options && ts.isObjectLiteralExpression(options)
            ? options.properties.find(
                (item) => ts.isPropertyAssignment(item) && item.name.getText(file.source) === "url",
              )
            : undefined;
        const value =
          url && ts.isPropertyAssignment(url)
            ? (literal(url.initializer) ??
              (ts.isIdentifier(url.initializer) ? constants.get(url.initializer.text) : undefined))
            : undefined;
        if (url && ts.isPropertyAssignment(url) && !value)
          issues.push({ rule: "stream:endpoint", reason: "dynamic-endpoint" });
      }
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        ["publish", "subscribe"].includes(node.expression.name.text) &&
        !literal(node.arguments[0])
      )
        issues.push({ rule: "broker:topic", reason: "dynamic-topic" });
      ts.forEachChild(node, visit);
    };
    visit(file.source);
  }
  return issues.sort((a, b) => `${a.rule}:${a.reason}`.localeCompare(`${b.rule}:${b.reason}`));
}

export function bindObservationEvidence(
  observation: ChannelObservation,
  ids: EvidenceId[],
): ChannelObservation["contract"] {
  const contract = structuredClone(observation.contract);
  for (const field of Object.values(contract))
    if (field.state === "known") field.evidence = [...ids];
  return contract;
}

export function channelResourceId(resource: string): NodeId {
  return `n_${Buffer.from(`resource:${resource}`).toString("hex")}` as NodeId;
}
