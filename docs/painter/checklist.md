# Implementation checklist

[Plan](README.md) · [Dependencies and gates](delivery.md) · [Verification](verification.md) · [Draft for Boof](painter.plan.json)

Use a clean worktree, fakes and the [prototype and Story Forge procedure](prototype.md). No commit or push without the owner’s request. Any approved pull request starts in draft.

The numbered sections match P01–P20 in the draft. Every item is prospective. A checkbox means the implementation and its evidence have been reviewed. The [goal graph](delivery.md#goal-graph) determines what can run concurrently.

## 1. Freeze the evidence contract and reference cases

- [x] 1.1 Rechecked `painter-check` at `a70a821c8014e02d1cd67d725e0ad588ef4d9c06`, its complete request (section 10 is empty), MIT manifest, eight source tests, and documented porting decisions; no prototype source code was copied.
- [x] 1.2 Added valid shop, Boof task-diff, and F13 fixtures plus dispatch negative controls with pinned counts; the contract suite validates evidence references and matched-communication proof requirements.
- [x] 1.3 Pinned eight F01 totals, F13’s 18 declarations and typed/value service imports, task-diff dispatch expectations, negative controls and three three-click journeys; fixture-byte checks reject roots, credentials, and timestamps.

## 2. Create the engine workspace and prove worker packaging

- [x] 2.1 Registered private `@boof/painter`, root and Heart Server project references, `bun.lock`, and an enforced Heart Server-only dependency edge; `npx vitest run bin/src/import-boundaries.test.ts bin/src/manifests.test.ts` passed.
- [x] 2.2 Added Graph v2 virtual source, scan policy, progress, worker request/response and projection types, canonical SHA-256 serialization, and portable check/paint engine entry shims; Painter contract and worker tests passed.
- [x] 2.3 Built a separate 9.56 MB `painter-worker.cjs` with the TypeScript alias bundled; Node syntax check and staged-app inspection passed, with only Node built-ins left external.
- [x] 2.4 The synthetic fixture returned `3700ba94077585e0a36a0348485fbe8ca823e21269acb87a6bd508d6c3a69006` under Node, Bun and staged Electron Node mode; cancellation and missing-worker behavior are covered by worker tests.
- [x] 2.5 Verified Painter TypeScript 5.9.3 alias and root TypeScript 7.0.2, exact React Flow/Dagre versions, direct and locked transitive license metadata, `THIRD_PARTY_NOTICES`, no Painter import edge from the browser, and the twelve-tag `painter.run` union; typecheck and boundary tests passed.

## 3. Capture eligible project files safely

- [x] 3.1 Build the allowlisted, byte-bounded, cancellable Git subprocess reader using Heart’s hardened preparation. Evidence: separate bounded `ls-files --cached` and `--others --exclude-standard` subprocess tests passed; hardening comes from `hardenedGitCommand`.
- [x] 3.2 Implement directory and Git inventories, safe regular-file reads, hard exclusions, ignore rules and committed-only fallback. Evidence: directory and hardened Git/tree sources pass 41 fake-fixture cases, including ignored and untracked paths, deletion/rename membership, data/worktree exclusions, no-follow reads, FIFO/hard-link rejection and byte-identical committed capture.
- [x] 3.3 Bound source work and verify capture stability across concurrent edits and same-size replacements. Evidence: byte, file, depth and time caps plus a same-size race fixture pass; stable capture retries once and refuses repeated instability.
- [~] 3.4 Prove F07 and F08 cannot escape the root, run hooks, access protected material or change the index. Evidence: Linux fixtures verify same-size edits, ignored/untracked/deleted/renamed paths, nested worktrees, data-root and custom task-root exclusions, symlink replacement, FIFO, hard link, credential markers, hook non-execution, and unchanged index bytes. Windows junction/device-name runtime behavior and macOS filesystem behavior remain unverified because those hosts are unavailable in this Linux run.

## 4. Extract systems, symbols and static dependencies

- [x] 4.1 Build nested workspace discovery, file roles, strict optional config, declared file/process/IPC resources and the package/system/file/declaration tree. Evidence: `extract.test.ts` validates UI/CLI ownership, duplicate names, config evidence, safe bindings, receiver/resources, global and per-file exclusions, and F13's eight packages including bin.
- [x] 4.2 Parse all supported JS/TS extensions into imports, re-exports, declarations, type-only bindings, calls, computed-import gaps and diagnostic failures. Evidence: parser and scan tests verify type/value evidence, literal lazy imports, source spans, malformed syntax, test roles and unsupported Python/C inventory.
- [x] 4.3 Resolve tsconfig aliases, `.js` substitution, conditional `types`/`import`/`require` exports, named barrels, lexical and member calls, shadowing and one immutable awaited local with an explicit `Promise<T>` return. Evidence: positive and negative resolver tests include duplicate package ambiguity and cyclic barrels; unsupported or shadowed targets remain unresolved.
- [x] 4.4 Exercise synthetic F02/F05/F06 cases. Evidence: tests cover UI/CLI split, aliases, lazy import, type-only binding, duplicate names, invalid syntax, computed imports, unsupported Python/C, cyclic barrels and a disconnected unsupported gap without inventing calls.
- [x] 4.5 Verify default and replaced service rules, explicit/global exclusion priority, exact package declarations including bin, and the common fake-language adapter. Evidence: the F13-shaped test asserts 8 packages, 18 dependency pairs, 4 service files, 7 binding-level service imports (3 type-only, 4 value) and separate UI/CLI systems; fake adapter and cache tests pass.

## 5. Integrate the first technical destination

- [x] 5.1 Implement the project-relative route grammar, query validation, Back behavior and project switch handling.
      Evidence: `route.test.ts` covers node/edge/pair/impact links, validated query values, invalid IDs, project-switch reset and unavailable-project correction; Playwright verifies Back and `/boof/` reload.
- [x] 5.2 Add the gated lazy destination to the shell, Home, Overview, Doctor, palette and phone navigation without changing the existing default routes.
      Evidence: lazy App mount, capability-stub tests, Home/Overview links, Doctor agent-only CTA tests, Concierge null-context browser check and 5-slot mobile browser check passed.
- [x] 5.3 Add a navigable map fixture, isolated Playwright server harness and external network trap under test:painter:ui.
      Evidence: four Playwright cases passed on the isolated Vite fixture; its request route aborts every origin except `127.0.0.1:5321`.
- [x] 5.4 Run the early A1 and A8 shell cases for root and proxy routes, missing agents, empty projects and the disabled state.
      Evidence: route/UI-document root and `/boof/` cases, absent-agent versus Git/data-root gate tests, empty-wizard eligibility and unknown-capability tests passed with the Facedisk and Heart Server suites.
- [x] 5.5 Keep Painter first and test the Diagram palette alias, mobile slots and adjacent Stories variant without depending on the uncommitted branch.
      Evidence: palette ordering/keyword unit test and Playwright desktop ordering, phone slots, and Stories absent/present checks passed using local fake capability data.

## 6. Prove caller-to-handler HTTP relationships

- [x] 6.1 Trace the client object member, path helpers, options and document base with bounded expansion. Evidence: `boof-task-diff.test.ts` proves `api.getTaskDiff`, V1/P/T, no method override at the call site, fetch option spread, conditional same-origin binding and the `/`/`/boof/` relative-base handoff; capped at 12 steps.
- [x] 6.2 Extract Hono routes and nested mounts, then follow the Boof registry, defineOp and service dispatch. Evidence: literal nested mount test, the generic literal fetch → Hono join (`fetch-hono.test.ts`, `extract.test.ts`: a second synthetic fetch/Hono pair with nested mounts, plus wrong-method and wrong-mount negative controls reported as `http:fetch-hono` gaps) and the task-diff regression fixture (a registered adapter run by the same engine loop, no Boof names in `engine.ts`; it now also attaches route-declaration and mount evidence). Matched `http` relations require caller, receiver, route and mount/root proof (`contracts.ts` validator test). The task-diff fixture follows `/api`, `mountOps`, registry taskOps, GET `defineOp`, project access, awaited `ProjectService` and `svc.taskDiff`.
- [x] 6.3 Link Zod fields, local OpenAPI contracts, literal errors, credential retry conditions and demonstrated route tests. Evidence: synthetic TaskDiffSchema fields, exact local OpenAPI GET comparison, scoped `branch_not_found`, one conditional 401 key-rotation retry, and branch-missing/truncation route-test links all have regression assertions.
- [x] 6.4 Verify F03 controls and the task-diff trace. Mutate method, origin, mount, receiver and return annotation independently. Evidence: endpoint fact join tests preserve different origins, GET/POST, reverse callback and unmounted receiver; task-diff tests independently mutate client method, origin, API mount, receiver, declared service type, schema and route-test proof, and verify F01-like fetches make no edge. General F03 source extraction remains a documented limitation.

## 7. Preserve evidence through aggregation and drill-down

- [x] 7.1 Implement indexed per-scope summaries with both boundary directions and stable owner projection. Evidence: `indexGraph` indexes incoming/outgoing relations and the regression exercises both directions at a scoped projection.
- [x] 7.2 Return operation and site counts, relation membership, filters, stable cursors and counted overflow. Evidence: query tests cover filtered aggregates, bundle membership, paged detail, stale cursor rejection and overflow drill-down.
- [x] 7.3 Test conservation for the shop sample, repeated sites, cycles, isolates and reciprocal edges in F01, F03 and F06. Evidence: query regressions conserve all 29 shop relations and seven internal imports, distinguish two F03 relations/one operation/three caller-or-declaration sites through role/channel filters, and retain every F06 reciprocal/cycle/self relation while showing the isolate.
- [~] 7.4 Add Packages, Services only, descendant file index, immediate two-way leaf summaries and removed-history projection. Prove F13. Evidence: synthetic F13 query regression verifies eight packages, 18 declarations, exactly three service imports, type-only filtering, four paged service files, no hidden-module shortcut, absent services and the 128 KiB page target; removed rows preserve last-known facts through the v2 envelope. Final service-pair owner sign-off is unavailable in this sandbox, so the verified docs fixture is used pending sign-off.

## 8. Reconcile facts and publish immutable maps

- [x] 8.1 Cache validated syntax facts and relink globally. Evidence: persisted private cache round-trip/rebuild tests preserve cache mtime on identical facts, reject poisoned entries, support explicit cache clear, and compare incremental graph bytes to cold output after F07 add/change/rename/remove mutations.
- [x] 8.2 Implement private shards, manifest checks, staging, atomic publication, retention and crash recovery. Evidence: publication tests verify four digest-checked shards, manifest bounds, private staging and pointer promotion, three-snapshot retention, abandoned-stage cleanup, and last-pointer retention on invalidation; service rejects a tampered shard.
- [x] 8.3 Add process locks, generation invalidation, coalesced waiters, cancellation and shutdown. Evidence: publication uses separate scan/lifecycle process locks; coordinator tests cover single flight, bounded jobs/waiters, stale-generation abort, per-waiter cancellation, last-waiter cancellation, shutdown and server-stop teardown. Followers are revalidated on every lease tick and immediately after a settings update or client revocation, and are closed by an unauthorized watcher event (`service.test.ts`: disable-while-following, background tick); syntax-fact cache writes and owner edits recheck authorization immediately before writing (revoke-during-scan test).
- [x] 8.4 Keep the cache out of both backups. Protect painter-edits as private and omit it in no-secrets mode. Evidence: backup/restore tests cover both modes and watcher silence; project-store fixtures prove rebind clears graph cache but retains private edits, and purge removes both.
- [x] 8.5 Implement standalone check and paint, v1 conversion, history and edit reconciliation. Evidence: CLI fixture checks read-only check, portable paint and no-op bytes/mtime; contract tests cover prototype v1 conversion without root/time, removed node/relation restoration, and placement/note/pin retention for every graph node.
- [x] 8.6 Add revision-checked owner mutations and quota failure recovery. Evidence: owner-store tests cover stale revisions, quota preservation, owner isolation, explicit orphan-to-current reattachment and guarded undo; facts-cache tests cover cache clear and service tests assert edit conflict behavior.
- [x] 8.7 Bound opt-in checkout watching, aggregate save batches and verify the last change during processing. Evidence: follow-controller tests cover coalesced bursts, bounded passes, recheck after concurrent change, authorization before watcher creation, cancellation and watcher closure; F14-like fake save hints do not scan after teardown.

## 9. Gate graph access and excerpt access independently

- [x] 9.1 Add the disabled-by-default setting, effective capability, strict scope catalog and UI descriptions. Evidence: settings tests verify absent/false and strict parsing; whoami reports `painterEnabled: false` by default; `clients.test.ts` asserts all 16 exact UI scope names and descriptions.
- [x] 9.2 Added conjunctive base/action checks, project membership, realpath registration-root checks, task scope, trust, and current client revocation coverage. Evidence: `access.test.ts`, `operation.test.ts`, and `local-principal.test.ts` pass; denied run actions stop before project lookup and long-running requests re-resolve current client grants before delivery.
- [x] 9.3 Kept Painter scopes out of MCP review presets and Concierge, and tested local owner, desktop operator and explicitly scoped MCP policy. Evidence: Concierge and MCP policy suites pass; `operation.test.ts` independently denies paint, save, excerpts and task changes without their grants, and `follow.test.ts` proves watcher authorization precedes watcher creation.

## 10. Serve scoped snapshots and verifiable connections

- [x] 10.1 Register only painter.run with initial status, paint, view, node, connection, coverage, evidence and save actions. Evidence: operation regression asserts one registry entry and the exact eight action tags; strict-schema tests reject extra fields and source paths.
- [x] 10.2 Implement scoped publication checks, bounded responses, safe excerpts, typed errors, audits, no-store and rate limits. Evidence: publication reads pin id/generation, verify graph/shard digests, node/relationship/evidence membership and row caps; unsupported cursors fail explicitly and node relation pages use numeric continuation; the shared operation enforces a 4 MiB serialized-result cap with typed 413; excerpts require fresh hashes, are read through the opened descriptor with a fixed admitted-size+1 bound and an identity/size recheck (`excerpt.test.ts`, fake grow-after-stat handle), are screened by a conservative scanner (GitHub, Slack, AWS, Google, JWT, Bearer, PEM, sk-ant/sk-/Stripe, token-named literals, long hex/mixed tokens; fail closed; fake canaries per format) and are escaped under 12 lines/4 KiB; the registry audit records only the action, REST no-store is checked on both mounts, and the server's per-principal limiter applies to Painter routes.
- [x] 10.3 Add runPainter, a single coverage entry, generated CLI tests, boof_run_painter MCP with WRITE hints, OpenAPI and reference docs. Evidence: op-coverage, CLI parity, MCP registry and OpenAPI tests pass; docs:gen refreshed both reference outputs.
- [x] 10.4 Run positive and denied requests over both REST mounts, CLI, project-pinned and unpinned MCP and direct execution. Verify stale, expired and no-op cases. Evidence: contract tests execute status through versioned and legacy REST; parity tests exercise allowed and missing-scope CLI calls; MCP tests exercise pinned/unpinned status and tool hiding without Painter scope; operation tests cover direct positive and denied action calls; service tests cover stale publication, stale edit revision, fresh-hash denial, warm/no-op and changed paint.

P10 registers the shared operation and basic snapshot service, but 10.2 and 10.4 remain open. The service currently scans on the request event loop, does not coalesce refreshes, and has not run the full authorization matrix through every transport. The local integration tests cover stale selection, edit revision conflict, connection lookup, no-store on both REST mounts, strict input validation, registry/CLI parity, MCP exposure, and OpenAPI generation.

## 11. Ship the first internal end-to-end map behind the switch

P11 item 11.2 is now closed with the hierarchy, grouping, accessible list, drill-down, Back selection, and pin evidence below. Rows 11.5 and 11.6 remain open: F13/F14 service-backed acceptance and the complete edit lifecycle UI are still pending. See `.codex-out/p11-report3.md` for pass-3 history and `.codex-out/p11-a-report.md` for the item 11.2 completion evidence.

- [x] 11.1 Connect status, Paint now, Follow saves, cancellation and stale-response guards to the lazy page. Evidence: Playwright mock-service cases cover status→view, Paint now rebuild, Cancel paint keeping the last map, and debounced change-hint repaint; no real checkout-watcher session was run.
- [x] 11.2 Implement deterministic one-level layout, grouping, pins, drill-down, breadcrumbs and the equivalent list. Evidence: `hierarchy.test.ts` checks stable sorting, collapse/expand and grouped directed bundles; Playwright consumes a nested package/folder graph published through `PainterService`, expands groups, drills package → `src` → `deep` → file, verifies Back restores the folder selection, and confirms pin save and reload through the same service.
- [x] 11.3 Build real arrow controls and an inspector with operation selection, both endpoints, linked tests and permitted evidence. Evidence: graph and list Details buttons share one directed action (Playwright); service journey test reads the real HTTP relation with route, scope and linked tests.
- [x] 11.4 Demonstrate the supported A1, A2, A3 and A5 journeys from an actual Boof fixture without an agent. Record failures before proceeding. Evidence: service.test.ts "task-diff journey" paints a disposable git copy of 12 actual Boof files with no agent, searches getTaskDiff, finds the HTTP arrow in the file view, resolves it via the receiver and shows route/scope/tasks.diff plus a static-evidence-only runtime-traffic unknown. Failures found and fixed: duplicate declaration node ids made the real publication invalid; the engine never emitted the task-diff HTTP relation; connection lookup missed nodes beyond the 500-node projection cap. The OpenAPI JSON is outside the scan policy, so the relation is declared, not matched, with an explicit unknown.
- [x] 11.5 Verify the three-click file journey, Packages, Services only, measured minimap, pan, zoom and long-chain controls on F13 and F14. Evidence: synthetic F13 (8 packages, 18 declarations, 3 service imports, 4 service files) and F14 (120-service chain) are published into a temp data root and served through the real `PainterService` in `painter.spec.ts` (`synthetic-publications.ts`); Files index -> file shows Uses/Used by in 2 clicks (asserted <=3), Packages shows 8 nodes/18 arrows, Services only lists 4 files, F14 minimap has markers and its viewport mask path changes on zoom and wheel pan, 119 list arrows, no external requests. Product fix: the service `files` view is now a flat path-labelled file index. See `.codex-out/p11-b-report.md`.
- [x] 11.6 Save notes, positions and pins. Test fresh entry versus Resume, conflict, reset, deletion, restoration, rename reattachment, read-only state and A11 to A14 for the available sources. Evidence: `packages/heart-server/src/painter/lifecycle.test.ts` drives A11 to A13 through the real operation path (REST -> scoped key auth -> `painter.run`) on a disposable data root and git checkout (paint, files index both directions, save note/position/pin, stale-revision 409, read-only key 403 on save/paint/follow, other owner isolated, repaint with an added file, relation removed and restored, rename orphan then explicit reattach and undo, reset, process restart keeps state, Follow publishes a new map and stops when switched off). Playwright `real server:` cases (`painter.spec.ts`) run the page against that same real HTTP server with a minted key: Paint now, Follow saves shows an added and a removed file without refresh, switching Follow off or leaving the route stops the watcher, note/pin survive repaint and reload, a concurrent save conflicts and recovers, a read-only key disables Paint now and Follow saves, no external requests. Product bugs found and fixed: Follow ran `paint check`, which never publishes; the page restarted (aborting Paint) on a view-mode change; the server now ends a Follow watcher whose viewer stopped polling (lease). Held-out owner-approved source pairs and a hard-unload browser case remain untested (the lease is unit-tested).

## 12. Compute pair, search, test and impact answers

- [x] 12.1 Index names, symbols, relative paths, routes, events and operation IDs with stable ranking. Evidence: literal exact/prefix/substring search with stable pagination is covered by `queries.test.ts` (P12 package suite passed).
- [x] 12.2 Add disjoint pair queries, bounded directional paths and shared dependencies with inspectable supporting hops. Evidence: indirect-only paths, unknown endpoints, shared store separation, hop IDs and per-answer reasons are covered by `queries.test.ts` (P12 package suite passed).
- [x] 12.3 Add reverse impact traversal and evidence-ranked tests. Prove cycles and truncation cannot create execution claims. Evidence: reverse direct impact, linked versus suggested test labels, cycle-safe bounded paths and query caps are covered by `queries.test.ts` (P12 package suite passed).

## 13. Add stream, broker and shared-resource evidence

- [x] 13.1 Trace useLive through the fetch-based SSE reader to the mounted server and separate subscription from delivery. Evidence: `channels.test.ts` uses a synthetic `useLive → start → connectEventStream → doFetch/fetch → readSse` source chain and mounted `/api` GET handler; subscription and delivery are distinct relations carrying client, helper, reader, route and mount evidence. A WebSocket replacement fails to match.
- [x] 13.2 Implement one literal broker adapter with identity, topic, publisher and consumer evidence. Support declared store access. Evidence: `channels.test.ts` verifies broker identity plus topic joins, publisher/consumer evidence on matched relations, and separate `read`/`write` accesses to one shared resource node.
- [x] 13.3 Exercise F04 with a mismatched broker, a shared database, multiple subscribers and two unrelated emitter instances. Evidence: `channels.test.ts` asserts no cross-broker same-topic join, publisher fan-out to two consumers, separate shared-store accesses, no self-edge for unrelated same-name local emitters, unknown delivery guarantees, and counted dynamic endpoint/topic/identity gaps.

## 14. Deliver pair comparison, search and impact in the GUI

- [x] 14.1 Extend the same painter.run union with pair, impact and search. Evidence: strict Zod/UI request variants, scoped service branches and query tests pass; MCP/CLI parity and regenerated OpenAPI tests pass.
- [x] 14.2 Deliver pair selection and swap, path drill-down, search, filters, impact and test suggestions in map and list views. Evidence: Playwright covers keyboard-operable A/B controls, swap plus Back, search and empty results, hop inspection and impact empty state; service tests cover pair, search and linked test evidence.
- [x] 14.3 Prove A3 through A5, present-state impact and A8 pair history, including request cancellation, keyboard and empty results. Evidence: Playwright covers touch and keyboard pair selection, search-to-pair, directional/shared/gaps sections, empty search and impact, swap/Back/reload, a stale search response, and project switch during a delayed pair request followed by denied access with the old map cleared; service and engine suites verify publication-stamped pair/search/impact, the F01 shop pair, the disposable Boof task-diff trace and the F04 stream fixture.

## 15. Build task comparisons from verified commits

- [x] 15.1 Pin task head, validate log-derived commit ancestry and implement a labeled unique merge-base fallback. Evidence: resolver tests cover checked ancestry, no-candidate merge-base provenance, unrelated candidates and ambiguous merge bases.
- [x] 15.2 Build bounded immutable tree readers and committed before and after publications. Verify live metadata without upgrading old runner records or reading patch text. Evidence: committed tree enumeration validates regular blob identities and declared per-file/aggregate byte caps before cat-file reads; immutable sides are published separately, while dated file-only observations are stored in `live-files.json` only for matching verified base/head. The Painter metadata path sets `includePatch: false` and `loadWorktreeRecord(..., { migrateLegacy: false })`; regression verifies 0.4.1 sidecar and index bytes remain unchanged.
- [x] 15.3 Diff semantic relationships, contract fields, evidence-only moves and indeterminate losses. Compute former consumers. Evidence: synthetic graph tests cover contract changes, line-only evidence movement, coverage-loss uncertainty and before/current consumer lists.
- [x] 15.4 Complete painter.run with changes, enforce task authorization on every action and exercise F09, F10 and existing task-diff regressions. Confirm one registry entry and 12 actions. Evidence: the registry/strict-union test confirms one `painter.run` and all 12 variants; access tests require `tasks:read` before task lookup and re-check current access before publication. F09 regressions cover deleted branch, logged and estimated bases, unrelated/ambiguous history, moving refs during metadata collection, committed rename/binary/deletion, live untracked files, legacy records and file-only matching; F10 access/publication tests cover project scope, revoked clients, scoped MCP/root checks, stale generations and last-valid publication behavior. Existing task-diff tests pass unchanged alongside new metadata-only and legacy byte-identity checks.

## 16. Connect Painter to task Changes and plan goals

- [x] 16.1 Added Map changes from task Changes, an authorized task selector, ancestry/merge-base and branch/base/head stamps, and before/after controls. Evidence: `painter.spec.ts` exercises task selection, verified source stamp, and side switching; route tests cover task review state.
- [x] 16.2 Returned only matching runner worktree metadata as a separate live-files record and rendered it only when its base/head matches the committed comparison; labeled combined uncommitted file lists, patch truncation, unavailable worktree markers and leftovers. Evidence: `task-comparison.test.ts` asserts persisted and returned live files; P15 service tests cover the verified metadata path; `painter.spec.ts` checks distinct live markers and truncated patch behavior.
- [x] 16.3 Added same-task Changes file return, preserved the selected file in private history, and re-fetched task/plan authorization before navigation to a file or plan goal. Evidence: `route.test.ts` covers task file history without URL paths; `painter.spec.ts` verifies the Changes return route; existing project-switch/denial browser regression passes.
- [x] 16.4 Coalesced matched task events and reconnect catch-ups into one recheck of the active task, dropped queued checks when it closes or changes, and kept task comparison requests separate from checkout paint. Evidence: `task-review.test.ts` verifies duplicate write/completion/reconnect coalescing and close/switch cancellation; task review calls only `painter.run changes` and task diff reads.

## 17. Verify every journey by keyboard, phone and list

- [~] 17.1 Extend the browser suite to all 14 journeys, narrow screens, zoom, touch, theme changes and reduced motion. Evidence: the fake UI suite passes 21/21 in Chromium and Firefox at 320/420/640/719/720/1024/1440 px, with 640 CSS px as the 200% zoom equivalent, emulated touch, reciprocal directions, long-chain/minimap, both Stories states, reduced motion, forced colors and both themes. Full owner-approved A1–A14 service acceptance is still pending; WebKit cannot launch in this Linux image because its GTK/GStreamer/media libraries are absent.
- [x] 17.2 Check visible labels, hit targets, stroke and button equivalence, unoccluded focus, Escape and one history change per action. Evidence: Chromium and Firefox verify matching graph/list Details names and reciprocal directions, 24 px edge interaction stroke, 44 px list targets, visible skip-link focus, Details focus and trigger restoration on Back/Escape, and exactly one history entry for one Details action.
- [~] 17.3 Run keyboard-only and screen-reader review on the map and list. Record manual results and open defects. Evidence: automated keyboard paths pass in Chromium and Firefox, including skip, list activation, comparison selection, focus visibility and return. A human screen-reader session is unavailable in this sandbox; manual assistive-technology results remain pending.

## 18. Prove privacy, failure recovery and lifecycle cleanup

P18 pass 3: 18.2 remains checked. A separate-process CLI/server refresh race now verifies serialization, manifest integrity and empty staging; the full P18 suite also re-runs restart, last-waiter, purge, disabled, edit isolation, watcher and both restore-mode coverage. See `.codex-out/p18-report.md`. The per-action × transport matrix now includes the task and side dimensions (see 18.1), so 18.1 stays checked.

- [x] 18.1 Run the full action, client, trust, project, task, side and revocation matrix on both API mounts, CLI, direct execution and MCP. Evidence: `packages/heart-server/src/painter/transport-matrix.test.ts` runs all 12 actions on `/api/v1`, `/api`, MCP and direct execution for each missing grant (projects:read, painter:read, refresh/edit/tasks:read as the action needs), a client pinned to another project, review trust on mutating actions, disabled capability and a revoked client, asserting 403/404 (401 revoked), `private, no-store`, no repo path or canary in bodies, plus a granted positive control; `bin/src/parity.test.ts` runs all 12 actions through the generated CLI for each missing grant and the wrong project. Mid-response revocation and mixed project IDs stay covered in `operation.test.ts`. Task/side: the task grant is tested per action, and a second matrix test runs every `at`-bearing action plus `changes` as a fully granted client against an unknown task or non-current publication on both REST mounts, MCP and direct execution (404/409, no-store, no path leak). The before/after side is part of the opaque publication id, so the side content itself is asserted in `task-comparison.test.ts`.
- [x] 18.2 Exercise hostile inputs, canary secrets, exhausted quotas, source races and corrupted snapshots. Evidence: `directory.test.ts` rejects path/symlink/hard-link attacks and unstable captures; `git-inventory.test.ts` checks bounded capture and secret omission; owner-store tests reject over-quota restored state; service tests reject tampered graph/shards without returning the canary and screen excerpts; the full P18 suite passed.
- [x] 18.3 Prove safe restart, last-waiter cleanup, purge, disabled operation and competing CLI and server refresh. Evidence: `publication.test.ts` uses separate Node processes as competing refresh writers at the common publication boundary against one disposable data root and verifies both snapshots, the current pointer's manifest digest and empty staging; the full P18 suite re-runs coordinator cancellation/shutdown, abandoned-stage recovery, project purge/rebind, disabled access, owner edit isolation/conflicts, watcher teardown, and cache-free/full/no-secrets restore cases (A8/A9/A12/A13). The contention test does not launch the CLI and server binaries themselves.

## 19. Measure accuracy and scale against release budgets

- [x] 19.1 Build the deterministic F11 generator and a repeatable benchmark that distinguishes cold, warm and no-op work. Evidence: `packages/painter/bench/run.ts --runs 20` runs the fixed 10,000-file/100-boundary/50,000-import seed through cold, cached, no-op, one-file-save and 100-file-burst cases; shuffled-order and omission-score regressions pass.
- [x] 19.2 Measure 20 trials per case for latency, memory, payload and cache reuse. Fix regressions without weakening validation. Evidence: `.codex-out/p19-report2.md` records all five 20-trial p50/p95 distributions, process RSS/heap/external, scan/graph/overview bytes and 100% parse-fact reuse; channel AST parsing now uses a tested lexical gate. Cold p95 is 2.62 s; warm (2.20 s), no-op (2.19 s), save (4.20 s), burst (4.03 s), 1.85 MB overview and 1.65 GB process RSS miss proposed budgets. Worker-only memory and rendered UI stalls remain explicitly assigned release checks.
- [~] 19.3 Record independent labels, precision, recall and known blind spots by adapter and channel. Repeat the clean-versus-incremental suite. Evidence: 50,000 deterministic import labels score precision 1.0/recall 1.0; the README accuracy matrix names zero-label channels and their known blind spots; hand-written channel fixtures retain positive and negative checks; cold, warm and no-op graphs have byte-identical canonical outputs. Only the implementation copy was available under the work-only restriction, so a second independent permitted repository and the 50-real-prediction review could not be collected here. The fake synthetic accuracy results are verified; held-out repository accuracy remains separate acceptance work.
- [~] 19.4 Measure ordinary and burst saves, including UI update. Check package equality on both revisions and document the owner-confirmed service pairs separately from automated fixtures. Evidence: 20 one-file and 100-file save-to-projection trials and package-manifest set comparisons are in `.codex-out/p19-report2.md`; automated fake fixtures remain separate from real service-pair review. The owner has not confirmed the held-out service pairs, so the reviewed-Boof and browser-rendered save-to-visible-update acceptance cannot be completed in this sandbox. Projection timings and payload exceed proposed budgets.
- [~] 19.5 Round 8 real-tree speed targets remain unmet. `.codex-out/fix8-bench.json` records ten samples per case: cold p95 7.49 s, no-op 5.03 s, one-file edit 5.99 s, and 100-file burst 6.61 s against 5 s / 1 s / 1 s / 2 s limits. No stat snapshot, incremental relink/digest, immutable graph sharing, or analysis worker was added. Seeded fixture and disposable-real-tree edit checks prove cached-facts output equals a clean rebuild; they do not prove an incremental graph implementation.

## 20. Verify distribution, compatibility and the pilot release

- [~] 20.1 Regenerate public contracts and docs; lint, typecheck, all 348 unit files and the 21-case browser fixture pass. An approved clean merged base is unavailable because this worktree contains prior-goal edits that must remain uncommitted and untouched; see `.codex-out/p20-report2.md`.
- [~] 20.2 Linux build/staging, staged-app inspection, and matching Node/Bun/Electron worker hashes pass. Fresh offline install lacks cached npm dependencies; macOS/Windows and interactive desktop startup were unavailable; see `.codex-out/p20-report2.md`.
- [~] 20.3 No approved pilot sample or release-owner approval was available, and P17–P19 acceptance gates remain open; only synthetic disable/access and rollback evidence is recorded, not pilot outcomes or completed drills; see `.codex-out/p20-report2.md`.
- [x] 20.4 Produce a release decision. Keep default enablement, publishing and rollout separate from this checklist. Evidence: `.codex-out/p20-report.md` records **no-go** because P17–P19 acceptance gates and the pilot, disable and downgrade drills remain open; no default, publish or rollout change was made.
- [~] 20.5 Standalone and Stories-capability fixture UI, local CSP/external-request isolation, prototype MIT attribution and Painter dependency notices were reviewed. Story Forge’s real branch is unavailable under the no-touch boundary; existing IBM Plex assets use OFL-1.1 and need owner disposition against the project license allowlist; see `.codex-out/p20-report2.md`.

## Fix round 9 speed record

- [x] Measure cold, no-op, one-file edit and 100-file burst on the real-tree copy through `PainterService.run(paint/check)` and record CPU profiles plus engine stage timings in `.codex-out/fix9-*`.
- [x] Add bounded process-local capture and full-result reuse; keep source identity checks and full-rebuild parity coverage.
- [ ] Meet the cold (5 s), one-file edit (1 s), and 100-file burst (2 s) p95 budgets. Fix 9 records misses at 6.781 s, 4.347 s and 5.023 s. No-op passes at 951 ms. See [verification](verification.md#fix-round-9-speed-work) for the stage and gate tables.

## Fix round 10 speed record

- [x] Time each `PainterService.run(paint/check)` stage and engine substage; attribute the edit gap to missing prior syntax facts in check mode. Evidence: [fix10 report](../.codex-out/fix10-report.md) and [raw ten-run benchmark](../.codex-out/fix10-bench.json).
- [x] Retain bounded in-process per-project syntax facts and parallelize validated directory reads in deterministic batches; extend fixture and real-copy rebuild parity for file/config mutations and invalid UTF-8. Full parity tests passed.
- [ ] Meet cold, one-file edit and burst p95 budgets. Fix 10 results are 5.323 s, 1.722 s and 2.381 s against 5 s, 1 s and 2 s. No-op passes at 671 ms.
- [ ] Keep request-path event-loop blocking below 200 ms. No worker-thread analysis was added; cold parsing and resolve/link remain synchronous and the 200 ms target is not claimed.

## Fix round 11 speed and overview record

- [x] Reuse cached bytes and hashes for unchanged nanosecond stat identities; retain second inventory and fail-closed checks for files read. Evidence: `directory.test.ts` cache/stat test and the disposable real-tree benchmark.
- [x] Improve overview edge-label placement, card typography, fitView padding and real-clone geometry/font assertions. Evidence: `real-app.spec.ts`; 7 real-app UI tests passed. Visual inspection still shows small rendered cards/count pills and pale, busy connections in `.codex-out/real-boof-overview.png`.
- [ ] Meet the speed budgets. Ten-run p95 from `.codex-out/fix11-bench.json`: cold 5.417 s / 5 s; no-op 0.412 s / 1 s (pass); edit 1.627 s / 1 s; burst 2.254 s / 2 s.
- [ ] Keep cold request event-loop delay below 200 ms. Measured max is 4.672 s.
- [ ] Implement incremental resolved-import/graph/digest patching and worker-thread cold parsing, then test byte-identical patched graphs against clean rebuilds over randomized edits, file-set changes, package/tsconfig changes and invalid source. Fix 11 did not implement these pieces; existing cached-facts parity tests do not establish patched-graph parity.

## Fix round 12 engine performance record

- [x] Cache successful and unresolved import target lookups under the accepted path-set, package-manifest and tsconfig signature; keep source/export lookup against current parsed facts.
- [x] Parse cold supported JavaScript/TypeScript files in a persistent bounded worker pool and merge results in inventory order. Fixture and disposable real-copy parity tests compare serialized graph output with clean rebuilds across edits, add/remove/rename, package/tsconfig changes and invalid UTF-8.
- [ ] Reuse per-file link output and patch graph nodes/edges/digests. Round 12 still rebuilds the graph and full JSON output after relinking.
- [ ] Meet the speed budgets. Ten-run service p95 is cold 5.408 s / 5 s, no-op 0.781 s / 1 s (pass), one-file edit 2.543 s / 1 s, and 100-file burst 2.710 s / 2 s. See [fix12 report](../.codex-out/fix12-report.md).
- [ ] Keep measured cold-paint event-loop delay below 200 ms. Round 12 measured 2,098 ms.

## Fix round 15 engine performance record

- [x] Profile an edit paint and record sampled self-time functions in `.codex-out/fix15-profile.txt`.
- [x] Cache reusable export/re-export lookup answers with dependency-hash validation; compute aliases once per importing file; batch eligible source identity stats in groups of at most 64 while retaining no-follow and hard-link guards.
- [ ] Cache complete per-file link outputs, reuse unchanged nodes/edges/digests/serialized fragments, and extend clean-rebuild parity for all cache invalidation mutations. These are not complete in round 15.
- [x] Run ten samples per service case on a disposable real-tree copy; rerun after an initial run ended above load 2. Evidence: [fix15 report](../.codex-out/fix15-report.md) and [raw benchmark](../.codex-out/fix15-bench.json). Cold p95 4.609 s, no-op 0.457 s and burst 1.965 s pass; edit p95 1.516 s misses the 1 s budget by 516 ms. The final one-minute load was 1.97; 5/15-minute averages remained elevated.

## Fix round 16 engine performance record

- [x] Cache per-file relation/evidence/unresolved link contributions using file content, resolver signature and imported-file dependency hashes. Reuse unchanged contributions by reference and invalidate changed importers; memoize channel and fetch/Hono analysis by candidate-file hashes.
- [x] Add seeded clean-rebuild byte-parity coverage for source edits, add/remove/rename, package and tsconfig changes, and invalid syntax. Cover a changed exported target used by an unchanged dependent and deletion of an imported file.
- [x] Keep cold, no-op and 100-file burst p95 within budget on the ten-run real-tree service benchmark: 4.192 s / 5 s, 0.366 s / 1 s, and 1.806 s / 2 s. Raw output: [fix16 benchmark](../.codex-out/fix16-bench.json).
- [ ] Meet the one-file edit p95 budget. Round 16 measured 1.156 s against 1 s, missing by 156 ms. Per-file node/edge/evidence digest and graph/JSON assembly reuse is still incomplete; project assembly, sorting, full digest and JSON serialization remain full rebuilds.
- [ ] Keep cold event-loop delay below 200 ms. Round 16 measured a maximum of 2.347 s.
- [x] Run gates sequentially: typecheck, Prettier, build, docs generation, full suite (354 files, 4,603 passed and 8 skipped), and real-tree Painter suite (14 files, 123 passed). No Painter UI test or restricted port was used.

## Fix round 17 engine performance record

- [x] Share one canonical graph serialization and digest between engine and service; check mode skips publication-byte allocation and service rehashing.
- [x] Measure tiny parse batches on the main thread; retain worker parsing for larger batches. Single-file parse time remained about 206 ms.
- [ ] Reuse unchanged graph nodes/relations and project sort results. Not implemented; project stage remained about 96 ms in the diagnostic run.
- [x] Meet service case budgets on the ten-run benchmark with one-minute load below 2: cold 4.670 s, no-op 0.368 s, edit 0.920 s and burst 1.742 s p95. See `.codex-out/fix17-report.md` and `.codex-out/fix17-bench.json`.
- [ ] Keep cold event-loop delay below 200 ms.
- [x] Run typecheck, Prettier, build, docs generation, full suite and the requested real-tree Painter suite. No Painter UI test or restricted port was used.

## Fix round 18 request-thread paint offload

- [x] Move normal directory capture, parse, link, project, graph JSON and digest work into a persistent worker; return graph JSON text and digest and keep per-root incremental facts in the worker.
- [x] Preserve guarded syntax-cache writes using worker-produced JSON text; keep the registered-Git callback source path and main-thread worker fallback.
- [x] Assert the synthetic and gated supplied-tree service paint event-loop max stays below 200 ms. Ten-run service measurement: max 48.9 ms / p99 13.0 ms.
- [ ] Meet all speed budgets on the ten-run service benchmark. No-op p95 273 ms passes; cold p95 7.413 s, edit p95 2.186 s and burst p95 2.722 s miss their 5 s, 1 s and 2 s limits. Load was 1.19 before and 0.88 after the run. See the [fix18 report](../.codex-out/fix18-report.md) and [raw benchmark](../.codex-out/fix18-bench.json).
- [x] Run the final requested gate sequence: typecheck, Prettier, build, docs generation, full suite (354 files, 4,604 passed and 9 skipped), and real-tree Painter suite (14 files, 123 passed). The gated service test also passed (20 tests). No Painter UI test or restricted port was used.

## Fix round 19 worker cache and latency regression

- [x] Keep the event-loop max below 200 ms: final service benchmark max 79.2 ms / p99 12.6 ms.
- [x] Keep syntax facts and incremental caches in the persistent paint worker. Do not send empty check-mode facts from the caller to override worker caches.
- [x] Warm the paint worker and two nested parse workers during service startup; unref the paint worker between requests. Check mode omits canonical graph JSON transfer.
- [x] Run ten service samples at one-minute load below 2. Final load was 1.42 before and 1.87 after. See [fix19 report](../.codex-out/fix19-report.md) and [raw benchmark](../.codex-out/fix19-bench.json).
- [ ] Meet all speed budgets. No-op p95 318 ms and burst p95 1,670 ms pass; cold p95 5,573 ms misses by 573 ms; one-file edit p95 1,056 ms misses by 56 ms. The first cold service sample was 5,573 ms; later cold samples were 3,369–3,987 ms.
- [x] Run gates sequentially: typecheck, Prettier, build, docs generation, full suite (354 files passed, 1 skipped; 4,604 passed, 9 skipped), and requested real-tree Painter suite (14 files, 123 passed). No Painter UI test or restricted port was used.

## Fix round 20 Painter engine speed record

- [x] Warm the persistent outer worker and nested parser workers with representative TypeScript/JSX and library shapes; keep the measured event-loop budget visible. Four nested workers were slower on this host, so the pool stays at three.
- [x] Reuse decoded source and signature-validated syntax-derived declaration nodes/evidence for unchanged files; retain the existing clean-rebuild byte-parity and fail-closed coverage.
- [ ] Meet the cold first-sample budget. Three ten-run service p95s were 5.831 s, 5.674 s and 5.727 s; first samples were included and all missed the 5 s budget. The first sample was not excused or removed.
- [ ] Meet edit p95 ≤1 s with ≤900 ms margin and event-loop max <200 ms across runs. Edit p95 was 1.011 s, 1.030 s and 0.972 s; event-loop max was 156.6 ms, 152.3 ms and 224.0 ms.
- [x] Run full typecheck, Prettier, build, docs generation, npm test and real-tree Painter suite. Evidence: [fix20 report](../.codex-out/fix20-report.md). No Painter UI test or restricted port was used.

## Fix round 21 Painter engine cold-start record

- [x] Add `BOOF_PAINTER_BENCH_RUNS` (default 20) to the real-tree benchmark without changing cases, budgets or percentile calculation. Two complete runs contain 20 samples per service case; raw data: [run 1](../.codex-out/fix21-run1.json), [run 2](../.codex-out/fix21-run2.json).
- [x] Set best-effort Sparkplug and lazy-feedback flags before creating the paint and nested parse workers. Warm a 320-file generated application corpus through three actual engine passes in the background, including imports, classes, hooks, Hono/fetch and channel adapter shapes. The warm corpus has separate virtual paths and does not populate a project-root facts cache.
- [x] Keep the parser pool bounded at `min(cpus, 4)` and use the existing shared next-job scheduling. Both measured service event-loop maxima stayed below 200 ms.
- [x] Measure Node compile cache with an empty and then populated cache. First service samples were 5.495 s and 5.217 s respectively; the populated cache did not meet the cold target and compile caching is not enabled by default.
- [x] Meet cold p95 ≤5.0 s, no-op ≤1.0 s and burst ≤2.0 s in both 20-sample service runs: cold 4.020/3.995 s, no-op 0.249/0.290 s, burst 1.599/1.651 s.
- [ ] Meet edit p95 ≤1.0 s in both runs. Run 1 was 0.990 s; run 2 was 1.077 s. The second run misses by 77 ms.
- [x] Keep service event-loop max <200 ms in both runs: 189.4/177.2 ms. First cold samples were 5.484/6.017 s and remain visible in the raw arrays; both runs started below load 2. Run 1 ended at 2.13 load and run 2 ended at 1.81.
- [x] Run final gates sequentially: typecheck, Prettier, build, docs generation, full suite (354 files passed, 1 skipped; 4,604 tests passed, 9 skipped), and supplied-tree Painter suite (14 files, 123 tests passed). Results and existing build warnings are in the [round 21 report](../.codex-out/fix21-report.md).

## Fix round 22 Painter service edit latency

- [x] Replace the stable directory source's second full walk with one inventory walk plus bounded final re-stat validation of admitted files and traversed directories. Keep no-follow descriptor identity checks, validate cached files, verify directory `mtime`/`ctime` and identity, and retain one retry on instability. Add/remove/symlink-replacement capture-race tests pass; the rationale and boundary are in [verification](verification.md#fix-round-22-reliable-one-file-service-edits).
- [x] Reuse syntax facts for an exact appended whitespace/comment-only suffix when the old source is available in the bounded decoded-source cache. Rebuild evidence slices under the changed file hash; a clean-rebuild byte-parity test passes.
- [x] Skip repeated recursive AST-fact and syntax-contribution shape validation only for worker-private engine-produced cache objects; verify hash and adapter signatures and keep full validation for externally supplied or persisted facts.
- [x] Run two unchanged 20-sample real-tree benchmarks, both starting below load 2. Service one-file edit p50/p95 was 627/658 ms and 607/661 ms. Cold p95 was 3,743/3,797 ms; no-op 154/154 ms; burst 1,249/1,262 ms; service event-loop max 175.2/184.9 ms. Raw samples are in the [fix22 report](../.codex-out/fix22-report.md) and linked benchmark files.
- [x] Run the final sequential gate sequence: `npm run typecheck`, `npx prettier --check .`, `npm run build`, `npm run docs:gen`, `npm test` (354 files passed, 1 skipped; 4,608 passed, 9 skipped), and supplied-tree `npx vitest run packages/painter` (14 files, 127 passed). Build retained existing CJS `import.meta` and large UI chunk warnings. No Painter UI test or restricted port was used.

## Fix round 24 Painter engine/service gaps

- [x] Move registered-Git parse/link/project/serialize/digest work to the persistent worker while retaining async service-thread capture and source validation. Old in-thread and worker graph bytes/digests match for ignored, untracked, deleted and modified-worktree cases.
- [x] Keep event-loop max below 200 ms during a 300-file registered-Git service paint. Fix 25 adds bounded yielded copies and transferable buffers; ten isolated repetitions pass.
- [x] Schedule an authorized, cancellable, deduplicated, non-publishing check prime after project status/open when enabled and no other coordinator paint is active.
- [x] Explain why Git object IDs and identity stamps are unnecessary downstream. Pre-send no-follow reads and full inventory identity revalidation bind the bundle to exact paths and bytes; the worker reads no checkout state. See [verification](verification.md#fix-round-25-registered-git-event-loop-and-prime-measurement).
- [x] Measure 20 fresh-process unprimed and primed first user paints plus prime duration. See the [fix25 report](../.codex-out/fix25-report.md).
- [x] Complete three full-suite repetitions and the unchanged 20-run service benchmark. The benchmark started at one-minute load 1.31; it rose to 2.73 by completion. Budgets passed. See the [fix25 report](../.codex-out/fix25-report.md).

## Fix round 25 Painter event-loop and prime completion

- [x] Profile and remove registered-Git request-thread bundle work. Copy at most 32 files or 4 MiB per yielded slice and transfer dedicated buffers. The test asserts each synchronous copy slice is below 40 ms and total event-loop max is below 200 ms.
- [x] Run the 300-file registered-Git event-loop case ten times in isolation and three times in full `npm test`; all passed without changing the 200 ms limit or fixture size.
- [x] Document the worker bundle identity boundary: Git object IDs are unnecessary because validated paths and exact bytes are hashed and no-follow read, descriptor-checked and inventory-revalidated before send. The worker does not read mutable checkout state.
- [x] Measure 20 fresh Node processes each for unprimed, primed and prime duration: A p50/p95 9.260/9.503 s; B 0.855/0.875 s; prime 9.346/9.579 s. The raw sample file and run conditions are in [verification](verification.md#fix-round-25-registered-git-event-loop-and-prime-measurement).
- [x] Test prime authorization, disabled/denied access, active-job skip, cancellation, deduplication, non-publication and separate project facts keys.
- [x] Run the unchanged 20-run service benchmark: cold p95 3.803 s, no-op 0.151 s, edit 0.652 s, burst 1.309 s; event-loop max 78.1 ms. It started at uptime 47d 12:15 with load 1.31 and ended at 47d 12:17 with load 2.73.
- [x] Run sequential gates: typecheck, Prettier, build, docs generation, three full suites (4,612 passed/9 skipped each), and supplied-tree Painter suite (127 passed). No Painter UI test or restricted port was used.

## Fix round 26 Painter fresh-process first paint

- [x] Enable Node V8 compile cache under the Painter data root before worker startup, pass the location to worker threads, and clear old contents above the 32 MiB bound. Fresh processes populated about 178.5 KB; persisted real-tree syntax facts were 26,384,106 bytes. See [round 26 report](../.codex-out/fix26-report.md).
- [x] Benchmark with a `tsup` scratch bundle and built Painter worker, using plain Node for all measured processes. Twenty empty-root first paints measured p50/p95 7.941/8.079 s. After letting published-map reads run while the worker warms, 20 separate-process opens measured view p50/p95 0.544/0.555 s; following check paints measured 4.642/4.768 s.
- [ ] Meet fresh empty-root first paint p95 ≤5 s. Current p95 is 8.079 s.
- [ ] Meet second-process check paint p95 ≤1.5 s with published snapshot and persisted facts. Current p95 is 4.803 s; facts are reused only after source capture has read and hashed the tree.
- [x] Meet published-map open p95 ≤750 ms. Current p95 is 555 ms. The view path reads the current publication directly and performs no checkout scan or worker-readiness wait.
- [ ] Stream captured files to parse workers while capture runs and persist a validated capture-stat snapshot with link contributions. Neither optimization was implemented this round; keep fail-closed validation and byte parity as required gates.
- [x] Rerun the unchanged 20-run service benchmark. Cold/no-op/edit/burst p95: 3.662/0.156/0.670/1.265 s; service event-loop max 80.3 ms. Start load was 1.31 and end load was 3.25.
- [x] Run sequential typecheck, Prettier, build, docs generation, full suite (4,613 passed, 9 skipped) and supplied-tree Painter suite (128 passed). See [round 26 report](../.codex-out/fix26-report.md).

## Fix round 27 persisted capture snapshot

- [x] Persist a bounded, authorized capture snapshot beside syntax facts. It contains root/device,
      engine/adapter/policy signatures, file stat keys and hashes, and the canonical graph text/digest.
- [x] Validate one fresh policy-filtered inventory before reusing a graph; any missing, corrupt,
      mismatched or changed snapshot falls through to the full capture path. Document ctime invalidation
      and the accepted ctime-forgery boundary in [verification](verification.md#fix-round-27-persisted-capture-snapshot).
- [x] Meet B' unchanged fresh-process check p95 ≤1,500 ms: two 20-sample sets measured 1.109 s and
      1.101 s. The separate-process one-file-edit sample took 5.726 s because changed inventories
      still fall back to reading all eligible bytes.
- [x] Rerun the unchanged 20-run in-process service benchmark from one-minute load 1.23. Cold/no-op/
      edit/burst p95: 3.689/0.166/0.664/1.252 s; event-loop max 59.3 ms.
- [ ] Complete randomized process-boundary parity/invalidation, other-root and tampered-snapshot
      service cases. Existing unit and engine parity coverage does not replace these.
- [x] Run sequential typecheck, Prettier, build, docs generation, full suite (4,615 passed, 9 skipped)
      and supplied-tree Painter suite (128 passed). The empty-root p95 remains 8.121 s. See
      [fix27 report](../.codex-out/fix27-report.md).

## Fix round 28 Painter persisted capture correctness

- [x] Bind a persisted capture to the owner-key hash and add a two-second racy-mtime guard that
      forces source capture. Cover wrong-owner, other-checkout, and racy-timestamp fallbacks.
- [ ] Prove randomized process-boundary edit/add/remove/rename/touch/chmod/config/symlink parity
      against clean graph bytes and digest for multiple seeds and the gated real-tree copy.
- [ ] Reject a forged snapshot stat key paired with an old file hash after a same-size, same-mtime,
      same-ctime content change. This still cannot be established from stat keys alone.
- [ ] Reuse persisted syntax/link contributions and adapter memos while reading only changed files;
      measure at least 20 fresh bundled processes. This optimization remains unimplemented. The
      bundled edit run measured 5.841/6.007 s p50/p95; unchanged B′ measured 1.074/1.111 s.
- [x] Rerun the in-process 20-sample service benchmark below load 2. Start/end one-minute loads were
      1.25/1.62; cold/no-op/edit/burst p95 was 3.699/0.157/0.657/1.288 s and event-loop max was
      65.0 ms. Both full test runs, typecheck, Prettier, build, docs generation and supplied-tree
      Painter tests passed. See [fix28 report](../.codex-out/fix28-report.md).
- [ ] Complete randomized process-boundary graph-byte parity and authenticated forged-stat rejection.

## Fix round 29 Painter persisted capture parity

- [x] Prove graph-byte and digest parity for five seeded 30-step generated-project mutation sequences,
      with a fresh service and cleared Painter caches at each boundary; assert fast-path and fallback
      stage coverage. The symlink mutation is asserted to reject as unsafe.
- [x] Run two gated 12-step mutation sequences on disposable copies selected by
      `BOOF_PAINTER_REAL_TREE`.
- [x] Keep hostile cases for another root, engine/adapter/policy version, corrupt/truncated/oversized
      JSON, wrong owner, graph text tampering, and forged matching stat key with stale file hash.
- [x] Rehash eligible files up to 4 KiB during snapshot validation to prevent stale graphs from the
      reproduced forged-stat case. Larger files retain the documented forged-stat residual hazard.
- [x] Complete typecheck, Prettier, build, docs generation, two full `npm test` runs, and the gated
      real-tree Painter suites; results are in [round 29 report](../.codex-out/fix29-report.md).

## Fix round 30 Painter snapshot authentication and changed-file capture

- [x] MAC persisted capture snapshots with HMAC-SHA256 using a random 0600 installation key under
      the Painter data root. A large-file regression tampers with both the file hash and a forged
      matching stat key; check rejects the snapshot and matches a clean graph.
- [x] Persist a compressed, authenticated companion containing source bytes and serialized syntax
      and link facts. On changed inventories, reuse unchanged-file bytes and facts, read changed or
      added paths, and compare the changed-only digest with clean rebuilds across five seeded
      30-step mutation suites. The changed-only path was counted and exercised.
- [ ] Meet the ≤2.5 s p50/p95 target for 10 new-process one-file edits on the supplied real tree.
      Measured 4.287/4.576 s. Raw observations: [fix30 edit benchmark](../.codex-out/fix30-edit-bench.json).
- [x] Keep the 20-run in-process service budgets unchanged. Cold/no-op/edit/burst p95 measured
      3.895/0.223/0.685/1.350 s; event-loop max/p99 was 51.4/15.4 ms. See
      [fix30 service benchmark](../.codex-out/fix30-service-bench.json).
- [x] Pass typecheck, Prettier, build, docs generation, two full `npm test` runs, and the gated
      Painter suites (28 files, 264 tests). See [round 30 report](../.codex-out/fix30-report.md).

## Phase 5 large-project usability

- [x] Index node and evidence ids once per graph (`moduleFilePath` was a linear scan per call, so
      sections, inventory and views were quadratic). Cache the validated publication per project
      (pointer, manifest digest and file stat guard it) and the inventory-augmented graph (capture
      snapshot stat, project realpath). On the 832-file, 15 MB demo publication, status went from
      about 5 s cold and 3 s warm to 0.54 s cold and 0.05 s warm; an overview view from about 3 s to
      0.2 s. A synthetic 3000-file graph regression test guards the linear path.
- [x] First load shows "Reading project map…" with elapsed seconds and placeholder cards; an
      unpainted project paints itself once for a caller who can paint ("Painting the map…").
- [x] Overview and interior canvases always fit every card (minimum zoom 0.4); card text and arrow
      labels grow while the canvas shrinks, wide chains fold into two bands, and disconnected cards
      sit beside the main chain.
