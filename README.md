# dsh-tree-session

Tree-shaped sessions for [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) `0.2.1-rc.2`.

Each session belongs to a tree instead of a flat list: every completed turn gets a branch bar, branches are hidden from the sidebar, and the whole tree is visible in a pan/zoom **Session Map** tab. Branch data is stored as a prefix delta so fork history is not duplicated on disk.

> **Status:** built and verified against DSH `0.2.1-rc.2` on Windows. The replacement UI packages are forks of the matching official DSH release and must be refreshed for newer DSH versions.

## Screenshots

Turn branch bar (chat view):

![Turn branch bar](https://github.com/SSNSS-GH/dsh-tree-session/raw/main/docs/screenshots/turn-branch-bar.png)

Session map (tree view, empty branches, branch deletion):

![Session map](https://github.com/SSNSS-GH/dsh-tree-session/raw/main/docs/screenshots/session-map.png)

## Features

- **Tree-shaped session model** — a root session can have branches at any completed turn; branches can branch again.
- **Per-turn branch chooser** — every completed turn has a branch bar below the official turn actions. The official duplicate branch button is disabled.
- **Hidden branches** — branches do not clutter the sidebar, but are reachable from the branch bar and the session map.
- **Session map** — a dedicated `会话地图` / Session Map tab with pan, wheel zoom, click-to-open cards, `进入会话` / Enter Session, empty-branch deletion, and pending-question highlighting.
- **Prefix-delta persistence** — root/normal sessions stay in the official `sessions` store; branch sessions store only their own suffix in `tree-sessions`, reconstructing the prefix through parent links.
- **Human-in-the-loop questions** — `branch_question` mirrors the official `ask_user_question` schema/output and works in branches and subagents; pending questions show a yellow `!` / `!N` tab badge and card highlight.
- **Subagent tree** — continuable subagents are shown as dashed cards/edges in the map; deleting a branch cascades to tree files and associated subagent logs.
- **No official files modified** — the plugin installs as a DSH bundle and uses a bundle patch to disable the official persistence/UI rows and mount its bundled replacements.

## How the package works

`dsh-tree-session` is a single npm package that bundles four internal runtime packages:

| Bundled package | Role |
| --- | --- |
| `dsh-tree-session-persistence` | Fork of the official JSONL persistence backend + prefix-delta tree store |
| `dsh-tree-session-ui-conversation` | Fork of official UI conversation package (map view, hidden composer, branch-aware views) |
| `dsh-tree-session-ui-chat` | Fork of official UI chat package (turn branch bar integration) |
| `dsh-tree-session-ui-workspace` | Fork of official UI workspace package (hidden branches, direct-open routing) |

The root `cordis.patch.yml` is the bundle patch. It disables four official rows:

- `session-persistence-jsonl`
- `ui-conversation`
- `ui-chat`
- `ui-workspace`

and inserts the replacement rows from the bundled packages. DSH still owns and never modifies the official files.

## Requirements

- DSH **`0.2.1-rc.2`** (exact; enforced via `engines.dsh`)
- Node.js `^22.19.0 || >=24.0.0` as required by DSH
- A DSH profile (for example `web` or `desktop`)

## Install

### From npm (recommended)

```bash
dsh plugin --profile web add dsh-tree-session
```

Then restart DSH so the host-side persistence and UI rows are remounted.

For DSH Desktop's reserved profile, the easiest path is the in-app **Plugins** page; if using the CLI, fully quit DSH first and target the desktop profile (for example `dsh plugin --profile desktop add dsh-tree-session`).

### From a local release tarball

```bash
dsh plugin --profile web add ./dsh-tree-session-0.4.0.tgz
```

`dsh plugin add` installs the package and automatically appends the bundle to `dsh.profile.bundles` in the target profile's `package.json`.

### From a GitHub Release

Release assets are built automatically by GitHub Actions when a `v*` tag is pushed. Install the tarball directly by URL:

```bash
dsh plugin --profile web add https://github.com/SSNSS-GH/dsh-tree-session/releases/download/v0.4.0/dsh-tree-session-0.4.0.tgz
```

### Verify

```bash
dsh --profile web --dump-config
```

The composed config should contain the replacement rows (`tree-session-persistence`, `dsh-tree-session`, `ui-conversation-tree`, `ui-chat-tree`, `ui-workspace-tree`) and mark the four official rows as `disabled: true`.

## Usage

- **Branch a turn:** use the branch bar below any completed turn and choose **New branch**.
- **Open the tree:** switch to the **会话地图** / Session Map tab in the session header.
- **Pan / zoom:** drag with the left mouse button (from the canvas or a card body) and use the mouse wheel. Click a card without dragging to open that session.
- **Questions:** when a branch or subagent calls `branch_question`, the map card is highlighted and the tab shows a yellow `!` / `!N` badge. Answer from the question panel in the map.
- **Delete an empty branch:** use the red delete button on an empty branch card. Deleting a branch is destructive and cascades to its descendants and associated subagent logs.

## Data and storage

- Normal and root sessions: `$DSH_HOME/sessions` (official JSONL format, unchanged).
- Branch suffixes and tree metadata: `$DSH_HOME/tree-sessions`.
- **Uninstalling the plugin** removes the bundle patch and restores the official persistence backend. Root sessions remain readable, but branch sessions in `tree-sessions` are not visible to the official backend. Back up `$DSH_HOME` or export branches before uninstalling if you need to keep them.
- Session logs can contain sensitive conversation data. This plugin adds no telemetry and sends no data anywhere.

## Compatibility

- Target: **DSH `0.2.1-rc.2`**.
- DSH has a fast-moving internal plugin API. The three UI packages are forks of the matching official DSH UI code, so a new DSH release requires re-forking/retesting those packages and publishing a new plugin version.
- The package declares `engines.dsh = "0.2.1-rc.2"`. DSH's compatibility preflight can disable incompatible rows on other versions. Do not force-install this build on a different DSH release without testing.

## Development

The repository is also the publishable npm package. No `npm install` is needed for packing: the `prepack` hook copies the `vendor/` packages into `node_modules` so `npm pack` includes them as bundled dependencies.

```bash
node scripts/check-syntax.mjs   # syntax + patch sanity check
node scripts/prepare-bundle.mjs # stage vendor packages into node_modules
node scripts/verify-pack.mjs    # verify exact npm pack file list
node scripts/pack.mjs           # build dist/dsh-tree-session-0.4.0.tgz
```

Release automation: pushing a `v*` tag runs `.github/workflows/release.yml`, builds `dist/dsh-tree-session-<version>.tgz`, and creates or updates the GitHub Release with the tarball attached.

Publish to npm (after `npm login`):

```bash
npm publish --access public
```

Do not run `npm install` in the repository root unless you intentionally link the unpublished `dsh-tree-session-*` vendor packages; they are meant to be bundled, not fetched from the registry.

## License and credits

MIT. See [LICENSE](https://github.com/SSNSS-GH/dsh-tree-session/blob/main/LICENSE) and [NOTICE.md](https://github.com/SSNSS-GH/dsh-tree-session/blob/main/NOTICE.md).

- Tree-session core is derived from [`sluminositys/dsh-nested-followups`](https://github.com/sluminositys/dsh-nested-followups) (MIT).
- The bundled UI packages are local forks of DeepSeek Harness official UI packages (MIT, Copyright DeepSeek).
