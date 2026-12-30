import { describe, expect, it } from "vitest";
import { channelCandidatePaths } from "./channels.js";
import { paint } from "../engine.js";
import type { ScanPolicy, VirtualSource } from "../contracts.js";

const policy: ScanPolicy = {
  maxFiles: 50,
  maxBytes: 100_000,
  maxFileBytes: 20_000,
  includeExtensions: [".ts", ".tsx"],
  excludedPrefixes: [],
};

function source(files: Record<string, string>): VirtualSource {
  const entries = Object.entries(files).map(([path, text]) => ({ path, size: text.length }));
  return {
    async *entries() {
      yield* entries;
    },
    async read(entry) {
      return new TextEncoder().encode(files[entry.path]);
    },
  };
}

describe("P13 channel adapters", () => {
  it("keeps channel parsing sparse without excluding supported syntactic evidence", () => {
    expect(
      channelCandidatePaths({
        "a/imports.ts": 'import { x } from "./x";',
        "b/live.ts": 'connectEventStream({ url: "events" });',
        "c/store.ts": 'new Database("orders").get("orders");',
        "d/broker.ts": 'new Broker("primary").publish("created", value);',
        "e/server.ts": 'app.route("/api", router);',
        "f/route-handler.ts": 'router.get("/events", handler);',
      }),
    ).toEqual(["b/live.ts", "c/store.ts", "d/broker.ts", "e/server.ts"]);
  });

  it("traces useLive through the fetch SSE reader before matching the mounted handler", async () => {
    const result = await paint(
      source({
        "ui/useLive.ts": `import { connectEventStream } from "./sse.js";
const EVENTS_URL = "api/v1/events";
function start() { return connectEventStream({ url: EVENTS_URL }); }
export function useLive() { start(); }`,
        "ui/sse.ts": `function readSse(body, onMessage) { return body.getReader(); }
export function connectEventStream(options) {
  const doFetch = options.fetchImpl ?? fetch;
  return doFetch(options.url, { headers: options.headers() }).then((response) =>
    readSse(response.body, options.onMessage));
}`,
        "server/app.ts":
          'api.get("/v1/events", requireScope("tasks:read"), async (c) => streamSSE(c, handler)); app.route("/api", api);',
      }),
      { policy, signal: new AbortController().signal },
    );
    const subscriptions = result.graph.relations.filter(
      (relation) => relation.kind === "stream" && relation.operationKey.endsWith(":subscription"),
    );
    expect(new Set(result.graph.evidence.map((fact) => fact.id)).size).toBe(
      result.graph.evidence.length,
    );
    expect(subscriptions).toHaveLength(1);
    const paths = subscriptions[0]!.evidence.map(
      (id) => result.graph.evidence.find((e) => e.id === id)?.path,
    );
    expect(paths).toContain("ui/useLive.ts");
    expect(paths).toContain("ui/sse.ts");
    expect(paths).toContain("server/app.ts");
    expect(subscriptions[0]!.contract?.transport).toMatchObject({
      state: "known",
      value: "SSE over fetch",
    });
    expect(
      subscriptions[0]!.evidence.map((id) => result.graph.evidence.find((e) => e.id === id)?.rule),
    ).toEqual(
      expect.arrayContaining([
        "stream:use-live-subscription",
        "stream:connect-event-stream",
        "stream:fetch-transport",
        "stream:sse-reader-call",
        "stream:sse-reader-definition",
        "stream:mounted-handler",
        "stream:api-mount",
      ]),
    );
    const delivery = result.graph.relations.find(
      (relation) => relation.kind === "stream" && relation.operationKey.endsWith(":delivery"),
    );
    expect(delivery).toBeDefined();
    expect(delivery?.from).toBe(subscriptions[0]?.to);
    expect(delivery?.to).toBe(subscriptions[0]?.from);
  });

  it("does not claim fetch SSE when the imported stream helper does not fetch and readSse", async () => {
    const result = await paint(
      source({
        "ui/useLive.ts": `import { connectEventStream } from "./sse.js"; function start() { return connectEventStream({ url: "api/v1/events" }); } export function useLive() { start(); }`,
        "ui/sse.ts": `export function connectEventStream(options) { return new WebSocket(options.url); }`,
        "server/app.ts":
          'api.get("/v1/events", async (c) => streamSSE(c, handler)); app.route("/api", api);',
      }),
      { policy, signal: new AbortController().signal },
    );
    expect(result.graph.relations.filter((relation) => relation.kind === "stream")).toHaveLength(0);
  });

  it("joins literal broker identity and topic, fans out, and keeps shared stores as peers", async () => {
    const result = await paint(
      source({
        "ui/useLive.ts": `import { connectEventStream } from "./sse.js"; const EVENTS_URL = "api/v1/events"; function start() { return connectEventStream({ url: EVENTS_URL }); } export function useLive() { start(); }`,
        "ui/sse.ts": `import { readSse } from "./parser.js"; export function connectEventStream(options) { return fetch(options.url).then((response) => readSse(response.body, options.onMessage)); }`,
        "ui/parser.ts": `export function readSse(body, onMessage) { return body.getReader(); }`,
        "server/app.ts":
          'api.get("/v1/events", requireScope("tasks:read"), async (c) => c.text("event-stream")); app.route("/api", api);',
        "server/events.ts": "export function eventsHandler() {}",
        "emit/a.ts":
          'const bus = new Broker("orders-primary"); bus.publish("order.created", payload);',
        "emit/b.ts":
          'const bus = new Broker("orders-secondary"); bus.publish("order.created", payload);',
        "consume/one.ts":
          'const bus = new Broker("orders-primary"); bus.subscribe("order.created", onOrder);',
        "consume/two.ts":
          'const bus = new Broker("orders-primary"); bus.subscribe("order.created", onOrder);',
        "db/read.ts": 'const db = new Database("orders-db"); db.get("orders");',
        "db/write.ts": 'const db = new Database("orders-db"); db.insert("orders", row);',
      }),
      { policy, signal: new AbortController().signal },
    );

    const mediated = result.graph.relations.filter((relation) => relation.kind === "event");
    expect(mediated).toHaveLength(3);
    expect(mediated.every((relation) => relation.contract?.broker?.state === "known")).toBe(true);
    expect(
      mediated
        .map((relation) => relation.contract?.topic)
        .every((field) => field?.state === "known" && field.value === "order.created"),
    ).toBe(true);
    expect(
      mediated.some(
        (relation) =>
          relation.contract?.broker?.state === "known" &&
          relation.contract.broker.value === "orders-secondary",
      ),
    ).toBe(false);
    const brokerChannel = result.graph.nodes.find(
      (node) => node.kind === "resource" && node.label === "orders-primary:order.created",
    );
    expect(brokerChannel).toBeDefined();
    expect(mediated.filter((relation) => relation.from === brokerChannel?.id)).toHaveLength(2);

    const store = result.graph.relations.filter((relation) => relation.kind === "resource");
    expect(store).toHaveLength(2);
    expect(
      store
        .map((relation) =>
          relation.contract?.access?.state === "known" ? relation.contract.access.value : "unknown",
        )
        .sort(),
    ).toEqual(["read", "write"]);
    expect(store[0]?.to).toBe(store[1]?.to);

    const streams = result.graph.relations.filter((relation) => relation.kind === "stream");
    expect(streams).toHaveLength(2);
    expect(
      streams
        .map((relation) =>
          relation.contract?.phase?.state === "known" ? relation.contract.phase.value : "unknown",
        )
        .sort(),
    ).toEqual(["delivery", "subscription"]);
    expect(streams.every((relation) => relation.contract?.delivery?.state === "unknown")).toBe(
      true,
    );
    expect(
      result.graph.relations.some(
        (relation) => relation.kind === "event" && relation.from === relation.to,
      ),
    ).toBe(false);
  });

  it("counts dynamic endpoints, broker identities, and topics without inventing joins", async () => {
    const result = await paint(
      source({
        "live.ts": "connectEventStream({ url: endpoint });",
        "publish.ts": "const broker = new Broker(brokerName); broker.publish(topic, payload);",
        "consume.ts": "const broker = new Broker(brokerName); broker.subscribe(topic, onEvent);",
      }),
      { policy, signal: new AbortController().signal },
    );
    expect(
      result.graph.relations.filter((relation) => ["stream", "event"].includes(relation.kind)),
    ).toHaveLength(0);
    expect(result.graph.coverage.unresolved).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ rule: "stream:endpoint", reason: "dynamic-endpoint" }),
        expect.objectContaining({ rule: "broker:identity", reason: "dynamic-identity" }),
        expect.objectContaining({ rule: "broker:topic", reason: "dynamic-topic" }),
      ]),
    );
  });
});
