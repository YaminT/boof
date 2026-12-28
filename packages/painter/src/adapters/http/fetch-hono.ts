import { createHash } from "node:crypto";
import ts from "painter-typescript";

/**
 * Bounded, generic join from literal `fetch("/path")` clients to Hono route declarations.
 * It reads syntax text only, never evaluates target code, and returns explicit gaps for fetches it
 * cannot prove. No project-specific names are used here.
 */
export interface Span {
  path: string;
  start: number;
  end: number;
}
export interface FetchHonoJoin {
  method: string;
  /** Normalized full route; path parameters are `{}`. */
  route: string;
  caller: Span;
  receiver: Span;
  route_: Span;
  /** Mount calls from the router up to the root, or the root app declaration when unmounted. */
  mounts: Span[];
}
export interface FetchHonoGap {
  path: string;
  reason: "no-matching-route" | "dynamic-method" | "unparseable-source";
}

/** Measured: parsing a file this large stays within the one-file edit budget (docs/painter/verification.md). */
export const MAX_SOURCE = 750_000;
const MAX_FETCHES = 2_000;
const MAX_ROUTES = 5_000;
const MAX_HOPS = 8;
const METHODS = ["get", "post", "put", "delete", "patch"];

function normalize(path: string): string {
  const clean = path.split(/[?#]/, 1)[0]!;
  const segments = clean
    .split("/")
    .filter(Boolean)
    .map((segment) => (/^:|^\{|\$\{/.test(segment) ? "{}" : segment));
  return `/${segments.join("/")}`;
}
/**
 * Marks which offsets are executable code, using the same TypeScript parser as the analyzer:
 * false inside comments, string literal text, regular-expression literals, template TEXT parts and
 * JSX text. Template `${...}` expressions stay live code. A match is only evidence when its first
 * character is code.
 */
export function codeMask(text: string, path = "file.ts"): Uint8Array {
  return maskSource(text, path).mask;
}

/** Bounded in-process cache of mask results by content hash, so an edit re-parses only that file. */
const MASK_CACHE_BYTES = 128 * 1024 * 1024;
const maskCache = new Map<string, { mask: Uint8Array; malformed: boolean }>();
let maskCacheBytes = 0;
export function clearMaskCache(): void {
  maskCache.clear();
  maskCacheBytes = 0;
}
function cachedMask(text: string, path: string): { mask: Uint8Array; malformed: boolean } {
  const key = `${/\.[cm]?[jt]sx$/i.test(path) ? "x" : /\.[cm]?js$/i.test(path) ? "j" : "t"}:${createHash("sha256").update(text).digest("hex")}`;
  const hit = maskCache.get(key);
  if (hit) {
    maskCache.delete(key); // refresh recency
    maskCache.set(key, hit);
    return hit;
  }
  const value = maskSource(text, path);
  if (value.mask.length <= MASK_CACHE_BYTES) {
    maskCache.set(key, value);
    maskCacheBytes += value.mask.length;
    for (const [oldKey, old] of maskCache) {
      if (maskCacheBytes <= MASK_CACHE_BYTES) break;
      maskCache.delete(oldKey);
      maskCacheBytes -= old.mask.length;
    }
  }
  return value;
}
function maskSource(text: string, path: string): { mask: Uint8Array; malformed: boolean } {
  const mask = new Uint8Array(text.length).fill(1);
  const blank = (from: number, to: number) =>
    mask.fill(0, Math.max(0, from), Math.min(to, text.length));
  const kind = /\.[cm]?jsx$/i.test(path)
    ? ts.ScriptKind.JSX
    : /\.tsx$/i.test(path)
      ? ts.ScriptKind.TSX
      : /\.[cm]?js$/i.test(path)
        ? ts.ScriptKind.JS
        : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, false, kind);
  // Fail closed: a file with syntax errors yields no live offsets, so no evidence at all.
  const syntaxErrors = (sf as unknown as { parseDiagnostics?: readonly unknown[] })
    .parseDiagnostics;
  if (syntaxErrors && syntaxErrors.length > 0)
    return { mask: new Uint8Array(text.length), malformed: true };
  const comments = (pos: number) => {
    for (const r of ts.getLeadingCommentRanges(text, pos) ?? []) blank(r.pos, r.end);
    for (const r of ts.getTrailingCommentRanges(text, pos) ?? []) blank(r.pos, r.end);
  };
  const visit = (node: ts.Node) => {
    const start = node.getStart(sf);
    switch (node.kind) {
      case ts.SyntaxKind.StringLiteral:
      case ts.SyntaxKind.NoSubstitutionTemplateLiteral:
        // The quote characters stay "code" so a literal argument can still be read after a match.
        blank(start + 1, node.end - 1);
        return;
      case ts.SyntaxKind.TemplateHead:
      case ts.SyntaxKind.TemplateMiddle: // text up to and excluding the closing "${"
        blank(start + 1, node.end - 2);
        return;
      case ts.SyntaxKind.TemplateTail:
        blank(start + 1, node.end - 1);
        return;
      case ts.SyntaxKind.RegularExpressionLiteral:
        blank(start, node.end);
        return;
      case ts.SyntaxKind.JsxText:
        blank(node.pos, node.end);
        return;
    }
    if (node.getChildCount(sf) === 0 || ts.isToken(node)) comments(node.pos);
    for (const child of node.getChildren(sf)) visit(child);
  };
  visit(sf);
  return { mask, malformed: false };
}

const templateToPath = (raw: string) => raw.replace(/\$\{[^}]*\}/g, "{x}");

interface FetchCall extends Span {
  method?: string;
  route: string;
}
function fetchCalls(
  path: string,
  text: string,
  mask: Uint8Array,
  gaps: FetchHonoGap[],
): FetchCall[] {
  const result: FetchCall[] = [];
  const pattern = /\bfetch\s*\(\s*(["'`])((?:\\.|(?!\1)[^\\\n])*)\1\s*(?:,\s*\{([^}]{0,400})\})?/g;
  for (const match of text.matchAll(pattern)) {
    if (result.length >= MAX_FETCHES) break;
    if (!mask[match.index!]) continue;
    const target = templateToPath(match[2]!);
    if (!target.startsWith("/") || target.startsWith("//")) continue;
    const options = match[3];
    let method: string | undefined = "GET";
    if (options !== undefined) {
      const literal = /\bmethod\s*:\s*(["'])([A-Za-z]+)\1/.exec(options);
      if (literal) method = literal[2]!.toUpperCase();
      else if (/\bmethod\s*:|\.\.\./.test(options)) method = undefined;
    }
    if (method === undefined) {
      gaps.push({ path, reason: "dynamic-method" });
      continue;
    }
    result.push({
      path,
      start: match.index!,
      end: match.index! + match[0].length,
      method,
      route: normalize(target),
    });
  }
  return result;
}

interface Router {
  name: string;
  path: string;
  declStart: number;
  declEnd: number;
  base: string;
}
interface Route extends Span {
  router: string;
  method: string;
  local: string;
  literalStart: number;
  literalEnd: number;
}
interface Mount extends Span {
  parent: string;
  child: string;
  prefix: string;
}

export function joinFetchHono(files: Readonly<Record<string, string>>): {
  joins: FetchHonoJoin[];
  gaps: FetchHonoGap[];
} {
  const gaps: FetchHonoGap[] = [];
  const routers = new Map<string, Router[]>();
  const routes: Route[] = [];
  const mounts: Mount[] = [];
  const calls: FetchCall[] = [];
  for (const [path, text] of Object.entries(files)) {
    // Only files that can contain a fetch call or a Hono router matter; the size cap (and its gap) applies to those only.
    if (!/fetch|Hono/.test(text)) continue;
    if (text.length > MAX_SOURCE) {
      gaps.push({ path, reason: "unparseable-source" });
      continue;
    }
    const { mask, malformed } = cachedMask(text, path);
    if (malformed) {
      gaps.push({ path, reason: "unparseable-source" });
      continue;
    }
    calls.push(...fetchCalls(path, text, mask, gaps));
    for (const m of text.matchAll(
      /(?:const|let|var)\s+([\w$]+)\s*=\s*new\s+Hono\b[^;\n]*?(?:\.basePath\(\s*["'`]([^"'`]*)["'`]\s*\))?\s*(?:;|\n|$)/g,
    )) {
      if (!mask[m.index!]) continue;
      routers.set(m[1]!, [
        ...(routers.get(m[1]!) ?? []),
        {
          name: m[1]!,
          path,
          declStart: m.index!,
          declEnd: m.index! + m[0].trimEnd().length,
          base: m[2] ?? "",
        },
      ]);
    }
    for (const m of text.matchAll(
      new RegExp(`([\\w$]+)\\.(${METHODS.join("|")})\\(\\s*(["'\`])([^"'\`]*)\\3`, "g"),
    )) {
      if (routes.length >= MAX_ROUTES) break;
      if (!mask[m.index!]) continue;
      const literalStart = m.index! + m[0].lastIndexOf(m[3]!, m[0].length - 2 - m[4]!.length);
      routes.push({
        path,
        start: m.index!,
        end: m.index! + m[0].length,
        router: m[1]!,
        method: m[2]!.toUpperCase(),
        local: m[4]!,
        literalStart,
        literalEnd: literalStart + m[4]!.length + 2,
      });
    }
    for (const m of text.matchAll(/([\w$]+)\.route\(\s*["'`]([^"'`]*)["'`]\s*,\s*([\w$]+)\s*\)/g)) {
      if (!mask[m.index!]) continue;
      mounts.push({
        path,
        start: m.index!,
        end: m.index! + m[0].length,
        parent: m[1]!,
        prefix: m[2]!,
        child: m[3]!,
      });
    }
  }

  const resolveRouter = (name: string, routePath: string): Router | undefined => {
    const all = routers.get(name);
    if (!all) return undefined;
    const same = all.filter((r) => r.path === routePath);
    return same.length === 1 && all.length === 1 ? same[0] : undefined;
  };

  /** Prefix and mount proof for a router, walking `parent.route(prefix, child)` up to a root. */
  const chain = (name: string): { prefix: string; proof: Span[] } | undefined => {
    let prefix = "";
    const proof: Span[] = [];
    let current = name;
    for (let hop = 0; hop < MAX_HOPS; hop++) {
      const parents = mounts.filter((m) => m.child === current);
      if (parents.length === 0) {
        const root = routers.get(current);
        if (!root || root.length !== 1) return undefined;
        const decl = root[0]!;
        proof.push({ path: decl.path, start: decl.declStart, end: decl.declEnd });
        return { prefix: `${decl.base}${prefix}`, proof };
      }
      if (parents.length !== 1) return undefined;
      const mount = parents[0]!;
      prefix = `${mount.prefix.replace(/\/$/, "")}/${prefix.replace(/^\//, "")}`;
      proof.push({ path: mount.path, start: mount.start, end: mount.end });
      current = mount.parent;
    }
    return undefined;
  };

  const table = new Map<string, FetchHonoJoin>();
  for (const route of routes) {
    const router = resolveRouter(route.router, route.path);
    if (!router) continue;
    const resolved = chain(route.router);
    if (!resolved) continue;
    const full = normalize(`${resolved.prefix}/${route.local}`);
    const key = `${route.method} ${full}`;
    if (table.has(key)) continue;
    table.set(key, {
      method: route.method,
      route: full,
      caller: { path: "", start: 0, end: 0 },
      receiver: { path: route.path, start: route.start, end: route.end },
      route_: { path: route.path, start: route.literalStart, end: route.literalEnd },
      mounts: resolved.proof,
    });
  }
  const joins: FetchHonoJoin[] = [];
  for (const call of calls) {
    const target = table.get(`${call.method} ${call.route}`);
    if (!target) {
      gaps.push({ path: call.path, reason: "no-matching-route" });
      continue;
    }
    joins.push({
      ...target,
      caller: { path: call.path, start: call.start, end: call.end },
    });
  }
  return { joins, gaps };
}
