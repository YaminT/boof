# Painter engine and graph contract

[Plan](README.md) · [Viewer](experience.md) · [Host and API](boof.md) · [Test oracles](verification.md)

## 1. One contract for generate and update

Build a private `packages/painter` workspace with a Node entry point. Keep parsing, linking, projection and comparison pure over bounded input. The public library accepts a project directory. A second entry point accepts a virtual tree for tests and task commits. Boof calls these through an isolated worker with server-owned access policies. No installed agent, editor, language server, project build, dependencies in the target directory or external service is required.

```ts
type Source = {
  entries(signal: AbortSignal): AsyncIterable<Entry>;
  read(entry: Entry, signal: AbortSignal): Promise<Uint8Array>;
};
type ScanOptions = {
  policy: ScanPolicy;
  previous?: ParseCache;
  signal: AbortSignal;
  progress?: (p: Progress) => void;
};

declare function paintDirectory(root: string, opts: ScanOptions): Promise<ScanResult>;
declare function paint(source: Source, opts: ScanOptions): Promise<ScanResult>;
declare function compare(before: Graph, after: Graph): GraphDelta;
declare function projectView(graph: Graph, query: ViewQuery): Projection;
```

These are proposed signatures. `ScanResult` contains the canonical graph, manifest and reusable syntax facts, plus a separate run report. No cache means generate. Passing any previous cache means reconcile. Both paths must agree byte for byte for the same accepted input and analyzer versions. A cache entry can save parsing work. It cannot confer authority to read a file or define which facts exist.

### Portable use and reproducibility

Preserve the prototype’s developer command in the private engine package. `painter check <directory>` prints a bounded summary, warnings and coverage without writing. `painter paint <directory> --out <diagram.json>` writes or updates a versioned local file through the same analysis and reconciliation library. Retain the prototype’s default `./diagram.json`. Resolve it from the explicit invocation directory. Validate the output separately from the input, prohibit writing through links and exclude the canonical output and its temporary sibling from scans. Never overwrite an unrelated file. Return distinct success, partial, usage and failure statuses with stable machine-readable summary codes. Boof’s generated CLI instead accepts a registered project ID. The server never offers an arbitrary path operation. **Standalone** here means the reusable engine and its developer CLI. The product viewer is the Boof page. Load the shop and portable output through that same projection and viewer in the isolated developer fixture harness. An authorized user can register a supported checkout in Boof for persistent editing. A second distributable editor and an upload service are outside the requested step.

Use `{version:2, graph, removed, edits}` as the deterministic portable envelope. Sort each layer by stable keys. Normalize coordinates to finite integer layout units. Use UTF-8, explicit field order, two-space indentation and one final newline. The same source and engine produce the same **graph** whether generated fresh or updated. Given the same previous envelope, edits and input the **entire file** must also match exactly. A no-change update skips the write and preserves mtime. Keep clocks and progress in the run report. Write validated changes via a protected sibling, flush, then atomically replace under a per-output writer lock. Malformed old state, an incompatible version or a concurrent writer leaves the original intact.

### Technology choices

| Concern                     | Initial choice and reason                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Syntax                      | Port the tested prototype syntax visitor. Pin `"painter-typescript": "npm:typescript@5.9.3"` locally in the analyzer. Use `createSourceFile` on supplied strings with explicit extension-appropriate script kinds, locations and bounded traversal. No project loading, compiler host, build or typecheck. If packaging or resource gates fail, test `@babel/parser` 7.29.20 with [per-extension plugins](https://babeljs.io/docs/babel-parser) against the identical fixture matrix. Ship one parser. |
| Manifests and configuration | Standard JSON, `jsonc-parser` 3.3.1 for TS config comments and offsets, strict Zod schemas for user configuration and boundaries. Use a fixed workspace-pattern subset. No evaluation of JS configuration, interpolation from environment or remote references.                                                                                                                                                                                                                                        |
| Resolution                  | A bounded, versioned resolver over the accepted file inventory. Resolve only supported forms. The repository’s TypeScript 7 compiler is a development dependency. Its installed default entry exports version information, so a plan assuming `ts.createSourceFile` on that entry would fail.                                                                                                                                                                                                          |
| Identity and indexing       | Node’s SHA-256, canonical UTF-8 JSON, sorted arrays, maps indexed by ID, parent, endpoint, rule, file and operation. Persist immutable shards with a small index. Start without a database.                                                                                                                                                                                                                                                                                                            |
| Runtime                     | One-shot worker with explicit input, cancellation, limits and a watchdog. Separate read-only capture, syntax extraction and query stages. No parser code in the browser or Electron preload.                                                                                                                                                                                                                                                                                                           |
| Layout                      | Pin `@xyflow/react` 12.12.1 and `@dagrejs/dagre` 1.1.8 in Facedisk. Use stable sizes and insertion order, one flat level per layout. [React Flow’s layout comparison](https://reactflow.dev/learn/layouting/layouting) describes the cross-boundary subgraph limitation of Dagre. A separate layout per level avoids depending on nested subflows. Consider another layout library only after the license and readability gates.                                                                       |

**Compiler isolation.** Install the parser alias only under `packages/painter`. Use the root `npm run typecheck` with a Painter project reference. Inside this workspace, invoke `node ../../node_modules/typescript/bin/tsc -p tsconfig.json` for an isolated check, or run the root compiler from the repository root. Do not rely on an unqualified `tsc` under Painter. A real manifest and frozen-install experiment showed that the alias publishes a conflicting local binary. Assert the root compiler version and the runtime parser version independently, and inspect tsup’s actual executable path when upgrading Bun or changing workspace layout.

Admit only MIT, Apache, BSD or ISC dependencies, including wrappers, parser grammars, bundled assets and redistributed transitive code. Record versions and notices. P02 repeats the [compatibility spike](prototype.md#porting-the-two-pieces) in the actual workspaces and installed distributions.

### Deterministic capture

1. **Identify the source.** The library accepts a validated directory or a read-only virtual tree. The server accepts a project ID and optionally a task ID. The [host policy](boof.md#source-boundaries) resolves and pins those to trusted roots or object IDs. A bare directory is useful for engine tests and non-Git use outside Boof. Boof’s project eligibility rules stay intact.
2. **Enumerate.** For the registered checkout use the hardened Git adapter to request tracked and nonignored untracked candidates as NUL-delimited names. Read the actual current file bytes, including unstaged edits and new files. Missing tracked files are deletions only after a stable enumeration. Mark sparse, unreadable, conflicted or submodule material explicitly. For a plain directory, walk sorted directory entries and honor nested `.gitignore` rules with a tested matcher such as `ignore` 7.0.18. For a commit, enumerate the actual tree. Keep the chosen input policy in the manifest.
3. **Exclude first.** Prune `.git`, other worktrees, the actual Boof data root, dependency stores, caches, virtual environments, build output, coverage, generated bundles, minified assets and binary data. Skip symlinks, junctions, special files, hard-linked files in live reads, secret stores, keys, credential files and `.env*`. Allow only specific source and config filenames. Explicit OpenAPI JSON may be consumed as a declaration even in a generated folder. Never load arbitrary JSON because it happens to contain URLs. Excludes and caps take precedence over repository configuration.
4. **Capture.** Normalize _separators_ to repository-relative POSIX paths and sort by UTF-8 bytes. Reject absolute or climbing paths, encoded separators in identifiers, invalid UTF-8, NUL and nonportable hazards. Preserve case and code points. Detect case-fold or normalization collisions and report both as ambiguous. Do not silently conflate files. Validate regular-file identity and size around the read. Hash original bytes including line endings. Count each skip by category without exposing secret filenames.
5. **Bound work.** Start with 20,000 accepted files, 128 MiB of eligible source, 1 MiB per code file, 256 KiB per ordinary config, 4 MiB per admitted OpenAPI document, depth 48, 100,000 inventory entries, 100,000 nodes, 250,000 relations and 500,000 evidence rows. Cap per-expression and resolver work independently. These are adjustable engineering budgets. Deterministic size limits may produce a labeled, internally consistent partial result. A timeout, heap failure or unstable read cannot publish a timing-dependent prefix as current.
6. **Check for concurrent edits.** Compare an end-of-capture enumeration, root identity and file signatures with the initial set. Re-read changed entries and perform one bounded retry if the set changed. If still moving, keep the last valid map and report **Files changed during scan**. A working directory is a capture interval. Only an immutable revision is a point-in-time guarantee. A recheck hashes eligible bytes even when size, mtime and HEAD appear unchanged.

A successful checkout capture identifies the exact list of accepted names, byte digests, relevant config, sorted stable skip facts, engine version, rule versions and policy. Tracked, untracked and ignored decisions are inputs. Do not claim identical checkouts from two machines when their effective ignore lists differ. Never use local time, resolved absolute paths, username, environment values, database insertion order, filesystem traversal order, process locale or random IDs in the graph.

## 2. Boundaries and identity

Use one containment tree and a separate directed multigraph. Containment is navigation. It never counts as a call or dependency. Keep package ownership as independent metadata so a runtime boundary may span packages and a package may contain more than one service.

| Level                                     | How it is established                                                                                           | Fallback                                                                                                                                       |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Project                                   | One supplied root                                                                                               | A named empty project remains viewable.                                                                                                        |
| Service, app, worker, library or store    | Explicit local mapping, then evidenced entry point plus framework or deployment binding, then workspace package | Label a workspace as a package if its runtime role is unknown. A filename such as `user-service.ts` alone cannot establish a deployed service. |
| Module                                    | An explicit directory, public entry, routing boundary or meaningful source subfolder                            | Collapse single-child directory chains. Preserve uncategorized files under their nearest known owner.                                          |
| File, symbol, endpoint, event or resource | Parsed declaration or binding with evidence                                                                     | A missing target remains unresolved or external. Show a public contract when available.                                                        |

**Precedence.** Apply deny rules first, then explicit ownership, proven service roots and packages in that order. The most specific valid root at the same rank owns a file. Ambiguous equal-rank matches produce a diagnostic and an unclassified bucket. Separate deployment identity from code membership. For a shared package used by two services keep one owning node and two dependency edges. Do not duplicate its files under both services. Expose configured external systems without claiming to have scanned them.

**Code-service classification.** Within each package (the project root for loose files) strip the accepted source extension once. A source file matches by default when a directory segment equals `services` or its stem ends in `-service` or `Service`, case-sensitive. A substring like `microservices` does not count. Keep the stable file node and mark `codeRole: "service"` or `"module"` separately from the package, application, symbol and production/test role. Present that file as **Service** or **Module** in the compatibility layer. Do not split off another copy of the file. The default services filter shows production service files, including isolates, with all import roles identified and counts partitioned by type/value. Separate opt-ins expose test, build and example roles. In Boof, `service.ts` is a code service, `ProjectService.taskDiff` a method, `tasks.diff` an exposed operation and Heart Server an application boundary. They answer different questions.

An optional repository file `.boof/painter.json` makes unusual layouts reviewable. A project with no such file must still work. Example for the Boof acceptance fixture follows.

```json
{
  "version": 1,
  "serviceRules": {
    "includeDefaults": true,
    "directories": ["handlers"],
    "stemSuffixes": ["Gateway"],
    "includeFiles": ["packages/heart-server/src/server/app.ts"],
    "excludeFiles": []
  },
  "systems": [
    { "key": "web", "label": "Web UI", "kind": "app", "roots": ["packages/facedisk/ui"] },
    { "key": "cli", "label": "CLI", "kind": "app", "roots": ["packages/facedisk/cli", "bin"] },
    {
      "key": "api",
      "label": "Heart Server",
      "kind": "service",
      "roots": ["packages/heart-server"],
      "owner": "Example platform team"
    }
  ],
  "bindings": [{ "client": "web", "origin": "same-origin", "prefix": "/api", "target": "api" }],
  "exclude": ["examples/legacy"]
}
```

`serviceRules` is optional. Its default is `includeDefaults: true` with empty arrays. Disabling defaults replaces the naming rule. Accept at most 64 values per array. Directory rules match literal segment names, suffixes are literal terminal strings, file lists use exact project-relative paths. Ignore empty or missing arrays, reject empty values, path escapes, unknown fields and contradictions with global exclusions. Global exclusions always win. Then apply `excludeFiles`, `includeFiles` and the union of active naming rules in that order. A classification exclusion leaves the file visible as a module. Record the matched rule on the node. Invalid rules report an actionable configuration error. Changing the classifier rebuilds the role indexes and projections, preserving identity and notes. The above example illustrates syntax. Run the default acceptance fixture **without** it.

Support only versioned data fields, kebab-case keys, bounded plain labels, exact relative directory roots and prefix exclusions. Bindings require defined keys and normalized, non-secret aliases. A key may also name a declared external system without roots. Disallow scripts, plugins, arbitrary regular expressions, environment references, absolute URLs containing credentials, remote config and path escape. Validate references, duplicated keys and containment cycles. On invalid configuration show the exact field and safe repair guidance. Fail closed if invalid exclusions could expose additional files. Never silently broaden the source. A binding declares an intended destination. It does not create observed traffic.

The optional `owner` is an explicit, bounded team label with a source location. The fixture team is illustrative. Show **Owner undeclared** otherwise. Do not infer a person from authorship or Git history. Support two optional arrays for gaps that otherwise hide a whole boundary.

| Field       | Example entry                                                                                               | Interpretation                                                                                                                                                                                                                              |
| ----------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `receivers` | `{"system":"api","method":"GET","template":"/api/orders/{id}","file":"src/orders.py","symbol":"get_order"}` | A configured, local receiver relative to project root. Validate an admitted file, bounded method, template and symbol. Show **Declared receiver** with the config location. A declaration plus client alone cannot prove a mounted handler. |
| `resources` | `{"system":"api","resource":"project-events","kind":"file","action":"read"}`                                | Refer to a safe named resource. Permit file read/write, process launch and IPC send/receive as declared facts. Store only an opaque alias, never a command, argument, executable location or data path.                                     |

A conflict with an extracted fact must preserve both claims. An excluded or missing file yields a safe gap. Test handwritten declarations separately from the automatically traced Boof example. A supported matcher must still work when declarations are removed.

New systems for an unsupported stack can thus be shown honestly before language support lands. A later owner-editing UI can propose a config change for review. The initial viewer never edits repository files.

### First visit without configuration

A useful overview cannot require editing a file. Build the first pass from roots and interfaces already in the inventory.

1. Find package boundaries and split independently evidenced applications inside them. A literal Vite build root, [its module script entry](../../packages/facedisk/ui/index.html), the referenced file and its imports establish a browser application. A CLI export pattern and a bin entry establish a separate CLI surface. Treat package leftovers as a library until there is stronger evidence. Follow only literal local script entries in explicitly admitted HTML. Never render project markup. Parse only the supported syntax in build scripts and configuration.
2. In Boof the [Facedisk manifest](../../packages/facedisk/package.json) names `vite build ui` and the CLI exports. The [build config](../../packages/facedisk/ui/vite.config.ts) and [launcher](../../bin/src/boof-runner.ts) agree on the UI output directory. In the shipped Boof adapter, recognize the literal path construction and the finite `uiDir` forwarding through [boot](../../bin/src/boot.ts), [startServer](../../packages/heart-server/src/server/server.ts) and [createApp](../../packages/heart-server/src/server/app.ts). Verify the same application mounts the UI document and API router. This supports a **same-origin when served together** binding without assuming a deployment hostname. The development proxy is a distinct declaration. Check supported option spreads for overrides and keep unknown alternatives explicit.
3. For an ordinary single-package repository, group by evidenced entry points and meaningful source directories. Preserve root-level files in a named group. A lone service with multiple modules opens at the module layer. With no recognized entry point, use the directory tree and show why the role is unknown.
4. Keep configuration optional. Test the unmodified Boof revision, a stripped-down fixture without same-origin proof, and a fixture with an explicit binding. The first must derive a conditional application-relative match. The second must show the unbound client. The third may link only the declared destination. Remove or change the configured target and verify that the old match disappears.

### Graph v2

The v1 demo format is a reference fixture. Use a distinct v2 schema with independent version numbers for the engine, adapters, cached syntax facts, API responses and layout. The following is the logical minimum. Store large arrays in indexed shards and keep typed discriminated unions for channels and evidence roles.

```ts
type Graph = {
  schema: 2;
  engine: string;
  rules: Array<{ name: string; version: string }>;
  inputHash: string;
  nodes: NodeFact[];
  relations: Relation[];
  evidence: Evidence[];
  coverage: Coverage;
};
type NodeFact = {
  id: NodeId;
  parent?: NodeId;
  kind: NodeKind;
  label: string;
  packageKey?: string;
  codeRole?: "service" | "module";
  classification?: { rule: string; evidence?: EvidenceId };
  owner?: ContractField<string>;
  role?: "production" | "test" | "build" | "example" | "unknown";
  evidence: EvidenceId[];
};
type Relation = {
  id: RelationId;
  from: NodeId;
  to: NodeId;
  kind: RelationKind;
  operationKey: string;
  basis: "parsed" | "declared" | "matched" | "possible";
  contract?: Contract;
  evidence: EvidenceId[];
};
type Evidence = {
  id: EvidenceId;
  role: "caller" | "receiver" | "declaration" | "binding" | "definition" | "test";
  path: string;
  start: [number, number];
  end: [number, number];
  fileHash: string;
  symbol?: string;
  rule: string;
};
type ContractField<T> =
  | { state: "known"; value: T; evidence: EvidenceId[] }
  | { state: "unknown"; reason: string }
  | { state: "conflict"; candidates: Array<{ value: T; evidence: EvidenceId[] }> };
```

- Use one-based lines and one-based UTF-16 columns with exclusive end. Convert parser locations once. Preserve source bytes for hashing. Store no raw snippets in the graph or parse cache.
- A contract is a bounded discriminated union by channel. HTTP includes method, template, caller and receiver symbols, request parameter names and types, body type, response shape, auth, error codes, timeout, retry and idempotency fields. Keep each field’s independent evidence. Missing data is **Unknown**, including an unverified default. For large schemas expose a bounded referenced type tree, detect cycles and show a truncation marker.
- `Coverage` partitions files by language, role and status with counts for eligible, parsed, partial, unsupported, excluded, skipped by limit and failed. Keep separate unresolved-reference counts by rule and reason, with safe examples. Included-only counts cannot imply complete project coverage. Diagnostic paths and messages must obey the same redaction policy as nodes.
- Every relation has two valid endpoints and at least one evidence reference. A fully matched connection requires sender and receiver evidence plus a destination binding. A remote-only API declaration may have just a declaration. Unresolved expressions live in the diagnostics index or point at an explicit unknown boundary. Never guess a known destination to make the view look complete.
- Machine IDs use a prefix and the first 32 lowercase hex digits of SHA-256 over a versioned canonical tuple, with collision detection against the original identity. Abort on collision. Use `n_` for nodes, `r_` for logical relations and `v_` for source observations. Use `s_` plus 64 lowercase hex digits for a snapshot. All are URL-safe and contain no `~`.
- Configured systems key on explicit ID, unique workspace nodes on package name, unnamed modules on normalized path, symbols on file and fully qualified binding, endpoints on receiver, method and normalized route. Duplicate names need path qualification. Stable keys do not use labels, layout, line numbers or current counts.
- Relation identity is the tuple of concrete source, target, channel, canonical operation and semantic role. Combine repeated caller sites for one logical relation, and keep every distinct site. A second caller module remains a distinct relation. A request/response field change alters the relation’s contract digest, preserving its ID. A changed route or endpoint creates a removal and an addition. A line move alters evidence only.
- Evidence identity includes rule, source digest, relative path, role and span. Deduplicate identical observations by ID. Keep sort rules explicit across equal labels, numeric values and missing fields. Hash canonical keys and sorted collections. Keep the clock and project metadata in the separate run report. Use deterministic serialization with code-point-independent byte comparison, no locale sorting, no floats and no undefined keys.

**Three separate identities** prevent false changes. The manifest hash identifies the analyzed inputs. The graph digest covers canonical output. A publication ID binds that graph to the source kind, registered project generation, verified commit context when present and task identity when applicable. Identical accepted inputs in two directories yield identical graph bytes. A new task or newly registered project can never use that fact to retrieve the other project’s data. Store the source stamp, display branch, time, duration and analysis status separately.

## 3. Extraction pipeline

Each adapter declares a rule ID, version, supported inputs, maximum work and output vocabulary. It returns unlinked facts, stable diagnostics and source spans. The engine resolves facts against the full inventory after parsing. Support is explicit per language, channel and rule. New adapters are trusted shipped code. Never load an adapter from a project.

### Adding a second language

Define an adapter descriptor `{id, version, extensions, supports, parse, resolve}`. Pass accepted bytes, a normalized relative path, language mode, a bounded inventory lookup, sink and cancellation token. Emit the same file, import, export, symbol, call, diagnostic and span types. The central pipeline owns IDs, coverage, ownership, channel matching, sorting, caching and publication. Unknown extensions receive inventory-only coverage. No runtime plugin discovery.

A concrete next adapter would support Python `.py` modules and literal imports. After license and packaging review, pin a tree-sitter Python grammar and parser in the worker, translate byte offsets to UTF-16 columns with Unicode tests, and resolve explicit relative imports and local `__init__.py` packages over the supplied inventory. Mark dynamic imports, ambiguous search roots and Python environment packages unresolved. A separate bounded FastAPI adapter can later emit receiver facts joined to a JS client by the same destination-binding rule. Gate on mixed-language fixtures, namespace collisions, deterministic warm/cold agreement and no Python process or environment loading. Enabling one language changes the relevant adapter version vector, with no change to the client’s action vocabulary.

### Source structure and calls

1. Read the root manifest, supported workspace patterns (literal directories and single-level `*`), package manifests, source roots, project references and nearest TS config. Honor local JSONC `extends` with cycle and depth checks. Classify dependencies, optional/peer/dev dependencies, TS references, scripts and entry points separately. Never run package scripts or evaluate a Vite configuration.
2. Parse `.js .jsx .mjs .cjs .ts .tsx .mts .cts` and declarations with extension-appropriate syntax. Admit relevant test files with a test role. Separate fixtures, build scripts and generated types. A filename match may suggest a test. It cannot prove the test exercises the operation.
3. Extract imports, re-exports, aliases, side effects, literal dynamic imports, unshadowed CommonJS `require`, direct lexical calls, named exports and type-only references. Preserve mixed import statements at binding granularity. Resolve barrels with visited sets. Model symbol references separately from actual calls. Narrow the AST node before reading a literal. The pinned `SourceFile` type does not publicly declare `parseDiagnostics`. Isolate that runtime field behind a version-checked, read-only adapter guard that validates the result and fails closed if missing. Test a malformed file and a correct one against real parser output. Do not scatter unchecked casts or silently assume an empty array. A syntax error invalidates uncertain facts for that file. Keep its file node and diagnostic.
4. Resolve only in the accepted inventory. Respect exact relative paths, extension substitution for written `.js` → `.ts/.tsx`, `.mjs` → `.mts` and `.cjs` → `.cts`, directory index files, config paths, workspace names and supported exports/subpaths. Respect the selected module resolution mode and conditional exports. Represent separate type, import and require conditions. Ambiguity, blocked exports and unsupported conditions produce a reason. Do not select whichever file the filesystem happens to return first.
5. On Boof include `@/*` from the UI’s own tsconfig, `@boof/heart/schema` and `@boof/facedisk/cli/*.js`. Resolve `@boof/boof` to `bin`. Keep UI and CLI as separate application boundaries. Evidence of one CLI import cannot be attributed to the browser. TS project references and the Boof boundary allowlist describe possible dependencies only.
6. Queue unsupported languages for inventory and config-based grouping. Treat a C helper such as `packages/sandbox-linux` as a module with unknown code-level imports. Distinguish built-ins, third-party packages, unresolved internal references and proven external services.

### Following an actual caller

Support three bounded member cases in addition to lexical calls. First, an import bound to an immutable local object with a statically named function property can resolve `api.getTaskDiff`. Second, follow a unique named method of an unmodified local whose exact class type is explicit or comes from an unambiguous function with a declared return type. Unwrap one awaited `Promise<T>`. Link `const svc = await requireProject(...)` through the explicit [Promise of ProjectService](../../packages/heart-server/src/api/ops/common.ts) to `ProjectService.taskDiff`. Keep the call, return annotation and class method as separate evidence. Label this a **declared type target**, since runtime dispatch can differ. Third, follow literal destructuring and safe aliases through these cases. Stop at reassignment, shadowing, computed members, spreads that replace a method, unions, ambiguous overloads, inheritance ambiguity or missing annotations. Test each stop. A name match alone never supplies a receiver.

### Communications

A connection is a result of joining compatible **facts**. The browser never derives a connection by comparing labels. Static evidence says what code can do. It cannot prove what ran, when, or how often.

| Input                         | Extract and join                                                                                                                                                                                                                                                                  | When proof is incomplete                                                                                                                                    |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HTTP clients                  | Find literal `fetch`, unshadowed aliases and tested local wrappers. Track path, method, params and request types. Fold finite templates, same-file constants and proven passthrough helpers. Handle a missing method as GET only for a URL with no method override.               | Dynamic host, unknown method, spread that could override options, unbound client or unresolved wrapper yields a partial call site with the precise unknown. |
| HTTP receivers                | Trace Hono router construction, verbs, literal mount prefixes and child routes. Supply a separate pure adapter for static Boof `defineOp` records reached through the actual registry and `mountOps`. Extract scopes, schemas and errors from reachable evidence.                 | Unmounted declarations stay declarations. Do not turn a catch-all or a matching pathname on another origin into a handler match.                            |
| OpenAPI JSON                  | Parse local paths, operations, parameters, responses and security declarations. Follow bounded local references with a visited set. Show contract drift beside conflicting code.                                                                                                  | Checked-in documentation can be stale. No fetching external references, no automatic inference of traffic.                                                  |
| Server-sent events            | Pair a subscription URL with an evidenced stream response. Trace the explicit subscriber and handler. Represent subscriber → provider as a subscription and describe provider → subscriber event delivery inside it.                                                              | A streaming body alone does not establish SSE. Keep the event type or producer unknown when not linked.                                                     |
| Event or queue                | First support a concrete tested publish/subscribe API with literal topic and shared broker binding, for example Redis `publish` and `subscribe` on an explicitly shared alias. Show publisher → channel → consumer. For an in-process emitter require the same resolved instance. | A repeated topic string across different or unknown brokers produces candidates only. No exactly-once, order, fan-out or retry claims without evidence.     |
| Stores and external resources | Match explicit configuration bindings or an exported resource identifier with known accessor operations. Distinguish reads, writes and unknown access. Present a shared dependency when appropriate.                                                                              | Never record a connection string, invent a store from a package dependency or infer peer communication from a shared table.                                 |

For v1, require working HTTP and stream extraction plus one bounded event adapter and explicit resource bindings. The Boof-specific adapter is selected by verified syntax and registry structure. No hard-coded list of service names, operations or answers. Defer generic framework guessing.

The initial channel adapter implementation is deliberately narrow: it matches `connectEventStream` to a literal GET route only when that router is mounted at `/api` and its imported local helper is proven to call fetch (directly or through a fetch-backed `doFetch`) and then `readSse`; it emits separate subscription and delivery relations and leaves retry, ordering and delivery guarantees unknown. Its evidence follows the `useLive`/`start` caller, stream helper, reader and mounted route. It recognizes `new Broker("literal")` with literal `publish`/`subscribe` topics and a small set of `new Database("literal")` read/write accessors. Relations retain caller/receiver or binding spans; a broker join requires the same broker identity and topic, and a store produces accesses to one shared resource node rather than peer calls. Dynamic endpoints, broker identities and topics are counted as unresolved. General binding/config declarations and broader router composition remain unsupported.

**Matcher.** Normalize a method and a relative URL into segments. Strip values, query and fragment, preserve parameter names as display metadata, keep literal values that are proven safe route segments, and treat parameter positions as holes. Accept equivalent template syntax only under a supported router. Respect path case, prefix and trailing-slash semantics. Resolve the service through an explicit alias, evidenced internal origin or proven same-origin mount. A path match alone is insufficient. Prefer an unambiguous exact route under the actual dispatch rules. Multiple viable handlers produce an ambiguity with candidates in **Gaps**. Never invent a winner using substring similarity.

**Boof’s relative paths.** Evaluate `api/v1` and `P`/`T` from the helper call site, following `encodeURIComponent` as a parameter hole. The optional `?path=` branch changes parameter presence, never operation identity. Prove a missing `init` at that call before applying the default GET through the wrapper’s spread. A nonliteral options spread that might override the method stays unresolved. Trace the URL with a symbolic application base, using [the injected document base](../../packages/heart-server/src/server/ui-document.ts) or an explicit application-relative binding. For a browser viewing `/boof/p/demo/painter` the base is `/boof/`. The external request becomes `/boof/api/v1/…` while the server-local template begins at `/api/v1/…` after the known prefix is stripped. Never strip arbitrary leading path segments. An absolute-root path bypasses the document base. Test a changed mount, wrong base depth, missing prefix, cross-origin client and unknown proxy rule. Unknown deployment details leave a conditional application-relative match with no claim about the deployed hostname.

**Dispatch and tests.** For the Boof adapter, recognize the actual sequence of literal registry entries, spreads of resolvable local arrays, `defineOp` records, `mountOps` calls, `register`, `op.execute` and the outer router mount. A registry entry alone is insufficient. Support the finite subset of local Zod declarations needed for nested `object`, `array`, `enum`, `optional`, references, constraints and metadata. Preserve source evidence for each field. Capture literal `OpError` status and code at reachable handlers or their resolved methods. Confirm the test helper chain `diffUrl(id) → call(...) → app.request(...)` against the same route, displaying it as **Test exercises route**. A fixture path parameter supplied as `demo` may match a single slot under this router’s rules. Test titles, free-form descriptions, generated docs and comments alone cannot verify behavior. A description-only fact is marked as a declaration.

Bound template expansion to 8 nested helpers, 16 variants, 32 import hops, 128 route segments and 256 schema fields per operation. Stop recursion on cycles. Exceeding a budget creates a named coverage gap. Extract only allowlisted contract metadata, symbols, field names and safe type structure. Do not persist literal body contents, headers, tokens, cookies, user data or environment values. Escape repository-controlled strings on every presentation surface.

## 4. Query semantics

### Counts, projections and drill-down

Keep facts at the most specific proven endpoints. A query projects those facts onto visible ancestors without rewriting them. Centralize this in the engine so the graph, list, inspector and exported counts cannot disagree.

```text
eligible = relations matching the selected roles, kinds and evidence filters
for relation in eligible sorted by id
    u = visibleOwner(relation.from, scope)
    v = visibleOwner(relation.to, scope)
    if both endpoints are outside scope, skip
    if u equals v, put it in that node's internal set
    otherwise add relation.id once to bundle[u, v, relation.kind]
```

- **Systems** applies the hierarchy above. **Packages** projects onto independently recorded package keys. Its **Declared** layer must equal the set of unique directed local `dependencies` and `devDependencies` pairs, minus self, including `bin`. Keep both declaration sites if a dependency occurs in both fields. Report optional and peer declarations separately. Imports remain a second selectable layer. The compatibility count uses unique ordered pairs of concrete importer and imported file, with separate site and symbol details. An account of how many times a module was imported must name the unit. Count repeated calls and sites separately.
- **Services only** projects symbols to their owning file, retaining direct edges with two classified file endpoints. Group by actual owner when needed. A filter may not collapse A → module → B into a direct A → B. Keep external stubs for matching neighbors and expose hidden non-service totals on both sides. A selected file’s summary includes both uses and users without a further tab selection. The project Files index uses the same membership and paging rules and may directly select any admitted descendant.
- At project scope a visible owner is a top-level boundary or its current collapsed group. Inside a boundary it is an immediate child or the nearest external boundary proxy. Keep both incoming and outgoing foreign references. Internal relations reappear when opening the owner. At a leaf show a true recursive call as an explicit self-reference in its inspector.
- Use one visual arrow per ordered pair with a breakdown by channel. Give reverse directions distinct paths and label positions. Distinguish `relationCount` (unique concrete IDs), `operationCount` (distinct normalized operations by channel and receiver), `siteCount` (unique originating observations) and `declarationCount`. For an import show import counts. For HTTP show operation counts. For a mixed family use the relationship count with a breakdown. Never call any count a request volume.
- A manifest declaration stays separate even when actual imports exist. It can corroborate an interaction. Do not silently drop it, double-count a request from an OpenAPI record or treat two different protocols as one. A collapsed group has a deterministic ID derived from scope and its stable member keys. It is a view object with a member list. It must not be written back as a system.
- A bundle drill uses the same source, scope, group membership and filters as the original view. For temporary groups use `g_` plus 32 hex characters over the publication, scope, normalized filters, grouping version and sorted member IDs. Accept only group IDs regenerated by that same projection. Keep groups outside the canonical graph. Opening one expands its members. Selecting a real member resolves its ordinary node ID. Display the exact contributing relation IDs, sorted with verified interactions first, stable tie-break by channel, operation key and ID. Evidence can be paged without changing totals. A primitive edge has the same UI as a one-item bundle.
- Invariant for a projection with no suppressed data — the union of internal and visible relation IDs is the eligible set touching the scope. The sets are disjoint. With limits, assign additional IDs to a counted **More connections** set. Test both directions on every level, including a cycle, an isolate, a shared dependency and a filtered cross-boundary link.

### Pair and impact

Use adjacency indexes by concrete endpoint and by role-aware owner. For disjoint A and B expand each to its descendants. Compute direct sets by ordered endpoints, compare shared outgoing neighbors separately, and offer directional paths through other systems. Run breadth-first search in both directions. Default to three hops, maximum five, keep up to five shortest simple paths per direction and visit at most 5,000 nodes or 20,000 edges per query. Order ties by stable IDs and mark any truncation. Avoid duplicate cycles with a visited set per path and prune states beyond the best useful distance. Return the ordered relation IDs that justify every hop.

Carry full system identity through a path. Two unrelated internal operations that happen to live in a common package can support a **Structural path** only. The **Call path** label requires a continuous sequence of resolved caller/receiver bindings. For a channel show the broker as a real intermediary. Do not mix type-only, build-only or possible paths into production impact by default. Allow an explicit exploratory layer.

**Test coverage here means static association.** Index direct test imports and route exercises alongside the HTTP adapter in P06. Include these references in P10 connection details. Add ranked suggestions and a broader test search in P12–P14. Do not mix test calls into the production site total.

**Impact** traverses incoming dependencies from the selected operation, module or boundary. Keep direct consumers above indirect consumers, return the shortest supporting path and count alternative paths. For a removal use the old graph to find former consumers. For an addition use the new graph. For a signature change return the union with before/after labels. Tie tests to actual imports, resolved calls or a verified client-route pair. Show lower-confidence naming conventions separately. Keep unknown surfaces visible even when the reverse index is empty.

**Search** indexes display names, fully qualified identities, relative paths, normalized route templates, public operation names and event aliases. Prefer exact match, prefix, then substring, with a stable tie break. No regex input, embeddings or model. Retain the query in component memory. For larger projects index shards by normalized prefixes and exact tokens. Limit per-query work and identify incomplete results.

### Layout is presentation

Use a fresh flat graph, deterministic order and fixed node dimensions for each level. Collapse strongly connected components for ranking, then expand members in stable order with separate return lanes. Preserve arrow direction through layout. Start with horizontal ranks on desktop and vertical ranks where a narrow viewport benefits. Allocate label bounds before routing, offset reciprocal paths, then check label intersection against nodes and other controls. If any labels still overlap, reduce the projection or move labels to dedicated linked lanes. A graph that needs unclickable buttons to fit fails.

**Fit algorithm for P11.** Sort nodes by canonical ID, then edges by source, target, kind and ID before inserting them into a new layout graph. Reserve label dimensions even before a custom edge mounts. Evaluate both left-to-right and top-to-bottom at the actual available canvas size. For each, compute `min(1, availableWidth / graphWidth, availableHeight / graphHeight)` after padding. Reject candidates with clipped content, labels below the required type or hit-target size, or intersecting screen-space controls. Choose the most readable valid candidate, breaking ties by the prior orientation for this session and the documented default for a fresh view. Re-run after the inspector changes usable space.

When neither candidate fits, try compact nodes with full names still accessible, then reduce visible detail by grouping lower levels and use boundary callouts. Preserve a discoverable marker and count for every collapsed region. For a very narrow, dense view, keep the full structural picture as a small orientation aid and place readable node and connection controls in the synchronized list below. Clicking an overview region must expand it. Never instruct a user to tap a miniature unlabeled line.

Use a separately versioned [edit store](boof.md#saved-edits-and-removals). Compute a deterministic baseline for each new real scope and projection family. On first materialization save or reconstruct its complete geometry, including untouched x/y. On the next paint overlay **all** existing coordinates, manual and automatic. Place additions in stable ID order in free nearby slots and route around retained items. A pin additionally resists explicit rearrangement. Retain deleted identities’ positions outside live layout and relocate **new** nodes on restoration if their spot is already in use. For conflicting saved positions keep both values and surface overlapping items in the list with a **Resolve overlap** action. Never silently move a saved item. Keep camera state in session memory only. Browser storage is never authoritative for edits. Synthetic grouping bounds are derived from members and kept out of the durable node key space.

## 5. Updating a diagram

1. Capture the effective manifest. Hash canonical path, bytes, input role, relevant config, ignore decisions, policy and rule versions. Validate cached syntax facts against their schemas and version. Discard invalid or incompatible entries.
2. On identical inputs reuse the graph and skip parse and publish. Update only the run record with the latest successful verification and emit no domain event. If the branch or task context changed, reuse facts under a distinct source stamp.
3. Otherwise reuse **unlinked** facts for untouched files. Keys include content digest, path when a rule depends on it, parser version, syntax mode, rule version and relevant options. Reparse changed and added files. Remove facts for deleted files. On unsupported changes to cache policy perform a full build.
4. Rebuild the ownership table, export and route indexes and **re-link the entire accepted fact set**. This handles invalidations across files, including newly resolvable imports, removed targets, alias changes, barrel edits, competing routes and service splits. Do not optimize the linking frontier until incremental-versus-clean tests prove equivalence.
5. Validate uniqueness, parent acyclicity, endpoint and evidence membership, coverage accounting and deterministic order. Hand the host a complete candidate. The [publication protocol](boof.md#storage-and-publication) verifies source identity again before replacing the current pointer.
6. Reconcile against the last successful checkout graph **and** its history, then publish the new graph, history reference and presentation baseline together. A task comparison reads two immutable versions and does not update the checkout’s history. The standalone command runs the identical reconciliation over its prior envelope. The generated graph stays independent of that envelope’s history, edits and layout.
7. For an eligible file save, batch hints as described in [refresh behavior](boof.md#refresh-behavior). First try full bounded re-enumeration and byte hashing with parse reuse. If that misses the save budget, retain the previous manifest and parsed facts in a bounded warm worker, hash the signaled paths and invalidate dependent inventory entries. Treat this fast result as **Checking** until a full verification succeeds. Watch hints can never certify an unchanged graph. Avoid changing visible history on a speculative result.

### Reconciliation rules

| Condition                                                                    | Published state and retained data                                                                                                                                                                                                                                                                                                                                                                        |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stable ID still present                                                      | Update only generated facts, positions and notes stay attached. Moving a line changes evidence. A display-name change cannot change an explicit system key.                                                                                                                                                                                                                                              |
| New ID                                                                       | Add `present` once and choose a deterministic free position. A renamed file is a removal and addition by default. A unique equal file digest in a deleted and a new path may suggest a move for review. Require explicit [reattachment](experience.md#personal-layout-and-notes) before transferring private edits. Keep ambiguous copies separate. A confirmed transfer changes only the owner overlay. |
| Missing node or relation in a fully comparable scope                         | Keep a minimal last-known record with `status: "removed"`, ID, former owner or endpoints, safe label, kind, previous evidence location if still permitted and last-seen graph digest. Remove incident relations from live adjacency. Preserve tombstones through successive paints, including deleted groups and their files.                                                                            |
| Missing due to failed parse, changed coverage, ambiguity, exclusion or a cap | Mark the difference indeterminate. Retain the last good ID set privately for a later comparable scan. Withhold newly forbidden information, including historical labels and paths. Never publish a false deletion or fall back to a source excerpt.                                                                                                                                                      |
| ID returns                                                                   | Clear the tombstone, restore the original note, position and pin, and reconnect only currently verified relations. A changed operation key is a distinct relation.                                                                                                                                                                                                                                       |
| No change                                                                    | Same bytes, same edit revision, same graph and history pointer. No content write, layout reset or notifications. A successful check may update separate run telemetry.                                                                                                                                                                                                                                   |

Keep three distinct outcomes. A deterministic partial result can describe unsupported files, configured caps or isolated syntax errors. A failed or unstable attempt retains the previous successful snapshot. A successful empty project is valid only after stable enumeration. If the previous graph was usable and the new capture unexpectedly loses all readable files through errors, treat the attempt as failed. Purge stale cache entries only after the new publication succeeds.

**Version 1 compatibility.** The explicit portable importer and fixture converter must validate version, bounds, unique IDs, parent and endpoint membership, count fields and all edit types. Map `pkg:<name>` to a unique package and `mod:<name>/<extensionless-path>` to a unique admitted source path. Reconstruct each old edge from its endpoints and original kind. Report ambiguous collisions, unresolved edits and removed legacy records in a recoverable migration report. Never silently assign one old edit to two files. Import `x`, `y`, `pinned` and `note` by validated identity. Carry removed markers into history and retain the original file until the conversion validates. Drop the absolute root and timestamp. Use **Legacy declaration, no source location** for unsupported old evidence. No implicit import of arbitrary project JSON or global demo localStorage into Boof. No invented HTTP or runtime facts.
