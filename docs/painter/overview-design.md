# Painter: an overview you can code from

Design proposal · 30 December 2026 · `dev/painter-authoring`

**Make the project overview a map of feature modules. Clicking a module replaces the canvas with that module's contents. Changes to the diagram become reviewed, scoped Boof tasks.**

The first screen should answer “What does this project do, and how do its parts depend on each other?” It should not require scrolling past forms, understanding package manifests, or expanding a giant frame. The owner should be able to open Checkout, open Order, propose a dependency, and see the resulting task on Checkout when they return.

This document specifies one design. It does not implement the UI, create the sample, run a demo, or change existing authoring work. The sample and acceptance steps below are implementation requirements.

## 1. What changes from the current work

Reviewed inputs: `PainterPage.tsx`, the uncommitted authoring diff, [README](README.md), [experience](experience.md), the [flowchart-authoring plan](/home/yamin/code/boof-ui/docs/superpowers/plans/2026-12-29-painter-flowchart-authoring.md), `painter-real/real-app.spec.ts` and its server fixture, and the supplied `shot-messy.png`.

The existing work supplies useful foundations: owner-private sections, revision-checked saves, scoped prompt creation, live task updates, task comparisons, evidence, and permission checks. Preserve these behaviors while replacing their presentation and extending their contracts.

The present failure is structural:

- `SectionFrame` and `computeFrames` wrap existing nodes instead of replacing them with navigable module cards. Frame spacing makes two package nodes consume most of a screen.
- The page defaults to the package projection. Sections have flat `members` arrays, with no hierarchy or purpose. Their displayed count is a node count, not a distinct file count.
- The main page is a vertical stack. Search, comparison, task changes, canvas, connections, sections, prompts, and nodes compete for space. The overview's one-column grid sends the inspector below the map.
- Layout starts with Dagre but redistributes small graphs into compact columns independently of dependency ranks. Frames then add substantial spacing.
- Prompt previews depend on the visible projection, while the server expands the full graph. The task association relies on at most 49 target labels, and a draft task is displayed as queued.

Replace frames with a section projection, keep dependency ranks, use a viewport-sized workspace, and resolve prompt scope on the server. Keep `painter.run` as the one registered Painter operation. This proposal supersedes the older frame/collapse interaction, the top-level Systems/Packages/Files switch, and the old prohibition on proposing links. It preserves evidence requirements, access controls, read-only analysis, and task review provenance.

## 2. Information architecture: one readable level at a time

### The hierarchy

Use **Module** in the UI for the existing persisted **section** concept. A module is an owner-defined feature boundary over files; a package is an analyzer fact. They are related, but they are not interchangeable.

| Level                | Canvas content                                                                                                                | Card content                                                                                                                 | Activation                                                                  |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Project overview     | Immediate top-level module cards and bundled arrows between them. No file, symbol, manifest, or package nodes alongside them. | Name; one-line purpose; distinct descendant file count, including tests; task summary; incoming/outgoing connection counts.  | Click/tap/Enter opens the module's own canvas.                              |
| Module               | Immediate child modules, folder groups, and directly owned files. External neighbors appear only as boundary proxies.         | Child module: same fields as overview. File: filename, role such as Source/Test, task status; full relative path in Details. | Child module/group opens its own canvas. File selects it and opens Details. |
| Nested module/folder | The same rule recursively: immediate children, their arrows, bounded boundary proxies.                                        | Same card types; no duplicated ancestor frame.                                                                               | Same behavior.                                                              |
| File                 | Keep its containing canvas visible and select the file.                                                                       | Details shows path, definitions, Uses, Used by, tests, and evidence.                                                         | A file never opens an empty canvas or a canvas full of symbols.             |

An overview card has this fixed hierarchy:

```text
Checkout                                  Open ›
Validate carts and place paid orders
8 files                              No tasks
In 0 · Out 4                         Details ⋯
```

The card body is one navigation action. `Details` and the task-status button are separate sibling controls that do not trigger navigation. `Details` selects the module without leaving its parent, so Rename, Add prompt, and Impact are available directly from the overview. Ctrl/Cmd-click, Shift-selection, and list checkboxes select multiple targets without opening them. Dragging a card only changes its position.

Show **No tasks** initially, **1 draft**, **1 queued**, **1 running**, **Needs input**, **Failed**, or **Done · Review** as text. For mixed states, show the highest-priority actionable state and total, for example `Failed · 3 tasks`; the button opens the full breakdown. Priority: needs input, failed/stopped, running, queued, draft, done. Deduplicate task IDs when rolling up descendants. An arrow task appears on both endpoint modules; a parent task appears as inherited status inside the parent. Task state never claims that code has been applied.

### Navigation

The persistent breadcrumb reads `Shop / Checkout / Order`. `Shop` always returns to the overview in one action. Back restores the previous canvas, camera, selected item, panel tab, and list position; Up moves to the parent. Browser Back/Forward and reload preserve explicit navigation. A plain project Painter link opens the overview.

Use opaque section/group IDs in routes. Extend the existing route context to distinguish a section scope from an analyzer node scope; do not make a `sec_` ID masquerade as an `n_` ID. Reconstruct the authorized ancestor chain server-side rather than trusting a supplied trail. If a scope disappeared, open its nearest surviving parent with an explanation.

Keep **Files** visible in the workspace header at every level. It opens the panel's descendant file index. From overview, Files → file opens Uses and Used by in two actions, including a file beyond the first page. This preserves the existing three-click access requirement without forcing every file onto a graph.

### Membership, packages, and folders

Extend owner sections with `parentId`, `purpose`, explicit file assignments/exclusions, folder bindings, and seed provenance. Keep stable `sec_` IDs across label changes. A file has exactly one direct owning section; parents derive membership by union of their descendants. Symbols and operations inherit their file's owner. Package and folder facts remain intact underneath this projection.

Seed a first map deterministically, in this order:

1. If present, read a bounded, versioned `painter.modules.json` declaration of module IDs, names, purposes, parents, and repository-relative folder bindings. Treat it as declared metadata, never code to execute. The shop ships this file.
2. Otherwise create top-level sections from disjoint workspace/package roots. A nested service becomes a child within its package, not a second overlapping top-level section.
3. For a single application package, pass through conventional structural wrappers such as `src` and use its immediate populated feature folders. A plain `src/{catalog,cart,checkout,...}` project therefore opens as features, not as one “app” card. Collapse one-child structural wrappers, but never collapse an explicitly named section.
4. Put remaining application source/test files in a `General` module. Root documentation and build/configuration files remain available under **Files → Project files** and Coverage; they do not create an extra feature card. Unsupported application files still belong to modules and count as files, with their analysis gaps exposed in Coverage.

For bindings, longest matching folder wins; explicit file reassignment overrides a binding, and exclusion prevents the former binding from reclaiming a moved file. Reject equal-specificity competing bindings in new declarations or saves. A module may span folders/packages through explicit assignments. Its purpose comes from owner/declaration text; the fallback is factual, such as `Code in src/cart`, never an inferred feature description.

Initialize once with a persisted seed version, not whenever `sections.length === 0`. An intentionally empty map must stay empty. While an active hierarchy exists, subsequent scans resolve new files through existing bindings; unmatched application files enter General. After the owner explicitly removes all modules, keep unmatched files in the file index until they restore or add modules. Do not silently restore deleted modules or rename owner labels when packages change. A changed declaration offers a reviewed metadata update.

Migrate existing flat sections without discarding them: expand package members into distinct file ownership, retain IDs/labels/colors, and preserve legacy membership for recovery. Where legacy assignments overlap, prefer the most specific original member root, then stable section ID; show the exact conflicts in a one-time **Review module assignments** panel. This ordering is a recovery rule, not evidence that a feature owns the file. Existing node notes and placements remain available; old frame geometry is not reused as module-card geometry.

### Explicit size limits and grouping

- **Overview: at most 12 module cards, zero file nodes, zero boundary proxies.** Aim for 6–9, but never omit a module to meet the cap.
- **Every interior canvas: at most 12 immediate content cards plus 4 boundary proxies: 16 rendered graph nodes maximum.** Draft objects count toward the same cap.
- A file selection adds no graph nodes. The panel can list all results using bounded queries and pagination/virtualization.
- Never “expand all” into the current canvas. Opening a group replaces the canvas.

When a level exceeds 12 children, group by existing section ancestry, then package namespace/folder prefix. If that still leaves more than 12 siblings, sort by normalized path/ID and partition them into at most 12 near-equal, contiguous groups; recurse within oversized groups. Name fallback groups by their visible range, such as `Modules A–D · 8 modules`, and label them as automatic groups in Details. These are navigational sections, not additional code features. Each underlying feature appears once at its immediate parent. Root automatic groups contain only modules. Do not use a graph-community algorithm that would reshuffle ownership on every new import.

Persist automatic group identities and assignments for a seed generation. New members enter their matching group; split only a group whose immediate fanout exceeds 12. Do not rebalance unaffected siblings during repaint. Offer **Regroup automatically** as an explicit organization action. Files and search reach any member even through a deep fallback hierarchy.

At an interior boundary, aggregate outside files by their nearest relevant module: sibling module for a neighbor within the same feature, top-level module for other features. Show all neighbors when there are four or fewer. Otherwise reserve three individual proxies, ranked by distinct touching relation count with stable-ID ties, and one `More modules · N` proxy. A selected/draft dependency endpoint takes priority over an unselected proxy. The More proxy has separate incoming/outgoing ports and opens a complete connection list; it never invents calls among its members. Boundary proxies are visually smaller, labeled `Outside this module`, and excluded from file/child counts. They navigate to the actual other scope. Third-party dependencies and unresolved targets are listed in the panel, not added as feature cards to the overview.

### Arrows and left-to-right layout

An arrow means **source depends on destination**. Imports are labeled `imports`, not runtime calls or business-process steps. The overview bundles all authorized source relations between each ordered pair of module owners. Hide within-module relations there; show them at the appropriate interior level. Deduplicate by canonical relation ID before calculating counts, and retain operation/site/channel counts separately. Reverse dependencies get their own lane. Tests and type-only references remain identifiable in Details.

Use a pure projection over the full authorized graph and owner hierarchy, not the current screen's nodes. This same projection supplies the canvas, lists, comparison, impact, and prompt scope. Section Compare/Impact expands membership as sets, rejects overlapping comparison groups, and retains real intermediate hops and existing query limits. Do not infer direct dependencies by skipping groups or unsupported code.

Use Dagre's **left-to-right layered layout** with fixed measured card dimensions, stable ID insertion order, and deterministic crossing minimization. Start with 232 × 120 CSS px module cards, 232 × 88 file cards, 96 px rank separation, 32 px sibling separation, and dedicated arrow-label lanes. Remove the compact-column redistribution and frame padding in the current `layout()`.

Lay out the acyclic condensation of dependency cycles. Members of a cycle remain separate cards in a local cluster with a labeled return lane; cycle compression must not hide an overview module. Disconnected components occupy separate compact rows, sorted by ID. A dependency's source is left of its destination except for explicitly routed cycle returns and owner-positioned cards. Label each visible bundle `1 import · Details` or `3 relations · Details`; use a wide stroke target and keyboard button. Resolve label collisions by routing/spacing, never by reducing text to tiny badges.

At 12 or fewer bundles show all. Above 12, default to Strongest, retaining the existing deterministic ranking and 12-bundle cap; show `12 of N connections` in the canvas footer and the complete list in the panel. Selecting a card highlights its real incoming/outgoing bundles and switches to Selected. All and Selected may exceed 12 arrows, but never add content nodes. Keep the chosen density in per-scope view state. Give an explicit way back to All/Strongest.

First fit may scale to 0.85–1.0; never automatically zoom below 0.85 to cram in a long chain. Pan and the minimap handle remaining extent. At that scale names remain at least 13.6 px and supporting text at least 11.9 px. Controls and edge-label buttons stay screen-sized. Restore a visited scope's camera. Repaint preserves all manual positions; **Arrange unpinned** changes only unpinned positions in the current scope. Key positions by project, owner, source kind, scope ID, and entity ID, not entity ID alone. Adding a badge or opening the panel must not trigger a complete relayout or an unsolicited fit.

## 3. Screen layout: a canvas and one right panel

```text
┌ existing application rail ┬ Shop / Checkout / Order      Search  Files  Tools ┐
│                          ├─────────────────────────────────────┬─────────────┤
│                          │                                     │ Details     │
│                          │     ONE CURRENT-LEVEL CANVAS        │ Add prompt  │
│                          │                                     │ Tasks       │
│                          │     cards and directional arrows    │ Browse      │
│                          │                                     │             │
│                          │                                     │ active tab  │
│                          │ Fit  − +        minimap              │ only        │
│                          ├─────────────────────────────────────┤             │
│                          │ Current checkout · Updated · Coverage│             │
│                          │ Draft changes (2)             Review │             │
└──────────────────────────┴─────────────────────────────────────┴─────────────┘
```

Use the remaining application viewport after the existing rail, runner banner, page switcher, and bottom console. The Painter workspace itself never creates a vertical document scroll. Set the shell's Painter content slot to a bounded flex/grid height with `min-height: 0`; do not keep the current 560 px canvas minimum inside a taller page. The canvas takes all remaining space. Keep the 48 px breadcrumb/header and compact source footer outside graph transforms. The 44 px draft tray appears only when drafts or unreviewed submitted batches exist. Account for all bars once so none overlaps another.

The right panel is **360 px wide**, independently scrollable, and resizable within 320–440 px on a wide desktop. It is closed on initial overview. Tools or Details opens it. On widths below 1200 px, open it as a right overlay drawer so a laptop canvas does not collapse. Below 720 px, use a full-width accessible sheet with sticky title and action footer; closing restores the same canvas and focus. At 320 px and 200% zoom, allow panel scrolling, never horizontal document overflow. Keep the module-card click target and all actions available by keyboard and touch.

The panel has four tabs with a shared context heading:

| Tab        | Contents                                                                                                                                                                                                                                              |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Details    | Current module purpose, membership, Uses/Used by, notes, Rename/Split/Merge/Move/Delete actions, and Impact. File/arrow details reuse existing evidence components. Evidence opens as a nested panel view with its own Back, not another page region. |
| Add prompt | Target chips, owner text, server-resolved scope, expected outcome/tests, and **Add to draft changes**. Opening it for a module automatically targets that module.                                                                                     |
| Tasks      | Tasks for the selected scope, including descendants; state, scope, task link, and Map changes. A project filter includes all authorized Painter tasks.                                                                                                |
| Browse     | Modules, Files, Connections, and Removed lists; search results; complete hidden-edge counts. Every canvas edit has a list action.                                                                                                                     |

**Tools** opens a short action view in this same panel: Add module, Connect, Compare, layout controls, and view filters. Selection-specific edit actions remain in Details. There is no authoring toolbar floating over cards and no row of section-management forms underneath the canvas.

Place secondary capabilities deliberately:

- **Search** stays in the header as one compact control, keyboard shortcut scoped to Painter. Results appear in Browse and include the containing module. Searching is a local deterministic query. Selecting a result opens its containing scope and highlights it; search never replaces the overview with a file graph.
- **Compare** lives under Tools and `Details → Compare with…`. The panel picks two modules, while the canvas highlights the pair. Direct, reverse, mediated, and shared-dependency results occupy the panel. Cross-scope comparisons use a temporary bounded comparison canvas with a clear Return action.
- **Impact** lives in Details for a module, file, or arrow. Results open in the panel with bounded paths, tests, and gaps. It does not append another section to the page.
- **Coverage** is a persistent source-footer button with a small warning/count when partial. It opens the panel with last successful snapshot, omissions, unresolved references, declarations, root project files, and recovery actions. Paint now and Follow saves are in that source view; first-build/error states also expose Paint now directly in the canvas.
- **Packages** and **Services only** move into Browse's advanced technical views. Package inspection remains available without changing the feature overview into a mixture of packages and modules. Any technical canvas obeys the same node budget.
- **Map changes** opens the existing verified task comparison in the workspace, with before/after controls in the panel and source identity in the footer. Return restores the author's checkout view and drafts.

Escape closes the topmost sheet/panel view, then cancels an active tool or selection. It never silently discards a prompt or batch. Use separate navigation and selection state so inspecting an arrow does not change module scope. Move focus to the new canvas heading on drill-down and back to the originating card on return. Announce loading, hidden connections, saved drafts, and task status changes without reading the whole graph again.

## 4. Coding by editing: propose, review, run, verify

### Two kinds of change, clearly named

**Organize map** controls save owner metadata: purpose, display label, grouping, membership assignment, color, position, pin, note. They say `Map only` and use existing revision-checked owner saves. They never claim to rename a source directory. Retain `Rename display label` and `Remove from map` as explicit organization actions.

**Change code** is the default for Add module, Rename code, Split, Merge, Move file, Connect, and Delete code. These actions create structured change intents and a visible draft overlay. They never immediately modify files or analyzer facts. Each action opens a small form in the right panel and joins the same batch used by Add prompt.

| Owner action  | Required decision and proposed effect                                                                                                  | Scope assembled for review                                                                                                                             |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Add module    | Name, purpose, parent, proposed folder, initial responsibility. Show a ghost card with `0 files · Draft`.                              | New allowed folder; explicitly selected interfaces/callers; acceptance criteria. Empty/new module IDs must be valid prompt targets.                    |
| Rename code   | New module/directory name; old/new paths and whether public names must change. Display-label editing stays a separate map-only action. | Owned files, direct importers, affected exports/config references and tests. No assumption that a label is a directory.                                |
| Split module  | Select files or child modules; name the extracted module and destination; state the desired public interface.                          | Both resulting membership sets, proposed moves, boundary dependencies and tests. No duplicated files.                                                  |
| Merge modules | Choose a surviving module ID, name/folder, and interface consolidation goal.                                                           | Union of both modules, callers, path collisions, imports and tests. Preserve task history under old IDs.                                               |
| Move file     | Choose file(s), destination module and concrete target paths.                                                                          | Source/destination paths, importers, exports and related tests. Drag position alone never means move file.                                             |
| Add arrow     | Choose source and destination, dependency kind, concrete source file/entry point, target interface, and purpose.                       | Endpoint files, relevant evidence and selected tests; a new relationship has no relation ID yet. Drawing handles or Tools → Connect use the same form. |
| Delete arrow  | Choose the exact relation(s) within a bundle and expected replacement behavior.                                                        | Source sites, target contracts, consumers and tests. Deleting a bundle must not imply deleting every underlying import without listing them.           |
| Delete code   | Mark selected files/module for removal; state replacement behavior for consumers.                                                      | Exact removal list, direct consumers, relevant tests and unresolved references. Tombstones stay on the draft overlay until reviewed.                   |
| Add prompt    | Describe a behavioral change against a module, file, arrow, or multi-selection.                                                        | Resolved target union, relationships, evidence references, proposed write paths and review tests. No diagram mutation is required.                     |

Drawing an arrow is a request to implement a dependency, not proof it exists. Render proposed additions as dotted lines with `Proposed`; proposed removals as struck/labeled edges. Reserve other dash patterns for analyzed evidence, with textual labels to prevent ambiguity. Keep the observed graph as the stable base; a draft overlay may add ghosts/tombstones but does not increment observed file counts or dependency totals. Clicking a proposed item opens its intent form.

For organization-only split/merge/membership changes, expose **Organize map** in Details and apply the same ownership invariants atomically. Do not require a coding task to tidy the view. Conversely, never make a code-affecting action look like an instantly completed map edit.

### Draft changes tray and submission

The tray reads `Draft changes (2) · Not sent` and **Review**. It follows the owner across module navigation. Keep drafts in owner-private server state, with local unsaved edits protected until acknowledged; on reload restore the saved batch. Clear protected in-memory state on logout, project change, or revocation. A failed save keeps the draft and exposes Retry.

Review opens the right panel at up to 440 px on desktop or the full-width sheet on mobile. Show, in order:

1. Ordered change list with before → proposed after, target chips, edit/remove, and Undo. Coalesce successive renames/moves of the same item. Add then delete cancels only when no remaining intent refers to that item. Reject unresolved rename collisions, deletion dependencies, hierarchy cycles, or contradictory operations before submission.
2. One editable task title and owner prompt, with the deterministic intent summary underneath. Add expected behavior and tests; no generated marketing text or model-written plan.
3. **Will change**: complete existing write paths and proposed new paths. **Context only**: callers, interfaces, relations and evidence. **Verify**: tests and commands supplied by the project/owner. Dependencies included as context do not automatically become writable scope.
4. Snapshot/source identity, owner revision, declaration revision, and current checkout change warning. If any change affects targets, recompute scope and show the difference for review before accepting the submit.
5. **Create draft task**. One coherent batch creates exactly one normal Boof task with status `draft`. The existing task review/queue control then sends it to the runner under normal trust and permission rules. Show `Draft · Not queued`, never `Queued` before that transition. Do not turn on the runner automatically.

Use one task per batch so dependent edits share one worktree and one review. The owner can start another batch for unrelated work. Do not silently split one reviewed batch into independently scheduled tasks. A batch that exceeds bounded scope/prompt limits remains intact and asks the owner to narrow it; never slice target lists to 100 or silently truncate evidence/paths.

Resolve the exact scope server-side from authorized canonical files and section membership, not from rendered nodes. Freeze it on task creation: section names/IDs, file paths and proposed destinations, relation IDs where present, evidence locations/snapshot, intent order, and requested verification. Scope is an instruction to the runner, not a filesystem sandbox; the result review must flag changed files outside the reviewed write set.

Extend `painter.run` with revision-checked draft save/preview/submit requests. Submission includes a stable batch ID, revision and idempotency key. Persist a submission record and make task creation recoverable by batch identity; retry/double-click must return the original task ID. The existing tasks REST operation has idempotency support, but the current internal `createWithWarnings` callback does not itself supply this guarantee. Extend the shared creation/storage path rather than assuming a request header makes that callback crash-safe. Retrying a failed queue operation queues that same draft, not another task. A submitted batch is immutable; further edits start a new batch or follow the existing task revision flow.

Persist a durable association `{batchId, taskId, targetSectionIds, targetFileIds/paths, relationIds, proposedEndpoints, reviewedScope}`. Task labels remain a discovery aid, not the association database. This avoids the current 49-label cutoff and supports empty modules and proposed arrows. Load badge summaries server-side for authorized tasks; do not fetch/expand all task bodies on map open. Legacy tasks retain label-based associations, visibly incomplete where necessary.

### Results return to the same map

Use task events with a coalesced poll fallback. Roll up statuses onto the affected file, child module, overview module, and relevant arrow without moving cards. Needs input links to the existing task question; failures retain the draft intent and task history.

When a task finishes, show **Done · Review** and **Map changes**. Open verified before/head graphs with the existing ancestry/base provenance. Review the observed delta alongside the requested intents: for example `Requested Checkout → Catalog; import found at place-order.ts:line`. Static matching can establish a path/import change, not whether a business requirement is satisfied. Unsupported or ambiguous outcomes say **Needs verification**. Keep file diff and test results available.

A finished branch does not update the current checkout graph. Keep `Task branch · Not applied to checkout` visible. Only after an independently verified checkout change and repaint should the observed overview gain the new dependency. Reconcile proposed objects to new canonical IDs using verified path/rename evidence; retain uncertain objects for owner review. Never silently attach an old note/task to an unrelated file. Applied structural intents update the proposed module bindings through a revision-checked reconciliation, preserving the original task-scope record.

All analysis, grouping, layout, intent templating, and comparison remain deterministic. **Painter makes zero model calls.** Only an explicitly queued normal Boof task can cause the separate runner to execute agents. Opening Painter, drawing, saving drafts, previewing scope, or creating a draft task must not contact a model or the console assistant.

## 5. Ship a real sample: Painter Shop

Put the source at **`examples/painter-shop/`**, copied into a disposable registered project for demo/e2e. Keep the existing `packages/painter/fixtures/shop-v2.json` as an engine fixture; it is not a substitute for source analysis. Add a reusable copier/initializer at **`scripts/painter-shop-demo.ts`** and import its copy logic from the real-app fixture. The script creates a fresh destination and local Git base, uses the existing project-registration service, enables Painter only in its scratch data root, and leaves the runner off. It must refuse an existing destination rather than overwrite a project.

Document one local demo command, run from the repository root, in the sample README: `node --import tsx scripts/painter-shop-demo.ts`. It should print the scratch project location and local sign-in URL. Ship the sample source and script with the repository; the root package is currently private, so this design does not assume an existing npm sample-distribution mechanism. The UI for an empty/demo installation can link to these instructions; loading a normal user's project must never inject sample files into it.

There are **36 tracked sample files: 32 TypeScript application/test files and 4 root project files**. Module file badges count the 32 owned TypeScript files. The file index and Coverage additionally account for all four project files. Ignore `.git`, generated output, and installed dependencies in inventory totals.

| Module        | Purpose on card                           | Files relative to `src/<module>/`                                                                                                                                                                                 | Count |
| ------------- | ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----: |
| Catalog       | Browse products and calculate prices      | `catalog.ts`, `products.ts`, `pricing.ts`, `catalog.test.ts`, `pricing.test.ts`                                                                                                                                   |     5 |
| Cart          | Collect items and calculate cart totals   | `cart.ts`, `totals.ts`, `types.ts`, `cart.test.ts`, `totals.test.ts`                                                                                                                                              |     5 |
| Checkout      | Validate carts and place paid orders      | `order/place-order.ts`, `order/receipt.ts`, `order/types.ts`, `validation/validate-checkout.ts`, `validation/validate-stock.ts`, `tests/place-order.test.ts`, `tests/validation.test.ts`, `tests/receipt.test.ts` |     8 |
| Payments      | Authorize payments through a fake gateway | `payments.ts`, `gateway.ts`, `types.ts`, `payments.test.ts`, `gateway.test.ts`                                                                                                                                    |     5 |
| Auth          | Resolve customer identity and sessions    | `auth.ts`, `session.ts`, `types.ts`, `auth.test.ts`, `session.test.ts`                                                                                                                                            |     5 |
| Notifications | Build and record order notifications      | `notifications.ts`, `templates.ts`, `notifications.test.ts`, `templates.test.ts`                                                                                                                                  |     4 |

Root files: `package.json`, `tsconfig.json`, `README.md`, `painter.modules.json`. This is a small executable domain library with in-memory stores and a fake payment gateway; it requires no web server, secrets, real payments, email, model, or network calls. Tests assert totals, invalid checkout rejection, gateway failure, sessions, and notification content. Thirteen files are tests; nineteen are source files. Use the repository's existing test tooling and literal relative imports that the analyzer already supports.

`painter.modules.json` declares the six root sections with stable IDs `sec_shop_catalog`, `sec_shop_cart`, `sec_shop_checkout`, `sec_shop_payments`, `sec_shop_auth`, `sec_shop_notifications`, plus Checkout children `sec_shop_checkout_order`, `sec_shop_checkout_validation`, and `sec_shop_checkout_tests`. It declares purposes and folder bindings, **not expected arrows**. Three checkout children own 3, 2, and 3 files respectively; the parent owns no files directly and reports their union of 8. Other modules show their five/four immediate file cards, with Test role labels.

The source must produce exactly these **seven directed cross-module bundles**, each from one literal value-import site. Cross-module test imports and incidental type imports must not add extra module pairs. No reverse pairs exist in the baseline.

| Source file                      | Imported file                    | Overview arrow           |
| -------------------------------- | -------------------------------- | ------------------------ |
| `checkout/order/place-order.ts`  | `cart/cart.ts`                   | Checkout → Cart          |
| `checkout/order/place-order.ts`  | `payments/payments.ts`           | Checkout → Payments      |
| `checkout/order/place-order.ts`  | `auth/auth.ts`                   | Checkout → Auth          |
| `checkout/order/place-order.ts`  | `notifications/notifications.ts` | Checkout → Notifications |
| `cart/cart.ts`                   | `catalog/catalog.ts`             | Cart → Catalog           |
| `payments/payments.ts`           | `auth/auth.ts`                   | Payments → Auth          |
| `notifications/notifications.ts` | `auth/auth.ts`                   | Notifications → Auth     |

The overview's in/out counts are consequently: Checkout 0/4, Cart 1/1, Catalog 1/0, Payments 1/1, Notifications 1/1, Auth 3/0. Overview counts describe bundles, not transitive reachability. Assertions on the graph distinguish imports from any additional declaration/symbol facts emitted by the analyzer.

Inside Checkout, Order imports Validation, Tests imports Order, and Tests imports Validation: exactly three local child-pair bundles. The four outside modules are Cart, Payments, Auth, and Notifications, all reached from Order. Inside Order, the three files remain local; its six outside neighbor modules (Validation, Tests, and the four other features) use the four-proxy overflow rule.

The demo story is concrete:

1. Open the six-card Shop overview and click Checkout.
2. Open Order, select `place-order.ts`, and choose Connect → Catalog → `catalog.ts`.
3. Request “Recheck current product prices immediately before payment. Reject a cart whose quoted price is stale; leave the payment gateway untouched.” Add `checkout/tests/place-order.test.ts` as a writable test target. Catalog is context only.
4. Review the proposed arrow and prompt in Draft changes; create one draft task and see the draft badge roll up onto Checkout and Catalog.
5. In e2e, use controlled task-store transitions and a fixed fixture patch to simulate completion. In a user demo, the normal runner requires explicit queueing. Review the new dependency in the task comparison, then demonstrate the checkout update separately.

The fixed result changes exactly `src/checkout/order/place-order.ts` and `src/checkout/tests/place-order.test.ts`. It adds a literal value import of `catalog/catalog.ts` and tests stale-price rejection. This produces the **eighth** overview bundle, Checkout → Catalog, without changing file/module counts. The fake result is labeled a simulated result, not a real agent run.

## 6. Ordered implementation work

Each item is a reviewable task. Paths below are repo-relative; “new” means a proposed file, not a file created by this design exercise. Build against the current uncommitted work without resetting it. Do not propagate unrelated existing diff changes into these tasks.

| Order | Task and files                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Done when                                                                                                                                                                                                                                           |
| ----: | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|     1 | **Define hierarchy and migrate owner state.** `packages/heart-server/src/painter/owner-store.ts`, `owner-store.test.ts`; new `packages/heart-server/src/painter/sections.ts`, `sections.test.ts`.                                                                                                                                                                                                                                                                           | Versioned sections, bindings, purpose, parentage, one-time seeding and atomic multi-section saves work. Migration preserves IDs, edits and conflict recovery; deletion does not trigger reseeding.                                                  |
|     2 | **Build the bounded module projection.** New `packages/painter/src/queries/modules.ts`, `modules.test.ts`; `packages/painter/src/queries/index.ts`, `packages/painter/src/index.ts`; host `packages/heart-server/src/painter/service.ts`, `service.test.ts`.                                                                                                                                                                                                                | Pure graph + resolved ownership input yields exact child/boundary sets, deduplicated bundles and counts. Tests cover overlap, cycles, 13+ children, unsupported files and 240-file overflow. No host-private state enters immutable analyzer facts. |
|     3 | **Expose module queries and declarations.** `packages/heart-server/src/api/ops/painter.ts`, `packages/heart-server/src/painter/service.ts`, `operation.test.ts`, `access.test.ts`; `packages/facedisk/ui/src/api-types.ts`. New `packages/heart-server/src/painter/module-declaration.ts`, `module-declaration.test.ts`.                                                                                                                                                    | `view`, section detail, connection, pair, impact, files and search resolve section scope with authorization and bounds. Invalid declarations retain the previous usable map and report Coverage errors.                                             |
|     4 | **Add the source sample and demo copier.** The exact 36 files under `examples/painter-shop/` listed above; new `scripts/painter-shop-demo.ts`; `packages/facedisk/ui/test-fixtures/painter-real/real-server.ts`.                                                                                                                                                                                                                                                            | Fresh scratch copy yields six modules, 32 owned files and seven pairs through the real analyzer. Sample's 13 test files pass using fakes. Existing synth/boofcopy/overflow fixtures remain.                                                         |
|     5 | **Bound the workspace and extract the panel.** `packages/facedisk/ui/src/shell/AppShell.tsx`, `packages/facedisk/ui/src/painter/PainterPage.tsx`; new `PainterWorkspace.tsx`, `PainterPanel.tsx` in that painter directory.                                                                                                                                                                                                                                                 | Only canvas and one panel occupy the content slot; no below-map panel stack or body scroll. Existing details, tasks, lists and evidence move into panel views without losing permissions.                                                           |
|     6 | **Implement card navigation and layout.** New `ModuleCard.tsx`, `module-layout.ts`, `module-layout.test.ts`, `usePainterNavigation.ts` in the UI painter directory; `PainterPage.tsx`, `hierarchy.test.ts`; `packages/facedisk/ui/src/lib/route.ts`, `route.test.ts`.                                                                                                                                                                                                       | Card body opens a new scope in one action. Details remains a separate action. Breadcrumb/history/Files work; frames and compact rank redistribution are removed from module views. All canvases respect node limits.                                |
|     7 | **Reconnect discovery and review tools.** `PainterPanel.tsx`, `PainterPage.tsx`, `packages/facedisk/ui/src/painter/task-review.ts`, `task-review.test.ts`; new `PainterBrowse.tsx` in the same directory.                                                                                                                                                                                                                                                                   | Search, Compare, Impact, Coverage, connection Details and Map changes are panel journeys. Keyboard/list parity and source-provenance behavior remain intact.                                                                                        |
|     8 | **Persist draft intents and produce exact previews.** New `packages/heart-server/src/painter/draft-store.ts`, `draft-store.test.ts`, `intent-scope.ts`, `intent-scope.test.ts`; `service.ts`, `api/ops/painter.ts`, UI `api-types.ts`.                                                                                                                                                                                                                                      | Add/rename/split/merge/move/connect/delete/prompt intents persist, validate atomically, distinguish writes/context, and detect stale source/revisions. Empty proposed modules and missing-yet-proposed edges work.                                  |
|     9 | **Implement edit forms and the tray.** New `PainterEditForm.tsx`, `DraftChangesTray.tsx`, `DraftChangesReview.tsx` in UI painter; `PainterPage.tsx`, `PainterPanel.tsx`.                                                                                                                                                                                                                                                                                                    | Every action has keyboard/list parity and a reversible draft overlay. Undo/coalescing/conflict handling work. Map-only controls cannot accidentally create code tasks.                                                                              |
|    10 | **Submit one idempotent task and record associations.** `packages/heart-server/src/api/ops/painter.ts`, `packages/heart-server/src/painter/service.ts`, `service.test.ts`, `operation.test.ts`; new `task-links.ts`, `task-links.test.ts` in server painter; `packages/heart-server/src/api/services/service.ts`, `packages/heart-server/src/api/idempotency.ts`, `idempotency.test.ts`, and `packages/heart/src/store.ts` for recoverable task creation by batch identity. | Double submit, network retry and interrupted creation recover one draft task with a full scope record. Task associations exceed 49 targets safely. Existing queue/trust rules apply.                                                                |
|    11 | **Close the status/review loop.** UI `PainterPage.tsx`, `ModuleCard.tsx`, `task-review.ts`, `task-review.test.ts`; server `task-comparison.ts`, `task-comparison.test.ts`, `task-links.ts`.                                                                                                                                                                                                                                                                                 | Draft differs from queued; status rolls up without relayout. Verified task deltas reconcile intents; branch completion leaves checkout facts unchanged. Out-of-scope result files are identified.                                                   |
|    12 | **Replace frame acceptance with the owner journey.** `packages/facedisk/ui/test-fixtures/painter-real/real-app.spec.ts`, `real-server.ts`; `packages/facedisk/ui/test-fixtures/painter/painter.spec.ts`.                                                                                                                                                                                                                                                                    | The exact assertions below pass against the built app and real local server. No endpoint mocking for the main journey; only task execution/results are simulated.                                                                                   |
|    13 | **Update contracts/docs and run release checks.** `docs/painter/README.md`, `experience.md`; operation-generated `packages/heart-server/openapi/openapi.json`, `docs/harness.md`, `packages/heart-server/src/server/generated/harness.ts`; focused CHANGELOG entry.                                                                                                                                                                                                         | Documentation describes cards, drafts and separate queueing; generated references match requests. Preserve unrelated existing changelog content. Run relevant unit tests, `npm run typecheck`, `npm run lint`, and `npm run test:painter:ui`.       |

Refresh generated API references whenever their source contracts change; do not hand-edit generated files. Use the repository's OpenAPI generation command and `npm run docs:gen`. Tests that start a CLI/server use scratch HOME/data roots, remove `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`, and `ANTHROPIC_API_KEY`, and use fakes only. No command in this plan should start an agent against the owner's gateway.

## 7. Exact e2e acceptance

Use a fresh shop copy and owner for each stateful scenario. Test the production UI through `startRealBoof`; retain the existing production-test-flag guard and disabled-Painter cases. Add stable test hooks for module/file/boundary cards and observed/proposed bundles. Assert semantic roles/names wherever possible. Do not use screenshot appearance or `count > 0` as the functional proof.

### A. Overview, layout and navigation

1. At **1440 × 900**, enter the shop's Painter URL with no deep-link context. Wait for successful analysis. Within the canvas assert `painter-module-card` count **6**, labels exactly **Catalog, Cart, Checkout, Payments, Auth, Notifications**, `painter-file-card` count **0**, `painter-boundary-card` count **0**, and legacy `painter-section-frame` count **0**.
2. Assert file counts by ID: Catalog **5**, Cart **5**, Checkout **8**, Payments **5**, Auth **5**, Notifications **4**. Each has the purpose from the table and `No tasks`. Sum is **32**. In Browse → Files assert **32 application/test files** and **4 project files**, with **36 total** and no duplicates.
3. Assert the observed module-bundle endpoint set equals the **seven pairs** in section 5, with no reverse/extra pair. Assert the listed in/out counts. An arrow's Details says `import` and supplies the expected source path; it does not say HTTP or verified runtime call. Initially all seven are drawn.
4. Assert panel closed, `document.scrollingElement.scrollHeight <= clientHeight + 1`, and no horizontal document overflow. All six cards lie inside the canvas at initial fit; card rectangles do not overlap; labels overlap neither cards nor each other. Rendered name font is at least **13 px** and purpose/count font at least **11 px**. No `scrollIntoView`, `window.scrollBy`, or tall 1300 px viewport is needed to find controls.
5. Click the Checkout card body once. Assert breadcrumb **Shop / Checkout**, root peer cards absent, exactly **3 local module cards** named **Order, Validation, Tests**, file counts **3, 2, 3**, zero local file cards, **4 boundary cards** named Cart, Payments, Auth, Notifications, and **7 total graph nodes**. Assert local bundle set `{Order→Validation, Tests→Order, Tests→Validation}` plus four outgoing boundary bundles from Order.
6. Click Order once. Assert breadcrumb **Shop / Checkout / Order**, exactly **3 local file cards** (`place-order.ts`, `receipt.ts`, `types.ts`), zero local module cards, and **4 boundary proxies**, including one More modules proxy representing the remaining **3** of six outside neighbors. Select `place-order.ts`; Details immediately displays Uses and Used by, its full path and evidence. No additional canvas or blank state appears.
7. Browser Back restores Checkout; Shop breadcrumb restores the six-card overview. Reopen Order, reload, and assert the same breadcrumb and counts. From overview use Files → a deeply nested file; its Uses/Used by appear within **two activations** without search. File list paging must not break this path.

### B. Edit → prompt → task badge → verified result

1. From Order select `place-order.ts`. Choose Connect with source `src/checkout/order/place-order.ts`, destination Catalog's `src/catalog/catalog.ts`, kind import. Enter the stale-price prompt from section 5 and select `src/checkout/tests/place-order.test.ts` for writing. The destination picker lists modules/files even when no corresponding boundary proxy is visible.
2. Save the intent to Draft changes. Assert tray count **1**, a dotted `Proposed` dependency, **zero new tasks**, and observed overview bundle count still **7**. Return to Shop: six module cards remain, Checkout file count remains **8**, and **one proposed Checkout→Catalog bundle** appears separately from observed bundles. Reload and verify the saved intent is unchanged.
3. Review the draft. Assert exact **write set of 2 existing files**: `place-order.ts` and `place-order.test.ts` at their full paths above; no new file paths; Catalog's `catalog.ts` is context only. Scope includes the two section IDs, proposed dependency direction, owner text, snapshot stamp, and relevant evidence. A proposed relation has no fabricated canonical relation ID. Removing then Undo restores the one intent and its text.
4. Click **Create draft task** and deliberately replay the same submit request/idempotency key. Assert exactly **one task**, returned task ID identical on retry, task status **draft**, runner still off, and recorded association includes Checkout, Order, Catalog, and the exact reviewed scope. Read the stored task prompt and assert the owner instruction, ordered intent summary, Will change/Context only/Verify sections and source stamp. Checkout and Catalog each show **1 draft**, not queued.
5. Queue that task through the existing authorized task control with runner still off. Assert persisted state **pending** and badges **1 queued**. Use legal fixture `TaskStore` transitions to running, then done; assert **1 running**, then **Done · Review**, via events or bounded poll without reload. Assert no duplicate task after any retry.
6. Before done, create a deterministic task branch in the scratch repository with the two-file fixture patch, base/head and ancestry metadata through existing task-review fixture facilities. Assert task Map changes is available and reports **2 changed files**, one added cross-module pair **Checkout→Catalog**, before pair count **7**, after pair count **8**. Ordinary checkout still has **7**. A separate missing-base scenario shows the established unavailable reason and file-diff fallback.
7. Apply the fixed result only through the test helper to the scratch checkout, then Paint now. Assert **6 modules**, **32 owned files**, Checkout **8 files**, **8 observed overview bundles**, Checkout Out **5**, Catalog In **2**, and **0 unresolved proposed bundles** for that applied intent. Purpose, notes, breadcrumb, task link and other module counts survive. The task branch never becomes the checkout merely because a done event arrived.

### C. Editing semantics and recovery

Run these as isolated small scenarios, not as a single cumulative drag test:

- Map-only rename Cart → Basket persists across reload and repaint with **6 cards**, same section ID, same file membership, **0 tasks**, and unchanged source bytes. Rename code produces one intent and leaves source bytes untouched before execution.
- Add module Returns yields **6 observed cards + 1 ghost**, `0 files · Draft`, and a preview with a validated new folder. It can create a scoped draft task despite having no analyzer node. Cancel restores exactly **6 cards**.
- Split Payments by extracting `gateway.ts` and `gateway.test.ts`: proposed counts **3 + 2**, observed Payments stays **5**. Merge preview unions the sets back to **5** without duplicates. Neither operation writes source or queues work.
- Move `gateway.ts` previews exact old/new paths and affected importers; Delete previews its exact removal set and consumers. Delete an arrow requires choosing its relation(s). Cancel each scenario leaves the **seven-pair** observed baseline intact. File dragging changes coordinates only, with **0 code intents**.
- A stale source/owner revision rejects submission with a visible scope difference and preserves the user's text. Two tabs cannot overwrite memberships or batches silently. An interrupted submit recovers one task, and a failed draft save remains retryable.
- Deleting all owner modules through map-only controls does not reseed them on refresh. Restore modules is explicit; Files and Coverage still expose authorized inventory.

### D. Scale, access and non-regression

- With the existing **240-file overflow** source, every overview has **at most 12 module cards and zero files**; every interior canvas has **at most 12 content + 4 boundary cards**. Browse reaches all **240 source files exactly once**. Test a new import and repaint preserve unaffected automatic group IDs and saved positions. No giant overflow node expands 240 files in place.
- Retain Boof-copy `tasks.diff` evidence checks, current checkout/task provenance tests, dense-graph Strongest/All behavior, and optional real-Boof coverage. Update old expectations of up to 40 overview nodes to the new caps; do not delete the trace and readability checks.
- At **1024 × 768**, a right drawer overlays rather than reducing the canvas below usability; document height remains bounded. At **320, 420, 719, 720, and 1440 px**, and **200% zoom**, no horizontal document overflow; sheet controls stay reachable; closing restores focus. Check both themes and reduced motion. In a keyboard-only scenario, open Checkout/Order, add a prompt, review, and return without pointer dragging.
- Without `tasks:write`, task submission is disabled with a reason and the server returns **403**. Without trusted `painter:edit`, persistent map/draft edits are disabled and rejected; read navigation works. A client with task-write but no map-edit can still submit a direct scoped prompt using its task rights, but cannot persist structural intents. A review-trust client may create a task draft but cannot queue it. Without `tasks:read`, show status as unavailable rather than leaking task titles/counts. Revocation clears protected UI state and refuses stale mutations.
- Instrument the scratch harness to fail on model-provider/concierge calls and any attempted agent process start. Assert **0 model calls, 0 agent starts** across scan, navigation, edits, preview, draft submission and simulated results. Preserve the built-bundle assertion excluding `__BOOF_UI_TEST_CAPABILITIES__`. Network allowances cover only the local test server; the fake payment/email code must never contact an external service.
- Save screenshots of overview, Checkout, Order with prompt, draft review, and result comparison at **1440 × 900**. Screenshots support the exact assertions; they do not replace them.

## 8. Risks and decisions that contain them

| Risk                                                                         | Required response                                                                                                                                                     |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A folder name is mistaken for a feature discovered by AI.                    | Label seed origin in Details, use factual fallback purposes, and let the owner define boundaries. No semantic feature inference.                                      |
| Mixed package/service membership duplicates files or inflates arrows.        | One direct file owner, derived ancestor unions, canonical relation deduplication, and tested migration conflicts.                                                     |
| Node caps hide useful modules or arrows.                                     | Navigable groups with counts, complete Files/Connections lists, boundary overflow with direction, and search that reveals the correct scope. Never silently truncate. |
| A label change is mistaken for a code refactor.                              | Explicit Map only controls versus code intents, observed/proposed styling, and a concrete scope review before task creation.                                          |
| A done badge suggests the checkout is changed or tests passed.               | Separate task lifecycle, verified task delta, checkout publication, and actual test results. Done means review is available.                                          |
| Prompt scope grows unexpectedly or becomes stale.                            | Resolve server-side, show writes separately from context, bind source/revisions, reject oversized or changed submissions, preserve drafts.                            |
| Retry creates duplicate work or badges disappear beyond label limits.        | Idempotent submission with recoverable task creation and durable complete associations.                                                                               |
| Responsive redesign breaks deep routes, source permissions or accessibility. | Keep route/source identity checks and existing evidence components; test browser history, two-click file access, keyboard parity and small-screen panel scrolling.    |
| New structure destabilizes personal layout.                                  | Stable section/group IDs, scoped coordinates, explicit regroup/arrange controls, and no fit on badge updates.                                                         |
| Demo accidentally runs paid agents or real integrations.                     | Scratch HOME/data/project, stripped gateway variables, runner off, fake task transitions and fixed Git results, zero-provider-call assertion.                         |

The release is ready when the owner can understand the six-card sample without scrolling, open Checkout and Order in two clicks, describe a code change from that graph, review its exact task scope, and follow the result back to the same modules with clear evidence of what actually changed.
