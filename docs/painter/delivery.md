# Implementation work order

[Plan](README.md) · [Goals for Boof](painter.plan.json) · [Checklist](checklist.md) · [Acceptance suite](verification.md) · [Integration](boof.md)

Start with **P01**. The first demonstration that matters is **P11**. On a real Boof checkout with no configured agent, open Painter, enter the UI, inspect the arrow to Heart Server and explain how a task diff works. P14 completes two-system exploration. P16 shows a real task comparison. P20 produces a release decision. A drawn graph alone cannot pass any of these milestones.

Before P01 read the [source review and integration procedure](prototype.md). Use a clean implementation base. Keep the uncommitted Story Forge tree untouched. The original owner request and current chat are covered by this plan. No additional decision is needed to start. Confirm the final service sample for acceptance. Keep all tests local with fakes and disposable input, and keep human source acceptance separate. No commit or push to Boof without the owner’s request. Any approved pull request starts as a draft.

## Goal graph

The [draft request body](painter.plan.json) carries the same order, direct dependencies, assigned code areas, rules, test commands and completion evidence. Each row is a separately reviewable implementation goal. The owner column identifies a skill set. A single team can deliver the goals sequentially.

| ID  | Deliverable                                              | Requires           | Owner                  | Size |
| --- | -------------------------------------------------------- | ------------------ | ---------------------- | ---- |
| P01 | Freeze the evidence contract and reference cases         | —                  | Design + tests         | M    |
| P02 | Create the engine workspace and prove worker packaging   | P01                | Build + engine         | M    |
| P03 | Capture eligible project files safely                    | P02                | Engine + security      | L    |
| P04 | Extract systems, symbols and static dependencies         | P02                | Engine                 | L    |
| P05 | Integrate the first technical destination                | P02                | Facedisk               | M    |
| P06 | Prove caller-to-handler HTTP relationships               | P04                | Engine + API           | L    |
| P07 | Preserve evidence through aggregation and drill-down     | P04                | Engine + graph         | M    |
| P08 | Reconcile facts and publish immutable maps               | P03, P04           | Engine + storage       | L    |
| P09 | Gate graph access and excerpt access independently       | P02                | Security + server      | M    |
| P10 | Serve scoped snapshots and verifiable connections        | P06, P07, P08, P09 | Server + client        | L    |
| P11 | Ship the first internal end-to-end map behind the switch | P05, P10           | Facedisk + integration | L    |
| P12 | Compute pair, search, test and impact answers            | P11                | Graph + inference      | M    |
| P13 | Add stream, broker and shared-resource evidence          | P11                | Engine + contracts     | L    |
| P14 | Deliver pair comparison, search and impact in the GUI    | P12, P13           | Full stack             | L    |
| P15 | Build task comparisons from verified commits             | P14                | Server + Git           | L    |
| P16 | Connect Painter to task Changes and plan goals           | P15                | Facedisk + review      | M    |
| P17 | Verify every journey by keyboard, phone and list         | P16                | UX + accessibility     | M    |
| P18 | Prove privacy, failure recovery and lifecycle cleanup    | P16                | Security + reliability | L    |
| P19 | Measure accuracy and scale against release budgets       | P16                | Performance + analysis | L    |
| P20 | Verify distribution, compatibility and the pilot release | P17, P18, P19      | Integration + release  | L    |

**Sizing.** M is a bounded change with a few seams to test. L includes a new analyzer, new security or lifecycle boundary, cross-layer integration or platform checks. Split an L internally into a failing fixture, a minimal working path and adversarial tests. Estimate staffing after P02 using actual build, test and review times. P06, P08, P15 and P18 have the most uncertainty. A third-party dependency upgrade, unavailable redistribution rights or a missing platform test should trigger a targeted re-estimate.

### Parallel work and merge order

```text
 1   P01
 2   P02
 3   P03   P04   P05   P09
 4   P06   P07   P08
 5   P10
 6   P11
 7   P12   P13
 8   P14
 9   P15
10   P16
11   P17   P18   P19
12   P20
```

Each row is a **readiness group**. The [current Boof runner](../../packages/runner/src/engine.ts) runs at most one task in this project at a time, even with higher global concurrency. On a single Boof project run the 20 goals sequentially according to readiness and priority. The 12 groups describe dependencies. They make no promise about elapsed time. An early P03 delay need only hold P08 and its downstream work. Independent teams outside that runner may work on ready tasks concurrently on approved isolated bases. For two such teams start P03 and P04 together, then prioritize P06 and P08. Do not register duplicate project IDs or bypass Boof’s scheduling invariant.

- **P01 and P02** agree the DTOs, rule IDs, test-data format, typed worker protocol and feature gate. P01 can add fixture tests before creating a manifest. P02 owns the dependency map and initial lockfile. Test the first packaged worker early.
- **P03, P04, P05 and P09** own source capture, analysis, navigation and capabilities respectively. P05 owns the early Playwright harness and a navigable map fixture. It uses a local interface and test double until P10 wires the P09 capability to the real client. Unknown capability must leave navigation hidden. Do not have two branches edit the same API client or registry.
- **P06, P07 and P08** add adapters, projection and persistence behind the P02 interfaces. Give each its own fixture directory. P10 joins these with P09 under the service. P11 integrates P05 with the live client. P08 owns portable updates, durable notes, history, atomic saves and watch lifecycle. P10 registers the one operation with eight initial actions and exposes the typed wrapper on every transport. P11 owns all initial interaction work including the file index, minimap, services filter and edit conflicts.
- **P12 and P13** extend different engine directories. Reserve the channel discriminants in P02. P14 owns any combined DTO changes, extends `painter.run` with pair, impact and search and updates browser coverage. P15 adds the twelfth action, changes, and source provenance and task checks on every earlier action. P16 owns task navigation, task change hints and plan links.
- **P17, P18 and P19** share the P16 base. P17 extends the P05 browser harness and owns any accessibility tooling lockfile changes. P18 owns trust, file access and storage. P19 owns analysis performance, query indexes and measurement. Reconcile cross-cutting failures in P20, repeating each changed goal’s tests against the merged branch. Do not resolve generated-file conflicts by picking one branch’s output. Regenerate from the merged registry.

## Review gates

| Gate                               | Demonstrate before merging the next stage                                                                                                                                                                                                                                                             | Fail the gate if                                                                                                                                |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| P01–P02 · contract and build       | A person checks the [shop counts and Boof trace](verification.md#the-boof-trace), service classification and F13 hand labels. The parser alias and license checks pass. The packaged worker hashes a tiny graph identically under the chosen runtimes.                                                | The schema conflates calls and dependencies, requires absolute paths or time, or cannot run after packaging.                                    |
| P03–P10 · engine and service       | In a disposable project use the generated CLI, REST and scoped MCP to paint, inspect a checked snapshot, drill into a service and fetch one matched HTTP operation with both ends. Change, remove and rename a dependency. Compare the incremental result with a clean build.                         | A matched interaction lacks evidence, a denied call touches the source, a read creates a graph, or interruption destroys the last valid result. |
| P11 · first internal demonstration | Open Painter with no agent and answer A1, A2, A3 and A5 for the supported channels through the GUI. Show missing evidence and a partial scan. Demonstrate A11–A14 for checkout sources including the three-click file path, minimap, notes and pins. Repeat after a page reload and a project switch. | An arrow has no accessible Details action, the map silently switches source, or the handler and the dispatch evidence disagree.                 |
| P12–P14 · exploration              | Explain Orders → Users, compare an indirect pair, inspect the event stream and find a caller and test from an operation. Run F03–F06.                                                                                                                                                                 | A shared resource becomes a peer call, a guessed destination is labeled matched, or a revealed path cannot be inspected hop by hop.             |
| P15–P16 · task review              | From Changes compare verified base and head. Follow a removed relationship to its former consumer. Return to the same task and file. Include a truncated patch, an uncommitted file, a missing branch and one active-comparison repaint after task completion.                                        | A mutable worktree enters the committed graph, a missing base looks like zero change or task scopes can be bypassed.                            |
| P17–P20 · supported release        | Run all F01–F14 and A1–A14, [budgets and pilot](verification.md#proposed-budgets), security review, fresh installation and the platform matrix. Record failures and residual limits.                                                                                                                  | A user needs a prompt for an in-scope answer, an unsupported fact appears certain, or a privacy, correctness or distribution check is missing.  |

Each handoff should include the tested revision, changed files, a reproducible fixture, the starting state, exact checks run, pass and fail results, remaining uncertainty and the next dependency owner. A test skipped for an unavailable environment stays open. Use screenshots only from synthetic data or explicitly permitted repositories. No source dumps in logs or progress reports.

## Using the Boof draft

[`painter.plan.json`](painter.plan.json) is a **`plans.create` request body** with ID `painter-project-map`. It has 20 goals and 27 dependency links. It explicitly sets `status=draft`, `autoSync=false` and `bumpTo=done`. All goals begin at `plan`. No tool or model selection is imposed. The project ID is supplied by the operator.

The planning check parsed the input with Boof’s generated CLI, posted the body through its real application router in a disposable project, reloaded the draft, validated its topological order and built every goal prompt. Creation returned 201, reloading returned 200, there were zero tasks and draft sync returned 409 `plan_not_active`. A separate activation and dry-run check against that temporary copy identified only P01 as ready, with the other 19 blocked and zero tasks created. A simulation then marked the preceding goals complete in that disposable copy and previewed each of the 12 rounds. The eligible set matched the table throughout and no tasks were created. This checked dependency accounting only. The test used a temporary data root and a mock tool. No plan has been added to the working Boof instance.

**Execution boundary.** Boof’s [developer and fix prompts](../../packages/runner/src/pipeline.ts) include `COMMIT_WORK`. A real sync can also prepare an integration branch for a goal with multiple prerequisites. Importing the draft is a separate decision from authorizing task execution and local commits. Keep it inactive unless the owner has requested development with those local branch writes. If the owner wants an uncommitted implementation, use the checklist in an isolated manual working copy with no commit instruction. Never use a normal Boof pipeline for that mode. A green task grants no permission to push, merge to main or publish.

1. Put `docs/painter/` in the selected implementation base or attach the relevant files to the agents’ context. Worktrees created from a commit do not inherit untracked planning files. The [goal prompt builder](../../packages/heart/src/plan-sync.ts) includes legacy XML wording even for an API goal without a path. Each goal’s explicit rules identify the actual specification. No unit XML files are required. Leave the repository’s existing XML, scan flow and project queues alone.
2. When authorized to register the draft, use the plural generated command below against the intended project and data root. A local operator or a properly scoped client can create a plan. Check for an existing ID first. If one exists, compare its version and contents in Plans before deciding how to reconcile it. Do not overwrite another plan.
3. Review the goal graph, prototype decision and constraints in Plans. If the owner later authorizes development, an authorized human can activate it. Preview sync before a real sync. Only P01 should be immediately eligible on an untouched plan. Keep automated sync off while checking gates. A real sync on an approved active plan can queue work immediately.
4. For an authorized run, inspect the actual `baseRef`, `baseReason` and `baseSha` at each join. [Plan sync](../../packages/heart/src/plan-sync.ts) prefers the goal’s previous branch, one completed prerequisite, or a generated integration base. A conflicting join can fall back to the first prerequisite plus explicit merge instructions. Dry-run previews cannot prove those branches will merge. Resolve missing or empty dependency warnings and verify prerequisite content before testing a dependent goal.
5. The [runner’s completion path](../../packages/runner/src/engine.ts) advances a successful current revision to `done`. With automatic sync off, inspect the diff, test results, observer and reviewer findings and any open gates before issuing the next real sync. Verify the actual merge order, final branches and ancestor coverage. Keep the owner’s approval for publication separate.

```sh
# Future registration only, with the correct Boof data root selected.
boof-runner plans create --project "$PROJECT_ID" --input @docs/painter/painter.plan.json --json
boof-runner plans get --project "$PROJECT_ID" --plan-id painter-project-map --json

# Available after approval and activation.
boof-runner plans sync --project "$PROJECT_ID" --plan-id painter-project-map --dry-run --json
```

The [plan operations](../../packages/heart-server/src/api/ops/plans.ts) distinguish creating an API plan from importing repository XML and from generating a replacement draft. Use the existing goal specifications. An agent-draft request would replace them.

## Test and build procedure

Use a clean checkout and disposable Boof data and Git roots. At the reviewed revision CI uses Bun 1.4.4 for frozen installs and Node for Vitest. Use the versions pinned by CI at implementation time. The root Vitest pattern includes `packages/**/*.test.ts` and `bin/**/*.test.ts`. A standalone `.test.tsx` will not run without an explicit configuration change. Use `.test.ts` for pure helpers and keep the new browser harness separate.

```sh
bun install --frozen-lockfile
npm run typecheck
npx vitest run bin/src/import-boundaries.test.ts bin/src/manifests.test.ts bin/src/parity.test.ts
npx vitest run packages/heart-server/src/server/contract.test.ts packages/heart-server/src/server/op-coverage.test.ts
# Regenerate only when public contracts changed, then review the resulting diff.
UPDATE_OPENAPI=1 npx vitest run packages/heart-server/src/api/openapi.test.ts
npm run docs:gen
npm run lint
npm test
npm run build
npm run stage -w @boof/desktop
npm run check:staged-app -w @boof/desktop
# New scripts supplied by P05 and P19.
npm run test:painter:ui
npx tsx packages/painter/bench/run.ts --runs 20
```

These are implementation checks. Follow the [current scripts](../../package.json) and adapt POSIX environment syntax for Windows. Run the existing CLI install and desktop startup smoke paths as well. Verify the browser and the installed app can build the same fixture without a development server or the repository’s dependency tree. Generated files must reflect the full registry after each API change. Compare all variants of the same `painter.run` entry, including MCP annotations, auth, CLI and the one Facedisk coverage row. Repeat generated checks after integrating an approved Stories revision. Never mix real backup or restore targets with failure tests.

## Release and rollback

1. **Development.** Define one optional server setting, `painter.enabled`, in the existing settings and validation flow. Expose a read-only effective capability to the authenticated UI. Default absent to false for development and pilot builds. Enforce the gate on every Painter action. A disabled page does no repository analysis. Tests set the capability explicitly.
2. **Pilot.** Enable on selected controlled installations. Begin with the reference repos, then try a codebase with different framework conventions, a partial language case and a large monorepo. Have three developers attempt the defined no-prompt questions. Review missed and incorrect links with their source evidence, plus latency, confusion and permission complaints. Keep measurement local. A blocked platform or unchecked safety requirement is a no-go.
3. **Supported release.** After acceptance a separate approved release change can make the absent setting default to true. Preserve an explicit false. Advertise the actual language and framework matrix, trust model, data location, update trigger, bounded analysis and unsupported cases. Re-run the no-agent first-open test after this default changes.
4. **Disable.** Set the server switch to false. Refuse new Painter calls, cancel remaining waiters, close watchers and end workers and subprocesses, drain publication locks, clear private UI state and hide entry points. Preserve operational Overview and Changes. Restrict any derived-data removal to verified private Painter paths under the data root. No project edits, branch resets or queue changes are required.
5. **Downgrade.** Before running an earlier binary, remove new scopes from delegated keys through supported credential management, verify the old schema accepts the settings and credentials, and omit the new setting from the downgrade copy when required. Test this in isolation. Keep normal backups private. Preserve the durable Painter edits separately during rollback, outside the older data tree. An older binary cannot guarantee correct permissions or exclusion of the new paths from no-secrets backups. Do not copy graph caches into an older data tree. Re-enabling on a compatible version starts with identity validation and an authorized rebuild where needed.

A proposal to add a new language or protocol should include the target project shape, evidence rules, positive and negative fixtures, ambiguity behavior, privacy review, performance cost and a visible coverage change. Additional adapters can then follow independently of the Viewer.
