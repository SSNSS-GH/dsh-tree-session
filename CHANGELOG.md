# Changelog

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
