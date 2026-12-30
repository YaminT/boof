# Changelog

## Unreleased

### Painter

- Painter is now an editable flowchart. Sections are frames on the canvas, seeded from analyzed packages and services, with a title, color, collapse, inline rename, delete, drag-in/out membership and **Add selection to section** for multi-selection. Edits are owner-private and survive reloads and repainting.
- Add prompt works on a node, an arrow, a section or a selection, with a scope preview. It creates a normal Boof draft task with the scope (files, relations, evidence paths); Painter stays deterministic and never calls a model. Tasks keep at most 49 target labels.
- Nodes, arrows and section frames show task badges (queued, running, done, failed), updated live. Done tasks link to **Map changes**.
- Every action has a keyboard and list path. Without `tasks:write` Add prompt is disabled; without Painter edit access section controls are disabled.
- Saves from the map are queued so each uses the newest revision, and a late answer never overwrites a newer local edit.
