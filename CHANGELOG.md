# Changelog

## 0.4.3 — 2026-12-17

Reduce session-loading interference and make client plugin ordering explicit.

- The tree client no longer forces a full `session.list` refresh when the
  plugin starts. On large homes (1,100+ sessions) that refresh was unnecessary
  work during conversation loading; the explicit open path still refreshes
  only when it needs to resolve a missing session id.
- Tree-index polling now waits until the tab is visible again, debounces list
  notifications to 1s, and skips state updates/renders when `listTrees` returns
  an unchanged index.
- Fixed `dsh.client.inject` metadata in the root plugin and the three
  replacement UI packages: they now declare the actual replacement module ids
  (`dsh-tree-session-ui-conversation` / `dsh-tree-session-ui-workspace`) instead
  of the disabled official UI rows, so the client module graph loads the
  replacement UI in a deterministic order alongside third-party plugins such
  as `dsh-smooth-stream`.
- Added `tests/streaming-contract.test.mjs`: guards the official
  `assistant/live-chunk` → `assistant-step` live-stream fold byte-for-byte,
  verifies client module ordering metadata, and checks the startup refresh
  guard.

## 0.4.2 — 2026-12-17

Fix official DSH session navigation inside tree-shaped sessions.

- Official session opens (parent breadcrumb, subagent catalog, session links)
  now open the exact target session instead of resolving a root id through the
  tree's "resume last session" map; returning from a child session to the main
  session works again.
- Official cross-session jumps now force the conversation view (对话) after
  opening the target, so a stale per-session `tree-map` preference can no
  longer make subagent jumps land on the map tab.
- The sidebar's tree resume behavior is preserved by resolving the root only in
  the sidebar open helper.
- Added `tests/navigation-contract.test.mjs` covering exact parent opens,
  subagent address jumps, forced chat view, and sidebar resolution.

## 0.4.1 — 2026-12-16

Fix session-map card overlap when multiple subagents are started concurrently.

- Replaced ad-hoc agent placement with deterministic depth columns and a
  per-column vertical cursor, matching the non-overlap principle of the
  original dsh-nested-followups tree layout.
- Every branch, subagent, and child-session owns a column by tree depth;
  sibling and nested agents are stacked without overlapping agent cards or
  their own turn cards.
- Subagent cards and their own turns form one vertical block, with smooth
  curve edges between adjacent columns.
- Fit view can zoom down to 0.22 (0.2 manually) for large trees.
- Added `tests/map-layout.test.mjs` (120+ card stress fixture with overlap
  assertions) to CI and the release workflow.

## 0.4.0 — 2026-12-16

First community-facing npm release for DSH `0.2.1-rc.2`.

- Packaged as a single installable npm bundle (`dsh-tree-session`) with the
  persistence provider and three replacement UI packages bundled as runtime
  dependencies.
- Bundle patch disables `session-persistence-jsonl`, `ui-conversation`,
  `ui-chat`, and `ui-workspace`, then mounts the local replacements. Official
  DSH package files are not modified.
- Tree-shaped sessions: per-turn branch chooser, hidden branches, session map
  tab with pan/zoom/card navigation, empty-branch deletion, and direct session
  routing.
- Prefix-delta persistence: root/normal sessions stay in `sessions`; branch
  sessions store suffix events in `tree-sessions`.
- `branch_question` compatible with the official `ask_user_question` schema,
  including branch/subagent question badges and map highlighting.
- Subagent tree nodes with dashed cards/edges and cascade deletion.
- Session map drag hardening: `user-select:none` / `touch-action:none`,
  mousedown `preventDefault()`, drag threshold to preserve click-to-open, and
  panning from card bodies without triggering native text selection.
