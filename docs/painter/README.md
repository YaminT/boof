# Painter in Boof

## Authoring the map

The map is a flowchart you can edit. Painter seeds **sections** (features or modules) from the analyzed packages and services, so the first view is never empty. Sections are ordinary editable objects, private to the signed-in owner, and they survive reloads and repainting.

**Sections on the canvas.** Each section is a frame around its member nodes, with a title, a color and a count.

- **New section** (toolbar, or `Alt+N`) adds an empty frame. Rename it in the frame's title field (Enter saves, Escape cancels) and pick a color.
- Drag a node into a frame to add it, or out of every frame to remove it. A node belongs to one section; dropping it in another moves it.
- **Collapse** hides a section's nodes behind its title bar. **Delete** removes the section only, never nodes or files.
- Select several nodes (Shift-drag a box, or Ctrl/Cmd-click), then use **Add selection to section** in the toolbar, including **New section from selection**.

**Add prompt.** Select a node, an arrow (click it on the canvas, or tick _Prompt arrow_ in the Connections list), a section (**Prompt** on its frame), or any mix. The **Add prompt** inspector shows the targets, a scope preview (nodes, files, relationships) and a text box. **Add prompt** creates a regular Boof draft task: your text plus the scope block (section names, files, relations with evidence paths). Painter never calls a model, and the runner stays separate. Arrow prompts label the task with the arrow's relation ids (the first 49 are kept: a task allows 50 labels).

**Task state on the map.** Nodes, arrows and section frames show a badge for their Painter tasks: `queued` (draft, pending or waiting), `running`, `done` or `failed` (failed or stopped). A node also shows tasks aimed at a section that contains it. The badge updates from the event stream, with a 4-second poll as a fallback. A done task gets a **Map changes** link that opens the existing task comparison.

**Keyboard and list parity.** Every action works without the canvas: the _Sections_ list (add, rename, add/remove nodes, delete, select for prompt), the _Nodes_ list (select for prompt, _Move to section_), the _Connections_ list (_Prompt arrow_), and the frame buttons are all focusable. `Alt+N` adds a section, `Alt+P` focuses the prompt box, `Escape` clears the selection.

**Permissions.** Section edits need Painter edit access (trusted `painter:edit`); without it the controls are disabled and the server refuses the save. **Add prompt** needs `tasks:write`; without it the button is disabled with the reason shown and the server answers 403.

**Development plan · 18 December 2026 · Proposed for implementation**

Open a project’s technical view and see its major parts and the arrows between them. Open a part to see its internals. Open an arrow to see what crosses that boundary, where the code lives and how much the analysis can establish. From a task, see which of those relationships changed. All four journeys must work with zero prompts and zero model calls.

[Try the offline walkthrough](walkthrough.html) · [Prototype findings](prototype.md) · [Read the work order](delivery.md) · [Implementation checklist](checklist.md) · [Inspect the Boof draft](painter.plan.json)

## The first slice to build

Use **Boof reviewing itself**. A developer opens Painter and sees the web UI, the server, the runner and the main supporting code. On the arrow from the web UI to Heart Server they open **Details**, choose **Get task changes**, then follow the request to its handler and related tests. They can do this with every coding agent turned off.

The answer they should find is specific. The Changes panel calls `api.getTaskDiff`. That helper issues `GET /api/v1/projects/{projectId}/tasks/{taskId}/diff`. The server requires `tasks:read` and project access. The handler calls `ProjectService.taskDiff`. The result includes base and head, files, statistics, commits and an optional patch. A large diff can still list files with `truncated=true`. A missing branch can return `branch_not_found`. This is a static explanation of the code. The wrapper has a conditional retry on a 401 when a credential changes. Latency, request volume, production traffic and other retry policies remain unknown without separate evidence.

The [source trace](verification.md#the-boof-trace) and [machine-readable expectations](expectations.json) show where to check those claims. The [walkthrough](walkthrough.html) is a design reference with a curated subset of real relationships and an explicitly simulated task. It does no analysis and makes no network requests.

### Try the design in two minutes

Open [walkthrough.html](walkthrough.html) in a browser. It works offline. No install or server is needed.

1. Choose **Details** between **Web UI** and **Heart Server**. Switch between **Get task changes** and **Follow live updates**. Expand **Source evidence** to see how each claim can be checked.
2. Select **Heart Server**. Open the internal **Details** between Task operations and Project service. Follow the outgoing connection to Heart, or use **Back** to return.
3. Choose **Compare**. Try Web UI and Heart for an indirect path, then Heart Server and Runner for a direct dependency and a shared library. Every hop opens separately.
4. Choose **Files** and **Services only**. Open the link from `plan-service.ts` to `service.ts` and compare its type-only import with the value import in the other direction. Inspect `model-details.ts` and reveal its hidden caller.
5. Choose **Example task** to see a fictional contract addition and inspect its callers. **End simulation** returns to the reviewed example. **List** exposes the same connection actions without using the drawing.

The example shows the proposed interaction pattern. Its 16 files and 15 links are a curated subset. The task is simulated. It does not open a repository or save edits. The implementation goals cover the actual scan, automatic update, full source tree, server permissions, searchable index, real task comparisons and production shell.

## What to build

| User question                        | First action                                 | Successful answer                                                                                                                                                                       |
| ------------------------------------ | -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What does this project contain?      | Open Painter                                 | A fitted, readable whole-project diagram with named boundaries, directions, current source and coverage.                                                                                |
| What is inside this service?         | Select the service                           | Its entry points, submodules, files and both incoming and outgoing connections, including neighbors outside the service.                                                                |
| Which service files use one another? | Choose **Services only**                     | A configurable code-service graph with incoming and outgoing counts. **Packages** independently shows manifest dependencies.                                                            |
| Can I keep my layout and notes?      | Drag or pin a node and save a note           | Repainting keeps placements and notes at every level. **Removed** keeps deleted items available for inspection and restoration.                                                         |
| How do I update the picture?         | Use **Paint now** or enable **Follow saves** | A local background update with visible status, a task-specific repaint when applicable and a stable previous view on failure.                                                           |
| How does A use B?                    | Open **Details** on the arrow                | A list of concrete interactions with the caller, receiver, contract, failure paths and source references where known.                                                                   |
| Do these two systems communicate?    | Select **Compare** and choose A and B        | A → B, B → A, mediated paths and shared dependencies shown separately, even if the answer is incomplete.                                                                                |
| What would a change affect?          | Select **Impact** on a node or operation     | Direct consumers first, then bounded indirect paths, relevant tests and gaps.                                                                                                           |
| What did the agent actually change?  | Open **Map changes** from a task             | Added, removed and changed relationships between verified commits, with the source of the base identified. Live worktree edits get file markers only. An unavailable base is explained. |
| Where do I check that?               | Open an evidence row                         | A repository-relative file and line, symbol, rule and source version. Authorized users can inspect a small source excerpt or follow the existing task diff.                             |
| Can I trust this view?               | Open **Coverage**                            | Last successful check, source, supported analyzers, omissions and unresolved targets, with specific recovery actions.                                                                   |

These use cases combine the owner’s message with the complete original request recovered from `painter-check`. Section 10 of that request has three empty placeholders. The [prototype findings](prototype.md) answer its open questions and identify the remaining owner checkpoint. **Start without another product decision.** Before sign-off the owner should select or confirm the service pairs for the held-out check. A file’s uses and users must be accessible in **at most three clicks** from the overview, with a way back.

## Placement

Make **Painter the first project technical page**. Use **Project diagram** as its description and **Diagram** as a searchable alias. On desktop it sits immediately below global Home. Place Stories directly after Painter when available, then Overview. Give each active Home project card a visible **Open Painter** action. A new technical visit opens the whole map, even if a past visit ended deep inside a service. Internal navigation and history restore an explicit selection on the same authorized installation. Keep the existing operational Overview at `p/<pid>`, the task and plan pages, project creation, and the global Home entry. No new technical submenu is needed for a single page.

On a phone keep the Home logo and use the five bottom slots for Painter, Overview, Tasks, Plans and More while a project is selected. Keep a Home link in More as well. If Stories is installed, provide the same adjacent **Painter | Stories** page switcher on both destinations, including mobile. If the project or permission is unavailable, the [navigation rules](experience.md#entry-and-return) explain how the current shell is preserved.

## Product boundaries

| Required for the first supported release                                                                                                                                                                                               | Follow-on work with a defined extension point                                            |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Deterministic generation and safe update from a directory. Real systems, modules and code with evidence.                                                                                                                               | Additional language and framework adapters, prioritized by coverage gaps in pilot repos. |
| JS, TS, JSX and TSX, npm-style workspaces, plain projects, import and declaration relationships, typed versus executable references.                                                                                                   | Language-server or compiler analysis when syntax alone cannot resolve a call.            |
| Literal fetch clients, supported Hono handlers, Boof’s operation registry, OpenAPI JSON, a fetch-based stream and one tested literal broker. Other frameworks can show configured receivers, processes, files and IPC as declarations. | Broader messaging, gRPC, GraphQL, database, infrastructure and deployment adapters.      |
| Search, drill-down, selectable arrows, comparison, impact, test and task review, usable minimap, services filter, notes, persisted layout and keyboard access.                                                                         | Multi-repository federation and longer-term history subject to a separate design.        |

At package level and on any view with more than 12 directed connections, Painter offers a keyboard accessible **Connections: All / Strongest / Selected** radio group. Dense views default to **Strongest**. It keeps each package’s two highest count outgoing and incoming relations and relations at least one tenth of the largest count; a weaker transitive shortcut is omitted first. The Connections list retains hidden relations with their counts, while a live announcement reports how many are hidden and offers **Show all**. Selecting a node switches to **Selected** and draws all of that node’s incoming and outgoing relations. The choice is saved per project in browser storage.
| A usable partial view for other projects, with unsupported code and unknowns plainly counted. | Opt-in runtime traces in a separate evidence layer, with independent privacy and retention decisions. |

The release includes a portable directory command, the same engine for the shop and Boof, and **one registered operation** `painter.run` for the web UI, REST, MCP and CLI. Keep authentication in Boof. No sharing, whiteboard tools, collaboration, decorative animation or model-based interpretation. Use open-source dependencies with MIT, Apache, BSD or ISC licenses and fake-only test inputs.

An import proves a code dependency. An HTTP connection requires separate evidence. Two consumers of a database do not automatically call each other. An unavailable analyzer cannot establish that a relationship is absent. Those distinctions are release requirements.

## Architecture at a glance

```text
Registered checkout                Task base and head
        │                                     │
        └───────── bounded read-only input ───┘
                          │
                 Painter engine
         inventory → parse → resolve → link
                          │
             immutable graph + removal history
                          │
           Heart Server snapshot service
       authorization → scoped view ↔ saved edits
                          │
              Facedisk Painter page
     overview ↔ inside ↔ connection ↔ comparison
                          │
                task Changes and tests
```

- **Engine.** A private `@boof/painter` TypeScript workspace. It accepts a directory or a supplied snapshot reader, yields canonical facts and can reuse a previous parse cache. It never imports target code, starts an agent or needs network access.
- **Host.** Heart Server supplies the registered source, runs analysis away from the request event loop, publishes private snapshots and serves bounded queries and stores operator notes and layout through a single `defineOp`. The engine is reusable without Hono or React.
- **Viewer.** A lazy Facedisk page uses React Flow for interaction and a deterministic layout for one level at a time. The same query results power the diagram, accessible list and detail inspector. No iframe, second server or hosted demo dependency.
- **Review.** Compare verified task commits separately from the project checkout. Use existing Boof task and plan surfaces for follow-through. A map action never queues, approves, merges or changes code.

## Evidence behind the plan

The local checkout matched [YaminT/boof main at 86dba9a](https://github.com/YaminT/boof/tree/86dba9a4b2d252b0f97f52714b56499841994377), version 0.8.2, on the review date. The tracked tree has eight workspaces including `bin`. The active web stack is `packages/facedisk/ui` and `packages/heart-server`. Older local directories are unreliable guides to the current source boundaries.

The [public demo](https://nodets.com/painter/) and its [version 1 data](https://nodets.com/painter/diagram.json) supplied the interaction baseline. The inspected sample has 5 packages, 4 services, 8 modules, 20 import edges and 9 manifest dependencies. Its overview collapses those into 9 directed pairs. A package opens its children and outgoing external neighbors. The published viewer supports selection, a node inspector, breadcrumbs and saved positions. Its overview counts imports and its node panel reads raw edges. Those can describe different sets. It lacks an arrow inspector and the sample contains no HTTP evidence.

I located the original `painter-check` source on the owner’s server, tested an isolated copy and ran its actual engine on a clean Boof checkout. It reproduced all 18 local package declarations but showed **zero Facedisk files**. Its scan stops at `src/` under each package and misses the UI. I also reproduced the empty minimap and verified a fix in a disposable build. See [measurements, porting decisions and Story Forge coordination](prototype.md).

Three independent Claude Code reviews covered navigation, service boundaries and extraction. A fourth compared the recommendations. Two further reviewers checked the written goals against the source and user journeys. Two focused reviews addressed Boof’s operation registry and durable edits after recovery of the original request. A final pair examined return visits, renames and transport safety. [The review record](verification.md#review-decisions) explains how the source checks changed the plan.

## Reading order for implementation

1. [Experience](experience.md) defines page behavior, interaction states, history and the no-prompt workflows.
2. [Engine](engine.md) defines the evidence model, analysis rules, unsupported cases, deterministic updates and graph queries.
3. [Boof integration](boof.md) defines the module boundaries, authorization, the versioned operation, storage, task branches and distribution.
4. [Verification](verification.md) gives source-grounded examples, adversarial fixtures, measurable budgets and release criteria.
5. [Delivery](delivery.md) breaks the work into dependent goals with responsible roles, code locations, test commands, rollback and handoff. [painter.plan.json](painter.plan.json) is the corresponding draft request body for `plans.create`.

This is a plan. The walkthrough is illustrative. The application, active plans and runner queue remain unchanged.
