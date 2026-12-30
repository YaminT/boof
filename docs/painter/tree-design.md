# Painter: a tree first, dependencies on request

Design only · 30 December 2026 · `dev/painter-authoring` · PR #70

**Replace the dependency map with a left-to-right containment tree. Its only connectors mean “contains.” Show dependencies as lists after a node click and as a separate dependency matrix on request. Do not draw dependency arrows in the tree, including for drafts.**

This is the replacement recommendation for the presentation and interactions in [overview-design.md](overview-design.md). Preserve its ownership, evidence, permissions, source provenance, draft review, task creation and result-review guarantees. Supersede its dependency-ranked layout, boundary cards, arrow density controls, always-visible card details, manual positioning and click-to-replace-canvas behavior. No implementation is included in this change.

Owner requirement:

> its better but the relations are messy, it must be clear and possibly without lines intersect. A relationship and parent child model works better. Detail views must not be [shown] until user clicks on them.

Reviewed: the previous design; `module-layout.ts`, `ModuleCard.tsx`, `PainterWorkspace.tsx`, `PainterPanel.tsx` and their navigation, details, editing and query code; `queries/modules.ts`; server section/owner/draft contracts and service handlers; Painter Shop declaration and real-app tests. The supplied `shot-busy.png` has nine modules but 12 of 27 dependency bundles displayed. `shot-checkout.png` has three child modules and four outside boundary cards. Both use substantial space for relationship labels and details before interaction. This proposal removes those objects from the primary picture instead of trying to route that same graph more neatly.

## 1. The primary picture

Use one persistent tree: project root → modules → submodules → files. A module remains the persisted owner section, not necessarily a filesystem directory. Each file has one direct owner; ancestor file counts are distinct descendant unions. A module can have both directly owned files and child modules. Files are always leaves; symbols and operations appear only in Details. Automatic groups are navigational containers, never invented modules or code dependencies.

For example, after expanding Checkout and Order, the visible structure is:

```text
Shop
 ├ Auth
 ├ Cart
 ├ Catalog
 ├ Checkout
 │  ├ Order
 │  │  ├ place-order.ts
 │  │  ├ receipt.ts
 │  │  └ types.ts
 │  ├ Tests
 │  └ Validation
 ├ Notifications
 └ Payments
```

Render these levels in columns from left to right, with horizontal/vertical containment connectors, no arrowheads and no connector labels. Keep the existing viewport-sized shell, header, source footer and conditional draft tray. The header offers **Tree / Dependencies**, **List**, Search, Files and Tools. Remove All/Strongest/Selected and “12 of N connections” from the footer. The source stamp and Coverage link remain useful global controls.

### Depth, order and limits

- On a new plain Painter visit, expand only the project root: display depth 0 is the root, depth 1 its immediate modules/groups. Every other node is collapsed. No files, details or dependency decorations appear initially. An empty map shows its root and the existing explicit creation/restore actions, without reseeding deleted modules.
- Expanding a node reveals exactly one additional level; it does not select it or open a panel. Collapsing removes that entire visible subtree, retaining descendant expansion preferences for a later reopen. Multiple branches may be open simultaneously.
- Order siblings by kind (modules, automatic groups, files), then NFC-normalized lowercase label for sections/groups or repository-relative path for files, then canonical ID, using code-point comparison rather than browser locale. Preserve persisted group membership. Status, relation counts, request completion order and viewport dimensions never affect ordering. A rename may change that sibling's sorted position; an unrelated import must not.
- Maximum immediate fanout is **12**, reusing the server's persisted automatic groups. At 100 same-prefix children, current grouping creates nine groups of 11–12 children; at 240 it creates 12 groups of 20, each split again into two groups of 10. Useful folder/namespace partitions may produce a different bounded shape. Do not impose new chunk boundaries client-side or delete existing group IDs.
- Maximum materialized tree is **64 nodes including the displayed root, groups and draft placeholders**. Maximum displayed depth is **6 below the displayed root**. There is no Expand all control. A completed expansion is atomic: never show the first few children and silently omit the rest.
- If expansion would exceed either limit, leave the current tree intact and show an anchored action message, only as a result of that click: “Focus this branch to see its children” and “Open contents list.” **Focus tree here** makes the chosen section/group the displayed root with its immediate children, closes Details and preserves the previous tree state in history. This is also available in node Details. It is an explicit action, never an automatic response to selection.
- Group names retain their range and member count, e.g. `Modules A–D · 11`; that number describes navigation, not dependency detail. Group Details explains “Automatic group” and links to the full contents list. Groups cannot be renamed as features, moved as code or used as code-edit destinations.
- Root configuration/documentation files remain under **Files → Project files**, not an extra root module. Unassigned application files remain accessible there with their actual classification; do not fabricate ownership to satisfy the tree.

Persist expansion and camera by owner, project, source identity and displayed root in session storage, with a bounded 64-node state. Store focus scope, view and explicit selection/panel in the route; save expansion/camera in history state as well so Back/Forward restores them. A fresh session with no saved view uses depth 1. Old `sec` links focus that section's tree; old explicit detail links still open Details. A plain link does not restore an unrelated open panel. Source/revision changes prune missing IDs and cancel obsolete requests.

### One click rule

**Chevron changes expansion; node body selects and opens Details.** There is no double-click behavior and no separate “Open ›” or “Details ⋯” label on a node.

| Target/action                                   | Result                                                                                                                                                                                                                 |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Chevron, including its full 32 × 40 px hit area | Expand/collapse only; stop propagation; leave selection and panel unchanged. If collapse hides the selection, close its panel and move selection/focus to the collapsing parent without opening that parent's details. |
| Node body, including name, count or status dot  | Select that node and open the one right panel at Details. Keep expansion and camera unchanged. Repeating the click keeps Details open.                                                                                 |
| Empty canvas                                    | Clear selection and dependency highlights; close the panel.                                                                                                                                                            |
| Close panel / Escape                            | Close the topmost editor/evidence view, then the panel; return focus to its initiating node. Closing the panel clears dependency highlights but may retain the selection outline.                                      |
| Ctrl/Cmd-click or a List checkbox               | Toggle the explicit edit target set without opening per-node details. Its actions are in the draft/selection controls. Ordinary click returns to single selection.                                                     |
| Drag past an 8 px threshold                     | Start a move proposal, not a click and not free positioning; release on a valid parent opens the move form. Cancel or an invalid drop restores the original position.                                                  |

The root body opens project Details. Files have no chevron. Empty modules have a disabled/absent chevron based on a known zero child count, not on file count alone: an empty module can contain another empty module.

## 2. Minimal nodes; detail only after activation

All ordinary nodes are **224 × 48 CSS px**: one line of name, optional `N files` on a second line for modules/groups, and a small task dot/ring at the trailing edge. Files show only the basename and task indicator; the full path and Source/Test role belong in Details. Root shows the project name. Use 14 px names and 12 px counts, ellipsis, and accessible full names. Do not use hover tooltips to expose paths, purpose, counts in/out, tasks or evidence.

The chevron is a structural control, not a detail badge. There are no purposes, “No tasks,” task counts, incoming/outgoing counts, relation labels, Details buttons, boundary cards or evidence snippets on idle nodes. Draft state may change the outline style as described below, but adds no permanent prose inside the card.

| State                                     | Visible information                                                                                                                                                       |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Initial / idle                            | Minimal nodes and containment connectors. Right panel unmounted; zero dependency lines, lists or chips.                                                                   |
| Hover / keyboard focus without activation | Hover border or focus ring only. No panel, popover, tooltip, relationship count, evidence, task text or neighbor highlight; no detail request.                            |
| Body click / Enter / Space                | Selected outline; right panel with name, purpose/path, file count, task text, Uses and Used by lists, then editing actions. Related visible nodes receive a soft outline. |
| Additional explicit action                | Evidence, task breakdown, impact, pair comparison, file index, connection detail, editing form or matrix. Mount and query that view only when requested.                  |

Use the existing **360 px right panel**, resizable from 320–440 px on desktop, overlay below 1200 px and full-width sheet below 720 px. Do not add a competing node popover. Node selection alone provides the same detail flow for modules, groups and files. Initial application status/view reads are allowed; `section`, node detail, connection, pair, impact and evidence reads must not occur just because a pointer passes over a node. Tree child expansion is a structural read and does not request Details. Gate nested reads separately: for example, the current ConnectionDetails eagerly requests impact for its active relation; change that to wait for the Impact action. Opening one requested detail view does not authorize mounting all its other detail views.

Panel resize/open/close must not refit or relayout the tree. Pan to reveal a selected node only on an explicit Reveal or search-result activation. At 320 px or 200% zoom, scroll the panel and canvas independently without document overflow.

### Keyboard and List parity

Use a single roving tree focus order matching visible preorder, with `role=tree/treeitem`, `aria-level`, `aria-posinset`, `aria-setsize`, `aria-expanded` and `aria-selected`. Right expands or moves to the first child; Left collapses or moves to the parent; Up/Down moves focus; Home/End moves to the first/last visible item. These navigation keys never open Details. Enter/Space on the body selects and opens Details; the chevron's button activation only toggles expansion. Disable React Flow's conflicting default selection/arrow-key behavior. Treat connector SVG as decorative.

**List** replaces the drawing with an indented tree/list using the same normalized nodes, order, expansion, selection and click rule. It has no additional detail columns. Its virtualized **Contents** view can page beyond the 64 drawing-node cap; the drawing still respects the cap when returning. Files remains the complete paginated/virtualized index, so Files → file → Uses/Used by still needs two activations. Provide Move to…, Add child, Rename, Delete, Connect and Prompt in the selected node's panel for keyboard/touch parity; no operation requires dragging. Make screen-reader focus visible by panning only enough to reveal the newly focused tree item.

## 3. Dependencies without crossing arrows

There is **no “Show dependency lines” option in this design**. Even one selected node can have hundreds of neighbors; adding a second connector meaning would weaken the containment guarantee. Dependencies live in the clicked node's panel and the explicitly requested matrix.

### Selected-node relationships

The top of Details contains two compact lists:

- **Uses**: selected A is the source; each row is B where A depends on B.
- **Used by**: selected B is the destination; each row is A where A depends on B.

Initially show four neighbor rows in each direction and **Show all (N)** when needed. A row is `neighbor name · N relations` (or `N imports` only if all channels are imports). Sort by the same normalized label/path and ID convention as the tree, not by weight. Do not sum operation or evidence-site counts into relation counts. Those different measures appear in connection Details. No list is truncated without its total and paging control.

Clicking the row opens the existing directional connection Details. Its distinct **Reveal in tree** action expands the required ancestry and selects the neighbor; when caps prevent that, it explicitly focuses the smallest sufficient containing branch. No double action on a single click. Pair comparison and Impact remain named actions in the panel; an indirect path is never represented as a direct Uses row.

While Details is open, soft blue outlines identify Uses neighbors, amber outlines identify Used by neighbors, and a split outline identifies both. A small legend in the panel explains this. Color is supplementary: the lists and accessible descriptions carry direction. Do not dim unrelated nodes into unreadability. Hidden descendants cause only their nearest visible ancestor to receive a softer aggregate outline; the list identifies the real endpoint and says “inside X.” This never opens branches automatically or claims that all of X depends on the selection. No highlight is added to the selected node itself through a hidden-descendant rollup. Search/selection/hover are separate states.

Only the currently loaded neighbor page is highlighted; if more pages exist the panel says how many are loaded. Closing Details removes these outlines. No geometry changes occur when lists, task states or highlights change.

### Whole-project Dependencies view

The header's **Dependencies** button explicitly replaces the canvas with a dependency structure matrix (DSM). Both axes use the same ordered partition of the project. Initially that partition is the overview's immediate module/group cards: six axes for Painter Shop, nine for the screenshot's Boof map. Every owned file belongs to exactly one axis member, including members inside automatic groups. Root project files and external/unresolved endpoints are outside this module matrix and remain in Files/Coverage or endpoint Details; label that scope clearly.

**Row uses column.** Cell `[A, B]` shows the exact deduplicated `relationCount` for A → B, with a restrained intensity fill. Zero cells are blank. The diagonal is `—` (“internal relations; open module”), not a false zero. Row and column headers remain sticky. A legend states “Static dependencies; row uses column.” No arrows, including on hover. Hover/focus outlines the row and column only; clicking a nonzero cell opens Connection Details; Enter does the same. A zero cell opens no fake evidence. Provide a searchable table of ordered nonzero pairs as the keyboard/small-screen alternative.

Module-to-module counts formerly drawn as “N relations · Details” now appear **only** in these requested matrix cells, selected-neighbor rows and connection Details. The matrix can show `7 ordered pairs` or `27 ordered pairs` in its own header. This number is nonempty ordered cells, not the sum of relations and not an in/out degree displayed on each tree node.

From a matrix header's explicit **Expand axis** action, replace that axis member on **both axes** with its immediate children, retaining the rest of the project partition. Thus expanding Checkout replaces it with Order, Tests and Validation; it does not display Checkout alongside overlapping descendants. Automatic groups expand identically. Cap the partition at **64 axis members** and virtualize the grid; beyond that offer search or **Focus dependencies here**, which changes the matrix scope and explicitly labels omitted outside scope. Collapse replaces a complete descendant partition with its ancestor. Empty modules remain valid axes. A module's direct files participate alongside child modules so no owned files disappear from a partition.

Keep tree and matrix expansion states separate. Switching back restores the exact tree camera and expansion; matrix requests never cause tree layout. The initial matrix request is deliberately `density: all`, never the default Strongest subset.

Opposite nonzero cells show reciprocal dependencies. Detect strongly connected components on the **complete partition's directed adjacency** and offer “Cycles (N)” in the requested matrix, with outlined diagonal blocks and a member list. Keep the default axis order stable; do not reorder the tree or auto-condense modules. For three-or-more-node cycles, highlight the actual component, not only reciprocal cells. Group aggregation can create a cycle at that abstraction level: label it “Cycle between these groups,” offer refinement, and never claim a continuous file-level cycle without path evidence. If a matrix fetch is incomplete, show “Cycle analysis incomplete,” not “No cycles.”

## 4. A layout with a structural no-crossing guarantee

Keep the installed **`@xyflow/react` 12.12.1** for viewport, focus integration and node rendering. Implement a small pure ordered-tree layout in `module-layout.ts`; do not add a dependency. **`@dagrejs/dagre` 1.1.8 is installed but is not the tree layout choice.** Its crossing minimization, rank wrapping, Bézier smoothing and arbitrary saved positions are the mechanisms being replaced. Neither d3-hierarchy nor ELK is currently declared in `packages/facedisk/package.json`; this bounded, fixed-size tree does not need them.

Use a two-pass subtree-span layout, O(V + E) after sibling sorting:

1. Validate one display parent per node, no cycles and no duplicate canonical leaves. Insert a synthetic root, using `overview` in the view model only; never send it as a section/node endpoint.
2. With card height `H=48`, sibling interval gap `S=16`, set a leaf span to H. For an expanded node, `span = max(H, sum(child spans) + S*(childCount-1))`.
3. Assign each subtree a disjoint vertical interval in sibling order. Place its root at that interval's midpoint. Allocate children's intervals consecutively inside it. Set each card's left x to `depth*(224+80)`.
4. In the 80 px gap after a parent column, route from the parent's right-center port horizontally to a bus at `parent.right+40`, vertically to each child center, then horizontally to the child's left-center port. All parent and child centers lie inside that parent's interval. Bus ranges for different parents at the same depth are disjoint; different depths occupy different x-gaps.
5. Render a parent's shared stem/bus once, with child branches. These are intentional junctions of the **same containment family**, not crossing edges. Keep one logical parent-child record per child for accessibility/testing. No unrelated paths may touch, overlap, cross or pass through a card. Do not put unrelated edges on a shared bus. No arrowheads or edge hit targets.

This construction prevents crossings by disjoint subtree intervals rather than hoping an edge router minimizes them. Use straight SVG `M/L` segments; do not call `getBezierPath`, `smoothPath`, Dagre or rank folding. Do not animate nodes through other branches during rearrangement; commit geometry atomically. During a drag, display a floating card ghost and parent drop highlight while the observed tree stays fixed; draw no temporary connector.

Expanding a branch may shift sibling subtrees vertically. Preserve the expanded node's screen location by adjusting the viewport translation after layout; do not auto-fit. The same ordered visible tree always has the same world coordinates. Task updates, panel opening, selection and window resizing must not alter those coordinates.

First fit and explicit Fit use a zoom clamped to **0.85–1.0**, with 24 px padding; they may leave branches outside the viewport. Never shrink the entire repository to fit. Permit deliberate manual zoom from 0.5–1.6, provide reset, and show the existing minimap when needed. At default zoom text remains readable; pan and List provide access to large trees. Retire manual pin/Arrange unpinned controls for this view. Ignore old `boof:painter:pos:*` values without deleting unrelated stored annotations.

## 5. Coding by flowchart, with the existing draft tray

All code-affecting actions open a scoped form, then add an intent to **Draft changes (N) · Not sent**. They do not execute code, move source files, modify observed ownership or queue a task. Reuse save/preview/review/submit, source and owner revision checks, scope differences, durable associations and idempotent submission. Draft submission still creates exactly one task in `draft`; queueing is a separate explicit action.

| Tree action                          | Form and intent                                                                                                                                                                                                                                                                                   |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Drag file onto another module        | Open Move file with destination selected. Require concrete old/new paths and show affected importers; save existing `moveFile`. Dropping on a file, an automatic group or the same parent is invalid.                                                                                             |
| Drag module onto another module/root | Open Move module; reject self/descendant destinations. Require intended parent and explicit source/destination paths for affected code. Save new `moveModule` intent (gap below), preserving nested section IDs and descendant ownership. Root is represented as `destinationParentId: null`.     |
| Add child in Details                 | Open existing Add module with `parentId` prefilled (root → null); require folder, name and responsibility. Save `addModule`. Proposed empty modules can be prompt targets. Adding a file can use a scoped prompt with a proposed path; do not pretend `addModule` creates a file.                 |
| Rename                               | Module: existing `renameCode`, including path/public-name choices. File: existing `moveFile` with the same destination owner and a different basename/path. Neither implies an immediate persisted label rename.                                                                                  |
| Delete                               | Existing `deleteCode`, exact file/module removal set and consumer replacement behavior. Do not delete the whole subtree merely because the owner pressed a key. Delete opens this form.                                                                                                           |
| Connect from selection               | Existing `addArrow`: selected module/file prefilled as **source (uses)**; searchable destination picker; concrete source file, target interface/file and purpose. Current supported dependency kind is import. The result is a proposed dependency row, never a containment child or drawn arrow. |
| Remove dependency                    | From a clicked relationship row/cell, existing `deleteArrow`; enumerate chosen canonical relations and replacement behavior. Never infer that deleting one aggregate means deleting all its imports.                                                                                              |
| Prompt on node                       | Open Add prompt with that canonical target; save existing `prompt` to the tray. Preserve the direct scoped draft-task path for task-write users without map-edit permission.                                                                                                                      |

**Organize map** stays an explicit, separate command in Details for label/parent/binding changes that do not request code work. It uses revision-checked owner saves and zero tasks. A normal drag never silently chooses this command. A dependency never becomes a hierarchy parent. Automatic groups are layout/navigation objects, not writable source scope.

Keep the observed tree and counts unchanged while a draft exists. Use a dashed outer ring for pending structural changes; a delete proposal may strike the name. Proposed additions get a minimal dashed placeholder under the intended parent when expanded and within the node budget, otherwise appear only in the tray/parent Details. A small tray legend distinguishes observed from proposed. Do not duplicate a moved canonical node under two parents: its panel shows “Current parent → Proposed parent,” and the destination has a pending-change ring. Proposed connections appear in the selection's dependency lists or a separately toggled matrix proposal layer, never added into observed counts. Clicking a placeholder/ring target opens its draft review. Undo removes the proposal and restores the original presentation without a repaint.

Task status is a **6 px dot/ring**, no text until activation: no dot for none; neutral hollow for draft; blue hollow for queued; blue filled for running; amber ring for needs input; red ring for failed/stopped; green ring for done awaiting review. Shape supplements color, with accessible status text and full text in Details. Do not expose counts or titles without `tasks:read`; unavailable is not “No tasks.” Reuse current priority and deduplication (needs input, failed, running, queued, draft, done) and rollups, including both dependency endpoints and ancestors. Reduced-motion mode uses no pulse. Done still means review the task branch; the checkout changes only after the actual code change and repaint.

## 6. Existing API and precise gaps

Keep one registered **`painter.run`** operation. Sections already have `parentId`; no new stored ownership tree is required. Do not confuse older analyzer `node.parent` with owner-section parentage.

### What can ship using current reads

`view {at, scope}` already returns the **immediate display children** as `projection.cards`, bounded at 12 using persisted `sec_auto_*` groups. Request overview once, synthesize the root, then request `view` once per newly expanded section/group and attach those cards under the requested scope. Discard its `boundaries` and `bundles` for tree rendering. Cache by owner/project/source publication/owner revision/scope, deduplicate concurrent requests and limit concurrency to four. Never recursively fetch all scopes on initial load.

`ancestors` supplies the semantic navigation trail; group views include group ancestry. Existing `section` gives metadata, file count and task summary on click. `files` supplies canonical IDs, direct `sectionId`, path and semantic ancestors, with pages up to 200. Its result for a section contains **descendant** files, not just direct children: filtering on `sectionId` is required if reconstructing direct membership. File-count badges already exist. Existing `connection` accepts section/file endpoints and paginates evidence relations; `pair` rejects overlapping scopes and retains real intermediate hops; `impact` supports section targets. Reuse these after activation.

For Shop and the nine-module Boof screenshot, an initial DSM is already possible using `view {scope:"overview", density:"all"}`: cards are axes, bundles are directed nonzero cells. Do not pass an invented new density value. Current `view` rejects `cursor` for module views even though the outer request schema includes it.

### Required small tree-contract additions

Add the following to the ordinary module view, without changing its current meaning or caps:

```ts
// Each projection.cards entry, in addition to its existing fields:
displayParentId: string; // request scope, including a sec_auto_* group
ownerParentId: string | null; // semantic section parent; direct owner for a file
childCount: number; // immediate display children after grouping
semanticChildCount: number; // immediate real sections + directly owned files
directFileCount: number;
// Existing fileCount stays the distinct descendant file count.
```

For a group, `ownerParentId` identifies the enclosing semantic section or null at project level; it is not editable parentage. Its semanticChildCount counts the real immediate members represented through any nested automatic groups, and directFileCount counts file members among those members. Files have both child counts zero and directFileCount zero. Modules/groups expose exact counts even when children are not loaded. Derive `hasChildren = childCount > 0`; empty descendants must remain expandable. Depth is client-derived by walking display-parent links; keep separate `semanticDepth` when groups insert extra levels. There is no reason to persist depth or duplicate nested `children` arrays on the wire. Add `scopeSummary` with the same minimal fields for a focused root; overview summary may be synthesized from existing project identity and authorized aggregate counts.

Optional performance flag **`includeRelationships: false`** skips bundle/boundary construction for structural reads; default remains true for compatibility. Counts describing dependencies must not be required for layout. A client on the old response can lazily fetch children, but cannot truthfully distinguish an empty node without an extra read; exact chevrons require the additions above.

`status.ownerState.sections + parentId` can derive the semantic section skeleton. It cannot alone reconstruct resolved direct file ownership, automatic display groups or complete counts: `members` is not a substitute for the resolver's binding/exclusion result, groups are stored separately, and the UI's legacy `OwnerSection` type omits parent fields. Prefer lazy view composition. Update the stale UI types if owner state is used for destination pickers; do not infer missing data from ID prefixes or labels.

### Required dependency-summary extension

Current module bundles are scoped to the visible child partition, outside endpoints merge into at most four boundaries, and “More” combines several sections. Concatenating projections double-counts relations and cannot recover individual neighbor counts. `selectedIds` only filters/ranks that projection; it is not a complete arbitrary-node neighbor query. N² calls to `connection` are not an acceptable whole-project implementation.

Extend the existing **view action** with an explicitly discriminated `presentation: "dependencies"` request, leaving omitted presentation as the existing module response:

```ts
// Exactly one query shape:
{ action: "view", at, presentation: "dependencies",
  scope: "overview" | sectionId,
  axisIds: string[],            // <=64 section/group/file IDs; disjoint complete cut
  cursor?: string }            // matrix, fixed page size 256 nonzero pairs

{ action: "view", at, presentation: "dependencies",
  targetId: sectionId | fileId,
  direction: "uses" | "usedBy",
  cursor?: string }            // selected neighbors, fixed page size 50
```

Return publication, owner revision, a partition/query digest, exact totals, `nextCursor` and rows with canonical endpoints, `relationCount`, `operationCount`, `siteCount` and channel counts. Matrix rows have `fromId/toId`; neighbor rows also carry the endpoint's semantic ancestry for revealing it. Do not return all relation IDs/evidence in these summaries; fetch those through `connection` when clicked. Apply the same authorization and snapshot-bound cursor rules as files/connection. Never mix pages from different owner revisions; abort and restart the query with an explicit refresh state.

For the matrix, the server validates every axis ID and verifies that the disjoint file sets cover the requested scope's owned files, allowing empty modules. Resolve automatic groups server-side. Reject overlaps, duplicates, unknown IDs, incomplete partitions and more than 64 axes. Count each canonical relation once per ordered cell. Diagonal/internal relations are omitted by contract, not interpreted as absent code relationships. Return a complete `totalPairs`; cycles are calculated only after all pages arrive. Compute from an indexed relation scan, not 4,096 pair queries.

For a selected target, partition **outside** neighbors along its ancestor path: sibling sections at each level, and directly owned files of those ancestors that are outside the target. For a selected file, include other directly owned files under its owner as individual neighbors. Thus a Checkout child sees Auth as a module, its Checkout siblings as modules, and any directly owned Checkout files individually. This partition is disjoint; internal selected-module relations are omitted. Automatic groups are transparent for this semantic partition; their targets expand to the union of their member file sets. Resolve symbols/operations to canonical files before aggregation. Unowned files may be named as file neighbors. External/unresolved facts remain separately identified in endpoint Details and Coverage; do not count them as phantom module rows or assert complete analysis when gaps exist.

This extension supplies completeness and paging, not a new graph store. It reuses `ModuleOwnership`, `moduleNodeFiles`, canonical relation deduplication and connection endpoint expansion. Existing section/files/connection/pair/impact semantics stay unchanged. Update request unions, runtime validation and registered-operation documentation together; the currently strict schema will reject these fields until implemented.

### Required authoring extension

The draft union has `addModule`, `renameCode`, `split`, `merge`, `moveFile`, `addArrow`, `deleteArrow`, `deleteCode` and `prompt`. **It has no move-module intent.** Extend it with:

```ts
{ id, kind: "moveModule", sectionId,
  destinationParentId: string | null,
  destinationFolder: string,
  targetPaths: Record<fileId, string>,
  retainedFileIds: fileId[],
  purpose: string }
```

Resolve the complete subtree server-side. Require concrete target paths for every moved file; allow omitted entries only for files explicitly listed in retainedFileIds, which the review must show as staying in place. The two sets must be disjoint and cover the subtree's file inventory. Validate destination ancestry, ownership, path collisions, contradictory intents and all existing limits; reject unsupported automatic-group destinations. Include changed paths/importers/tests and proposed metadata in scope/digest/task association. Keep descendant section IDs and internal hierarchy intact. destinationFolder supplies the proposed folder/binding even for an empty module; its concrete expected code addition must be part of the reviewed scope, not an unscoped task with an empty path map. Pure parent-only organization uses owner save instead of this code intent. Reconcile parent/binding changes only after verified task results and revision-checked owner update, never on a done event. This must extend scope resolution, not be hidden inside a free-text prompt or immediate `save sections` call.

## 7. Implementation work, by file

Paths below are implementation tasks, not files changed by this design exercise. Build the tree first, then dependency summaries/matrix, then module moves; do not claim the full acceptance gate until all three work.

| Files                                                                                                                                                                                       | Concrete work                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/painter/src/queries/modules.ts`, `modules.test.ts`                                                                                                                                | Expose tree metadata/scope summary; preserve grouping and existing callers. Add pure dependency-summary partition/aggregation helpers (split into new `queries/module-dependencies.ts` and tests if needed), validate disjoint cuts, exact counts and paging order. Test empty modules, direct files, nested groups and cyclic dependencies. |
| `packages/painter/src/index.ts`                                                                                                                                                             | Export any new query types/helpers; no new model/analyzer behavior.                                                                                                                                                                                                                                                                          |
| `packages/heart-server/src/painter/service.ts`, `service.test.ts`                                                                                                                           | Dispatch the two new dependency view shapes, bind cursors/revisions, skip relationship work on structural requests, decorate task status once per query. Retain details handlers and authorization.                                                                                                                                          |
| `packages/heart-server/src/api/ops/painter.ts`; `packages/facedisk/ui/src/api-types.ts`, `src/painter/types.ts`                                                                             | Add strict request/response variants and tree metadata, update operation description, correct owner-section parent typing. Update existing operation/transport contract tests and generated API artifacts through the repository's normal process.                                                                                           |
| `packages/heart-server/src/painter/sections.ts`, `sections.test.ts`, `owner-store.ts`, `owner-store.test.ts`                                                                                | Preserve parent/ownership validation and stable groups. Add reparent/reconciliation cases, not a second tree store. No forced re-seeding or group rebalance.                                                                                                                                                                                 |
| `packages/facedisk/ui/src/painter/module-layout.ts`, `module-layout.test.ts`, `module-layout.wrap.test.ts`                                                                                  | Replace dependency layout with ordered subtree spans and orthogonal containment segments. Replace obsolete wrapping tests with crossing, node-intersection, determinism and cap tests. Keep legacy consumers working if any still need the old export during migration.                                                                      |
| New `packages/facedisk/ui/src/painter/usePainterTree.ts` and tests                                                                                                                          | Lazy per-parent cache, source/revision cancellation, bounded expansion/focus state, order, ancestor reveal, pending expansion and atomic cap checks. Do not reuse `hierarchy.ts`'s legacy dependency-rebundling projection as this tree's ownership model.                                                                                   |
| `packages/facedisk/ui/src/painter/ModuleCard.tsx`                                                                                                                                           | Minimal cards, separate chevron/body controls, status dot and draft outline. Add a containment edge/branch renderer; remove BundleEdge/BoundaryCard/ProposedEdge from the active tree. No label renderer or Bézier fallback in this view.                                                                                                    |
| `packages/facedisk/ui/src/painter/PainterWorkspace.tsx`                                                                                                                                     | Render root plus expanded descendants, tree geometry, anchored expansion, stable viewport and drag proposal ghost. Remove density routing, saved-position writes, text-boost/fit-below-readability behavior. Add tree accessibility and geometry test attributes.                                                                            |
| `packages/facedisk/ui/src/painter/PainterPage.tsx`, `panel-context.ts`, `usePainterNavigation.ts`; `packages/facedisk/ui/src/lib/route.ts` and route tests                                  | Wire tree controller, focused root, Tree/Dependencies/List navigation, explicit panel state, click/selection rule and old-route migration. Preserve source-specific task comparison context.                                                                                                                                                 |
| `packages/facedisk/ui/src/painter/PainterChrome.tsx`, `PainterPanel.tsx`, `PainterDetails.tsx`, `PainterBrowse.tsx`                                                                         | Header view switch; remove density footer; initially unmount panel; clicked Uses/Used by summaries and reveal actions; List/Files parity. Retain evidence, pair, impact, task changes and responsive panels. Replace copy instructing users to click arrows.                                                                                 |
| New `packages/facedisk/ui/src/painter/PainterDependencies.tsx` and summary hook                                                                                                             | Virtualized matrix, axis-cut expansion, complete-page collection, SCC indication, selected-neighbor lists and accessible ordered-pair table. Reuse installed `@tanstack/react-virtual`; no graph-layout library.                                                                                                                             |
| `packages/facedisk/ui/src/painter/PainterEditForms.tsx`, `draft-overlay.ts`, `usePainterDraft.ts`, `PainterDraftReview.tsx`, `status.ts` and their tests                                    | Contextual actions, module move form, draft rings/placeholders and proposed dependency rows. Preserve tray/submission flow. Separate status presentation from rollup logic.                                                                                                                                                                  |
| `packages/heart-server/src/painter/draft-store.ts`, `intent-scope.ts`, `draft-actions.ts`, `task-links.ts` and corresponding tests                                                          | Add/validate/resolve `moveModule`, including empty-module folder, stable association and verified reconciliation; maintain idempotency, exact write/context scope and stale review rejection.                                                                                                                                                |
| `packages/facedisk/ui/test-fixtures/painter/painter.spec.ts`; `painter-real/shop-overview.spec.ts`, `real-app.spec.ts`, `draft-authoring.spec.ts`, `real-server.ts`, `playwright.config.ts` | Update obsolete arrow/card assumptions, add exact acceptance scenarios below and shared geometry helper. If new spec files are added, include them in the explicit `testMatch`. Preserve existing permissions, real-source analysis, task diff and zero-model-call checks.                                                                   |

## 8. Acceptance: assertions, not just screenshots

These are requirements for the subsequent implementation, not test results claimed by this document. Use built UI against disposable real servers and source analysis. All servers/CLIs use scratch HOME/data roots with `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` and `ANTHROPIC_API_KEY` removed, runner off, fake task transitions only. Never point a test process at the owner's gateway. Keep the existing model/agent-start guards. No running server is needed for this design-only change.

### Stable selectors and geometry oracle

Expose on each materialized node: `data-tree-id`, `data-tree-parent`, `data-tree-depth` (display depth relative to current root), `data-tree-kind`, `data-expanded`, and numeric world-space rectangle. Expose actual branch polyline segments and their owning parent via test-readable SVG attributes, with logical parent-child IDs separate from merged shared segments. Use `painter-tree-node`, `painter-tree-branch`, `painter-node-expand`, `painter-node-select`, `painter-dependency-row`, `painter-matrix-cell` and the existing `painter-panel` test IDs. Count materialized nodes, not just ones currently inside the viewport.

After every relevant expansion, collapse, selection, resize, drag cancel, focus and reload:

1. Assert exactly one root, each other node has one materialized parent, `depth(child)=depth(parent)+1`, and **logical containment edge count = node count − 1**. Dependency edge count is exactly **0**.
2. Read rendered SVG `M/L` coordinates (not a second copy of the layout function); verify every segment is horizontal or vertical within 0.5 world px. Compare every segment pair for proper intersections, endpoint touches and collinear overlap. Permit only the documented common-parent bus/stem/junction geometry and adjacent segments of the same branch. An intersection of different parent families is a failure, even at an endpoint. **Unrelated crossing/touch/overlap count = 0**.
3. Test segments against all node rectangles: **non-endpoint node intersections = 0**; entering an endpoint card beyond its border port is also a failure. Node rectangle overlap count = 0. Assert SVG path endpoints match the actual transformed card ports within 1 screen px, so correct metadata cannot mask a wrongly drawn path.
4. Repeat with shuffled response order: positions/routes identical. Re-select, open/resize/close Details and update task state: world positions identical. Expand/collapse back to the same visible set: positions identical; trigger anchor stays within 1 screen px after viewport compensation.

Run the oracle at 1440 × 900 and 1024 × 768 with panel closed/open, both themes, and reduced motion. A separate generated 100-child and depth-limit fixture tests large shapes. Screenshots cannot substitute for these assertions. Replace the old assertion that every expanded card must fit simultaneously: pan/reveal access and readable default scale are the new requirement.

### Painter Shop: exact tree states

Use the existing `examples/painter-shop/painter.modules.json` and source copier without changing the sample. Its nine semantic sections are six top-level modules plus three under Checkout; it owns 32 files and has four additional root project files.

| Action/state (start with no saved tree state)   | Depth 0 | Depth 1 | Depth 2 | Depth 3 | Total nodes / containment links |
| ----------------------------------------------- | ------: | ------: | ------: | ------: | ------------------------------: |
| Initial Shop                                    |       1 |       6 |       0 |       0 |                           7 / 6 |
| Click Checkout body                             |       1 |       6 |       0 |       0 |                           7 / 6 |
| Close Details; click Checkout chevron           |       1 |       6 |       3 |       0 |                          10 / 9 |
| Click Order chevron                             |       1 |       6 |       3 |       3 |                         13 / 12 |
| Collapse Checkout                               |       1 |       6 |       0 |       0 |                           7 / 6 |
| Re-expand Checkout (Order expansion remembered) |       1 |       6 |       3 |       3 |                         13 / 12 |
| Expand all nine semantic modules individually   |       1 |       6 |      27 |       8 |                         42 / 41 |

Depth-1 order is exactly **Auth, Cart, Catalog, Checkout, Notifications, Payments**. Checkout children are **Order, Tests, Validation**. Order leaves are **place-order.ts, receipt.ts, types.ts**. In the fully expanded case, depth 2 consists of 24 files plus the three Checkout modules; depth 3 has Checkout's eight files. Assert exactly 32 distinct file IDs across the tree, zero duplicate leaves, zero boundary/proxy nodes and zero symbols. File badges: Auth 5, Cart 5, Catalog 5, Checkout 8, Notifications 4, Payments 5; Order 3, Tests 3, Validation 2. Root project files stay out of these counts.

Before any body/detail/control activation and after ordinary hover/focus: panel count **0**, purpose elements **0**, in/out elements **0**, visible task text **0**, bundle labels **0**, dependency rows **0**, evidence views **0**, tooltips **0**. Request log contains no section/node-detail/connection/pair/impact/evidence requests. Chevron expansions keep those counts at zero. Assert these by scoped roles/test IDs, not by matching a word that might legitimately be a module name.

Click Checkout body: panel count **1**, correct purpose, **8 files**, Uses neighbors exactly **Auth, Cart, Notifications, Payments**, Used by empty; tree remains 7 nodes. Click Uses Cart: Connection Details includes actual `src/checkout/order/place-order.ts` evidence and channel `import`, never an invented runtime call. After separately expanding Checkout/Order, click `place-order.ts`: correct full path, Uses/Used by and definition-evidence control; source excerpt remains absent until evidence is clicked. Closing restores initiating focus and removes neighbor highlights. Files opens exactly **36 unique rows across pages: 32 application/test + 4 project files**; opening any file from this index reaches its dependency lists in two activations.

Click Dependencies from fresh overview: **6 × 6** matrix, six excluded diagonals, exactly **7 nonzero ordered cells**:

```text
Checkout → Auth, Cart, Notifications, Payments
Cart → Catalog
Payments → Auth
Notifications → Auth
```

For every nonzero cell, assert count equals the length of the deduplicated complete canonical relation set from an independently checked fixture/connection pagination; verify reversed cells are empty. Do not hardcode screenshot label counts as analyzer truth. Assert zero SCC cycles for this initial top-level partition. Expanding Checkout's axis gives **8 × 8** (six minus one plus three), no Checkout axis, no overlapping file membership. Switching back restores the 7-node tree. A separate reciprocal/three-module-cycle fixture must produce the exact expected SCC membership and still zero dependency paths on screen.

### Overflow, limits and editing

- A controlled 100-sibling same-prefix fixture starts with root + **9 automatic groups = 10 nodes**, depth counts `[1,9]`; expanding its first group adds **11 children**, yielding `[1,9,11]`, **21 nodes / 20 links** under the current partition formula. A 240-file same-folder scope starts with **12 groups**; each has two subgroups of ten files. Enumerating all groups/Contents pages reaches all **240 unique files once**. Test explicit IDs, no omission/duplication, no node budget bypass.
- Unit-test the cap with 53 visible nodes and a collapsed branch of 12 children: expansion would yield 65 and must be refused atomically, staying at 53. Exactly 64 is accepted. At depth 6, another expansion is refused with Focus/Contents actions. Focus resets display depth without changing semantic parentage. E2e repeats these checks with a real deterministic overflow source.
- Reload retains expansion, view and explicit detail route; a fresh plain route has a closed panel. Late results from another source/revision never attach to the current tree. A failed child read preserves the previous tree and provides Retry on activation.
- Drag a file: observed parent/coordinates/counts unchanged; after completing the form, exactly **one moveFile intent, zero new tasks, zero source-byte changes**. Drag a module: exactly one moveModule intent with destination and complete reviewed paths; self/descendant drops yield zero intents. Cancel/Undo restores the initial state. Reparent-only Organize map changes owner revision but creates zero tasks.
- Add, rename, delete, connect and prompt all work using keyboard/List controls. Proposed connection Checkout → Catalog yields **one draft intent**, tree **7 nodes / 6 containment links**, observed matrix still **7 nonzero cells**, zero dependency SVG paths. Review/submit/replay creates exactly **one draft task**, never queued automatically; task indicators change without layout movement and text appears only in Details.
- Keep the existing fixed two-file stale-price result scenario: task branch matrix **8 pairs** versus checkout **7** until separately applied/repainted. Then checkout has **8**, still 32 owned files and 7 collapsed tree nodes. Checkout → Catalog becomes observed; proposal is reconciled, not counted twice. Verify exact write/context scope, legal task transitions and source/revision conflicts as in existing authoring tests.

### Real Boof copy

Distinguish the existing **`makeBoofCopyProject`** (a small curated set for tasks.diff evidence) from **`makeRealBoofProject`** (copies `BOOF_PAINTER_REAL_TREE`). Keep both. The curated copy is not evidence that the full nine-module screenshot case is fixed.

For the full-copy visual regression, freeze the reviewed source commit and owner metadata used for `shot-busy.png` in a scratch fixture manifest. Its expected top-level names are **@boof/boof, @boof/desktop, @boof/facedisk, @boof/gateway, @boof/heart, @boof/heart-server, @boof/owlish, @boof/runner, General**. On that exact baseline assert:

- Initial depths **`[1,9]`**, **10 nodes / 9 containment links**, zero files, boundaries, dependency paths or detail elements. All nine names are present and sorted by the specified comparator. Default zoom is at least 0.85; run the geometry oracle.
- Body-click @boof/heart-server keeps **10 nodes / 9 links**, opens exactly one correct panel and gives both complete directional lists after paging. Chevron expansion yields **`[1,9,k]`**, **10+k nodes / 9+k links**, where **k is an exact, pinned manifest integer** for that publication's direct display children, not a permissive “≤12” assertion. Record expected child IDs/types and descendant file count in that manifest using an independent owner/file inventory oracle.
- The requested overview matrix has **9 × 9 axes and 27 nonzero ordered cells**, matching the screenshot's full count, not its Strongest subset of 12. Every cell's count matches the pinned canonical relation fixture. No cell from the old matrix is silently dropped. Matrix selection and cycle indication never add tree arrows.
- Traverse enough groups of facedisk/heart-server to reach a file beyond the first Files page. Assert it has exactly one semantic owner, Reveal finds that file, canonical evidence/connection links work, and returning restores the previous tree. Repeat geometry and no-detail-before-click checks at laptop size.

The supplied PNGs do not contain the source commit, owner metadata or complete child inventory; they cannot supply the pinned k or every relation count. Capturing that baseline is an explicit implementation-fixture prerequisite, not a number to invent in this design. If that snapshot cannot be recovered, freeze a current full copy instead, record its **exact** module/child/pair counts and IDs before UI assertions, and state that it is a new baseline. A newer checkout may legitimately seed another package; do not hardcode nine against changing source or make expected counts by reading the same rendered UI. Keep the nine-module/27-pair shape as an additional deterministic dense fixture. Preserve the curated copy's actual tasks.diff evidence assertions unchanged.

Finally run existing Painter unit/contract suites and `npm run test:painter:ui` with the expanded real-app coverage. Inspect screenshots for initial Shop, expanded Checkout/Order, clicked Details, matrix, draft review and full Boof copy at 1440 × 900. At 320/420/719/720/1024/1440 widths and 200% zoom assert no horizontal document overflow, reachable sheet controls, keyboard parity and focus restoration. Preserve missing-permission/revocation tests and **zero provider calls / zero agent starts** throughout.

## 9. Risks and explicit tradeoffs

| Risk                                                                    | Decision                                                                                                                                                                                                 |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hierarchy is mistaken for runtime or dependency flow                    | Only containment connectors, no arrowheads; matrix/list direction is explicitly “uses.” Owner modules are explained in clicked Details.                                                                  |
| A tall tree cannot show the whole project at once                       | Readable initial depth, 12-child groups, 64-node/depth caps, pan, explicit Focus and complete List/Files. Do not trade legibility for fit.                                                               |
| Group layers look like real modules                                     | Distinct group control/icon and range name; Details explains grouping; groups cannot be code destinations. Keep semantic depth separate from display depth.                                              |
| Server summary shortcuts hide or double-count dependencies              | Validated disjoint partitions, canonical relation deduplication, explicit complete-page status and exact relation-count parity tests. More-boundary aggregates never masquerade as individual neighbors. |
| Parent and child both shown cause aggregate task/dependency duplication | Each file appears once in the tree; task IDs deduplicate on rollup. Matrix axes never contain ancestor and descendant simultaneously.                                                                    |
| Multiple structural fetches race with repaint/reparent                  | Cache and cursors bind publication + owner revision; apply expansions atomically, invalidate mismatched results and preserve retry state.                                                                |
| Drag appears to perform a real move immediately                         | Fixed observed tree, proposal ghost, required path review and existing draft tray; no owner/source mutation on drop.                                                                                     |
| Module reparent is underspecified by today's intents                    | Add the explicit moveModule contract and verified reconciliation before enabling that drag action. File move alone is insufficient.                                                                      |
| Hidden details reduce discoverability                                   | Consistent chevrons, clickable minimal bodies, persistent Files/Tools/Dependencies controls and identical keyboard/List actions. No hover-only tools.                                                    |
| Existing tests preserve clutter by accident                             | Replace purpose/arrow-label/every-card-fits assertions with exact tree geometry and activation gating, while retaining evidence, scope, task and permission checks.                                      |

The acceptance target is a readable containment tree with zero unrelated connector intersections, no details before activation, and complete dependency answers available without introducing a second web of lines.
