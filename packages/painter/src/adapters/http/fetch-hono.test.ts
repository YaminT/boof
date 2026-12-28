import { describe, expect, it } from "vitest";
import { MAX_SOURCE, codeMask, joinFetchHono } from "./fetch-hono.js";

// A second synthetic project, unrelated to Boof: a literal fetch client and a mounted Hono router.
const client = `export async function loadInvoice(id: string) {
  const res = await fetch(\`/api/billing/invoices/\${id}\`, { method: "POST" });
  return res.json();
}
`;
const router = `import { Hono } from "hono";
export const invoices = new Hono();
invoices.post("/invoices/:invoiceId", (c) => c.json({ ok: true }));
`;
const app = `import { Hono } from "hono";
import { invoices } from "./invoices.js";
const app = new Hono();
const billing = new Hono();
billing.route("/", invoices);
app.route("/api/billing", billing);
export default app;
`;
const files = { "web/client.ts": client, "svc/invoices.ts": router, "svc/app.ts": app };

describe("generic literal fetch to Hono route join", () => {
  it("matches a literal fetch to a nested mounted route with caller, receiver, route and mount proof", () => {
    const { joins, gaps } = joinFetchHono(files);
    expect(gaps).toEqual([]);
    expect(joins).toHaveLength(1);
    const join = joins[0]!;
    expect(join.method).toBe("POST");
    expect(join.route).toBe("/api/billing/invoices/{}");
    expect(join.caller.path).toBe("web/client.ts");
    expect(join.receiver.path).toBe("svc/invoices.ts");
    expect(join.route_.path).toBe("svc/invoices.ts");
    expect(join.mounts.map((m) => m.path)).toHaveLength(3); // invoices→billing, billing→app, and the root app declaration
  });

  it("does not match a wrong method, and reports a gap", () => {
    const { joins, gaps } = joinFetchHono({
      ...files,
      "web/client.ts": client.replace('"POST"', '"DELETE"'),
    });
    expect(joins).toEqual([]);
    expect(gaps).toEqual([{ path: "web/client.ts", reason: "no-matching-route" }]);
  });

  it("does not match a wrong mount prefix, and reports a gap", () => {
    const { joins, gaps } = joinFetchHono({
      ...files,
      "svc/app.ts": app.replace("/api/billing", "/api/payments"),
    });
    expect(joins).toEqual([]);
    expect(gaps).toEqual([{ path: "web/client.ts", reason: "no-matching-route" }]);
  });

  it("refuses an ambiguous router name instead of guessing", () => {
    const { joins, gaps } = joinFetchHono({ ...files, "svc/other.ts": router });
    expect(joins).toEqual([]);
    expect(gaps.map((g) => g.reason)).toContain("no-matching-route");
  });

  it("reports an unresolvable fetch method and ignores external URLs and non-literal targets", () => {
    const { joins, gaps } = joinFetchHono({
      ...files,
      "web/other.ts": `fetch("/api/x", { method: verb });\nfetch("https://example.invalid/a");\nfetch(url);`,
    });
    expect(joins).toHaveLength(1);
    expect(gaps).toEqual([{ path: "web/other.ts", reason: "dynamic-method" }]);
  });

  it("matches a root app route without mounts and supports basePath", () => {
    const { joins } = joinFetchHono({
      "a/c.ts": 'fetch("/v2/ping");',
      "a/s.ts": 'const app = new Hono().basePath("/v2");\napp.get("/ping", (c) => c.text("x"));',
    });
    expect(joins).toHaveLength(1);
    expect(joins[0]!.mounts).toHaveLength(1); // the root app declaration is the mount proof
  });

  it("ignores fetches, routes and mounts that are only comments or string contents", () => {
    const fake = {
      "web/c.ts": [
        '// fetch("/api/billing/invoices/1", { method: "POST" });',
        '/* fetch("/api/billing/invoices/2", { method: "POST" }); */',
        "const doc = \"fetch('/api/billing/invoices/3', { method: 'POST' })\";",
        "const tpl = `fetch('/api/billing/invoices/4', { method: 'POST' })`;",
        "",
      ].join("\n"),
      "svc/r.ts": [
        'import { Hono } from "hono";',
        "export const invoices = new Hono();",
        '// invoices.post("/invoices/:id", (c) => c.json({}));',
        "const sample = `invoices.post('/invoices/:id', h)`;",
        "",
      ].join("\n"),
      "svc/a.ts": 'const app = new Hono();\n// app.route("/api/billing", invoices);\n',
    };
    expect(joinFetchHono(fake)).toEqual({ joins: [], gaps: [] });
    // A commented-out route must not satisfy a real fetch either.
    const half = joinFetchHono({ ...files, "svc/invoices.ts": fake["svc/r.ts"] });
    expect(half.joins).toEqual([]);
    expect(half.gaps).toEqual([{ path: "web/client.ts", reason: "no-matching-route" }]);
    // A commented-out fetch next to real code adds no relation or gap.
    const real = joinFetchHono({
      ...files,
      "web/extra.ts": '// fetch("/nope");\n/* fetch("/nope") */',
    });
    expect(real.joins).toHaveLength(1);
    expect(real.gaps).toEqual([]);
  });

  describe("AST-accurate masking", () => {
    const route = `import { Hono } from "hono";
const app = new Hono();
app.get("/x", (c) => c.json({}));
export default app;
`;
    const fetcher = `export const f = () => fetch("/x");\n`;
    it("does not treat a regex literal after return as code", () => {
      const decoy = `function marker() { return /const app = new Hono()/; }\napp.get("/x", () => 1);\n`;
      const { joins } = joinFetchHono({ "a.ts": decoy, "b.ts": fetcher });
      expect(joins).toEqual([]);
    });
    it("keeps masking correct after division, generics and JSX", () => {
      const src = `const r = a / b; const s = c / d; // fetch("/x")\nconst m = new Map<string, number>(); const j = <div>{a / b}</div>;\n${route}`;
      const { joins } = joinFetchHono({ "a.tsx": src, "b.ts": fetcher });
      expect(joins).toHaveLength(1);
      const { joins: none } = joinFetchHono({
        "a.tsx": `${route}`,
        "b.ts": `const t = a / b; // fetch("/x")\nconst u = c / d;\n`,
      });
      expect(none).toEqual([]);
    });
    it("finds a fetch inside a template expression but not in template text", () => {
      const { joins } = joinFetchHono({ "a.ts": route, "b.ts": 'const x = `${fetch("/x")}`;\n' });
      expect(joins).toHaveLength(1);
      const { joins: text } = joinFetchHono({
        "a.ts": route,
        "b.ts": 'const x = `fetch("/x") ${1}`;\n',
      });
      expect(text).toEqual([]);
    });
    describe("malformed source fails closed", () => {
      const cases: Record<string, string> = {
        "unterminated template": 'const x = `a ${`b ${fetch("/x")}`;\n',
        "unbalanced braces": 'function f() { if (a) { fetch("/x");\n',
        "binary-ish garbage": '\u0000\u0001\ufffd{{{ fetch("/x") \u0002 ))) `',
      };
      for (const [name, bad] of Object.entries(cases))
        it(`emits no evidence and records a gap: ${name}`, () => {
          const mask = codeMask(bad, "bad.ts");
          expect(Array.from(mask).every((v) => v === 0)).toBe(true);
          const out = joinFetchHono({ "a.ts": route, "bad.ts": bad });
          expect(out.joins).toEqual([]);
          expect(out.gaps).toEqual([{ path: "bad.ts", reason: "unparseable-source" }]);
          expect(JSON.stringify(out.gaps)).not.toContain("fetch(");
        });
      it("records a gap for a file over the size limit instead of skipping silently", () => {
        const big = `${fetcher}${"//".repeat(MAX_SOURCE)}`;
        expect(joinFetchHono({ "a.ts": route, "big.ts": big })).toEqual({
          joins: [],
          gaps: [{ path: "big.ts", reason: "unparseable-source" }],
        });
      });
      it("does not report a gap for an oversized file that cannot contain fetch or Hono", () => {
        const plain = `export const x = 1;\n${"// filler\n".repeat(MAX_SOURCE / 8)}`;
        expect(plain.length).toBeGreaterThan(MAX_SOURCE);
        expect(joinFetchHono({ "a.ts": route, "plain.ts": plain }).gaps).toEqual([]);
      });
      it("leaves valid files unaffected and skips files without fetch or Hono", () => {
        const out = joinFetchHono({ "a.ts": route, "b.ts": fetcher, "c.ts": "const q = 1 +;" });
        expect(out.joins).toHaveLength(1);
        expect(out.gaps).toEqual([]);
      });
    });
  });
});
